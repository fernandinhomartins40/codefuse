// Supervisor das sessões e das tarefas (contrato em contratos.ts). Só observa e avisa: quem age é o coordenador, com as
// funções prontas daqui (retomar, interromperComResumo, travou/decidirCaminhoSeguro). Nunca troca de conta.
import type { Provedor } from "../motores/contrato.js";
import { listarTarefas } from "../plano.js";
import type { ProjetoSessoes, Sessao } from "../sessoes.js";
import type { EntradaLog, Tarefa } from "../tipos.js";
import type { EventoSupervisor, Supervisor } from "./contratos.js";

export const TEXTO_RETOMAR = "Continue de onde parou; se travou, diga o que falta.";
export const TEXTO_RESUMO = "Pare aqui. Diga em poucas linhas o que já fez e o que falta.";

const MIN = 60_000;

export interface OpcoesSupervisor {
  agora?: () => number;
  /** Repete fn a cada ms e devolve a função que cancela. O padrão não segura o processo (unref). */
  repetir?: (fn: () => void, ms: number) => () => void;
  tarefas?: (projetoId: string) => Tarefa[];
  paradaMs?: number; // sessão "trabalhando" sem registro nem parcial
  tarefaMs?: number; // tempo máximo de uma tarefa na sessão
  orfaMs?: number; // tarefa "fazendo" sem a IA trabalhando nela
  intervaloMs?: number;
}

const repetirPadrao = (fn: () => void, ms: number) => {
  const t = setInterval(fn, ms);
  t.unref();
  return () => clearInterval(t);
};

/**
 * Mensagens reais dos motores quando o processo ou uma ferramenta cai no meio do turno:
 * Claude (SDK): "Claude Code process exited with code", "... terminated by signal", "Claude Code process error",
 * "Connection closed" (MCP); Codex: "O Codex fechou antes de terminar o turno.", "Codex saiu.", "Codex sem resposta.";
 * Antigravity (ACP): "O agente encerrou (código N).", "O agente já encerrou."; e a IA dizendo que as ferramentas caíram.
 */
const CAIU = [
  /Claude Code process (exited|terminated|error)/i,
  /Connection closed/i,
  /o Codex fechou|Codex saiu|Codex sem resposta/i,
  /O agente (já )?encerrou/i,
  /ECONNRESET|EPIPE|socket hang up/i,
  /ferramentas? (ca[ií]ram|caiu)/i,
];

export const ferramentaCaiu = (texto: string): boolean => CAIU.some((r) => r.test(texto));

/** Para o turno travado (se houver) e manda o texto à MESMA sessão; a fila segue quando o turno fechar. */
function pararEPedir(s: Sessao, texto: string): Promise<void> {
  if (s.ocupado) s.parar();
  return s.enviar(texto, "coordenador");
}

/** Para "parada" e "caiu": a mesma IA continua de onde parou. */
export const retomar = (s: Sessao) => pararEPedir(s, TEXTO_RETOMAR);
/** Para "estourou": interrompe e pede o resumo do que fez e do que falta. */
export const interromperComResumo = (s: Sessao) => pararEPedir(s, TEXTO_RESUMO);

// ---------- Política "decide e segue" ----------

export type AcaoSegura = "pular_opcional" | "feita_com_ressalva" | "chamar_dono";
export interface DecisaoSegura {
  acao: AcaoSegura;
  texto: string; // vai para Tarefa.decisao
}
export interface HistoricoTravada {
  tentativas: number;
  erro?: string;
  tarefas: Tarefa[]; // o plano inteiro, para ver quem depende desta e o que ainda pode andar
}

const semAcento = (s: string) => s.normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase();
const SENSIVEL = /pagamento|pagar|payment|checkout|stripe|cobranc|fatura|billing|login|auth|senha|password|credencia|token|segredo|secret|\.env|dados|database|banco de dados|migra|sql|schema|deploy|producao|release|publica/;
const OPCIONAL = /revis|review|teste extra|testes extras|mais testes|cobertura|opcional|polimento|cosmetic|documenta|readme|comentario|lint/;

/** Ids das tarefas que dependem desta, direta ou indiretamente. */
function dependentes(id: string, tarefas: Tarefa[]): Set<string> {
  const achadas = new Set<string>();
  for (let mudou = true; mudou; ) {
    mudou = false;
    for (const t of tarefas)
      if (!achadas.has(t.id) && t.depende?.some((d) => d === id || achadas.has(d))) {
        achadas.add(t.id);
        mudou = true;
      }
  }
  return achadas;
}

