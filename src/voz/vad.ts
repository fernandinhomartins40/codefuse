// Detector de fala (VAD) do assistente de voz: Silero VAD via sherpa-onnx-node, no processo principal
// (cada alimentar() de 20 ms custa bem menos de 1 ms; ver src/voz/verificar-vad.ts).
// Antes do VAD o áudio passa pelo realce de fala GTCRN (MIT) em modo contínuo, que tira ruído de fundo (ventilador,
// teclado, rua). Só o VAD ouve o áudio realçado: a transcrição e o locutor recebem o microfone cru, porque o GTCRN apaga
// o "Fu" de "Fuseco" (medido: 2 de 60 acertos com realce, 28 de 60 sem). O realce custa ~12% de um núcleo enquanto roda, então só roda quando há som: abaixo de ~-48 dBFS o
// pedaço vai direto para o VAD.
import { createWriteStream, existsSync } from "node:fs";
import { mkdir, rename, rm, stat } from "node:fs/promises";
import { createRequire } from "node:module";
import { join } from "node:path";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import type { EstadoModeloVoz } from "../tipos.js";
import type { EventosSegmentador, Segmentador, Vad } from "../jarvis/contratos.js";
import { pastaModelosPadrao } from "./transcricao.js";

export const ARQUIVO_VAD = "silero_vad.onnx";
export const URL_VAD = `https://github.com/k2-fsa/sherpa-onnx/releases/download/asr-models/${ARQUIVO_VAD}`;
export const ARQUIVO_REALCE = "gtcrn_simple.onnx";
const URL_REALCE = `https://github.com/k2-fsa/sherpa-onnx/releases/download/speech-enhancement-models/${ARQUIVO_REALCE}`;
const PORTA_REALCE = 0.004; // RMS do pedaço abaixo do qual o realce não roda (silêncio)
const TAXA = 16000;

export interface OpcoesVad {
  pastaModelos?: string; // padrão: PAINEL_MODELOS ou data/modelos
  limiar?: number; // probabilidade de fala do Silero (0-1); padrão 0.5
  silencioFimMs?: number; // silêncio que encerra o trecho; padrão 700
  falaMinimaMs?: number; // fala contínua para disparar inicioFala; padrão 200
  trechoMinimoMs?: number; // trechos menores são descartados (tosse, clique); padrão 250
  margemAntesMs?: number; // áudio incluído antes do início detectado; padrão 500 (o "F" é fraco)
  trechoMaximoS?: number; // trechos mais longos são cortados e entregues; padrão 30
  realce?: boolean; // realce de fala GTCRN antes do VAD; padrão true (sem o modelo, segue sem realce)
  /** Filtro do trecho pronto (ex.: verificação de locutor). false = descartado antes de fimFala. */
  aceitarTrecho?: (audio: Float32Array) => boolean;
}

interface SherpaRealce {
  run(o: { samples: Float32Array; sampleRate: number; enableExternalBuffer?: boolean }): { samples: Float32Array };
  reset(): void;
}

/** Energia (RMS) do pedaço. */
export const energia = (a: Float32Array) => {
  let e = 0;
  for (let i = 0; i < a.length; i++) e += a[i] * a[i];
  return a.length ? Math.sqrt(e / a.length) : 0;
};

interface SherpaVad {
  acceptWaveform(s: Float32Array): void;
  isDetected(): boolean;
  isEmpty(): boolean;
  front(externo?: boolean): { start: number; samples: Float32Array };
  pop(): void;
  reset(): void;
  flush(): void;
}
interface SherpaBuffer {
  push(s: Float32Array): void;
  get(inicio: number, n: number, externo?: boolean): Float32Array;
  pop(n: number): void;
  size(): number;
  head(): number;
  reset(): void;
}
interface Sherpa {
  Vad: new (config: object, segundosBuffer: number) => SherpaVad;
  CircularBuffer: new (capacidade: number) => SherpaBuffer;
  OnlineSpeechDenoiser: new (config: object) => SherpaRealce;
}

