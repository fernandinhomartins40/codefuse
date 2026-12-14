import type { AgenteResumo, ProjetoResumo, Provedor, Status } from "../../../src/tipos";
import { NOME_PROVEDOR, PROVEDORES } from "../../../src/motores/contrato";

export { NOME_PROVEDOR, PROVEDORES };

/** Grupo das contas na tela de Contas: a conta é da empresa, a IA é o motor. */
export const GRUPO_CONTA: Record<Provedor, string> = { claude: "Claude", codex: "ChatGPT / Codex", antigravity: "Google / Antigravity" };
export const ENTRAR_COM: Record<Provedor, string> = { claude: "Entrar com Claude", codex: "Entrar com ChatGPT", antigravity: "Entrar com Google" };
/** Nome da conta criada sem o usuário digitar. */
export const CONTA_PADRAO: Record<Provedor, string> = { claude: "Pessoal", codex: "ChatGPT", antigravity: "Google" };
/** Pasta padrão, só para mostrar; quem cria é o motor no servidor. */
export const PASTA_PADRAO: Record<Provedor, string> = {
  claude: "%USERPROFILE%\\.claude-<nome>",
  codex: "%USERPROFILE%\\.codex-<nome>",
  antigravity: "%USERPROFILE%\\.antigravity-<nome>",
};
/** Formato da chave de API; o servidor confere de novo (src/chaves.ts). */
export const CHAVE_API: Record<Provedor, { dono: string; exemplo: string }> = {
  claude: { dono: "Anthropic", exemplo: "sk-ant-..." },
  codex: { dono: "OpenAI", exemplo: "sk-..." },
  antigravity: { dono: "Gemini", exemplo: "AIza..." },
};

export const rotaAgente = (projetoId: string, provedor: Provedor) => `/projetos/${projetoId}/agentes/${provedor}`;

/** A aba escolhida, se o agente ainda existe; senão o principal. */
export const agenteAberto = (p: ProjetoResumo, aba?: Provedor) => p.agentes.find((a) => a.provedor === aba) ?? p.agentes[0];

/** O pedido que Enter e Esc respondem: o da aba aberta; senão o primeiro do projeto. */
export function primeiroPedido(p: ProjetoResumo, aba?: Provedor) {
  const aberto = agenteAberto(p, aba);
  const a = aberto?.permissoes.length ? aberto : p.agentes.find((x) => x.permissoes.length);
  return a && { provedor: a.provedor, pedido: a.permissoes[0] };
}

const minuscula = (t: string) => t.charAt(0).toLowerCase() + t.slice(1);

/** Linha da lista: "Codex: quer rodar npm test · Claude: pronto". Quem precisa de você vem primeiro, antes do corte. */
export function atividadeDaLista(p: ProjetoResumo) {
  const peso = (a: AgenteResumo) => (a.permissoes.length ? 0 : a.status === "erro" ? 1 : 2);
  return [...p.agentes]
    .sort((a, b) => peso(a) - peso(b))
    .filter((a) => a.atividade)
    .map((a) => `${NOME_PROVEDOR[a.provedor]}: ${minuscula(a.atividade)}`)
    .join(" · ");
}

/** Linha da lista com a equipe: "Claude e Codex trabalhando"; sem ninguém trabalhando, a atividade de cada IA. */
export function quemTrabalha(p: ProjetoResumo) {
  const nomes = p.agentes.filter((a) => a.status === "trabalhando").map((a) => NOME_PROVEDOR[a.provedor]);
  if (!nomes.length) return atividadeDaLista(p);
  const juntos = nomes.length === 1 ? nomes[0] : `${nomes.slice(0, -1).join(", ")} e ${nomes.at(-1)}`;
  return `${juntos} trabalhando`;
}

/** Agentes trabalhando agora na mesma pasta: acontece sem cópia isolada (isolar desligado ou pasta sem git). */
export function naMesmaPasta(p: ProjetoResumo) {
  const ativos = p.agentes.filter(agenteOcupado);
  return ativos.filter((a) => ativos.some((b) => b !== a && b.pasta.toLowerCase() === a.pasta.toLowerCase()));
}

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

export const agenteOcupado = (a: { status: Status }) => a.status === "trabalhando" || a.status === "aguardando_permissao";
/** Pelos agentes: o status do projeto pode ser "pausado" com outro agente trabalhando. */
export const ocupado = (p: ProjetoResumo) => p.agentes.some(agenteOcupado);

/** "e-mail · Plano" da conta, como o programa da IA diz; Antigravity sem e-mail vira "Conta Google". "" sem dado. */
export function quemEhConta(c?: { provedor: Provedor; email?: string; plano?: string }): string {
  if (!c) return "";
  const plano = c.plano ? c.plano[0].toUpperCase() + c.plano.slice(1) : "";
  const partes = [c.email ?? (c.provedor === "antigravity" ? "Conta Google" : ""), plano].filter(Boolean);
  return partes.join(" · ");
}

/** "Empresa · nome@empresa.com · Max", ou só o nome sem dado. */
export const contaCompleta = (c: { nome: string; provedor: Provedor; email?: string; plano?: string }) => [c.nome, quemEhConta(c)].filter(Boolean).join(" · ");

/** Gasto em US$ e tokens, como "US$ 0,42 · 18 mil tokens"; só o que veio. */
export function gastoEmTexto(g?: { tokens?: number; usd?: number }): string {
  if (!g) return "";
  const usd = g.usd ? `US$ ${g.usd.toLocaleString("pt-BR", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}` : "";
  const n = g.tokens ?? 0;
  const tk = !n ? "" : n >= 1e6 ? `${(n / 1e6).toLocaleString("pt-BR", { maximumFractionDigits: 1 })} mi tokens` : n >= 1000 ? `${Math.round(n / 1000)} mil tokens` : `${n} tokens`;
  return [usd, tk].filter(Boolean).join(" · ");
}
