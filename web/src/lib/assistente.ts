// Assistente de voz: conversa contínua pelo /ws-voz, fila de áudio e preferências.
import { useCallback, useEffect, useRef, useState } from "react";
import type { EstadoAssistente, FaseAssistente, MensagemVozPainel, MensagemVozServidor, PreferenciasAssistente } from "../../../src/tipos";
import { iniciarCaptura } from "./gravador";
import { aoTocar, lerQuadro, pararAudio, tocar } from "./reprodutor";
import { falar, falarNoNavegador } from "./avisos";
import { post } from "./socket";

export interface FalaAssistente {
  de: "voce" | "assistente";
  texto: string;
  erro?: boolean;
}

const MAX_FALAS = 60;

export function useAssistente() {
  const [estado, setEstado] = useState<EstadoAssistente | null>(null);
  const [fase, setFase] = useState<FaseAssistente>("parado");
  const [tocando, setTocando] = useState(false);
  const [conversa, setConversa] = useState(false);
  const [falas, setFalas] = useState<FalaAssistente[]>([]);
  const [erro, setErro] = useState<string>();
  const [aberto, setAberto] = useState(false);
  const ws = useRef<WebSocket | null>(null);
  const captura = useRef<(() => void) | null>(null);
  const conversaRef = useRef(false);
  const ultimoId = useRef(0);
  const descartarAte = useRef(0); // respostas interrompidas: o áudio que ainda chegar é jogado fora
  const geracao = useRef(0); // cada ligar/desligar invalida a captura que ainda estava abrindo

  const enviar = useCallback((m: MensagemVozPainel) => {
    if (ws.current?.readyState === WebSocket.OPEN) ws.current.send(JSON.stringify(m));
  }, []);
  const anotar = (f: FalaAssistente) => setFalas((l) => [...l, f].slice(-MAX_FALAS));

  const calar = useCallback(() => {
    descartarAte.current = ultimoId.current;
    pararAudio();
  }, []);

  const desligarConversa = useCallback(() => {
    geracao.current++;
    captura.current?.();
    captura.current = null;
    conversaRef.current = false;
    setConversa(false);
    enviar({ tipo: "conversa", ligada: false });
  }, [enviar]);

  useEffect(() => aoTocar(setTocando), []);

  useEffect(() => {
    let espera = 500;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let fechado = false;
    const conectar = () => {
      const s = new WebSocket(`${location.origin.replace(/^http/, "ws")}/ws-voz`);
      s.binaryType = "arraybuffer";
      ws.current = s;
      s.onopen = () => {
        espera = 500;
        // Os ids das respostas recomeçam em cada conexão (e a cada reinício do servidor).
        ultimoId.current = 0;
        descartarAte.current = 0;
        fetch("/api/jarvis/estado")
          .then((r) => r.json())
          .then(setEstado)
          .catch(() => {});
        if (conversaRef.current) s.send(JSON.stringify({ tipo: "conversa", ligada: true } satisfies MensagemVozPainel));
      };
      s.onmessage = (ev) => {
        if (ev.data instanceof ArrayBuffer) {
          const q = lerQuadro(ev.data);
          if (q.id > descartarAte.current) tocar(q.amostras, q.taxa);
          return;
        }
        let m: MensagemVozServidor;
        try {
          m = JSON.parse(String(ev.data));
        } catch {
          return;
        }
        if (m.tipo === "estado") setFase(m.fase);
        else if (m.tipo === "interromper") calar();
        else if (m.tipo === "voce") anotar({ de: "voce", texto: m.texto });
        else if (m.tipo === "assistente") {
          ultimoId.current = Math.max(ultimoId.current, m.id);
          if (m.id <= descartarAte.current) return;
          anotar({ de: "assistente", texto: m.texto, erro: m.erro });
          if (!m.audio) falarNoNavegador(m.texto); // voz Piper ainda não baixada
        } else if (m.tipo === "erro") {
          setErro(m.texto);
          desligarConversa();
        }
      };
      s.onclose = () => {
        if (fechado) return;
        setFase("parado");
        timer = setTimeout(conectar, espera);
        espera = Math.min(espera * 2, 5000);
      };
    };
    conectar();
    return () => {
      fechado = true;
      geracao.current++;
      clearTimeout(timer);
      ws.current?.close();
      captura.current?.();
    };
  }, [calar, desligarConversa]);

  const modelosProntos = estado?.modelos.fala.estado === "pronto" && estado.modelos.vad.estado === "pronto";

  /** Liga o microfone contínuo. Sem os modelos, abre o painel com a oferta de baixar. */
  const ligarConversa = useCallback(
    async (transcricaoPronta: boolean) => {
      setAberto(true);
      setErro(undefined);
      if (!modelosProntos || !transcricaoPronta) return setErro("Baixe os modelos do assistente para conversar por voz.");
      if (!navigator.mediaDevices?.getUserMedia || !window.AudioWorkletNode) return setErro("Este navegador não grava áudio.");
      const g = ++geracao.current;
      // Já conta como ligado enquanto o microfone abre: um segundo atalho desliga em vez de abrir outro microfone.
      conversaRef.current = true;
      setConversa(true);
      let desligar: () => void;
      try {
        desligar = await iniciarCaptura((pedaco) => {
          if (ws.current?.readyState === WebSocket.OPEN) ws.current.send(pedaco as Float32Array<ArrayBuffer>);
        });
      } catch {
        if (g !== geracao.current) return;
        conversaRef.current = false;
        setConversa(false);
        return setErro("Sem acesso ao microfone.");
      }
      if (g !== geracao.current) return desligar(); // desligado enquanto abria
      captura.current = desligar;
      enviar({ tipo: "conversa", ligada: true });
    },
    [modelosProntos, enviar],
  );

  // Lê o ref, não o estado: dois atalhos seguidos antes de renderizar ainda alternam certo.
  const alternarConversa = useCallback(
    (transcricaoPronta: boolean) => (conversaRef.current ? desligarConversa() : void ligarConversa(transcricaoPronta)),
    [desligarConversa, ligarConversa],
  );

  const pararDeFalar = useCallback(() => {
    calar();
    enviar({ tipo: "parar" });
  }, [calar, enviar]);

  const enviarTexto = useCallback(
    (texto: string) => {
      setAberto(true);
      calar();
      enviar({ tipo: "texto", texto });
    },
    [calar, enviar],
  );

  const novaConversa = useCallback(() => {
    calar();
    enviar({ tipo: "esquecer" });
    setFalas([]);
  }, [calar, enviar]);

  const salvarPreferencias = useCallback(async (p: Partial<PreferenciasAssistente>) => {
    setEstado((e) => (e ? { ...e, preferencias: { ...e.preferencias, ...p } } : e));
    await post("/jarvis/preferencias", p);
  }, []);

  return {
    estado,
    aoEventoEstado: setEstado, // downloads e preferências chegam pelo /ws
    fase: tocando ? ("falando" as const) : fase,
    tocando,
    conversa,
    falas,
    erro,
    aberto,
    setAberto,
    modelosProntos,
    alternarConversa,
    desligarConversa,
    pararDeFalar,
    enviarTexto,
    novaConversa,
    salvarPreferencias,
    baixar: () => post("/jarvis/baixar"),
    salvarChave: (chave: string) => post("/jarvis/chave", { chave }),
    esquecerChave: () => post("/jarvis/chave", { esquecer: true }),
    amostra: () => falar("Olá. É assim que eu falo com você."),
  };
}

export type Assistente = ReturnType<typeof useAssistente>;
