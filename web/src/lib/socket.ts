import { useEffect, useRef, useState } from "react";
import type { EntradaLinha, EstadoCompleto, EventoWs, Provedor } from "../../../src/tipos";

type Atencao = Extract<EventoWs, { tipo: "atencao" }>;
type Voz = Extract<EventoWs, { tipo: "voz" }>;
type Assistente = Extract<EventoWs, { tipo: "assistente" }>;
type FimLogin = Extract<EventoWs, { tipo: "login" }>;

/** Socket relativo à página: ws://127.0.0.1:4777/ws no app, wss://<painel>/projetos/ws no super painel. */
export const enderecoWs = (caminho: string) => new URL(caminho, location.href).href.replace(/^http/, "ws");

export function aplicarEvento(estado: EstadoCompleto | null, ev: EventoWs): EstadoCompleto | null {
  if (ev.tipo === "estado") return { perfis: ev.perfis, projetos: ev.projetos };
  if (!estado) return estado;
  if (ev.tipo === "perfis") return { ...estado, perfis: ev.perfis };
  if (ev.tipo === "projeto") {
    const existe = estado.projetos.some((p) => p.id === ev.projeto.id);
    const projetos = existe
      ? estado.projetos.map((p) => (p.id === ev.projeto.id ? ev.projeto : p))
      : [...estado.projetos, ev.projeto];
    return { ...estado, projetos };
  }
  return estado;
}

/** Estado vivo do servidor via WebSocket, com reconexão (backoff até 5 s). */
export function useEstado(onAtencao: (ev: Atencao) => void, onVoz?: (ev: Voz) => void, onAssistente?: (ev: Assistente) => void, onLogin?: (ev: FimLogin) => void) {
  const [estado, setEstado] = useState<EstadoCompleto | null>(null);
  const [conectado, setConectado] = useState(false);
  const onAtencaoRef = useRef(onAtencao);
  onAtencaoRef.current = onAtencao;
  const onVozRef = useRef(onVoz);
  onVozRef.current = onVoz;
  const onAssistenteRef = useRef(onAssistente);
  onAssistenteRef.current = onAssistente;
  const onLoginRef = useRef(onLogin);
  onLoginRef.current = onLogin;

  useEffect(() => {
    let ws: WebSocket | null = null;
    let espera = 500;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let fechado = false;
    let primeiroEstadoEm = 0;

    const conectar = () => {
      ws = new WebSocket(enderecoWs("ws"));
      ws.onopen = () => {
        espera = 500;
        setConectado(true);
      };
      ws.onmessage = (m) => {
        let ev: EventoWs;
        try {
          ev = JSON.parse(String(m.data));
        } catch {
          return;
        }
        if (ev.tipo === "estado" && !primeiroEstadoEm) primeiroEstadoEm = Date.now();
        // Não avisar no carregamento inicial.
        if (ev.tipo === "atencao") {
          if (primeiroEstadoEm && Date.now() - primeiroEstadoEm > 1500) onAtencaoRef.current(ev);
          return;
        }
        if (ev.tipo === "voz") return onVozRef.current?.(ev);
        if (ev.tipo === "assistente") return onAssistenteRef.current?.(ev);
        if (ev.tipo === "login") return onLoginRef.current?.(ev);
        if (ev.tipo === "linha" || ev.tipo === "estado" || ev.tipo === "parcial") ouvintesLinha.forEach((fn) => fn(ev));
        if (ev.tipo === "parcial") return; // passa dez vezes por segundo: não mexe no estado geral
        setEstado((e) => aplicarEvento(e, ev));
      };
      ws.onclose = () => {
        setConectado(false);
        if (fechado) return;
        timer = setTimeout(conectar, espera);
        espera = Math.min(espera * 2, 5000);
      };
    };
    conectar();
    return () => {
      fechado = true;
      clearTimeout(timer);
      ws?.close();
    };
  }, []);

  // Remover projeto ou conta não tem evento próprio no /ws: relê o estado inteiro.
  const recarregar = async () => {
    const r = await api<EstadoCompleto>("GET", "/estado");
    if (r.ok) setEstado((e) => aplicarEvento(e, { tipo: "estado", ...r.dados }));
  };

  return { estado, conectado, recarregar };
}

