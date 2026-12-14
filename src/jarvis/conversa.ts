// Protocolo do WebSocket /ws-voz, uma instância por conexão: microfone -> detecção de fala -> transcrição
// -> cérebro -> frases em texto e áudio, na ordem.
// Com o microfone ligado a conexão fica em "espera": cada trecho é transcrito aqui mesmo e só segue se começar
// pela palavra de ativação ("Fuseco"). Ativada, fica em "conversa" por alguns segundos depois de cada resposta,
// aceitando falas sem a palavra; só nesse modo a pessoa falando por cima interrompe (barge-in).
import type { Cartao, FaseAssistente, MensagemVozPainel, MensagemVozServidor } from "../tipos.js";
import type { Audio, Cerebro, EventosResposta, Fala, Segmentador, Vad } from "./contratos.js";
import { detectarAtivacao, ehDespedida } from "./ativacao.js";
import { pedacosParaFalar } from "../voz/normalizar.js";

const TAXA = 16000;
const MIN_AMOSTRAS = TAXA * 0.25; // trechos menores são ruído
const MAX_TEXTO = 4000;
// Em espera, trecho longo: transcreve só o começo para procurar a palavra; o resto só se ela estiver lá.
// O Parakeet custa ~5 s de CPU (8 threads) por trecho curto e cresce com a duração.
const PREFIXO = TAXA * 2;
// Fala que para no meio ("cria uma pasta chamada..."): espera a continuação antes de responder.
const ESPERA_RESTO_MS = 1800;
const NO_MEIO = /(?:[,:…]|\.{2,}|(?:^|\s)(?:e|o|a|os|as|um|uma|de|do|da|dos|das|no|na|em|com|que|para|pra|por|meu|minha|chamad[oa]|tipo|então|porque|mas|ou|se|ao))[.…]*$/iu;
export const ficouNoMeio = (texto: string) => NO_MEIO.test(texto.trim());

export interface DepsVoz {
  enviar(dados: string | Uint8Array): void;
  vad(): Vad | undefined;
  fala(): Fala | undefined;
  cerebro(): Cerebro | undefined;
  transcrever(audio: Float32Array): Promise<string>;
  /** Transcrição melhor, pela internet, se o dono pôs a chave. Só recebe o que já é conversa com o Fuseco, nunca a espera. undefined: use a local. */
  transcreverMelhor?(audio: Float32Array): Promise<string | undefined>;
  /** Nomes de projeto escritos certo, na hora, sem IA. */
  corrigirNomes?(texto: string): string;
  /** A fala inteira consertada, com a IA barata quando é longa. */
  corrigir?(texto: string): Promise<string>;
  /** Projeto aberto neste painel; undefined: nenhum. */
  projetoNaTela?(id: string | undefined): void;
  /** Cartão que já está na tela quando o painel conecta. */
  cartao?(): Cartao | undefined;
  fecharCartao?(): void;
  velocidade(): number;
  /** Frase explicando por que o assistente não pode responder agora (ex.: sem chave), ou undefined. */
  impedimento(): string | undefined;
  /** Palavra de ativação e quanto tempo o modo conversa espera a próxima fala sem ela. */
  ativacao(): { palavra: string; janelaMs: number };
  /** Começa a carregar a transcrição e a voz quando o microfone liga (os modelos não carregam na subida, R5-03). */
  aquecer?(): void;
  /** "Atender só a minha voz": vale só na espera da palavra, contra a TV e outras pessoas. Dentro da conversa que o dono começou, não barra. */
  ehDoDono?(audio: Float32Array): boolean;
  /** Fala certamente do dono: a impressão da voz aprende com ela. */
  aprenderVoz?(audio: Float32Array): void;
}

