import { test } from "node:test";
import assert from "node:assert/strict";
import { Sessao } from "./sessoes.js";
import { lerHook, sessaoDoHook, type HookRecebido } from "./hooks.js";
import type { Perfil } from "./config.js";

const perfil: Perfil = { id: "pessoal", nome: "Pessoal", pasta: "C:\\perfis\\pessoal" };
const nova = (id: string, pasta: string, sessionId?: string) =>
  new Sessao({ id, nome: id, pasta, perfil: "pessoal", prioridade: 1 }, perfil, { sessionId }, { lerChave: () => undefined });

test("lerHook valida o corpo", () => {
  assert.equal(typeof lerHook(null), "string");
  assert.equal(typeof lerHook({ session_id: "a", cwd: "C:\\x", hook_event_name: "PreToolUse" }), "string");
  assert.equal(typeof lerHook({ session_id: "a", cwd: "C:\\x", hook_event_name: "Notification" }), "string");
  const h = lerHook({ session_id: "a", cwd: "C:\\x", hook_event_name: "Stop", last_assistant_message: " Feito. " });
  assert.deepEqual(h, { session_id: "a", cwd: "C:\\x", hook_event_name: "Stop", mensagem: "Feito." });
});

test("hook associa pelo cwd normalizado e descarta session_id do painel", () => {
  const loja = nova("loja", "C:\\dev\\Loja", "sessao-do-painel");
  const fin = nova("fin", "C:\\dev\\financeiro");
  const hook = (cwd: string, session_id = "externa"): HookRecebido => ({ session_id, cwd, hook_event_name: "Stop", mensagem: "" });

  assert.equal(sessaoDoHook(hook("c:\\DEV\\loja\\"), [loja, fin]), loja);
  assert.equal(sessaoDoHook(hook("C:/dev/financeiro"), [loja, fin]), fin);
  assert.equal(sessaoDoHook(hook("C:\\dev\\outro"), [loja, fin]), undefined);
  assert.equal(sessaoDoHook(hook("C:\\dev\\loja\\src"), [loja, fin]), undefined, "subpasta não conta");
  assert.equal(sessaoDoHook(hook("C:\\dev\\loja", "sessao-do-painel"), [loja, fin]), undefined);
});

test("marcarExterna mostra no projeto e avisa", () => {
  const loja = nova("loja", "C:\\dev\\loja");
  const avisos: string[] = [];
  loja.on("atencao", (motivo: string, texto: string) => avisos.push(`${motivo}:${texto}`));
  loja.marcarExterna("Stop", "Pronto.");
  loja.marcarExterna("Notification", "Claude precisa da sua permissão");
  assert.deepEqual(avisos, ["externa:loja terminou no VS Code", "externa:Claude precisa da sua permissão"]);
  assert.equal(loja.resumo().externa?.evento, "Notification");
  assert.equal(loja.status, "parado", "não mexe no estado da sessão do painel");
});
