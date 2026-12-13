// App do Windows (RF-20): sobe o servidor no próprio processo e mostra o painel numa janela com bandeja.
import { app, BrowserWindow, Menu, Tray, dialog, ipcMain, screen, session, shell, type Rectangle } from "electron";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { createServer } from "node:net";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { Worker } from "node:worker_threads";
import { migrarDados, pastaDeDados } from "./migracao.js";

const PORTA = Number(process.env.PORTA ?? 4777);
const ORIGEM = `http://127.0.0.1:${PORTA}`;
const RAIZ_APP = app.getAppPath(); // app.asar no app empacotado; a raiz do projeto em `npm run app`
const RAIZ_DESEMPACOTADA = RAIZ_APP.replace(/app\.asar$/, "app.asar.unpacked");
const ICONE = join(RAIZ_APP, "build", "icon.ico");
const ARG_OCULTO = "--oculto"; // passado ao iniciar com o Windows: abre direto na bandeja
const AUMID = "com.codefuse.app"; // igual ao appId do electron-builder, para as notificações saírem com o nome do atalho

let janela: BrowserWindow | null = null;
let bandeja: Tray | null = null;
let saindo = false;
let encerrado = false;
let servidor: { encerrar?: () => Promise<void> } | null = null;
let avisouBandeja = false;
let janelaPronta = false;
const ESPERA_JANELA_MS = 20_000;

// O app mudou de nome, a pasta de dados não: contas, projetos e preferências continuam em %APPDATA%\codefuse.
// PAINEL_DADOS definido (testes, instalação portátil) leva também janela.json, cache e trava de instância única para lá.
app.setPath("userData", pastaDeDados(app.getPath("appData")));

if (!app.requestSingleInstanceLock()) {
  app.exit(0);
} else {
  app.on("second-instance", () => mostrar());
  app.setAppUserModelId(AUMID);
  Menu.setApplicationMenu(null);
  app.whenReady().then(iniciar, (e) => falhar(`Falha ao iniciar: ${(e as Error).message}`));
}

function falhar(mensagem: string): void {
  dialog.showMessageBoxSync({ type: "error", title: "Fuseco", message: mensagem });
  encerrado = true;
  app.exit(1);
}

async function iniciar(): Promise<void> {
  const dados = app.getPath("userData");
  // Com PAINEL_DADOS (testes, portátil) só migra de PAINEL_DADOS_ANTIGOS: a pasta antiga do usuário fica fora.
  const antiga = process.env.PAINEL_DADOS_ANTIGOS ?? (process.env.PAINEL_DADOS ? undefined : join(app.getPath("appData"), "Painel Claude"));
  try {
    if (antiga) await migrarDados(antiga, dados);
  } catch (e) {
    // Seguir criaria uma config/ com os exemplos, e a migração não rodaria mais.
    return falhar(`Não deu para copiar os dados de ${antiga}: ${(e as Error).message}`);
  }
  process.env.PAINEL_DADOS = dados; // o mesmo valor quando já veio definido (setPath acima)
  process.env.PAINEL_MODELOS ??= join(dados, "modelos");
  // O SDK não sabe sair do asar: aponta para o claude.exe desempacotado (CLAUDE_EXECUTAVEL já é lido em sessoes.ts).
  const claudeExe = join(RAIZ_DESEMPACOTADA, "node_modules", "@anthropic-ai", "claude-agent-sdk-win32-x64", "claude.exe");
  if (!process.env.CLAUDE_EXECUTAVEL && existsSync(claudeExe)) process.env.CLAUDE_EXECUTAVEL = claudeExe;
  const codexExe = join(RAIZ_DESEMPACOTADA, "node_modules", "@openai", "codex-win32-x64", "vendor", "x86_64-pc-windows-msvc", "bin", "codex.exe");
  if (!process.env.CODEX_EXECUTAVEL && existsSync(codexExe)) process.env.CODEX_EXECUTAVEL = codexExe;
  copiarExemplos(dados);
  if (process.argv.includes("--diagnostico")) diagnosticar(claudeExe, codexExe);

  if (!(await portaLivre())) {
    return falhar(`A porta ${PORTA} já está em uso. Feche o outro Fuseco (ou o npm start) e abra de novo.`);
  }
  try {
    servidor = await import(pathToFileURL(join(RAIZ_APP, "dist", "servidor.js")).href);
  } catch (e) {
    return falhar(`O servidor não subiu: ${(e as Error).message}\n\nConfira os arquivos em ${join(dados, "config")}.`);
  }

  permitirSoOrigemLocal();
  ipcMain.handle("escolher-pasta", async (ev) => {
    if (!janela || !ehLocal(ev.senderFrame?.url ?? "")) return null;
    const r = await dialog.showOpenDialog(janela, { properties: ["openDirectory"] });
    return r.canceled ? null : (r.filePaths[0] ?? null);
  });
  criarBandeja();
  criarJanela(!process.argv.includes(ARG_OCULTO));
  iniciarAtalhoGlobal();
}