/**
 * Esgotadas as tentativas e a outra IA, escolhe o caminho mais seguro. Critérios, nesta ordem:
 * 1. Área sensível (pagamento, login, dados, deploy, segredos: no título, objetivo, critério ou área): nunca é pulada,
 *    chama o dono.
 * 2. Revisão, teste extra, documentação, lint, polimento (no título): marca como feita com ressalva (as que dependem seguem).
 * 3. Outras tarefas dependem desta: chama o dono só se nada mais do plano pode andar; senão pula, as dependentes
 *    esperam e o resto segue.
 * 4. O resto: pula e mantém o comportamento atual (não mexer é o mais seguro).
 * Como o coordenador aplica: pular_opcional -> "bloqueado" com a decisão, segue o plano; feita_com_ressalva -> "feito"
 * com a decisão; chamar_dono -> "bloqueado" e avisa o dono.
 */
export function decidirCaminhoSeguro(tarefa: Tarefa, h: HistoricoTravada): DecisaoSegura {
  const vezes = `${h.tentativas} ${h.tentativas === 1 ? "tentativa" : "tentativas"}`;
  const porque = h.erro ? ` Último erro: ${h.erro}.` : "";
  const texto = semAcento([tarefa.titulo, tarefa.objetivo, tarefa.criterio, ...(tarefa.area ?? [])].filter(Boolean).join(" "));
  if (SENSIVEL.test(texto)) return { acao: "chamar_dono", texto: `Travou depois de ${vezes} e mexe em área sensível; não pulei. Preciso do dono.${porque}` };
  // Opcional só pelo título: critério e objetivo citam "comentário", "lint" ou "revisar" em tarefa de código de verdade.
  if (OPCIONAL.test(semAcento(tarefa.titulo)))
    return { acao: "feita_com_ressalva", texto: `Travou depois de ${vezes}. É revisão ou extra: marquei como feita com ressalva, sem essa parte.${porque}` };
  const presas = dependentes(tarefa.id, h.tarefas);
  if (presas.size) {
    const andam = h.tarefas.some((t) => t.id !== tarefa.id && !presas.has(t.id) && (t.estado === "falta" || t.estado === "fazendo"));
    if (!andam) {
      const quantas = presas.size === 1 ? "1 tarefa depende" : `${presas.size} tarefas dependem`;
      return { acao: "chamar_dono", texto: `Travou depois de ${vezes}; ${quantas} dela e nada mais anda. Preciso do dono.${porque}` };
    }
    return { acao: "pular_opcional", texto: `Travou depois de ${vezes}. Mantive o comportamento atual; as que dependem dela esperam e o resto do plano segue.${porque}` };
  }
  return { acao: "pular_opcional", texto: `Travou depois de ${vezes}. Pulei esta parte e mantive o comportamento atual.${porque}` };
}

// ---------- Vigia ----------

export interface SupervisorVigia extends Supervisor {
  /** Confere tudo agora (o intervalo chama sozinho; nos testes, chamado à mão). */
  verificar(): void;
  /** O coordenador esgotou as tentativas: decide, avisa "travada" e "decisao" e devolve a decisão. */
  travou(projetoId: string, tarefa: Tarefa, h: HistoricoTravada): DecisaoSegura;
}

