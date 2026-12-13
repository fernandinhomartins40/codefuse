// Normalizador de texto pt-BR para a voz: números, dinheiro, horas, datas, porcentagens, ordinais e siglas por extenso,
// antes de ir para o fonemizador (o espeak-ng lê "14h35" e "R$ 5,50" mal). Ideia do tts-ptbr e do g2p_pt.py da Canora.

const UNIDADES = ["zero", "um", "dois", "três", "quatro", "cinco", "seis", "sete", "oito", "nove", "dez", "onze", "doze", "treze", "catorze", "quinze", "dezesseis", "dezessete", "dezoito", "dezenove"];
const DEZENAS = ["", "", "vinte", "trinta", "quarenta", "cinquenta", "sessenta", "setenta", "oitenta", "noventa"];
const CENTENAS = ["", "cento", "duzentos", "trezentos", "quatrocentos", "quinhentos", "seiscentos", "setecentos", "oitocentos", "novecentos"];
const MESES = ["janeiro", "fevereiro", "março", "abril", "maio", "junho", "julho", "agosto", "setembro", "outubro", "novembro", "dezembro"];

type Genero = "m" | "f";

const fem = (s: string, g: Genero) =>
  g === "f" ? s.replace(/\bum$/, "uma").replace(/\bdois$/, "duas").replace(/entos\b/g, "entas") : s;

function ate999(n: number, g: Genero): string {
  if (n === 100) return "cem";
  const c = Math.floor(n / 100);
  const r = n % 100;
  const partes: string[] = [];
  if (c) partes.push(fem(CENTENAS[c], g));
  if (r) {
    if (r < 20) partes.push(fem(UNIDADES[r], g));
    else {
      const d = Math.floor(r / 10);
      const u = r % 10;
      partes.push(u ? `${DEZENAS[d]} e ${fem(UNIDADES[u], g)}` : DEZENAS[d]);
    }
  }
  return partes.join(" e ");
}

/** Número inteiro por extenso ("dois mil e vinte e seis"). g = "f" para "duas horas", "uma pessoa". */
export function porExtenso(n: number, g: Genero = "m"): string {
  if (!Number.isSafeInteger(n)) return String(n);
  if (n < 0) return `menos ${porExtenso(-n, g)}`;
  if (n < 1000) return n === 0 ? "zero" : ate999(n, g);
  const escalas: [number, string, string][] = [
    [1e12, "trilhão", "trilhões"],
    [1e9, "bilhão", "bilhões"],
    [1e6, "milhão", "milhões"],
    [1e3, "mil", "mil"],
  ];
  const partes: string[] = [];
  let resto = n;
  for (const [valor, sing, plur] of escalas) {
    const q = Math.floor(resto / valor);
    if (!q) continue;
    resto %= valor;
    // "mil" sem "um"; milhão e acima são masculinos ("dois milhões de pessoas").
    partes.push(valor === 1e3 ? (q === 1 ? "mil" : `${porExtenso(q, g)} mil`) : `${porExtenso(q)} ${q === 1 ? sing : plur}`);
  }
  if (resto) {
    // "mil e cem", "mil e vinte", mas "mil duzentos e trinta".
    const e = resto < 100 || resto % 100 === 0 ? "e " : "";
    partes.push(e + ate999(resto, g));
  }
  return partes.join(" ");
}

// Palavras femininas comuns que não terminam em "a" (heurística para "uma"/"duas" antes do substantivo).
const FEMININOS = new Set(["vez", "vezes", "mensagem", "mensagens", "imagem", "imagens", "hora", "horas", "tarefa", "tarefas", "tela", "telas", "versão", "versões", "função", "funções", "linha", "linhas", "conta", "contas", "pessoa", "pessoas", "semana", "semanas", "página", "páginas", "pasta", "pastas"]);
const generoDe = (palavra = ""): Genero => {
  const p = palavra.toLowerCase();
  return FEMININOS.has(p) || /(?:a|as|ção|ções|dade|dades|agem|agens)$/.test(p) ? "f" : "m";
};

const ORDINAIS_U = ["", "primeir", "segund", "terceir", "quart", "quint", "sext", "sétim", "oitav", "non"];
const ORDINAIS_D = ["", "décim", "vigésim", "trigésim", "quadragésim", "quinquagésim", "sexagésim", "septuagésim", "octogésim", "nonagésim"];
function ordinal(n: number, g: Genero): string {
  if (n < 1 || n > 99) return porExtenso(n, g);
  const o = g === "f" ? "a" : "o";
  const d = Math.floor(n / 10);
  const u = n % 10;
  return [d ? ORDINAIS_D[d] + o : "", u ? ORDINAIS_U[u] + o : ""].filter(Boolean).join(" ");
}

// Nome das letras para soletrar siglas.
const LETRAS: Record<string, string> = {
  a: "á", b: "bê", c: "cê", d: "dê", e: "é", f: "éfe", g: "gê", h: "agá", i: "i", j: "jota", k: "cá", l: "éle", m: "ême",
  n: "êne", o: "ó", p: "pê", q: "quê", r: "érre", s: "ésse", t: "tê", u: "u", v: "vê", w: "dáblio", x: "xis", y: "ípsilon", z: "zê",
};
// Siglas e nomes que se leem como palavra, com a grafia que o fonemizador acerta.
const PRONUNCIA: Record<string, string> = {
  JSON: "jêisson", OK: "okei", ONU: "onu", INSS: "inésse", WhatsApp: "uótsápi", Claude: "Clóde", GitHub: "guít ráb",
  deploy: "diplói", commit: "comíti", push: "púch", app: "ápi", apps: "ápis", Codex: "Códex", DeepSeek: "dípsíque", Fusai: "Fusái",
};

