import { readFileSync, existsSync, mkdirSync, renameSync, rmSync, openSync, writeSync, fsyncSync, closeSync } from "node:fs";
import { homedir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import type { Autor, Cobranca, EntradaLinha, EntradaLog } from "./tipos.js";
import { PROVEDORES, type Provedor } from "./motores/contrato.js";

export const RAIZ = join(dirname(fileURLToPath(import.meta.url)), "..");
/** Onde ficam config/ e data/. O app do Windows (RF-20) aponta para %APPDATA%\codefuse. */
export const DADOS = process.env.PAINEL_DADOS || RAIZ;

/** Uma conta de um provedor: a pasta com o login próprio (CLAUDE_CONFIG_DIR, CODEX_HOME, ...). */
export interface Perfil {
  id: string;
  nome: string;
  pasta: string;
  provedor: Provedor; // padrão "claude" (perfis.json antigo)
  padrao?: boolean; // conta que o dono marcou para projetos novos desta IA; uma por provedor
}

/** Uma IA trabalhando no projeto, com conta, conversa, fila e permissões próprias. */
export interface AgenteProjeto {
  provedor: Provedor;
  perfil: string; // id de uma conta do mesmo provedor; escolhida pelo usuário
  cobranca?: Cobranca; // RF-16; padrão assinatura
  isolar?: boolean; // false: nunca cria cópia isolada (worktree) quando outro agente trabalha na mesma pasta
}

export interface Projeto {
  id: string;
  nome: string;
  pasta: string;
  prioridade: number;
  agentes: AgenteProjeto[]; // o primeiro é o principal (rotas antigas e campos antigos do resumo)
  midia?: Partial<Record<"imagem" | "video", Provedor>>; // IA que faz imagem e vídeo; padrão imagem Codex, vídeo Claude
  orquestradorNovo?: boolean; // src/orquestra/: mapa, portão, ramo do plano e push; padrão desligado
  pushAutomatico?: boolean; // com o orquestrador novo: push na main depois do portão completo verde; padrão ligado
}

/** Chaves do orquestrador como valem: sem o orquestrador novo, nunca há push automático. */
export function chavesOrquestrador(p: Pick<Projeto, "orquestradorNovo" | "pushAutomatico">): { orquestradorNovo: boolean; pushAutomatico: boolean } {
  const orquestradorNovo = p.orquestradorNovo === true;
  return { orquestradorNovo, pushAutomatico: orquestradorNovo && p.pushAutomatico !== false };
}

/** O que sobrevive a reinícios do servidor, por agente de cada projeto (RF-08). */
export interface EstadoProjetoSalvo {
  sessionId?: string;
  log?: EntradaLog[]; // últimas 30
  pausa?: { ate: number; fila: string[] }; // RF-12: pausa por limite (ate 0: sem horário, espera o Retomar), sobrevive ao reinício
  copia?: string; // pasta da cópia isolada (git worktree) em uso por este agente
}

/** data/estado.json: projeto -> provedor -> estado. */
export type EstadoSalvo = Record<string, Partial<Record<Provedor, EstadoProjetoSalvo>>>;

const ehProvedor = (p: unknown): p is Provedor => PROVEDORES.includes(p as Provedor);

/** perfis.json antigo não tinha provedor: todas as contas eram do Claude. */
export function migrarPerfil(p: Perfil): Perfil {
  return { ...p, provedor: ehProvedor(p.provedor) ? p.provedor : "claude" };
}

/** projetos.json antigo tinha perfil e cobranca no projeto: vira um agente claude com eles. */
export function migrarProjeto(p: Projeto & { perfil?: string; cobranca?: Cobranca }): Projeto {
  if (Array.isArray(p.agentes)) return p;
  const { perfil, cobranca, ...resto } = p;
  return { ...resto, agentes: [{ provedor: "claude", perfil: perfil ?? "", ...(cobranca && { cobranca }) }] };
}

/** Autor de uma entrada sem autor (estado.json antigo): sai do tipo e do provedor do agente dono do log. */
export function autorPadrao(tipo: EntradaLog["tipo"], provedor: Provedor): Autor {
  return tipo === "voce" || tipo === "sistema" ? tipo : provedor;
}

/** estado.json antigo guardava o estado direto no projeto: era o do Claude. Entradas sem autor ganham o autor pelo tipo. */
export function migrarEstado(bruto: unknown): EstadoSalvo {
  const saida: EstadoSalvo = {};
  if (!bruto || typeof bruto !== "object") return saida;
  for (const [id, e] of Object.entries(bruto as Record<string, any>)) {
    if (!e || typeof e !== "object") continue;
    const porProvedor: EstadoSalvo[string] = Object.keys(e).some(ehProvedor) ? e : { claude: e };
    for (const [provedor, estado] of Object.entries(porProvedor) as [Provedor, EstadoProjetoSalvo][]) {
      if (Array.isArray(estado?.log)) estado.log = estado.log.map((x) => (x.autor ? x : { ...x, autor: autorPadrao(x.tipo, provedor) }));
    }
    saida[id] = porProvedor;
  }
  return saida;
}

/** Expande %VARIAVEL% (Windows), $VARIAVEL e ~ no início do caminho. */
export function expandirCaminho(caminho: string): string {
  return caminho
    .replace(/%([^%]+)%/g, (_, nome) => process.env[nome] ?? process.env[nome.toUpperCase()] ?? (nome.toUpperCase() === "USERPROFILE" ? homedir() : ""))
    .replace(/\$([A-Za-z_][A-Za-z0-9_]*)/g, (_, nome) => process.env[nome] ?? "")
    .replace(/^~(?=$|[\\/])/, homedir());
}

/** Grava num temporário e troca pelo arquivo: se o processo cair no meio, o arquivo antigo fica inteiro. */
export function gravarAtomico(arquivo: string, texto: string): void {
  mkdirSync(dirname(arquivo), { recursive: true });
  const temp = `${arquivo}.${process.pid}.tmp`;
  try {
    const fd = openSync(temp, "w");
    try {
      writeSync(fd, texto);
      fsyncSync(fd); // os dados chegam ao disco antes do rename: numa queda de energia não sobra arquivo vazio
    } finally {
      closeSync(fd);
    }
    renameSync(temp, arquivo);
  } catch (e) {
    rmSync(temp, { force: true });
    throw e;
  }
}

/** Texto do arquivo sem o BOM que o Bloco de Notas e o PowerShell 5.1 põem no UTF-8. */
function lerTexto(arquivo: string): string {
  const t = readFileSync(arquivo, "utf8");
  return t.charCodeAt(0) === 0xfeff ? t.slice(1) : t;
}

/**
 * JSON de data/: ausente é undefined; inválido é renomeado para <nome>.corrompido-<data> (o conteúdo fica guardado,
 * a próxima gravação não o apaga), avisa no log e devolve undefined.
 */
export function lerJsonDeDados(arquivo: string): unknown {
  if (!existsSync(arquivo)) return undefined;
  try {
    return JSON.parse(lerTexto(arquivo));
  } catch (e) {
    const copia = `${arquivo}.corrompido-${new Date().toISOString().replace(/[:.]/g, "-")}`;
    try {
      renameSync(arquivo, copia);
      console.error(`${arquivo} inválido (${(e as Error).message}). Guardado em ${copia}; começando sem ele.`);
    } catch (r) {
      console.error(`${arquivo} inválido e não deu para guardar uma cópia: ${(r as Error).message}.`);
    }
    return undefined;
  }
}

export type ArquivoConfig = "perfis.json" | "projetos.json";

/** Lista crua do arquivo (caminhos sem expandir). Arquivo ausente é lista vazia: o primeiro uso começa sem nada. */
export function lerConfig<T>(nome: ArquivoConfig): T[] {
  const arquivo = join(DADOS, "config", nome);
  if (!existsSync(arquivo)) return [];
  const lista = JSON.parse(lerTexto(arquivo));
  if (!Array.isArray(lista)) throw new Error(`config/${nome} deve ser uma lista.`);
  // Migração automática do formato antigo: quem lê já recebe o novo, e a próxima gravação o fixa no arquivo.
  return (nome === "perfis.json" ? lista.map(migrarPerfil) : lista.map(migrarProjeto)) as T[];
}

export function gravarConfig(nome: ArquivoConfig, lista: unknown[]): void {
  gravarAtomico(join(DADOS, "config", nome), JSON.stringify(lista, null, 2) + "\n");
}

export function carregarPerfis(): Perfil[] {
  return lerConfig<Perfil>("perfis.json").map((p) => ({ ...p, pasta: expandirCaminho(p.pasta) }));
}

export function carregarProjetos(): Projeto[] {
  return lerConfig<Projeto>("projetos.json")
    .map((p) => ({ ...p, pasta: expandirCaminho(p.pasta) }))
    .sort((a, b) => a.prioridade - b.prioridade);
}

/** Grava a conta (RF-10) ou o modo de cobrança (RF-16) de um agente de volta no projetos.json. */
export function salvarNoAgente(projetoId: string, provedor: Provedor, mudanca: Partial<Omit<AgenteProjeto, "provedor">>): void {
  const lista = lerConfig<Projeto>("projetos.json");
  const agente = lista.find((p) => p.id === projetoId)?.agentes.find((a) => a.provedor === provedor);
  if (!agente) return;
  Object.assign(agente, mudanca);
  gravarConfig("projetos.json", lista);
}

const ARQUIVO_ESTADO = join(DADOS, "data", "estado.json");

export function lerEstadoSalvo(): EstadoSalvo {
  return migrarEstado(lerJsonDeDados(ARQUIVO_ESTADO));
}

/** Nunca lança: chamado no meio dos turnos, uma falha de disco não pode derrubar a sessão. */
export function salvarEstado(estado: EstadoSalvo): void {
  try {
    gravarAtomico(ARQUIVO_ESTADO, JSON.stringify(estado, null, 2));
  } catch (e) {
    console.error(`Falha ao gravar data/estado.json: ${(e as Error).message}`);
  }
}

/** data/linha-do-tempo.json: projeto -> linha do tempo (EntradaLinha). Sem segredos: o texto já vem limpo do registrar. */
const ARQUIVO_LINHA = () => join(DADOS, "data", "linha-do-tempo.json");

export function lerLinhas(): Record<string, EntradaLinha[]> {
  const bruto = lerJsonDeDados(ARQUIVO_LINHA());
  const saida: Record<string, EntradaLinha[]> = {};
  if (!bruto || typeof bruto !== "object") return saida;
  for (const [id, l] of Object.entries(bruto)) if (Array.isArray(l)) saida[id] = l;
  return saida;
}

/** Nunca lança, como salvarEstado. */
export function salvarLinhas(linhas: Record<string, EntradaLinha[]>): void {
  try {
    gravarAtomico(ARQUIVO_LINHA(), JSON.stringify(linhas));
  } catch (e) {
    console.error(`Falha ao gravar data/linha-do-tempo.json: ${(e as Error).message}`);
  }
}

/** Assistente de voz: preferências em config/voz.json. */
export interface ConfigVoz {
  voz?: string;
  velocidade?: number;
  modeloAssistente?: string;
}

const ARQUIVO_VOZ = () => join(DADOS, "config", "voz.json");

export function lerConfigVoz(): ConfigVoz {
  try {
    return existsSync(ARQUIVO_VOZ()) ? (JSON.parse(lerTexto(ARQUIVO_VOZ())) ?? {}) : {};
  } catch {
    return {};
  }
}

/** Mescla a mudança no voz.json sem perder o que já estava lá. */
export function salvarConfigVoz(mudanca: Partial<ConfigVoz>): void {
  gravarAtomico(ARQUIVO_VOZ(), JSON.stringify({ ...lerConfigVoz(), ...mudanca }, null, 2) + "\n");
}

/** Histórico da conversa com o Fuseco, em data/fuseco.json. O data/jarvis.json da versão antiga é lido enquanto o novo não existe. */
const ARQUIVO_FUSECO = () => join(DADOS, "data", "fuseco.json");
const ARQUIVO_ANTIGO = () => join(DADOS, "data", "jarvis.json");

export function lerHistoricoJarvis<T>(): T[] {
  const arquivo = existsSync(ARQUIVO_FUSECO()) ? ARQUIVO_FUSECO() : ARQUIVO_ANTIGO();
  const h = (lerJsonDeDados(arquivo) as { historico?: unknown } | null | undefined)?.historico;
  return Array.isArray(h) ? h : [];
}

/**
 * Devolve true se havia preferências de uma versão anterior.
 * Primeira abertura desta versão: a voz salva antes passa para a padrão e "Jarvis", se estava salvo, para "Fuseco".
 * Só uma vez (marca em voz.json): a escolha feita depois disso fica.
 */
export function migrarVoz(): boolean {
  const c = lerConfigVoz() as ConfigVoz & { fuseco?: boolean; supertonic?: boolean; palavraAtivacao?: unknown };
  // 1.2: a Rafael soou arrastada para o dono; quem estava nela passa uma vez para a voz nova. Voltar a ela é escolha nas preferências.
  if (c.fuseco) {
    if (c.supertonic || c.voz !== "canora-rafael") return false;
    salvarConfigVoz({ voz: "super-3", supertonic: true } as Partial<ConfigVoz>);
    return true;
  }
  const havia = Object.keys(c).length > 0;
  const antiga = typeof c.palavraAtivacao === "string" && c.palavraAtivacao.trim().toLowerCase() === "jarvis";
  salvarConfigVoz({ voz: "super-3", fuseco: true, supertonic: true, ...(antiga && { palavraAtivacao: "Fuseco" }) } as Partial<ConfigVoz>);
  return havia;
}

export function salvarHistoricoJarvis(historico: unknown[]): void {
  gravarAtomico(ARQUIVO_FUSECO(), JSON.stringify({ historico }, null, 2));
}
