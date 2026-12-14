import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { motorCodex, SEM_LOGIN, LIMITE, INTERROMPIDO, PRAZO, ambienteCodex } from "./codex.js";
import { edicaoLivre } from "./edicao.js";
import type { EventosTurno, OpcoesTurno, PedidoPermissao, RespostaPermissao, InfoLimite } from "./contrato.js";

// app-server falso: cenário escolhido pelo texto do turno; conta "semlogin" não tem login.
// Registra tudo o que recebe em <CODEX_HOME>/recebido.jsonl.
const FALSO = String.raw`
import fs from "node:fs"; import path from "node:path"; import readline from "node:readline";
const home = process.env.CODEX_HOME, cwd = process.cwd();
const log = (m) => fs.appendFileSync(path.join(home, "recebido.jsonl"), JSON.stringify(m) + "\n");
const out = (m) => process.stdout.write(JSON.stringify(m) + "\n");
let sid = 1000; const esperando = new Map();
const pedir = (method, params) => new Promise((r) => { const id = ++sid; esperando.set(id, r); out({ id, method, params }); });
const nota = (method, params) => out({ method, params });
let cenario = "", threadId = "t-nova", turnId = "u1";
const item = (it) => nota("item/started", { item: it, threadId, turnId, startedAtMs: 1 });
const feito = (it) => nota("item/completed", { item: it, threadId, turnId, completedAtMs: 1 });
const msg = (text) => feito({ type: "agentMessage", id: "m" + Math.random(), text });
const fim = (status, error = null) => nota("turn/completed", { threadId, turn: { id: turnId, status, error, items: [] } });
async function rodar() {
  if (cenario === "texto") { nota("account/rateLimits/updated", { rateLimits: { limitId: "codex", primary: { usedPercent: 40, windowDurationMins: 300, resetsAt: 1800000000 }, secondary: { usedPercent: 10, windowDurationMins: 10080, resetsAt: 1900000000 } } }); msg("Olá"); msg("Pronto"); fim("completed"); }
  else if (cenario === "ferramenta") { item({ type: "commandExecution", id: "c1", command: "npm test", cwd }); item({ type: "fileChange", id: "f1", changes: [{ path: "a.ts", kind: "add", diff: "" }] }); msg("ok"); fim("completed"); }
  else if (cenario === "aprovar") { item({ type: "commandExecution", id: "c1", command: "rm -rf build", cwd }); const r = await pedir("item/commandExecution/requestApproval", { threadId, turnId, itemId: "c1", command: "rm -rf build" }); log({ decisao: r.decision }); msg("decisão " + r.decision); fim("completed"); }
  else if (cenario === "arquivos") {
    item({ type: "fileChange", id: "f1", changes: [{ path: path.join(cwd, "src", "a.ts"), kind: "update", diff: "" }, { path: "b.ts", kind: "add", diff: "" }] });
    const r1 = await pedir("item/fileChange/requestApproval", { threadId, turnId, itemId: "f1" }); log({ dentro: r1.decision });
    item({ type: "fileChange", id: "f2", changes: [{ path: path.join(cwd, "..", "fora.txt"), kind: "add", diff: "" }] });
    const r2 = await pedir("item/fileChange/requestApproval", { threadId, turnId, itemId: "f2" }); log({ fora: r2.decision });
    fim("completed");
  }
  else if (cenario === "esperar") { item({ type: "commandExecution", id: "c1", command: "sleep 99", cwd }); }
  else if (cenario === "limite") { nota("error", { error: { message: "limit", codexErrorInfo: "usageLimitExceeded", additionalDetails: null }, willRetry: false, threadId, turnId }); fim("failed", { message: "You've hit your usage limit.", codexErrorInfo: "usageLimitExceeded", additionalDetails: null }); }
  else if (cenario === "401") { fim("failed", { message: "unexpected status 401 Unauthorized", codexErrorInfo: { httpConnectionFailed: { httpStatusCode: 401 } }, additionalDetails: null }); }
  else if (cenario === "uso") {
    const b = (i, c, o) => ({ totalTokens: i + o, inputTokens: i, cachedInputTokens: c, cacheWriteInputTokens: 0, outputTokens: o, reasoningOutputTokens: 0 });
    nota("thread/tokenUsage/updated", { threadId, turnId, tokenUsage: { total: b(1500, 900, 150), last: b(500, 300, 50), modelContextWindow: null } });
    nota("thread/tokenUsage/updated", { threadId, turnId, tokenUsage: { total: b(2200, 1500, 230), last: b(700, 600, 80), modelContextWindow: null } });
    msg("ok"); fim("completed");
  }
  else if (cenario === "sair") process.exit(3);
}
readline.createInterface({ input: process.stdin }).on("line", (l) => {
  const m = JSON.parse(l); log(m);
  if (m.id != null && !m.method) return esperando.get(m.id)?.(m.result);
  const ok = (result) => out({ id: m.id, result });
  switch (m.method) {
    case "initialize": if (home.endsWith("mudo")) return; if (home.endsWith("morre")) process.exit(0); return ok({ userAgent: "falso", codexHome: home, platformFamily: "windows", platformOs: "windows" });
    case "account/read": return ok(home.endsWith("semlogin") ? { account: null, requiresOpenaiAuth: true } : { account: { type: "chatgpt", email: "c@x.com", planType: "plus" }, requiresOpenaiAuth: true });
    case "account/rateLimits/read": return ok({ rateLimits: { limitId: "codex", primary: { usedPercent: 100, windowDurationMins: 300, resetsAt: 1700000000 }, secondary: null } });
    case "thread/start": return ok({ thread: { id: threadId, path: null } });
    case "thread/resume": if (m.params.threadId !== "t-velha") return out({ id: m.id, error: { code: -32600, message: "no rollout found" } }); threadId = "t-velha"; return ok({ thread: { id: threadId, path: null } });
    case "turn/start": cenario = m.params.input[0].text.split("\n\n(")[0]; ok({ turn: { id: turnId, status: "inProgress", error: null, items: [] } }); return void rodar();
    case "turn/interrupt": ok({}); return fim("interrupted");
  }
});
`;

