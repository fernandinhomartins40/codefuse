// "Fuseco, relatório": resumo falado de todos os projetos, montado só com dados locais (plano, painel e consumo), sem IA.
// O coordenador pode chamar relatorio(...) no fim de cada plano; a hora do último relatório fica em data/relatorio.json.
import { join } from "node:path";
import { DADOS, gravarAtomico, lerJsonDeDados } from "../config.js";
import { NOME_PROVEDOR } from "../motores/contrato.js";
import { listarTarefas } from "../plano.js";
import type { ProjetoResumo, Tarefa } from "../tipos.js";
import { consumoIa } from "../voz/consumo.js";
import { porExtenso } from "../voz/normalizar.js";

export interface DadosRelatorio {
  projetos: ProjetoResumo[];
  tarefas: (projetoId: string) => Tarefa[];
  gastoHoje: number; // US$ de IA paga hoje (consumo.ts)
  desde?: number; // epoch ms do último relatório; sem ele, não há "o que mudou"
}

const junta = (n: string[]) => (n.length < 2 ? (n[0] ?? "") : `${n.slice(0, -1).join(", ")} e ${n.at(-1)}`);
// Números já por extenso e no feminino ("duas tarefas"): o normalizador leria "1 de 3" como "um de três".
const num = (n: number) => porExtenso(n, "f");
const plural = (n: number, um: string, varios: string) => `${num(n)} ${n === 1 ? um : varios}`;
const semPonto = (t: string) => t.trim().replace(/[.\s]+$/, "");
const MAX_PROJETOS = 4; // falado: mais que isso cansa

function gasto(usd: number): string {
  if (usd < 0.005) return "Hoje não houve gasto com IA paga.";
  const centavos = Math.round(usd * 100);
  const [d, c] = [Math.floor(centavos / 100), centavos % 100];
  const ds = d ? `${porExtenso(d)} ${d === 1 ? "dólar" : "dólares"}` : "";
  const cs = c ? `${porExtenso(c)} ${c === 1 ? "centavo" : "centavos"}${d ? "" : " de dólar"}` : "";
  return `Hoje a IA paga custou ${[ds, cs].filter(Boolean).join(" e ")}.`;
}

/** O texto do relatório, em frases curtas prontas para falar (sem markdown). Pura: não lê nem grava nada. */
export function montarRelatorio(d: DadosRelatorio): string {
  const frases: string[] = [];
  const porProjeto = d.projetos.map((p) => ({ p, t: d.tarefas(p.id) }));

  if (d.desde !== undefined) {
    const mudou = porProjeto.flatMap((x) => x.t).filter((t) => t.atualizadaEm > d.desde!);
    const feitas = mudou.filter((t) => t.estado === "feito").length;
    const travadas = mudou.filter((t) => t.estado === "bloqueado").length;
    const partes = [feitas && `${plural(feitas, "tarefa ficou pronta", "tarefas ficaram prontas")}`, travadas && `${plural(travadas, "travou", "travaram")}`].filter(Boolean);
    frases.push(partes.length ? `Desde o último relatório, ${junta(partes as string[])}.` : "Nada mudou nos planos desde o último relatório.");
  }

  const comPlano = porProjeto.filter((x) => x.t.length);
  for (const { p, t } of comPlano.slice(0, MAX_PROJETOS)) {
    const feitas = t.filter((x) => x.estado === "feito").length;
    const fazendo = t.filter((x) => x.estado === "fazendo").length;
    const travadas = t.filter((x) => x.estado === "bloqueado");
    let f = feitas === t.length ? `No ${p.nome}, tudo feito.` : `No ${p.nome}, ${feitas ? `${num(feitas)} de ${plural(t.length, "tarefa feita", "tarefas feitas")}` : `${plural(t.length, "tarefa", "tarefas")}, nenhuma feita ainda`}${fazendo ? `, ${num(fazendo)} em andamento` : ""}.`;
    if (travadas.length) f += ` Travou: ${travadas.slice(0, 2).map((x) => semPonto(x.titulo) + (x.motivo ? `, ${semPonto(x.motivo)}` : "")).join("; ")}.`;
    frases.push(f);
  }
  if (comPlano.length > MAX_PROJETOS) frases.push(`Há planos em mais ${plural(comPlano.length - MAX_PROJETOS, "projeto", "projetos")}.`);

  const trabalhando = d.projetos.flatMap((p) => p.agentes.filter((a) => a.status === "trabalhando").map((a) => `${NOME_PROVEDOR[a.provedor]} no ${p.nome}`));
  frases.push(trabalhando.length ? `Trabalhando agora: ${junta(trabalhando)}.` : "Nenhuma IA trabalhando agora.");
  const esperam = d.projetos.filter((p) => p.permissoes.length || p.status === "aguardando_permissao").map((p) => p.nome);
  if (esperam.length) frases.push(`${junta(esperam)} ${esperam.length > 1 ? "esperam" : "espera"} você.`);

  frases.push(gasto(d.gastoHoje));
  if (!d.projetos.length) return `Nenhum projeto no painel. ${gasto(d.gastoHoje)}`;
  return frases.join(" ");
}

const ARQUIVO = () => join(DADOS, "data", "relatorio.json");

/** Relatório de todos os projetos com os dados do app; marca a hora para o próximo dizer o que mudou. */
export function relatorio(projetos: ProjetoResumo[], agora = Date.now()): string {
  const lido = lerJsonDeDados(ARQUIVO()) as { quando?: unknown } | undefined;
  const desde = typeof lido?.quando === "number" ? lido.quando : undefined;
  const texto = montarRelatorio({ projetos, tarefas: listarTarefas, gastoHoje: consumoIa().gasto(1), desde });
  try {
    gravarAtomico(ARQUIVO(), JSON.stringify({ quando: agora }));
  } catch (e) {
    console.error(`[fuseco] relatório: ${(e as Error).message}`);
  }
  return texto;
}
