import { existsSync, readdirSync, mkdirSync, copyFileSync } from "node:fs";
import { join } from "node:path";
import type { Perfil } from "./config.js";

/**
 * Ambiente do processo do Claude Code para um perfil.
 * - CLAUDE_CONFIG_DIR aponta para a pasta da conta (cada pasta tem seu proprio login OAuth).
 * - Variaveis de chave de API sao removidas para a cobranca ficar na assinatura.
 */
export function ambienteDoPerfil(perfil: Perfil): Record<string, string> {
  const env: Record<string, string> = {};
  for (const [chave, valor] of Object.entries(process.env)) {
    if (valor !== undefined) env[chave] = valor;
  }
  delete env.ANTHROPIC_API_KEY;
  delete env.ANTHROPIC_AUTH_TOKEN;
  delete env.CLAUDE_CODE_OAUTH_TOKEN;
  env.CLAUDE_CONFIG_DIR = perfil.pasta;
  env.CLAUDE_AGENT_SDK_CLIENT_APP = "painel-claude/1.0";
  return env;
}

/**
 * Indica se o perfil parece logado. No Windows e no Linux o login fica em
 * .credentials.json dentro da pasta do perfil. (No macOS fica no Keychain,
 * entao este teste nao vale la.)
 */
export function perfilLogado(perfil: Perfil): boolean {
  return existsSync(join(perfil.pasta, ".credentials.json"));
}

/**
 * O historico de uma sessao fica dentro da pasta do perfil
 * (<pasta>/projects/<pasta-do-projeto>/<sessionId>.jsonl). Ao trocar a conta
 * de um projeto, copiamos esse arquivo para o novo perfil para a conversa
 * continuar de onde parou.
 */
export function copiarHistoricoDaSessao(sessionId: string, de: Perfil, para: Perfil): boolean {
  const origemProjetos = join(de.pasta, "projects");
  if (!existsSync(origemProjetos)) return false;
  for (const subpasta of readdirSync(origemProjetos)) {
    const arquivo = join(origemProjetos, subpasta, `${sessionId}.jsonl`);
    if (!existsSync(arquivo)) continue;
    const destino = join(para.pasta, "projects", subpasta);
    mkdirSync(destino, { recursive: true });
    copyFileSync(arquivo, join(destino, `${sessionId}.jsonl`));
    return true;
  }
  return false;
}
