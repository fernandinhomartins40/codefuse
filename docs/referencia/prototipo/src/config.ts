import { readFileSync, writeFileSync, existsSync, mkdirSync } from "node:fs";
import { homedir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

export const RAIZ = join(dirname(fileURLToPath(import.meta.url)), "..");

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
}

/** Expande %VARIAVEL% (Windows), $VARIAVEL e ~ no inicio do caminho. */
export function expandirCaminho(caminho: string): string {
  return caminho
    .replace(/%([^%]+)%/g, (_, nome) => process.env[nome] ?? process.env[nome.toUpperCase()] ?? (nome.toUpperCase() === "USERPROFILE" ? homedir() : ""))
    .replace(/\$([A-Za-z_][A-Za-z0-9_]*)/g, (_, nome) => process.env[nome] ?? "")
    .replace(/^~(?=$|[\\/])/, homedir());
}

function lerJson<T>(arquivo: string): T {
  return JSON.parse(readFileSync(join(RAIZ, arquivo), "utf8")) as T;
}

export function carregarPerfis(): Perfil[] {
  return lerJson<Perfil[]>("config/perfis.json").map((p) => ({ ...p, pasta: expandirCaminho(p.pasta) }));
}

export function carregarProjetos(): Projeto[] {
  return lerJson<Projeto[]>("config/projetos.json")
    .map((p) => ({ ...p, pasta: expandirCaminho(p.pasta) }))
    .sort((a, b) => a.prioridade - b.prioridade);
}

/** Salva o perfil escolhido para um projeto de volta no projetos.json. */
export function salvarPerfilDoProjeto(projetoId: string, perfilId: string): void {
  const arquivo = join(RAIZ, "config/projetos.json");
  const lista = JSON.parse(readFileSync(arquivo, "utf8")) as Projeto[];
  const projeto = lista.find((p) => p.id === projetoId);
  if (!projeto) return;
  projeto.perfil = perfilId;
  writeFileSync(arquivo, JSON.stringify(lista, null, 2) + "\n");
}

/** Estado que sobrevive a reinicios do painel: o ID da sessao de cada projeto. */
const ARQUIVO_ESTADO = join(RAIZ, "data/estado.json");

export function lerEstadoSalvo(): Record<string, { sessionId?: string }> {
  if (!existsSync(ARQUIVO_ESTADO)) return {};
  try {
    return JSON.parse(readFileSync(ARQUIVO_ESTADO, "utf8"));
  } catch {
    return {};
  }
}

export function salvarEstado(estado: Record<string, { sessionId?: string }>): void {
  mkdirSync(dirname(ARQUIVO_ESTADO), { recursive: true });
  writeFileSync(ARQUIVO_ESTADO, JSON.stringify(estado, null, 2));
}
