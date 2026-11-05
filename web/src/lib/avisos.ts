// RF-14: aviso falado em pt-BR e notificação do Windows quando a aba está escondida.
export function falar(texto: string) {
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
  if ("Notification" in window && Notification.permission === "granted") new Notification("Painel", { body: texto });
}

/** Pede permissão de notificação no primeiro clique (navegadores exigem gesto do usuário). */
export function pedirNotificacaoNoPrimeiroClique() {
  if (!("Notification" in window) || Notification.permission !== "default") return;
  const pedir = () => void Notification.requestPermission();
  document.addEventListener("click", pedir, { once: true });
}
