import { test } from "node:test";
import assert from "node:assert/strict";
import { tmpdir } from "node:os";
import type { Query, SDKMessage } from "@anthropic-ai/claude-agent-sdk";
import { Sessao } from "./sessoes.js";
import { criarMotorClaude } from "./motores/claude.js";
import { reavaliarEspera } from "./prioridade.js";
import type { Perfil } from "./config.js";
import type { Cobranca } from "./tipos.js";

const pessoal: Perfil = { id: "pessoal", nome: "Pessoal", pasta: "C:\\perfis\\pessoal", provedor: "claude" };
const empresa: Perfil = { id: "empresa", nome: "Empresa", pasta: "C:\\perfis\\empresa", provedor: "claude" };

function montar(id: string, prioridade: number, perfil: Perfil, cobranca: Cobranca = "assinatura") {
  const prompts: string[] = [];
  const query = ((p: { prompt: string }) => {
    prompts.push(p.prompt.split("\n\n(")[0]); // sem a regra do português
    return (async function* () {
      yield { type: "result", subtype: "success", is_error: false, result: "Feito.", session_id: id } as SDKMessage;
    })() as unknown as Query;
  }) as NonNullable<Parameters<typeof criarMotorClaude>[0]>;
  const projeto = { id, nome: id, pasta: tmpdir(), prioridade, agentes: [{ provedor: "claude" as const, perfil: perfil.id, cobranca }] };
  const s = new Sessao(projeto, projeto.agentes[0], perfil, criarMotorClaude(query), {}, { lerChave: () => "sk-ant-teste" });
  return { s, prompts };
}

const tick = () => new Promise((r) => setImmediate(r));

test("acima de 80% só a prioridade mais alta da conta roda; abaixo de 80% libera", async () => {
  const a = montar("a", 1, pessoal);
  const b = montar("b", 2, pessoal);
  const c = montar("c", 3, pessoal, "api");
  const d = montar("d", 5, empresa);
  const todas = [a.s, b.s, c.s, d.s];
  const uso = new Map([["pessoal", 85], ["empresa", 90]]);
  const liberados = new Set<string>();
  const avisos: string[] = [];
  b.s.on("atencao", (motivo: string) => avisos.push(motivo));

  reavaliarEspera(todas, uso, liberados);
  await a.s.enviar("oi");
  await b.s.enviar("oi");
  await c.s.enviar("oi");
  await d.s.enviar("oi");

  assert.equal(a.s.status, "pronto");
  assert.equal(b.s.status, "em_espera");
  assert.equal(b.s.atividade, "Em espera: conta Pessoal acima de 80%");
  assert.equal(b.prompts.length, 0);
  assert.equal(c.s.status, "pronto", "modo api ignora a espera");
  assert.equal(d.s.status, "pronto", "único projeto em assinatura da conta é o de prioridade mais alta");

  await b.s.enviar("mais uma");
  assert.deepEqual(avisos, ["espera"], "avisa uma vez por entrada em espera");

  uso.set("pessoal", 60);
  reavaliarEspera(todas, uso, liberados);
  await tick();
  assert.deepEqual(b.prompts, ["oi", "mais uma"]);
  assert.equal(b.s.status, "pronto");
  for (const s of todas) assert.equal(s.perfil.id, s.agente.perfil, "perfil nunca muda");
  assert.equal(b.s.perfil.id, "pessoal");
});

test("turno em andamento não é interrompido; a próxima mensagem espera", async () => {
  const a = montar("a", 1, pessoal);
  const b = montar("b", 2, pessoal);
  const uso = new Map<string, number>();
  const turno = b.s.enviar("primeira");
  await b.s.enviar("segunda"); // entra na fila durante o turno
  uso.set("pessoal", 81);
  reavaliarEspera([a.s, b.s], uso, new Set());
  await turno;
  assert.deepEqual(b.prompts, ["primeira"]);
  assert.equal(b.s.status, "em_espera");
});

test("rodar mesmo assim libera até o uso cair e subir de novo", async () => {
  const a = montar("a", 1, pessoal);
  const b = montar("b", 2, pessoal);
  const todas = [a.s, b.s];
  const uso = new Map([["pessoal", 90]]);
  const liberados = new Set<string>();
  reavaliarEspera(todas, uso, liberados);
  await b.s.enviar("um");
  assert.equal(b.s.status, "em_espera");

  liberados.add("b:claude"); // por agente: <projeto>:<provedor>
  reavaliarEspera(todas, uso, liberados);
  await tick();
  assert.deepEqual(b.prompts, ["um"]);

  uso.set("pessoal", 95); // subir dentro da mesma faixa não segura de novo
  reavaliarEspera(todas, uso, liberados);
  await b.s.enviar("dois");
  assert.deepEqual(b.prompts, ["um", "dois"]);

  uso.set("pessoal", 10);
  reavaliarEspera(todas, uso, liberados);
  uso.set("pessoal", 85);
  reavaliarEspera(todas, uso, liberados);
  await b.s.enviar("três");
  assert.equal(b.s.status, "em_espera");
  assert.deepEqual(b.prompts, ["um", "dois"]);
});

test("sem dado de uso (conta renovada) ninguém espera", async () => {
  const a = montar("a", 1, pessoal);
  const b = montar("b", 2, pessoal);
  reavaliarEspera([a.s, b.s], new Map(), new Set());
  await b.s.enviar("oi");
  assert.equal(b.s.status, "pronto");
});
