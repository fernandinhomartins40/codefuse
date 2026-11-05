import { test } from "node:test";
import assert from "node:assert/strict";
import { tmpdir } from "node:os";
import type { Query, SDKMessage, Options } from "@anthropic-ai/claude-agent-sdk";
import { Sessao, MENSAGEM_RETOMADA, type Dependencias } from "./sessoes.js";
import { ambienteDoPerfil } from "./perfis.js";
import type { Perfil, Projeto } from "./config.js";

const perfil: Perfil = { id: "pessoal", nome: "Pessoal", pasta: "C:\\perfis\\pessoal" };
const projeto = (): Projeto => ({ id: "loja", nome: "Loja", pasta: tmpdir(), perfil: "pessoal", prioridade: 1 });

/** query falsa: cada chamada emite as mensagens da vez e registra as opções recebidas. */
function queryFalsa(rodadas: Partial<SDKMessage>[][]) {
  const chamadas: { prompt: string; options?: Options }[] = [];
  const query = ((p: { prompt: string; options?: Options }) => {
    chamadas.push(p);
    const msgs = rodadas[chamadas.length - 1] ?? [];
    return (async function* () {
      for (const m of msgs) yield m as SDKMessage;
    })() as unknown as Query;
  }) as NonNullable<Dependencias["query"]>;
  return { query, chamadas };
}

function limite(info: Record<string, unknown>): Partial<SDKMessage> {
  return { type: "rate_limit_event", session_id: "s1", rate_limit_info: info } as Partial<SDKMessage>;
}

test("limite rejeitado pausa, agenda retomada e retoma na mesma conta", async () => {
  const resetSeg = Math.floor(Date.now() / 1000) + 3600;
  const { query, chamadas } = queryFalsa([
    [limite({ status: "rejected", resetsAt: resetSeg, utilization: 1 })],
    [{ type: "result", subtype: "success", is_error: false, result: "Feito.", session_id: "s1" } as Partial<SDKMessage>],
  ]);
  const agendados: { fn: () => void; ms: number }[] = [];
  const s = new Sessao(projeto(), perfil, {}, { query, agendar: (fn, ms) => (agendados.push({ fn, ms }), () => {}) });
  const usos: [string, number][] = [];
  s.on("uso", (id: string, pct: number) => usos.push([id, pct]));

  await s.enviar("faz o checkout");

  assert.equal(s.status, "pausado_limite");
  assert.equal(s.pausadoAte, resetSeg * 1000);
  assert.equal(s.filaAtual[0], MENSAGEM_RETOMADA);
  assert.equal(s.perfil.id, "pessoal");
  assert.match(s.atividade, /^Retoma às \d\d:\d\d$/);
  assert.deepEqual(usos, [["pessoal", 100]]);
  assert.equal(agendados.length, 1);
  const esperado = resetSeg * 1000 - Date.now() + 60_000;
  assert.ok(Math.abs(agendados[0].ms - esperado) < 2000, `espera ${agendados[0].ms} perto de ${esperado}`);

  // Mensagem nova durante a pausa só entra na fila.
  await s.enviar("e depois o carrinho");
  assert.equal(chamadas.length, 1);
  assert.equal(s.filaAtual.length, 2);

  agendados[0].fn();
  await new Promise((r) => setImmediate(r));
  assert.equal(chamadas[1].prompt, MENSAGEM_RETOMADA);
  assert.equal(chamadas[1].options?.env?.CLAUDE_CONFIG_DIR, perfil.pasta);
  assert.equal(chamadas[1].options?.permissionMode, "acceptEdits");
  assert.equal(s.perfil.id, "pessoal");
});

test("limite rejeitado com créditos extras liberados não pausa", async () => {
  const { query } = queryFalsa([
    [
      limite({ status: "rejected", resetsAt: Date.now() + 3_600_000, utilization: 97, overageStatus: "allowed" }),
      { type: "result", subtype: "success", is_error: false, result: "Feito.", session_id: "s1" } as Partial<SDKMessage>,
    ],
  ]);
  let agendou = false;
  const s = new Sessao(projeto(), perfil, {}, { query, agendar: () => ((agendou = true), () => {}) });
  let uso = -1;
  s.on("uso", (_id: string, pct: number) => (uso = pct));

  await s.enviar("oi");

  assert.equal(s.status, "pronto");
  assert.equal(s.pausadoAte, undefined);
  assert.equal(agendou, false);
  assert.equal(uso, 97);
  assert.equal(s.atividade, "Feito.");
});

