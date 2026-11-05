// Verificação manual do motor de fala: npx tsx src/voz/verificar-fala.ts [pasta-dos-wavs] [frase]
// Baixa as 6 vozes, mede carregamento/síntese, grava WAV 16-bit e transcreve de volta com o Parakeet.
import { mkdirSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";
import { VOZES_PIPER } from "../jarvis/contratos.js";
import { criarFala } from "./fala.js";
import { criarTranscritor } from "./transcricao.js";

const { writeWave } = createRequire(import.meta.url)("sherpa-onnx-node") as {
  writeWave: (arquivo: string, obj: { samples: Float32Array; sampleRate: number }) => boolean;
};

const saida = process.argv[2] ?? "vozes";
const frase =
  process.argv[3] ?? "Oi, Luiz. O Financeiro terminou os testes e a Loja está esperando sua permissão para rodar npm install.";
mkdirSync(saida, { recursive: true });

const transcritor = criarTranscritor();
const ms = (t0: number) => Math.round(performance.now() - t0);

for (const voz of VOZES_PIPER) {
  const fala = criarFala({ voz });
  if (fala.estado().estado !== "pronto") {
    process.stdout.write(`Baixando ${voz}...`);
    await fala.baixar();
    console.log(" ok");
  }
  let t0 = performance.now();
  await fala.carregar();
  const carga = ms(t0);
  t0 = performance.now();
  const audio = await fala.sintetizar(frase);
  const primeira = ms(t0);
  t0 = performance.now();
  await fala.sintetizar(frase);
  const seguinte = ms(t0);
  await fala.descarregar();
  const dur = audio.amostras.length / audio.taxa;
  writeWave(join(saida, `${voz}.wav`), { samples: audio.amostras, sampleRate: audio.taxa });
  const { texto } = await transcritor.transcrever(audio.amostras, audio.taxa);
  console.log(
    `${voz} | carga ${carga} ms | síntese ${primeira}/${seguinte} ms | ${dur.toFixed(2)} s @ ${audio.taxa} Hz | razão ${(seguinte / 1000 / dur).toFixed(3)}\n  -> ${texto}`,
  );
}
await transcritor.descarregar();
