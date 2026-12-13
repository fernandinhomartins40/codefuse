import { useEffect, useState } from "react";
import type { EventoWs, Tarefa } from "../../../src/tipos";
import { api, enderecoWs } from "./socket";

export interface Plano {
  tarefas: Tarefa[];
  resumo: string;
  aguardando?: boolean; // o coordenador propôs e espera o ok do dono
}

/**
 * Plano do projeto: lê a rota e segue o evento "plano" do /ws.
 * shortcut: abre um socket próprio para não mexer no useEstado; juntar ao socket principal quando ele for livre para editar.
 */
export function usePlano(projetoId: string) {
  const [plano, setPlano] = useState<Plano | null>(null);
  // Depois de cada mudança feita aqui: a tela fica certa mesmo se o socket caiu.
  const recarregar = () => api<Plano>("GET", `/projetos/${projetoId}/plano`).then((r) => r.ok && setPlano(r.dados));
  useEffect(() => {
    let vivo = true;
    void api<Plano>("GET", `/projetos/${projetoId}/plano`).then((r) => vivo && r.ok && setPlano(r.dados));
    const ws = new WebSocket(enderecoWs("ws"));
    ws.onmessage = (m) => {
      let ev: EventoWs;
      try {
        ev = JSON.parse(String(m.data));
      } catch {
        return;
      }
      if (ev.tipo === "plano" && ev.projetoId === projetoId) setPlano({ tarefas: ev.tarefas, resumo: ev.resumo, aguardando: ev.aguardando });
    };
    return () => {
      vivo = false;
      ws.close();
    };
  }, [projetoId]);
  return { plano, recarregar };
}