let raiz: string;
before(() => {
  raiz = fs.mkdtempSync(path.join(os.tmpdir(), "codex-teste-"));
  fs.writeFileSync(path.join(raiz, "falso.mjs"), FALSO);
  process.env.CODEX_EXECUTAVEL = path.join(raiz, "falso.mjs");
});
after(() => {
  delete process.env.CODEX_EXECUTAVEL;
  fs.rmSync(raiz, { recursive: true, force: true });
});

function turno(texto: string, extra: Partial<OpcoesTurno> = {}, responder?: (p: PedidoPermissao) => RespostaPermissao) {
  const conta = { id: "x", pasta: path.join(raiz, `conta-${Math.random().toString(36).slice(2)}`) };
  const pasta = fs.mkdtempSync(path.join(raiz, "proj-"));
  const ev = { sessoes: [] as string[], textos: [] as string[], ferramentas: [] as [string, unknown][], pedidos: [] as PedidoPermissao[], limites: [] as InfoLimite[] };
  const eventos: EventosTurno = {
    sessao: (id) => ev.sessoes.push(id),
    texto: (t) => ev.textos.push(t),
    ferramenta: (n, e) => ev.ferramentas.push([n, e]),
    pedirPermissao: async (p) => (ev.pedidos.push(p), responder?.(p) ?? { permitir: false }),
    limite: (i) => ev.limites.push(i),
  };
  const controle = new AbortController();
  const op: OpcoesTurno = { texto, pasta, conta, sinal: controle.signal, eventos, ...extra };
  const recebido = () =>
    fs.readFileSync(path.join(op.conta.pasta, "recebido.jsonl"), "utf8").trim().split("\n").map((l) => JSON.parse(l));
  return { op, ev, controle, recebido, resultado: () => motorCodex.executarTurno(op) };
}

test("turno com texto, sessão e limite de uso", async () => {
  const t = turno("texto");
  const r = await t.resultado();
  assert.deepEqual(r, { ok: true, resumo: "Pronto" });
  assert.deepEqual(t.ev.sessoes, ["t-nova"]);
  assert.deepEqual(t.ev.textos, ["Olá", "Pronto"]);
  assert.ok(t.ev.limites.some((l) => l.usoPercentual === 40 && l.renovaEm === 1800000000_000 && !l.recusado));
  const start = t.recebido().find((m) => m.method === "thread/start");
  assert.deepEqual(start.params, { cwd: t.op.pasta, approvalPolicy: "untrusted", sandbox: "workspace-write" });
});

