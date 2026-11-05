import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readdirSync, rmSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { criarTranscritor, pastaModelosPadrao } from "./transcricao.js";

const vazia = mkdtempSync(join(tmpdir(), "painel-voz-"));
after(() => rmSync(vazia, { recursive: true, force: true }));

test("pasta vazia: modelo ausente", () => {
  assert.deepEqual(criarTranscritor(vazia).estadoModelo(), { estado: "ausente", progresso: 0 });
});

test("transcrever sem modelo dá erro claro", async () => {
  await assert.rejects(criarTranscritor(vazia).transcrever(new Float32Array(16000)), /Modelo de voz ausente/);
});

const real = criarTranscritor(pastaModelosPadrao());
const pronto = real.estadoModelo().estado === "pronto";

test("transcreve um wav de test_wavs", { skip: !pronto && "modelo não baixado" }, async () => {
  const { readWave } = createRequire(import.meta.url)("sherpa-onnx-node") as {
    readWave: (arquivo: string) => { samples: Float32Array; sampleRate: number };
  };
  const pasta = join(real.pasta, "test_wavs");
  const wav = existsSync(join(pasta, "en.wav")) ? "en.wav" : readdirSync(pasta).find((a) => a.endsWith(".wav"))!;
  const { samples, sampleRate } = readWave(join(pasta, wav));
  try {
    const { texto, ms } = await real.transcrever(samples, sampleRate);
    assert.ok(texto.length > 10, `texto curto demais: "${texto}"`);
    assert.ok(ms >= 0);
  } finally {
    await real.descarregar();
  }
});
