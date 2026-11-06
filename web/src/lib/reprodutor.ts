// Fila de áudio da voz Piper: cada quadro entra emendado no relógio do WebAudio, sem lacunas nem sobreposição.
let ctx: AudioContext | undefined;
let fim = 0;
const fontes = new Set<AudioBufferSourceNode>();
const ouvintes = new Set<(tocando: boolean) => void>();
const deAviso = new WeakSet<AudioBufferSourceNode>(); // aviso falado: toca, mas o assistente não está falando
const avisar = () => {
  const tocando = [...fontes].some((f) => !deAviso.has(f));
  ouvintes.forEach((f) => f(tocando));
};

/** Quadro do servidor: Uint32 LE id da resposta, índice da frase, taxa; depois PCM Float32 mono. */
export function lerQuadro(dados: ArrayBuffer) {
  const v = new DataView(dados);
  return { id: v.getUint32(0, true), indice: v.getUint32(4, true), taxa: v.getUint32(8, true), amostras: new Float32Array(dados.slice(12)) };
}

export function tocar(amostras: Float32Array, taxa: number, aviso = false): void {
  if (!amostras.length) return;
  ctx ??= new AudioContext();
  void ctx.resume();
  const buf = ctx.createBuffer(1, amostras.length, taxa);
  buf.getChannelData(0).set(amostras);
  const f = ctx.createBufferSource();
  f.buffer = buf;
  if (aviso) deAviso.add(f);
  f.connect(ctx.destination);
  const inicio = Math.max(ctx.currentTime + 0.03, fim);
  f.start(inicio);
  fim = inicio + buf.duration;
  fontes.add(f);
  f.onended = () => {
    fontes.delete(f);
    avisar();
  };
  avisar();
}

/** Para tudo na hora, inclusive a voz do navegador usada como reserva. */
export function pararAudio(): void {
  for (const f of fontes) {
    f.onended = null;
    try {
      f.stop();
    } catch {
      // já tinha parado
    }
  }
  fontes.clear();
  fim = 0;
  if ("speechSynthesis" in window) speechSynthesis.cancel();
  avisar();
}

export function aoTocar(f: (tocando: boolean) => void): () => void {
  ouvintes.add(f);
  return () => ouvintes.delete(f);
}
