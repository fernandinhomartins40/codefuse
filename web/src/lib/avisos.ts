// RF-14: aviso falado em pt-BR e notificação do Windows quando a aba está escondida.
import type { Provedor } from "../../../src/tipos";
import { NOME_PROVEDOR } from "./projetos";
import { lerQuadro, tocar } from "./reprodutor";
import type { ProjetoResumo } from "../../../src/tipos";

const sorteia = <T,>(l: T[]) => l[Math.floor(Math.random() * l.length)];
/** Primeira frase do que a IA disse no fim, sem formatação: "Corrigi o login e os testes passaram". */
const primeiraFrase = (t = "") => t.replace(/[*#`_>|]+/g, "").split(/\n|(?<=[.!?])\s/).map((x) => x.trim()).find((x) => x.length > 12)?.replace(/[.:;,]+$/, "");

/**
 * Aviso dito como uma pessoa diria. "pronto" usa o resumo da IA: "O Claude terminou no Boramarca: corrigi o login".
 * Sem projeto à mão, volta ao texto do servidor.
 */
export function avisoFalado(motivo: string, projeto?: ProjetoResumo, provedor?: Provedor, texto = ""): string {
  if (motivo === "plano") return texto; // o coordenador já manda a frase pronta
  if (!projeto) return textoFalado(texto, provedor);
  const ia = provedor ? `o ${NOME_PROVEDOR[provedor]}` : projeto.agentes.length === 1 ? `o ${NOME_PROVEDOR[projeto.agentes[0].provedor]}` : "a equipe";
  const Ia = ia.charAt(0).toUpperCase() + ia.slice(1);
  const no = `no ${projeto.nome}`;
  if (motivo === "pronto") {
    const r = primeiraFrase(projeto.agentes.find((a) => a.provedor === provedor)?.ultimoResumo ?? projeto.ultimoResumo);
    return r && r.length < 140 ? `${sorteia([`Pronto ${no}.`, `${Ia} terminou ${no}.`, `Terminou ${no}.`])} ${r}.` : sorteia([`${Ia} terminou ${no}.`, `Prontinho, ${ia} acabou ${no}.`]);
  }
  if (motivo === "erro") return sorteia([`${Ia} travou ${no}. Quer que eu peça para tentar de novo?`, `Deu um problema ${no}: ${ia} parou com erro.`]);
  if (motivo === "limite") return `${Ia} chegou no limite da conta ${no}. Dá uma olhada quando puder para escolher como seguir.`;
  if (motivo === "espera") return `${Ia} ficou na fila ${no}, para poupar a conta. Ele segue sozinho depois.`;
  return textoFalado(texto, provedor);
}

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
    new Notification("Fuseco", { body: texto });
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
