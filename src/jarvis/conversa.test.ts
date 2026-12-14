import { test } from "node:test";
import assert from "node:assert/strict";
import { atenderVoz, ficouNoMeio, type DepsVoz } from "./conversa.js";
import type { Cerebro, EventosResposta, EventosSegmentador, Fala, Vad } from "./contratos.js";

const espera = (ms = 5) => new Promise((r) => setTimeout(r, ms));
type Saida = Record<string, unknown> & { tipo?: string; texto?: string; fase?: string };

/** Monta a conexão com Fala, Vad, Transcritor e Cérebro falsos e registra tudo o que vai para o painel. */
function montar(opcoes: { frases?: string[]; segurar?: boolean; ouvido?: string[]; janelaMs?: number; transcricaoMs?: number; audioMs?: number; melhor?: string[]; dono?: boolean } = {}) {
  const saida: (Saida | { binario: number[] })[] = [];
  let eventosSeg: EventosSegmentador | undefined;
  let eventosResposta: EventosResposta | undefined;
  let interrupcoes = 0;
  let transcricoes = 0;
  let encerrados = 0;
  let aprendidos = 0;
  const pedidos: string[] = [];
  let liberarResposta = () => {};
  const ouvido = [...(opcoes.ouvido ?? ["no financeiro, roda os testes"])];
  const vad = {
    estado: () => ({ estado: "pronto", progresso: 100 }),
    carregar: async () => {},
    criarSegmentador: (e: EventosSegmentador) => ((eventosSeg = e), { alimentar() {}, reiniciar() {}, encerrar: () => (encerrados++, false) }),
  } as unknown as Vad;
  const fala = {
    estado: () => ({ estado: "pronto", progresso: 100 }),
    // Frases curtas sintetizam mais rápido: a ordem do envio não pode depender disso.
    sintetizar: async (t: string) => (await espera(t.length), { amostras: new Float32Array(22.05 * (opcoes.audioMs ?? 1)), taxa: 22050 }),
  } as unknown as Fala;
  const cerebro: Cerebro = {
    async conversar(texto, ev) {
      pedidos.push(texto);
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
    transcrever: async () => {
      transcricoes++;
      await espera(opcoes.transcricaoMs ?? 1);
      return ouvido.length > 1 ? ouvido.shift()! : ouvido[0];
    },
    ...(opcoes.melhor && { transcreverMelhor: async () => opcoes.melhor!.shift() }),
    velocidade: () => 1,
    impedimento: () => undefined,
    ativacao: () => ({ palavra: "Jarvis", janelaMs: opcoes.janelaMs ?? 60_000 }),
    ...(opcoes.dono !== undefined && { ehDoDono: () => opcoes.dono!, aprenderVoz: () => void aprendidos++ }),
  };
  const c = atenderVoz(deps);
  const enviarJson = (m: object) => c.receber(Buffer.from(JSON.stringify(m)), false);
  const jsons = () => saida.filter((x): x is Saida => !("binario" in x));
  return {
    c,
    saida,
    pedidos,
    seg: () => eventosSeg!,
    resposta: () => eventosResposta!,
    interrupcoes: () => interrupcoes,
    transcricoes: () => transcricoes,
    encerrados: () => encerrados,
    aprendidos: () => aprendidos,
    json: enviarJson,
    texto: (t: string) => enviarJson({ tipo: "texto", texto: t }),
    ligar: async () => (enviarJson({ tipo: "conversa", ligada: true }), await espera()),
    ativar: () => enviarJson({ tipo: "ativar" }),
    /** Um trecho de fala completo, como o Silero entrega. */
    falar: async (ms = 30) => {
      eventosSeg!.inicioFala();
      eventosSeg!.fimFala(new Float32Array(16000));
      await espera(ms);
    },
    assistente: () => jsons().filter((x) => x.tipo === "assistente").map((x) => x.texto),
    fases: () => jsons().filter((x) => x.tipo === "estado").map((x) => x.fase),
    jsons,
  };
}

const ateParar = async (m: ReturnType<typeof montar>) => {
  while (!["parado", "em_espera", "ouvindo"].includes(m.fases().at(-1) as string)) await espera();
};

test("frases e áudios saem na ordem, com o id da resposta", async () => {
  const m = montar({ frases: ["Primeira frase bem mais longa.", "Segunda.", "Terceira."] });
  m.texto("como está a loja");
  // Espera o fim da resposta em vez de um tempo fixo: com a máquina ocupada, 120 ms não bastavam.
  while (!m.saida.some((x) => "fase" in x && x.fase === "parado")) await espera();
  assert.deepEqual(m.assistente(), ["Primeira frase bem mais longa.", "Segunda.", "Terceira."]);
  const audios = m.saida.filter((x) => "binario" in x).map((x) => (x as { binario: number[] }).binario);
  assert.deepEqual(audios.map((a) => a[1]), [0, 1, 2]);
  assert.ok(audios.every((a) => a[0] === 1 && a[2] === 22050));
  assert.deepEqual(m.fases(), ["pensando", "falando", "parado"]);
});

test("em espera: fala sem a palavra não vai ao cérebro, não aparece e não interrompe nada", async () => {
  const m = montar({ ouvido: ["como está o financeiro?"], segurar: true });
  await m.ligar();
  m.texto("conta uma história"); // resposta digitada em andamento
  await espera();
  const avisos = m.jsons().length;
  await m.falar();
  assert.equal(m.interrupcoes(), 0);
  assert.ok(!m.jsons().slice(avisos).some((x) => x.tipo === "interromper"));
  assert.deepEqual(m.pedidos, ["conta uma história"]);
  assert.ok(!m.jsons().some((x) => x.tipo === "voce" && x.texto === "como está o financeiro?"));
});

test("espera -> conversa -> espera: a palavra ativa, a fala seguinte dispensa a palavra, o prazo encerra", async () => {
  const m = montar({ ouvido: ["Jarvis, como está o financeiro?", "e a loja?", "e o blog?"], janelaMs: 80 });
  await m.ligar();
  await m.falar();
  await ateParar(m);
  assert.deepEqual(m.pedidos, ["como está o financeiro?"]);
  assert.equal(m.fases().at(-1), "ouvindo"); // modo conversa
  await m.falar();
  await ateParar(m);
  assert.deepEqual(m.pedidos, ["como está o financeiro?", "e a loja?"]);
  await espera(150); // passa o prazo
  assert.equal(m.fases().at(-1), "em_espera");
  await m.falar();
  assert.deepEqual(m.pedidos, ["como está o financeiro?", "e a loja?"]);
});

test("só a palavra: entra em conversa sem falar nem chamar o cérebro (o painel toca o bipe)", async () => {
  const m = montar({ ouvido: ["Jarvis."] });
  await m.ligar();
  await m.falar();
  await ateParar(m);
  assert.deepEqual(m.assistente(), []);
  assert.deepEqual(m.pedidos, []);
  assert.equal(m.fases().at(-1), "ouvindo");
});

test("despedida em conversa volta para a espera", async () => {
  const m = montar({ ouvido: ["Obrigado, Jarvis.", "como está o financeiro?"] });
  await m.ligar();
  m.ativar(); // botão "Modo conversa"
  assert.equal(m.fases().at(-1), "ouvindo");
  await m.falar();
  await ateParar(m);
  assert.deepEqual(m.assistente(), ["Até mais."]);
  assert.equal(m.fases().at(-1), "em_espera");
  await m.falar();
  assert.deepEqual(m.pedidos, []);
});

test("barge-in em conversa: interrompe o cérebro, avisa o painel e descarta a resposta antiga", async () => {
  const m = montar({ segurar: true, ouvido: ["Jarvis, no financeiro, roda os testes"] });
  await m.ligar();
  m.ativar();
  m.texto("conta uma história");
  await espera();
  m.seg().inicioFala(); // a pessoa fala por cima
  assert.equal(m.interrupcoes(), 1);
  assert.ok(m.saida.some((x) => "tipo" in x && x.tipo === "interromper"));
  const antes = m.saida.length;
  m.resposta().frase("Frase atrasada da resposta velha."); // chega depois da interrupção
  await espera(60);
  assert.equal(m.saida.filter((x, i) => i >= antes && ("binario" in x || (x as Saida).tipo === "assistente")).length, 0);

  // A fala nova (começou com o assistente falando, então precisa da palavra) vira nova resposta, com id maior.
  m.seg().fimFala(new Float32Array(16000));
  await espera(20);
  assert.ok(m.jsons().some((x) => x.tipo === "voce" && x.texto === "Jarvis, no financeiro, roda os testes"));
  assert.equal(m.pedidos.at(-1), "no financeiro, roda os testes");
  m.resposta().frase("Enviado.");
  await espera(30);
  const ultimo = m.saida.filter((x) => "binario" in x).at(-1) as { binario: number[] };
  assert.equal(ultimo.binario[0], 2);
});

test("eco: em conversa, trecho que começou com a voz do assistente tocando só vale com a palavra", async () => {
  const m = montar({ frases: ["Era uma vez."], audioMs: 2000, ouvido: ["Era uma vez.", "Jarvis, e a loja?"] });
  await m.ligar();
  m.ativar();
  m.texto("conta uma história");
  await ateParar(m); // áudio enviado; o painel ainda toca por 2 s
  await m.falar(); // o assistente ouvindo a própria voz
  assert.deepEqual(m.pedidos, ["conta uma história"]);
  await m.falar(); // a palavra sempre passa
  assert.deepEqual(m.pedidos, ["conta uma história", "e a loja?"]);
});

test("fila curta: com um trecho em transcrição, guarda os 3 mais novos (o \"Fuseco\" não se perde por um barulho depois dele)", async () => {
  const m = montar({ ouvido: ["um", "dois", "três"], transcricaoMs: 40 });
  await m.ligar();
  for (let i = 0; i < 5; i++) m.seg().fimFala(new Float32Array(16000)); // pessoa colada no microfone
  await espera(250);
  assert.equal(m.transcricoes(), 4); // o primeiro, mais os 3 últimos da fila
});

test("trecho longo em espera: transcreve só o começo, e o resto só se a palavra estiver lá", async () => {
  const m = montar({ ouvido: ["então eu falei para ele", "Jarvis, roda os testes", "Jarvis, roda os testes da loja"] });
  await m.ligar();
  m.seg().inicioFala();
  m.seg().fimFala(new Float32Array(16000 * 5));
  await espera(30);
  assert.equal(m.transcricoes(), 1);
  m.seg().inicioFala();
  m.seg().fimFala(new Float32Array(16000 * 5));
  while (m.pedidos.length === 0) await espera(); // sem tempo fixo: a máquina pode estar ocupada
  assert.equal(m.transcricoes(), 3);
  assert.deepEqual(m.pedidos, ["roda os testes da loja"]);
});

test("frase dita em pedaços vira um pedido só", async () => {
  // Parou no meio: espera o resto em vez de responder a metade.
  const m = montar({ ouvido: ["Jarvis, cria uma pasta chamada", "Robô de vendas."] });
  await m.ligar();
  await m.falar();
  assert.deepEqual(m.pedidos, []);
  await m.falar();
  assert.deepEqual(m.pedidos, ["cria uma pasta chamada Robô de vendas."]);

  // Completou antes de ouvir qualquer resposta: o pedido recomeça inteiro.
  const n = montar({ ouvido: ["Jarvis, arruma a tela de login.", "E roda os testes."], segurar: true });
  await n.ligar();
  await n.falar();
  await n.falar();
  assert.deepEqual(n.pedidos, ["arruma a tela de login.", "arruma a tela de login. E roda os testes."]);

  // Já tinha respondido: a fala seguinte é outro pedido.
  const o = montar({ ouvido: ["Jarvis, como está a loja?", "E o blog?"], frases: ["Parada."] });
  await o.ligar();
  await o.falar();
  await ateParar(o);
  await espera(20); // a voz dele termina de tocar
  await o.falar();
  assert.deepEqual(o.pedidos, ["como está a loja?", "E o blog?"]);
  assert.ok(ficouNoMeio("tenha fluxos de.") && ficouNoMeio("cria o projeto,") && !ficouNoMeio("abre a loja."));
});

test("transcrição pela internet: só na conversa; o áudio da espera nunca sai", async () => {
  const melhor = ["Jarvis, abre o Fuse Aprova.", "Claude."];
  const m = montar({ ouvido: ["como está o tempo hoje", "Jarvis, abre o fuso a prova.", "clode"], melhor });
  await m.ligar();
  await m.falar();
  assert.equal(melhor.length, 2, "sem a palavra, nada é enviado");
  await m.falar();
  await ateParar(m);
  await m.falar();
  assert.deepEqual(m.pedidos, ["abre o Fuse Aprova.", "Claude."]);
});

test("sem chave: o impedimento chega escrito e falado", async () => {
  const saida: Saida[] = [];
  const c = atenderVoz({
    enviar: (d) => void saida.push(typeof d === "string" ? JSON.parse(d) : { binario: true }),
    vad: () => undefined,
    fala: () => ({ estado: () => ({ estado: "pronto", progresso: 100 }), sintetizar: async () => ({ amostras: new Float32Array(1), taxa: 22050 }) }) as unknown as Fala,
    cerebro: () => undefined,
    transcrever: async () => "",
    velocidade: () => 1,
    impedimento: () => "Falta a chave do DeepSeek.",
    ativacao: () => ({ palavra: "Jarvis", janelaMs: 20_000 }),
  });
  c.receber(Buffer.from(JSON.stringify({ tipo: "texto", texto: "oi" })), false);
  await espera(20);
  assert.ok(saida.some((x) => x.tipo === "assistente" && x.erro && x.texto === "Falta a chave do DeepSeek."));
  assert.ok(saida.some((x) => "binario" in x));
});

test("só a minha voz: na espera, outra voz nem é transcrita; na conversa que o dono começou, não barra e a voz aprende", async () => {
  const m = montar({ ouvido: ["Jarvis, roda os testes"], dono: false });
  await m.ligar();
  m.seg().fimFala(new Float32Array(16000));
  await espera(30);
  assert.equal(m.transcricoes(), 0); // TV ou outra pessoa: parou antes de transcrever
  m.json({ tipo: "ativar" }); // o dono tocou no microfone
  m.seg().fimFala(new Float32Array(16000));
  while (!m.pedidos.length) await espera();
  assert.deepEqual(m.pedidos, ["roda os testes"]);
  await espera(10);
  assert.equal(m.aprendidos(), 1);
});

test("segundo toque no microfone: entrega a fala já; sem fala, volta a esperar a palavra sem desligar o microfone", async () => {
  const m = montar({ ouvido: ["roda os testes"], dono: true });
  await m.ligar();
  m.json({ tipo: "ativar" });
  m.json({ tipo: "fimFala" });
  await espera(10);
  assert.equal(m.encerrados(), 1);
  assert.equal(m.fases().at(-1), "em_espera"); // microfone ligado, esperando o "Jarvis"
  m.json({ tipo: "ativar" });
  m.seg().fimFala(new Float32Array(16000), true); // o detector entregou a fala do toque
  while (!m.pedidos.length) await espera();
  assert.deepEqual(m.pedidos, ["roda os testes"]);
});
