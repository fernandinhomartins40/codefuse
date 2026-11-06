import assert from "node:assert/strict";
import { test } from "node:test";
import { MSG_SEM_LOGIN, criarMotorClaude } from "./claude.js";
import type { EventosTurno } from "./contrato.js";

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
