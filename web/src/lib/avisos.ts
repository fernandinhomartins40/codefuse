// RF-14: aviso falado em pt-BR e notificação do Windows quando a aba está escondida.
import type { Provedor } from "../../../src/tipos";
import { NOME_PROVEDOR } from "./projetos";
import { lerQuadro, tocar } from "./reprodutor";

/** O servidor manda "Financeiro (Codex) terminou"; falado fica "Financeiro, Codex terminou". */
export const textoFalado = (texto: string, provedor?: Provedor) =>
  provedor ? texto.replace(` (${NOME_PROVEDOR[provedor]})`, `, ${NOME_PROVEDOR[provedor]}`) : texto;

/** Fala com a voz Piper do servidor quando ela está pronta; senão, com a voz do navegador. */
export function falar(texto: string) {
  fetch("api/jarvis/falar", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ texto }) })
    .then(async (r) => {
      if (!r.ok) throw new Error(String(r.status));
      const q = lerQuadro(await r.arrayBuffer());
      tocar(q.amostras, q.taxa, true);
    })
    .catch(() => falarNoNavegador(texto));
}

export function falarNoNavegador(texto: string) {
  if (!("speechSynthesis" in window)) return;
  const vozes = speechSynthesis.getVoices();
  const voz =
    vozes.find((v) => v.lang.toLowerCase().replace("_", "-") === "pt-br") ??
    vozes.find((v) => v.lang.toLowerCase().startsWith("pt"));
  const fala = new SpeechSynthesisUtterance(texto);
  fala.lang = "pt-BR";
  if (voz) fala.voice = voz;
  speechSynthesis.speak(fala);
}

export function notificar(texto: string) {
  if (!("Notification" in window) || Notification.permission !== "granted") return;
  try {
    new Notification("codefuse", { body: texto });
  } catch {
    // shortcut: Chrome do Android só notifica por service worker, que o painel não tem; lá fica só o cartão.
  }
}

/** Pede permissão de notificação no primeiro clique (navegadores exigem gesto do usuário). */
export function pedirNotificacaoNoPrimeiroClique() {
  if (!("Notification" in window) || Notification.permission !== "default") return;
  const pedir = () => void Notification.requestPermission();
  document.addEventListener("click", pedir, { once: true });
}