test("ambienteDoPerfil remove chaves e define CLAUDE_CONFIG_DIR", () => {
  process.env.ANTHROPIC_API_KEY = "x";
  process.env.ANTHROPIC_AUTH_TOKEN = "x";
  process.env.CLAUDE_CODE_OAUTH_TOKEN = "x";
  try {
    const env = ambienteDoPerfil(perfil);
    assert.equal(env.ANTHROPIC_API_KEY, undefined);
    assert.equal(env.ANTHROPIC_AUTH_TOKEN, undefined);
    assert.equal(env.CLAUDE_CODE_OAUTH_TOKEN, undefined);
    assert.equal(env.CLAUDE_CONFIG_DIR, perfil.pasta);
    assert.ok(env.PATH ?? env.Path, "mantém o resto do ambiente");
  } finally {
    delete process.env.ANTHROPIC_API_KEY;
    delete process.env.ANTHROPIC_AUTH_TOKEN;
    delete process.env.CLAUDE_CODE_OAUTH_TOKEN;
  }
});

test("modo api põe só a chave do cofre no ambiente; assinatura nunca", async () => {
  process.env.ANTHROPIC_API_KEY = "do-sistema";
  try {
    const { query, chamadas } = queryFalsa([[], []]);
    const lidas: string[] = [];
    const lerChave = (id: string) => (lidas.push(id), "sk-ant-do-cofre");
    const api = new Sessao({ ...projeto(), cobranca: "api" }, perfil, {}, { query, lerChave });
    await api.enviar("oi");
    assert.equal(chamadas[0].options?.env?.ANTHROPIC_API_KEY, "sk-ant-do-cofre");
    assert.equal(chamadas[0].options?.env?.CLAUDE_CONFIG_DIR, perfil.pasta);
    assert.deepEqual(lidas, ["loja"]);

    const assinatura = new Sessao(projeto(), perfil, {}, { query, lerChave });
    await assinatura.enviar("oi");
    assert.equal(chamadas[1].options?.env?.ANTHROPIC_API_KEY, undefined);
    assert.deepEqual(lidas, ["loja"], "nem lê o cofre em modo assinatura");
    assert.equal(JSON.stringify(api.resumo()).includes("sk-ant"), false, "a chave não aparece no resumo");
  } finally {
    delete process.env.ANTHROPIC_API_KEY;
  }
});

test("modo api sem chave dá erro claro e não roda", async () => {
  const { query, chamadas } = queryFalsa([]);
  const s = new Sessao({ ...projeto(), cobranca: "api" }, perfil, {}, { query, lerChave: () => undefined });
  await s.enviar("oi");
  assert.equal(chamadas.length, 0);
  assert.equal(s.status, "erro");
  assert.match(s.atividade, /sem chave/);
  assert.equal(s.filaAtual.length, 1, "a mensagem fica na fila");
});

test("modo api não alimenta o uso da conta", async () => {
  const { query } = queryFalsa([[limite({ status: "allowed", utilization: 0.9 })]]);
  const s = new Sessao({ ...projeto(), cobranca: "api" }, perfil, {}, { query, lerChave: () => "sk-ant-x" });
  let emitiu = false;
  s.on("uso", () => (emitiu = true));
  await s.enviar("oi");
  assert.equal(emitiu, false);
});

test("pausa por limite sobrevive ao reinício do servidor e retoma na mesma conta", async () => {
  const resetSeg = Math.floor(Date.now() / 1000) + 3600;
  const { query } = queryFalsa([[limite({ status: "rejected", resetsAt: resetSeg, utilization: 1 })]]);
  const antes = new Sessao(projeto(), perfil, {}, { query, agendar: () => () => {} });
  const salvos: ReturnType<Sessao["estadoSalvo"]>[] = [];
  antes.on("persistir", () => salvos.push(antes.estadoSalvo()));
  await antes.enviar("faz o checkout");
  await antes.enviar("e depois o carrinho");
  const salvo = JSON.parse(JSON.stringify(salvos.at(-1)));
  assert.deepEqual(salvo.pausa, { ate: resetSeg * 1000, fila: [MENSAGEM_RETOMADA, "e depois o carrinho"] });

  // Servidor reiniciado: nova Sessao a partir do estado.json.
  const depois = queryFalsa([[{ type: "result", subtype: "success", is_error: false, result: "Feito.", session_id: "s1" } as Partial<SDKMessage>]]);
  const agendados: (() => void)[] = [];
  const s = new Sessao(projeto(), perfil, salvo, { query: depois.query, agendar: (fn) => (agendados.push(fn), () => {}) });
  assert.equal(s.status, "pausado_limite");
  assert.equal(s.pausadoAte, resetSeg * 1000);
  assert.equal(agendados.length, 1);
  agendados[0]();
  await new Promise((r) => setImmediate(r));
  assert.equal(depois.chamadas[0].prompt, MENSAGEM_RETOMADA);
  assert.equal(depois.chamadas[0].options?.env?.CLAUDE_CONFIG_DIR, perfil.pasta);

  // Parar durante a pausa apaga a pausa salva.
  const p = new Sessao(projeto(), perfil, salvo, { query: depois.query, agendar: () => () => {} });
  let ultimo = p.estadoSalvo();
  p.on("persistir", () => (ultimo = p.estadoSalvo()));
  p.parar();
  assert.equal(ultimo.pausa, undefined);
});
