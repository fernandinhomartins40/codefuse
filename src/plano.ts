// Plano de tarefas por projeto, em data/plano.json (projeto -> tarefas). Lido e gravado a cada mudança, com gravação
// atômica: as rotas são síncronas no mesmo processo, então duas mudanças nunca se misturam.
import { randomUUID } from "node:crypto";
import { join } from "node:path";
import { DADOS, gravarAtomico, lerJsonDeDados } from "./config.js";
import { NOME_PROVEDOR, PROVEDORES, type Provedor } from "./motores/contrato.js";
import type { EstadoJuncao, EstadoTarefa, ResultadoPortao, Tarefa } from "./tipos.js";

export const ESTADOS_TAREFA: EstadoTarefa[] = ["falta", "fazendo", "feito", "bloqueado"];

const ARQUIVO = () => join(DADOS, "data", "plano.json");
const MAX_TITULO = 200;
const MAX_MOTIVO = 500;

/** Erro de pedido: vira { erro } com o status na rota. */
export class ErroPlano extends Error {
  constructor(
    public status: number,
    mensagem: string,
  ) {
    super(mensagem);
  }
}

function lerTodos(): Record<string, Tarefa[]> {
  const bruto = lerJsonDeDados(ARQUIVO());
  const saida: Record<string, Tarefa[]> = {};
  if (!bruto || typeof bruto !== "object") return saida;
  for (const [id, l] of Object.entries(bruto)) if (Array.isArray(l)) saida[id] = l;
  return saida;
}

/** Lança se o disco falhar: o pedido responde erro em vez de fingir que guardou. */
function gravarProjeto(projetoId: string, tarefas: Tarefa[]): void {
  const todos = lerTodos();
  if (tarefas.length) todos[projetoId] = tarefas;
  else delete todos[projetoId];
  gravarAtomico(ARQUIVO(), JSON.stringify(todos, null, 2));
}

export const listarTarefas = (projetoId: string): Tarefa[] => lerTodos()[projetoId] ?? [];

/** Campos aceitos do corpo do pedido; `parcial` deixa de fora o que não veio (edição). */
function validar(corpo: Record<string, unknown>, parcial: boolean): Partial<Tarefa> {
  const saida: Partial<Tarefa> = {};
  if (!parcial || corpo.titulo !== undefined) {
    const t = typeof corpo.titulo === "string" ? corpo.titulo.trim() : "";
    if (!t) throw new ErroPlano(400, "Informe o título da tarefa.");
    if (t.length > MAX_TITULO) throw new ErroPlano(400, `Título com mais de ${MAX_TITULO} letras.`);
    saida.titulo = t;
  }
  if (corpo.estado !== undefined) {
    if (!ESTADOS_TAREFA.includes(corpo.estado as EstadoTarefa)) throw new ErroPlano(400, "Estado inválido. Use falta, fazendo, feito ou bloqueado.");
    saida.estado = corpo.estado as EstadoTarefa;
  }
  if (corpo.provedor !== undefined) {
    if (corpo.provedor !== null && !PROVEDORES.includes(corpo.provedor as Provedor)) throw new ErroPlano(400, "IA inválida.");
    saida.provedor = (corpo.provedor as Provedor | null) ?? undefined;
  }
  if (corpo.motivo !== undefined) {
    if (corpo.motivo !== null && typeof corpo.motivo !== "string") throw new ErroPlano(400, "Motivo deve ser texto.");
    const m = (corpo.motivo ?? "").trim();
    if (m.length > MAX_MOTIVO) throw new ErroPlano(400, `Motivo com mais de ${MAX_MOTIVO} letras.`);
    saida.motivo = m || undefined;
  }
  if (corpo.resultado !== undefined) {
    const r = typeof corpo.resultado === "string" ? corpo.resultado.trim().slice(0, MAX_MOTIVO) : "";
    saida.resultado = r || undefined;
  }
  for (const [campo, max] of [["plano", 80], ["pedido", 300], ["instrucao", 4000]] as const) if (typeof corpo[campo] === "string") saida[campo] = corpo[campo].trim().slice(0, max) || undefined;
  if (Array.isArray(corpo.depende)) saida.depende = corpo.depende.filter((x): x is string => typeof x === "string").slice(0, 20);
  validarOrquestra(corpo, saida);
  return saida;
}

const MAX_TEXTO = 1000;
const MAX_CAMINHOS = 30;
const ESTADOS_JUNCAO: EstadoJuncao["estado"][] = ["pendente", "juntada", "conflito", "enviada"];
const corta = (v: unknown, max: number) => (typeof v === "string" ? v.trim().slice(0, max) || undefined : undefined);
const numero = (v: unknown) => (typeof v === "number" && Number.isFinite(v) && v >= 0 ? v : undefined);
const caminhos = (v: unknown) => {
  const l = Array.isArray(v) ? v.map((x) => corta(x, 300)).filter((x): x is string => !!x).slice(0, MAX_CAMINHOS) : [];
  return l.length ? l : undefined;
};

