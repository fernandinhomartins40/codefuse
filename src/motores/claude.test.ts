import assert from "node:assert/strict";
import { test } from "node:test";
import { MSG_SEM_LOGIN, MSG_CHAVE_RECUSADA, criarMotorClaude } from "./claude.js";
import { SEM_LOGIN as SEM_LOGIN_CODEX, ambienteCodex } from "./codex.js";
import { MSG_SEM_LOGIN as MSG_SEM_LOGIN_AGY, ambienteAntigravity } from "./antigravity.js";
import type { EventosTurno } from "./contrato.js";
import { ambienteDoPerfil } from "../perfis.js";

const eventos: EventosTurno = {
  sessao() {},
  texto() {},
  ferramenta() {},
  pedirPermissao: async () => ({ permitir: false }),
  limite() {},
};
const turno = { texto: "oi", pasta: ".", conta: { id: "c", pasta: "." }, sinal: new AbortController().signal, eventos };

test("conta sem login vira a mensagem em português, venha por exceção ou por result", async () => {
  const lanca = criarMotorClaude((() => {
    throw new Error("Claude Code returned an error result: Not logged in · Please run /login");
  }) as never);
  assert.equal((await lanca.executarTurno(turno)).erro, MSG_SEM_LOGIN);

  const result = criarMotorClaude((() =>
    (async function* () {
      yield { type: "result", subtype: "success", is_error: true, result: "Not logged in · Please run /login", session_id: "s" };
    })()) as never);
  assert.equal((await result.executarTurno(turno)).erro, MSG_SEM_LOGIN);
});

test("outro erro continua aparecendo com o detalhe", async () => {
  const lanca = criarMotorClaude((() => {
    throw new Error("disco cheio");
  }) as never);
  assert.equal((await lanca.executarTurno(turno)).erro, "Erro: disco cheio");
});

test("aviso de login ou de chave do SDK não vira texto da conversa; o erro sai em português", async () => {
  const casos = [
    ["Not logged in · Please run /login", MSG_SEM_LOGIN],
    ["Invalid API key · Fix external API key", MSG_CHAVE_RECUSADA],
  ] as const;
  for (const [aviso, esperado] of casos) {
    const textos: string[] = [];
    const motor = criarMotorClaude((() =>
      (async function* () {
        yield { type: "assistant", message: { content: [{ type: "text", text: "Olá" }, { type: "text", text: aviso }] }, session_id: "s" };
        yield { type: "result", subtype: "success", is_error: true, result: aviso, session_id: "s" };
      })()) as never);
    const r = await motor.executarTurno({ ...turno, eventos: { ...eventos, texto: (t) => textos.push(t) } });
    assert.equal(r.erro, esperado);
    assert.deepEqual(textos, ["Olá"]);
  }
});

test("as três mensagens de sem login dizem 'sem login' (o painel mostra o botão Entrar)", () => {
  for (const m of [MSG_SEM_LOGIN, SEM_LOGIN_CODEX, MSG_SEM_LOGIN_AGY]) assert.match(m, /sem login/);
});

test("sessão filha não herda a sessão do Claude Code que abriu o codefuse nem o redirecionamento de host", () => {
  const herdadas = { CLAUDECODE: "1", CLAUDE_CODE_SESSION_ID: "mae", CLAUDE_CODE_ENTRYPOINT: "cli", CLAUDE_CODE_USE_BEDROCK: "1", ANTHROPIC_BASE_URL: "http://x", OPENAI_BASE_URL: "http://x", GOOGLE_GENAI_USE_VERTEXAI: "1", CLAUDE_CODE_GIT_BASH_PATH: "C:/bash.exe" };
  Object.assign(process.env, herdadas);
  try {
    const claude = ambienteDoPerfil({ pasta: "C:/conta" });
    const codex = ambienteCodex({ id: "c", pasta: "C:/conta" });
    const agy = ambienteAntigravity();
    for (const env of [claude, codex, agy] as Record<string, string | undefined>[]) {
      for (const v of ["CLAUDECODE", "CLAUDE_CODE_SESSION_ID", "CLAUDE_CODE_ENTRYPOINT", "CLAUDE_CODE_USE_BEDROCK"]) assert.equal(env[v], undefined, v);
      assert.equal(env.CLAUDE_CODE_GIT_BASH_PATH, "C:/bash.exe", "configuração da máquina fica");
      assert.ok(env.PATH ?? env.Path, "mantém o resto do ambiente");
    }
    assert.equal(claude.ANTHROPIC_BASE_URL, undefined);
    assert.equal(codex.OPENAI_BASE_URL, undefined);
    assert.equal(agy.GOOGLE_GENAI_USE_VERTEXAI, undefined);
    assert.equal(claude.CLAUDE_CONFIG_DIR, "C:/conta");
    assert.equal(claude.CLAUDE_AGENT_SDK_CLIENT_APP, "codefuse/1.0");
  } finally {
    for (const k of Object.keys(herdadas)) delete process.env[k];
  }
});

test("MCP do codefuse vai em mcpServers com a chave no cabeçalho e as ferramentas liberadas", async () => {
  let opcoes: any;
  const m = criarMotorClaude(((q: any) => ((opcoes = q.options), (async function* () {})())) as never);
  await m.executarTurno({ ...turno, mcp: { url: "http://127.0.0.1:1/mcp", chave: "k" } });
  assert.deepEqual(opcoes.mcpServers.codefuse, { type: "http", url: "http://127.0.0.1:1/mcp", headers: { Authorization: "Bearer k" }, timeout: 1_800_000 });
  assert.deepEqual(opcoes.allowedTools, ["mcp__codefuse"]);
  await m.executarTurno(turno);
  assert.equal(opcoes.mcpServers, undefined);
});

test("uso do turno vem do result: entrada soma o cache, custo em dólar", async () => {
  const m = criarMotorClaude((() =>
    (async function* () {
      yield { type: "result", subtype: "success", is_error: false, result: "ok", session_id: "s", total_cost_usd: 0.25,
        usage: { input_tokens: 100, output_tokens: 40, cache_read_input_tokens: 800, cache_creation_input_tokens: 100 } };
    })()) as never);
  assert.deepEqual((await m.executarTurno(turno)).uso, { tokensEntrada: 1000, tokensSaida: 40, tokensCache: 800, usd: 0.25 });
});
