// Verificação de locutor (opcional): "Ensinar minha voz" grava 3 frases do dono e guarda só a impressão da voz
// (um vetor de 512 números) em data/locutor.json. Com ela ligada, trechos de outra voz (TV, gente ao redor) são
// descartados antes da transcrição. Modelo CAM++ do 3D-Speaker (Apache 2.0) via sherpa-onnx-node, tudo local.
import { createWriteStream, existsSync } from "node:fs";
import { mkdir, rename, rm } from "node:fs/promises";
import { createRequire } from "node:module";
import { join } from "node:path";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import express from "express";
import { DADOS, gravarAtomico, lerJsonDeDados } from "../config.js";
import type { EstadoModeloVoz } from "../tipos.js";
import { pastaModelosPadrao } from "./transcricao.js";

export const ARQUIVO_LOCUTOR = "3dspeaker_speech_campplus_sv_en_voxceleb_16k.onnx";
const URL_LOCUTOR = `https://github.com/k2-fsa/sherpa-onnx/releases/download/speaker-recongition-models/${ARQUIVO_LOCUTOR}`;
const TAXA = 16000;
/** Similaridade (cosseno) mínima para aceitar o trecho como do dono. Medido com 7 vozes sintéticas e o CAM++:
 *  a mesma voz deu 0,67 a 0,92 e as outras, até 0,42. Microfone e ruído baixam a da mesma voz; ajustável. */
export const LIMIAR_PADRAO = 0.5;
export const MIN_AMOSTRAS_LOCUTOR = TAXA * 0.5; // abaixo de meio segundo o vetor não é confiável

export const cosseno = (a: ArrayLike<number>, b: ArrayLike<number>) => {
  let ab = 0;
  let aa = 0;
  let bb = 0;
  for (let i = 0; i < a.length; i++) {
    ab += a[i] * b[i];
    aa += a[i] * a[i];
    bb += b[i] * b[i];
  }
  return aa && bb ? ab / Math.sqrt(aa * bb) : 0;
};

/** Média dos vetores já normalizados: a impressão da voz. */
export function impressao(vetores: ArrayLike<number>[]): number[] {
  if (!vetores.length) throw new Error("Nenhuma amostra de voz.");
  const n = vetores[0].length;
  const soma = new Array<number>(n).fill(0);
  for (const v of vetores) {
    const norma = Math.sqrt(Array.from(v).reduce((s, x) => s + x * x, 0)) || 1;
    for (let i = 0; i < n; i++) soma[i] += v[i] / norma;
  }
  return soma.map((x) => x / vetores.length);
}

/** Decide se o trecho é do dono. Sem impressão ou com a verificação desligada, aceita tudo. */
export function decidirLocutor(
  vetor: ArrayLike<number> | null,
  dono: ArrayLike<number> | null,
  limiar = LIMIAR_PADRAO,
): { aceitar: boolean; similaridade: number | null } {
  if (!dono || !vetor) return { aceitar: true, similaridade: null };
  const similaridade = cosseno(vetor, dono);
  return { aceitar: similaridade >= limiar, similaridade };
}

interface Extrator {
  createStream(): { acceptWaveform(o: { samples: Float32Array; sampleRate: number }): void; inputFinished(): void };
  compute(s: unknown, externo?: boolean): Float32Array;
}

export interface EstadoLocutor {
  modelo: EstadoModeloVoz;
  ensinado: boolean; // existe impressão da voz em data/locutor.json
  ativo: boolean; // a verificação está ligada
  limiar: number;
  /** O que vale agora: o limiar, ou menos, se a voz do dono no microfone de todo dia dá menos que ele. */
  limiarEfetivo: number;
  /** As últimas falas medidas na espera da palavra: parecença com a voz do dono (0 a 1) e se passou. Só números. */
  ultimas: { s: number; ok: boolean }[];
}

/** Quanto o vetor aprendido pesa a cada fala do dono: devagar, para uma fala ruim não estragar a impressão. */
const PESO_APRENDER = 0.08;
/** Abaixo disso a fala nem conta como do dono para aprender (é outra pessoa que entrou na conversa). */
const MINIMO_APRENDER = 0.3;

/**
 * Limiar que vale: a voz do dono medida nas conversas (as 20 últimas) puxa o limiar para baixo quando o microfone,
 * o eco ou o cômodo deixam a parecença menor que a do ensino. Nunca abaixo de 0,3, nem acima do que ele escolheu.
 */
export function limiarDaVoz(limiar: number, doDono: number[] = []): number {
  if (doDono.length < 3) return limiar;
  const baixas = [...doDono].sort((a, b) => a - b)[Math.floor(doDono.length * 0.2)];
  return Math.round(Math.max(0.3, Math.min(limiar, baixas - 0.05)) * 1000) / 1000;
}

