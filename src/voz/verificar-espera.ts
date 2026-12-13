// Verificação manual da espera pela palavra: npx tsx src/voz/verificar-espera.ts [minutos]
// Gera áudio ambiente de TV/conversa com as vozes Piper e ruído, passa pelo mesmo caminho do microfone em espera
// (realce GTCRN -> VAD -> transcrição local do começo -> detecção da palavra) e mede: ativações falsas, CPU por
// segundo de áudio (% de um núcleo), silêncio puro e acerto de 10 frases com "Fuseco" ditas pela Canora com ruído.
import { createRequire } from "node:module";
import type { Voz } from "../jarvis/contratos.js";
import { detectarAtivacao } from "../jarvis/ativacao.js";
import { criarFala } from "./fala.js";
import { criarTranscritor } from "./transcricao.js";
import { criarVad, energia } from "./vad.js";

const TAXA = 16000;
const PREFIXO = TAXA * 2; // o mesmo corte de conversa.ts
const minutos = Number(process.argv[2] ?? 5);
const sherpa = createRequire(import.meta.url)("sherpa-onnx-node") as {
  LinearResampler: new (de: number, para: number) => { flush: (s: Float32Array) => Float32Array };
};
const AMBIENTE = [
  "E agora o jogo está um a zero para o Corinthians, com gol de falta no segundo tempo.",
  "Você viu o que aconteceu ontem na novela? Ela descobriu tudo.",
  "A previsão do tempo indica chuva forte na região sul do país.",
  "Amor, o jantar está pronto, vem comer antes que esfrie.",
  "O preço do café subiu doze por cento neste mês, segundo a pesquisa.",
  "Deixa eu te contar uma coisa, mas não fala para ninguém.",
  "Na próxima terça, o programa recebe um convidado especial.",
  "O trânsito está parado na marginal, evite essa rota.",
  "Vamos para o intervalo comercial e voltamos já já.",
  "Filho, desliga essa televisão e vem fazer a lição.",
  "Pesquisadores encontraram uma nova espécie de sapo na Amazônia.",
  "Compre agora e ganhe o segundo com cinquenta por cento de desconto.",
  "Eu acho que a gente devia ir para a praia no fim de semana.",
  "O presidente falou com jornalistas na saída do palácio.",
  "Focos de incêndio foram registrados na região norte do estado.",
  "O fusca azul do vizinho não pega desde domingo.",
  "Você lembra do Francisco, aquele amigo da faculdade?",
  "A fita do filme estragou, então vamos ver outra coisa.",
];
const PEDIDOS = [
  "Fuseco, como estão os projetos?",
  "Fuseco, abre o financeiro.",
  "Fuseco, o que o Claude está fazendo agora?",
  "Fuseco, roda os testes da loja.",
  "Fuseco.",
];
const LEVES: Voz[] = ["faber-medium", "cadu-medium", "miro-high", "dii-high"];

const fala = criarFala({ voz: "miro-high" });
const transcritor = criarTranscritor();
const vad = criarVad();
await Promise.all([vad.carregar(), transcritor.carregar()]);

