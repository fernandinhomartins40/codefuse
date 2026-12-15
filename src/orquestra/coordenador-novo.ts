// Coordenador novo (orquestrador profissional), ligado SÓ nos projetos com Projeto.orquestradorNovo. Com a chave
// desligada, src/coordenador.ts segue igual e este arquivo nem é chamado (o coordenador atual delega para cá).
//
// Fluxo: o Claude planeja SÓ LENDO (mapa do projeto + plano vivo + pedido) e devolve ações sobre o plano vivo (um por
// projeto: pedido novo muda o plano, não cria outro); tarefas com áreas cruzadas viram sequência; o plano começa sozinho,
// uma tarefa por IA; no fim de cada turno o próprio Fuseco roda o portão rápido na pasta da IA e só o que passa vale; o
// trabalho verde é juntado no ramo do plano; vermelho volta à mesma IA com o erro exato (2 vezes), depois a outra IA,
// depois o supervisor decide e segue. No fim, portão completo no ramo de integração, push na main (pushAutomatico),
// mapa atualizado e resumo ao dono. Nunca troca de conta: no limite a tarefa passa para OUTRA IA, nunca outra conta.
//
// Tarefas antigas abertas (de planos anteriores, sem plano vivo) não ganham estado novo: viram "bloqueado" com o motivo
// "Arquivada: plano antigo". É o caminho mais seguro: o tipo EstadoTarefa, a validação das rotas e as telas que filtram
// por estado seguem iguais, e o dono ainda pode mandar Resolver uma delas se quiser.
import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { join, relative, resolve } from "node:path";
import { query as queryDoSdk, type SDKMessage } from "@anthropic-ai/claude-agent-sdk";
import { chavesOrquestrador, DADOS, gravarAtomico, lerJsonDeDados } from "../config.js";
import { lerRelato, PEDIDO_DE_RELATO, type Pensar } from "../coordenador.js";
import { criarMotorClaude } from "../motores/claude.js";
import { NOME_PROVEDOR, PROVEDORES, type ContaMotor, type Provedor, type UsoTurno } from "../motores/contrato.js";
import { apagarTarefa, criarTarefa, editarTarefa, listarTarefas, ondeParei } from "../plano.js";
import { MENSAGEM_RETOMADA, type ProjetoSessoes, type Sessao } from "../sessoes.js";
import type { EntradaLog, EtapaPortao, EventoWs, ResultadoPortao, Tarefa } from "../tipos.js";
import { criarCopia, git, raizGit } from "../worktree.js";
import type { EventoSupervisor, Grafo, Mapa, MapaProjeto, Portao, ProjetoAlvo, ResultadoFinalizar, UsoIa } from "./contratos.js";
import { economia as economiaPadrao, passagemDaPasta } from "./economia.js";
import { grafo as grafoPadrao } from "./grafo.js";
import { isolarCopia, juncao as juncaoReal, pastaDaIntegracao, renovarCopia, SEM_TESTES } from "./juncao.js";
import { excluirFuseco, FERRAMENTAS_LEITURA, mapa as mapaPadrao } from "./mapa.js";
import { portao as portaoPadrao } from "./portao.js";
import { interromperComResumo, retomar, supervisor as supervisorPadrao, TEXTO_RESUMO, TEXTO_RETOMAR, type HistoricoTravada, type DecisaoSegura } from "./supervisor.js";

const ARQUIVO = () => join(DADOS, "data", "coordenador-novo.json");
const MAX_NOVAS = 8;
const LIMITE_PLANEJAR_MS = 10 * 60_000;
const LIMITE_PORTAO_MS = 15 * 60_000;
const CORRECOES_MESMA_IA = 2; // depois do primeiro vermelho, quantas vezes a mesma IA tenta de novo
const REPETIR_PORTAO = 2; // a main andou no meio do envio: no máximo 2 portões completos a mais
export const ARQUIVADA = "Arquivada: plano antigo";
/** A tarefa passou no portão mas conflitou: fica assim até a tarefa "Resolver conflito" juntar (aí vira feita). */
export const ESPERA_CONFLITO = "Esperando resolver o conflito com o ramo do plano.";

/** Parte fixa do planejador (vai antes do mapa, igual em todo pedido do projeto: entra no cache). */
export const INSTRUCOES_PLANEJADOR = `Você é o planejador do Fuseco, que coordena IAs de programação num projeto. Você recebe o MAPA do projeto, o PLANO VIVO (tarefas abertas, cada uma com id) e o PEDIDO do dono, e devolve as mudanças no plano.
Você só pode ler (Read, Grep, Glob); não altere nada. Leia código só quando o mapa não bastar para dizer a área exata.
Responda SÓ com um objeto JSON, sem nada antes ou depois:
{"resposta":"uma ou duas frases para o dono","perguntas":[],"acoes":{"manter":["id"],"mudar":[{"id":"id","titulo":"...","objetivo":"...","area":["..."],"criterio":"...","naoTocar":["..."],"verificacao":"...","ia":"codex","depende":[]}],"cancelar":["id"],"novas":[{"titulo":"até 60 letras","objetivo":"para que serve, numa frase","area":["pastas ou arquivos que ela pode mexer"],"criterio":"pronto quando...","naoTocar":["o que não pode mexer"],"verificacao":"comando ou teste que prova","ia":"claude","depende":[],"porque":"até 8 palavras"}]}}
Regras:
- Esforço proporcional: correção ou mudança simples é UMA tarefa, já com o teste. Divida só o que é grande ou pode andar em paralelo em IAs diferentes. No máximo ${MAX_NOVAS} novas.
- Plano vivo: nunca duplique. Pedido que muda uma tarefa que ainda falta vai em "mudar" (só os campos que mudam). Tarefa que perdeu o sentido vai em "cancelar". O que segue igual vai em "manter".
- Toda tarefa nova tem área concreta (caminhos reais do mapa ou do código), critério de pronto que dá para conferir e verificação (o teste, lint ou comando que prova). "naoTocar": o que é sensível e fica de fora, quando fizer sentido.
- "depende": números (começa em 1) das novas que terminam antes, ou ids de tarefas do plano vivo. Tarefas na mesma área andam em sequência; o Fuseco também garante isso.
- Perguntas: só o que nem o mapa nem o código respondem (decisão de produto, gosto, dado de fora do projeto). No máximo 2. Com dúvida essencial, pergunte e não crie tarefas.
- Conversa ou pergunta sobre o projeto: responda em "resposta", sem ações.
- Quem faz ("ia"), entre as IAs do projeto: claude para arquitetura, mudanças em vários arquivos, telas e código delicado; codex para tarefas bem definidas, testes, scripts e bugs localizados; antigravity para pesquisa, textos e segunda opinião. Espalhe o que pode andar junto.
- O Fuseco roda lint, tipos e testes depois de cada tarefa e junta o trabalho das cópias: não crie tarefa só para rodar testes, revisar a junção ou fazer push.
Português do Brasil, frases curtas, sem exclamação.`;

/** Regras fixas de toda tarefa (antes do mapa resumido, igual em todo pedido do projeto). */
export const REGRAS_TAREFA = `Você recebe UMA tarefa do plano do Fuseco. Regras:
- Mexa só na área da tarefa e nunca no que está em "Não tocar". Se precisar sair da área, diga no relato em vez de mexer.
- Cumpra o critério de pronto e rode a verificação antes de dizer que acabou. Depois de você o Fuseco roda lint, tipos e testes: só vale o que passar.
- Escreva ou ajuste o teste que prova a mudança, quando o projeto tiver testes.
- Não faça commit, não junte cópias, não faça push e não troque de ramo: isso é do Fuseco.
- Não peça confirmação: decida pelo caminho mais seguro e diga no relato o que escolheu.`;

/** Linha do grafo de código: só entra no pedido quando a pasta tem o MCP do grafo (o agente do grafo liga o MCP nas IAs). */
export const LINHA_GRAFO = "Antes de abrir arquivos, consulte o grafo de código (MCP do grafo: onde está definido, quem chama, o que depende) e abra só o que precisar.";

// ---------- Saída do planejador ----------

export interface NovaTarefa {
  titulo: string;
  objetivo?: string;
  area?: string[];
  criterio?: string;
  naoTocar?: string[];
  verificacao?: string;
  ia?: Provedor;
  depende: (number | string)[]; // número: nova anterior (1..); texto: id do plano vivo
  porque?: string;
}
export type MudarTarefa = Partial<Omit<NovaTarefa, "porque">> & { id: string };
export interface PlanoDoPlanejador {
  resposta: string;
  perguntas: string[];
  acoes: { manter: string[]; mudar: MudarTarefa[]; cancelar: string[]; novas: NovaTarefa[] };
}