test("uso do turno: total da conversa no fim menos o de antes do turno", async () => {
  const r = await turno("uso").resultado();
  assert.deepEqual(r.uso, { tokensEntrada: 1200, tokensSaida: 130, tokensCache: 900 });
});

test("liberado em Ajustes: sem pedidos nem caixa de areia, com o modelo e o esforço escolhidos", async () => {
  const t = turno("texto");
  Object.assign(t.op, { semPedir: true, modelo: "gpt-x", esforco: "low" });
  await t.resultado();
  const de = (metodo: string) => t.recebido().find((m) => m.method === metodo).params;
  assert.deepEqual(de("thread/start"), { cwd: t.op.pasta, approvalPolicy: "never", sandbox: "danger-full-access", model: "gpt-x" });
  assert.deepEqual([de("turn/start").model, de("turn/start").effort], ["gpt-x", "low"]);
});

test("ferramentas viram eventos", async () => {
  const t = turno("ferramenta");
  assert.equal((await t.resultado()).ok, true);
  assert.deepEqual(t.ev.ferramentas[0], ["shell", { comando: "npm test", pasta: t.op.pasta }]);
  assert.deepEqual(t.ev.ferramentas[1], ["apply_patch", { arquivos: ["a.ts"], mudancas: [{ path: "a.ts", diff: "", novo: true }] }]);
});

test("aprovação de comando: sempre, sim e não", async () => {
  for (const [resp, esperado] of [
    [{ permitir: true, sempre: true }, "acceptForSession"],
    [{ permitir: true }, "accept"],
    [{ permitir: false }, "decline"],
  ] as const) {
    const t = turno("aprovar", {}, () => resp);
    assert.equal((await t.resultado()).ok, true);
    assert.deepEqual(t.ev.pedidos, [{ ferramenta: "shell", resumo: "rm -rf build", podeSempre: true }]);
    assert.ok(t.recebido().some((m) => m.decisao === esperado));
  }
});

test("alteração dentro do projeto aprova sozinha; fora pergunta", async () => {
  const t = turno("arquivos");
  assert.equal((await t.resultado()).ok, true);
  assert.equal(t.ev.pedidos.length, 1);
  assert.equal(t.ev.pedidos[0].ferramenta, "apply_patch");
  assert.match(t.ev.pedidos[0].resumo, /fora\.txt/);
  const rec = t.recebido();
  assert.ok(rec.some((m) => m.dentro === "accept"));
  assert.ok(rec.some((m) => m.fora === "decline"));
});

test("Parar manda turn/interrupt e encerra", async () => {
  const t = turno("esperar");
  t.op.eventos.ferramenta = () => t.controle.abort();
  assert.deepEqual(await t.resultado(), { ok: false, erro: INTERROMPIDO });
  assert.ok(t.recebido().some((m) => m.method === "turn/interrupt" && m.params.turnId === "u1"));
});

test("retoma por id e começa outra quando não acha", async () => {
  const a = turno("texto", { sessaoId: "t-velha" });
  await a.resultado();
  assert.deepEqual(a.ev.sessoes, ["t-velha"]);
  assert.ok(a.recebido().some((m) => m.method === "thread/resume" && m.params.threadId === "t-velha" && m.params.cwd === a.op.pasta));
  const b = turno("texto", { sessaoId: "sumiu" });
  await b.resultado();
  assert.deepEqual(b.ev.sessoes, ["t-nova"]);
});

test("limite recusado pausa com renovação", async () => {
  const t = turno("limite");
  assert.deepEqual(await t.resultado(), { ok: false, limiteAtingido: true, erro: LIMITE });
  assert.deepEqual(t.ev.limites.at(-1), { recusado: true, usoPercentual: 100, renovaEm: 1700000000_000 });
});

test("conta sem login e token recusado", async () => {
  const t = turno("texto");
  t.op.conta = { id: "s", pasta: path.join(raiz, "semlogin") };
  assert.deepEqual(await t.resultado(), { ok: false, erro: SEM_LOGIN });
  assert.ok(!t.recebido().some((m) => m.method === "thread/start"));
  assert.deepEqual(await turno("401").resultado(), { ok: false, erro: SEM_LOGIN });
});

