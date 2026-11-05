// Verificação manual do motor de voz (RF-18): npx tsx src/voz/verificar.ts [arquivo.wav ...]
import { createRequire } from "node:module";
import { join } from "node:path";
import { criarTranscritor } from "./transcricao.js";

const { readWave } = createRequire(import.meta.url)("sherpa-onnx-node") as {
  readWave: (arquivo: string) => { samples: Float32Array; sampleRate: number };
};

const t = criarTranscritor();
if (t.estadoModelo().estado !== "pronto") {
  console.log(`Baixando o modelo para ${t.pasta}`);
  await t.baixarModelo((p) => process.stdout.write(`\r${p}%`));
  console.log("\nModelo pronto.");
}

const inicio = performance.now();
await t.carregar();
console.log(`Carregamento: ${Math.round(performance.now() - inicio)} ms`);

const arquivos = process.argv.slice(2);
if (!arquivos.length) arquivos.push(join(t.pasta, "test_wavs", "en.wav"));
try {
  for (const arquivo of arquivos) {
    const { samples, sampleRate } = readWave(arquivo);
    const { texto, ms } = await t.transcrever(samples, sampleRate);
    console.log(`${arquivo} (${(samples.length / sampleRate).toFixed(1)} s de áudio, ${sampleRate} Hz)\n  ${ms} ms: ${texto}`);
  }
} finally {
  await t.descarregar();
}
