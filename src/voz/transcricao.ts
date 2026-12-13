// Motor de transcrição local (RF-18): NVIDIA Parakeet TDT 0.6B v3 int8 via sherpa-onnx-node.
import { execFile } from "node:child_process";
import { createWriteStream, existsSync } from "node:fs";
import { mkdir, rename, rm } from "node:fs/promises";
import { createRequire } from "node:module";
import { availableParallelism } from "node:os";
import { join } from "node:path";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { Worker } from "node:worker_threads";

export const NOME_MODELO = "sherpa-onnx-nemo-parakeet-tdt-0.6b-v3-int8";
export const URL_MODELO = `https://github.com/k2-fsa/sherpa-onnx/releases/download/asr-models/${NOME_MODELO}.tar.bz2`;
const ARQUIVOS = ["encoder.int8.onnx", "decoder.int8.onnx", "joiner.int8.onnx", "tokens.txt"];
// No Git Bash o `tar` do PATH é o do MSYS, que não entende caminhos C:\.
const TAR = "C:\\Windows\\System32\\tar.exe";

const RAIZ = fileURLToPath(new URL("../../", import.meta.url));
export const pastaModelosPadrao = () => process.env.PAINEL_MODELOS ?? join(RAIZ, "data", "modelos");

export type Estado = "ausente" | "baixando" | "pronto" | "erro";
export interface EstadoModelo {
  estado: Estado;
  progresso: number;
  erro?: string;
}
export interface Transcricao {
  texto: string;
  ms: number;
}

// Código do worker em CommonJS puro: não depende do tsx nem de arquivo .js extra no build.
const CODIGO_WORKER = `
const { parentPort, workerData } = require("node:worker_threads");
const sherpa = require(workerData.sherpa);
let rec;
try {
  rec = new sherpa.OfflineRecognizer(workerData.config);
  parentPort.postMessage({ tipo: "pronto" });
} catch (e) {
  parentPort.postMessage({ tipo: "falha", mensagem: String((e && e.message) || e) });
}
parentPort.on("message", ({ id, amostras, taxa }) => {
  try {
    const s = rec.createStream();
    s.acceptWaveform({ samples: amostras, sampleRate: taxa });
    rec.decode(s);
    parentPort.postMessage({ id, texto: rec.getResult(s).text.trim() });
  } catch (e) {
    parentPort.postMessage({ id, erro: String((e && e.message) || e) });
  }
});
`;

type Resposta = { id: number; texto?: string; erro?: string };

