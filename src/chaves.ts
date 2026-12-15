import { Entry } from "@napi-rs/keyring";
import type { Provedor } from "./motores/contrato.js";

/**
 * Chaves de API por projeto no Gerenciador de Credenciais do Windows (RF-16).
 * A chave só sai daqui para o env da sessão na hora do turno: nunca vai para arquivo, log, estado.json, WebSocket ou HTTP.
 */
const SERVICO = "codefuse";
// Claude mantém o nome antigo (api:<projeto>); os outros provedores ganham o sufixo.
const entrada = (projetoId: string, provedor: Provedor) =>
  new Entry(SERVICO, provedor === "claude" ? `api:${projetoId}` : `api:${projetoId}:${provedor}`);

export function lerChave(projetoId: string, provedor: Provedor = "claude"): string | undefined {
  try {
    return entrada(projetoId, provedor).getPassword() ?? undefined;
  } catch {
    return undefined;
  }
}

export function gravarChave(projetoId: string, chave: string, provedor: Provedor = "claude"): void {
  entrada(projetoId, provedor).setPassword(chave);
}

/** Devolve false se não havia chave. Lança se o cofre falhar, para não mostrar "sem chave" com a chave ainda lá. */
export function apagarChave(projetoId: string, provedor: Provedor = "claude"): boolean {
  return entrada(projetoId, provedor).deletePassword();
}

/** Formato básico da chave de cada provedor (Anthropic, OpenAI, Gemini). Não confirma que a chave funciona. */
export const FORMATO_CHAVE: Record<Provedor, { regex: RegExp; dica: string }> = {
  claude: { regex: /^sk-ant-[A-Za-z0-9_-]{20,300}$/, dica: "Ela começa com sk-ant-." },
  codex: { regex: /^sk-[A-Za-z0-9_-]{20,300}$/, dica: "Ela começa com sk-." },
  antigravity: { regex: /^AIza[A-Za-z0-9_-]{30,60}$/, dica: "Ela começa com AIza." },
};

export function chaveValida(chave: unknown, provedor: Provedor = "claude"): chave is string {
  return typeof chave === "string" && FORMATO_CHAVE[provedor].regex.test(chave);
}

// Assistente de voz: chave do DeepSeek no mesmo cofre. Mesmas regras: nunca sai do servidor.
const entradaDeepSeek = () => new Entry(SERVICO, "deepseek");

export function lerChaveDeepSeek(): string | undefined {
  try {
    return entradaDeepSeek().getPassword() ?? undefined;
  } catch {
    return undefined;
  }
}

export function gravarChaveDeepSeek(chave: string): void {
  entradaDeepSeek().setPassword(chave);
}

export function apagarChaveDeepSeek(): boolean {
  return entradaDeepSeek().deletePassword();
}

/** Formato básico de uma chave do DeepSeek (sk-...). Não confirma que a chave funciona. */
export function chaveDeepSeekValida(chave: unknown): chave is string {
  return typeof chave === "string" && /^sk-[A-Za-z0-9_-]{16,200}$/.test(chave);
}

// Túnel para o super painel: chave fixa (PONTE_TOKEN) no mesmo cofre. Só vai no cabeçalho da conexão com o painel.
const entradaPonte = () => new Entry(SERVICO, "ponte");

export function lerChavePonte(): string | undefined {
  try {
    return entradaPonte().getPassword() ?? undefined;
  } catch {
    return undefined;
  }
}

export function gravarChavePonte(chave: string): void {
  entradaPonte().setPassword(chave);
}

export function apagarChavePonte(): boolean {
  return entradaPonte().deletePassword();
}

// Coordenador dos projetos: chave da Fusai (fai_live_...) no mesmo cofre. Mesmas regras: nunca sai do servidor.
const entradaFusai = () => new Entry(SERVICO, "fusai");

export function lerChaveFusai(): string | undefined {
  try {
    return entradaFusai().getPassword() ?? undefined;
  } catch {
    return undefined;
  }
}

export function gravarChaveFusai(chave: string): void {
  entradaFusai().setPassword(chave);
}

export function apagarChaveFusai(): boolean {
  return entradaFusai().deletePassword();
}

/** Formato básico de uma chave da Fusai (fai_live_... ou fai_test_...). Não confirma que a chave funciona. */
export function chaveFusaiValida(chave: unknown): chave is string {
  return typeof chave === "string" && /^fai_[A-Za-z0-9_-]{16,200}$/.test(chave);
}

// Transcrição pela internet (Groq ou OpenAI), opcional, no mesmo cofre. Mesmas regras: nunca sai do servidor.
const entradaTranscricao = () => new Entry(SERVICO, "transcricao");

export function lerChaveTranscricao(): string | undefined {
  try {
    return entradaTranscricao().getPassword() ?? undefined;
  } catch {
    return undefined;
  }
}

export function gravarChaveTranscricao(chave: string): void {
  entradaTranscricao().setPassword(chave);
}

export function apagarChaveTranscricao(): boolean {
  return entradaTranscricao().deletePassword();
}

// Voz do Gemini (Google AI Studio), opcional, no mesmo cofre. Mesmas regras: nunca sai do servidor.
const entradaGoogle = () => new Entry(SERVICO, "google-voz");

export function lerChaveGoogle(): string | undefined {
  try {
    return entradaGoogle().getPassword() ?? undefined;
  } catch {
    return undefined;
  }
}

// IAs grátis de reserva (NVIDIA, Groq, OpenRouter) no mesmo cofre. Mesmas regras: nunca sai do servidor.
export type ServicoGratis = "nvidia" | "groq" | "openrouter";
const entradaGratis = (s: ServicoGratis) => new Entry(SERVICO, `gratis:${s}`);

export function lerChaveGratis(s: ServicoGratis): string | undefined {
  try {
    return entradaGratis(s).getPassword() ?? undefined;
  } catch {
    return undefined;
  }
}

export function gravarChaveGoogle(chave: string): void {
  entradaGoogle().setPassword(chave);
}

export function apagarChaveGoogle(): boolean {
  return entradaGoogle().deletePassword();
}

export function gravarChaveGratis(s: ServicoGratis, chave: string): void {
  entradaGratis(s).setPassword(chave);
}

export function apagarChaveGratis(s: ServicoGratis): boolean {
  return entradaGratis(s).deletePassword();
}

/** Formato básico de cada chave grátis. Não confirma que a chave funciona. */
export const FORMATO_GRATIS: Record<ServicoGratis, { regex: RegExp; dica: string }> = {
  nvidia: { regex: /^nvapi-[A-Za-z0-9_-]{20,200}$/, dica: "Ela começa com nvapi-." },
  groq: { regex: /^gsk_[A-Za-z0-9]{20,200}$/, dica: "Ela começa com gsk_." },
  openrouter: { regex: /^sk-or-[A-Za-z0-9_-]{20,200}$/, dica: "Ela começa com sk-or-." },
};
