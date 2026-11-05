// Verificação manual do detector de fala: npx tsx src/voz/verificar-vad.ts frase1.wav [frase2.wav ...]
// Monta silêncio + frases separadas por 1,5 s de silêncio, com ruído leve, e alimenta em pedaços de 20 ms.
// Mede a latência de início/fim, o custo por alimentar() e transcreve cada trecho entregue.
import { createRequire } from "node:module";
import { join } from "node:path";
import { criarTranscritor } from "./transcricao.js";
import { criarVad } from "./vad.js";

const { readWave, LinearResampler } = createRequire(import.meta.url)("sherpa-onnx-node") as {
  readWave: (arquivo: string) => { samples: Float32Array; sampleRate: number };
  LinearResampler: new (de: number, para: number) => { flush: (s: Float32Array) => Float32Array };
};
const TAXA = 16000;
const t = criarTranscritor();
const arquivos = process.argv.slice(2);
if (!arquivos.length) arquivos.push(join(t.pasta, "test_wavs", "en.wav"), join(t.pasta, "test_wavs", "es.wav"));

// Limites reais da fala em cada wav (o TTS deixa silêncio nas pontas): primeira/última janela de 10 ms com energia.
function limites(a: Float32Array) {
  const j = 160;
  const ativa = (i: number) => Math.sqrt(a.subarray(i, i + j).reduce((s, x) => s + x * x, 0) / j) > 0.01;
  let ini = 0;
  while (ini < a.length && !ativa(ini)) ini += j;
  let fim = a.length - j;
  while (fim > ini && !ativa(fim)) fim -= j;
  return [ini, fim + j];
}

const partes: Float32Array[] = [new Float32Array(TAXA)];
const falas: { ini: number; fim: number; arquivo: string }[] = [];
let pos = TAXA;
for (const arquivo of arquivos) {
  const wav = readWave(arquivo);
  const samples = wav.sampleRate === TAXA ? wav.samples : new LinearResampler(wav.sampleRate, TAXA).flush(wav.samples);
  const [ini, fim] = limites(samples);
  falas.push({ ini: pos + ini, fim: pos + fim, arquivo });
  partes.push(samples, new Float32Array(TAXA * 1.5));
  pos += samples.length + TAXA * 1.5;
}
const audio = new Float32Array(pos);
let o = 0;
for (const p of partes) {
  audio.set(p, o);
  o += p.length;
}
let semente = 1;
for (let i = 0; i < audio.length; i++) {
  semente = (semente * 1103515245 + 12345) & 0x7fffffff;
  audio[i] += ((semente / 0x7fffffff) * 2 - 1) * 0.003; // ruído leve (~-55 dBFS)
}

const vad = criarVad();
if (vad.estado().estado !== "pronto") await vad.baixar();
await vad.carregar();

let lido = 0;
const inicios: number[] = [];
const trechos: { ate: number; audio: Float32Array }[] = [];
const seg = vad.criarSegmentador({
  inicioFala: () => inicios.push(lido),
  fimFala: (a) => trechos.push({ ate: lido, audio: a }),
});
const custos: number[] = [];
const PEDACO = TAXA / 50;
for (; lido < audio.length; ) {
  const pedaco = audio.subarray(lido, lido + PEDACO);
  lido += pedaco.length; // o evento disparado aqui só seria visto depois deste pedaço chegar
  const t0 = performance.now();
  seg.alimentar(pedaco);
  custos.push(performance.now() - t0);
}
custos.sort((a, b) => a - b);
const ms = (n: number) => `${Math.round((n / TAXA) * 1000)} ms`;
console.log(`alimentar() de 20 ms: mediana ${custos[custos.length >> 1].toFixed(3)} ms, p99 ${custos[Math.floor(custos.length * 0.99)].toFixed(3)} ms, máx ${custos.at(-1)!.toFixed(3)} ms`);
console.log(`inícios: ${inicios.length}, trechos: ${trechos.length} (esperado ${falas.length})`);

await t.carregar();
try {
  for (let i = 0; i < Math.max(falas.length, trechos.length); i++) {
    const f = falas[i];
    const tr = trechos[i];
    console.log(`\n${f?.arquivo ?? "(trecho extra)"}: fala de ${f ? ms(f.fim - f.ini) : "?"}`);
    if (f && inicios[i] !== undefined) console.log(`  inicioFala ${ms(inicios[i] - f.ini)} após o começo da fala`);
    if (!tr) continue;
    if (f) console.log(`  fimFala ${ms(tr.ate - f.fim)} após o fim da fala; trecho de ${ms(tr.audio.length)}`);
    const { texto } = await t.transcrever(tr.audio);
    console.log(`  transcrição: ${texto}`);
  }
} finally {
  await t.descarregar();
}
