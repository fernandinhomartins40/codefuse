import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync, readFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { OpcoesTurno, PedidoPermissao, RespostaPermissao } from "./contrato.js";
import { criarMotorAntigravity, MSG_SEM_LOGIN, MSG_CHAVE_RECUSADA, MSG_LIMITE } from "./antigravity.js";

// Agente ACP falso: Node falando JSON-RPC por stdio. Cenário pela variável ACP_FALSO e pelo texto do prompt.
const AGENTE = String.raw`
const fs = require("node:fs"), path = require("node:path");
const cen = process.env.ACP_FALSO || "", log = process.env.ACP_FALSO_LOG;
const anotar = (o) => fs.appendFileSync(log, JSON.stringify(o) + "\n");
anotar({ argv: process.argv.slice(2), chave: process.env.GEMINI_API_KEY ?? null, cwd: process.cwd() });
const enviar = (o) => process.stdout.write(JSON.stringify({ jsonrpc: "2.0", ...o }) + "\n");
const upd = (sessionId, update) => enviar({ method: "session/update", params: { sessionId, update } });
let id = 1000; const espera = new Map();
const pedir = (method, params) => new Promise((ok) => { const i = id++; espera.set(i, ok); enviar({ id: i, method, params }); });
const opcoes = [
  { optionId: "sim", name: "Permitir", kind: "allow_once" },
  { optionId: "sempre", name: "Sempre", kind: "allow_always" },
  { optionId: "nao", name: "Negar", kind: "reject_once" },
];
let buf = "";
process.stdin.on("data", (d) => { buf += d; let i; while ((i = buf.indexOf("\n")) >= 0) { const l = buf.slice(0, i); buf = buf.slice(i + 1); if (l.trim()) tratar(JSON.parse(l)); } });
async function tratar(m) {
  anotar({ method: m.method, params: m.params });
  if (!m.method) { espera.get(m.id)?.(m.result); return; }
  const p = m.params, ok = (result) => enviar({ id: m.id, result }), erro = (code, message) => enviar({ id: m.id, error: { code, message } });
  switch (m.method) {
    case "initialize": return ok({ protocolVersion: 1, agentCapabilities: { loadSession: cen !== "semload" }, authMethods: [] });
    case "authenticate": return cen === "chave-ruim" ? erro(-32000, "Authentication required") : ok({});
    case "session/new": return cen === "semlogin" ? erro(-32000, "Authentication required") : ok({ sessionId: "s-novo" });
    case "session/load":
      if (p.sessionId !== "s-velho") return erro(-32002, "Session not found");
      upd("s-velho", { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "HISTORICO" } });
      return ok(null);
    case "session/cancel": return;
    case "session/prompt": {
      const s = p.sessionId, t = p.prompt[0].text.split("\n\n(")[0]; // sem a regra do português
      if (t === "texto") {
        upd(s, { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "Olá, " } });
        upd(s, { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "mundo" } });
        upd(s, { sessionUpdate: "tool_call", toolCallId: "t0", title: "Ler a.txt", kind: "read", status: "pending", rawInput: { path: "a.txt" } });
        upd(s, { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "Fim." } });
        return ok({ stopReason: "end_turn" });
      }
      if (t === "permissao" || t === "editar" || t === "editar-fora" || t === "editar-git") {
        const tool = t === "permissao"
          ? { toolCallId: "t1", title: "Rodar npm test", kind: "execute", rawInput: { command: "npm test" } }
          : { toolCallId: "t2", title: "Editar", kind: "edit", locations: [{ path: t === "editar" ? path.join(process.cwd(), "x.ts") : t === "editar-git" ? path.join(process.cwd(), ".git", "hooks", "pre-commit") : path.join(process.cwd(), "..", "y.ts") }] };
        upd(s, { sessionUpdate: "tool_call", status: "pending", ...tool });
        const r = await pedir("session/request_permission", { sessionId: s, toolCall: { toolCallId: tool.toolCallId }, options: opcoes });
        upd(s, { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "escolha:" + (r.outcome.optionId ?? r.outcome.outcome) } });
        return ok({ stopReason: "end_turn" });
      }
      if (t === "limite") return erro(-32603, "RESOURCE_EXHAUSTED: quota exceeded");
      if (t === "falha-api") {
        upd(s, { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "\n⚠ Agent execution terminated due to error.\n" } });
        return ok({ stopReason: "end_turn" });
      }
      if (t === "verificar-conta") {
        upd(s, { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "\n⚠ Verification Required\n" } });
        return ok({ stopReason: "end_turn" });
      }
      if (t === "esperar") return; // nunca responde: o teste cancela
      return ok({ stopReason: "end_turn" });
    }
    default: return erro(-32601, "Method not found");
  }
}
`;

let dir: string;
let script: string;
let logArq: string;
before(() => {
  dir = mkdtempSync(join(tmpdir(), "acp-falso-"));
  script = join(dir, "agente.cjs");
  writeFileSync(script, AGENTE);
});
after(() => rmSync(dir, { recursive: true, force: true }));

const motor = criarMotorAntigravity(() => ({ exe: process.execPath, args: [script] }));

function turno(texto: string, extra: Partial<OpcoesTurno> & { cenario?: string; resposta?: RespostaPermissao } = {}) {
  logArq = join(dir, `log-${Math.random().toString(36).slice(2)}.jsonl`);
  process.env.ACP_FALSO = extra.cenario ?? "";
  process.env.ACP_FALSO_LOG = logArq;
  const visto = { textos: [] as string[], ferramentas: [] as string[], sessoes: [] as string[], pedidos: [] as PedidoPermissao[], limites: 0 };
  const sinal = extra.sinal ?? new AbortController().signal;
  const p = motor.executarTurno({
    texto,
    pasta: dir,
    conta: { id: "a", pasta: join(dir, "conta") },
    sinal,
    ...extra,
    eventos: {
      sessao: (id) => visto.sessoes.push(id),
      texto: (t) => visto.textos.push(t),
      ferramenta: (n) => visto.ferramentas.push(n),
      pedirPermissao: async (pp) => (visto.pedidos.push(pp), extra.resposta ?? { permitir: true }),
      limite: () => visto.limites++,
    },
  });
  return { p, visto };
}
const lerLog = () => readFileSync(logArq, "utf8").trim().split("\n").map((l) => JSON.parse(l));

