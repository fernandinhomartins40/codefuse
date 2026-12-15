// Voz do Gemini TTS (Google AI Studio), opcional: só com a chave do dono e só se ele escolher a voz em Ajustes.
// Manda o texto de cada pedaço da fala ao Google. Se falhar (sem rede, sem chave, limite, demora), devolve undefined e
// fala.ts usa a voz local; depois de uma falha não tenta de novo por alguns minutos, para a resposta não ficar alternando.
// Documentação: https://aistudio.google.com/docs/speech-generation (API Interactions, PCM 16 bits mono 24 kHz).
import type { Audio, VozGemini } from "../jarvis/contratos.js";

export const MODELO_GEMINI = "gemini-3.8-flash-tts";
const URL = "https://generativelanguage.googleapis.com/v1beta/interactions";
export const TAXA_GEMINI = 24000;
const LIMITE_MS = 4000; // acima disso o pedaço sai na voz local, sem silêncio longo
const ESPERA_FALHA_MS = 5 * 60_000;
// A documentação pede um estilo curto e constante para assistentes de voz.
const ESTILO = "Conversa natural e tranquila, em português do Brasil, como um assistente simpático.";
const NOME: Record<VozGemini, string> = { "gemini-charon": "Charon", "gemini-algieba": "Algieba", "gemini-achird": "Achird" };

export const ehGemini = (v: string): v is VozGemini => Object.hasOwn(NOME, v);
export const chaveGoogleValida = (c: unknown): c is string => typeof c === "string" && /^AIza[A-Za-z0-9_-]{30,60}$/.test(c);

/** PCM 16 bits little-endian (com ou sem cabeçalho WAV de 44 bytes) para Float32. */
export function pcmParaFloat(bytes: Uint8Array): Float32Array {
  const inicio = bytes.length >= 44 && String.fromCharCode(...bytes.subarray(0, 4)) === "RIFF" ? 44 : 0;
  const v = new DataView(bytes.buffer, bytes.byteOffset + inicio, bytes.length - inicio);
  const out = new Float32Array(Math.floor(v.byteLength / 2));
  for (let i = 0; i < out.length; i++) out[i] = v.getInt16(i * 2, true) / 32768;
  return out;
}

/** Procura o primeiro conteúdo de áudio (base64) na resposta da Interaction. */
function audioDaResposta(r: unknown): string | undefined {
  const passos = (r as { steps?: { content?: { type?: string; data?: string }[] }[] })?.steps ?? [];
  for (const p of passos) for (const c of p.content ?? []) if (c.type === "audio" && c.data) return c.data;
  return undefined;
}

export interface OpcoesGemini {
  chave: () => string | undefined;
  buscar?: typeof fetch;
  limiteMs?: number;
  agora?: () => number;
}

export function criarVozGemini(o: OpcoesGemini) {
  const buscar = o.buscar ?? fetch;
  const agora = o.agora ?? Date.now;
  let falhouAte = 0;

  /** undefined: use a voz local. Nunca lança. */
  async function sintetizar(texto: string, voz: VozGemini): Promise<Audio | undefined> {
    const chave = o.chave();
    if (!chave || agora() < falhouAte) return undefined;
    try {
      const r = await buscar(URL, {
        method: "POST",
        headers: { "x-goog-api-key": chave, "Content-Type": "application/json" },
        body: JSON.stringify({
          model: MODELO_GEMINI,
          input: [{ type: "user_input", content: [{ type: "text", text: texto, annotations: [{ type: "speech_metadata", style: ESTILO }] }] }],
          response_format: { type: "audio", mime_type: "audio/l16", sample_rate: TAXA_GEMINI },
          generation_config: { speech_config: [{ voice: NOME[voz] }] },
        }),
        signal: AbortSignal.timeout(o.limiteMs ?? LIMITE_MS),
      });
      if (!r.ok) throw new Error(r.status === 429 ? "limite de uso do Google" : `HTTP ${r.status}`);
      const dados = audioDaResposta(await r.json());
      if (!dados) throw new Error("resposta sem áudio");
      const amostras = pcmParaFloat(Buffer.from(dados, "base64"));
      if (!amostras.length) throw new Error("áudio vazio");
      return { amostras, taxa: TAXA_GEMINI };
    } catch (e) {
      falhouAte = agora() + ESPERA_FALHA_MS;
      console.error(`[jarvis] voz do Gemini falhou, segue a local por alguns minutos: ${(e as Error).message}`);
      return undefined;
    }
  }

  return { sintetizar };
}

/** Confere a chave sem gastar a cota de fala: só lê os dados do modelo. */
export async function testarChaveGoogle(chave: string, buscar: typeof fetch = fetch): Promise<void> {
  let r: Response;
  try {
    r = await buscar(`https://generativelanguage.googleapis.com/v1beta/models/${MODELO_GEMINI}`, { headers: { "x-goog-api-key": chave }, signal: AbortSignal.timeout(6000) });
  } catch {
    throw new Error("Sem resposta do Google. Verifique a internet.");
  }
  if (r.status === 400 || r.status === 401 || r.status === 403) throw new Error("O Google recusou a chave. Confira se copiou inteira.");
  if (!r.ok) throw new Error(`O Google falhou agora (HTTP ${r.status}).`);
}