/** Primeiro uso: copia os exemplos de config/ para a pasta de dados, sem sobrescrever. */
function copiarExemplos(dados: string): void {
  const destino = join(dados, "config");
  mkdirSync(destino, { recursive: true });
  for (const nome of ["perfis.json", "projetos.json"]) {
    const arquivo = join(destino, nome);
    if (!existsSync(arquivo)) writeFileSync(arquivo, readFileSync(join(RAIZ_APP, "config", nome)));
  }
}

function portaLivre(): Promise<boolean> {
  return new Promise((resolve) => {
    const teste = createServer()
      .once("error", () => resolve(false))
      .once("listening", () => teste.close(() => resolve(true)))
      .listen(PORTA, "127.0.0.1");
  });
}

const ehLocal = (url: string) => {
  try {
    return new URL(url).origin === ORIGEM;
  } catch {
    return false;
  }
};

/** Microfone (só áudio) e notificações, e só para o próprio painel. */
function permitirSoOrigemLocal(): void {
  const s = session.defaultSession;
  s.setPermissionRequestHandler((_wc, permissao, responder, detalhes) => {
    const audio = permissao === "media" && (detalhes as { mediaTypes?: string[] }).mediaTypes?.every((t) => t === "audio");
    responder(ehLocal(detalhes.requestingUrl) && (audio === true || permissao === "notifications"));
  });
  s.setPermissionCheckHandler((_wc, permissao, origem) => ehLocal(origem) && (permissao === "media" || permissao === "notifications"));
}

// Tamanho e posição da janela entre aberturas.
const ARQUIVO_JANELA = () => join(app.getPath("userData"), "janela.json");
type EstadoJanela = Partial<Rectangle> & { maximizada?: boolean };

function lerEstadoJanela(): EstadoJanela {
  try {
    const e = JSON.parse(readFileSync(ARQUIVO_JANELA(), "utf8")) as EstadoJanela;
    // Monitor desconectado: esquece a posição e deixa o Windows centralizar.
    const visivel = screen.getAllDisplays().some(({ workArea: a }) =>
      e.x !== undefined && e.y !== undefined && e.x < a.x + a.width && e.x + (e.width ?? 0) > a.x && e.y < a.y + a.height && e.y + 40 > a.y,
    );
    return visivel ? e : { width: e.width, height: e.height, maximizada: e.maximizada };
  } catch {
    return {};
  }
}

function salvarEstadoJanela(): void {
  if (!janela) return;
  try {
    writeFileSync(ARQUIVO_JANELA(), JSON.stringify({ ...janela.getNormalBounds(), maximizada: janela.isMaximized() }));
  } catch (e) {
    console.error("Não foi possível guardar a posição da janela:", e);
  }
}

