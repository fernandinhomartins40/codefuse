// Os fluxos do mapa do projeto (blocos ```mermaid com flowchart) desenhados pela própria tela, sem a biblioteca mermaid:
// lê nós e ligações do texto e dá um lugar a cada nó com as mesmas etapas do fluxograma do plano.
import type { Tarefa } from "../../../src/tipos";
import { etapas } from "./fluxograma";

export type Forma = "caixa" | "redondo" | "decisao";
export interface Fluxo {
  nos: { id: string; texto: string; forma: Forma }[];
  ligacoes: { de: string; para: string; rotulo?: string }[];
}

// Do mais longo ao mais curto: "([" antes de "(".
const FORMAS: [string, string, Forma][] = [
  ["([", "])", "redondo"],
  ["((", "))", "redondo"],
  ["[[", "]]", "caixa"],
  ["[(", ")]", "caixa"],
  ["{{", "}}", "decisao"],
  ["[/", "/]", "caixa"],
  ["[\\", "\\]", "caixa"],
  ["[", "]", "caixa"],
  ["(", ")", "redondo"],
  ["{", "}", "decisao"],
  [">", "]", "caixa"],
];
const ID = /\s*([\p{L}\p{N}_.$]+)/uy;
// "-- texto -->", "-. texto .->", "== texto ==>" ou "-->", "---", "-.->", "==>", com "|rótulo|" opcional.
const LIGA = /\s*(?:(?:--|-\.|==)\s*([^\s|>.=-][^|>]*?)\s*(?:-->|\.->|==>)|(?:-{2,}>|-{3,}|-\.+->|-\.+-|={2,}>|={3,}|--[ox]|~~~)(?:\s*\|([^|]*)\|)?)\s*/y;
const IGNORA = /^(?:%%|subgraph\b|end\b|classDef\b|class\b|style\b|linkStyle\b|click\b|direction\b)/;

const limpar = (t: string) =>
  t
    .trim()
    .replace(/^["'`]+|["'`]+$/g, "")
    .replace(/<br\s*\/?>/gi, " ")
    .replace(/&quot;|#quot;/g, '"')
    .replace(/\s+/g, " ")
    .trim();

/** flowchart/graph em nós e ligações; outro tipo de diagrama (ou nada lido) devolve undefined. */
export function lerFluxo(codigo: string): Fluxo | undefined {
  const linhas = codigo.split("\n").map((l) => l.trim()).filter(Boolean);
  if (!/^(?:flowchart|graph)\b/.test(linhas[0] ?? "")) return undefined;
  const nos = new Map<string, Fluxo["nos"][number]>();
  const ligacoes: Fluxo["ligacoes"] = [];
  const no = (id: string, texto?: string, forma: Forma = "caixa") => {
    const atual = nos.get(id);
    if (!atual) nos.set(id, { id, texto: texto ?? id, forma });
    else if (texto) Object.assign(atual, { texto, forma });
  };
  for (const linha of linhas.slice(1).flatMap((l) => l.split(/;\s*(?=\S|$)/))) {
    if (!linha.trim() || IGNORA.test(linha.trim())) continue;
    const grupos: string[][] = [];
    const rotulos: (string | undefined)[] = [];
    let i = 0;
    for (;;) {
      const ids: string[] = [];
      for (;;) {
        ID.lastIndex = i;
        const m = ID.exec(linha);
        if (!m) break;
        i = ID.lastIndex;
        const f = FORMAS.find(([abre]) => linha.startsWith(abre, i));
        const fim = f ? linha.indexOf(f[1], i + f[0].length) : -1;
        if (f && fim >= 0) {
          no(m[1], limpar(linha.slice(i + f[0].length, fim)), f[2]);
          i = fim + f[1].length;
        } else no(m[1]);
        i += linha.slice(i).match(/^:::[\w-]+/)?.[0].length ?? 0;
        ids.push(m[1]);
        const e = linha.slice(i).match(/^\s*&/);
        if (!e) break;
        i += e[0].length;
      }
      if (!ids.length) break;
      grupos.push(ids);
      LIGA.lastIndex = i;
      const l = LIGA.exec(linha);
      if (!l) break;
      rotulos.push(limpar(l[1] ?? l[2] ?? "") || undefined);
      i = LIGA.lastIndex;
    }
    rotulos.forEach((rotulo, k) => grupos[k + 1]?.forEach((para) => grupos[k].forEach((de) => ligacoes.push({ de, para, ...(rotulo && { rotulo }) }))));
  }
  return nos.size ? { nos: [...nos.values()], ligacoes } : undefined;
}

export interface LugarNo {
  id: string;
  x: number;
  y: number;
}
/**
 * Lugar de cada nó em `w` de largura. Deitado (etapas da esquerda para a direita) quando cabe com nós de 120 px ou mais;
 * senão em pé, de cima para baixo. A largura do nó encolhe para caber, até 172 px.
 */
export function arrumar(f: Fluxo, w: number, alt: number, vao: number) {
  const falsas = f.nos.map((n) => ({ id: n.id, depende: f.ligacoes.filter((l) => l.para === n.id && l.de !== n.id).map((l) => l.de) }) as Tarefa);
  const nivel = etapas(falsas);
  const colunas: string[][] = [];
  for (const n of f.nos) (colunas[nivel.get(n.id) ?? 0] ??= []).push(n.id);
  const maior = Math.max(...colunas.map((c) => c.length));
  const cabe = (n: number, v: number) => Math.min(172, Math.floor((w - v * (n - 1)) / n));
  const deitado = cabe(colunas.length, vao) >= 120;
  const larg = deitado ? cabe(colunas.length, vao) : Math.max(96, cabe(maior, vao / 2));
  const lugares: LugarNo[] = colunas.flatMap((col, k) =>
    col.map((id, j) => {
      const desloca = ((maior - col.length) / 2 + j) * (deitado ? alt + vao / 2 : larg + vao / 2); // cada etapa centrada
      return deitado ? { id, x: k * (larg + vao), y: desloca } : { id, x: desloca, y: k * (alt + vao) };
    }),
  );
  const largura = deitado ? colunas.length * (larg + vao) - vao : maior * (larg + vao / 2) - vao / 2;
  const altura = deitado ? maior * (alt + vao / 2) - vao / 2 : colunas.length * (alt + vao) - vao;
  return { lugares, largura, altura, larg, deitado };
}
