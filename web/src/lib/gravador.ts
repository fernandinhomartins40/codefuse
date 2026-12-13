// RF-18: grava o microfone com AudioWorklet e devolve Float32 mono 16 kHz.
const PROCESSADOR = `class Captura extends AudioWorkletProcessor {
  process(entradas) { const c = entradas[0] && entradas[0][0]; if (c) this.port.postMessage(c.slice(0)); return true; }
}
registerProcessor("captura", Captura);`;

export const TAXA = 16000;

/** Começa a gravar. Devolve a função que para e entrega o áudio em 16 kHz. */
export async function iniciarGravacao(): Promise<() => Promise<Float32Array>> {
  const stream = await navigator.mediaDevices.getUserMedia({
    audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true, autoGainControl: true },
  });
  const ctx = new AudioContext();
  try {
    // Criado depois do pedido de permissão, o contexto pode nascer suspenso e não gravar nada.
    await ctx.resume();
    const url = URL.createObjectURL(new Blob([PROCESSADOR], { type: "text/javascript" }));
    await ctx.audioWorklet.addModule(url);
    URL.revokeObjectURL(url);
  } catch (e) {
    stream.getTracks().forEach((t) => t.stop());
    void ctx.close();
    throw e;
  }
  const fonte = ctx.createMediaStreamSource(stream);
  const no = new AudioWorkletNode(ctx, "captura", { numberOfInputs: 1, numberOfOutputs: 0, channelCount: 1, channelCountMode: "explicit" });
  const pedacos: Float32Array[] = [];
  no.port.onmessage = (e: MessageEvent<Float32Array>) => pedacos.push(e.data);
  fonte.connect(no);

  return async () => {
    fonte.disconnect();
    stream.getTracks().forEach((t) => t.stop());
    const taxa = ctx.sampleRate;
    await ctx.close();
    const total = pedacos.reduce((n, p) => n + p.length, 0);
    const amostras = new Float32Array(total);
    let o = 0;
    for (const p of pedacos) {
      amostras.set(p, o);
      o += p.length;
    }
    return para16k(amostras, taxa);
  };
}

/** Reamostra com o OfflineAudioContext do navegador (filtro de qualidade, sem código próprio). */
async function para16k(x: Float32Array, taxa: number): Promise<Float32Array> {
  if (taxa === TAXA || x.length === 0) return x;
  const off = new OfflineAudioContext(1, Math.ceil((x.length * TAXA) / taxa), TAXA);
  const buf = off.createBuffer(1, x.length, taxa);
  buf.getChannelData(0).set(x);
  const fonte = off.createBufferSource();
  fonte.buffer = buf;
  fonte.connect(off.destination);
  fonte.start();
  return (await off.startRendering()).getChannelData(0);
}

// Modo conversa: junta 640 amostras (40 ms a 16 kHz) e entrega cada pedaço.
const PROCESSADOR_CONTINUO = `class Envio extends AudioWorkletProcessor {
  constructor() { super(); this.b = new Float32Array(640); this.n = 0; }
  process(entradas) {
    const c = entradas[0] && entradas[0][0];
    if (c) for (let i = 0; i < c.length; i++) { this.b[this.n++] = c[i]; if (this.n === 640) { this.port.postMessage(this.b.slice(0)); this.n = 0; } }
    return true;
  }
}
registerProcessor("envio", Envio);`;

export const PRECISA_GESTO = "precisa de um clique";

/** Microfone contínuo em Float32 16 kHz. Devolve a função que desliga. */
export async function iniciarCaptura(enviar: (pedaco: Float32Array) => void): Promise<() => void> {
  const stream = await navigator.mediaDevices.getUserMedia({
    audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true, autoGainControl: true },
  });
  // Com a taxa fixa em 16 kHz o próprio navegador reamostra o microfone.
  const ctx = new AudioContext({ sampleRate: TAXA });
  try {
    // Sem um clique na página o navegador pode deixar o áudio suspenso para sempre: desiste e pede o gesto.
    await Promise.race([ctx.resume(), new Promise((r) => setTimeout(r, 1500))]);
    if (ctx.state !== "running") throw new Error(PRECISA_GESTO);
    const url = URL.createObjectURL(new Blob([PROCESSADOR_CONTINUO], { type: "text/javascript" }));
    await ctx.audioWorklet.addModule(url);
    URL.revokeObjectURL(url);
  } catch (e) {
    stream.getTracks().forEach((t) => t.stop());
    void ctx.close();
    throw e;
  }
  const fonte = ctx.createMediaStreamSource(stream);
  const no = new AudioWorkletNode(ctx, "envio", { numberOfInputs: 1, numberOfOutputs: 0, channelCount: 1, channelCountMode: "explicit" });
  no.port.onmessage = (e: MessageEvent<Float32Array>) => enviar(e.data);
  fonte.connect(no);
  return () => {
    fonte.disconnect();
    stream.getTracks().forEach((t) => t.stop());
    void ctx.close();
  };
}