let semente = 7;
const aleatorio = () => ((semente = (semente * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff);
/** Ruído "marrom" (ventilador, rua): mais grave que o branco. */
function ruido(n: number, rms: number): Float32Array {
  const r = new Float32Array(n);
  let x = 0;
  for (let i = 0; i < n; i++) r[i] = x = x * 0.98 + (aleatorio() * 2 - 1) * 0.2;
  const g = rms / energia(r);
  for (let i = 0; i < n; i++) r[i] *= g;
  return r;
}
async function dizer(voz: Voz, texto: string): Promise<Float32Array> {
  await fala.trocarVoz(voz);
  const a = await fala.sintetizar(texto);
  return new sherpa.LinearResampler(a.taxa, TAXA).flush(a.amostras);
}
/** Cada frase do ambiente sai uma vez, agrupada por voz: trocar de voz recarrega o modelo. */
async function falasDoAmbiente(): Promise<Float32Array[]> {
  const prontas: Float32Array[] = [];
  for (let v = 0; v < LEVES.length; v++) {
    for (let k = v; k < AMBIENTE.length; k += LEVES.length) prontas[k] = await dizer(LEVES[v], AMBIENTE[k]);
  }
  return prontas;
}
const escalar = (a: Float32Array, rms: number) => {
  const g = rms / (energia(a) || 1);
  return a.map((x) => x * g);
};
const somar = (base: Float32Array, outro: Float32Array, em: number) => {
  for (let i = 0; i < outro.length && em + i < base.length; i++) base[em + i] += outro[i];
};

/** Passa o áudio pelo caminho da espera e devolve os textos dos começos dos trechos. */
async function escutar(audio: Float32Array): Promise<{ textos: string[]; ativacoes: string[]; cpuMs: number }> {
  const trechos: Float32Array[] = [];
  const seg = vad.criarSegmentador({ inicioFala() {}, fimFala: (a) => trechos.push(a) });
  const antes = process.cpuUsage();
  for (let i = 0; i < audio.length; i += 640) seg.alimentar(audio.subarray(i, i + 640));
  seg.alimentar(new Float32Array(TAXA)); // fecha o último trecho
  const textos: string[] = [];
  const ativacoes: string[] = [];
  for (const t of trechos) {
    if (t.length < TAXA * 0.25) continue;
    let { texto } = await transcritor.transcrever(t.length > PREFIXO * 1.5 ? t.slice(0, PREFIXO) : t);
    const achou = detectarAtivacao(texto, "Fuseco");
    if (achou && t.length > PREFIXO * 1.5) ({ texto } = await transcritor.transcrever(t));
    textos.push(texto);
    if (achou) ativacoes.push(texto);
  }
  seg.reiniciar();
  const c = process.cpuUsage(antes);
  return { textos, ativacoes, cpuMs: (c.user + c.system) / 1000 };
}

// 1. Ambiente: falas das vozes leves emendadas com pausas curtas, com ruído de fundo, até completar os minutos.
console.log(`Gerando ${minutos} min de TV/conversa com ruído...`);
const falas = await falasDoAmbiente();
const total = minutos * 60 * TAXA;
const ambiente = ruido(total, 0.01);
let pos = TAXA;
for (let k = 0; pos < total - TAXA * 5; k++) {
  const a = escalar(falas[k % falas.length], 0.06);
  somar(ambiente, a, pos);
  pos += a.length + Math.round(TAXA * (0.3 + aleatorio() * 1.2));
}
const r = await escutar(ambiente);
console.log(`Ambiente: ${r.textos.length} trechos de fala, ${r.ativacoes.length} ativações falsas${r.ativacoes.length ? `: ${r.ativacoes.join(" | ")}` : ""}.`);
console.log(`CPU com fala o tempo todo: ${((100 * r.cpuMs) / (total / 16)).toFixed(0)}% de um núcleo.`);

// 2. Silêncio de sala: só o ruído do microfone, bem baixo (~-60 dBFS), e ruído de ventilador audível.
for (const [nome, rms] of [["sala quieta (-60 dBFS)", 0.001], ["ventilador ligado (-40 dBFS)", 0.01]] as const) {
  const s = await escutar(ruido(60 * TAXA, rms));
  console.log(`${nome}: ${s.textos.length} trechos; CPU ${((100 * s.cpuMs) / 60_000).toFixed(1)}% de um núcleo.`);
}

// 3. Acerto: "Fuseco" dito pela Canora (Rafael e Beatriz) a ~15 dB do ruído; depois, também com a TV falando por baixo.
for (const comTv of [false, true]) {
  let acertos = 0;
  let feitos = 0;
  const detalhes: string[] = [];
  for (const voz of ["canora-rafael", "canora-beatriz"] as Voz[]) {
    for (const p of PEDIDOS) {
      const dono = escalar(await dizer(voz, p), 0.06);
      const audio = ruido(dono.length + TAXA * 2, 0.01);
      if (comTv) somar(audio, escalar(falas[(feitos * 5) % falas.length], 0.015), 0);
      somar(audio, dono, TAXA);
      const e = await escutar(audio);
      feitos++;
      const ok = e.ativacoes.length > 0;
      if (ok) acertos++;
      detalhes.push(`${ok ? "ok " : "NÃO"} ${voz}: "${p}" -> ${JSON.stringify(e.textos)}`);
    }
  }
  console.log(`Acerto do "Fuseco" com ruído${comTv ? " e TV ao fundo" : ""}: ${acertos} de ${feitos}.`);
  console.log(detalhes.join("\n"));
}
await Promise.all([fala.descarregar(), transcritor.descarregar()]);