const dinheiro = (inteiro: number, centavos: number) => {
  const r = inteiro ? `${porExtenso(inteiro)}${inteiro >= 1e6 && inteiro % 1e6 === 0 ? " de" : ""} ${inteiro === 1 ? "real" : "reais"}` : "";
  const c = centavos ? `${porExtenso(centavos)} ${centavos === 1 ? "centavo" : "centavos"}` : "";
  return [r, c].filter(Boolean).join(" e ") || "zero real";
};
const numero = (s: string) => Number(s.replace(/\./g, ""));

/** Texto pronto para falar: números, R$, horas, datas, %, ordinais e siglas por extenso. */
export function normalizarFala(texto: string): string {
  let t = texto.normalize("NFC");
  // Dinheiro: R$ 1.234,56 / R$5 / R$ 5,5
  t = t.replace(/R\$\s?(\d{1,3}(?:\.\d{3})+|\d+)(?:,(\d{1,2}))?/g, (_, i: string, c?: string) =>
    dinheiro(numero(i), c ? Number(c.padEnd(2, "0")) : 0),
  );
  // Horas: 14h35, 14h, 14:35 (dois-pontos só com 2 dígitos depois)
  t = t.replace(/\b([01]?\d|2[0-3])(?:h(\d{2})?|:(\d{2}))(?!\d)(?:min)?\b/g, (_, h: string, m1?: string, m2?: string) => {
    const hh = Number(h);
    const mm = Number(m1 ?? m2 ?? 0);
    const horas = `${porExtenso(hh, "f")} ${hh === 1 ? "hora" : "horas"}`;
    return mm ? `${horas} e ${porExtenso(mm)} ${mm === 1 ? "minuto" : "minutos"}` : horas;
  });
  // Datas: 13/12/2026 e 13/12
  t = t.replace(/\b(\d{1,2})\/(\d{1,2})(?:\/(\d{4}))?\b/g, (m, d: string, mes: string, a?: string) => {
    const dd = Number(d);
    const mo = Number(mes);
    if (dd < 1 || dd > 31 || mo < 1 || mo > 12) return m;
    return `${dd === 1 ? "primeiro" : porExtenso(dd)} de ${MESES[mo - 1]}${a ? ` de ${porExtenso(Number(a))}` : ""}`;
  });
  // Porcentagem: 12%, 12,5%
  t = t.replace(/(\d+)(?:,(\d+))?\s?%/g, (_, i: string, f?: string) => `${porExtenso(Number(i))}${f ? ` vírgula ${f.split("").map((x) => porExtenso(Number(x))).join(" ")}` : ""} por cento`);
  // Ordinais: 1º, 2ª, 3o. (só com º/ª)
  t = t.replace(/\b(\d{1,2})\s?([ºª])/g, (_, n: string, s: string) => ordinal(Number(n), s === "ª" ? "f" : "m"));
  // Decimais: 1,5 / 3,14
  t = t.replace(/\b(\d+),(\d+)\b/g, (_, i: string, f: string) => `${porExtenso(Number(i))} vírgula ${f.length <= 2 && !f.startsWith("0") ? porExtenso(Number(f)) : f.split("").map((x) => porExtenso(Number(x))).join(" ")}`);
  // Inteiros (com ponto de milhar), concordando com a palavra seguinte: "2 telas" -> "duas telas"
  t = t.replace(/\b(\d{1,3}(?:\.\d{3})+|\d+)\b(\s+([\p{L}]+))?/gu, (_, n: string, resto = "", palavra?: string) => {
    if (n.length > 15) return n.split("").map((x) => porExtenso(Number(x))).join(" ") + resto;
    return porExtenso(numero(n), generoDe(palavra)) + resto;
  });
  // Pronúncias conhecidas (palavra inteira, com o caso exato)
  t = t.replace(/[\p{L}]+/gu, (p) => PRONUNCIA[p] ?? p);
  // Siglas: 2 a 5 maiúsculas soletradas ("API" -> "á pê i"); com plural "PRs" -> "pê érres"
  t = t.replace(/\b([A-Z]{2,5})(s?)\b/g, (_, s: string, pl: string) => {
    const letras = s.toLowerCase().split("").map((l) => LETRAS[l]);
    if (pl) letras[letras.length - 1] += "s";
    return letras.join(" ");
  });
  return t.replace(/\s+/g, " ").trim();
}

/**
 * Divide uma frase longa em pedaços curtos para a primeira parte começar a tocar antes: corta nas vírgulas,
 * ponto e vírgula e dois-pontos quando o pedaço já tem `minimo` caracteres.
 */
export function pedacosParaFalar(frase: string, minimo = 25): string[] {
  const partes = frase.split(/(?<=[,;:])\s+/);
  const saida: string[] = [];
  let atual = "";
  for (const p of partes) {
    atual = atual ? `${atual} ${p}` : p;
    if (atual.length >= minimo) {
      saida.push(atual);
      atual = "";
    }
  }
  if (atual) {
    // Sobra curta demais vai junto do anterior: um pedaço de duas palavras soa picado.
    if (saida.length && atual.length < minimo / 2) saida[saida.length - 1] += ` ${atual}`;
    else saida.push(atual);
  }
  return saida.filter((s) => s.trim());
}