/** Quadro binário de áudio: Uint32 LE id, índice, taxa; depois PCM Float32 mono. */
export function quadroDeAudio(id: number, indice: number, audio: Audio): Uint8Array {
  const q = new Uint8Array(12 + audio.amostras.byteLength);
  const v = new DataView(q.buffer);
  v.setUint32(0, id, true);
  v.setUint32(4, indice, true);
  v.setUint32(8, audio.taxa, true);
  q.set(new Uint8Array(audio.amostras.buffer, audio.amostras.byteOffset, audio.amostras.byteLength), 12);
  return q;
}

interface Trecho {
  audio: Float32Array;
  emConversa: boolean; // o trecho começou com o modo conversa ativo
  duranteFala: boolean; // o trecho começou com a voz do assistente tocando (pode ser eco)
  forcado: boolean; // o dono tocou em "terminei": é ele, e é para o Fuseco
}
const MAX_FILA = 3; // trechos esperando a transcrição; o mais velho sai se passar disso

export function atenderVoz(d: DepsVoz) {
  let seq = 0;
  let ativa = 0; // id da resposta em andamento; 0 = nenhuma
  let anterior: Promise<void> = Promise.resolve();
  let seg: Segmentador | undefined; // existe enquanto o microfone está ligado
  let ligado = false;
  let modo: "espera" | "conversa" = "espera";
  let prazo: ReturnType<typeof setTimeout> | undefined;
  let tocaAte = 0; // quando o painel termina de tocar o áudio já enviado (estimativa)
  let fase: FaseAssistente = "parado";
  // Um trecho transcrito por vez; enquanto isso, guarda só o mais novo e descarta os outros.
  // Um trecho transcrito por vez; os outros esperam na fila (até 3). Guardar só o mais novo perdia o "Fuseco" quando
  // um barulho chegava logo depois dele.
  let transcrevendo = false;
  let fila: Trecho[] = [];
  let inicio = { emConversa: false, duranteFala: false };
  // Uma frase dita em pedaços vira um pedido só: o pedaço que ficou no meio, ou o pedido que a pessoa completou antes da resposta.
  let rascunho = "";
  let esperaResto: ReturnType<typeof setTimeout> | undefined;
  let calado: { id: number; texto: string } | undefined; // pedido falado que ainda não teve nenhuma frase de resposta

  const json = (m: MensagemVozServidor) => d.enviar(JSON.stringify(m));
  const mudar = (f: FaseAssistente) => {
    if (f !== fase) json({ tipo: "estado", fase: (fase = f) });
  };
  // "em_espera" = microfone ligado esperando a palavra (só escuta local); "ouvindo" = modo conversa; "parado" = microfone desligado.
  const ociosa = () => mudar(modo === "conversa" ? "ouvindo" : seg ? "em_espera" : "parado");
  const tocando = () => Date.now() < tocaAte; // só com áudio tocando pode haver eco; pensando, não

  /** Mantém o modo conversa até `janelaMs` depois do fim do áudio; esgotado, volta a esperar a palavra. */
  function armarPrazo(): void {
    clearTimeout(prazo);
    if (modo !== "conversa") return;
    prazo = setTimeout(() => {
      if (ativa || transcrevendo) return armarPrazo();
      modo = "espera";
      ociosa();
    }, Math.max(0, tocaAte - Date.now()) + d.ativacao().janelaMs);
    prazo.unref(); // o prazo sozinho não segura o processo aberto
  }

  function entrarEmConversa(): void {
    modo = "conversa";
    if (!ativa) ociosa();
    armarPrazo();
  }

  function voltarParaEspera(): void {
    clearTimeout(prazo);
    modo = "espera";
    if (!ativa) ociosa();
  }

  /** Para a voz no painel e descarta a resposta em andamento (o id deixa de valer). */
  function interromper(): void {
    json({ tipo: "interromper" });
    tocaAte = 0;
    if (!ativa) return;
    ativa = 0;
    d.cerebro()?.interromper();
    ociosa();
  }

  /** `pronta`: frase fixa falada sem passar pelo cérebro ("Pois não?"). */
  function responder(texto: string, pronta?: string, acao?: (ev: EventosResposta) => Promise<void>, falado = false): Promise<void> {
    const id = ++seq;
    ativa = id;
    mudar("pensando");
    // Um turno por vez: o cérebro termina o interrompido antes de começar o próximo.
    const vez = anterior.then(() => turno(id, texto, pronta, acao, falado));
    anterior = vez.catch(() => {});
    return vez;
  }

  async function turno(id: number, texto: string, pronta?: string, acao?: (ev: EventosResposta) => Promise<void>, falado = false): Promise<void> {
    const viva = () => ativa === id;
    if (!viva()) return;
    let audios = Promise.resolve();
    let indice = 0;
    const falar = (t: string, erro?: boolean) => {
      if (!viva() || !t.trim()) return;
      if (calado?.id === id) calado = undefined;
      const fala = d.fala();
      const comAudio = fala?.estado().estado === "pronto";
      json({ tipo: "assistente", id, texto: t, audio: comAudio, ...(erro ? { erro } : {}) });
      if (!fala || !comAudio) return;
      // Frase longa vai em pedaços (nas vírgulas): o primeiro toca enquanto o resto sintetiza.
      for (const pedaco of pedacosParaFalar(t)) {
        const i = indice++;
        // Sintetiza em fila: o próximo pedaço fica pronto enquanto o anterior toca no painel.
        audios = audios
          .then(async () => {
            if (!viva()) return;
            const a = await fala.sintetizar(pedaco, d.velocidade());
            if (!viva()) return;
            mudar("falando");
            d.enviar(quadroDeAudio(id, i, a));
            tocaAte = Math.max(tocaAte, Date.now()) + (a.amostras.length / a.taxa) * 1000;
          })
          .catch((e: Error) => console.error(`[jarvis] fala: ${e.message}`));
      }
    };
    const impedimento = d.impedimento();
    const cerebro = d.cerebro();
    if (pronta) falar(pronta);
    else if (impedimento || !cerebro) {
      falar(impedimento ?? "O Fuseco não está disponível neste painel.", true);
    } else {
      const eventos: EventosResposta = {
        frase: (t) => falar(t),
        fim: () => {},
        erro: (m) => falar(m, true),
        abrir: (projetoId) => void (viva() && json({ tipo: "abrir", projetoId })),
        cartao: (cartao) => json({ tipo: "cartao", cartao }),
      };
      let pedido = texto;
      if (falado && d.corrigir) {
        pedido = await d.corrigir(texto).catch(() => texto);
        if (!viva()) return;
        if (pedido !== texto) json({ tipo: "voce", texto: pedido, corrige: true });
      }
      await (acao ? acao(eventos) : cerebro.conversar(pedido, eventos))
        .catch((e: Error) => falar(`O Fuseco falhou: ${e.message}`, true));
    }
    await audios;
    if (viva()) {
      ativa = 0;
      ociosa();
      armarPrazo();
    }
  }

  function inicioFala(): void {
    inicio = { emConversa: modo === "conversa", duranteFala: tocando() };
    if (modo !== "conversa") return; // em espera ninguém é interrompido antes da palavra
    armarPrazo();
    clearTimeout(esperaResto);
    // Continuou falando antes de ouvir qualquer resposta: era o resto do mesmo pedido.
    if (calado && calado.id === ativa) rascunho = calado.texto;
    calado = undefined;
    if (ativa || inicio.duranteFala) interromper();
  }

  function fimFala(audio: Float32Array, forcado = false): void {
    if (audio.length < MIN_AMOSTRAS || !ligado) return;
    const t = { audio, ...inicio, forcado };
    if (!transcrevendo) return void filtrar(t);
    fila.push(t);
    if (fila.length > MAX_FILA) fila.shift();
  }

  async function filtrar(t: Trecho): Promise<void> {
    transcrevendo = true;
    try {
      await avaliar(t);
    } finally {
      transcrevendo = false;
    }
    const p = fila.shift();
    if (p && ligado) void filtrar(p);
  }

  /** Trecho descartado: não é registrado em lugar nenhum. */
  function descartar(emConversa: boolean): void {
    if (!ativa) ociosa();
    if (emConversa) armarPrazo();
    if (rascunho) enviarRascunho(); // era só ruído: responde o que já tinha
  }

  function enviarRascunho(): void {
    clearTimeout(esperaResto);
    const pedido = rascunho;
    rascunho = "";
    if (!pedido || !ligado) return;
    modo = "conversa";
    clearTimeout(prazo); // rearmado no fim da resposta
    void responder(pedido, undefined, undefined, true);
    calado = { id: ativa, texto: pedido };
  }

  async function avaliar(t: Trecho): Promise<void> {
    const emConversa = t.emConversa || modo === "conversa" || t.forcado;
    // Na espera, a voz de outra pessoa (TV, alguém na sala) para aqui, antes de transcrever.
    if (!emConversa && d.ehDoDono && !d.ehDoDono(t.audio)) return descartar(false);
    if (emConversa && !ativa) mudar("pensando");
    let texto = "";
    try {
      if ((!emConversa || t.duranteFala) && t.audio.length > PREFIXO * 1.5) {
        const comeco = await d.transcrever(t.audio.slice(0, PREFIXO));
        if (!detectarAtivacao(comeco, d.ativacao().palavra)) return descartar(emConversa);
      }
      if (emConversa && !t.duranteFala) texto = (await melhor(t.audio)) ?? (await d.transcrever(t.audio)).trim();
      else {
        // A palavra é procurada aqui mesmo; só o trecho que começa por ela pode sair do computador.
        texto = (await d.transcrever(t.audio)).trim();
        const chamado = detectarAtivacao(texto, d.ativacao().palavra);
        if (chamado?.resto.trim()) {
          const m = await melhor(t.audio);
          if (m) texto = detectarAtivacao(m, d.ativacao().palavra) ? m : `${d.ativacao().palavra}, ${m}`;
        }
      }
    } catch (e) {
      console.error(`[jarvis] transcrição: ${(e as Error).message}`);
      json({ tipo: "erro", texto: "Falha na transcrição. Confira se o modelo de voz foi baixado." });
    }
    if (ligado && texto) decidir(d.corrigirNomes?.(texto) ?? texto, emConversa, t.duranteFala, t.audio);
    else descartar(emConversa);
  }

  const melhor = async (audio: Float32Array) => (await d.transcreverMelhor?.(audio).catch(() => undefined))?.trim() || undefined;

  function decidir(texto: string, emConversa: boolean, duranteFala: boolean, audio: Float32Array): void {
    const { palavra } = d.ativacao();
    const chamado = detectarAtivacao(texto, palavra);
    // Fora da conversa, ou com a voz do assistente tocando (pode ser o eco dela), só vale com a palavra.
    if (!chamado && (!emConversa || duranteFala)) return descartar(emConversa);
    if (!duranteFala) setImmediate(() => d.aprenderVoz?.(audio)); // é o dono falando com o Fuseco: a voz dele ensina
    const pedido = chamado ? chamado.resto : texto;
    if (ativa) interromper(); // fala nova vale mais que a resposta anterior
    json({ tipo: "voce", texto });
    if (ehDespedida(pedido, palavra) && (emConversa || chamado)) {
      rascunho = "";
      voltarParaEspera();
      void responder("", "Até mais.");
      return;
    }
    // Só a palavra: o painel toca o bipe de confirmação (saída de "em_espera") e escuta o pedido até o silêncio.
    if (!pedido.trim()) return entrarEmConversa();
    rascunho = [rascunho, pedido.trim()].filter(Boolean).join(" ");
    if (!ficouNoMeio(pedido)) return enviarRascunho();
    entrarEmConversa();
    clearTimeout(esperaResto);
    esperaResto = setTimeout(enviarRascunho, ESPERA_RESTO_MS);
    esperaResto.unref();
  }

  async function ligar(sim: boolean): Promise<void> {
    ligado = sim;
    if (!sim) {
      seg?.reiniciar();
      seg = undefined;
      fila = [];
      rascunho = "";
      voltarParaEspera();
      return;
    }
    const vad = d.vad();
    if (!vad) return json({ tipo: "erro", texto: "A detecção de fala não está disponível neste painel." });
    try {
      await vad.carregar();
    } catch (e) {
      console.error(`[jarvis] vad: ${(e as Error).message}`);
      return json({ tipo: "erro", texto: "Não consegui carregar a detecção de fala. Baixe os modelos do Fuseco." });
    }
    if (!ligado || seg) return;
    d.aquecer?.();
    seg = vad.criarSegmentador({ inicioFala, fimFala });
    if (!ativa) ociosa();
  }

  function audioDoMicrofone(dados: Buffer): void {
    if (!seg || dados.length === 0 || dados.length % 4 !== 0) return;
    // Copia para um buffer alinhado: o Buffer do Node pode começar em offset ímpar.
    const amostras = new Float32Array(dados.buffer.slice(dados.byteOffset, dados.byteOffset + dados.length));
    for (const a of amostras) if (!Number.isFinite(a) || Math.abs(a) > 8) return;
    seg.alimentar(amostras);
  }

  function receber(dados: Buffer, binario: boolean): void {
    if (binario) return audioDoMicrofone(dados);
    let m: MensagemVozPainel;
    try {
      m = JSON.parse(dados.toString("utf8"));
    } catch {
      return;
    }
    switch (m?.tipo) {
      case "conversa":
        void ligar(m.ligada === true);
        break;
      case "ativar": // botão "Modo conversa": como se a pessoa tivesse dito a palavra
        entrarEmConversa();
        break;
      case "fimFala": // segundo toque no microfone: "terminei de falar", nunca desliga o microfone
        if (!seg?.encerrar?.() && !ativa && !transcrevendo && !rascunho) voltarParaEspera(); // não havia fala: só volta a esperar o "Fuseco"
        break;
      case "texto": {
        const texto = typeof m.texto === "string" ? m.texto.trim() : "";
        if (!texto || texto.length > MAX_TEXTO) return;
        interromper();
        json({ tipo: "voce", texto });
        void responder(texto);
        break;
      }
      case "escolha": {
        const { cartao, opcoes, texto } = m;
        if (typeof cartao !== "string" || !Array.isArray(opcoes) || (texto !== undefined && (typeof texto !== "string" || texto.length > 400))) return;
        interromper();
        void responder("", undefined, async (ev) => d.cerebro()?.escolher?.(cartao, opcoes.filter((o) => typeof o === "string").slice(0, 10), texto, ev));
        break;
      }
      case "fecharCartao":
        d.fecharCartao?.();
        json({ tipo: "cartao", cartao: null });
        break;
      case "projetoNaTela":
        d.projetoNaTela?.(typeof m.projetoId === "string" ? m.projetoId : undefined);
        break;
      case "parar":
        interromper();
        break;
      case "esquecer":
        interromper();
        d.cerebro()?.esquecer();
        break;
    }
  }

  function fechar(): void {
    ligado = false;
    clearTimeout(prazo);
    clearTimeout(esperaResto);
    seg?.reiniciar();
    seg = undefined;
    fila = [];
    if (ativa) {
      ativa = 0;
      d.cerebro()?.interromper();
    }
  }

  const naTela = d.cartao?.();
  if (naTela) json({ tipo: "cartao", cartao: naTela });

  /** Novidade sem pergunta (o plano ficou pronto): mostra o cartão e fala, sem cortar quem está falando. */
  function avisar(fala: string, cartao: Cartao | null): void {
    json({ tipo: "cartao", cartao });
    if (!ativa) void responder("", fala);
  }

  return { receber, fechar, responder, avisar };
}
