// Protocolo do WebSocket /ws-voz, uma instância por conexão: microfone -> detecção de fala -> transcrição
// -> cérebro -> frases em texto e áudio, na ordem. A pessoa falando por cima interrompe (barge-in).
import type { FaseAssistente, MensagemVozPainel, MensagemVozServidor } from "../tipos.js";
import type { Audio, Cerebro, Fala, Segmentador, Vad } from "./contratos.js";

const TAXA = 16000;
const MIN_AMOSTRAS = TAXA * 0.25; // trechos menores são ruído
const MAX_TEXTO = 4000;

export interface DepsVoz {
  enviar(dados: string | Uint8Array): void;
  vad(): Vad | undefined;
  fala(): Fala | undefined;
  cerebro(): Cerebro | undefined;
  transcrever(audio: Float32Array): Promise<string>;
  velocidade(): number;
  /** Frase explicando por que o assistente não pode responder agora (ex.: sem chave), ou undefined. */
  impedimento(): string | undefined;
}

/** Quadro binário de áudio: Uint32 LE id, índice, taxa; depois PCM Float32 mono. */
export function quadroDeAudio(id: number, indice: number, audio: Audio): Uint8Array {
  const q = new Uint8Array(12 + audio.amostras.byteLength);
  const v = new DataView(q.buffer);
  v.setUint32(0, id, true);
  v.setUint32(4, indice, true);
  v.setUint32(8, audio.taxa, true);
  q.set(new Uint8Array(audio.amostras.buffer, audio.amostras.byteOffset, audio.amostras.byteLength), 12);
  return q;
}

export function atenderVoz(d: DepsVoz) {
  let seq = 0;
  let ativa = 0; // id da resposta em andamento; 0 = nenhuma
  let anterior: Promise<void> = Promise.resolve();
  let conversa = false;
  let seg: Segmentador | undefined;
  let fase: FaseAssistente = "parado";

  const json = (m: MensagemVozServidor) => d.enviar(JSON.stringify(m));
  const mudar = (f: FaseAssistente) => {
    if (f !== fase) json({ tipo: "estado", fase: (fase = f) });
  };
  const ociosa = () => mudar(conversa ? "ouvindo" : "parado");

  /** Para a voz no painel e descarta a resposta em andamento (o id deixa de valer). */
  function interromper(): void {
    json({ tipo: "interromper" });
    if (!ativa) return;
    ativa = 0;
    d.cerebro()?.interromper();
    ociosa();
  }

  function responder(texto: string): Promise<void> {
    const id = ++seq;
    ativa = id;
    mudar("pensando");
    // Um turno por vez: o cérebro termina o interrompido antes de começar o próximo.
    const vez = anterior.then(() => turno(id, texto));
    anterior = vez.catch(() => {});
    return vez;
  }

  async function turno(id: number, texto: string): Promise<void> {
    const viva = () => ativa === id;
    if (!viva()) return;
    let audios = Promise.resolve();
    let indice = 0;
    const falar = (t: string, erro?: boolean) => {
      if (!viva() || !t.trim()) return;
      const fala = d.fala();
      const comAudio = fala?.estado().estado === "pronto";
      json({ tipo: "assistente", id, texto: t, audio: comAudio, ...(erro ? { erro } : {}) });
      if (!fala || !comAudio) return;
      const i = indice++;
      // Sintetiza em fila: a próxima frase fica pronta enquanto a anterior toca no painel.
      audios = audios
        .then(async () => {
          if (!viva()) return;
          const a = await fala.sintetizar(t, d.velocidade());
          if (!viva()) return;
          mudar("falando");
          d.enviar(quadroDeAudio(id, i, a));
        })
        .catch((e: Error) => console.error(`[jarvis] fala: ${e.message}`));
    };
    const impedimento = d.impedimento();
    const cerebro = d.cerebro();
    if (impedimento || !cerebro) {
      falar(impedimento ?? "O assistente não está disponível neste painel.", true);
    } else {
      await cerebro
        .conversar(texto, { frase: (t) => falar(t), fim: () => {}, erro: (m) => falar(m, true) })
        .catch((e: Error) => falar(`O assistente falhou: ${e.message}`, true));
    }
    await audios;
    if (viva()) {
      ativa = 0;
      ociosa();
    }
  }

  async function ouvido(audio: Float32Array): Promise<void> {
    if (audio.length < MIN_AMOSTRAS || !conversa) return;
    if (!ativa) mudar("pensando");
    let texto: string;
    try {
      texto = (await d.transcrever(audio)).trim();
    } catch (e) {
      console.error(`[jarvis] transcrição: ${(e as Error).message}`);
      if (!ativa) ociosa();
      return json({ tipo: "erro", texto: "Falha na transcrição. Confira se o modelo de voz foi baixado." });
    }
    if (!texto || !conversa) {
      if (!ativa) ociosa();
      return;
    }
    if (ativa) interromper(); // fala nova vale mais que a resposta anterior
    json({ tipo: "voce", texto });
    void responder(texto);
  }

  async function ligar(sim: boolean): Promise<void> {
    conversa = sim;
    if (!sim) {
      seg?.reiniciar();
      seg = undefined;
      if (!ativa) ociosa();
      return;
    }
    const vad = d.vad();
    if (!vad) return json({ tipo: "erro", texto: "A detecção de fala não está disponível neste painel." });
    try {
      await vad.carregar();
    } catch (e) {
      console.error(`[jarvis] vad: ${(e as Error).message}`);
      return json({ tipo: "erro", texto: "Não consegui carregar a detecção de fala. Baixe os modelos do assistente." });
    }
    if (!conversa || seg) return;
    seg = vad.criarSegmentador({ inicioFala: interromper, fimFala: (a) => void ouvido(a) });
    if (!ativa) ociosa();
  }

  function audioDoMicrofone(dados: Buffer): void {
    if (!seg || dados.length === 0 || dados.length % 4 !== 0) return;
    // Copia para um buffer alinhado: o Buffer do Node pode começar em offset ímpar.
    const amostras = new Float32Array(dados.buffer.slice(dados.byteOffset, dados.byteOffset + dados.length));
    for (const a of amostras) if (!Number.isFinite(a) || Math.abs(a) > 8) return;
    seg.alimentar(amostras);
  }

  function receber(dados: Buffer, binario: boolean): void {
    if (binario) return audioDoMicrofone(dados);
    let m: MensagemVozPainel;
    try {
      m = JSON.parse(dados.toString("utf8"));
    } catch {
      return;
    }
    switch (m?.tipo) {
      case "conversa":
        void ligar(m.ligada === true);
        break;
      case "texto": {
        const texto = typeof m.texto === "string" ? m.texto.trim() : "";
        if (!texto || texto.length > MAX_TEXTO) return;
        interromper();
        json({ tipo: "voce", texto });
        void responder(texto);
        break;
      }
      case "parar":
        interromper();
        break;
      case "esquecer":
        interromper();
        d.cerebro()?.esquecer();
        break;
    }
  }

  function fechar(): void {
    conversa = false;
    seg?.reiniciar();
    seg = undefined;
    if (ativa) {
      ativa = 0;
      d.cerebro()?.interromper();
    }
  }

  return { receber, fechar, responder };
}