/** Campos do orquestrador novo: texto cortado no limite, lixo vira ausente; null tira o campo (como o motivo). */
function validarOrquestra(corpo: Record<string, unknown>, saida: Partial<Tarefa>): void {
  for (const campo of ["objetivo", "criterio", "verificacao", "decisao"] as const) if (corpo[campo] !== undefined) saida[campo] = corta(corpo[campo], MAX_TEXTO);
  for (const campo of ["area", "naoTocar"] as const) if (corpo[campo] !== undefined) saida[campo] = caminhos(corpo[campo]);
  if (corpo.portao !== undefined) {
    const p = corpo.portao as Partial<ResultadoPortao> | null;
    const etapas = Array.isArray(p?.etapas)
      ? p.etapas.slice(0, 20).flatMap((e) => {
          const nome = corta(e?.nome, 80);
          if (!nome || typeof e.ok !== "boolean") return [];
          const erro = corta(e.erro, 500);
          const saidaEtapa = corta(e.saida, 4000);
          return [{ nome, ok: e.ok, ms: numero(e.ms) ?? 0, ...(erro && { erro }), ...(saidaEtapa && { saida: saidaEtapa }) }];
        })
      : [];
    saida.portao = etapas.length ? { etapas, quando: numero(p?.quando) ?? Date.now() } : undefined;
  }
  if (corpo.juncao !== undefined) {
    const j = corpo.juncao as Partial<EstadoJuncao> | null;
    if (j !== null && !ESTADOS_JUNCAO.includes(j?.estado as EstadoJuncao["estado"])) throw new ErroPlano(400, "Junção inválida. Use pendente, juntada, conflito ou enviada.");
    const commit = corta(j?.commit, 80);
    const ramo = corta(j?.ramo, 200);
    saida.juncao = j ? { estado: j.estado!, ...(commit && { commit }), ...(ramo && { ramo }) } : undefined;
  }
  if (corpo.custo !== undefined) {
    const c = corpo.custo as { tokens?: unknown; usd?: unknown } | null;
    const tokens = numero(c?.tokens);
    const usd = numero(c?.usd);
    saida.custo = tokens !== undefined || usd !== undefined ? { ...(tokens !== undefined && { tokens }), ...(usd !== undefined && { usd }) } : undefined;
  }
}

/** O motivo só existe em tarefa bloqueada; campos vazios saem do JSON. */
function limpar(t: Tarefa): Tarefa {
  const { provedor, motivo, resultado, ...resto } = t;
  return { ...resto, ...(provedor && { provedor }), ...(t.estado === "bloqueado" && motivo && { motivo }), ...(resultado && { resultado }) };
}

export function criarTarefa(projetoId: string, corpo: Record<string, unknown>): Tarefa {
  const agora = Date.now();
  const t = limpar({ id: randomUUID(), estado: "falta", criadaEm: agora, atualizadaEm: agora, ...validar(corpo, false) } as Tarefa);
  gravarProjeto(projetoId, [...listarTarefas(projetoId), t]);
  return t;
}

export function editarTarefa(projetoId: string, tarefaId: string, corpo: Record<string, unknown>): Tarefa {
  const tarefas = listarTarefas(projetoId);
  const i = tarefas.findIndex((t) => t.id === tarefaId);
  if (i < 0) throw new ErroPlano(404, "Tarefa não encontrada.");
  const mudanca = validar(corpo, true);
  // provedor e motivo vindos como null limpam o campo: o spread com undefined sobrescreve.
  tarefas[i] = limpar({ ...tarefas[i], ...mudanca, atualizadaEm: Date.now() });
  gravarProjeto(projetoId, tarefas);
  return tarefas[i];
}

export function apagarTarefa(projetoId: string, tarefaId: string): void {
  const tarefas = listarTarefas(projetoId);
  const resto = tarefas.filter((t) => t.id !== tarefaId);
  if (resto.length === tarefas.length) throw new ErroPlano(404, "Tarefa não encontrada.");
  gravarProjeto(projetoId, resto);
}

/** Projeto removido do painel: o plano sai junto, para um projeto novo com o mesmo id não herdá-lo. */
export function apagarPlano(projetoId: string): void {
  if (projetoId in lerTodos()) gravarProjeto(projetoId, []);
}

/** "Onde parei": texto montado das tarefas, sem IA. O coordenador (A8) pode trocar por um resumo melhor. */
export function ondeParei(tarefas: Tarefa[]): string {
  if (!tarefas.length) return "Nenhuma tarefa no plano.";
  const nome = (t: Tarefa) => (t.provedor ? `${t.titulo} (${NOME_PROVEDOR[t.provedor]})` : t.titulo);
  const de = (e: EstadoTarefa) => tarefas.filter((t) => t.estado === e);
  const lista = (ts: Tarefa[], max = 3) => ts.slice(0, max).map(nome).join("; ") + (ts.length > max ? ` e mais ${ts.length - max}` : "");
  const partes: string[] = [];
  const fazendo = de("fazendo");
  const falta = de("falta");
  const bloqueado = de("bloqueado");
  if (fazendo.length) partes.push(`Fazendo: ${lista(fazendo)}.`);
  if (falta.length) partes.push(`Falta: ${lista(falta)}.`);
  if (bloqueado.length) partes.push(`Bloqueado: ${bloqueado.map((t) => nome(t) + (t.motivo ? `, ${t.motivo}` : "")).join("; ")}.`);
  if (!partes.length) return `Tudo feito: ${tarefas.length === 1 ? "1 tarefa" : `${tarefas.length} tarefas`}.`;
  return partes.join(" ");
}