export interface OpcoesLocutor {
  pastaModelos?: string;
  arquivo?: string; // padrão: data/locutor.json
}

export function criarLocutor(opcoes: OpcoesLocutor = {}) {
  const pasta = opcoes.pastaModelos ?? pastaModelosPadrao();
  const modelo = join(pasta, ARQUIVO_LOCUTOR);
  const arquivo = opcoes.arquivo ?? join(DADOS, "data", "locutor.json");
  let download: Promise<void> | null = null;
  let progresso = 0;
  let erro: string | undefined;
  let extrator: Extrator | null = null;

  type Salvo = { vetor?: number[]; ativo?: boolean; limiar?: number; doDono?: number[] };
  const ultimas: { s: number; ok: boolean }[] = [];
  const ler = (): Salvo => (lerJsonDeDados(arquivo) as Salvo | undefined) ?? {};
  let salvo = ler();
  const gravar = (s: Salvo) => {
    salvo = s;
    gravarAtomico(arquivo, JSON.stringify(s));
  };
  const limiarValido = (l: unknown): l is number => typeof l === "number" && l >= 0.1 && l <= 0.95;

  function estadoModelo(): EstadoModeloVoz {
    if (download) return { estado: "baixando", progresso };
    if (erro) return { estado: "erro", progresso, erro };
    return existsSync(modelo) ? { estado: "pronto", progresso: 100 } : { estado: "ausente", progresso: 0 };
  }

  function estado(): EstadoLocutor {
    const ensinado = Array.isArray(salvo.vetor) && salvo.vetor.length > 0;
    const limiar = limiarValido(salvo.limiar) ? salvo.limiar : LIMIAR_PADRAO;
    return { modelo: estadoModelo(), ensinado, ativo: ensinado && salvo.ativo !== false, limiar, limiarEfetivo: limiarDaVoz(limiar, salvo.doDono), ultimas: [...ultimas] };
  }

  async function executarDownload(onProgresso?: (p: number) => void) {
    await mkdir(pasta, { recursive: true });
    const parcial = `${modelo}.part`;
    const resp = await fetch(URL_LOCUTOR);
    if (!resp.ok || !resp.body) throw new Error(`Falha ao baixar o modelo de voz do dono: HTTP ${resp.status}.`);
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
    if (total && recebido !== total) {
      await rm(parcial, { force: true });
      throw new Error(`Download do modelo de voz do dono incompleto (${recebido} de ${total} bytes).`);
    }
    await rename(parcial, modelo);
    onProgresso?.((progresso = 100));
  }

  function baixar(onProgresso?: (p: number) => void): Promise<void> {
    if (existsSync(modelo)) return Promise.resolve();
    if (!download) {
      progresso = 0;
      erro = undefined;
      download = executarDownload(onProgresso)
        .catch((e: Error) => {
          erro = e.message;
          throw e;
        })
        .finally(() => (download = null));
    }
    return download;
  }

  function carregar(): Extrator {
    if (extrator) return extrator;
    if (!existsSync(modelo)) throw new Error("Modelo de voz do dono ausente. Baixe o modelo antes.");
    const req = createRequire(import.meta.url);
    const sherpa = req(req.resolve("sherpa-onnx-node")) as { SpeakerEmbeddingExtractor: new (c: object) => Extrator };
    extrator = new sherpa.SpeakerEmbeddingExtractor({ model: modelo, numThreads: 1, provider: "cpu", debug: 0 });
    return extrator;
  }

  /** Vetor da voz do trecho (16 kHz mono). No laço principal: ~40 ms para 1,5 s de fala neste i3. */
  function vetor(audio: Float32Array): Float32Array {
    const e = carregar();
    const s = e.createStream();
    s.acceptWaveform({ samples: audio, sampleRate: TAXA });
    s.inputFinished();
    return e.compute(s, false);
  }

  /** Grava a impressão a partir das frases do dono. Liga a verificação. */
  function ensinar(frases: Float32Array[]): EstadoLocutor {
    const boas = frases.filter((f) => f.length >= TAXA);
    if (boas.length < frases.length || boas.length === 0) throw new Error("Frase curta demais. Fale cada frase por pelo menos 1 segundo.");
    gravar({ ...salvo, vetor: impressao(boas.map(vetor)).map((x) => Math.round(x * 1e6) / 1e6), ativo: true, doDono: [] });
    return estado();
  }

  function esquecer(): EstadoLocutor {
    const { vetor: _apagado, doDono: _medidas, ...resto } = salvo;
    gravar({ ...resto, ativo: false });
    return estado();
  }

  function ajustar(m: { ativo?: unknown; limiar?: unknown }): EstadoLocutor {
    if (m.ativo !== undefined && typeof m.ativo !== "boolean") throw new Error("Valor inválido.");
    if (m.limiar !== undefined && !limiarValido(m.limiar)) throw new Error("O limiar deve ficar entre 0,1 e 0,95.");
    gravar({ ...salvo, ...(m.ativo !== undefined && { ativo: m.ativo }), ...(m.limiar !== undefined && { limiar: m.limiar }) });
    return estado();
  }

  /** Filtro dos trechos: true = segue para a transcrição. Falha no modelo não bloqueia a escuta. */
  function aceitar(audio: Float32Array): boolean {
    const e = estado();
    if (!e.ativo || audio.length < MIN_AMOSTRAS_LOCUTOR || e.modelo.estado !== "pronto") return true;
    try {
      const d = decidirLocutor(vetor(audio), salvo.vetor ?? null, e.limiarEfetivo);
      if (d.similaridade !== null) {
        ultimas.push({ s: Math.round(d.similaridade * 100) / 100, ok: d.aceitar });
        if (ultimas.length > 10) ultimas.shift();
      }
      return d.aceitar;
    } catch (err) {
      console.error(`[voz] locutor: ${(err as Error).message}`);
      return true;
    }
  }

  /**
   * Fala que com certeza é do dono (a conversa que ele começou): a impressão da voz chega um pouco mais perto dela
   * e a parecença entra na conta do limiar. Assim o Fuseco aprende a voz dele no microfone e no cômodo de todo dia.
   */
  function aprender(audio: Float32Array): void {
    if (!salvo.vetor?.length || audio.length < TAXA || estadoModelo().estado !== "pronto") return;
    const v = vetor(audio);
    const s = cosseno(v, salvo.vetor);
    if (s < MINIMO_APRENDER) return;
    const [dono, nova] = [salvo.vetor, Array.from(v)].map((x) => impressao([x])); // as duas com tamanho 1
    const novo = dono.map((x, i) => x * (1 - PESO_APRENDER) + nova[i] * PESO_APRENDER);
    gravar({ ...salvo, vetor: novo.map((x) => Math.round(x * 1e6) / 1e6), doDono: [...(salvo.doDono ?? []), Math.round(s * 1000) / 1000].slice(-20) });
  }

  return { estado, baixar, vetor, ensinar, esquecer, ajustar, aceitar, aprender };
}