test("Codex fecha no meio e executável ausente não lançam", async () => {
  assert.equal((await turno("sair").resultado()).ok, false);
  process.env.CODEX_EXECUTAVEL = path.join(raiz, "nao-existe.exe");
  try {
    const r = await turno("texto").resultado();
    assert.equal(r.ok, false);
  } finally {
    process.env.CODEX_EXECUTAVEL = path.join(raiz, "falso.mjs");
  }
});

test("ambiente sem chaves, login em arquivo e cópia da conversa", () => {
  process.env.OPENAI_API_KEY = "sk-vaza";
  try {
    const conta = { id: "a", pasta: path.join(raiz, "ca") };
    const env = ambienteCodex(conta);
    assert.equal(env.OPENAI_API_KEY, undefined);
    assert.equal(env.CODEX_HOME, conta.pasta);
    assert.equal(ambienteCodex(conta, "sk-api").OPENAI_API_KEY, "sk-api");
    assert.equal(motorCodex.arquivoLogin(conta), path.join(conta.pasta, "auth.json"));
    assert.deepEqual(motorCodex.comandoLogin(conta).args, ["login", "-c", "cli_auth_credentials_store=file"]);
    const rel = path.join("sessions", "2026", "11", "05", "rollout-2026-11-05T10-00-00-abc-123.jsonl");
    fs.mkdirSync(path.dirname(path.join(conta.pasta, rel)), { recursive: true });
    fs.writeFileSync(path.join(conta.pasta, rel), "{}\n");
    const para = { id: "b", pasta: path.join(raiz, "cb") };
    assert.equal(motorCodex.copiarConversa!("abc-123", conta, para), true);
    assert.ok(fs.existsSync(path.join(para.pasta, rel)));
    assert.equal(motorCodex.copiarConversa!("outra", conta, para), false);
  } finally {
    delete process.env.OPENAI_API_KEY;
  }
});

test("Codex mudo na partida termina com erro no prazo; Codex que morre no initialize não lança", async () => {
  const antes = PRAZO.partidaMs;
  PRAZO.partidaMs = 300;
  try {
    const t = turno("texto");
    t.op.conta = { id: "m", pasta: path.join(raiz, "mudo") };
    assert.deepEqual(await t.resultado(), { ok: false, erro: "Codex: sem resposta para initialize." });
  } finally {
    PRAZO.partidaMs = antes;
  }
  const t = turno("texto");
  t.op.conta = { id: "d", pasta: path.join(raiz, "morre") };
  assert.equal((await t.resultado()).ok, false);
});

test("edição livre: dentro da pasta, fora das pastas de configuração e sem link para fora", () => {
  const proj = fs.mkdtempSync(path.join(raiz, "proj-"));
  const fora = fs.mkdtempSync(path.join(raiz, "fora-"));
  assert.equal(edicaoLivre(proj, "src/a.ts"), true);
  assert.equal(edicaoLivre(proj, path.join(proj, "novo", "b.ts")), true);
  assert.equal(edicaoLivre(proj, "..fino.txt"), true);
  assert.equal(edicaoLivre(proj, path.join("..", "x.txt")), false);
  assert.equal(edicaoLivre(proj, proj), false);
  for (const c of [".git/hooks/pre-commit", ".claude/settings.json", ".codex/config.toml", ".gemini/x", ".agents/a.md", ".vscode/tasks.json", ".husky/pre-push", "sub/.GIT./hooks/x", ".Claude/x"])
    assert.equal(edicaoLivre(proj, c), false, c);
  fs.symlinkSync(fora, path.join(proj, "atalho"), "junction"); // junction: não precisa de administrador
  assert.equal(edicaoLivre(proj, path.join("atalho", "x.txt")), false);
  assert.equal(edicaoLivre(proj, path.join(proj, "atalho", "novo", "y.txt")), false);
});

test("identidade: e-mail e plano pelo account/read; sem login, null", async () => {
  const conta = (nome: string) => {
    const pasta = path.join(raiz, nome);
    fs.mkdirSync(pasta, { recursive: true });
    return { id: nome, pasta };
  };
  assert.deepEqual(await motorCodex.identidade!(conta("com-login")), { email: "c@x.com", plano: "plus" });
  assert.deepEqual(await motorCodex.identidade!(conta("semlogin")), { semLogin: true });
});
