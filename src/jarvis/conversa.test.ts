import { test } from "node:test";
import assert from "node:assert/strict";
import { atenderVoz, type DepsVoz } from "./conversa.js";
import type { Cerebro, EventosResposta, EventosSegmentador, Fala, Vad } from "./contratos.js";

const espera = (ms = 5) => new Promise((r) => setTimeout(r, ms));

/** Monta a conexão com Fala, Vad e Cérebro falsos e registra tudo o que vai para o painel. */
function montar(opcoes: { frases?: string[]; segurar?: boolean } = {}) {
  const saida: (Record<string, unknown> | { binario: number[] })[] = [];
  let eventosSeg: EventosSegmentador | undefined;
  let eventosResposta: EventosResposta | undefined;
  let interrupcoes = 0;
  let liberarResposta = () => {};
  const vad = {
    estado: () => ({ estado: "pronto", progresso: 100 }),
    carregar: async () => {},
    criarSegmentador: (e: EventosSegmentador) => ((eventosSeg = e), { alimentar() {}, reiniciar() {} }),
  } as unknown as Vad;
  const fala = {
    estado: () => ({ estado: "pronto", progresso: 100 }),
    // Frases curtas sintetizam mais rápido: a ordem do envio não pode depender disso.
    sintetizar: async (t: string) => (await espera(t.length), { amostras: new Float32Array([t.length]), taxa: 22050 }),
  } as unknown as Fala;
  const cerebro: Cerebro = {
    async conversar(_texto, ev) {
      eventosResposta = ev;
      for (const f of opcoes.frases ?? []) ev.frase(f);
      if (opcoes.segurar) await new Promise<void>((r) => (liberarResposta = r));
      ev.fim();
    },
    interromper: () => {
      interrupcoes++;
      liberarResposta();
    },
    esquecer() {},
    encerrar: async () => {},
  };
  const deps: DepsVoz = {
    enviar: (d) => {
      if (typeof d === "string") return void saida.push(JSON.parse(d));
      const v = new DataView(d.buffer, d.byteOffset);
      saida.push({ binario: [v.getUint32(0, true), v.getUint32(4, true), v.getUint32(8, true)] });
    },
    vad: () => vad,
    fala: () => fala,
    cerebro: () => cerebro,
    transcrever: async () => "no financeiro, roda os testes",
    velocidade: () => 1,
    impedimento: () => undefined,
  };
  const c = atenderVoz(deps);
  return {
    c,
    saida,
    seg: () => eventosSeg!,
    resposta: () => eventosResposta!,
    interrupcoes: () => interrupcoes,
    texto: (t: string) => c.receber(Buffer.from(JSON.stringify({ tipo: "texto", texto: t })), false),
  };
}

test("frases e áudios saem na ordem, com o id da resposta", async () => {
  const m = montar({ frases: ["Primeira frase bem mais longa.", "Segunda.", "Terceira."] });
  m.texto("como está a loja");
  // Espera o fim da resposta em vez de um tempo fixo: com a máquina ocupada, 120 ms não bastavam.
  while (!m.saida.some((x) => "fase" in x && x.fase === "parado")) await espera();
  const textos = m.saida.filter((x) => "tipo" in x && x.tipo === "assistente").map((x) => (x as { texto: string }).texto);
  assert.deepEqual(textos, ["Primeira frase bem mais longa.", "Segunda.", "Terceira."]);
  const audios = m.saida.filter((x) => "binario" in x).map((x) => (x as { binario: number[] }).binario);
  assert.deepEqual(audios.map((a) => a[1]), [0, 1, 2]);
  assert.ok(audios.every((a) => a[0] === 1 && a[2] === 22050));
  const fases = m.saida.filter((x) => "tipo" in x && x.tipo === "estado").map((x) => (x as { fase: string }).fase);
  assert.deepEqual(fases, ["pensando", "falando", "parado"]);
});

test("barge-in: interrompe o cérebro, avisa o painel e descarta a resposta antiga", async () => {
  const m = montar({ segurar: true });
  m.c.receber(Buffer.from(JSON.stringify({ tipo: "conversa", ligada: true })), false);
  await espera();
  m.texto("conta uma história");
  await espera();
  m.seg().inicioFala(); // a pessoa fala por cima
  assert.equal(m.interrupcoes(), 1);
  assert.ok(m.saida.some((x) => "tipo" in x && x.tipo === "interromper"));
  const antes = m.saida.length;
  m.resposta().frase("Frase atrasada da resposta velha."); // chega depois da interrupção
  await espera(60);
  assert.equal(m.saida.filter((x, i) => i >= antes && ("binario" in x || (x as { tipo: string }).tipo === "assistente")).length, 0);

  // A fala nova vira nova resposta, com id maior.
  m.seg().fimFala(new Float32Array(16000));
  await espera(20);
  assert.ok(m.saida.some((x) => "tipo" in x && x.tipo === "voce" && (x as { texto: string }).texto === "no financeiro, roda os testes"));
  m.resposta().frase("Enviado.");
  await espera(30);
  const ultimo = m.saida.filter((x) => "binario" in x).at(-1) as { binario: number[] };
  assert.equal(ultimo.binario[0], 2);
});

test("sem chave: o impedimento chega escrito e falado", async () => {
  const m = montar();
  const c = atenderVoz({
    enviar: (d) => typeof d === "string" ? m.saida.push(JSON.parse(d)) : m.saida.push({ binario: [] }),
    vad: () => undefined,
    fala: () => ({ estado: () => ({ estado: "pronto", progresso: 100 }), sintetizar: async () => ({ amostras: new Float32Array(1), taxa: 22050 }) }) as unknown as Fala,
    cerebro: () => undefined,
    transcrever: async () => "",
    velocidade: () => 1,
    impedimento: () => "Falta a chave do DeepSeek.",
  });
  c.receber(Buffer.from(JSON.stringify({ tipo: "texto", texto: "oi" })), false);
  await espera(20);
  assert.ok(m.saida.some((x) => "tipo" in x && x.tipo === "assistente" && (x as { erro?: boolean }).erro && (x as { texto: string }).texto === "Falta a chave do DeepSeek."));
  assert.ok(m.saida.some((x) => "binario" in x));
});
