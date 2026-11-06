import { existsSync, readdirSync, mkdirSync, copyFileSync } from "node:fs";
import { join } from "node:path";
/** Só a pasta importa aqui: serve para Perfil e para ContaMotor. */
type ComPasta = { pasta: string };

/**
 * Ambiente do processo do Claude Code para um perfil (RF-02, RF-06).
 * A opção env do SDK substitui o ambiente inteiro, então partimos de uma cópia de process.env.
 * - CLAUDE_CONFIG_DIR aponta para a pasta da conta (cada pasta tem seu próprio login OAuth).
 * - Variáveis de chave e token são removidas para a cobrança ficar na assinatura.
 * - Só em modo api (RF-16) entra ANTHROPIC_API_KEY, com a chave do projeto lida do Gerenciador de Credenciais.
 */
export function ambienteDoPerfil(perfil: ComPasta, chaveApi?: string): Record<string, string> {
  const env: Record<string, string> = {};
  for (const [chave, valor] of Object.entries(process.env)) {
    if (valor !== undefined) env[chave] = valor;
  }
  delete env.ANTHROPIC_API_KEY;
  delete env.ANTHROPIC_AUTH_TOKEN;
  delete env.CLAUDE_CODE_OAUTH_TOKEN;
  env.CLAUDE_CONFIG_DIR = perfil.pasta;
  env.CLAUDE_AGENT_SDK_CLIENT_APP = "codefuse/1.0";
  if (chaveApi) env.ANTHROPIC_API_KEY = chaveApi;
  return env;
}

/**
 * Indica se o perfil parece logado (RF-04). No Windows o login fica em
 * .credentials.json na pasta do perfil. Só verifica a existência; nunca lê o conteúdo.
 */
export function perfilLogado(perfil: ComPasta): boolean {
  return existsSync(join(perfil.pasta, ".credentials.json"));
}

/**
 * O histórico de uma sessão fica na pasta do perfil
 * (<pasta>/projects/<pasta-do-projeto>/<sessionId>.jsonl). Ao trocar a conta
 * de um projeto, copiamos esse arquivo para o novo perfil para a conversa
 * continuar de onde parou (RF-10).
 */
export function copiarHistoricoDaSessao(sessionId: string, de: ComPasta, para: ComPasta): boolean {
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
