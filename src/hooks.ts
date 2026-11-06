import { resolve } from "node:path";
import type { ProjetoSessoes } from "./sessoes.js";

/** O que usamos do JSON que o Claude Code manda no stdin dos hooks Stop e Notification (RF-15). */
export interface HookRecebido {
  session_id: string;
  cwd: string;
  hook_event_name: "Stop" | "Notification";
  mensagem: string; // message (Notification) ou last_assistant_message (Stop)
}

/** Valida o corpo. Devolve o hook ou o texto do erro. */
export function lerHook(corpo: unknown): HookRecebido | string {
  const c = (corpo && typeof corpo === "object" ? corpo : {}) as Record<string, unknown>;
  if (typeof c.session_id !== "string" || !c.session_id) return "Falta session_id.";
  if (typeof c.cwd !== "string" || !c.cwd) return "Falta cwd.";
  if (c.hook_event_name !== "Stop" && c.hook_event_name !== "Notification") return "Evento não suportado. Use Stop ou Notification.";
  const msg = c.hook_event_name === "Notification" ? c.message : c.last_assistant_message;
  if (c.hook_event_name === "Notification" && (typeof msg !== "string" || !msg.trim())) return "Falta message.";
  return {
    session_id: c.session_id,
    cwd: c.cwd,
    hook_event_name: c.hook_event_name,
    mensagem: typeof msg === "string" ? msg.trim() : "",
  };
}

/** Caminho comparável no Windows: absoluto, minúsculo, sem barra no fim. */
export function normalizarPasta(pasta: string): string {
  return resolve(pasta).toLowerCase().replace(/[\/]+$/, "");
}

/**
 * Projeto cuja pasta é o cwd do hook. undefined se nenhum projeto bate ou se o session_id é de uma
 * sessão do próprio painel, de qualquer agente (elas carregam o settings.json do perfil e disparam os mesmos hooks).
 */
export function sessaoDoHook(hook: HookRecebido, sessoes: Iterable<ProjetoSessoes>): ProjetoSessoes | undefined {
  const lista = [...sessoes];
  if (lista.some((s) => s.agentes.some((a) => a.sessionId === hook.session_id))) return undefined;
  const cwd = normalizarPasta(hook.cwd);
  return lista.find((s) => normalizarPasta(s.projeto.pasta) === cwd);
}