export type Locutor = ReturnType<typeof criarLocutor>;

const MAX_ENSINO_S = 60;

/**
 * POST   /api/voz/locutor/ensinar?partes=n1,n2,n3   Float32 16 kHz mono das frases emendadas -> EstadoLocutor
 * POST   /api/voz/locutor                          { ativo?, limiar? } -> EstadoLocutor
 * DELETE /api/voz/locutor                          apaga a impressão da voz -> EstadoLocutor
 */
export function rotasDoLocutor(app: express.Express, locutor: Locutor, avisar: () => void): void {
  app.post(
    "/api/voz/locutor/ensinar",
    express.raw({ type: "application/octet-stream", limit: MAX_ENSINO_S * TAXA * 4 }),
    async (req, res) => {
      const corpo = req.body;
      const partes = String(req.query.partes ?? "").split(",").map(Number);
      if (!Buffer.isBuffer(corpo) || corpo.length % 4 !== 0 || !partes.length || partes.some((n) => !Number.isInteger(n) || n <= 0)) {
        return void res.status(400).json({ erro: "Áudio inválido. Use Float32 mono 16 kHz." });
      }
      const amostras = new Float32Array(corpo.buffer.slice(corpo.byteOffset, corpo.byteOffset + corpo.length));
      if (partes.reduce((a, b) => a + b, 0) !== amostras.length || amostras.some((a) => !Number.isFinite(a) || Math.abs(a) > 8)) {
        return void res.status(400).json({ erro: "Áudio inválido. Use Float32 mono 16 kHz." });
      }
      try {
        await locutor.baixar(avisar);
        let o = 0;
        const frases = partes.map((n) => amostras.subarray(o, (o += n)));
        res.json(locutor.ensinar(frases));
      } catch (e) {
        res.status(400).json({ erro: (e as Error).message });
      } finally {
        avisar();
      }
    },
  );

  app.post("/api/voz/locutor", (req, res) => {
    try {
      res.json(locutor.ajustar(req.body ?? {}));
      avisar();
    } catch (e) {
      res.status(400).json({ erro: (e as Error).message });
    }
  });

  app.delete("/api/voz/locutor", (_req, res) => {
    res.json(locutor.esquecer());
    avisar();
  });
}
