import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { VOZ_PADRAO, VOZES } from "../jarvis/contratos.js";
import { criarFala, metadadosOnnx, nomeModeloVoz, urlModeloVoz } from "./fala.js";

const vazia = mkdtempSync(join(tmpdir(), "painel-fala-"));
after(() => rmSync(vazia, { recursive: true, force: true }));

test("pasta vazia: voz ausente", () => {
  const fala = criarFala({ pastaModelos: vazia });
  assert.deepEqual(fala.estado(), { estado: "ausente", progresso: 0 });
  assert.equal(fala.vozAtual(), VOZ_PADRAO);
  assert.deepEqual(criarFala({ pastaModelos: vazia, voz: "miro-high" }).estado(), { estado: "ausente", progresso: 0 });
});

test("metadados anexados ao ONNX: campo 14 com chave e valor", () => {
  assert.deepEqual([...metadadosOnnx({ a: "bc" })], [0x72, 7, 0x0a, 1, 0x61, 0x12, 2, 0x62, 0x63]);
});

test("sintetizar sem modelo dá erro claro", async () => {
  await assert.rejects(criarFala({ pastaModelos: vazia, voz: "miro-high" }).sintetizar("Oi"), /Voz miro-high ausente/);
  await assert.rejects(criarFala({ pastaModelos: vazia }).sintetizar("Oi"), /Voz super-3 ausente/);
});

const real = criarFala();
const sherpa1 = (createRequire(import.meta.url)("sherpa-onnx-node/package.json") as { version: string }).version.startsWith("1.");
const pular = real.estado().estado !== "pronto" ? "voz não baixada" : !sherpa1 && "Piper precisa do sherpa-onnx-node 1.x";

test("sintetiza uma frase", { skip: pular }, async () => {
  try {
    const vazio = await real.sintetizar("");
    assert.equal(vazio.amostras.length, 0);
    const { amostras, taxa } = await real.sintetizar("Oi, Luiz. Os testes terminaram.");
    assert.equal(taxa, 24000); // Canora
    const dur = amostras.length / taxa;
    assert.ok(dur > 1 && dur < 6, `duração implausível: ${dur} s`);
    const rapido = await real.sintetizar("Oi, Luiz. Os testes terminaram.", 2);
    assert.ok(rapido.amostras.length < amostras.length * 0.75, "velocidade 2 não encurtou o áudio");
  } finally {
    await real.descarregar();
  }
});

test("Kokoro: vozes novas usam o pacote pronto do sherpa-onnx e começam ausentes", () => {
  assert.equal(nomeModeloVoz("kokoro-alex"), "kokoro-multi-lang-v1_0");
  assert.equal(nomeModeloVoz("kokoro-santa"), nomeModeloVoz("kokoro-dora"), "as três dividem um modelo");
  assert.equal(urlModeloVoz("kokoro-alex"), "https://github.com/k2-fsa/sherpa-onnx/releases/download/tts-models/kokoro-multi-lang-v1_0.tar.bz2");
  assert.deepEqual(criarFala({ pastaModelos: vazia, voz: "kokoro-alex" }).estado(), { estado: "ausente", progresso: 0 });
  assert.ok(VOZES.includes("kokoro-alex") && VOZ_PADRAO === "super-3", "Kokoro é opção; a voz padrão não muda");
});
