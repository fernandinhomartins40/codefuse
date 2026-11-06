import { existsSync, readdirSync, mkdirSync, copyFileSync } from "node:fs";
import { join } from "node:path";
/** Só a pasta importa aqui: serve para Perfil e para ContaMotor. */
type ComPasta = { pasta: string };

/**
 * process.env sem as variáveis em `remover` (nomes em maiúsculas; o Windows ignora a caixa) e sem as de uma sessão do
 * Claude Code que abriu o codefuse (CLAUDECODE, CLAUDE_CODE_*: identidade, IDE, socket, Bedrock/Vertex), para a sessão
 * filha não herdar a sessão mãe. CLAUDE_CODE_GIT_BASH_PATH fica: é configuração da máquina, o Claude Code no Windows precisa dela.
 */
export function ambienteLimpo(remover: string[]): Record<string, string> {
  const fora = new Set(remover);
  const env: Record<string, string> = {};
  for (const [chave, valor] of Object.entries(process.env)) {
    const K = chave.toUpperCase();
    const herdada = (K === "CLAUDECODE" || K.startsWith("CLAUDE_CODE_")) && K !== "CLAUDE_CODE_GIT_BASH_PATH";
    if (valor !== undefined && !fora.has(K) && !herdada) env[chave] = valor;
  }
  return env;
}

/**
 * Ambiente do processo do Claude Code para um perfil (RF-02, RF-06).
 * A opção env do SDK substitui o ambiente inteiro, então partimos de uma cópia de process.env.
 * - CLAUDE_CONFIG_DIR aponta para a pasta da conta (cada pasta tem seu próprio login OAuth).
 * - Variáveis de chave e token são removidas para a cobrança ficar na assinatura.
 * - ANTHROPIC_BASE_URL e ANTHROPIC_CUSTOM_HEADERS saem: mandariam o token da conta para outro host (R1-08).
 * - Só em modo api (RF-16) entra ANTHROPIC_API_KEY, com a chave do projeto lida do Gerenciador de Credenciais.
 */
export function ambienteDoPerfil(perfil: ComPasta, chaveApi?: string): Record<string, string> {
  const env = ambienteLimpo([
    "ANTHROPIC_API_KEY",
    "ANTHROPIC_AUTH_TOKEN",
    "CLAUDE_CODE_OAUTH_TOKEN",
    "CLAUDE_CONFIG_DIR",
    "ANTHROPIC_BASE_URL",
    "ANTHROPIC_CUSTOM_HEADERS",
  ]);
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