type EventoLinha = Extract<EventoWs, { tipo: "linha" | "estado" | "parcial" }>;
const ouvintesLinha = new Set<(ev: EventoLinha) => void>();

/** Linha do tempo do projeto: a rota ao abrir e a cada (re)conexão; depois as entradas novas do /ws, sem repetir n. */
export function useLinha(projetoId: string) {
  const [linha, setLinha] = useState<EntradaLinha[]>([]);
  useEffect(() => {
    let vivo = true;
    const juntar = (novas: EntradaLinha[]) =>
      setLinha((l) => {
        // Um n que já veio é o passo que terminou: troca no lugar.
        const porN = new Map(l.map((e) => [e.n, e]));
        for (const e of novas) porN.set(e.n, e);
        return [...porN.values()].sort((a, b) => a.n - b.n).slice(-300);
      });
    const carregar = async () => {
      const r = await api<{ entradas: EntradaLinha[] }>("GET", `/projetos/${encodeURIComponent(projetoId)}/linha`);
      if (vivo && r.ok) setLinha(r.dados.entradas);
    };
    const ouvir = (ev: EventoLinha) => {
      if (ev.tipo === "estado") void carregar();
      else if (ev.tipo === "linha" && ev.projetoId === projetoId) juntar(ev.novas);
    };
    ouvintesLinha.add(ouvir);
    void carregar();
    return () => {
      vivo = false;
      ouvintesLinha.delete(ouvir);
    };
  }, [projetoId]);
  return linha;
}

/** O que cada IA do projeto está escrevendo agora. Some quando o texto completo chega pela linha do tempo. */
export function useParciais(projetoId: string) {
  const [parciais, setParciais] = useState<Partial<Record<Provedor, string>>>({});
  useEffect(() => {
    setParciais({});
    const ouvir = (ev: EventoLinha) => {
      if (ev.tipo === "estado") setParciais({});
      else if (ev.tipo === "parcial" && ev.projetoId === projetoId) setParciais((p) => ({ ...p, [ev.agente]: ev.texto || undefined }));
    };
    ouvintesLinha.add(ouvir);
    return () => void ouvintesLinha.delete(ouvir);
  }, [projetoId]);
  return parciais;
}

type OuvinteErro = (msg: string) => void;
let ouvinteErro: OuvinteErro = () => {};
export function aoErro(fn: OuvinteErro) {
  ouvinteErro = fn;
}
export const mostrarErro = (msg: string) => ouvinteErro(msg);

/** Chamada em /api{rota}. Devolve o JSON da resposta ou o { erro } do servidor, sem mostrar nada. */
export async function api<T = unknown>(
  metodo: string,
  rota: string,
  corpo?: unknown,
): Promise<{ ok: true; dados: T } | { ok: false; erro: string; arquivos?: string[] }> {
  try {
    const r = await fetch(`api${rota}`, {
      method: metodo,
      headers: corpo === undefined ? undefined : { "Content-Type": "application/json" },
      body: corpo === undefined ? undefined : JSON.stringify(corpo),
    });
    const dados = await r.json().catch(() => null);
    if (r.ok) return { ok: true, dados };
    return { ok: false, erro: dados?.erro ?? `Falha ao enviar (${r.status}).`, arquivos: dados?.arquivos };
  } catch {
    return { ok: false, erro: "Sem conexão com o servidor." };
  }
}

/** POST em /api{rota}. Mostra o { erro } do servidor e devolve false se falhar. */
export async function post(rota: string, corpo?: unknown): Promise<boolean> {
  const r = await api("POST", rota, corpo ?? {});
  if (!r.ok) ouvinteErro(r.erro);
  return r.ok;
}

/** Responde a um pedido de permissão de uma IA do projeto. */
export function responder(projetoId: string, provedor: Provedor, pid: string, permitir: boolean, sempre = false) {
  return post(`/projetos/${projetoId}/agentes/${provedor}/permissao/${pid}`, { permitir, sempre });
}
