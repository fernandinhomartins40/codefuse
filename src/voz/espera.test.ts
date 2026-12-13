// Prova da espera: horas de fala ambiente sem a palavra de ativação não fazem nenhuma chamada a IA paga
// (o cérebro é a única porta para ela na conversa por voz); com a palavra, só o pedido que veio depois vai.
import assert from "node:assert/strict";
import { test } from "node:test";
import { atenderVoz, type DepsVoz } from "../jarvis/conversa.js";
import type { Cerebro, EventosSegmentador, Vad } from "../jarvis/contratos.js";

const TAXA = 16000;
const tique = () => new Promise<void>((r) => setImmediate(r));

// Falas de TV e de gente ao redor, inclusive citando "Fuseco" fora do começo e palavras parecidas.
const AMBIENTE = [
  "E agora o jogo está um a zero para o Corinthians.",
  "Você viu o que aconteceu ontem na novela?",
  "O Fuseco disse que ia chover.",
  "Amor, o jantar está pronto.",
  "Fusca azul estacionado na rua.",
  "Eu falei para o Fuseco não fazer isso.",
  "Vamos ver a previsão do tempo para amanhã.",
  "Não, não, deixa isso aí.",
  "Focos de incêndio na região norte.",
  "",
  "Música.",
];

function montar(ouvidos: () => string) {
  let eventos: EventosSegmentador | undefined;
  let transcricoes = 0;
  const pedidos: string[] = [];
  const cerebro: Cerebro = {
    conversar: async (texto, ev) => {
      pedidos.push(texto);
      ev.fim();
    },
    interromper() {},
    esquecer() {},
    encerrar: async () => {},
  };
  const vad = {
    estado: () => ({ estado: "pronto", progresso: 100 }),
    carregar: async () => {},
    criarSegmentador: (e: EventosSegmentador) => ((eventos = e), { alimentar() {}, reiniciar() {} }),
  } as unknown as Vad;
  const fases: string[] = [];
  const deps: DepsVoz = {
    enviar: (d) => {
      if (typeof d !== "string") return;
      const m = JSON.parse(d) as { tipo: string; fase?: string };
      if (m.tipo === "estado") fases.push(m.fase!);
    },
    vad: () => vad,
    fala: () => undefined,
    cerebro: () => cerebro,
    transcrever: async () => {
      transcricoes++;
      return ouvidos();
    },
    velocidade: () => 1,
    impedimento: () => undefined,
    ativacao: () => ({ palavra: "Fuseco", janelaMs: 10_000 }),
  };
  const c = atenderVoz(deps);
  return {
    c,
    pedidos,
    fases,
    transcricoes: () => transcricoes,
    ligar: async () => {
      c.receber(Buffer.from(JSON.stringify({ tipo: "conversa", ligada: true })), false);
      await tique();
    },
    /** Um trecho de fala de 1 a 6 s, como o VAD entrega. */
    trecho: async (segundos: number) => {
      eventos!.inicioFala();
      eventos!.fimFala(new Float32Array(Math.round(segundos * TAXA)));
      for (let i = 0; i < 6; i++) await tique();
    },
  };
}

test("8 horas de fala ambiente em espera: zero chamadas ao cérebro", async () => {
  let i = 0;
  const m = montar(() => AMBIENTE[i % AMBIENTE.length]);
  await m.ligar();
  const TRECHOS = (8 * 3600) / 6; // um trecho de fala a cada 6 s, sem parar
  for (; i < TRECHOS; i++) await m.trecho(1 + (i % 6));
  assert.ok(m.transcricoes() >= TRECHOS, "a transcrição local rodou em todos os trechos");
  assert.deepEqual(m.pedidos, [], "nenhum pedido foi à IA");
  assert.deepEqual(m.fases, ["em_espera"], "nunca saiu da espera");
  m.c.fechar();
});

test("depois da palavra, só o pedido vai à IA, uma vez", async () => {
  const falas = ["O jogo acabou.", "Fuzeco, como estão os projetos?", "E a loja?"];
  let i = 0;
  const m = montar(() => falas[Math.min(i++, falas.length - 1)]);
  await m.ligar();
  await m.trecho(1);
  assert.deepEqual(m.pedidos, []);
  await m.trecho(1);
  assert.deepEqual(m.pedidos, ["como estão os projetos?"]);
  assert.ok(m.fases.includes("pensando"));
  assert.equal(m.fases.at(-1), "ouvindo", "espera o próximo pedido por 10 s");
  m.c.fechar();
});

test("só a palavra: passa a ouvir sem chamar a IA (a volta à espera pelo prazo está em conversa.test.ts)", async () => {
  const m = montar(() => "Fuseco.");
  await m.ligar();
  await m.trecho(0.6);
  assert.equal(m.fases.at(-1), "ouvindo");
  assert.deepEqual(m.pedidos, []);
  m.c.fechar();
});