const texto = (v: unknown, max: number) => (typeof v === "string" ? v.trim().slice(0, max) || undefined : undefined);
const lista = (v: unknown, max = 30) => {
  const l = Array.isArray(v) ? v.map((x) => texto(x, 300)).filter((x): x is string => !!x).slice(0, max) : [];
  return l.length ? l : undefined;
};
const ia = (v: unknown) => PROVEDORES.find((p) => p === String(v ?? "").trim().toLowerCase());
const camposDe = (t: any) => ({
  titulo: texto(t?.titulo, 200),
  objetivo: texto(t?.objetivo, 1000),
  area: lista(t?.area),
  criterio: texto(t?.criterio, 1000),
  naoTocar: lista(t?.naoTocar),
  verificacao: texto(t?.verificacao, 1000),
  ia: ia(t?.ia),
});

/** JSON do planejador, validado: campos fora do formato saem, ids ficam como vieram (o coordenador confere). Lança sem JSON. */
export function lerPlanoNovo(resposta: string): PlanoDoPlanejador {
  const ini = resposta.indexOf("{");
  const fim = resposta.lastIndexOf("}");
  if (ini < 0 || fim < ini) throw new Error("O planejador não respondeu em JSON.");
  const b = JSON.parse(resposta.slice(ini, fim + 1));
  const a = b?.acoes ?? {};
  const ids = (v: unknown) => (Array.isArray(v) ? v.map((x) => String(x ?? "").trim()).filter(Boolean) : []);
  const novas: NovaTarefa[] = [];
  for (const t of Array.isArray(a.novas) ? a.novas.slice(0, MAX_NOVAS) : []) {
    const c = camposDe(t);
    if (!c.titulo) continue;
    const n = novas.length + 1;
    const depende = (Array.isArray(t?.depende) ? t.depende : [])
      .map((x: unknown) => (typeof x === "number" || /^\d+$/.test(String(x)) ? Number(x) : String(x ?? "").trim()))
      .filter((x: number | string) => (typeof x === "number" ? Number.isInteger(x) && x >= 1 && x < n : !!x));
    novas.push({ ...c, titulo: c.titulo, depende, porque: texto(t?.porque, 80) });
  }
  const mudar: MudarTarefa[] = (Array.isArray(a.mudar) ? a.mudar : [])
    .filter((t: any) => texto(t?.id, 80))
    .map((t: any) => {
      const c = Object.fromEntries(Object.entries(camposDe(t)).filter(([, v]) => v !== undefined));
      return { id: texto(t.id, 80)!, ...c, ...(Array.isArray(t.depende) && { depende: t.depende.map((x: unknown) => String(x ?? "").trim()).filter(Boolean) }) };
    });
  return {
    resposta: texto(b?.resposta, 600) ?? "",
    perguntas: (Array.isArray(b?.perguntas) ? b.perguntas : []).map((x: unknown) => String(x ?? "").trim()).filter(Boolean).slice(0, 2),
    acoes: { manter: ids(a.manter), mudar, cancelar: ids(a.cancelar), novas },
  };
}

// ---------- Áreas ----------

