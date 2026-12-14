// Custo por tarefa e plano (data/economia.json) e pedidos que aproveitam o cache do modelo (contrato em contratos.ts).
// Um registro por turno, só dos últimos 90 dias: o arquivo não cresce sem fim.
import { execFile } from "node:child_process";
import { join } from "node:path";
import { promisify } from "node:util";
import { DADOS, gravarAtomico, lerJsonDeDados } from "../config.js";
import type { UsoTurno } from "../motores/contrato.js";
import type { Economia, UsoIa } from "./contratos.js";

const ARQUIVO = () => join(DADOS, "data", "economia.json");
const DIAS = 90;
const MAX_REGISTROS = 50_000; // teto de segurança além dos 90 dias

/** Uma linha de data/economia.json. em = epoch ms. */
export interface RegistroUso extends UsoIa, UsoTurno {
  em: number;
}

export interface Gasto {
  tokens: number;
  usd: number;
  cache?: number; // 0 a 1: parte da entrada que veio do cache; só quando a IA informou a entrada
}

type Filtro = { projetoId: string; plano?: string; tarefaId?: string };

function lerRegistros(): RegistroUso[] {
  const bruto = lerJsonDeDados(ARQUIVO()) as { registros?: unknown } | undefined;
  return Array.isArray(bruto?.registros) ? (bruto.registros as RegistroUso[]) : [];
}

function somar(lista: RegistroUso[]): Gasto {
  let tokens = 0, usd = 0, entrada = 0, cache = 0;
  for (const r of lista) {
    tokens += r.tokens ?? 0;
    usd += r.usd ?? 0;
    entrada += r.tokensEntrada ?? 0;
    cache += r.tokensCache ?? 0;
  }
  return { tokens, usd, ...(entrada > 0 && { cache: cache / entrada }) };
}

const doFiltro = (f: Filtro) =>
  lerRegistros().filter((r) => r.projetoId === f.projetoId && (!f.plano || r.plano === f.plano) && (!f.tarefaId || r.tarefaId === f.tarefaId));

/** Gasto do projeto (ou do plano) e por tarefa; turnos sem tarefa ficam só no total. */
export function gastoDoProjeto(projetoId: string, plano?: string): { total: Gasto; tarefas: ({ tarefaId: string } & Gasto)[] } {
  const lista = doFiltro({ projetoId, plano });
  const porTarefa = new Map<string, RegistroUso[]>();
  for (const r of lista) if (r.tarefaId) porTarefa.set(r.tarefaId, [...(porTarefa.get(r.tarefaId) ?? []), r]);
  return { total: somar(lista), tarefas: [...porTarefa].map(([tarefaId, l]) => ({ tarefaId, ...somar(l) })) };
}

export const economia: Economia & { registrar(uso: UsoIa & UsoTurno): void; total(f: Filtro): Gasto } = {
  /** Nunca lança: falha no disco só deixa o turno fora da conta. */
  registrar(uso: UsoIa & UsoTurno) {
    try {
      const tokens = uso.tokens ?? (uso.tokensEntrada ?? 0) + (uso.tokensSaida ?? 0);
      const corte = Date.now() - DIAS * 86_400_000;
      const registros = lerRegistros().filter((r) => r.em >= corte);
      registros.push({ ...uso, tokens, em: Date.now() });
      gravarAtomico(ARQUIVO(), JSON.stringify({ registros: registros.slice(-MAX_REGISTROS) }));
    } catch (e) {
      console.error(`Falha ao gravar data/economia.json: ${(e as Error).message}`);
    }
  },
  total: (f) => somar(doFiltro(f)),
  // O fixo vai igual byte a byte em todo pedido do projeto (sem data, id ou contador): é a parte que o cache reaproveita.
  montarPedido: (fixo, variavel) => `${fixo}\n\n${variavel}`,
};

const LIMITE_RELATO = 3000;
const LIMITE_LINHAS_STAT = 40;
const LIMITE_ARQUIVOS = 100;

const cortarLinhas = (texto: string, max: number) => {
  const l = texto.split("\n").filter(Boolean);
  return (l.length > max ? [...l.slice(0, max), `... e mais ${l.length - max}`] : l).join("\n");
};

/** Passagem entre tarefas: só o relato da anterior e o que mudou, nunca a conversa. Tudo com limite de tamanho. */
export function montarPassagem(relato: string, diffStat: string, arquivos: string[]): string {
  const r = relato.trim();
  return [
    "Relato da tarefa anterior:",
    r.length > LIMITE_RELATO ? `${r.slice(0, LIMITE_RELATO)}...` : r || "(sem relato)",
    "",
    "Resumo do que mudou (git diff --stat):",
    cortarLinhas(diffStat, LIMITE_LINHAS_STAT) || "(nada)",
    "",
    "Arquivos alterados:",
    cortarLinhas(arquivos.join("\n"), LIMITE_ARQUIVOS) || "(nenhum)",
  ].join("\n");
}

/** A passagem lida do git da pasta, comparando com `base` (padrão: o último commit). Sem git, sai só o relato. */
export async function passagemDaPasta(pasta: string, relato: string, base = "HEAD"): Promise<string> {
  const git = (args: string[]) =>
    promisify(execFile)("git", args, { cwd: pasta, windowsHide: true, maxBuffer: 4 * 1024 * 1024 }).then((r) => r.stdout, () => "");
  const [stat, nomes] = await Promise.all([git(["diff", "--stat", base]), git(["diff", "--name-only", base])]);
  return montarPassagem(relato, stat, nomes.split("\n").filter(Boolean));
}
