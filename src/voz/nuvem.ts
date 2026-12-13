// Transcrição pela internet, no desenho do ditado do Claude Code e do Codex: um modelo grande, com os nomes dos projetos
// como dica de vocabulário. Opcional: só com a chave do dono (Groq ou OpenAI). Sem chave, ou se falhar, vale a local.
// Só recebe fala já dirigida ao Fuseco; o áudio da espera nunca chega aqui (conversa.ts).

const SERVICOS = {
  groq: { nome: "Groq", url: "https://api.groq.com/openai/v1/audio/transcriptions", modelo: "whisper-large-v3" },
  openai: { nome: "OpenAI", url: "https://api.openai.com/v1/audio/transcriptions", modelo: "gpt-4o-transcribe" },
};
const servico = (chave: string) => (chave.startsWith("gsk_") ? SERVICOS.groq : SERVICOS.openai);
const LIMITE_MS = 6000;

export const chaveTranscricaoValida = (c: unknown): c is string => typeof c === "string" && /^(?:gsk_|sk-)[A-Za-z0-9_-]{20,300}$/.test(c);

/** WAV PCM 16 bits mono, 16 kHz. */
export function wav(amostras: Float32Array, taxa = 16000): Uint8Array<ArrayBuffer> {
  const b = new DataView(new ArrayBuffer(44 + amostras.length * 2));
  const escrever = (pos: number, t: string) => [...t].forEach((c, i) => b.setUint8(pos + i, c.charCodeAt(0)));
  escrever(0, "RIFF");
  b.setUint32(4, 36 + amostras.length * 2, true);
  escrever(8, "WAVEfmt ");
  b.setUint32(16, 16, true);
  b.setUint16(20, 1, true);
  b.setUint16(22, 1, true);
  b.setUint32(24, taxa, true);
  b.setUint32(28, taxa * 2, true);
  b.setUint16(32, 2, true);
  b.setUint16(34, 16, true);
  escrever(36, "data");
  b.setUint32(40, amostras.length * 2, true);
  amostras.forEach((a, i) => b.setInt16(44 + i * 2, Math.round(Math.max(-1, Math.min(1, a)) * 32767), true));
  return new Uint8Array(b.buffer as ArrayBuffer);
}

/** Frases que o Whisper inventa quando só há ruído. */
const INVENTADA = /^(?:legendas? (?:pela|por|da) .*|tradu[çc][ãa]o (?:e legendas?|por) .*|obrigad[oa] por assistir.*|inscreva-se .*|e a[ií],? pessoal.*|\W*)$/i;

/** A dica cabe em 224 tokens: os primeiros nomes valem mais. */
export function dica(nomes: string[]): string {
  let t = "Conversa em português do Brasil com o Fuseco sobre projetos de programação:";
  for (const n of new Set(nomes)) {
    if (t.length + n.length > 560) break;
    t += ` ${n},`;
  }
  return t.replace(/,$/, ".");
}

export async function transcreverNaNuvem(amostras: Float32Array, chave: string, nomes: string[], buscar: typeof fetch = fetch): Promise<string> {
  const s = servico(chave);
  const corpo = new FormData();
  corpo.set("file", new Blob([wav(amostras)], { type: "audio/wav" }), "fala.wav");
  corpo.set("model", s.modelo);
  corpo.set("language", "pt");
  corpo.set("temperature", "0");
  corpo.set("prompt", dica(nomes));
  let r: Response;
  try {
    r = await buscar(s.url, { method: "POST", headers: { Authorization: `Bearer ${chave}` }, body: corpo, signal: AbortSignal.timeout(LIMITE_MS) });
  } catch {
    throw new Error(`Sem resposta da ${s.nome}. Verifique a internet.`);
  }
  if (r.status === 401 || r.status === 403) throw new Error(`A ${s.nome} recusou a chave. Confira se copiou inteira.`);
  if (r.status === 429) throw new Error(`A ${s.nome} está no limite de uso ou sem saldo.`);
  if (!r.ok) throw new Error(`A ${s.nome} falhou agora (HTTP ${r.status}).`);
  const texto = String(((await r.json()) as { text?: unknown }).text ?? "").trim();
  return INVENTADA.test(texto) ? "" : texto;
}
