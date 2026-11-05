import { readFileSync, writeFileSync, existsSync, mkdirSync, renameSync, rmSync } from "node:fs";
import { homedir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import type { Cobranca, EntradaLog } from "./tipos.js";

export const RAIZ = join(dirname(fileURLToPath(import.meta.url)), "..");
/** Onde ficam config/ e data/. O app do Windows (RF-20) aponta para %APPDATA%\Painel Claude. */
export const DADOS = process.env.PAINEL_DADOS || RAIZ;

export interface Perfil {
  id: string;
  nome: string;
  pasta: string;
}

export interface Projeto {
  id: string;
  nome: string;
  pasta: string;
  perfil: string;
  prioridade: number;
  cobranca?: Cobranca; // RF-16; padrão assinatura
}

/** O que sobrevive a reinícios do servidor, por projeto (RF-08). */
export interface EstadoProjetoSalvo {
  sessionId?: string;
  log?: EntradaLog[]; // últimas 30
  pausa?: { ate: number; fila: string[] }; // RF-12: pausa por limite com horário, para a retomada sobreviver ao reinício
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
    writeFileSync(temp, texto);
    renameSync(temp, arquivo);
  } catch (e) {
    rmSync(temp, { force: true });
    throw e;
  }
}

export type ArquivoConfig = "perfis.json" | "projetos.json";

/** Lista crua do arquivo (caminhos sem expandir). Arquivo ausente é lista vazia: o primeiro uso começa sem nada. */
export function lerConfig<T>(nome: ArquivoConfig): T[] {
  const arquivo = join(DADOS, "config", nome);
  if (!existsSync(arquivo)) return [];
  const lista = JSON.parse(readFileSync(arquivo, "utf8"));
  if (!Array.isArray(lista)) throw new Error(`config/${nome} deve ser uma lista.`);
  return lista as T[];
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

/** Grava a conta (RF-10) ou o modo de cobrança (RF-16) de um projeto de volta no projetos.json. */
export function salvarNoProjeto(projetoId: string, mudanca: Partial<Omit<Projeto, "id">>): void {
  const lista = lerConfig<Projeto>("projetos.json");
  const projeto = lista.find((p) => p.id === projetoId);
  if (!projeto) return;
  Object.assign(projeto, mudanca);
  gravarConfig("projetos.json", lista);
}

const ARQUIVO_ESTADO = join(DADOS, "data", "estado.json");

export function lerEstadoSalvo(): Record<string, EstadoProjetoSalvo> {
  if (!existsSync(ARQUIVO_ESTADO)) return {};
  try {
    return JSON.parse(readFileSync(ARQUIVO_ESTADO, "utf8"));
  } catch {
    return {};
  }
}

/** Nunca lança: chamado no meio dos turnos, uma falha de disco não pode derrubar a sessão. */
export function salvarEstado(estado: Record<string, EstadoProjetoSalvo>): void {
  try {
    gravarAtomico(ARQUIVO_ESTADO, JSON.stringify(estado, null, 2));
  } catch (e) {
    console.error(`Falha ao gravar data/estado.json: ${(e as Error).message}`);
  }
}

/**
 * RF-18: perfil fixo do roteador de voz, em config/voz.json { "perfilRoteador": "<id>" }.
 * Sem arquivo, o primeiro perfil logado. Nunca escolhido pelo limite restante.
 */
export function perfilDoRoteador(perfis: Perfil[], logado: (p: Perfil) => boolean): Perfil | undefined {
  const arquivo = join(DADOS, "config", "voz.json");
  let id: unknown;
  try {
    if (existsSync(arquivo)) id = JSON.parse(readFileSync(arquivo, "utf8"))?.perfilRoteador;
  } catch {
    console.error("config/voz.json inválido; usando o primeiro perfil logado.");
  }
  return typeof id === "string" ? perfis.find((p) => p.id === id) : perfis.find(logado);
}

/** Assistente de voz: preferências em config/voz.json, ao lado do perfilRoteador. */
export interface ConfigVoz {
  perfilRoteador?: string;
  voz?: string;
  velocidade?: number;
  modeloAssistente?: string;
}

const ARQUIVO_VOZ = () => join(DADOS, "config", "voz.json");

export function lerConfigVoz(): ConfigVoz {
  try {
    return existsSync(ARQUIVO_VOZ()) ? (JSON.parse(readFileSync(ARQUIVO_VOZ(), "utf8")) ?? {}) : {};
  } catch {
    return {};
  }
}

/** Mescla a mudança no voz.json sem perder o que já estava lá. */
export function salvarConfigVoz(mudanca: Partial<ConfigVoz>): void {
  gravarAtomico(ARQUIVO_VOZ(), JSON.stringify({ ...lerConfigVoz(), ...mudanca }, null, 2) + "\n");
}

/** Histórico da conversa com o assistente, em data/jarvis.json. */
const ARQUIVO_JARVIS = () => join(DADOS, "data", "jarvis.json");

export function lerHistoricoJarvis<T>(): T[] {
  try {
    const h = JSON.parse(readFileSync(ARQUIVO_JARVIS(), "utf8"))?.historico;
    return Array.isArray(h) ? h : [];
  } catch {
    return [];
  }
}

export function salvarHistoricoJarvis(historico: unknown[]): void {
  gravarAtomico(ARQUIVO_JARVIS(), JSON.stringify({ historico }, null, 2));
}
