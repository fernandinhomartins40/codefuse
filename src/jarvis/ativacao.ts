// Palavra de ativação ("Jarvis"): decide, só com o texto transcrito localmente, se a fala é para o assistente.
// Nada sai do computador antes de passar por aqui.

// "no" e "eu" não são vocativos: o Parakeet os inventa antes da palavra ("No Fuseco, como estão...").
const VOCATIVOS = new Set(["no", "eu", "em", "ei", "eis", "ey", "hei", "hey", "oi", "ok", "okay", "ola", "alo", "e", "fala"]);
const DESPEDIDAS = new Set([
  "obrigado", "obrigada", "muito obrigado", "muito obrigada", "valeu", "tchau", "pode parar", "para", "pare",
  "ate mais", "ate logo", "so isso", "e so isso", "era isso", "era so isso", "pode ir", "chega", "encerrar", "dispensado",
]);

/** Minúsculas, sem acento e sem pontuação. */
export const normalizar = (s: string) =>
  s.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();

/** Aproxima grafias que o Parakeet troca entre si: "Djarvis", "Jarves", "Jarviz", "Yarvis"; "Fuzeco", "Fuseko". */
const chave = (p: string) =>
  p.replace(/^(dj|dz|y)/, "j").replace(/w/g, "v").replace(/k/g, "c").replace(/z/g, "s").replace(/ss/g, "s").replace(/ee/g, "e").replace(/(?<=v)e/g, "i");

// Medido em 306 trechos de 18 vozes (15/12/2026): o Parakeet também escreve "Fusé com", "Fusei com", "Foséca" e "Fujeku".
const OUVIDO_FUSECO = /^(?:the)?(?:f[uo]?)?[sj][ei]{1,2}c[oa]{0,2}u?n?$/;
// "Fuse com", "Fusé com", "Fusei com" em duas palavras: só com o "F" na frente, porque "se com" e "sei com" são fala comum.
const OUVIDO_FUSE_COM = /^f[uo]?[sj][ei]{1,2}com$/;

function distancia(a: string, b: string): number {
  let ant = Array.from({ length: b.length + 1 }, (_, j) => j);
  for (let i = 1; i <= a.length; i++) {
    const at = [i];
    for (let j = 1; j <= b.length; j++) at[j] = Math.min(ant[j] + 1, at[j - 1] + 1, ant[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    ant = at;
  }
  return ant[b.length];
}

/**
 * Se a frase começa pela palavra de ativação (aceita um vocativo antes, como "ei" ou "ok"), devolve o resto
 * da frase como foi transcrito; senão, null. Só olha o começo: "o Jarvis disse" não ativa.
 */
export function detectarAtivacao(texto: string, palavra = "Jarvis"): { resto: string } | null {
  const alvo = chave(normalizar(palavra).replace(/ /g, ""));
  if (!alvo) return null;
  const limite = alvo.length >= 5 ? 1 : 0; // uma letra de folga só em palavras longas: "jardim" fica a 2 de "jarvis"
  const brutos = texto.trim().split(/\s+/);
  const norm = brutos.map((b) => normalizar(b).replace(/ /g, ""));
  let i = norm[0] && VOCATIVOS.has(norm[0]) ? 1 : 0;
  // Um vocativo que é a própria palavra ("Ok" como ativação) não é pulado.
  if (i === 1 && chave(norm[0]) === alvo) i = 0;
  const um = chave(norm[i] ?? "");
  let usados = 0;
  if (um && distancia(um, alvo) <= limite) usados = 1;
  // "Jar vis": duas palavras coladas só valem se formarem exatamente a palavra.
  else if (um && norm[i + 1] && chave(um + norm[i + 1]) === alvo) usados = 2;
  // Como o Parakeet já ouviu "Fuseco" na voz do dono: "Zé Cun", "The Zekoon", "Fuzé co", "Zeco".
  else if (alvo === "fuseco") {
    usados = OUVIDO_FUSECO.test(um) ? 1 : [OUVIDO_FUSECO, OUVIDO_FUSE_COM].some((r) => r.test(um + chave(norm[i + 1] ?? ""))) ? 2 : 0;
    // "Fuzé." sozinho é o chamado; "Fuse" no meio de frase é o projeto Fuse Aprova, então só vale como fala inteira.
    if (!usados && um === "fuse" && !norm[i + 1]) usados = 1;
  }
  if (!usados) return null;
  const resto = brutos.slice(i + usados).join(" ").replace(/^[\s,.;:!?…-]+/, "");
  return { resto };
}

/** "Obrigado", "pode parar", "tchau, Jarvis": encerra o modo conversa. Frases com pedido junto não contam. */
export function ehDespedida(texto: string, palavra = "Jarvis"): boolean {
  const alvo = normalizar(palavra);
  const t = normalizar(texto).split(" ").filter((p) => p !== alvo && !VOCATIVOS.has(p)).join(" ");
  return DESPEDIDAS.has(t);
}