export function criarTranscritor(pastaModelos = pastaModelosPadrao()) {
  const dir = join(pastaModelos, NOME_MODELO);
  let download: Promise<void> | null = null;
  let progresso = 0;
  let erro: string | undefined;
  let worker: Promise<Worker> | null = null;
  let seq = 0;
  const pendentes = new Map<number, { resolve: (t: string) => void; reject: (e: Error) => void }>();

  const faltando = () => ARQUIVOS.filter((a) => !existsSync(join(dir, a)));

  function estadoModelo(): EstadoModelo {
    if (download) return { estado: "baixando", progresso };
    if (erro) return { estado: "erro", progresso, erro };
    return faltando().length ? { estado: "ausente", progresso: 0 } : { estado: "pronto", progresso: 100 };
  }

  async function executarDownload(onProgresso?: (p: number) => void) {
    await mkdir(pastaModelos, { recursive: true });
    const arquivo = join(pastaModelos, `${NOME_MODELO}.tar.bz2`);
    const parcial = `${arquivo}.part`;
    const resp = await fetch(URL_MODELO);
    if (!resp.ok || !resp.body) throw new Error(`Falha ao baixar o modelo de voz: HTTP ${resp.status}.`);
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
    if (total && recebido !== total) throw new Error(`Download do modelo de voz incompleto (${recebido} de ${total} bytes).`);
    await rename(parcial, arquivo);

    // Extrai numa pasta temporária e só depois move: nunca fica modelo pela metade em `dir`.
    const temp = join(pastaModelos, ".extraindo");
    await rm(temp, { recursive: true, force: true });
    await mkdir(temp);
    try {
      await promisify(execFile)(TAR, ["-xjf", arquivo, "-C", temp]);
    } catch (e) {
      await rm(arquivo, { force: true });
      throw new Error(`Arquivo do modelo de voz corrompido; baixe de novo. (${(e as Error).message.trim()})`);
    }
    await rm(dir, { recursive: true, force: true });
    await rename(join(temp, NOME_MODELO), dir);
    await rm(temp, { recursive: true, force: true });
    await rm(arquivo, { force: true });
    const falta = faltando();
    if (falta.length) throw new Error(`Modelo de voz incompleto após extrair; faltam: ${falta.join(", ")}.`);
    onProgresso?.((progresso = 100));
  }

  function baixarModelo(onProgresso?: (p: number) => void): Promise<void> {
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
      // shortcut: quem chega depois só recebe o 100 final, não os passos; vira lista de ouvintes se a UI precisar.
      download.then(() => onProgresso(100), () => {});
    }
    return download;
  }

  function rejeitarPendentes(e: Error) {
    for (const p of pendentes.values()) p.reject(e);
    pendentes.clear();
  }

  function carregar(): Promise<Worker> {
    if (worker) return worker;
    const falta = faltando();
    if (falta.length) {
      return Promise.reject(new Error(`Modelo de voz ausente em ${dir} (faltam: ${falta.join(", ")}). Baixe o modelo antes de transcrever.`));
    }
    const config = {
      featConfig: { sampleRate: 16000, featureDim: 80 },
      modelConfig: {
        transducer: {
          encoder: join(dir, "encoder.int8.onnx"),
          decoder: join(dir, "decoder.int8.onnx"),
          joiner: join(dir, "joiner.int8.onnx"),
        },
        tokens: join(dir, "tokens.txt"),
        // Medido num i3 de 8 fios: com 2, o trecho de 2 s sai mais rápido e gasta menos da metade da CPU do que com 4.
        numThreads: Math.min(4, Math.max(2, Math.floor(availableParallelism() / 4))),
        provider: "cpu",
        modelType: "nemo_transducer",
        debug: 0,
      },
      decodingMethod: "greedy_search",
    };
    const sherpa = createRequire(import.meta.url).resolve("sherpa-onnx-node");
    const atual: Promise<Worker> = new Promise((resolve, reject) => {
      const w = new Worker(CODIGO_WORKER, { eval: true, workerData: { sherpa, config } });
      w.once("message", (m: { tipo: string; mensagem?: string }) => {
        if (m.tipo === "pronto") {
          w.on("message", (r: Resposta) => {
            const p = pendentes.get(r.id);
            pendentes.delete(r.id);
            if (r.erro !== undefined) p?.reject(new Error(`Falha na transcrição: ${r.erro}`));
            else p?.resolve(r.texto ?? "");
          });
          resolve(w);
        } else {
          erro = `Não foi possível carregar o modelo de voz (arquivo corrompido?). Apague ${dir} e baixe de novo. Detalhe: ${m.mensagem}`;
          reject(new Error(erro));
          void w.terminate();
        }
      });
      w.once("error", (e: Error) => {
        reject(e);
        rejeitarPendentes(new Error(`O motor de transcrição falhou: ${e.message}`));
      });
      w.once("exit", () => {
        if (worker === atual) worker = null;
        rejeitarPendentes(new Error("O motor de transcrição foi encerrado."));
      });
    });
    worker = atual;
    atual.catch(() => {
      if (worker === atual) worker = null;
    });
    return atual;
  }

  async function transcrever(amostras: Float32Array, taxa = 16000): Promise<Transcricao> {
    const w = await carregar();
    if (amostras.length === 0) return { texto: "", ms: 0 };
    const t0 = performance.now();
    const id = ++seq;
    // 0,3 s de silêncio nas pontas: sem ele o Parakeet erra mais a primeira palavra de trechos curtos ("Fuseco").
    const folga = Math.round(taxa * 0.3);
    const comFolga = new Float32Array(amostras.length + 2 * folga);
    comFolga.set(amostras, folga);
    // O sherpa reamostra sozinho quando a taxa difere da featConfig (16 kHz).
    const texto = await new Promise<string>((resolve, reject) => {
      pendentes.set(id, { resolve, reject });
      w.postMessage({ id, amostras: comFolga, taxa });
    });
    return { texto, ms: Math.round(performance.now() - t0) };
  }

  async function descarregar(): Promise<void> {
    const atual = worker;
    worker = null;
    const w = await atual?.catch(() => null);
    await w?.terminate();
  }

  // carregar() pré-aquece o modelo (ex.: ao subir o servidor) para a primeira fala não pagar o carregamento.
  return { pasta: dir, estadoModelo, baixarModelo, carregar, transcrever, descarregar };
}

export type Transcritor = ReturnType<typeof criarTranscritor>;
