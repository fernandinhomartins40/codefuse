// Motor de fala local (TTS): vozes Piper pt-BR int8 via sherpa-onnx-node. Mesmo padrão de transcricao.ts.
import { execFile } from "node:child_process";
import { createWriteStream, existsSync } from "node:fs";
import { mkdir, rename, rm } from "node:fs/promises";
import { createRequire } from "node:module";
import { availableParallelism } from "node:os";
import { join } from "node:path";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { promisify } from "node:util";
import { Worker } from "node:worker_threads";
import type { Audio, Fala, OpcoesFala, VozPiper } from "../jarvis/contratos.js";
import type { EstadoModeloVoz } from "../tipos.js";
import { pastaModelosPadrao } from "./transcricao.js";

export const nomeModeloVoz = (voz: VozPiper) => `vits-piper-pt_BR-${voz}-int8`;
export const urlModeloVoz = (voz: VozPiper) =>
  `https://github.com/k2-fsa/sherpa-onnx/releases/download/tts-models/${nomeModeloVoz(voz)}.tar.bz2`;
const arquivosVoz = (voz: VozPiper) => [`pt_BR-${voz}.onnx`, "tokens.txt", join("espeak-ng-data", "phontab")];
// No Git Bash o `tar` do PATH é o do MSYS, que não entende caminhos C:\.
const TAR = "C:\\Windows\\System32\\tar.exe";

const CODIGO_WORKER = `
const { parentPort, workerData } = require("node:worker_threads");
const sherpa = require(workerData.sherpa);
let tts;
try {
  tts = new sherpa.OfflineTts(workerData.config);
  parentPort.postMessage({ tipo: "pronto", taxa: tts.sampleRate });
} catch (e) {
  parentPort.postMessage({ tipo: "falha", mensagem: String((e && e.message) || e) });
}
parentPort.on("message", ({ id, texto, velocidade }) => {
  try {
    const a = tts.generate({ text: texto, sid: 0, speed: velocidade, enableExternalBuffer: false });
    parentPort.postMessage({ id, amostras: a.samples, taxa: a.sampleRate }, [a.samples.buffer]);
  } catch (e) {
    parentPort.postMessage({ id, erro: String((e && e.message) || e) });
  }
});
`;

type Resposta = { id: number; amostras?: Float32Array; taxa?: number; erro?: string };
type Carregado = { w: Worker; taxa: number };

