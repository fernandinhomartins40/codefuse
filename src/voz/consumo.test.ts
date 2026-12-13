import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { criarConsumo } from "./consumo.js";

const pasta = mkdtempSync(join(tmpdir(), "codefuse-consumo-"));
after(() => rmSync(pasta, { recursive: true, force: true }));

test("conta as chamadas do dia, guarda no arquivo e zera na virada", () => {
  let agora = new Date(2026, 11, 13, 23, 59);
  const arquivo = join(pasta, "consumo.json");
  const c = criarConsumo(arquivo, () => agora);
  assert.equal(c.hoje(), 0);
  c.registrar();
  c.registrar();
  assert.equal(c.hoje(), 2);
  assert.equal(criarConsumo(arquivo, () => agora).hoje(), 2, "relido do arquivo");
  agora = new Date(2026, 11, 14, 0, 1);
  assert.equal(c.hoje(), 0);
  assert.equal(criarConsumo(arquivo, () => agora).hoje(), 0, "o arquivo de ontem não vale hoje");
});
