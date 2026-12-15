// Assistente de voz: microfone sempre ligado pelo /ws-voz (o servidor espera a palavra de ativação),
// fila de áudio e preferências.
import { useCallback, useEffect, useRef, useState } from "react";
import type { Cartao, EstadoAssistente, FaseAssistente, MensagemVozPainel, MensagemVozServidor, PreferenciasAssistente } from "../../../src/tipos";
import { iniciarCaptura, PRECISA_GESTO } from "./gravador";
import { aoTocar, bipe, lerQuadro, pararAudio, tocar } from "./reprodutor";
import { agendarVoz, calarVoz, medirMicrofone } from "./nivel";
import { falar, falarNoNavegador } from "./avisos";
import { enderecoWs, post } from "./socket";

export interface FalaAssistente {
  de: "voce" | "assistente";
  texto: string;
  erro?: boolean;
}

const MAX_FALAS = 60;
const NO_APP = navigator.userAgent.includes("Electron"); // o app do Windows já concede o microfone

/** "permitir": falta o primeiro clique (permissão ou áudio suspenso); "bloqueado": o navegador negou. */
export type AvisoMicrofone = "permitir" | "bloqueado" | undefined;

export function useAssistente(aoAbrir?: (projetoId: string) => void) {
  const aoAbrirRef = useRef(aoAbrir);
  aoAbrirRef.current = aoAbrir;
  const [estado, setEstado] = useState<EstadoAssistente | null>(null);
  const [fase, setFase] = useState<FaseAssistente>("parado");
  const faseServidor = useRef<FaseAssistente>("parado"); // para o bipe de ativação
  const [tocando, setTocando] = useState(false);
  const [escuta, setEscuta] = useState(false); // microfone ligado
  const [aviso, setAviso] = useState<AvisoMicrofone>();
  const [falas, setFalas] = useState<FalaAssistente[]>([]);
  const [erro, setErro] = useState<string>();
  const [aberto, setAberto] = useState(false);
  const [cartao, setCartao] = useState<Cartao | null>(null); // escolha que o Fuseco pôs na tela
  const ws = useRef<WebSocket | null>(null);
  const captura = useRef<(() => void) | null>(null);
  const escutaRef = useRef(false);
  const pausado = useRef(false); // a pessoa desligou o microfone: não religa sozinho até ela retomar
  const ultimoId = useRef(0);
  const descartarAte = useRef(0); // respostas interrompidas: o áudio que ainda chegar é jogado fora
  const geracao = useRef(0); // cada ligar/desligar invalida a captura que ainda estava abrindo

  const naTela = useRef<string>(undefined); // projeto aberto, para "arruma o login" sem dizer o nome
  const enviar = useCallback((m: MensagemVozPainel) => {
    if (ws.current?.readyState === WebSocket.OPEN) ws.current.send(JSON.stringify(m));
  }, []);
  const anotar = (f: FalaAssistente) => setFalas((l) => [...l, f].slice(-MAX_FALAS));

  const calar = useCallback(() => {
    descartarAte.current = ultimoId.current;
    pararAudio();
    calarVoz();
  }, []);

  const desligarEscuta = useCallback(() => {
    geracao.current++;
    captura.current?.();
    captura.current = null;
    escutaRef.current = false;
    setEscuta(false);
    enviar({ tipo: "conversa", ligada: false });
  }, [enviar]);

  useEffect(() => aoTocar(setTocando), []);

  useEffect(() => {
    let espera = 500;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let fechado = false;
    const conectar = () => {
      const s = new WebSocket(enderecoWs("ws-voz"));
      s.binaryType = "arraybuffer";
      ws.current = s;
      s.onopen = () => {
        espera = 500;
        // Os ids das respostas recomeçam em cada conexão (e a cada reinício do servidor).
        ultimoId.current = 0;
        descartarAte.current = 0;
        setCartao(null); // o servidor manda de novo o que ainda vale
        fetch("api/jarvis/estado")
          .then((r) => r.json())
          .then(setEstado)
          .catch(() => {});
        s.send(JSON.stringify({ tipo: "projetoNaTela", projetoId: naTela.current } satisfies MensagemVozPainel));
        if (escutaRef.current) s.send(JSON.stringify({ tipo: "conversa", ligada: true } satisfies MensagemVozPainel));
      };
      s.onmessage = (ev) => {
        if (ev.data instanceof ArrayBuffer) {
          const q = lerQuadro(ev.data);
          if (q.id > descartarAte.current) {
            tocar(q.amostras, q.taxa);
            agendarVoz(q.amostras, q.taxa);
          }
          return;
        }
        let m: MensagemVozServidor;
        try {
          m = JSON.parse(String(ev.data));
        } catch {
          return;
        }
        if (m.tipo === "estado") {
          // Ouviu "Fuseco": bipe curto de confirmação antes de escutar o pedido.
          if (faseServidor.current === "em_espera" && (m.fase === "ouvindo" || m.fase === "pensando")) bipe();
          faseServidor.current = m.fase;
          setFase(m.fase);
        }
        else if (m.tipo === "cartao") setCartao(m.cartao);
        else if (m.tipo === "abrir") aoAbrirRef.current?.(m.projetoId);
        else if (m.tipo === "interromper") calar();
        else if (m.tipo === "voce") setFalas((l) => {
            const i = m.corrige ? l.map((f) => f.de).lastIndexOf("voce") : -1;
            return i < 0 ? [...l, { de: "voce" as const, texto: m.texto }].slice(-MAX_FALAS) : l.map((f, j) => (j === i ? { ...f, texto: m.texto } : f));
          });
        else if (m.tipo === "assistente") {
          ultimoId.current = Math.max(ultimoId.current, m.id);
          if (m.id <= descartarAte.current) return;
          anotar({ de: "assistente", texto: m.texto, erro: m.erro });
          if (!m.audio) falarNoNavegador(m.texto); // voz Piper ainda não baixada
        } else if (m.tipo === "erro") {
          setErro(m.texto);
          setAberto(true);
          desligarEscuta();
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
  }, [calar, desligarEscuta]);

  const modelosProntos = estado?.modelos.fala.estado === "pronto" && estado.modelos.vad.estado === "pronto";

  /** Liga o microfone contínuo, em espera da palavra de ativação. `peloUsuario`: veio de um clique ou atalho. */
  const ligarEscuta = useCallback(
    async (transcricaoPronta: boolean, peloUsuario: boolean): Promise<boolean> => {
      if (escutaRef.current) return true;
      if (peloUsuario) setErro(undefined);
      const falta = !modelosProntos || !transcricaoPronta;
      if (falta || !navigator.mediaDevices?.getUserMedia || !window.AudioWorkletNode) {
        if (peloUsuario) {
          setAberto(true);
          setErro(falta ? "Baixe os modelos do Fuseco para conversar por voz." : "Este navegador não grava áudio.");
        }
        return false;
      }
      const g = ++geracao.current;
      // Já conta como ligado enquanto o microfone abre: um segundo atalho desliga em vez de abrir outro microfone.
      escutaRef.current = true;
      setEscuta(true);
      let desligar: () => void;
      try {
        desligar = await iniciarCaptura((pedaco) => {
          medirMicrofone(pedaco);
          if (ws.current?.readyState === WebSocket.OPEN) ws.current.send(pedaco as Float32Array<ArrayBuffer>);
        });
      } catch (e) {
        if (g !== geracao.current) return false;
        escutaRef.current = false;
        setEscuta(false);
        const negado = (e as Error).name === "NotAllowedError";
        setAviso(negado ? "bloqueado" : "permitir");
        if (peloUsuario && (e as Error).message !== PRECISA_GESTO) setErro(negado ? "O navegador bloqueou o microfone." : "Sem acesso ao microfone.");
        return false;
      }
      if (g !== geracao.current) return (desligar(), false); // desligado enquanto abria
      captura.current = desligar;
      setAviso(undefined);
      enviar({ tipo: "conversa", ligada: true });
      return true;
    },
    [modelosProntos, enviar],
  );

  /**
   * Sempre ouvindo: chamado pelo App quando os modelos ou as preferências mudam. No navegador, sem a permissão
   * dada, não abre o pedido sozinho: mostra o aviso "Permitir microfone" (o navegador exige um clique).
   */
  const ouvirSozinho = useCallback(
    (transcricaoPronta: boolean) => {
      if (!estado?.preferencias.sempreOuvindo || pausado.current || escutaRef.current || !modelosProntos || !transcricaoPronta) return;
      const permissao = NO_APP
        ? Promise.resolve("granted")
        : navigator.permissions?.query({ name: "microphone" as PermissionName }).then((p) => p.state, () => "prompt") ?? Promise.resolve("prompt");
      void permissao.then((p) => {
        if (p === "granted") void ligarEscuta(transcricaoPronta, false);
        else setAviso(p === "denied" ? "bloqueado" : "permitir");
      });
    },
    [estado?.preferencias.sempreOuvindo, modelosProntos, ligarEscuta],
  );

  /** Clique no indicador ou Ctrl Shift Espaço: pausa e retoma o microfone (privacidade). */
  const alternarEscuta = useCallback(
    (transcricaoPronta: boolean) => {
      if (escutaRef.current) {
        pausado.current = true;
        return desligarEscuta();
      }
      pausado.current = false;
      void ligarEscuta(transcricaoPronta, true);
    },
    [desligarEscuta, ligarEscuta],
  );

  /** Botão "Modo conversa": conversa já, sem dizer a palavra. */
  const ativarConversa = useCallback(
    async (transcricaoPronta: boolean) => {
      setAberto(true);
      pausado.current = false;
      if (await ligarEscuta(transcricaoPronta, true)) enviar({ tipo: "ativar" });
    },
    [ligarEscuta, enviar],
  );

  /** Segundo toque no microfone: "terminei de falar". O servidor entrega o que ouviu, sem esperar o silêncio. */
  const terminarFala = useCallback(() => enviar({ tipo: "fimFala" }), [enviar]);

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

  /** Toque no cartão. Ele fica na tela até o servidor responder com o próximo passo. */
  const escolher = useCallback(
    (id: string, opcoes: string[], texto?: string) => {
      calar();
      enviar({ tipo: "escolha", cartao: id, opcoes, texto });
    },
    [calar, enviar],
  );
  const fecharCartao = useCallback(() => {
    setCartao(null);
    enviar({ tipo: "fecharCartao" });
  }, [enviar]);

  const projetoNaTela = useCallback(
    (id?: string) => {
      naTela.current = id;
      enviar({ tipo: "projetoNaTela", projetoId: id });
    },
    [enviar],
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
    escuta,
    aviso,
    // Em conversa: o microfone ligado e o assistente fora da espera da palavra.
    conversa: escuta && fase !== "parado" && fase !== "em_espera",
    falas,
    erro,
    limparErro: () => setErro(undefined),
    aberto,
    setAberto,
    modelosProntos,
    ouvirSozinho,
    alternarEscuta,
    ativarConversa,
    desligarEscuta,
    terminarFala,
    pararDeFalar,
    enviarTexto,
    cartao,
    escolher,
    fecharCartao,
    projetoNaTela,
    novaConversa,
    salvarPreferencias,
    baixar: () => post("/jarvis/baixar"),
    lerCredito: () => post("/jarvis/credito"),
    salvarChave: (chave: string) => post("/jarvis/chave", { chave }),
    esquecerChave: () => post("/jarvis/chave", { esquecer: true }),
    salvarChaveFusai: (chave: string) => post("/jarvis/chave-fusai", { chave }),
    esquecerChaveFusai: () => post("/jarvis/chave-fusai", { esquecer: true }),
    salvarChaveGratis: (servico: string, chave: string) => post(`/jarvis/chave-gratis/${servico}`, { chave }),
    esquecerChaveGratis: (servico: string) => post(`/jarvis/chave-gratis/${servico}`, { esquecer: true }),
    salvarChaveTranscricao: (chave: string) => post("/jarvis/chave-transcricao", { chave }),
    esquecerChaveTranscricao: () => post("/jarvis/chave-transcricao", { esquecer: true }),
    salvarChaveGoogle: (chave: string) => post("/jarvis/chave-google", { chave }),
    esquecerChaveGoogle: () => post("/jarvis/chave-google", { esquecer: true }),
    amostra: () => falar("Olá. É assim que eu falo com você."),
  };
}

export type Assistente = ReturnType<typeof useAssistente>;

/** A última resposta do Fuseco e a pergunta que a gerou. `recente`: dita há menos de 45 s; depois a tela volta ao resumo. */
export function useResposta(a: Assistente) {
  const resposta: string[] = [];
  for (let i = a.falas.length - 1; i >= 0 && a.falas[i].de === "assistente"; i--) resposta.unshift(a.falas[i].texto);
  const pergunta = a.falas.at(-1 - resposta.length);
  const ultima = resposta.join(" ");
  const [recente, setRecente] = useState(false);
  const falando = a.fase === "falando";
  useEffect(() => {
    if (!ultima) return;
    setRecente(true);
    const t = setTimeout(() => setRecente(false), 45_000);
    return () => clearTimeout(t);
  }, [ultima, falando]);
  return { pergunta, ultima, recente: recente && !!ultima };
}
