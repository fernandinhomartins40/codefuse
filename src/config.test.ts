import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { gravarAtomico, migrarEstado } from "./config.js";

test("gravarAtomico troca o arquivo inteiro e não deixa temporário, nem quando falha", () => {
  const dir = mkdtempSync(join(tmpdir(), "painel-"));
  const arquivo = join(dir, "sub", "estado.json");
  gravarAtomico(arquivo, "{}");
  gravarAtomico(arquivo, '{"a":1}');
  assert.equal(readFileSync(arquivo, "utf8"), '{"a":1}');
  assert.deepEqual(readdirSync(join(dir, "sub")), ["estado.json"]);

  const pasta = join(dir, "ocupado");
  mkdirSync(pasta);
  writeFileSync(join(pasta, "x"), "");
  assert.throws(() => gravarAtomico(pasta, "{}")); // rename sobre uma pasta falha
  assert.deepEqual(readdirSync(dir).sort(), ["ocupado", "sub"]);
});

test("estado.json antigo (por projeto) vira o estado do agente claude; o novo fica como está", () => {
  const log = [{ tipo: "voce" as const, texto: "oi", quando: 1 }];
  const antigo = { loja: { sessionId: "s1", log, pausa: { ate: 5, fila: ["x"] } }, vazio: {}, quebrado: null };
  assert.deepEqual(migrarEstado(antigo), { loja: { claude: { sessionId: "s1", log, pausa: { ate: 5, fila: ["x"] } } }, vazio: { claude: {} } });
  const novo = { loja: { claude: { sessionId: "s1" }, codex: { sessionId: "c1", copia: "C:\wt" } } };
  assert.deepEqual(migrarEstado(novo), novo);
  assert.deepEqual(migrarEstado("lixo"), {});
});
