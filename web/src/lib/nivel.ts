// Nível de som (0 a 1) que move as partículas da Central: o microfone quando ouvindo e a voz do Fuseco quando falando.
// Sai das próprias amostras que vão ao servidor e ao alto-falante, sem abrir outro microfone nem outro contexto de áudio.

const rms = (x: Float32Array, ini = 0, fim = x.length) => {
  let s = 0;
  for (let i = ini; i < fim; i++) s += x[i] * x[i];
  return fim > ini ? Math.sqrt(s / (fim - ini)) : 0;
};
/** Fala normal tem RMS perto de 0,05 a 0,2; sobe para a faixa visível. */
const visivel = (r: number) => Math.min(1, r * 5);

let mic = 0;
let micEm = 0;
/** Cada pedaço do microfone (40 ms). */
export function medirMicrofone(pedaco: Float32Array): void {
  mic = visivel(rms(pedaco));
  micEm = performance.now();
}
/** Sem pedaço novo há 200 ms, o microfone está mudo. */
export const nivelMicrofone = () => (performance.now() - micEm < 200 ? mic : 0);

const JANELA = 0.03; // s por ponto do envelope
interface Trecho {
  inicio: number; // performance.now()/1000
  envelope: Float32Array;
}
let voz: Trecho[] = [];
let fimVoz = 0;
/**
 * Voz do Fuseco: espelha a fila do reprodutor (cada frase emendada na anterior, com 30 ms de folga) e guarda o
 * volume de cada janela. shortcut: se o navegador atrasar o áudio (contexto suspenso), o movimento adianta junto.
 */
export function agendarVoz(amostras: Float32Array, taxa: number): void {
  if (!amostras.length) return;
  const agora = performance.now() / 1000;
  const inicio = Math.max(agora + 0.03, fimVoz);
  const passo = Math.max(1, Math.round(taxa * JANELA));
  const envelope = new Float32Array(Math.ceil(amostras.length / passo));
  for (let i = 0; i < envelope.length; i++) envelope[i] = visivel(rms(amostras, i * passo, Math.min(amostras.length, (i + 1) * passo)));
  voz = [...voz.filter((v) => v.inicio + v.envelope.length * JANELA > agora), { inicio, envelope }];
  fimVoz = inicio + amostras.length / taxa;
}
export function calarVoz(): void {
  voz = [];
  fimVoz = 0;
}
/** Volume da voz agora; undefined sem áudio na fila (voz do navegador, sem amostras). */
export function nivelVoz(): number | undefined {
  const agora = performance.now() / 1000;
  const t = voz.find((v) => agora >= v.inicio && agora < v.inicio + v.envelope.length * JANELA);
  if (t) return t.envelope[Math.floor((agora - t.inicio) / JANELA)] ?? 0;
  return fimVoz > agora ? 0 : undefined;
}
