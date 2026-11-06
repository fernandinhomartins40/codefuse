// Login de uma conta pela tela: abre uma janela do PowerShell rodando o comando de login do motor (ex.: `claude auth
// login` com o CLAUDE_CONFIG_DIR da conta) e avisa quando o arquivo de login do motor aparece. Nunca lê o arquivo.
import { spawn, execFile } from "node:child_process";
import { existsSync, mkdirSync } from "node:fs";
import { createRequire } from "node:module";
import { delimiter, dirname, join } from "node:path";
import type { Perfil } from "./config.js";
import { NOME_PROVEDOR, type ComandoLogin as ComandoDoMotor } from "./motores/contrato.js";

const PACOTE_EXE = "@anthropic-ai/claude-agent-sdk-win32-x64/package.json";

/** CLAUDE_EXECUTAVEL (app empacotado), senão `claude` no PATH, senão o claude.exe que vem com o SDK. */
export function acharClaude(env: NodeJS.ProcessEnv = process.env, pacote = PACOTE_EXE): string | undefined {
  if (env.CLAUDE_EXECUTAVEL && existsSync(env.CLAUDE_EXECUTAVEL)) return env.CLAUDE_EXECUTAVEL;
  for (const dir of (env.PATH ?? env.Path ?? "").split(delimiter)) {
    if (!dir) continue;
    for (const nome of ["claude.exe", "claude.cmd"]) {
      const arquivo = join(dir.replace(/"/g, ""), nome);
      if (existsSync(arquivo)) return arquivo;
    }
  }
  try {
    const exe = join(dirname(createRequire(import.meta.url).resolve(pacote)), "claude.exe");
    if (existsSync(exe)) return exe;
  } catch {
    // pacote ausente (outro sistema ou instalação incompleta)
  }
  return undefined;
}

// O PowerShell trata ' ‘ ’ ‚ ‛ como aspa simples: dobrar todas (ex.: "Casa d’Ana").
const aspas =(t: string) => `'${t.replace(/['‘’‚‛]/g, "$&$&")}'`;

/** Argumento simples vai como está; o resto entre aspas simples. */
const argumento = (a: string) => (/^[\w.:=/-]+$/.test(a) ? a : aspas(a));

/** Script do PowerShell da janela de login. Textos explícitos: o usuário precisa saber qual conta está entrando. */
export function scriptLogin(nomeConta: string, exe: string, args = ["auth", "login", "--claudeai"], nomeProvedor = "Claude"): string {
  const aviso = `codefuse: entrar na conta ${nomeConta}. O navegador vai abrir; entre com a conta ${nomeProvedor} que deve ficar em ${nomeConta}. Esta janela fecha sozinha quando terminar.`;
  return [
    `$Host.UI.RawUI.WindowTitle = ${aspas(`codefuse: entrar na conta ${nomeConta}`)}`,
    `Write-Host ${aspas(aviso)} -ForegroundColor Cyan`,
    `Write-Host ${aspas(`Se o navegador já estiver em outra conta ${nomeProvedor}, saia dela antes ou copie o link para uma janela anônima.`)} -ForegroundColor Yellow`,
    [`&`, aspas(exe), ...args.map(argumento)].join(" "),
    `if ($LASTEXITCODE -eq 0) { Write-Host 'Pronto, pode fechar. A janela fecha em 5 segundos.' -ForegroundColor Green; Start-Sleep -Seconds 5; exit 0 }`,
    `Write-Host 'O login não terminou. Feche esta janela e tente de novo pelo codefuse.' -ForegroundColor Red`,
  ].join("\n");
}

export interface ComandoLogin {
  arquivo: string;
  linha: string; // argumentos do powershell.exe externo, já montados (windowsVerbatimArguments)
  script: string;
  env: Record<string, string>; // o do motor: sem chaves nem tokens, com a pasta da conta (CLAUDE_CONFIG_DIR, CODEX_HOME, ...)
}

const codificar = (script: string) => Buffer.from(script, "utf16le").toString("base64");

/**
 * Um PowerShell oculto abre a janela de login com Start-Process (janela visível) e espera ela fechar: o fim dele é o
 * fim do login, e `taskkill /t` nele fecha a janela junto. Não usar `cmd /c start`: com windowsHide o `start` herda
 * a janela oculta e o login roda invisível, sem abrir o navegador. Scripts em -EncodedCommand: nenhum nome quebra as aspas.
 * WaitForExit e não -Wait: o -Wait espera também os netos (o navegador aberto pelo login), atrasando o fim em até 10 min.
 */
export function comandoLogin(perfil: Perfil, c: ComandoDoMotor): ComandoLogin {
  const script = scriptLogin(perfil.nome, c.exe, c.args, NOME_PROVEDOR[perfil.provedor]);
  const abrir = `$p = Start-Process powershell.exe -PassThru -ArgumentList '-NoProfile','-NoExit','-EncodedCommand','${codificar(script)}'; $p.WaitForExit()`;
  return {
    arquivo: "powershell.exe",
    linha: `-NoProfile -NonInteractive -EncodedCommand ${codificar(abrir)}`,
    script,
    env: c.env,
  };
}

const INTERVALO = 2_000;
const LIMITE = 10 * 60_000;

/**
 * Abre a janela e observa o login. Devolve a função que cancela (fecha a janela e para de observar).
 * logado: existência do arquivo de login do motor; null quando o provedor não tem arquivo (só o fim da janela conclui).
 */
export function abrirLogin(
  perfil: Perfil,
  c: ComandoLogin,
  aoLogar: () => void,
  aoTerminar: () => void,
  logado: () => boolean | null,
): () => void {
  mkdirSync(perfil.pasta, { recursive: true });
  const filho = spawn(c.arquivo, [c.linha], { env: c.env, windowsVerbatimArguments: true, windowsHide: true, stdio: "ignore" });
  let ativo = true;
  const jaLogado = logado() !== false; // conta já logada ou sem como conferir: só o fim da janela conclui
  const parar = () => {
    if (!ativo) return;
    ativo = false;
    clearInterval(timer);
    clearTimeout(prazo);
    aoTerminar();
  };
  const conferir = (fim = false) => {
    if (ativo && (fim || !jaLogado) && logado() !== false) {
      aoLogar();
      parar();
    }
  };
  const timer = setInterval(() => conferir(), INTERVALO).unref();
  const prazo = setTimeout(parar, LIMITE).unref();
  filho.on("error", (e) => {
    console.error(`Falha ao abrir o login de ${perfil.nome}: ${e.message}`);
    parar();
  });
  filho.on("exit", () => {
    conferir(true);
    parar();
  });
  return () => {
    if (ativo && filho.pid) execFile("taskkill", ["/pid", String(filho.pid), "/t", "/f"], () => {});
    parar();
  };
}