export function criarFala(opcoes: OpcoesFala = {}): Fala {
  const pastaModelos = opcoes.pastaModelos ?? pastaModelosPadrao();
  let voz: VozPiper = opcoes.voz ?? "faber-medium";
  // Estado de download por voz: trocarVoz pode baixar uma enquanto outra ainda baixa.
  const downloads = new Map<VozPiper, Promise<void>>();
  const progresso = new Map<VozPiper, number>();
  const erros = new Map<VozPiper, string>();
  let worker: Promise<Carregado> | null = null;
  let seq = 0;
  const pendentes = new Map<number, { resolve: (a: Audio) => void; reject: (e: Error) => void }>();

  const dirVoz = (v: VozPiper) => join(pastaModelos, nomeModeloVoz(v));
  const faltando = (v: VozPiper) => arquivosVoz(v).filter((a) => !existsSync(join(dirVoz(v), a)));

  function estado(): EstadoModeloVoz {
    const p = progresso.get(voz) ?? 0;
    if (downloads.has(voz)) return { estado: "baixando", progresso: p };
    const erro = erros.get(voz);
    if (erro) return { estado: "erro", progresso: p, erro };
    return faltando(voz).length ? { estado: "ausente", progresso: 0 } : { estado: "pronto", progresso: 100 };
  }

  async function executarDownload(v: VozPiper, onProgresso?: (p: number) => void) {
    const nome = nomeModeloVoz(v);
    const dir = dirVoz(v);
    await mkdir(pastaModelos, { recursive: true });
    const arquivo = join(pastaModelos, `${nome}.tar.bz2`);
    const parcial = `${arquivo}.part`;
    const resp = await fetch(urlModeloVoz(v));
    if (!resp.ok || !resp.body) throw new Error(`Falha ao baixar a voz ${v}: HTTP ${resp.status}.`);
    const total = Number(resp.headers.get("content-length")) || 0;
    let recebido = 0;
    await pipeline(
      Readable.fromWeb(resp.body as import("node:stream/web").ReadableStream),
      async function* (origem: AsyncIterable<Buffer>) {
        for await (const pedaco of origem) {
          recebido += pedaco.length;
          const p = total ? Math.min(99, Math.floor((recebido / total) * 100)) : 0;
          if (p !== progresso.get(v)) {
            progresso.set(v, p);
            onProgresso?.(p);
          }
          yield pedaco;
        }
      },
      createWriteStream(parcial),
    );
    if (total && recebido !== total) throw new Error(`Download da voz ${v} incompleto (${recebido} de ${total} bytes).`);
    await rename(parcial, arquivo);

    // Extrai numa pasta temporária própria da voz e só depois move: nunca fica voz pela metade em `dir`.
    const temp = join(pastaModelos, `.extraindo-${v}`);
    await rm(temp, { recursive: true, force: true });
    await mkdir(temp);
    try {
      await promisify(execFile)(TAR, ["-xjf", arquivo, "-C", temp]);
    } catch (e) {
      await rm(arquivo, { force: true });
      await rm(temp, { recursive: true, force: true });
      throw new Error(`Arquivo da voz ${v} corrompido; baixe de novo. (${(e as Error).message.trim()})`);
    }
    await rm(dir, { recursive: true, force: true });
    await rename(join(temp, nome), dir);
    await rm(temp, { recursive: true, force: true });
    await rm(arquivo, { force: true });
    const falta = faltando(v);
    if (falta.length) throw new Error(`Voz ${v} incompleta após extrair; faltam: ${falta.join(", ")}.`);
    progresso.set(v, 100);
    onProgresso?.(100);
  }

  function baixarVoz(v: VozPiper, onProgresso?: (p: number) => void): Promise<void> {
    let d = downloads.get(v);
    if (!d) {
      progresso.set(v, 0);
      erros.delete(v);
      d = executarDownload(v, onProgresso)
        .catch((e: Error) => {
          erros.set(v, e.message);
          throw e;
        })
        .finally(() => downloads.delete(v));
      downloads.set(v, d);
    } else if (onProgresso) {
      // shortcut: quem chega depois só recebe o 100 final, não os passos; vira lista de ouvintes se a UI precisar.
      d.then(() => onProgresso(100), () => {});
    }
    return d;
  }

  const baixar = async (onProgresso?: (p: number) => void) => {
    if (faltando(voz).length) await baixarVoz(voz, onProgresso);
  };

  function rejeitarPendentes(e: Error) {
    for (const p of pendentes.values()) p.reject(e);
    pendentes.clear();
  }

  function iniciar(): Promise<Carregado> {
    if (worker) return worker;
    const v = voz;
    const dir = dirVoz(v);
    const falta = faltando(v);
    if (falta.length) {
      return Promise.reject(new Error(`Voz ${v} ausente em ${dir} (faltam: ${falta.join(", ")}). Baixe a voz antes de sintetizar.`));
    }
    const config = {
      model: {
        vits: { model: join(dir, `pt_BR-${v}.onnx`), tokens: join(dir, "tokens.txt"), dataDir: join(dir, "espeak-ng-data") },
        numThreads: Math.min(4, Math.max(2, Math.floor(availableParallelism() / 4))),
        provider: "cpu",
        debug: 0,
      },
      maxNumSentences: 1,
    };
    const req = createRequire(import.meta.url);
    const sherpa = req.resolve("sherpa-onnx-node");
    // O sherpa-onnx 2.x tirou o espeak-ng: Piper sem fonemizador externo não tokeniza e o generate derruba o processo.
    const versao = (req("sherpa-onnx-node/package.json") as { version: string }).version;
    if (Number(versao.split(".")[0]) >= 2) {
      return Promise.reject(new Error(`A fala Piper precisa do sherpa-onnx-node 1.x (com espeak-ng); instalado: ${versao}.`));
    }
    const atual: Promise<Carregado> = new Promise((resolve, reject) => {
      const w = new Worker(CODIGO_WORKER, { eval: true, workerData: { sherpa, config } });
      w.once("message", (m: { tipo: string; taxa?: number; mensagem?: string }) => {
        if (m.tipo === "pronto") {
          w.on("message", (r: Resposta) => {
            const p = pendentes.get(r.id);
            pendentes.delete(r.id);
            if (r.erro !== undefined) p?.reject(new Error(`Falha na síntese de fala: ${r.erro}`));
            else p?.resolve({ amostras: r.amostras ?? new Float32Array(0), taxa: r.taxa ?? m.taxa! });
          });
          resolve({ w, taxa: m.taxa! });
        } else {
          const msg = `Não foi possível carregar a voz ${v} (arquivo corrompido?). Apague ${dir} e baixe de novo. Detalhe: ${m.mensagem}`;
          erros.set(v, msg);
          reject(new Error(msg));
          void w.terminate();
        }
      });
      w.once("error", (e: Error) => {
        reject(e);
        rejeitarPendentes(new Error(`O motor de fala falhou: ${e.message}`));
      });
      w.once("exit", () => {
        if (worker === atual) worker = null;
        rejeitarPendentes(new Error("O motor de fala foi encerrado."));
      });
    });
    worker = atual;
    atual.catch(() => {
      if (worker === atual) worker = null;
    });
    return atual;
  }

  async function sintetizar(texto: string, velocidade = 1): Promise<Audio> {
    const { w, taxa } = await iniciar();
    if (!texto.trim()) return { amostras: new Float32Array(0), taxa };
    // speed do sherpa divide o length_scale: length_scale = 1 / velocidade.
    const v = Math.min(2, Math.max(0.5, Number.isFinite(velocidade) ? velocidade : 1));
    const id = ++seq;
    return new Promise<Audio>((resolve, reject) => {
      pendentes.set(id, { resolve, reject });
      w.postMessage({ id, texto, velocidade: v });
    });
  }

  async function descarregar(): Promise<void> {
    const atual = worker;
    worker = null;
    const c = await atual?.catch(() => null);
    await c?.w.terminate();
  }

  async function trocarVoz(nova: VozPiper): Promise<void> {
    if (faltando(nova).length) await baixarVoz(nova);
    if (nova === voz && worker) return;
    await descarregar();
    voz = nova;
    await iniciar();
  }

  return {
    estado,
    baixar,
    carregar: async () => void (await iniciar()),
    sintetizar,
    trocarVoz,
    vozAtual: () => voz,
    descarregar,
  };
}