const normalizar = (c: string) => c.replace(/\\/g, "/").replace(/^\.\//, "").replace(/\/+$/, "").toLowerCase();
/** Mesmo arquivo, ou uma pasta contém a outra. Sem área, não cruza (cada IA trabalha na sua cópia; conflito vira tarefa). */
export function areasCruzam(a: string[] = [], b: string[] = []): boolean {
  return a.some((x) =>
    b.some((y) => {
      const [p, q] = [normalizar(x), normalizar(y)];
      return !!p && !!q && (p === q || p.startsWith(`${q}/`) || q.startsWith(`${p}/`));
    }),
  );
}

/** Põe em sequência as tarefas abertas com área cruzada: a que já anda (ou veio antes) vai primeiro. Devolve as mudanças. */
export function sequenciarAreas(tarefas: Tarefa[]): Map<string, string[]> {
  const abertas = tarefas.filter((t) => t.estado === "falta" || t.estado === "fazendo");
  const ordem = [...abertas.filter((t) => t.estado === "fazendo"), ...abertas.filter((t) => t.estado === "falta")];
  const deps = new Map(tarefas.map((t) => [t.id, [...(t.depende ?? [])]]));
  const alcanca = (de: string, ate: string, vistos = new Set<string>()): boolean =>
    (deps.get(de) ?? []).some((d) => d === ate || (!vistos.has(d) && (vistos.add(d), alcanca(d, ate, vistos))));
  const mudou = new Map<string, string[]>();
  for (let j = 0; j < ordem.length; j++)
    for (let i = 0; i < j; i++) {
      const [antes, depois] = [ordem[i], ordem[j]];
      if (depois.estado !== "falta" || !areasCruzam(antes.area, depois.area)) continue;
      if (alcanca(depois.id, antes.id) || alcanca(antes.id, depois.id)) continue;
      deps.get(depois.id)!.push(antes.id);
      mudou.set(depois.id, deps.get(depois.id)!);
    }
  return mudou;
}

// ---------- Texto do plano (.fuseco/plano.md) ----------

const MARCA: Record<Tarefa["estado"], string> = { falta: "[ ]", fazendo: "[~]", feito: "[x]", bloqueado: "[!]" };
const id8 = (id: string) => id.slice(0, 8);
const descreverPortao = (p: ResultadoPortao) => {
  if (!p.etapas.length) return "sem testes no projeto";
  const vermelha = p.etapas.find((e) => !e.ok);
  return vermelha ? `vermelho em ${vermelha.nome}: ${vermelha.erro ?? "falhou"}` : `verde (${p.etapas.map((e) => e.nome).join(", ")})`;
};

export function textoDoPlanoNovo(nome: string, pedidos: string[], tarefas: Tarefa[]): string {
  const linha = (x: Tarefa) =>
    [
      `- ${MARCA[x.estado]} ${x.titulo}${x.provedor ? ` (${NOME_PROVEDOR[x.provedor]})` : ""} [id ${id8(x.id)}]`,
      x.objetivo && `  Objetivo: ${x.objetivo}`,
      x.area?.length && `  Área: ${x.area.join(", ")}`,
      x.naoTocar?.length && `  Não tocar: ${x.naoTocar.join(", ")}`,
      x.criterio && `  Pronto quando: ${x.criterio}`,
      x.verificacao && `  Verificação: ${x.verificacao}`,
      x.depende?.length && `  Depende de: ${x.depende.map(id8).join(", ")}`,
      x.portao && `  Portão: ${descreverPortao(x.portao)}`,
      x.juncao && `  Junção: ${x.juncao.estado}${x.juncao.commit ? ` (${x.juncao.commit.slice(0, 8)})` : ""}`,
      x.resultado && `  Feito: ${x.resultado}`,
      x.motivo && `  Parado: ${x.motivo}`,
      x.decisao && `  Decisão: ${x.decisao}`,
    ]
      .filter(Boolean)
      .join("\n");
  return [
    `# Plano do ${nome}`,
    "Escrito pelo Fuseco, o coordenador. Cada IA recebe uma tarefa por vez; leia aqui o que as outras já fizeram. Não edite: o Fuseco reescreve a cada mudança.",
    pedidos.length ? `Pedidos do dono:\n${pedidos.map((p) => `- ${p}`).join("\n")}` : "",
    ...tarefas.map(linha),
  ]
    .filter(Boolean)
    .join("\n\n") + "\n";
}

// ---------- Dependências ----------

/** O que o planejador Claude devolve. ok false: indisponível, no limite ou sem resposta (vai para a reserva). */
export interface RespostaPlanejador {
  ok: boolean;
  texto?: string;
  uso?: UsoTurno;
  erro?: string;
}

/** Git usado aqui (injetável para os testes). */
export interface GitCoordenador {
  cabeca(pasta: string): Promise<string | undefined>;
  /** Traz o ramo do plano para a cópia da IA (merge, sem forçar). false: não deu; nada fica pela metade. */
  trazerRamo(copia: string, ramo: string): Promise<boolean>;
  /** Pasta da cópia de integração (onde roda o portão completo). */
  integracao(projeto: ProjetoAlvo): Promise<string | undefined>;
  /** O envio levaria commits do dono que não estão no origin: main local à frente, ou commit de outro ramo dele no ramo do plano. */
  mainAFrente(pasta: string, ramo?: string): Promise<boolean>;
  /** Cópia com mudanças soltas de outra tarefa: guarda no stash (nada se perde). true: guardou. */
  guardarSobra(copia: string, mensagem: string): Promise<boolean>;
  /** Commits da cópia que não são da main, do plano atual nem do dono vão para o ramo `guarda` (juncao.isolarCopia). */
  isolarCopia?(projeto: ProjetoAlvo, copia: string, ramoPlano: string | undefined, guarda: string): Promise<number>;
}

/** O supervisor como o coordenador usa: assina eventos, vigia projetos e decide a tarefa travada. */
export interface SupervisorDoCoordenador {
  vigiar(p: ProjetoSessoes): () => void;
  aoEvento(fn: (e: EventoSupervisor) => void): () => void;
  travou(projetoId: string, tarefa: Tarefa, h: HistoricoTravada): DecisaoSegura;
}

/** A junção como o coordenador usa (o real devolve os arquivos do conflito e precisaPortao quando a main andou). */
export interface JuncaoDoCoordenador {
  juntar(projeto: ProjetoAlvo, plano: string, tarefa: Tarefa, copia: string): Promise<{ estado: string; ramo?: string; commit?: string; arquivos?: string[] }>;
  finalizar(projeto: ProjetoAlvo, plano: string, o: { push: boolean; portao: ResultadoPortao }): Promise<ResultadoFinalizar & { precisaPortao?: boolean; arquivos?: string[] }>;
  renovarCopia?(projeto: ProjetoAlvo, copia: string): Promise<boolean>;
}

export interface DepsCoordenadorNovo {
  sessoes: Map<string, ProjetoSessoes>;
  transmitir: (e: EventoWs) => void;
  /** Reserva do planejador: DeepSeek (modelo forte) com o mapa. */
  pensar: () => Pensar | undefined;
  mapa?: Mapa;
  portao?: Portao;
  juncao?: JuncaoDoCoordenador;
  grafo?: Pick<Grafo, "servidorMcp">;
  supervisor?: SupervisorDoCoordenador;
  economia?: { registrar(u: UsoIa & UsoTurno): void; total(f: { projetoId: string; plano?: string; tarefaId?: string }): { tokens: number; usd: number }; montarPedido(fixo: string, variavel: string): string };
  passagem?: (pasta: string, relato: string, base?: string) => Promise<string>;
  git?: GitCoordenador;
  /** Sessão do Claude só de leitura na conta do agente Claude do projeto. */
  planejarClaude?: (pasta: string, conta: ContaMotor, texto: string) => Promise<RespostaPlanejador>;
}

// ---------- Padrões reais ----------

/** Um turno do Claude só de leitura (como o mapa): só Read/Grep/Glob, dontAsk e toda permissão negada. */
export function criarPlanejarClaude(consultar: typeof queryDoSdk = queryDoSdk) {
  return async (pasta: string, conta: ContaMotor, textoPedido: string): Promise<RespostaPlanejador> => {
    const soLeitura = ((args: Parameters<typeof queryDoSdk>[0]) =>
      consultar({
        ...args,
        options: { ...args.options, tools: FERRAMENTAS_LEITURA, allowedTools: FERRAMENTAS_LEITURA, permissionMode: "dontAsk", mcpServers: undefined },
      }) as AsyncIterable<SDKMessage>) as unknown as typeof queryDoSdk;
    const r = await criarMotorClaude(soLeitura).executarTurno({
      texto: textoPedido,
      pasta,
      conta,
      sinal: AbortSignal.timeout(LIMITE_PLANEJAR_MS),
      eventos: { sessao: () => {}, texto: () => {}, ferramenta: () => {}, limite: () => {}, pedirPermissao: async () => ({ permitir: false }) },
    });
    return { ok: r.ok && !r.limiteAtingido && !!r.resumo, texto: r.resumo, uso: r.uso, erro: r.erro ?? (r.limiteAtingido ? "Claude no limite." : undefined) };
  };
}

export const gitPadrao: GitCoordenador = {
  async cabeca(pasta) {
    const r = await git(["rev-parse", "HEAD"], pasta).catch(() => undefined);
    return r?.codigo === 0 ? r.saida.trim() : undefined;
  },
  async trazerRamo(copia, ramo) {
    const st = await git(["status", "--porcelain"], copia).catch(() => undefined);
    if (!st || st.codigo !== 0 || st.saida.trim()) return false; // cópia com mudanças soltas: não mexe
    const m = await git(["merge", "--no-edit", ramo], copia);
    if (m.codigo === 0) return true;
    await git(["merge", "--abort"], copia);
    return false;
  },
  async integracao(projeto) {
    const raiz = await raizGit(projeto.pasta).catch(() => undefined);
    // Projeto em subpasta do repositório: o portão completo roda na mesma subpasta da cópia de integração.
    return raiz && join(pastaDaIntegracao(raiz, projeto.id), relative(raiz, resolve(projeto.pasta)));
  },
  async mainAFrente(pasta, ramoPlano) {
    const cabecaOrigin = await git(["symbolic-ref", "--short", "refs/remotes/origin/HEAD"], pasta).catch(() => undefined);
    const candidatos = cabecaOrigin?.codigo === 0 ? [cabecaOrigin.saida.trim().replace(/^origin\//, "")] : ["main", "master"];
    for (const ramo of candidatos) {
      const r = await git(["rev-list", "--count", `origin/${ramo}..${ramo}`], pasta).catch(() => undefined);
      if (r?.codigo !== 0) continue;
      if (Number(r.saida.trim()) > 0) return true;
      if (!ramoPlano) return false;
      // A cópia da IA nasce do HEAD do dono (às vezes um ramo dele): commit de um ramo do dono que entrou no plano subiria junto.
      const lista = async (args: string[]) => new Set((await git(["rev-list", ...args, "--not", `origin/${ramo}`], pasta)).saida.split(/\s+/).filter(Boolean));
      const doDono = await lista(["--exclude=codefuse/*", "--exclude=fuseco/*", "--branches"]);
      return [...(await lista([ramoPlano]))].some((c) => doDono.has(c));
    }
    return false;
  },
  async guardarSobra(copia, mensagem) {
    const st = await git(["status", "--porcelain"], copia).catch(() => undefined);
    if (!st || st.codigo !== 0 || !st.saida.trim()) return false;
    return (await git(["stash", "push", "--include-untracked", "-m", mensagem], copia)).codigo === 0;
  },
  isolarCopia,
};

// ---------- Estado guardado ----------

interface TrabalhoTarefa {
  tentou: Provedor[]; // IAs que já pegaram a tarefa, na ordem
  falhas: number; // vermelhos com a IA atual
  tentativas: number; // vermelhos no total
  erro?: string;
  extra?: string; // vai no próximo pedido da tarefa (erro exato, conflito, pedido do dono), uma vez
  base?: string; // commit da pasta da IA quando a tarefa saiu (para a passagem)
  passagem?: string; // relato + diff stat + arquivos, para as que dependem desta
  precisaDono?: boolean;
  trocou?: boolean; // já passou para outra IA por falhar (troca por limite da conta não conta)
  herda?: string; // "Resolver conflito": a tarefa que conflitou; o trabalho dela fica na cópia e ela vira feita quando esta juntar
}
interface PlanoVivo {
  id: string;
  pedidos: string[];
  rodando: boolean;
  duvida?: string; // pedido que esperou resposta a uma pergunta do planejador
  ramo?: string;
  decisoes: string[];
  guardados?: string[]; // trabalho que ficou fora do plano (ramo de guarda ou plano anterior que não subiu), para o resumo
  tarefas: Record<string, TrabalhoTarefa>;
}
interface Salvo {
  planos: Record<string, PlanoVivo>;
  presos?: Record<string, string>; // projeto -> ramo de um plano que fechou sem subir (o próximo plano avisa e não usa)
  naCopia?: Record<string, Partial<Record<Provedor, string>>>; // projeto -> IA -> última tarefa mandada à cópia dela
}

const curto = (t: string, n: number) => (t.length > n ? `${t.slice(0, n)}…` : t);
const primeiraFrase = (t: string) => t.replace(/[*#`_>|]+/g, "").split(/\n|(?<=[.!?])\s/).map((x) => x.trim()).find((x) => x.length > 12);
/** Erro exato do portão: a linha do primeiro erro e as últimas linhas da saída da etapa. */
export const erroDoPortao = (e: EtapaPortao) =>
  [`O portão (${e.nome}) falhou: ${e.erro ?? "saiu com erro"}`, e.saida ? `Últimas linhas:\n${e.saida.split("\n").slice(-20).join("\n")}` : ""].filter(Boolean).join("\n");
const reais = (n: number) => `US$ ${n.toFixed(2).replace(".", ",")}`;
const milTokens = (n: number) => (n >= 1000 ? `${Math.round(n / 1000)} mil tokens` : `${n} tokens`);

/** Pedidos do coordenador novo na fila da IA (a tarefa, o retomar e o resumo do supervisor) saem; o "continue de onde
 * parou" da pausa também, a não ser que a tarefa nem tenha começado (aí ele é da conversa do dono). */
export function tirarTarefaDaFila(s: Sessao) {
  const daTarefa = (x: string) => x.startsWith(REGRAS_TAREFA) || x === TEXTO_RETOMAR || x === TEXTO_RESUMO;
  const naoComecou = s.filaAtual.some((x) => x.startsWith(REGRAS_TAREFA));
  s.tirarDaFila((x) => daTarefa(x) || (!naoComecou && x === MENSAGEM_RETOMADA));
}

export function criarCoordenadorNovo(d: DepsCoordenadorNovo) {
  const mapa = d.mapa ?? mapaPadrao;
  const portao = d.portao ?? portaoPadrao;
  const juncao: JuncaoDoCoordenador = d.juncao ?? { ...juncaoReal, renovarCopia };
  const grafo = d.grafo ?? grafoPadrao;
  const supervisor = d.supervisor ?? supervisorPadrao;
  const economia = d.economia ?? economiaPadrao;
  const passagem = d.passagem ?? passagemDaPasta;
  const g = d.git ?? gitPadrao;
  const planejarClaude = d.planejarClaude ?? criarPlanejarClaude();

  const bruto = lerJsonDeDados(ARQUIVO()) as Partial<Salvo> | undefined;
  const salvo: Salvo = { planos: { ...(bruto?.planos ?? {}) }, naCopia: { ...(bruto?.naCopia ?? {}) }, presos: { ...(bruto?.presos ?? {}) } };
  // Plano que andava quando o app fechou: o que estava "fazendo" volta a "falta" e espera o Começar (ou o próximo pedido),
  // para não gastar as contas sem o dono saber. A fila salva da IA (pausa por limite) perde o pedido da tarefa e o
  // "continue de onde parou" dela: senão a retomada faria a tarefa sozinha e o Começar mandaria de novo (duplicada).
  for (const [id, vivo] of Object.entries(salvo.planos)) {
    vivo.rodando = false;
    for (const t of listarTarefas(id))
      if (t.plano === vivo.id && t.estado === "fazendo") {
        editarSemFalhar(id, t.id, { estado: "falta" });
        const s = t.provedor && d.sessoes.get(id)?.agente(t.provedor);
        if (s) tirarTarefaDaFila(s);
      }
  }

  const emUso = new Map<string, Map<Provedor, string>>(); // projeto -> IA -> tarefa do plano com ela agora
  const acompanhando = new Map<string, { s: Sessao; soltar: () => void }>(); // tarefa -> sessão e função que solta os ouvintes
  const peloSupervisor = new Set<Sessao>(); // o supervisor parou o turno (retomar/resumo): esse fim não é "você parou"
  const vigiados = new Map<string, () => void>();
  const filas = new Map<string, Promise<unknown>>();

  const gravar = () => {
    try {
      gravarAtomico(ARQUIVO(), JSON.stringify(salvo, null, 2));
    } catch (e) {
      console.error(`[coordenador-novo] ${(e as Error).message}`);
    }
  };
  function editarSemFalhar(id: string, tarefa: string, campos: Record<string, unknown>): Tarefa | undefined {
    try {
      return editarTarefa(id, tarefa, campos);
    } catch {
      return undefined; // apagada à mão no meio
    }
  }
  const ligado = (id: string) => {
    const p = d.sessoes.get(id);
    return !!p && chavesOrquestrador(p.projeto).orquestradorNovo;
  };
  const alvo = (p: ProjetoSessoes): ProjetoAlvo => ({ id: p.projeto.id, pasta: p.projeto.pasta });
  const usoDe = (id: string) => emUso.get(id) ?? emUso.set(id, new Map()).get(id)!;
  const doPlano = (id: string, vivo: PlanoVivo) => listarTarefas(id).filter((t) => t.plano === vivo.id);
  const trabalho = (vivo: PlanoVivo, tarefa: string) => (vivo.tarefas[tarefa] ??= { tentou: [], falhas: 0, tentativas: 0 });
  const falar = (p: ProjetoSessoes, t: string) => p.principal?.registrar("claude", t, { autor: "coordenador" });
  function avisarDono(p: ProjetoSessoes, t: string) {
    falar(p, t);
    d.transmitir({ tipo: "atencao", projetoId: p.projeto.id, motivo: "plano", texto: `${p.projeto.nome}: ${t.split("\n")[0]}` });
  }

  function avisarPlano(id: string, vivo?: PlanoVivo) {
    const tarefas = listarTarefas(id);
    d.transmitir({ tipo: "plano", projetoId: id, tarefas, resumo: ondeParei(tarefas), aguardando: aguardando(id) });
    const p = d.sessoes.get(id);
    if (!p || !vivo || !existsSync(p.projeto.pasta)) return;
    try {
      gravarAtomico(join(p.projeto.pasta, ".fuseco", "plano.md"), textoDoPlanoNovo(p.projeto.nome, vivo.pedidos, doPlano(id, vivo)));
      excluirFuseco(p.projeto.pasta);
    } catch (e) {
      console.error(`[coordenador-novo] plano.md: ${(e as Error).message}`);
    }
  }

  /** IA livre para uma tarefa: existe no projeto, sem limite nem erro, e sem outra tarefa do plano agora. */
  const livre = (p: ProjetoSessoes, x: Provedor) => {
    const s = p.agente(x);
    return !!s && s.status !== "pausado_limite" && s.status !== "erro" && !usoDe(p.projeto.id).has(x);
  };
  const escolherIa = (p: ProjetoSessoes, pedida?: Provedor): Provedor =>
    pedida && p.agente(pedida) ? pedida : ((["claude", "codex", "antigravity"] as Provedor[]).find((x) => p.agente(x)) ?? p.principal.provedor);

  // ---------- Supervisor ----------

  function vigiar(p: ProjetoSessoes) {
    if (!vigiados.has(p.projeto.id)) vigiados.set(p.projeto.id, supervisor.vigiar(p));
  }
  const tarefaDaIa = (id: string, ia: Provedor) => usoDe(id).get(ia);

  supervisor.aoEvento((e) => {
    const p = d.sessoes.get(e.projetoId);
    const vivo = salvo.planos[e.projetoId];
    if (!p || !vivo || !ligado(e.projetoId)) return;
    if (e.tipo === "parada" || e.tipo === "caiu" || e.tipo === "estourou") {
      const s = p.agente(e.provedor);
      if (!s || !tarefaDaIa(e.projetoId, e.provedor)) return; // conversa do dono, não é tarefa do plano
      peloSupervisor.add(s);
      void (e.tipo === "estourou" ? interromperComResumo(s) : retomar(s)); // a resposta reavalia a tarefa no fim do turno
      return;
    }
    if (e.tipo === "limite") return passarAdiante(p, vivo, e.tarefaId, e.provedor);
    if (e.tipo === "orfa") {
      if (acompanhando.has(e.tarefaId) || !doPlano(e.projetoId, vivo).some((t) => t.id === e.tarefaId)) return;
      editarSemFalhar(e.projetoId, e.tarefaId, { estado: "falta" });
      avisarPlano(e.projetoId, vivo);
      avancar(p);
    }
  });

  /** Conta no limite com a tarefa: passa para outra IA livre (nunca outra conta). Sem outra livre, espera a mesma conta renovar. */
  function passarAdiante(p: ProjetoSessoes, vivo: PlanoVivo, tarefaId: string, de: Provedor) {
    const id = p.projeto.id;
    const a = acompanhando.get(tarefaId);
    if (!a || a.s.provedor !== de || vivo.tarefas[tarefaId]?.herda) return; // resolução de conflito: espera a mesma conta
    const outra = PROVEDORES.find((x) => x !== de && livre(p, x));
    if (!outra) return;
    a.soltar();
    acompanhando.delete(tarefaId);
    a.s.marcaUso = undefined;
    a.s.parar(); // tira a tarefa da fila da conta pausada; a conta continua a mesma
    usoDe(id).delete(de);
    const w = trabalho(vivo, tarefaId);
    w.falhas = 0;
    w.extra = `O ${NOME_PROVEDOR[de]} começou esta tarefa e parou no limite da conta. Veja o que ele deixou em ${a.s.pastaEfetiva} e termine.\n\n`;
    editarSemFalhar(id, tarefaId, { estado: "falta", provedor: outra });
    falar(p, `O ${NOME_PROVEDOR[de]} chegou ao limite da conta. Passei a tarefa para o ${NOME_PROVEDOR[outra]}.`);
    gravar();
    avancar(p);
  }

  // ---------- Planejar ----------

  function variavelDoPlanejador(p: ProjetoSessoes, vivo: PlanoVivo | undefined, pedido: string): string {
    const situacao: Record<string, string> = { trabalhando: "ocupado", aguardando_permissao: "ocupado", pausado_limite: "no limite", erro: "com erro", em_espera: "na fila" };
    const ias = p.agentes.map((a) => `${a.provedor} (${situacao[a.status] ?? "livre"})`).join(", ");
    const abertas = vivo ? doPlano(p.projeto.id, vivo).filter((t) => t.estado !== "feito") : [];
    const plano = abertas.length
      ? abertas
          .map((t) => `- id ${id8(t.id)} | ${t.estado} | ${t.titulo}${t.provedor ? ` | ${t.provedor}` : ""}${t.area?.length ? ` | área: ${t.area.join(", ")}` : ""}${t.depende?.length ? ` | depende: ${t.depende.map(id8).join(", ")}` : ""}`)
          .join("\n")
      : "(vazio)";
    return `IAs do projeto: ${ias}.\n\nPLANO VIVO (tarefas abertas):\n${plano}\n\nPEDIDO DO DONO:\n${pedido}`;
  }

  /** Claude só de leitura com o mapa; sem Claude, no limite ou resposta inválida: DeepSeek forte com o mesmo pedido. */
  async function planejar(p: ProjetoSessoes, vivo: PlanoVivo | undefined, pedido: string, plano: string): Promise<PlanoDoPlanejador> {
    const a = alvo(p);
    let m: MapaProjeto | undefined = mapa.ler(a);
    if (!m) {
      falar(p, "Ainda não há mapa do projeto. Fazendo o mapa antes de planejar.");
      m = await mapa.gerar(a).catch(() => undefined);
      if (m?.custo) economia.registrar({ projetoId: a.id, plano, provedor: "claude", tokens: m.custo.tokens, usd: m.custo.usd });
    }
    const fixo = `${INSTRUCOES_PLANEJADOR}\n\nMAPA DO PROJETO:\n${m?.texto ?? "(sem mapa: leia CLAUDE.md, README e a estrutura das pastas)"}`;
    const variavel = variavelDoPlanejador(p, vivo, pedido);
    const s = p.agente("claude");
    if (s?.perfil.pasta && s.status !== "pausado_limite") {
      try {
        const r = await planejarClaude(p.projeto.pasta, { id: s.perfil.id, pasta: s.perfil.pasta }, economia.montarPedido(fixo, variavel));
        if (r.uso) economia.registrar({ projetoId: a.id, plano, provedor: "claude", ...r.uso });
        if (r.ok && r.texto) return lerPlanoNovo(r.texto);
        console.error(`[coordenador-novo] planejador Claude: ${r.erro ?? "sem resposta"}; indo para a reserva.`);
      } catch (e) {
        console.error(`[coordenador-novo] planejador Claude: ${(e as Error).message}; indo para a reserva.`);
      }
    }
    const pensar = d.pensar();
    if (!pensar) throw new Error("O Claude não planejou e não há chave do DeepSeek para a reserva.");
    return lerPlanoNovo(await pensar(fixo, variavel, true, true));
  }

  /** Arquiva as tarefas abertas de planos antigos: viram "bloqueado" com o motivo ARQUIVADA. */
  function arquivarAntigas(id: string, vivo: PlanoVivo) {
    for (const t of listarTarefas(id)) if (t.plano !== vivo.id && (t.estado === "falta" || t.estado === "fazendo")) editarSemFalhar(id, t.id, { estado: "bloqueado", motivo: ARQUIVADA });
  }

  /** Aplica as ações do planejador no plano vivo e põe em sequência o que cruza de área. Devolve quantas novas e mudadas. */
  function aplicar(p: ProjetoSessoes, vivo: PlanoVivo, plano: PlanoDoPlanejador, pedido: string): { novas: Tarefa[]; mudadas: number; canceladas: number } {
    const id = p.projeto.id;
    const doVivo = doPlano(id, vivo);
    const acharId = (x: string) => {
      const achadas = doVivo.filter((t) => x.length >= 4 && t.id.startsWith(x));
      return achadas.length === 1 ? achadas[0] : undefined;
    };
    let canceladas = 0;
    for (const x of plano.acoes.cancelar) {
      const t = acharId(x);
      if (t?.estado !== "falta") continue; // o que já anda ou acabou fica
      apagarTarefa(id, t.id);
      delete vivo.tarefas[t.id];
      canceladas++;
    }
    let mudadas = 0;
    for (const m of plano.acoes.mudar) {
      const t = acharId(m.id);
      if (t?.estado !== "falta") continue;
      const { id: _, ia: pedida, depende, ...campos } = m;
      const deps = depende?.map((x) => acharId(String(x))?.id).filter((x): x is string => !!x && x !== t.id);
      editarSemFalhar(id, t.id, { ...campos, ...(campos.objetivo && { instrucao: campos.objetivo }), ...(pedida && { provedor: escolherIa(p, pedida) }), ...(deps && { depende: deps }) });
      mudadas++;
    }
    const novas: Tarefa[] = [];
    for (const n of plano.acoes.novas) {
      const depende = n.depende
        .map((x) => (typeof x === "number" ? novas[x - 1]?.id : acharId(x)?.id))
        .filter((x): x is string => !!x);
      const { ia: pedida, porque: _, depende: __, ...campos } = n;
      novas.push(criarTarefa(id, { ...campos, instrucao: n.objetivo ?? n.titulo, plano: vivo.id, pedido, depende, provedor: escolherIa(p, pedida) }));
    }
    for (const [t, deps] of sequenciarAreas(doPlano(id, vivo))) editarSemFalhar(id, t, { depende: deps });
    return { novas, mudadas, canceladas };
  }

  function descrever(id: string, vivo: PlanoVivo): string {
    const abertas = doPlano(id, vivo).filter((t) => t.estado !== "feito");
    const num = new Map(abertas.map((t, i) => [t.id, i + 1]));
    return abertas
      .map((t, i) => {
        const deps = (t.depende ?? []).map((x) => num.get(x)).filter(Boolean);
        return `${i + 1}. ${t.titulo} (${t.provedor ? NOME_PROVEDOR[t.provedor] : "?"}${deps.length ? `, depois da ${deps.join(" e ")}` : ""})`;
      })
      .join("\n");
  }

  async function receberAgora(id: string, mensagem: string): Promise<void> {
    const p = d.sessoes.get(id);
    if (!p) throw new Error("Projeto não encontrado.");
    vigiar(p);
    p.principal.registrar("voce", mensagem, { autor: "voce", para: "coordenador" });
    let vivo = salvo.planos[id];
    const pedido = vivo?.duvida ? `${vivo.duvida}\nResposta do dono à pergunta do coordenador: ${mensagem}` : mensagem;
    const novo = !vivo;
    const planoId = vivo?.id ?? randomUUID();
    let plano: PlanoDoPlanejador;
    try {
      plano = await planejar(p, vivo, pedido, planoId);
    } catch (e) {
      return void falar(p, `Não consegui planejar. ${(e as Error).message}`);
    }
    let preso = "";
    if (novo) {
      vivo = salvo.planos[id] = { id: planoId, pedidos: [], rodando: false, decisoes: [], tarefas: {} };
      arquivarAntigas(id, vivo);
      const ramo = salvo.presos?.[id];
      if (ramo) {
        preso = `O plano anterior não subiu: o trabalho dele segue no ramo ${ramo} e não entra neste plano. Para usar, junte você mesmo.`;
        vivo.guardados = [preso];
      }
    }
    delete vivo.duvida;
    const r = aplicar(p, vivo, plano, curto(pedido, 300));
    const mexeu = r.novas.length + r.mudadas + r.canceladas > 0;
    if (mexeu) vivo.pedidos.push(curto(mensagem, 300));
    if (plano.perguntas.length && !mexeu) vivo.duvida = pedido;
    if (novo && !doPlano(id, vivo).length && !vivo.duvida) delete salvo.planos[id]; // só conversa: não abre plano
    else if (preso) delete salvo.presos![id];
    gravar();
    avisarPlano(id, salvo.planos[id]);
    if (plano.perguntas.length) avisarDono(p, [plano.resposta, ...plano.perguntas].filter(Boolean).join("\n"));
    if (!mexeu) return void (!plano.perguntas.length && falar(p, plano.resposta || "Não vi tarefa nesse pedido. Diga o que fazer."));
    falar(p, `${plano.resposta ? `${plano.resposta}\n\n` : ""}Plano:\n${descrever(id, vivo)}\n\n${preso ? `${preso}\n\n` : ""}Já comecei.`);
    vivo.rodando = true;
    gravar();
    avancar(p);
  }

  /** Mensagem sem menção num projeto com a chave ligada. Uma por vez por projeto: dois pedidos não planejam em cima do mesmo plano. */
  function receber(id: string, mensagem: string): Promise<void> {
    const antes = filas.get(id) ?? Promise.resolve();
    const agora = antes.then(() => receberAgora(id, mensagem));
    filas.set(id, agora.catch(() => {}));
    return agora;
  }

  // ---------- Andar ----------

  /** Manda o que pode andar (dependências feitas, uma tarefa por IA); sem nada andando, fecha o plano. */
  function avancar(p: ProjetoSessoes) {
    const id = p.projeto.id;
    const vivo = salvo.planos[id];
    if (!vivo?.rodando) return;
    if (!ligado(id)) {
      // Chave desligada no meio: nada novo sai e não há fim de plano (nem push); o que anda termina. Religar e Começar segue.
      vivo.rodando = false;
      gravar();
      return avisarPlano(id, vivo);
    }
    // "Resolver conflito" primeiro: o trabalho que conflitou está na cópia da IA e outra tarefa ali o tiraria.
    const tarefas = doPlano(id, vivo).sort((a, b) => Number(!!vivo.tarefas[b.id]?.herda) - Number(!!vivo.tarefas[a.id]?.herda));
    const estado = new Map(listarTarefas(id).map((t) => [t.id, t.estado]));
    for (const t of tarefas) {
      if (t.estado !== "falta") continue;
      if (!(t.depende ?? []).every((x) => estado.get(x) === "feito" || !estado.has(x))) continue;
      let ia = t.provedor && p.agente(t.provedor) ? t.provedor : escolherIa(p);
      if (usoDe(id).has(ia)) continue; // uma tarefa por IA: espera a vez dela
      if (!livre(p, ia)) {
        if (vivo.tarefas[t.id]?.herda) continue; // a resolução só anda na cópia que tem o trabalho que conflitou
        const outra = PROVEDORES.find((x) => livre(p, x));
        if (!outra) continue;
        ia = outra;
      }
      usoDe(id).set(ia, t.id);
      estado.set(t.id, "fazendo");
      mandar(p, vivo, t, p.agente(ia)!);
    }
    if (usoDe(id).size) return avisarPlano(id, vivo);
    void fechar(p, vivo).catch((e: Error) => console.error(`[coordenador-novo] fim do plano: ${e.message}`));
  }

  /** Despacha; se não der (cópia, git), a tarefa trava com o motivo e o plano segue: nunca fica "fazendo" sem IA. */
  function mandar(p: ProjetoSessoes, vivo: PlanoVivo, t: Tarefa, s: Sessao) {
    const id = p.projeto.id;
    void despachar(p, vivo, t, s).catch((e: Error) => {
      console.error(`[coordenador-novo] ${e.message}`);
      usoDe(id).delete(s.provedor);
      editarSemFalhar(id, t.id, { estado: "bloqueado", motivo: curto(`Não deu para mandar: ${e.message}`, 480) });
      gravar();
      avisarPlano(id, vivo);
      avancar(p);
    });
  }

  /** O que a tarefa recebe das que ela depende: só a passagem (relato, diff stat, arquivos), nunca a conversa. */
  function passagens(vivo: PlanoVivo, t: Tarefa): string {
    const l = (t.depende ?? []).map((x) => vivo.tarefas[x]?.passagem).filter(Boolean);
    return l.length ? `\n\nO QUE AS TAREFAS ANTERIORES DEIXARAM:\n${l.join("\n\n---\n\n")}` : "";
  }

  /** Mapa resumido: as seções que servem para fazer uma tarefa, com limite de tamanho. */
  function mapaResumido(m: MapaProjeto | undefined): string {
    if (!m) return "(sem mapa)";
    const quero = ["Visão", "Áreas", "Regras e convenções", "Áreas sensíveis", "Onde mexer com cuidado"];
    const partes = m.texto.split(/^(?=## )/m).filter((s) => quero.some((q) => s.startsWith(`## ${q}`)));
    return curto((partes.length ? partes.join("") : m.texto).trim(), 4000);
  }

  async function despachar(p: ProjetoSessoes, vivo: PlanoVivo, t: Tarefa, s: Sessao) {
    const id = p.projeto.id;
    const w = trabalho(vivo, t.id);
    const novaIa = w.tentou.at(-1) !== s.provedor;
    if (novaIa) {
      w.tentou.push(s.provedor);
      w.falhas = 0;
    }
    editarSemFalhar(id, t.id, { estado: "fazendo", provedor: s.provedor, motivo: null });
    avisarPlano(id, vivo);
    // A cópia nasce aqui (e não no turno) para já receber o ramo do plano e a sobra de outra tarefa sair antes.
    if (!s.copia && s.agente.isolar !== false) s.copia = await criarCopia(p.projeto.pasta, id, s.provedor).catch(() => undefined);
    const naCopia = (salvo.naCopia![id] ??= {});
    const anterior = naCopia[s.provedor];
    // Outra tarefa na cópia (ou cópia sem tarefa conhecida): o que sobrou dela não vai junto com esta. A retentativa da
    // mesma tarefa e a resolução de conflito (que precisa do trabalho que conflitou) mantêm a cópia como está.
    if (s.copia && anterior !== t.id && !(anterior && anterior === w.herda)) {
      const antes = anterior ? `"${listarTarefas(id).find((x) => x.id === anterior)?.titulo ?? anterior}"` : "fora do plano";
      if (await g.guardarSobra(s.copia, `fuseco: sobra de ${curto(antes, 82)}`).catch(() => false))
        falar(p, `A cópia do ${NOME_PROVEDOR[s.provedor]} tinha mudanças soltas de ${antes}. Guardei no stash dela (git stash list) para não irem junto com "${t.titulo}".`);
      const guarda = `fuseco/guarda-${anterior ? id8(anterior) : "copia"}-${Date.now().toString(36)}`;
      const n = (await g.isolarCopia?.(alvo(p), s.copia, vivo.ramo, guarda)) ?? 0; // lança: a tarefa trava, nada sobe misturado
      if (n) {
        const texto = `${n === 1 ? "1 commit" : `${n} commits`} de ${antes} na cópia do ${NOME_PROVEDOR[s.provedor]} ficaram no ramo ${guarda} (fora deste plano).`;
        (vivo.guardados ??= []).push(texto);
        falar(p, `${texto} Assim não sobem junto com "${t.titulo}". Nada se perdeu.`);
      }
    }
    if (s.copia) naCopia[s.provedor] = t.id;
    let aviso = "";
    if (s.copia && vivo.ramo && !(await g.trazerRamo(s.copia, vivo.ramo).catch(() => false)))
      aviso = `\n\nNão consegui trazer o ramo ${vivo.ramo} (trabalho já juntado do plano) para a sua pasta. Rode "git merge ${vivo.ramo}" antes de começar, se precisar dele.`;
    if (novaIa || !w.base) w.base = await g.cabeca(s.pastaEfetiva).catch(() => undefined); // nas retentativas, a base é a do começo
    const m = mapa.ler(alvo(p));
    const fixo = [REGRAS_TAREFA, `MAPA RESUMIDO DO PROJETO:\n${mapaResumido(m)}`, grafo.servidorMcp(s.pastaEfetiva) ? LINHA_GRAFO : ""].filter(Boolean).join("\n\n") + PEDIDO_DE_RELATO;
    const variavel = [
      `TAREFA ${id8(t.id)}: ${t.titulo}`,
      t.objetivo && `Objetivo: ${t.objetivo}`,
      t.area?.length && `Área (pode mexer): ${t.area.join(", ")}`,
      t.naoTocar?.length && `Não tocar: ${t.naoTocar.join(", ")}`,
      t.criterio && `Pronto quando: ${t.criterio}`,
      t.verificacao && `Verificação: ${t.verificacao}`,
      !t.objetivo && t.instrucao && `O que fazer: ${t.instrucao}`,
      `O plano inteiro está em ${join(p.projeto.pasta, ".fuseco", "plano.md")} (fora do git).`,
    ]
      .filter(Boolean)
      .join("\n");
    const extra = w.extra ? `\n\n${w.extra.trim()}` : "";
    delete w.extra;
    gravar();
    const pedido = economia.montarPedido(fixo, `${variavel}${extra}${passagens(vivo, t)}${aviso}`);
    acompanhar(p, vivo, t.id, s, pedido);
  }

  /** Acompanha a tarefa pela fila e pelo status da sessão, como o coordenador atual; avalia quando o turno fecha. */
  function acompanhar(p: ProjetoSessoes, vivo: PlanoVivo, tarefaId: string, s: Sessao, pedido: string) {
    let final = "";
    const aoRegistro = (e: EntradaLog) => {
      if (e.tipo === "claude" && e.autor !== "coordenador") final = e.texto;
    };
    let acabou = false;
    const soltar = () => {
      s.off("registro", aoRegistro);
      s.off("mudou", aoMudar);
    };
    const conferir = () => {
      if (acabou || s.ocupado) return;
      if (s.status === "pausado_limite" || s.status === "em_espera" || s.filaAtual.includes(pedido)) return;
      if (peloSupervisor.has(s) && s.filaAtual.length) return; // o supervisor parou e pediu de novo: espera a resposta
      acabou = true;
      soltar();
      acompanhando.delete(tarefaId);
      const doSupervisor = peloSupervisor.delete(s);
      void avaliar(p, vivo, tarefaId, s, final || s.ultimoResumo, doSupervisor).catch((e: Error) => console.error(`[coordenador-novo] ${e.message}`));
    };
    const aoMudar = () => setImmediate(conferir);
    s.on("registro", aoRegistro);
    s.on("mudou", aoMudar);
    acompanhando.set(tarefaId, { s, soltar });
    s.marcaUso = { plano: vivo.id, tarefaId };
    void s.enviar(pedido, "coordenador");
    conferir();
  }

  /** Fim do turno da tarefa: relato, portão rápido na pasta da IA, junção no ramo do plano. Só o que passa vale. */
  async function avaliar(p: ProjetoSessoes, vivo: PlanoVivo, tarefaId: string, s: Sessao, final: string, doSupervisor: boolean) {
    const id = p.projeto.id;
    const ia = s.provedor;
    s.marcaUso = undefined;
    const t = listarTarefas(id).find((x) => x.id === tarefaId);
    if (!t || salvo.planos[id] !== vivo) {
      usoDe(id).delete(ia);
      return avancar(p);
    }
    const w = trabalho(vivo, tarefaId);
    const terminar = (campos: Record<string, unknown>) => {
      usoDe(id).delete(ia);
      const custo = economia.total({ projetoId: id, plano: vivo.id, tarefaId });
      editarSemFalhar(id, tarefaId, { ...campos, ...((custo.tokens || custo.usd) && { custo }) });
      gravar();
      avisarPlano(id, vivo);
      avancar(p);
    };
    if (s.status === "parado" && !doSupervisor) return terminar({ estado: "bloqueado", motivo: "Você parou a IA." });
    let falha: string | undefined;
    const relato = lerRelato(final);
    if (s.status === "erro") falha = `A IA parou com erro: ${s.atividade || "sem detalhe"}`;
    else {
      const resultado = curto(`${NOME_PROVEDOR[ia]}: ${relato?.feito ?? primeiraFrase(final) ?? t.titulo}`, 320);
      editarSemFalhar(id, tarefaId, { resultado });
      if (relato?.falta) falha = `Você disse que ficou faltando: ${relato.falta}`;
      else {
        const r = await portao.rodar(s.pastaEfetiva, "rapido", LIMITE_PORTAO_MS, p.projeto.pasta);
        editarSemFalhar(id, tarefaId, { portao: r });
        const vermelha = r.etapas.find((e) => !e.ok);
        if (vermelha) falha = erroDoPortao(vermelha);
      }
    }
    if (falha) return tentarDeNovo(p, vivo, tarefaId, s, falha);

    w.passagem = await passagem(s.pastaEfetiva, relato?.feito ?? primeiraFrase(final) ?? t.titulo, w.base).catch(() => undefined);
    if (!s.copia) return terminar({ estado: "feito" }); // sem cópia isolada: o trabalho já está na pasta do projeto
    let j;
    try {
      j = await juncao.juntar(alvo(p), vivo.id, listarTarefas(id).find((x) => x.id === tarefaId) ?? t, s.copia);
    } catch (e) {
      return terminar({ estado: "bloqueado", motivo: curto(`Passou no portão, mas não deu para juntar: ${(e as Error).message}`, 480) });
    }
    if (j.ramo) vivo.ramo = j.ramo;
    const juncaoTarefa = { estado: j.estado, ...(j.commit && { commit: j.commit }), ...(j.ramo && { ramo: j.ramo }) };
    if (j.estado === "conflito") {
      const arquivos = j.arquivos ?? [];
      if (w.herda || t.titulo.startsWith("Resolver conflito")) return tentarDeNovo(p, vivo, tarefaId, s, `Ainda conflita com o ramo ${j.ramo ?? "do plano"} em: ${arquivos.join(", ") || "arquivos não informados"}`);
      const nova = criarTarefa(id, {
        titulo: curto(`Resolver conflito em ${arquivos.join(", ") || "arquivos do plano"}`, 200),
        objetivo: `Na sua pasta, rode "git merge ${j.ramo ?? "<ramo do plano>"}" e resolva os conflitos mantendo as duas mudanças: a desta IA (${t.titulo}) e a que já está no ramo do plano.`,
        area: arquivos.length ? arquivos : undefined,
        criterio: "O merge termina sem conflito e os testes passam.",
        verificacao: "Os testes do projeto passam depois do merge.",
        instrucao: `Resolver o conflito de "${t.titulo}" com o ramo do plano.`,
        plano: vivo.id,
        pedido: t.pedido,
        provedor: ia,
      });
      // Quem esperava a tarefa original espera também a resolução: o trabalho dela só vale depois de juntado.
      for (const x of doPlano(id, vivo)) if (x.depende?.includes(tarefaId)) editarSemFalhar(id, x.id, { depende: [...x.depende, nova.id] });
      trabalho(vivo, nova.id).herda = tarefaId;
      falar(p, `"${t.titulo}" passou no portão, mas conflita com o que já foi juntado. Criei a tarefa "${nova.titulo}" para o ${NOME_PROVEDOR[ia]}.`);
      // Ainda não vale: fica esperando a resolução e só vira feita quando ela juntar.
      return terminar({ estado: "bloqueado", motivo: ESPERA_CONFLITO, juncao: juncaoTarefa });
    }
    // O conflito foi resolvido na cópia que tinha o trabalho da tarefa original: agora ela vale.
    if (w.herda && listarTarefas(id).find((x) => x.id === w.herda)?.provedor === ia) editarSemFalhar(id, w.herda, { estado: "feito", motivo: null, juncao: juncaoTarefa });
    terminar({ estado: "feito", juncao: juncaoTarefa });
  }

  /**
   * Vermelho (erro, faltou algo ou portão): devolve o erro exato à mesma IA até 2 vezes, depois a outra IA livre que ainda
   * não tentou, depois o supervisor decide e o plano segue.
   */
  function tentarDeNovo(p: ProjetoSessoes, vivo: PlanoVivo, tarefaId: string, s: Sessao, falha: string) {
    const id = p.projeto.id;
    const w = trabalho(vivo, tarefaId);
    const t = listarTarefas(id).find((x) => x.id === tarefaId)!;
    w.tentativas++;
    w.falhas++;
    w.erro = curto(falha, 1500);
    usoDe(id).delete(s.provedor);
    const nome = NOME_PROVEDOR[s.provedor];
    const reenviar = (para: Sessao, extra: string, aviso: string) => {
      w.extra = extra;
      usoDe(id).set(para.provedor, tarefaId);
      editarSemFalhar(id, tarefaId, { provedor: para.provedor }); // segue "fazendo": ninguém mais pega a tarefa no meio
      falar(p, aviso);
      gravar();
      // Depois do turno fechar: dentro dele a sessão ainda está ocupada e, com erro, seguraria a fila.
      setTimeout(() => {
        const atual = listarTarefas(id).find((x) => x.id === tarefaId);
        if (atual) mandar(p, vivo, atual, para);
      }, 0);
    };
    if (!w.trocou && w.falhas <= CORRECOES_MESMA_IA)
      return reenviar(s, `A tentativa anterior não passou. Erro exato:\n${falha}\nDescubra a causa, corrija e termine.`, `"${t.titulo}" não passou (${curto(falha.split("\n")[0], 160)}). Devolvi o erro ao ${nome}.`);
    const outra = w.trocou || w.herda ? undefined : p.agentes.find((x) => !w.tentou.includes(x.provedor) && livre(p, x.provedor));
    if (outra) {
      w.trocou = true;
      return reenviar(outra, `O ${nome} tentou esta tarefa e não passou. Erro exato:\n${falha}\nVeja o que ele deixou em ${s.pastaEfetiva} e termine.`, `O ${nome} não conseguiu "${t.titulo}". Passei para o ${NOME_PROVEDOR[outra.provedor]}.`);
    }
    const decisao = supervisor.travou(id, t, { tentativas: w.tentativas, erro: curto(falha.split("\n")[0], 300), tarefas: doPlano(id, vivo) });
    vivo.decisoes.push(`"${t.titulo}": ${decisao.texto}`);
    if (w.herda) editarSemFalhar(id, w.herda, { motivo: curto(`O conflito não foi resolvido: ${decisao.texto}`, 480) });
    if (decisao.acao === "feita_com_ressalva") editarSemFalhar(id, tarefaId, { estado: "feito", decisao: decisao.texto });
    else {
      editarSemFalhar(id, tarefaId, { estado: "bloqueado", motivo: curto(decisao.texto, 480), decisao: decisao.texto });
      if (decisao.acao === "chamar_dono") {
        w.precisaDono = true;
        avisarDono(p, `"${t.titulo}" travou: ${decisao.texto}`);
      } else falar(p, `"${t.titulo}" travou. ${decisao.texto}`);
    }
    gravar();
    avisarPlano(id, vivo);
    avancar(p);
  }

  // ---------- Fim do plano ----------

  async function fechar(p: ProjetoSessoes, vivo: PlanoVivo) {
    const id = p.projeto.id;
    if (salvo.planos[id] !== vivo || !vivo.rodando) return;
    let tarefas = doPlano(id, vivo);
    if (!tarefas.length) return;
    const doDono = tarefas.filter((t) => t.estado === "bloqueado" && vivo.tarefas[t.id]?.precisaDono);
    if (doDono.length) {
      vivo.rodando = false; // espera o dono: Resolver ou um pedido novo fazem o plano andar de novo
      gravar();
      avisarPlano(id, vivo);
      return avisarDono(p, `Nada mais anda sem você. Preciso de você em: ${doDono.map((t) => `"${t.titulo}"`).join(", ")}.`);
    }
    // Presas atrás de uma que travou e foi pulada: não vão andar neste plano.
    const titulo = new Map(tarefas.map((t) => [t.id, t.titulo]));
    for (const t of tarefas.filter((x) => x.estado === "falta")) {
      const travada = (t.depende ?? []).find((x) => tarefas.find((y) => y.id === x)?.estado !== "feito");
      editarSemFalhar(id, t.id, { estado: "bloqueado", motivo: `Esperava "${travada ? titulo.get(travada) : "outra tarefa"}", que travou.` });
    }
    vivo.rodando = false;
    delete salvo.planos[id]; // um pedido depois daqui abre um plano novo
    gravar();
    tarefas = doPlano(id, vivo);
    const juntadas = tarefas.filter((t) => t.juncao?.estado === "juntada");
    const a = alvo(p);
    let envio = "";
    let testado = "";
    let semTestes = false;
    let subiu = false; // ou nada novo: a main já tinha tudo
    if (juntadas.length) {
      const dir = await g.integracao(a);
      if (!dir) envio = "Não achei a cópia de integração: nada subiu.";
      else if (await g.mainAFrente(p.projeto.pasta, vivo.ramo).catch(() => true))
        envio = `Não subi: a main da sua pasta (ou um ramo seu que entrou no plano) tem commits que ainda não estão no GitHub, e eles iriam juntos. Suba ou confira esses commits; o trabalho do plano está no ramo ${vivo.ramo ?? "do plano"}.`;
      else {
        const push = chavesOrquestrador(p.projeto).pushAutomatico;
        let r: Awaited<ReturnType<JuncaoDoCoordenador["finalizar"]>> | undefined;
        let portaoFinal: ResultadoPortao | undefined;
        for (let i = 0; i <= REPETIR_PORTAO; i++) {
          portaoFinal = await portao.rodar(dir, "completo", LIMITE_PORTAO_MS, p.projeto.pasta);
          if (!portaoFinal.etapas.length) break; // sem testes: nada sobe sozinho (nem chama a junção)
          r = await juncao.finalizar(a, vivo.id, { push, portao: portaoFinal });
          if (!r.precisaPortao) break;
        }
        testado = portaoFinal ? `Portão completo: ${descreverPortao(portaoFinal)}.` : "";
        if (portaoFinal && !portaoFinal.etapas.length) {
          semTestes = true;
          envio = `Não subi: ${SEM_TESTES}. O trabalho ficou no ramo ${vivo.ramo ?? "do plano"} para você revisar.`;
        } else if (r?.enviado) {
          subiu = true;
          envio = `Subiu para a main no commit ${r.commit?.slice(0, 8) ?? "novo"}.`;
          for (const t of juntadas) editarSemFalhar(id, t.id, { juncao: { ...t.juncao, estado: "enviada", ...(r.commit && { commit: r.commit }) } });
          for (const s of p.agentes) if (s.copia && !s.ocupado) await juncao.renovarCopia?.(a, s.copia).catch(() => false);
        } else if (r?.erro?.startsWith("Nada para enviar")) {
          subiu = true;
          envio = "Nada novo para subir: a main já tinha tudo.";
        }
        else if (r?.precisaPortao) envio = `Não subi: a main mudou de novo durante o envio. O trabalho está no ramo ${vivo.ramo ?? "do plano"}.`;
        else envio = `Não subi: ${r?.erro?.replace(/\.$/, "") ?? "a junção não respondeu"}${r?.arquivos?.length ? ` (${r.arquivos.join(", ")})` : ""}. O trabalho está no ramo ${vivo.ramo ?? "do plano"}.`;
      }
    }
    if (juntadas.length && !subiu && vivo.ramo) {
      (salvo.presos ??= {})[id] = vivo.ramo; // o próximo plano avisa e não reaproveita
      gravar();
    }
    await mapa.atualizar(a).then(
      (m) => m?.custo && economia.registrar({ projetoId: id, plano: vivo.id, provedor: "claude", tokens: m.custo.tokens, usd: m.custo.usd }),
      () => undefined,
    );
    avisarPlano(id, vivo);
    avisarDono(p, resumoFinal(doPlano(id, vivo), vivo, envio, testado, economia.total({ projetoId: id, plano: vivo.id }), semTestes));
  }

  function resumoFinal(tarefas: Tarefa[], vivo: PlanoVivo, envio: string, testado: string, gasto: { tokens: number; usd: number }, semTestesFinal = false): string {
    const feitas = tarefas.filter((t) => t.estado === "feito");
    const travadas = tarefas.filter((t) => t.estado === "bloqueado");
    const ressalva = feitas.filter((t) => t.decisao).length; // feita com ressalva: não passou no portão
    const semTestes = semTestesFinal || feitas.some((t) => t.portao && !t.portao.etapas.length);
    const cabeca =
      feitas.length === tarefas.length && !ressalva
        ? `Plano pronto: ${feitas.length === 1 ? "a tarefa foi feita" : `as ${feitas.length} tarefas foram feitas`}${semTestes ? ", mas o projeto não tem testes: nada foi conferido." : " e passou no portão."}`
        : `Plano fechado: ${feitas.length} de ${tarefas.length} tarefas feitas${ressalva ? ` (${ressalva} com ressalva, sem passar no portão)` : ""}; ${travadas.length === 1 ? "1 travou" : `${travadas.length} travaram`}.`;
    const fala = [cabeca, envio, `Gasto do plano: ${milTokens(gasto.tokens)}, ${reais(gasto.usd)}.`].filter(Boolean).join(" ");
    const detalhes = [
      feitas.length ? `O que mudou:\n${feitas.map((t) => `- ${t.resultado ?? t.titulo}${t.portao ? ` (portão ${descreverPortao(t.portao)})` : ""}`).join("\n")}` : "",
      testado,
      travadas.length ? `O que travou:\n${travadas.map((t) => `- ${t.titulo}: ${t.motivo ?? "bloqueada"}`).join("\n")}` : "",
      vivo.guardados?.length ? `Ficou fora do envio (nada se perdeu):\n${vivo.guardados.map((x) => `- ${x}`).join("\n")}` : "",
      vivo.decisoes.length ? `Decisões tomadas:\n${vivo.decisoes.map((x) => `- ${x}`).join("\n")}` : "",
    ].filter(Boolean);
    return [fala, ...detalhes].join("\n\n");
  }

  // ---------- Rotas e tela ----------

  function aguardando(id: string): boolean {
    const vivo = salvo.planos[id];
    return !!vivo && !vivo.rodando && doPlano(id, vivo).some((t) => t.estado === "falta");
  }

  /** Começar: plano parado (app reiniciado ou esperando o dono) volta a andar. Lança se não há plano. */
  function comecar(id: string): void {
    const p = d.sessoes.get(id);
    const vivo = salvo.planos[id];
    if (!p || !vivo) throw new Error("Nenhum plano esperando o seu ok.");
    vigiar(p);
    vivo.rodando = true;
    gravar();
    avancar(p);
  }

  /** O dono mandou resolver: cada tarefa volta a "falta" com o que já foi feito, no plano vivo (ou num novo, só delas). */
  function resolver(id: string, ids: string[]): number {
    const p = d.sessoes.get(id);
    if (!p) throw new Error("Projeto não encontrado.");
    vigiar(p);
    const tarefas = listarTarefas(id).filter((t) => ids.includes(t.id) && t.estado !== "feito" && !acompanhando.has(t.id) && t.motivo !== ESPERA_CONFLITO);
    if (!tarefas.length) throw new Error("Nada para resolver: as tarefas já estão prontas ou andando.");
    const vivo = (salvo.planos[id] ??= { id: randomUUID(), pedidos: [tarefas[0].pedido ?? tarefas[0].titulo], rodando: false, decisoes: [], tarefas: {} });
    for (const t of tarefas) {
      const contexto = [t.resultado && `O que já foi feito: ${t.resultado}`, t.motivo && t.motivo !== ARQUIVADA && `Da última vez parou assim: ${t.motivo}`].filter(Boolean).join("\n");
      vivo.tarefas[t.id] = { tentou: [], falhas: 0, tentativas: 0, extra: `O dono pediu para resolver esta tarefa.${contexto ? `\n${contexto}` : ""}` };
      editarSemFalhar(id, t.id, { estado: "falta", motivo: null, plano: vivo.id, depende: [], provedor: t.provedor ?? escolherIa(p) });
    }
    vivo.rodando = true;
    gravar();
    falar(p, tarefas.length === 1 ? `Mandei resolver "${tarefas[0].titulo}".` : `Mandei resolver ${tarefas.length} pendências.`);
    avancar(p);
    return tarefas.length;
  }

  function esquecer(id: string): void {
    delete salvo.planos[id];
    emUso.delete(id);
    vigiados.get(id)?.();
    vigiados.delete(id);
    gravar();
  }

  // Vigia desde já os projetos com a chave ligada.
  for (const [id, p] of d.sessoes) if (ligado(id)) vigiar(p);

  return { receber, comecar, resolver, aguardando, esquecer, ligado };
}

export type CoordenadorNovo = ReturnType<typeof criarCoordenadorNovo>;