function criarJanela(visivel: boolean): void {
  const e = lerEstadoJanela();
  janela = new BrowserWindow({
    title: "Fuseco",
    icon: ICONE,
    x: e.x,
    y: e.y,
    width: e.width ?? 1280,
    height: e.height ?? 820,
    minWidth: 480,
    minHeight: 360,
    show: false,
    backgroundColor: "#0E1013",
    autoHideMenuBar: true,
    // A voz do assistente e os avisos tocam sem esperar um clique na página.
    webPreferences: { preload: join(RAIZ_APP, "electron", "preload.cjs"), backgroundThrottling: false, contextIsolation: true, sandbox: true, autoplayPolicy: "no-user-gesture-required" },
  });
  if (e.maximizada) janela.maximize();
  janela.once("ready-to-show", () => {
    janelaPronta = true;
    if (visivel) janela?.show();
  });
  // O Controle Inteligente de Aplicativos pode bloquear o ffmpeg.dll sem assinatura: o servidor sobe, mas a janela nunca aparece.
  if (visivel) setTimeout(avisarSemJanela, ESPERA_JANELA_MS);
  // Mantém o título fixo em vez do <title> da página.
  janela.on("page-title-updated", (ev) => ev.preventDefault());

  const wc = janela.webContents;
  wc.setWindowOpenHandler(({ url }) => {
    if (/^https?:/i.test(url) && !ehLocal(url)) void shell.openExternal(url);
    return { action: "deny" };
  });
  wc.on("will-navigate", (ev, url) => {
    if (ehLocal(url)) return;
    ev.preventDefault();
    if (/^https?:/i.test(url)) void shell.openExternal(url);
  });
  // O servidor pode ainda estar abrindo a porta no primeiro carregamento.
  wc.on("did-fail-load", (_ev, _codigo, _desc, _url, principal) => {
    if (principal) setTimeout(() => janela?.loadURL(ORIGEM), 1000);
  });

  // backgroundThrottling desligado (a voz segue na bandeja) deixa a página "visível" sempre: avisa quando parar as animações.
  const ocultar = (oculta: boolean) =>
    void janela?.webContents.executeJavaScript(`document.documentElement.toggleAttribute("data-oculta", ${oculta}); document.dispatchEvent(new Event("visibilitychange"))`).catch(() => {});
  for (const ev of ["hide", "minimize"] as const) janela.on(ev as "hide", () => ocultar(true));
  for (const ev of ["show", "restore"] as const) janela.on(ev as "show", () => ocultar(false));

  janela.on("close", (ev) => {
    salvarEstadoJanela();
    if (saindo) return;
    // Fechar só esconde: os projetos continuam rodando.
    ev.preventDefault();
    janela?.hide();
    if (!avisouBandeja) {
      avisouBandeja = true;
      bandeja?.displayBalloon({ title: "Fuseco", content: "O Fuseco continua na bandeja. Para encerrar, use Sair no menu do ícone." });
    }
  });
  void janela.loadURL(ORIGEM);
}

function avisarSemJanela(): void {
  if (janelaPronta || saindo) return;
  void shell.openExternal(ORIGEM);
  void dialog.showMessageBox({
    type: "warning",
    title: "Fuseco",
    message: "A janela do Fuseco não abriu. O painel foi aberto no navegador.",
    detail:
      "O Windows pode estar bloqueando o app por falta de assinatura digital (Controle Inteligente de Aplicativos, em Segurança do Windows). Os projetos funcionam normalmente pelo navegador, em " +
      ORIGEM +
      ", e o Fuseco continua na bandeja.",
  });
}

function mostrar(): void {
  if (!janela) return;
  if (!janelaPronta) return void shell.openExternal(ORIGEM); // sem janela (ver avisarSemJanela), o navegador é o caminho
  if (janela.isMinimized()) janela.restore();
  janela.show();
  janela.focus();
}

function criarBandeja(): void {
  bandeja = new Tray(ICONE);
  bandeja.setToolTip("Fuseco");
  bandeja.on("click", mostrar);
  const login = { args: [ARG_OCULTO] };
  bandeja.setContextMenu(
    Menu.buildFromTemplate([
      { label: "Abrir painel", click: mostrar },
      // Com a janela na bandeja o microfone do assistente continua ouvindo a palavra de ativação.
      { label: "Pausar ou retomar o microfone do Fuseco", accelerator: "Ctrl+Shift+Space", click: () => void chamarVoz("alternarEscuta") },
      {
        label: "Iniciar com o Windows",
        type: "checkbox",
        checked: app.getLoginItemSettings(login).openAtLogin,
        click: (item) => app.setLoginItemSettings({ ...login, openAtLogin: item.checked }),
      },
      { type: "separator" },
      { label: "Sair", click: () => app.quit() },
    ]),
  );
}

