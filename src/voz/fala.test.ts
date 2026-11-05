import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { criarFala } from "./fala.js";

const vazia = mkdtempSync(join(tmpdir(), "painel-fala-"));
after(() => rmSync(vazia, { recursive: true, force: true }));

test("pasta vazia: voz ausente", () => {
  const fala = criarFala({ pastaModelos: vazia });
  assert.deepEqual(fala.estado(), { estado: "ausente", progresso: 0 });
  assert.equal(fala.vozAtual(), "faber-medium");
});

test("sintetizar sem modelo dá erro claro", async () => {
  await assert.rejects(criarFala({ pastaModelos: vazia }).sintetizar("Oi"), /Voz faber-medium ausente/);
});

const real = criarFala();
const sherpa1 = (createRequire(import.meta.url)("sherpa-onnx-node/package.json") as { version: string }).version.startsWith("1.");
const pular = real.estado().estado !== "pronto" ? "voz não baixada" : !sherpa1 && "Piper precisa do sherpa-onnx-node 1.x";

test("sintetiza uma frase", { skip: pular }, async () => {
  try {
    const vazio = await real.sintetizar("");
    assert.equal(vazio.amostras.length, 0);
    const { amostras, taxa } = await real.sintetizar("Oi, Luiz. Os testes terminaram.");
    assert.equal(taxa, 22050);
    const dur = amostras.length / taxa;
    assert.ok(dur > 1 && dur < 6, `duração implausível: ${dur} s`);
    const rapido = await real.sintetizar("Oi, Luiz. Os testes terminaram.", 2);
    assert.ok(rapido.amostras.length < amostras.length * 0.75, "velocidade 2 não encurtou o áudio");
  } finally {
    await real.descarregar();
  }
});
