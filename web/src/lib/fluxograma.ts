// Do plano ao desenho: junta as tarefas por pedido e dá um lugar a cada uma conforme o que depende do quê.
import type { EstadoTarefa, Tarefa } from "../../../src/tipos";

/**
 * "parou": marcada como fazendo, mas a IA não está trabalhando nela (o app fechou no meio, por exemplo).
 * "ressalva": feita por decisão do supervisor, sem passar no portão. "espera": passou no portão, mas conflitou e espera a
 * tarefa que resolve o conflito juntar (o coordenador marca bloqueada com o motivo ESPERA_CONFLITO).
 */
export type EstadoVisual = EstadoTarefa | "parou" | "ressalva" | "espera";
/** Mesmo texto de ESPERA_CONFLITO, em src/orquestra/coordenador-novo.ts. */
export const ESPERA_CONFLITO = "Esperando resolver o conflito com o ramo do plano.";
export interface Grupo {
  id: string;
  pedido?: string;
  criadaEm: number;
  tarefas: Tarefa[];
}

/** As tarefas antigas não dizem de que pedido são: o Fuseco cria o plano todo de uma vez, então vizinhas no tempo são do mesmo. */
const MESMO_INSTANTE = 2000;

export function grupos(tarefas: Tarefa[]): Grupo[] {
  const lista: Grupo[] = [];
  let anterior: Tarefa | undefined;
  for (const t of [...tarefas].sort((a, b) => a.criadaEm - b.criadaEm)) {
    const g = t.plano ? lista.find((x) => x.id === t.plano) : anterior && !anterior.plano && t.criadaEm - anterior.criadaEm < MESMO_INSTANTE ? lista.at(-1) : undefined;
    if (g) g.tarefas.push(t), (g.pedido ??= t.pedido);
    else lista.push({ id: t.plano ?? t.id, pedido: t.pedido, criadaEm: t.criadaEm, tarefas: [t] });
    anterior = t;
  }
  return lista;
}

/** O plano que interessa agora: o último com algo por fazer; tudo feito, o último. */
export const grupoAtual = (lista: Grupo[]) => [...lista].reverse().find((g) => g.tarefas.some((t) => t.estado !== "feito")) ?? lista.at(-1);

const depsDe = (t: Tarefa, tarefas: Tarefa[]) => tarefas.filter((x) => x !== t && t.depende?.includes(x.id));

/** Em que etapa cada tarefa entra: 0 começa já; as outras, uma depois da mais demorada de que dependem. */
export function etapas(tarefas: Tarefa[]): Map<string, number> {
  const nivel = new Map<string, number>();
  const de = (t: Tarefa, caminho: string[]): number => {
    if (nivel.has(t.id)) return nivel.get(t.id)!;
    if (caminho.includes(t.id)) return 0; // volta em círculo: não trava a tela
    const n = Math.max(-1, ...depsDe(t, tarefas).map((d) => de(d, [...caminho, t.id]))) + 1;
    nivel.set(t.id, n);
    return n;
  };
  tarefas.forEach((t) => de(t, []));
  return nivel;
}

export interface Lugar {
  x: number;
  y: number;
  r: number;
}
export interface Desenho {
  centro: Lugar;
  nos: (Lugar & { id: string; etapa: number })[];
  arestas: { de: string | null; para: string }[]; // null: sai do Fuseco
  largura: number;
  altura: number;
  texto: number; // largura do rótulo
  vertical: boolean;
}