// "Sair", desligamento do Windows ou qualquer outro app.quit(): encerra as sessões antes de sair.
app.on("before-quit", (ev) => {
  saindo = true;
  if (encerrado || !servidor) return;
  ev.preventDefault();
  const limite = new Promise((r) => setTimeout(r, 5000));
  void Promise.race([servidor?.encerrar?.(), limite])
    .catch((e) => console.error("Falha ao encerrar as sessões:", e))
    .finally(() => {
      encerrado = true;
      pararAtalho?.();
      app.quit();
    });
});

// Push-to-talk global (RF-19): segurar Ctrl+Espaço chama a voz do painel mesmo com a janela oculta.
// Ctrl+Shift+Espaço pausa e retoma o microfone do assistente (que fica ouvindo a palavra de ativação).
let pararAtalho: (() => void) | undefined;

const chamarVoz = (metodo: "iniciar" | "parar" | "alternarEscuta") =>
  janela?.webContents.executeJavaScript(`window.painelVoz?.${metodo}?.()`, true).catch((e) => console.error("Atalho de voz:", e));

function iniciarAtalhoGlobal(): void {
  try {
    const { uIOhook, UiohookKey } = createRequire(import.meta.url)("uiohook-napi") as typeof import("uiohook-napi");
    let falando = false;
    let alternou = false; // a repetição da tecla segurada não liga e desliga de novo
    uIOhook.on("keydown", (e) => {
      // Com a janela em foco quem trata o atalho é a própria página.
      if (falando || e.keycode !== UiohookKey.Space || !e.ctrlKey || janela?.isFocused()) return;
      if (e.shiftKey) {
        if (!alternou) void chamarVoz("alternarEscuta");
        alternou = true;
        return;
      }
      falando = true;
      void chamarVoz("iniciar");
    });
    uIOhook.on("keyup", (e) => {
      if (e.keycode === UiohookKey.Space) alternou = false;
      if (!falando || (e.keycode !== UiohookKey.Space && e.keycode !== UiohookKey.Ctrl && e.keycode !== UiohookKey.CtrlRight)) return;
      falando = false;
      void chamarVoz("parar");
    });
    uIOhook.start();
    pararAtalho = () => uIOhook.stop();
  } catch (e) {
    console.error("Atalho global indisponível; o painel segue sem ele:", e);
  }
}

/** `--diagnostico`: confere o claude.exe e o codex.exe fora do asar e o carregamento do sherpa-onnx num worker, como na voz. */
function diagnosticar(claudeExe: string, codexExe: string): void {
  console.log(`[diagnóstico] claude.exe: ${claudeExe} ${existsSync(claudeExe) ? "existe" : "AUSENTE"}`);
  console.log(`[diagnóstico] CLAUDE_EXECUTAVEL=${process.env.CLAUDE_EXECUTAVEL ?? "(vazio)"}`);
  console.log(`[diagnóstico] codex.exe: ${codexExe} ${existsSync(codexExe) ? "existe" : "AUSENTE"}`);
  console.log(`[diagnóstico] CODEX_EXECUTAVEL=${process.env.CODEX_EXECUTAVEL ?? "(vazio)"}`);
  console.log(`[diagnóstico] PAINEL_DADOS=${process.env.PAINEL_DADOS} PAINEL_MODELOS=${process.env.PAINEL_MODELOS}`);
  try {
    const sherpa = createRequire(join(RAIZ_APP, "dist", "servidor.js")).resolve("sherpa-onnx-node");
    const w = new Worker(
      `const { parentPort, workerData } = require("node:worker_threads");
       try { parentPort.postMessage("carregou, OfflineRecognizer: " + typeof require(workerData).OfflineRecognizer); }
       catch (e) { parentPort.postMessage("FALHOU: " + (e && e.message || e)); }`,
      { eval: true, workerData: sherpa },
    );
    w.once("message", (m) => {
      console.log(`[diagnóstico] sherpa-onnx-node (${sherpa}): ${m}`);
      void w.terminate();
    });
    w.once("error", (e: Error) => console.log(`[diagnóstico] sherpa-onnx-node: FALHOU ${e.message}`));
  } catch (e) {
    console.log(`[diagnóstico] sherpa-onnx-node: FALHOU ${(e as Error).message}`);
  }
}