export function criarVad(opcoes: OpcoesVad = {}): Vad & { detectoresCriados(): number } {
  const pasta = opcoes.pastaModelos ?? pastaModelosPadrao();
  const modelo = join(pasta, ARQUIVO_VAD);
  const modeloRealce = join(pasta, ARQUIVO_REALCE);
  const comRealce = opcoes.realce ?? true;
  const limiar = opcoes.limiar ?? 0.5;
  const silencioFim = (opcoes.silencioFimMs ?? 700) / 1000;
  const falaMinima = (opcoes.falaMinimaMs ?? 200) / 1000;
  const trechoMinimo = Math.round(((opcoes.trechoMinimoMs ?? 250) / 1000) * TAXA);
  const margem = Math.round(((opcoes.margemAntesMs ?? 500) / 1000) * TAXA);
  const maximoS = opcoes.trechoMaximoS ?? 30;

  let download: Promise<void> | null = null;
  let progresso = 0;
  let erro: string | undefined;
  let sherpa: Sherpa | null = null;

  function estado(): EstadoModeloVoz {
    if (download) return { estado: "baixando", progresso };
    if (erro) return { estado: "erro", progresso, erro };
    const tem = existsSync(modelo) && (!comRealce || existsSync(modeloRealce));
    return tem ? { estado: "pronto", progresso: 100 } : { estado: "ausente", progresso: 0 };
  }

  async function executarDownload(onProgresso?: (p: number) => void) {
    if (comRealce && !existsSync(modeloRealce)) await baixarArquivo(URL_REALCE, modeloRealce);
    if (!existsSync(modelo)) await baixarArquivo(URL_VAD, modelo, onProgresso);
    onProgresso?.((progresso = 100));
  }

  async function baixarArquivo(url: string, destino: string, onProgresso?: (p: number) => void) {
    await mkdir(pasta, { recursive: true });
    const parcial = `${destino}.part`;
    const resp = await fetch(url);
    if (!resp.ok || !resp.body) throw new Error(`Falha ao baixar o detector de fala: HTTP ${resp.status}.`);
    const total = Number(resp.headers.get("content-length")) || 0;
    let recebido = 0;
    await pipeline(
      Readable.fromWeb(resp.body as import("node:stream/web").ReadableStream),
      async function* (origem: AsyncIterable<Buffer>) {
        for await (const pedaco of origem) {
          recebido += pedaco.length;
          const p = total ? Math.min(99, Math.floor((recebido / total) * 100)) : 0;
          if (p !== progresso) onProgresso?.((progresso = p));
          yield pedaco;
        }
      },
      createWriteStream(parcial),
    );
    if (total && (await stat(parcial)).size !== total) {
      await rm(parcial, { force: true });
      throw new Error(`Download do detector de fala incompleto (${recebido} de ${total} bytes).`);
    }
    await rename(parcial, destino);
  }

  function baixar(onProgresso?: (p: number) => void): Promise<void> {
    if (!download) {
      progresso = 0;
      erro = undefined;
      download = executarDownload(onProgresso)
        .catch((e: Error) => {
          erro = e.message;
          throw e;
        })
        .finally(() => (download = null));
    } else if (onProgresso) {
      // shortcut: quem chega depois só recebe o 100 final, como em transcricao.ts.
      download.then(() => onProgresso(100), () => {});
    }
    return download;
  }

  // sherpa-onnx-node 1.13 não tem free() em Vad nem em CircularBuffer: a memória nativa só volta no GC.
  // Por isso os pares ficam num estoque e são reaproveitados (no máximo um por microfone ligado ao mesmo tempo).
  type Par = { vad: SherpaVad; historico: SherpaBuffer; realce: SherpaRealce | null };
  const livres: Par[] = [];
  let criados = 0;

  function novoPar(): Par {
    if (!existsSync(modelo)) {
      throw new Error(`Detector de fala ausente em ${modelo}. Baixe o modelo antes de usar a conversa por voz.`);
    }
    if (!sherpa) {
      // Pelo caminho resolvido, como em transcricao.ts, para funcionar no Electron empacotado.
      const req = createRequire(import.meta.url);
      sherpa = req(req.resolve("sherpa-onnx-node")) as Sherpa;
    }
    const config = {
      sileroVad: { model: modelo, threshold: limiar, minSilenceDuration: silencioFim, minSpeechDuration: falaMinima, windowSize: 512, maxSpeechDuration: maximoS },
      sampleRate: TAXA,
      numThreads: 1,
      provider: "cpu",
      debug: 0,
    };
    let vad: SherpaVad;
    try {
      vad = new sherpa.Vad(config, maximoS + 30);
    } catch (e) {
      erro = `Não foi possível carregar o detector de fala (arquivo corrompido?). Apague ${modelo} e baixe de novo. Detalhe: ${(e as Error).message}`;
      throw new Error(erro);
    }
    criados++;
    let realce: SherpaRealce | null = null;
    if (comRealce && existsSync(modeloRealce)) {
      try {
        realce = new sherpa.OnlineSpeechDenoiser({ model: { gtcrn: { model: modeloRealce }, numThreads: 1, provider: "cpu", debug: 0 } });
      } catch (e) {
        console.error(`[voz] realce de fala indisponível, seguindo sem ele: ${(e as Error).message}`);
      }
    }
    // Histórico com índices absolutos (os mesmos de front().start) para recortar a margem antes da fala.
    return { vad, historico: new sherpa.CircularBuffer((maximoS + 10) * TAXA), realce };
  }

  const pegar = (): Par => livres.pop() ?? novoPar();

  async function carregar(): Promise<void> {
    if (!livres.length) livres.push(novoPar()); // valida o modelo e deixa um detector pronto para o próximo segmentador
  }

  function criarSegmentador(eventos: EventosSegmentador): Segmentador {
    let par: Par | null = pegar();
    let falando = false;
    let atraso = 0; // amostras do microfone que o realce ainda segura e o VAD não viu

    /** Entrega os trechos prontos no VAD. forcado: o dono tocou em "terminei", então é ele: o filtro de voz não barra. */
    function entregar(forcado: boolean): number {
      if (!par) return 0;
      const { vad, historico } = par;
      let n = 0;
      while (!vad.isEmpty()) {
        const { start, samples } = vad.front(false);
        vad.pop();
        if (samples.length < trechoMinimo) continue;
        const de = Math.max(start - margem, historico.head());
        // O índice do VAD fica até `atraso` amostras antes do cru: a margem cobre o começo, o fim é estendido.
        const ate = Math.min(start + samples.length + Math.max(0, atraso), historico.head() + historico.size());
        const trecho = historico.get(de, ate - de, false);
        if (!forcado && opcoes.aceitarTrecho && !opcoes.aceitarTrecho(trecho)) continue;
        eventos.fimFala(trecho, forcado);
        n++;
      }
      return n;
    }

    return {
      alimentar(amostras) {
        const { vad, historico, realce } = (par ??= pegar()); // depois de reiniciar(), pega um par do estoque de novo
        const limpo = realce && energia(amostras) >= PORTA_REALCE ? realce.run({ samples: amostras, sampleRate: TAXA, enableExternalBuffer: false }).samples : amostras;
        historico.push(amostras);
        atraso += amostras.length - limpo.length;
        if (limpo.length) vad.acceptWaveform(limpo);
        const excesso = historico.size() - (maximoS + 5) * TAXA;
        if (excesso > 0) historico.pop(excesso);

        const detectado = vad.isDetected();
        if (detectado && !falando) eventos.inicioFala();
        falando = detectado;
        entregar(false);
      },
      encerrar() {
        if (!par) return false;
        par.vad.flush(); // a fala em andamento vira um trecho agora, sem esperar o silêncio
        falando = false;
        return entregar(true) > 0;
      },
      reiniciar() {
        // Devolve o par ao estoque: quem desliga o microfone chama reiniciar() e solta o segmentador.
        if (par) {
          par.vad.reset();
          par.historico.reset();
          par.realce?.reset();
          livres.push(par);
          par = null;
        }
        atraso = 0;
        falando = false;
      },
    };
  }

  return { estado, baixar, carregar, criarSegmentador, detectoresCriados: () => criados };
}
