// RF-18: push-to-talk. Ctrl Espaço ou o microfone do campo gravam; o servidor transcreve e roteia.
import { useCallback, useEffect, useRef, useState } from "react";
import type { EstadoModeloVoz, RespostaVoz } from "../../../src/tipos";
import { iniciarGravacao, TAXA } from "./gravador";
import { post } from "./socket";

export type FaseVoz = "parado" | "ouvindo" | "transcrevendo" | "resultado" | "modelo" | "erro";
export interface EstadoVoz {
  fase: FaseVoz;
  modelo: EstadoModeloVoz | null;
  resposta?: RespostaVoz;
  erro?: string;
}

declare global {
  interface Window {
    /** Para o atalho global do app (Fase 4): inicia e para a gravação; pausa e retoma o microfone do assistente. */
    painelVoz?: { iniciar?: () => void; parar?: () => void; alternarEscuta?: () => void };
  }
}

const LIMITE_MS = 59_000; // o servidor aceita até 60 s

export function useVoz(opcoes: { aberto?: string; onResposta: (r: RespostaVoz) => void }) {
  const [estado, setEstado] = useState<EstadoVoz>({ fase: "parado", modelo: null });
  const gravacao = useRef<Promise<() => Promise<Float32Array>> | null>(null);
  const limite = useRef<ReturnType<typeof setTimeout>>(undefined);
  const op = useRef(opcoes);
  op.current = opcoes;
  const modeloRef = useRef(estado.modelo);
  modeloRef.current = estado.modelo;

  useEffect(() => {
    fetch("/api/voz/estado")
      .then((r) => r.json())
      .then((modelo: EstadoModeloVoz) => setEstado((e) => ({ ...e, modelo })))
      .catch(() => {});
  }, []);

  const parar = useCallback(async () => {
    const g = gravacao.current;
    if (!g) return;
    gravacao.current = null;
    clearTimeout(limite.current);
    let amostras: Float32Array;
    try {
      amostras = await (await g)();
    } catch {
      return; // a falha ao iniciar já foi mostrada
    }
    // Nunca fechar em silêncio: o usuário precisa saber por que nada aconteceu.
    if (amostras.length < TAXA * 0.3) {
      return setEstado((e) => ({ ...e, fase: "erro", erro: "Não ouvi nada. Clique no microfone, fale e clique de novo, ou segure Ctrl Espaço enquanto fala." }));
    }
    if (amostras.every((v) => Math.abs(v) < 0.01)) {
      return setEstado((e) => ({ ...e, fase: "erro", erro: "O microfone não captou som. Confira o microfone padrão nas configurações de som do Windows." }));
    }
    setEstado((e) => ({ ...e, fase: "transcrevendo" }));
    const t0 = performance.now();
    try {
      const aberto = op.current.aberto ? `?aberto=${encodeURIComponent(op.current.aberto)}` : "";
      const r = await fetch(`/api/voz/transcrever${aberto}`, {
        method: "POST",
        headers: { "Content-Type": "application/octet-stream" },
        body: amostras as Float32Array<ArrayBuffer>,
      });
      const dados = await r.json().catch(() => null);
      if (!r.ok) return setEstado((e) => ({ ...e, fase: "erro", erro: dados?.erro ?? `Falha na transcrição (${r.status}).` }));
      const resposta = dados as RespostaVoz;
      // Critério do RF-18: do soltar até a mensagem entrar no projeto em até 3 s.
      console.info(`[voz] soltar -> resposta ${Math.round(performance.now() - t0)} ms`, resposta.ms);
      setEstado((e) => ({ ...e, fase: "resultado", resposta, erro: undefined }));
      op.current.onResposta(resposta);
    } catch {
      setEstado((e) => ({ ...e, fase: "erro", erro: "Sem conexão com o servidor." }));
    }
  }, []);

  const iniciar = useCallback(() => {
    if (gravacao.current) return;
    if (modeloRef.current?.estado !== "pronto") return setEstado((e) => ({ ...e, fase: "modelo" }));
    if (!navigator.mediaDevices?.getUserMedia || !window.AudioWorkletNode) {
      return setEstado((e) => ({ ...e, fase: "erro", erro: "Este navegador não grava áudio." }));
    }
    const g = iniciarGravacao();
    gravacao.current = g;
    setEstado((e) => ({ ...e, fase: "ouvindo", resposta: undefined, erro: undefined }));
    limite.current = setTimeout(() => void parar(), LIMITE_MS);
    g.catch(() => {
      if (gravacao.current === g) gravacao.current = null;
      clearTimeout(limite.current);
      setEstado((e) => ({ ...e, fase: "erro", erro: "Sem acesso ao microfone." }));
    });
  }, [parar]);

  const baixar = useCallback(async () => {
    setEstado((e) => ({ ...e, modelo: { estado: "baixando", progresso: e.modelo?.progresso ?? 0 } }));
    await post("/voz/baixar");
  }, []);

  const fechar = useCallback(() => setEstado((e) => ({ ...e, fase: "parado" })), []);

  // Progresso do download chega pelo WebSocket.
  const aoEventoModelo = useCallback((modelo: EstadoModeloVoz) => {
    setEstado((e) => ({ ...e, modelo, fase: e.fase === "modelo" && modelo.estado === "pronto" ? "parado" : e.fase }));
  }, []);

  // Resultado some sozinho; a pergunta fica até a próxima fala.
  useEffect(() => {
    if (estado.fase !== "resultado" && estado.fase !== "erro") return;
    if (estado.resposta?.intencao.tipo === "pergunta" && estado.fase === "resultado") return;
    const t = setTimeout(fechar, 7000);
    return () => clearTimeout(t);
  }, [estado.fase, estado.resposta, fechar]);

  // Ctrl Espaço: segura para falar. Ignora a repetição automática da tecla.
  useEffect(() => {
    let peloTeclado = false;
    const baixo = (e: KeyboardEvent) => {
      if (!(e.ctrlKey && e.code === "Space") || e.shiftKey) return; // Ctrl Shift Espaço pausa e retoma o microfone do assistente
      e.preventDefault();
      if (e.repeat || peloTeclado) return;
      peloTeclado = true;
      iniciar();
    };
    const cima = (e: KeyboardEvent) => {
      if (!peloTeclado || (e.code !== "Space" && e.key !== "Control")) return;
      e.preventDefault();
      peloTeclado = false;
      void parar();
    };
    const sair = () => {
      if (peloTeclado) {
        peloTeclado = false;
        void parar();
      }
    };
    window.addEventListener("keydown", baixo);
    window.addEventListener("keyup", cima);
    window.addEventListener("blur", sair);
    window.painelVoz = { ...window.painelVoz, iniciar, parar: () => void parar() };
    return () => {
      window.removeEventListener("keydown", baixo);
      window.removeEventListener("keyup", cima);
      window.removeEventListener("blur", sair);
      if (window.painelVoz) window.painelVoz = { alternarEscuta: window.painelVoz.alternarEscuta };
    };
  }, [iniciar, parar]);

  return { ...estado, gravando: estado.fase === "ouvindo", iniciar, parar: () => void parar(), baixar, fechar, aoEventoModelo };
}
