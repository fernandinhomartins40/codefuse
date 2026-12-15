// Motor de fala local (TTS) via sherpa-onnx-node: Supertonic 3 (padrão), Canora pt-BR (arquitetura Kokoro), Kokoro
// multilíngue e Piper pt-BR int8.
// Mesmo padrão de transcricao.ts. O texto passa pelo normalizador pt-BR (normalizar.ts) antes do fonemizador.
import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { createWriteStream, existsSync } from "node:fs";
import { appendFile, mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { availableParallelism } from "node:os";
import { join } from "node:path";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { promisify } from "node:util";
import { Worker } from "node:worker_threads";
import { VOZ_PADRAO, VOZES_CANORA, VOZES_KOKORO, VOZES_SUPER, type Audio, type Fala, type OpcoesFala, type Voz, type VozCanora, type VozKokoro, type VozGemini, type VozPiper, type VozSuper } from "../jarvis/contratos.js";
import type { EstadoModeloVoz } from "../tipos.js";
import { ehGemini, criarVozGemini } from "./gemini.js";
import { normalizarFala } from "./normalizar.js";
import { pastaModelosPadrao } from "./transcricao.js";

export type VozLocal = Exclude<Voz, VozGemini>;
export const ehSuper = (v: Voz): v is VozSuper => (VOZES_SUPER as Voz[]).includes(v);
export const PASTA_SUPER = "sherpa-onnx-supertonic-3-tts-int8-2026-05-11";
const ARQUIVOS_SUPER = ["duration_predictor.int8.onnx", "text_encoder.int8.onnx", "vector_estimator.int8.onnx", "vocoder.int8.onnx", "tts.json", "unicode_indexer.bin", "voice.bin"];
// No modelo, as vozes 0 a 4 são femininas e 5 a 9, masculinas. 1,15 é o ritmo de conversa; abaixo disso soa lido.
const SID_SUPER = 5;
const RITMO_SUPER = 1.15;
export const ehCanora = (v: Voz): v is VozCanora => (VOZES_CANORA as Voz[]).includes(v);

// Canora Portuguese (https://huggingface.co/empiriolabsai/canora-portuguese, Apache 2.0), fixada numa revisão.
// O ONNX fp32 roda no Kokoro do sherpa com os metadados que ele exige (anexados aqui) e o espeak-ng pt-br.
// O int8 é mais lento neste tipo de CPU e soa pior (UTMOS 3,4 contra 4,2 do fp32, medido pelo autor).
export const PASTA_CANORA = "canora-portuguese-v1";
const REVISAO_CANORA = "31b9c7c904c196c84c530df7d3211e64dc8cd4b4";
const URL_CANORA = `https://huggingface.co/empiriolabsai/canora-portuguese/resolve/${REVISAO_CANORA}`;
const SHA256_CANORA = "b0c55f6b4125b551159bc13b6d27a31750f670392dacf0c7e829b1a7b304d1c7"; // onnx/model.onnx
const URL_ESPEAK = "https://github.com/k2-fsa/sherpa-onnx/releases/download/tts-models/espeak-ng-data.tar.bz2";
const TOTAL_CANORA = 325_500_111 + 2 * 522_240 + 7_252_012; // modelo + duas vozes + espeak-ng-data, para o progresso
const SID_CANORA: Record<VozCanora, number> = { "canora-beatriz": 0, "canora-rafael": 1 };
const METADADOS_CANORA = {
  model_type: "kokoro",
  sample_rate: "24000",
  n_speakers: "2",
  has_espeak: "1",
  version: "2",
  voice: "pt-br",
  style_dim: "510,1,256",
  speaker_names: "beatriz,rafael",
};

// Kokoro 82M v1.0 (hexgrad/Kokoro-82M, Apache 2.0), no pacote pronto do sherpa-onnx. As vozes pt são pf_dora, pm_alex e pm_santa.
export const ehKokoro = (v: Voz): v is VozKokoro => (VOZES_KOKORO as Voz[]).includes(v);
export const PASTA_KOKORO = "kokoro-multi-lang-v1_0";
const SID_KOKORO: Record<VozKokoro, number> = { "kokoro-dora": 42, "kokoro-alex": 43, "kokoro-santa": 44 };

export const nomeModeloVoz = (voz: VozLocal) =>
  ehSuper(voz) ? PASTA_SUPER : ehCanora(voz) ? PASTA_CANORA : ehKokoro(voz) ? PASTA_KOKORO : `vits-piper-pt_BR-${voz}-int8`;
export const urlModeloVoz = (voz: VozPiper | VozSuper | VozKokoro) =>
  `https://github.com/k2-fsa/sherpa-onnx/releases/download/tts-models/${nomeModeloVoz(voz)}.tar.bz2`;
const arquivosVoz = (voz: VozLocal) =>
  ehSuper(voz)
    ? ARQUIVOS_SUPER
    : ehCanora(voz)
    ? ["model.onnx", "voices.bin", "tokens.txt", join("espeak-ng-data", "phontab"), ".pronto"]
    : ehKokoro(voz)
    ? ["model.onnx", "voices.bin", "tokens.txt", join("espeak-ng-data", "phontab")]
    : [`pt_BR-${voz}.onnx`, "tokens.txt", join("espeak-ng-data", "phontab")];
// No Git Bash o `tar` do PATH é o do MSYS, que não entende caminhos C:\.
const TAR = "C:\\Windows\\System32\\tar.exe";

/** Protobuf mínimo: anexar o campo 14 (metadata_props) ao fim do ModelProto do ONNX acrescenta metadados. */
export function metadadosOnnx(meta: Record<string, string>): Buffer {
  const varint = (n: number) => {
    const b: number[] = [];
    for (; n > 127; n >>>= 7) b.push((n & 127) | 128);
    b.push(n);
    return Buffer.from(b);
  };
  const campo = (num: number, dados: Buffer) => Buffer.concat([varint((num << 3) | 2), varint(dados.length), dados]);
  return Buffer.concat(Object.entries(meta).map(([k, v]) => campo(14, Buffer.concat([campo(1, Buffer.from(k)), campo(2, Buffer.from(v))]))));
}

/** Baixa `url` para `destino`, avisando cada pedaço recebido; devolve o sha256. */
async function baixarArquivo(url: string, destino: string, aoReceber: (bytes: number, total: number) => void): Promise<string> {
  const nome = url.split("/").pop();
  const resp = await fetch(url);
  if (!resp.ok || !resp.body) throw new Error(`Falha ao baixar ${nome}: HTTP ${resp.status}.`);
  const total = Number(resp.headers.get("content-length")) || 0;
  const hash = createHash("sha256");
  let recebido = 0;
  await pipeline(
    Readable.fromWeb(resp.body as import("node:stream/web").ReadableStream),
    async function* (origem: AsyncIterable<Buffer>) {
      for await (const pedaco of origem) {
        recebido += pedaco.length;
        hash.update(pedaco);
        aoReceber(pedaco.length, total);
        yield pedaco;
      }
    },
    createWriteStream(destino),
  );
  if (total && recebido !== total) throw new Error(`Download de ${nome} incompleto (${recebido} de ${total} bytes).`);
  return hash.digest("hex");
}

const CODIGO_WORKER = `
const { parentPort, workerData } = require("node:worker_threads");
const sherpa = require(workerData.sherpa);
let tts;
// A Supertonic recebe idioma e passos (5: metade do tempo de 10 e, medido pela transcrição de volta, tão clara quanto 8).
const gerar = (text, sid, speed) => workerData.idioma
  ? tts.generate({ text, enableExternalBuffer: false, generationConfig: { sid, speed, numSteps: 5, extra: { lang: workerData.idioma } } })
  : tts.generate({ text, sid, speed, enableExternalBuffer: false });
try {
  tts = new sherpa.OfflineTts(workerData.config);
  gerar("Oi.", 0, 1); // aquece: a primeira síntese custa o dobro
  parentPort.postMessage({ tipo: "pronto", taxa: tts.sampleRate });
} catch (e) {
  parentPort.postMessage({ tipo: "falha", mensagem: String((e && e.message) || e) });
}
parentPort.on("message", ({ id, texto, velocidade, sid }) => {
  try {
    const a = gerar(texto, sid, velocidade);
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
  let voz: Voz = opcoes.voz ?? VOZ_PADRAO;
  // Com uma voz Gemini, a local padrão fica de reserva: estado, download e worker são dela.
  const localDe = (v: Voz): VozLocal => (ehGemini(v) ? (VOZ_PADRAO as VozLocal) : v);
  const local = () => localDe(voz);
  const gemini = criarVozGemini({ chave: opcoes.chaveGoogle ?? (() => undefined), buscar: opcoes.buscar });
  // Estado de download por modelo (as duas vozes Canora dividem um): pode baixar um enquanto outro ainda baixa.
  const downloads = new Map<string, Promise<void>>();
  const progresso = new Map<string, number>();
  const erros = new Map<string, string>();
  let worker: Promise<Carregado> | null = null;
  let dirCarregado = ""; // modelo no worker; trocar entre vozes do mesmo modelo não recarrega
  let seq = 0;
  const pendentes = new Map<number, { resolve: (a: Audio) => void; reject: (e: Error) => void }>();
  // Frases curtas repetidas ("Pois não?", "Até mais.") saem do cache, sem esperar a síntese.
  const cache = new Map<string, Audio>();

  const dirVoz = (v: VozLocal) => join(pastaModelos, nomeModeloVoz(v));
  const faltando = (v: VozLocal) => arquivosVoz(v).filter((a) => !existsSync(join(dirVoz(v), a)));

  function estado(): EstadoModeloVoz {
    const m = nomeModeloVoz(local());
    const p = progresso.get(m) ?? 0;
    if (downloads.has(m)) return { estado: "baixando", progresso: p };
    const erro = erros.get(m);
    if (erro) return { estado: "erro", progresso: p, erro };
    return faltando(local()).length ? { estado: "ausente", progresso: 0 } : { estado: "pronto", progresso: 100 };
  }

  /** totalFixo: soma de vários arquivos; sem ele, vale o tamanho do próprio download. */
  function contador(nome: string, onProgresso?: (p: number) => void, totalFixo?: number) {
    let recebido = 0;
    return (bytes: number, totalArquivo: number) => {
      recebido += bytes;
      const total = totalFixo ?? totalArquivo;
      const p = total ? Math.min(99, Math.floor((recebido / total) * 100)) : 0;
      if (p !== progresso.get(nome)) {
        progresso.set(nome, p);
        onProgresso?.(p);
      }
    };
  }

  async function baixarCanora(onProgresso?: (p: number) => void) {
    const dir = join(pastaModelos, PASTA_CANORA);
    // Monta tudo numa pasta temporária e só depois move: nunca fica modelo pela metade em `dir`.
    const temp = join(pastaModelos, `.baixando-${PASTA_CANORA}`);
    await rm(temp, { recursive: true, force: true });
    await mkdir(join(temp, "voices"), { recursive: true });
    const contar = contador(PASTA_CANORA, onProgresso, TOTAL_CANORA);
    try {
      for (const v of ["beatriz", "rafael"]) await baixarArquivo(`${URL_CANORA}/voices/${v}.bin`, join(temp, "voices", `${v}.bin`), contar);
      await baixarArquivo(`${URL_CANORA}/config.json`, join(temp, "config.json"), () => {});
      const espeak = join(temp, "espeak-ng-data.tar.bz2");
      await baixarArquivo(URL_ESPEAK, espeak, contar);
      await promisify(execFile)(TAR, ["-xjf", espeak, "-C", temp]);
      await rm(espeak, { force: true });
      const modelo = join(temp, "model.onnx");
      if ((await baixarArquivo(`${URL_CANORA}/onnx/model.onnx`, modelo, contar)) !== SHA256_CANORA) {
        throw new Error("Arquivo da voz Canora corrompido (sha256 não confere). Baixe de novo.");
      }
      await appendFile(modelo, metadadosOnnx(METADADOS_CANORA));
      // voices.bin: as vozes na ordem dos ids; tokens.txt: o vocabulário do config.json, "símbolo id" por linha.
      const vozes = await Promise.all(["beatriz", "rafael"].map((v) => readFile(join(temp, "voices", `${v}.bin`))));
      await writeFile(join(temp, "voices.bin"), Buffer.concat(vozes));
      const { vocab } = JSON.parse(await readFile(join(temp, "config.json"), "utf8")) as { vocab: Record<string, number> };
      await writeFile(join(temp, "tokens.txt"), Object.entries(vocab).map(([s, i]) => `${s} ${i}`).join("\n") + "\n");
      await writeFile(join(temp, ".pronto"), REVISAO_CANORA);
      await rm(dir, { recursive: true, force: true });
      await rename(temp, dir);
    } finally {
      await rm(temp, { recursive: true, force: true });
    }
    progresso.set(PASTA_CANORA, 100);
    onProgresso?.(100);
  }

  /** Piper, Supertonic e Kokoro: um .tar.bz2 pronto do sherpa-onnx. */
  async function baixarPiper(v: VozPiper | VozSuper | VozKokoro, onProgresso?: (p: number) => void) {
    const nome = nomeModeloVoz(v);
    const dir = dirVoz(v);
    await mkdir(pastaModelos, { recursive: true });
    const arquivo = join(pastaModelos, `${nome}.tar.bz2`);
    const parcial = `${arquivo}.part`;
    await baixarArquivo(urlModeloVoz(v), parcial, contador(nome, onProgresso));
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
    progresso.set(nome, 100);
    onProgresso?.(100);
  }

  function baixarVoz(v: VozLocal, onProgresso?: (p: number) => void): Promise<void> {
    const m = nomeModeloVoz(v);
    let d = downloads.get(m);
    if (!d) {
      progresso.set(m, 0);
      erros.delete(m);
      d = (ehCanora(v) ? baixarCanora(onProgresso) : baixarPiper(v, onProgresso))
        .catch((e: Error) => {
          erros.set(m, e.message);
          throw e;
        })
        .finally(() => downloads.delete(m));
      downloads.set(m, d);
    } else if (onProgresso) {
      // shortcut: quem chega depois só recebe o 100 final, não os passos; vira lista de ouvintes se a UI precisar.
      d.then(() => onProgresso(100), () => {});
    }
    return d;
  }

  const baixar = async (onProgresso?: (p: number) => void) => {
    if (faltando(local()).length) await baixarVoz(local(), onProgresso);
  };

  function rejeitarPendentes(e: Error) {
    for (const p of pendentes.values()) p.reject(e);
    pendentes.clear();
  }

  function iniciar(): Promise<Carregado> {
    if (worker) return worker;
    const v = local();
    const dir = dirVoz(v);
    const falta = faltando(v);
    if (falta.length) {
      return Promise.reject(new Error(`Voz ${v} ausente em ${dir} (faltam: ${falta.join(", ")}). Baixe a voz antes de sintetizar.`));
    }
    const espeak = join(dir, "espeak-ng-data");
    const nucleos = availableParallelism();
    const config = {
      model: {
        ...(ehSuper(v)
          ? {
              supertonic: {
                durationPredictor: join(dir, ARQUIVOS_SUPER[0]),
                textEncoder: join(dir, ARQUIVOS_SUPER[1]),
                vectorEstimator: join(dir, ARQUIVOS_SUPER[2]),
                vocoder: join(dir, ARQUIVOS_SUPER[3]),
                ttsJson: join(dir, ARQUIVOS_SUPER[4]),
                unicodeIndexer: join(dir, ARQUIVOS_SUPER[5]),
                voiceStyle: join(dir, ARQUIVOS_SUPER[6]),
              },
            }
          : ehCanora(v) || ehKokoro(v)
          ? { kokoro: { model: join(dir, "model.onnx"), voices: join(dir, "voices.bin"), tokens: join(dir, "tokens.txt"), dataDir: espeak, lang: "pt-br" } }
          : { vits: { model: join(dir, `pt_BR-${v}.onnx`), tokens: join(dir, "tokens.txt"), dataDir: espeak } }),
        // A Canora pesa ~4x a Piper: com todos os núcleos a frase curta fica perto de 1 s num i3 de notebook.
        numThreads: ehSuper(v) ? Math.min(4, nucleos) : ehCanora(v) || ehKokoro(v) ? Math.min(8, Math.max(2, nucleos)) : Math.min(4, Math.max(2, Math.floor(nucleos / 4))),
        provider: "cpu",
        debug: 0,
      },
      maxNumSentences: 1,
    };
    const req = createRequire(import.meta.url);
    const sherpa = req.resolve("sherpa-onnx-node");
    // O sherpa-onnx 2.x tirou o espeak-ng: Piper e Kokoro sem fonemizador externo não tokenizam e o generate derruba o processo.
    const versao = (req("sherpa-onnx-node/package.json") as { version: string }).version;
    if (Number(versao.split(".")[0]) >= 2) {
      return Promise.reject(new Error(`A fala precisa do sherpa-onnx-node 1.x (com espeak-ng); instalado: ${versao}.`));
    }
    dirCarregado = dir;
    const atual: Promise<Carregado> = new Promise((resolve, reject) => {
      const w = new Worker(CODIGO_WORKER, { eval: true, workerData: { sherpa, config, idioma: ehSuper(v) ? "pt" : undefined } });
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
          erros.set(nomeModeloVoz(v), msg);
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
    // shortcut: a voz Gemini ignora a velocidade (a API não tem esse ajuste); reamostrar se o dono pedir.
    if (ehGemini(voz) && texto.trim()) {
      const ch = `${voz}|${texto}`;
      const a = cache.get(ch) ?? (await gemini.sintetizar(texto, voz));
      if (a) {
        // A cota grátis é de poucos pedidos por dia: frase curta repetida não gasta outro.
        if (texto.length <= 40 && !cache.has(ch)) {
          if (cache.size >= 30) cache.delete(cache.keys().next().value!);
          cache.set(ch, a);
        }
        return a;
      }
    }
    const { w, taxa } = await iniciar();
    if (!texto.trim()) return { amostras: new Float32Array(0), taxa };
    const vl = local();
    // speed do sherpa divide o length_scale: length_scale = 1 / velocidade.
    const v = Math.min(2, Math.max(0.5, Number.isFinite(velocidade) ? velocidade : 1)) * (ehSuper(vl) ? RITMO_SUPER : 1);
    const chave = `${vl}|${v}|${texto}`;
    const guardado = cache.get(chave);
    if (guardado) return guardado;
    const id = ++seq;
    const sid = ehSuper(vl) ? SID_SUPER + VOZES_SUPER.indexOf(vl) : ehCanora(vl) ? SID_CANORA[vl] : ehKokoro(vl) ? SID_KOKORO[vl] : 0;
    const audio = await new Promise<Audio>((resolve, reject) => {
      pendentes.set(id, { resolve, reject });
      w.postMessage({ id, texto: normalizarFala(texto), velocidade: v, sid });
    });
    if (texto.length <= 40) {
      if (cache.size >= 30) cache.delete(cache.keys().next().value!);
      cache.set(chave, audio);
    }
    return audio;
  }

  async function descarregar(): Promise<void> {
    const atual = worker;
    worker = null;
    const c = await atual?.catch(() => null);
    await c?.w.terminate();
  }

  async function trocarVoz(nova: Voz): Promise<void> {
    const l = localDe(nova);
    if (faltando(l).length) await baixarVoz(l);
    if (worker && dirVoz(l) === dirCarregado) {
      voz = nova; // outra voz do mesmo modelo: só muda o id do locutor
      return;
    }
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
