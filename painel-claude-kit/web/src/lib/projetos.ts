import type { ProjetoResumo, Status } from "../../../src/tipos";

export const GRUPOS: { titulo: string; status: Status[] }[] = [
  { titulo: "Precisa de você", status: ["aguardando_permissao", "erro"] },
  { titulo: "Em andamento", status: ["trabalhando"] },
  { titulo: "Concluídos e pausados", status: ["pronto", "em_espera", "pausado_limite", "parado"] },
];

/** Projetos na ordem exibida: grupo, depois prioridade (menor primeiro). */
export function ordenar(projetos: ProjetoResumo[]) {
  const grupo = (p: ProjetoResumo) => GRUPOS.findIndex((g) => g.status.includes(p.status));
  return [...projetos].sort((a, b) => grupo(a) - grupo(b) || a.prioridade - b.prioridade);
}

export const hora = (ms: number) =>
  new Date(ms).toLocaleTimeString("pt-BR", { hour: "2-digit", minute: "2-digit" });

export function tempoRelativo(ms: number, agora: number) {
  const min = Math.floor((agora - ms) / 60000);
  if (min < 1) return "agora";
  if (min < 60) return `${min} min`;
  const h = Math.floor(min / 60);
  return h < 24 ? `${h} h` : `${Math.floor(h / 24)} d`;
}

export const ocupado = (p: ProjetoResumo) => p.status === "trabalhando" || p.status === "aguardando_permissao";
