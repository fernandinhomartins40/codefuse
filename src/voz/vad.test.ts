import assert from "node:assert/strict";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { NOME_MODELO, pastaModelosPadrao } from "./transcricao.js";
import { criarVad } from "./vad.js";

const vazia = mkdtempSync(join(tmpdir(), "painel-vad-"));
after(() => rmSync(vazia, { recursive: true, force: true }));

test("pasta vazia: detector ausente", () => {
  assert.deepEqual(criarVad({ pastaModelos: vazia }).estado(), { estado: "ausente", progresso: 0 });
});

test("sem modelo dá erro claro", async () => {
  const v = criarVad({ pastaModelos: vazia });
  await assert.rejects(v.carregar(), /Detector de fala ausente/);
  assert.throws(() => v.criarSegmentador({ inicioFala() {}, fimFala() {} }), /Detector de fala ausente/);
});

// Usa os wavs que vêm com o modelo de transcrição (data/modelos não vai para o git).
const wavs = join(pastaModelosPadrao(), NOME_MODELO, "test_wavs");
const vad = criarVad();
const pular = vad.estado().estado !== "pronto" ? "detector não baixado" : !existsSync(join(wavs, "en.wav")) ? "test_wavs ausentes" : false;
const TAXA = 16000;
const silencio = (s: number) => new Float32Array(TAXA * s);
type Sherpa = {
  readWave: (a: string) => { samples: Float32Array; sampleRate: number };
  LinearResampler: new (de: number, para: number) => { flush: (s: Float32Array) => Float32Array };
};
// Os test_wavs são de 24 kHz; o segmentador recebe 16 kHz.
function ler(nome: string) {
  const sherpa = createRequire(import.meta.url)("sherpa-onnx-node") as Sherpa;
  const { samples, sampleRate } = sherpa.readWave(join(wavs, nome));
  return sampleRate === TAXA ? samples : new sherpa.LinearResampler(sampleRate, TAXA).flush(samples);
}

function rodar(...partes: Float32Array[]) {
  const r = { inicios: 0, trechos: [] as number[] };
  const seg = vad.criarSegmentador({ inicioFala: () => r.inicios++, fimFala: (a) => r.trechos.push(a.length / TAXA) });
  for (const p of partes) for (let i = 0; i < p.length; i += 320) seg.alimentar(p.subarray(i, i + 320));
  return r;
}

test("silêncio não dispara nada", { skip: pular }, () => {
  assert.deepEqual(rodar(silencio(3)), { inicios: 0, trechos: [] });
});

test("uma frase: um inicioFala e um fimFala com a duração da fala", { skip: pular }, () => {
  const en = ler("en.wav");
  const r = rodar(silencio(1), en, silencio(1.5));
  assert.equal(r.inicios, 1);
  assert.equal(r.trechos.length, 1);
  // o wav tem folga de silêncio nas pontas e o trecho ganha 500 ms de margem
  assert.ok(Math.abs(r.trechos[0] - en.length / TAXA) < 0.8, `trecho de ${r.trechos[0]} s, wav de ${en.length / TAXA} s`);
});

test("duas frases separadas por 1,5 s: dois trechos", { skip: pular }, () => {
  const r = rodar(silencio(1), ler("en.wav"), silencio(1.5), ler("es.wav"), silencio(1.5));
  assert.equal(r.inicios, 2);
  assert.equal(r.trechos.length, 2);
});

test("ligar e desligar o microfone reaproveita o detector (R5-01)", { skip: vad.estado().estado !== "pronto" && "detector não baixado" }, async () => {
  const v = criarVad();
  for (let i = 0; i < 20; i++) {
    await v.carregar();
    const seg = v.criarSegmentador({ inicioFala() {}, fimFala() {} });
    seg.alimentar(silencio(0.1));
    seg.reiniciar();
  }
  assert.equal(v.detectoresCriados(), 1);
  // dois microfones ao mesmo tempo precisam de dois detectores
  const a = v.criarSegmentador({ inicioFala() {}, fimFala() {} });
  const b = v.criarSegmentador({ inicioFala() {}, fimFala() {} });
  assert.equal(v.detectoresCriados(), 2);
  a.reiniciar();
  b.reiniciar();
});

test("o trecho entregue é o microfone cru, com o começo da fala; o realce só alimenta o detector", { skip: pular }, () => {
  const fala = ler("en.wav");
  const entrada = new Float32Array(TAXA + fala.length + TAXA * 1.5);
  entrada.set(fala, TAXA);
  // Silêncio digital, depois ruído acima da porta: passa pelo caminho sem e com realce.
  for (let i = TAXA / 2; i < entrada.length; i++) entrada[i] += (((i * 7919) % 1000) / 500 - 1) * 0.01;
  const vistos: Float32Array[] = [];
  const trechos: Float32Array[] = [];
  const v = criarVad({ aceitarTrecho: (a) => (vistos.push(a), true) });
  const seg = v.criarSegmentador({ inicioFala() {}, fimFala: (a) => trechos.push(a) });
  for (let i = 0; i < entrada.length; i += 640) seg.alimentar(entrada.slice(i, i + 640));
  seg.reiniciar();
  assert.equal(trechos.length, 1);
  assert.equal(vistos[0], trechos[0], "o locutor recebe o mesmo áudio cru");
  const t = trechos[0];
  let em = -1;
  for (let o = 0; o + t.length <= entrada.length && em < 0; o++) if (t[0] === entrada[o] && t.every((x, i) => x === entrada[o + i])) em = o;
  assert.ok(em >= 0, "o trecho é uma fatia exata do microfone");
  const limite = 0.1 * fala.reduce((m, x) => Math.max(m, Math.abs(x)), 0);
  const primeira = fala.findIndex((x) => Math.abs(x) > limite);
  const ultima = fala.reduce((u, x, i) => (Math.abs(x) > limite ? i : u), 0);
  assert.ok(em <= TAXA + primeira, "não corta o começo");
  assert.ok(em + t.length >= TAXA + ultima, "não corta o fim");
});
