import { Entry } from "@napi-rs/keyring";

/**
 * Chaves de API por projeto no Gerenciador de Credenciais do Windows (RF-16).
 * A chave só sai daqui para o env da sessão na hora do turno: nunca vai para arquivo, log, estado.json, WebSocket ou HTTP.
 */
const SERVICO = "Painel Claude";
const entrada = (projetoId: string) => new Entry(SERVICO, `api:${projetoId}`);

export function lerChave(projetoId: string): string | undefined {
  try {
    return entrada(projetoId).getPassword() ?? undefined;
  } catch {
    return undefined;
  }
}

export function gravarChave(projetoId: string, chave: string): void {
  entrada(projetoId).setPassword(chave);
}

/** Devolve false se não havia chave. Lança se o cofre falhar, para não mostrar "sem chave" com a chave ainda lá. */
export function apagarChave(projetoId: string): boolean {
  return entrada(projetoId).deletePassword();
}

/** Formato básico de uma chave da Anthropic. Não confirma que a chave funciona. */
export function chaveValida(chave: unknown): chave is string {
  return typeof chave === "string" && /^sk-ant-[A-Za-z0-9_-]{20,300}$/.test(chave);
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