export function criarSupervisor(o: OpcoesSupervisor = {}): SupervisorVigia {
  const agora = o.agora ?? Date.now;
  const repetir = o.repetir ?? repetirPadrao;
  const tarefas = o.tarefas ?? listarTarefas;
  const paradaMs = o.paradaMs ?? 10 * MIN;
  const tarefaMs = o.tarefaMs ?? 45 * MIN;
  const orfaMs = o.orfaMs ?? 15 * MIN;
  const ouvintes = new Set<(e: EventoSupervisor) => void>();
  const emitir = (e: EventoSupervisor) => ouvintes.forEach((fn) => fn(e));
  const verificadores = new Set<() => void>();

  function vigiar(p: ProjetoSessoes): () => void {
    const id = p.projeto.id;
    const atividade = new Map<Sessao, number>(); // último registro ou parcial (ou começo do "trabalhando")
    const avisadaParada = new Set<Sessao>();
    const avisadoLimite = new Set<Sessao>();
    const ultimaOcupada = new Map<Provedor, number>();
    const inicio = new Map<string, number>(); // tarefa -> quando a IA começou nela
    const avisados = new Set<string>(); // "estourou:<tarefa>", "orfa:<tarefa>"
    const desligar: (() => void)[] = [];

    const ouvir = (s: Sessao) => {
      const mexeu = () => {
        atividade.set(s, agora());
        avisadaParada.delete(s);
      };
      const registro = (e: EntradaLog) => {
        mexeu();
        if ((e.tipo === "sistema" || e.tipo === "claude") && ferramentaCaiu(e.texto)) emitir({ tipo: "caiu", projetoId: id, provedor: s.provedor, texto: e.texto });
      };
      s.on("registro", registro);
      s.on("parcial", mexeu);
      s.on("passo", mexeu);
      desligar.push(() => {
        s.off("registro", registro);
        s.off("parcial", mexeu);
        s.off("passo", mexeu);
      });
    };
    p.agentes.forEach(ouvir);
    p.on("agente", ouvir);
    desligar.push(() => p.off("agente", ouvir));

    const verificar = () => {
      const t0 = agora();
      for (const s of p.agentes) {
        if (s.ocupado) ultimaOcupada.set(s.provedor, t0);
        if (s.status !== "pausado_limite") avisadoLimite.delete(s);
        if (s.status !== "trabalhando") atividade.delete(s);
        else if (!atividade.has(s)) atividade.set(s, t0); // começou a trabalhar desde a última olhada
        else if (t0 - atividade.get(s)! >= paradaMs && !avisadaParada.has(s)) {
          avisadaParada.add(s);
          emitir({ tipo: "parada", projetoId: id, provedor: s.provedor, desde: atividade.get(s)! });
        }
      }
      const fazendo = tarefas(id).filter((t) => t.estado === "fazendo");
      const ids = new Set(fazendo.map((t) => t.id));
      for (const k of inicio.keys()) if (!ids.has(k)) inicio.delete(k);
      for (const k of avisados) if (!ids.has(k.slice(k.indexOf(":") + 1))) avisados.delete(k);
      for (const t of fazendo) {
        const s = t.provedor ? p.agente(t.provedor) : undefined;
        if (s?.status === "pausado_limite") {
          if (!avisadoLimite.has(s)) {
            avisadoLimite.add(s);
            emitir({ tipo: "limite", projetoId: id, provedor: s.provedor, tarefaId: t.id });
          }
          continue;
        }
        if (s?.ocupado) {
          avisados.delete(`orfa:${t.id}`);
          const comecou = inicio.get(t.id) ?? t0;
          inicio.set(t.id, comecou);
          if (t0 - comecou >= tarefaMs && !avisados.has(`estourou:${t.id}`)) {
            avisados.add(`estourou:${t.id}`);
            emitir({ tipo: "estourou", projetoId: id, provedor: s.provedor, tarefaId: t.id, ms: t0 - comecou });
          }
          continue;
        }
        if (s?.status === "em_espera") continue; // segue sozinha quando a espera acabar
        // Ninguém nela: conta da última vez que a IA esteve ocupada ou da última mudança da tarefa (app fechado).
        const desde = Math.max(t.atualizadaEm, (t.provedor && ultimaOcupada.get(t.provedor)) || 0);
        if (t0 - desde >= orfaMs && !avisados.has(`orfa:${t.id}`)) {
          avisados.add(`orfa:${t.id}`);
          emitir({ tipo: "orfa", projetoId: id, tarefaId: t.id, provedor: t.provedor, desde });
        }
      }
    };
    verificadores.add(verificar);
    desligar.push(() => verificadores.delete(verificar));
    desligar.push(repetir(verificar, o.intervaloMs ?? MIN));
    return () => desligar.forEach((f) => f());
  }

  return {
    vigiar,
    aoEvento(fn) {
      ouvintes.add(fn);
      return () => ouvintes.delete(fn);
    },
    verificar: () => verificadores.forEach((v) => v()),
    travou(projetoId, tarefa, h) {
      const d = decidirCaminhoSeguro(tarefa, h);
      emitir({ tipo: "travada", projetoId, tarefaId: tarefa.id, tentativas: h.tentativas });
      emitir({ tipo: "decisao", projetoId, tarefaId: tarefa.id, texto: d.texto });
      return d;
    },
  };
}

export const supervisor: SupervisorVigia = criarSupervisor();
