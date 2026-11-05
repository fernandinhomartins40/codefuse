// Divide o texto que chega em pedaços em frases completas, prontas para falar.

// Abreviações que terminam em ponto sem fechar a frase ("Sr. Luiz", "ex. o app").
const ABREVIACOES = new Set(["sr", "sra", "srta", "dr", "dra", "prof", "profa", "ex", "obs", "pág", "pag", "p", "nº", "n", "vs", "aprox", "av", "tel", "fig"]);
const MARCADOR_LISTA = /^\s*(?:[-*+•]|\d+[.)])\s+/;

/** Tira o markdown que sobrou: crases, negrito, títulos, citações, links. */
export function limpar(texto: string): string {
  return texto
    .replace(/!?\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/`+/g, "")
    .replace(/\*+|~~/g, "")
    .replace(/^\s*(?:#+|>+)\s*/, "")
    .replace(MARCADOR_LISTA, "")
    .replace(/\s+/g, " ")
    .trim();
}

/** Índice logo após o fim da primeira frase em `linha`, ou -1. Exige espaço depois da pontuação: "1.5" e "app.ts" não cortam. */
function fimDeFrase(linha: string): number {
  const re = /[.?!…]+["'”’)\]]*(?=\s)/g;
  for (let m = re.exec(linha); m; m = re.exec(linha)) {
    if (m[0] === ".") {
      const palavra = linha.slice(0, m.index).match(/([\p{L}º]+)$/u)?.[1]?.toLowerCase();
      if (palavra && ABREVIACOES.has(palavra)) continue;
    }
    return m.index + m[0].length;
  }
  return -1;
}

export interface Divisor {
  /** Recebe um pedaço de texto e devolve as frases que ficaram completas. */
  adicionar(pedaco: string): string[];
  /** Fim da resposta: devolve o que sobrou. */
  finalizar(): string[];
}

export function criarDivisor(): Divisor {
  let buffer = "";
  let inicioDeLinha = true; // o buffer começa no início de uma linha (marcador de lista vale só aí)
  let emCodigo = false; // dentro de ``` ... ```: não é falado

  const emitir = (saida: string[], texto: string) => {
    const t = limpar(texto);
    if (/[\p{L}\p{N}]/u.test(t)) saida.push(t);
  };

  function linhaCompleta(saida: string[], linha: string) {
    if (/^\s*```/.test(linha)) emCodigo = !emCodigo;
    else if (!emCodigo) emitir(saida, linha);
    inicioDeLinha = true;
  }

  function frasesDaLinhaParcial(saida: string[]) {
    if (emCodigo || (inicioDeLinha && /^\s*`{1,2}$/.test(buffer))) return; // pode ser o começo de uma cerca
    for (;;) {
      const marcador = inicioDeLinha ? (buffer.match(MARCADOR_LISTA)?.[0].length ?? 0) : 0;
      const fim = fimDeFrase(buffer.slice(marcador));
      if (fim < 0) return;
      emitir(saida, buffer.slice(0, marcador + fim));
      buffer = buffer.slice(marcador + fim).replace(/^\s+/, "");
      inicioDeLinha = false;
    }
  }

  return {
    adicionar(pedaco) {
      const saida: string[] = [];
      buffer += pedaco;
      for (let nl = buffer.indexOf("\n"); nl >= 0; nl = buffer.indexOf("\n")) {
        const linha = buffer.slice(0, nl);
        buffer = buffer.slice(nl + 1);
        linhaCompleta(saida, linha);
      }
      frasesDaLinhaParcial(saida);
      return saida;
    },
    finalizar() {
      const saida: string[] = [];
      if (!emCodigo && !/^\s*```/.test(buffer)) emitir(saida, buffer);
      buffer = "";
      inicioDeLinha = true;
      emCodigo = false;
      return saida;
    },
  };
}