test("turno com texto em pedaços e tool call", async () => {
  process.env.GEMINI_API_KEY = "herdada";
  const { p, visto } = turno("texto");
  const r = await p;
  delete process.env.GEMINI_API_KEY;
  assert.deepEqual(r, { ok: true, resumo: "Fim." });
  assert.deepEqual(visto.textos, ["Olá, mundo", "Fim."]);
  assert.deepEqual(visto.ferramentas, ["Ler a.txt"]);
  assert.deepEqual(visto.sessoes, ["s-novo"]);
  const [inicio] = lerLog();
  assert.deepEqual(inicio.argv, ["acp", "--gemini-dir", join(dir, "conta")]);
  assert.equal(inicio.chave, null, "assinatura: sem GEMINI_API_KEY herdada");
});

test("permissão aprovada uma vez, sempre e negada", async () => {
  for (const [resposta, esperado] of [
    [{ permitir: true }, "escolha:sim"],
    [{ permitir: true, sempre: true }, "escolha:sempre"],
    [{ permitir: false }, "escolha:nao"],
  ] as const) {
    const { p, visto } = turno("permissao", { resposta });
    const r = await p;
    assert.equal(r.resumo, esperado);
    assert.deepEqual(visto.pedidos, [{ ferramenta: "Rodar npm test", resumo: "npm test", podeSempre: true }]);
  }
});

test("edição dentro do projeto é aprovada sozinha; fora pede", async () => {
  const dentro = turno("editar");
  assert.equal((await dentro.p).resumo, "escolha:sim");
  assert.equal(dentro.visto.pedidos.length, 0);
  const fora = turno("editar-fora", { resposta: { permitir: false } });
  assert.equal((await fora.p).resumo, "escolha:nao");
  assert.equal(fora.visto.pedidos.length, 1);
  const git = turno("editar-git", { resposta: { permitir: false } }); // hook do git vira comando: pede
  assert.equal((await git.p).resumo, "escolha:nao");
  assert.equal(git.visto.pedidos.length, 1);
});

test("cancelamento manda session/cancel e encerra", async () => {
  const ac = new AbortController();
  const { p } = turno("esperar", { sinal: ac.signal });
  for (let i = 0; i < 100 && !(existsSync(logArq) && lerLog().some((m) => m.method === "session/prompt")); i++) await new Promise((ok) => setTimeout(ok, 50));
  ac.abort();
  assert.deepEqual(await p, { ok: false, erro: "Interrompido." });
  assert.ok(lerLog().some((m) => m.method === "session/cancel" && m.params.sessionId === "s-novo"));
});

test("session/load retoma sem repetir o histórico; sessão perdida vira nova", async () => {
  const a = turno("texto", { sessaoId: "s-velho" });
  assert.equal((await a.p).ok, true);
  assert.deepEqual(a.visto.sessoes, ["s-velho"]);
  assert.ok(!a.visto.textos.includes("HISTORICO"));
  const b = turno("oi", { sessaoId: "sumiu" });
  assert.equal((await b.p).ok, true);
  assert.deepEqual(b.visto.sessoes, ["s-novo"]);
  const c = turno("oi", { sessaoId: "s-velho", cenario: "semload" });
  assert.equal((await c.p).ok, true);
  assert.deepEqual(c.visto.sessoes, ["s-novo"]);
});

test("sem login, chave recusada, limite e executável ausente viram mensagens curtas", async () => {
  assert.deepEqual(await turno("oi", { cenario: "semlogin" }).p, { ok: false, erro: MSG_SEM_LOGIN });
  const api = turno("oi", { cenario: "chave-ruim", chaveApi: "k" });
  assert.deepEqual(await api.p, { ok: false, erro: MSG_CHAVE_RECUSADA });
  assert.equal(lerLog()[0].chave, "k");
  const lim = turno("limite");
  assert.deepEqual(await lim.p, { ok: false, erro: MSG_LIMITE, limiteAtingido: true });
  assert.equal(lim.visto.limites, 1);
  const api2 = await turno("falha-api").p;
  assert.equal(api2.ok, false);
  assert.match(api2.erro!, /parou com erro/);
  const ver = await turno("verificar-conta").p;
  assert.equal(ver.ok, false);
  assert.match(ver.erro!, /verificar esta conta/);
  const sem = criarMotorAntigravity(() => ({ exe: join(dir, "nao-existe.exe"), args: [] }));
  const r = await sem.executarTurno({ texto: "oi", pasta: dir, conta: { id: "a", pasta: dir }, sinal: new AbortController().signal, eventos: {} as any });
  assert.equal(r.ok, false);
  assert.match(r.erro!, /agy/);
});

test("comandoLogin e pastaPadrao", () => {
  const c = motor.comandoLogin({ id: "x", pasta: "C:\\p" });
  assert.deepEqual(c.args.slice(1), ["acp", "--gemini-dir", "C:\\p", "--login"]);
  assert.equal(c.env.GEMINI_API_KEY, undefined);
  assert.equal(motor.arquivoLogin({ id: "x", pasta: "C:\\p" }), undefined);
  assert.match(motor.pastaPadrao("x"), /\.antigravity-x$/);
});