/** Lugar de tudo em W x H. Deitado da esquerda para a direita; em tela estreita, de cima para baixo com o rótulo ao lado. */
export function desenhar(tarefas: Tarefa[], W: number, H: number): Desenho {
  const nivel = etapas(tarefas);
  const arestas = tarefas.flatMap((t) => {
    const deps = depsDe(t, tarefas);
    return deps.length ? deps.map((d) => ({ de: d.id as string | null, para: t.id })) : [{ de: null, para: t.id }];
  });
  const porEtapa: Tarefa[][] = [];
  for (const t of tarefas) (porEtapa[nivel.get(t.id)!] ??= []).push(t);

  if (W < 760) {
    let y = 64;
    const centro = { x: 58, y, r: 34 };
    y += 122;
    const nos = porEtapa.flatMap((col, etapa) =>
      col.map((t, i) => {
        const no = { id: t.id, etapa, x: col.length > 1 && i % 2 ? 96 : 58, y, r: 23 };
        y += 112;
        return no;
      }),
    );
    return { centro, nos, arestas, largura: W, altura: Math.max(H, y - 30), texto: W - 58 - 23 * 1.5 - 30, vertical: true };
  }

  // Tudo pode começar junto: o Fuseco no meio e as tarefas dos dois lados. Com etapas, da esquerda para a direita.
  const juntas = porEtapa.length === 1 && tarefas.length > 2;
  const colunas = juntas ? [tarefas.filter((_, i) => i % 2 === 0), tarefas.filter((_, i) => i % 2)] : porEtapa;
  const linhas = Math.max(1, ...colunas.map((c) => c.length));
  const r = linhas > 2 ? 30 : Math.min(42, 30 + 60 / tarefas.length);
  const vao = Math.min(240, Math.max(r * 3 + 78, (H - 20) / linhas)); // bolinha, título em duas linhas e situação
  const altura = Math.max(H, vao * linhas + 20);
  const meio = altura / 2 - 32; // o rótulo fica embaixo do nó
  const passo = juntas ? Math.min(400, Math.max(230, W * 0.28)) : Math.min(290, Math.max(196, (W - 230) / colunas.length));
  const inicio = juntas ? W / 2 : Math.max(110, (W - passo * colunas.length - 70) / 2);
  const alturas = new Map<string, number>();
  const nos = colunas.flatMap((col, k) => {
    // Cada tarefa perto da altura das que vêm antes: as linhas cruzam menos.
    const perto = (t: Tarefa) => {
      const d = depsDe(t, tarefas).map((x) => alturas.get(x.id) ?? meio);
      return d.length ? d.reduce((a, b) => a + b, 0) / d.length : meio;
    };
    const ordem = [...col].sort((a, b) => perto(a) - perto(b));
    const desvio = juntas ? 0 : (k % 2 ? 1 : -1) * Math.min(30, H * 0.05) * (ordem.length === 1 ? 1 : 0.4); // um pouco acima, um pouco abaixo: o caminho ondula
    return ordem.map((t, i) => {
      const y = meio + (i - (ordem.length - 1) / 2) * vao + desvio;
      alturas.set(t.id, y);
      return { id: t.id, etapa: juntas ? 0 : k, x: juntas ? inicio + (k ? passo : -passo) : inicio + 26 + (k + 1) * passo, y, r };
    });
  });
  return { centro: { x: inicio, y: meio, r: 62 }, nos, arestas, largura: Math.max(W, (nos.at(-1)?.x ?? 0) + 130), altura, texto: Math.min(210, passo - 22), vertical: false };
}

/** Curva de um nó ao outro, de borda a borda. */
export function curva(a: Lugar, b: Lugar, vertical: boolean): [number, number][] {
  const fa = a.r * 1.5;
  const fb = b.r * 1.5;
  if (vertical) {
    const [y0, y1] = [a.y + fa, b.y - fb];
    const d = (y1 - y0) / 2;
    return [[a.x, y0], [a.x, y0 + d], [b.x, y1 - d], [b.x, y1]];
  }
  const lado = b.x < a.x ? -1 : 1;
  const [x0, x1] = [a.x + fa * lado, b.x - fb * lado];
  const d = (Math.max(60, Math.abs(x1 - x0)) / 2) * lado;
  return [[x0, a.y], [x0 + d, a.y], [x1 - d, b.y], [x1, b.y]];
}
