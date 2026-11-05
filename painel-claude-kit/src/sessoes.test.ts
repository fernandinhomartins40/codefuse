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
