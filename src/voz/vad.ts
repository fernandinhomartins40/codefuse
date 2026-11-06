// Detector de fala (VAD) do assistente de voz: Silero VAD via sherpa-onnx-node, no processo principal
// (cada alimentar() de 20 ms custa bem menos de 1 ms; ver src/voz/verificar-vad.ts).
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
const TAXA = 16000;

export interface OpcoesVad {
  pastaModelos?: string; // padrão: PAINEL_MODELOS ou data/modelos
  limiar?: number; // probabilidade de fala do Silero (0-1); padrão 0.5
  silencioFimMs?: number; // silêncio que encerra o trecho; padrão 700
  falaMinimaMs?: number; // fala contínua para disparar inicioFala; padrão 200
  trechoMinimoMs?: number; // trechos menores são descartados (tosse, clique); padrão 250
  margemAntesMs?: number; // áudio incluído antes do início detectado; padrão 300
  trechoMaximoS?: number; // trechos mais longos são cortados e entregues; padrão 30
}

interface SherpaVad {
  acceptWaveform(s: Float32Array): void;
  isDetected(): boolean;
  isEmpty(): boolean;
  front(externo?: boolean): { start: number; samples: Float32Array };
  pop(): void;
  reset(): void;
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
}

export function criarVad(opcoes: OpcoesVad = {}): Vad & { detectoresCriados(): number } {
  const pasta = opcoes.pastaModelos ?? pastaModelosPadrao();
  const modelo = join(pasta, ARQUIVO_VAD);
  const limiar = opcoes.limiar ?? 0.5;
  const silencioFim = (opcoes.silencioFimMs ?? 700) / 1000;
  const falaMinima = (opcoes.falaMinimaMs ?? 200) / 1000;
  const trechoMinimo = Math.round(((opcoes.trechoMinimoMs ?? 250) / 1000) * TAXA);
  const margem = Math.round(((opcoes.margemAntesMs ?? 300) / 1000) * TAXA);
  const maximoS = opcoes.trechoMaximoS ?? 30;

  let download: Promise<void> | null = null;
  let progresso = 0;
  let erro: string | undefined;
  let sherpa: Sherpa | null = null;

  function estado(): EstadoModeloVoz {
    if (download) return { estado: "baixando", progresso };
    if (erro) return { estado: "erro", progresso, erro };
    return existsSync(modelo) ? { estado: "pronto", progresso: 100 } : { estado: "ausente", progresso: 0 };
  }

  async function executarDownload(onProgresso?: (p: number) => void) {
    await mkdir(pasta, { recursive: true });
    const parcial = `${modelo}.part`;
    const resp = await fetch(URL_VAD);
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
    await rename(parcial, modelo);
    onProgresso?.((progresso = 100));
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
  type Par = { vad: SherpaVad; historico: SherpaBuffer };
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
    // Histórico com índices absolutos (os mesmos de front().start) para recortar a margem antes da fala.
    return { vad, historico: new sherpa.CircularBuffer((maximoS + 10) * TAXA) };
  }

  const pegar = (): Par => livres.pop() ?? novoPar();

  async function carregar(): Promise<void> {
    if (!livres.length) livres.push(novoPar()); // valida o modelo e deixa um detector pronto para o próximo segmentador
  }

  function criarSegmentador(eventos: EventosSegmentador): Segmentador {
    let par: Par | null = pegar();
    let falando = false;

    return {
      alimentar(amostras) {
        const { vad, historico } = (par ??= pegar()); // depois de reiniciar(), pega um par do estoque de novo
        vad.acceptWaveform(amostras);
        historico.push(amostras);
        const excesso = historico.size() - (maximoS + 5) * TAXA;
        if (excesso > 0) historico.pop(excesso);

        const detectado = vad.isDetected();
        if (detectado && !falando) eventos.inicioFala();
        falando = detectado;

        while (!vad.isEmpty()) {
          const { start, samples } = vad.front(false);
          vad.pop();
          if (samples.length < trechoMinimo) continue;
          const de = Math.max(start - margem, historico.head());
          const ate = Math.min(start + samples.length, historico.head() + historico.size());
          eventos.fimFala(historico.get(de, ate - de, false));
        }
      },
      reiniciar() {
        // Devolve o par ao estoque: quem desliga o microfone chama reiniciar() e solta o segmentador.
        if (par) {
          par.vad.reset();
          par.historico.reset();
          livres.push(par);
          par = null;
        }
        falando = false;
      },
    };
  }

  return { estado, baixar, carregar, criarSegmentador, detectoresCriados: () => criados };
}
