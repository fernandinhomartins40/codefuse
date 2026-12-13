// Monta a conversa do projeto a partir da linha do tempo: uma fala sua, um plano, um cartão por trabalho de cada IA.
import { frasear } from "../../../src/frases-passos";
import type { EntradaLinha, Provedor } from "../../../src/tipos";

/** Dentro do cartão, na ordem em que aconteceu: o que a IA escreveu e os passos entre um texto e outro. */
export type Parte = { tipo: "texto"; e: EntradaLinha } | { tipo: "passos"; itens: EntradaLinha[] } | { tipo: "aviso"; e: EntradaLinha };

export type Bloco =
  | { tipo: "voce"; e: EntradaLinha; para?: Provedor }
  | { tipo: "fuseco"; e: EntradaLinha; plano?: string[] } // plano: títulos das tarefas propostas, na ordem
  | { tipo: "aviso"; e: EntradaLinha }
  | { tipo: "trabalho"; ia: Provedor; tarefa?: EntradaLinha; partes: Parte[]; inicio: number; fim: number };

const LINHA_DO_PLANO = /^\d+\. (.+?) \([^()]*\)$/;

/** "Vou fazer assim.\n\nPlano:\n1. Tela (Claude)\n..." -> o texto antes e os títulos. */
export function separarPlano(texto: string): { texto: string; titulos?: string[] } {
  const m = texto.match(/(?:^|\n\n)Plano:\n((?:\d+\. .+\n?)+)/);
  if (!m) return { texto };
  const titulos = m[1].trim().split("\n").map((l) => l.match(LINHA_DO_PLANO)?.[1] ?? l.replace(/^\d+\. /, ""));
  return { texto: texto.slice(0, m.index).trim(), titulos };
}

/**
 * As IAs trabalham ao mesmo tempo e as entradas chegam misturadas: cada uma segue no próprio cartão até receber outra
 * mensagem, em vez de a conversa virar uma fila de pedaços.
 */
export function montarConversa(linha: EntradaLinha[]): Bloco[] {
  const blocos: Bloco[] = [];
  const abertos = new Map<Provedor, Extract<Bloco, { tipo: "trabalho" }>>();
  const cartao = (e: EntradaLinha, tarefa?: EntradaLinha) => {
    let b = abertos.get(e.agente);
    // Outra coisa aconteceu no meio (outra IA, o Fuseco, você): o que esta IA faz agora vira um cartão novo, na ordem.
    if (!b || tarefa || blocos.at(-1) !== b) {
      b = { tipo: "trabalho", ia: e.agente, tarefa, partes: [], inicio: e.quando, fim: e.quando };
      abertos.set(e.agente, b);
      blocos.push(b);
    }
    return b;
  };
  for (const e of linha) {
    if (e.tipo === "voce" && e.autor === "coordenador") {
      cartao(e, e);
      continue;
    }
    if (e.tipo === "voce") {
      // Mensagem para uma IA fecha o cartão dela. A do Fuseco não mexe no trabalho que já está andando.
      if (e.para !== "coordenador") abertos.delete(e.agente);
      blocos.push({ tipo: "voce", e, para: e.para === "coordenador" ? undefined : e.agente });
      continue;
    }
    if (e.autor === "coordenador") {
      blocos.push({ tipo: "fuseco", e, plano: separarPlano(e.texto).titulos });
      continue;
    }
    if (e.tipo === "sistema" && !abertos.has(e.agente)) {
      blocos.push({ tipo: "aviso", e });
      continue;
    }
    const b = cartao(e);
    b.fim = Math.max(b.fim, e.passo?.fim ?? e.quando);
    const ultima = b.partes.at(-1);
    if (e.detalhe) {
      if (ultima?.tipo === "passos") ultima.itens.push(e);
      else b.partes.push({ tipo: "passos", itens: [e] });
    } else b.partes.push({ tipo: e.tipo === "sistema" ? "aviso" : "texto", e });
  }
  return blocos;
}

/** A frase do passo (frases-passos.ts). Entradas antigas não têm passo: vale o texto delas. */
export function frase(e: EntradaLinha): ReturnType<typeof frasear> & { completo?: string } {
  const p = e.passo;
  if (p) return { ...frasear(p, p.estado !== "fazendo"), completo: p.alvo };
  const [nome, ...resto] = e.texto.split(" ");
  const alvo = resto.join(" ").split("\n")[0];
  return { texto: nome, alvo: e.arquivo?.split(/[\\/]/).pop() ?? alvo, codigo: true, completo: alvo };
}

/** Os números do cartão: passos, arquivos mudados e o passo em andamento. */
export function contar(partes: Parte[]) {
  const passos = partes.flatMap((p) => (p.tipo === "passos" ? p.itens : []));
  const mudados = passos.filter((e) => e.passo && ["editar", "criar"].includes(e.passo.acao) && e.passo.estado !== "erro");
  return {
    passos: passos.length,
    arquivos: new Set(mudados.map((e) => e.passo!.alvo ?? e.arquivo)).size,
    mais: mudados.reduce((n, e) => n + (e.passo!.mais ?? 0), 0),
    menos: mudados.reduce((n, e) => n + (e.passo!.menos ?? 0), 0),
    atual: passos.filter((e) => e.passo?.estado === "fazendo").at(-1),
  };
}

export function duracao(ms: number): string {
  const s = Math.max(0, Math.round(ms / 1000));
  if (s < 60) return `${s} s`;
  const m = Math.floor(s / 60);
  return m < 60 ? `${m} min${s % 60 ? ` ${s % 60} s` : ""}` : `${Math.floor(m / 60)} h ${m % 60} min`;
}
