import { IDIOMA } from "./idioma.js";
// Motor Codex: fala com o `codex app-server` (JSON-RPC por stdio) para o cliente aprovar comandos e alterações.
// Política: approvalPolicy "untrusted" + sandbox "workspace-write". O Codex só roda sozinho comandos de leitura
// conhecidos; o resto vira pedido de aprovação no painel. Pedidos de alteração de arquivo com todos os arquivos
// dentro da pasta do projeto (fora de .git, .codex e outras de configuração) são aprovados aqui mesmo (equivalente ao acceptEdits do Claude); fora dela, ou pedindo
// escrita numa raiz nova (grantRoot), vão para o painel. No Windows sem o sandbox do Codex configurado o
// workspace-write cai para read-only, e então toda alteração chega como pedido; a regra acima continua valendo.
import { spawn } from "node:child_process";
import { createRequire } from "node:module";
import { createInterface } from "node:readline";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { NOME_MCP, NOME_MCP_GRAFO, type AcessoMcp, type ContaMotor, type InfoLimite, type Motor, type OpcoesTurno, type PedidoPermissao, type ResultadoTurno } from "./contrato.js";
import type { ConfigMcp } from "../orquestra/contratos.js";
import type * as P from "./codex-protocolo.js";
import { ambienteLimpo } from "../perfis.js";
import type { ModeloIa } from "../tipos.js";
import { edicaoLivre } from "./edicao.js";

export const SEM_LOGIN = "Conta ChatGPT sem login. Clique em Entrar na conta.";
export const CHAVE_RECUSADA = "Chave de API recusada pela OpenAI.";
export const LIMITE = "Limite de uso da conta ChatGPT atingido.";
export const INTERROMPIDO = "Interrompido.";
/** Prazo de cada pedido da partida (initialize, conta, conversa, turn/start). Mutável só para os testes. */
export const PRAZO = { partidaMs: 60_000 };

// Cada conta guarda o próprio login em <CODEX_HOME>\auth.json (e não no cofre do Windows).
const ARGS_CONTA = ["-c", "cli_auth_credentials_store=file"];
// Modo api: provedor próprio que lê a chave do ambiente, sem gravar a chave no auth.json da conta.
const ARGS_API = [
  "-c",
  'model_providers.codefuse-api={name="OpenAI",base_url="https://api.openai.com/v1",env_key="OPENAI_API_KEY",wire_api="responses"}',
  "-c",
  'model_provider="codefuse-api"',
];
/** MCP do codefuse por HTTP; a chave vai pelo ambiente (CODEFUSE_MCP_CHAVE), não pela linha de comando.
 *  tool_timeout_sec: um vídeo leva minutos (o padrão do Codex é 60 s). */
export const VAR_CHAVE_MCP = "CODEFUSE_MCP_CHAVE";
export const argsMcp = (mcp: AcessoMcp) => [
  "-c", `mcp_servers.${NOME_MCP}.url="${mcp.url}"`,
  "-c", `mcp_servers.${NOME_MCP}.bearer_token_env_var="${VAR_CHAVE_MCP}"`,
  "-c", `mcp_servers.${NOME_MCP}.tool_timeout_sec=1800`,
  "-c", `mcp_servers.${NOME_MCP}.default_tools_approval_mode="approve"`,
];
/** Grafo de código por stdio, só leitura: sem pedido de permissão. startup_timeout_sec: o Python do grafo leva uns
 *  segundos para subir e o padrão do Codex é 10 s. Se falhar, o Codex segue sem ele. */
export const argsGrafo = (g: ConfigMcp) => {
  const k = `mcp_servers.${NOME_MCP_GRAFO}`;
  return [
    "-c", `${k}.command=${JSON.stringify(g.command)}`, // string JSON é string TOML válida (barras escapadas)
    "-c", `${k}.args=${JSON.stringify(g.args)}`,
    ...Object.entries(g.env ?? {}).flatMap(([n, v]) => ["-c", `${k}.env.${n}=${JSON.stringify(v)}`]),
    "-c", `${k}.startup_timeout_sec=60`,
    "-c", `${k}.default_tools_approval_mode="approve"`,
  ];
};
const POLITICA = { approvalPolicy: "untrusted", sandbox: "workspace-write" } as const;
// O dono liberou tudo em Ajustes: sem pedidos e sem caixa de areia (no Windows sem ela configurada, o Codex só leria).
const POLITICA_LIVRE = { approvalPolicy: "never", sandbox: "danger-full-access" } as const;

/** Caminho do codex.exe: CODEX_EXECUTAVEL, ou o binário do pacote @openai/codex-win32-x64 (fora do app.asar). */
export function executavelCodex(): string {
  if (process.env.CODEX_EXECUTAVEL) return process.env.CODEX_EXECUTAVEL;
  try {
    const pkg = createRequire(import.meta.url).resolve("@openai/codex-win32-x64/package.json");
    const exe = path.join(path.dirname(pkg), "vendor", "x86_64-pc-windows-msvc", "bin", "codex.exe");
    return exe.replace(`app.asar${path.sep}`, `app.asar.unpacked${path.sep}`);
  } catch {
    return "codex.exe";
  }
}

/** process.env sem as chaves da OpenAI (cobra na assinatura ChatGPT), com CODEX_HOME = pasta da conta.
 *  OPENAI_BASE_URL sai: mandaria o token da conta para outro host (R1-08). */
export function ambienteCodex(conta: ContaMotor, chaveApi?: string): Record<string, string> {
  const env = ambienteLimpo(["OPENAI_API_KEY", "CODEX_API_KEY", "CODEX_HOME", "OPENAI_BASE_URL"]);
  env.CODEX_HOME = conta.pasta;
  if (chaveApi) env.OPENAI_API_KEY = chaveApi;
  return env;
}

function curto(texto: string): string {
  const t = texto.replace(/\s+/g, " ").trim();
  return t.length > 200 ? `${t.slice(0, 197)}...` : t;
}

function status401(info: P.CodexErrorInfo | null | undefined): boolean {
  if (info === "unauthorized") return true;
  if (!info || typeof info !== "object") return false;
  return Object.values(info).some((v) => (v as { httpStatusCode?: number } | null)?.httpStatusCode === 401);
}

function infoLimite(s: P.RateLimitSnapshot): InfoLimite {
  const maior = [s.primary, s.secondary]
    .filter((j): j is P.RateLimitWindow => !!j)
    .sort((a, b) => b.usedPercent - a.usedPercent)[0];
  return { recusado: false, usoPercentual: maior?.usedPercent, renovaEm: maior?.resetsAt ? maior.resetsAt * 1000 : undefined };
}

/** <CODEX_HOME>\sessions\AAAA\MM\DD\rollout-<data>-<threadId>.jsonl */
function acharConversa(pasta: string, id: string): string | undefined {
  const raiz = path.join(pasta, "sessions");
  try {
    const rel = fs.readdirSync(raiz, { recursive: true, encoding: "utf8" }).find((f) => f.endsWith(`-${id}.jsonl`));
    return rel && path.join(raiz, rel);
  } catch {
    return undefined;
  }
}

// shortcut: um processo app-server por turno (custa ~1 s de partida); manter um vivo por (conta, pasta) se pesar.
async function turno(op: OpcoesTurno): Promise<ResultadoTurno> {
  if (op.sinal.aborted) return { ok: false, erro: INTERROMPIDO };
  fs.mkdirSync(op.conta.pasta, { recursive: true });
  const exe = executavelCodex();
  const args = ["app-server", ...ARGS_CONTA, ...(op.chaveApi ? ARGS_API : []), ...(op.mcp ? argsMcp(op.mcp) : []), ...(op.grafo ? argsGrafo(op.grafo) : [])];
  const env = ambienteCodex(op.conta, op.chaveApi);
  if (op.mcp) env[VAR_CHAVE_MCP] = op.mcp.chave;
  const opcoes = { cwd: op.pasta, env, windowsHide: true };
  // .mjs/.js = app-server falso dos testes
  const proc = /\.m?js$/.test(exe) ? spawn(process.execPath, [exe, ...args], opcoes) : spawn(exe, args, opcoes);

  let fim!: (r: ResultadoTurno) => void;
  const resultado = new Promise<ResultadoTurno>((r) => (fim = r));
  const pendentes = new Map<number, { ok: (v: any) => void; falha: (e: Error) => void }>();
  let seq = 0;
  proc.stdin.on("error", () => {}); // EPIPE quando o Codex sai entre a checagem e a escrita
  const escrever = (m: object) => {
    if (proc.stdin.writable) proc.stdin.write(`${JSON.stringify(m)}\n`);
  };
  const pedir = <T>(method: string, params?: unknown, prazoMs?: number) =>
    new Promise<T>((ok, falha) => {
      const id = ++seq;
      const timer = prazoMs
        ? setTimeout(() => {
            pendentes.delete(id);
            falha(new Error(`sem resposta para ${method}.`));
          }, prazoMs)
        : undefined;
      pendentes.set(id, { ok: (v) => (clearTimeout(timer), ok(v)), falha: (e) => (clearTimeout(timer), falha(e)) });
      escrever({ id, method, params });
    });

  let threadId: string | undefined;
  let turnId: string | undefined;
  let resumo = "";
  let ultimoErro: P.TurnError | undefined;
  let ultimoLimite: InfoLimite | undefined;
  const arquivos = new Map<string, string[]>();
  const comandos = new Map<string, string>();
  let escrevendo = { id: "", texto: "" };
  // Gasto do turno = total da conversa no fim menos o total antes do primeiro pedido deste turno (a conversa retomada já traz gasto).
  let usoAntes: P.TokenUsageBreakdown | undefined;
  let usoAgora: P.TokenUsageBreakdown | undefined;

  proc.stderr.on("data", () => {}); // só drena: o Codex escreve log no stderr
  proc.on("error", (e: NodeJS.ErrnoException) =>
    fim({ ok: false, erro: e.code === "ENOENT" ? "Codex não encontrado. Reinstale o Fuseco." : `Codex: ${curto(e.message)}` }),
  );
  proc.on("close", () => {
    for (const p of pendentes.values()) p.falha(new Error("o Codex fechou"));
    fim({ ok: false, erro: "O Codex fechou antes de terminar o turno." });
  });

  const permissao = async (p: PedidoPermissao): Promise<P.ApprovalDecision> => {
    const r = await op.eventos.pedirPermissao(p, op.sinal);
    return r.permitir ? (r.sempre ? "acceptForSession" : "accept") : "decline";
  };

  async function aoPedido(method: string, params: any): Promise<unknown> {
    if (method === "item/commandExecution/requestApproval") {
      const q = params as P.CommandExecutionRequestApprovalParams;
      const resumo = q.command ?? comandos.get(q.itemId) ?? "comando";
      return { decision: await permissao({ ferramenta: "shell", resumo, podeSempre: true }) };
    }
    if (method === "item/fileChange/requestApproval") {
      const q = params as P.FileChangeRequestApprovalParams;
      const lista = arquivos.get(q.itemId) ?? [];
      if (!q.grantRoot && lista.length && lista.every((a) => edicaoLivre(op.pasta, a))) return { decision: "accept" };
      const resumo = q.grantRoot ? `Escrever em ${q.grantRoot}` : lista.join("\n") || "Alterar arquivos";
      return { decision: await permissao({ ferramenta: "apply_patch", resumo, podeSempre: true }) };
    }
    throw new Error(`pedido não suportado: ${method}`);
  }

  async function concluir(turn: P.Turn): Promise<ResultadoTurno> {
    if (turn.status === "completed") return { ok: true, resumo };
    if (turn.status === "interrupted") return { ok: false, erro: INTERROMPIDO };
    const e = turn.error ?? ultimoErro;
    if (e?.codexErrorInfo === "usageLimitExceeded") {
      const lido = await Promise.race([
        pedir<P.GetAccountRateLimitsResponse>("account/rateLimits/read").then((r) => infoLimite(r.rateLimits), () => undefined),
        new Promise<undefined>((r) => void setTimeout(() => r(undefined), 3000).unref()),
      ]);
      op.eventos.limite({ ...(lido ?? ultimoLimite), recusado: true });
      return { ok: false, limiteAtingido: true, erro: LIMITE };
    }
    if (status401(e?.codexErrorInfo)) return { ok: false, erro: op.chaveApi ? CHAVE_RECUSADA : SEM_LOGIN };
    return { ok: false, erro: `Codex: ${curto(e?.message ?? "o turno falhou.")}` };
  }

  function aoNotificar(method: string, params: any) {
    if (params?.threadId && params.threadId !== threadId) return; // subagentes e outras conversas
    if (params?.turnId) turnId ??= params.turnId;
    if (method === "item/started") {
      const it = (params as P.ItemNotification).item as any;
      if (it.type === "commandExecution") {
        comandos.set(it.id, it.command);
        op.eventos.ferramenta("shell", { comando: it.command, pasta: it.cwd }, it.id);
      } else if (it.type === "fileChange") {
        const lista = (it.changes as P.FileUpdateChange[]).map((c) => c.path);
        arquivos.set(it.id, lista);
        const mudancas = (it.changes as (P.FileUpdateChange & { diff?: string; kind?: unknown })[]).map((c) => ({ path: c.path, diff: c.diff, novo: JSON.stringify(c.kind ?? "").includes("add") }));
        op.eventos.ferramenta("apply_patch", { arquivos: lista, mudancas }, it.id);
      } else if (it.type === "mcpToolCall") op.eventos.ferramenta(`${it.server}.${it.tool}`, it.arguments, it.id);
      else if (it.type === "webSearch") op.eventos.ferramenta("web_search", { consulta: it.query }, it.id);
    } else if (method === "item/completed") {
      const it = (params as P.ItemNotification).item as any;
      if (it.type === "agentMessage" && it.text) {
        resumo = it.text;
        op.eventos.texto(it.text);
      } else if (it.type === "commandExecution") op.eventos.resultado?.(it.id, { ok: !it.exitCode && it.status !== "failed" && it.status !== "declined", saida: it.aggregatedOutput ?? "" });
      else if (["fileChange", "mcpToolCall", "webSearch"].includes(it.type)) op.eventos.resultado?.(it.id, { ok: it.status !== "failed" && it.status !== "declined", saida: it.error?.message });
    } else if (method === "item/agentMessage/delta") {
      if (params.itemId !== escrevendo.id) escrevendo = { id: params.itemId, texto: "" };
      escrevendo.texto += params.delta ?? "";
      op.eventos.parcial?.(escrevendo.texto);
    } else if (method === "thread/tokenUsage/updated") {
      const u = (params as P.ThreadTokenUsageUpdatedNotification).tokenUsage;
      if (u?.total && u.last) {
        usoAntes ??= { totalTokens: 0, inputTokens: u.total.inputTokens - u.last.inputTokens, cachedInputTokens: u.total.cachedInputTokens - u.last.cachedInputTokens, outputTokens: u.total.outputTokens - u.last.outputTokens };
        usoAgora = u.total;
      }
    } else if (method === "account/rateLimits/updated") {
      ultimoLimite = infoLimite((params as P.AccountRateLimitsUpdatedNotification).rateLimits);
      op.eventos.limite(ultimoLimite);
    } else if (method === "error") {
      const n = params as P.ErrorNotification;
      if (!n.willRetry) ultimoErro = n.error;
    } else if (method === "turn/completed") {
      concluir((params as P.TurnCompletedNotification).turn).then(fim, (e) => fim({ ok: false, erro: `Codex: ${curto(String(e))}` }));
    }
  }

  createInterface({ input: proc.stdout }).on("line", (linha) => {
    let m: any;
    try {
      m = JSON.parse(linha);
    } catch {
      return;
    }
    try {
      if (m.method && m.id != null) {
        aoPedido(m.method, m.params).then(
          (result) => escrever({ id: m.id, result }),
          (e) => escrever({ id: m.id, error: { code: -32601, message: String(e?.message ?? e) } }),
        );
      } else if (m.method) aoNotificar(m.method, m.params);
      else if (m.id != null) {
        const p = pendentes.get(m.id);
        pendentes.delete(m.id);
        if (m.error) p?.falha(new Error(m.error.message ?? "erro do Codex"));
        else p?.ok(m.result);
      }
    } catch (e) {
      fim({ ok: false, erro: `Codex: ${curto(String((e as Error)?.message ?? e))}` });
    }
  });

  const parar = () => {
    if (!threadId) return fim({ ok: false, erro: INTERROMPIDO });
    if (!turnId) return; // turn/start ainda não respondeu: para logo depois
    escrever({ id: ++seq, method: "turn/interrupt", params: { threadId, turnId } satisfies P.TurnInterruptParams });
    setTimeout(() => fim({ ok: false, erro: INTERROMPIDO }), 5000).unref();
  };
  op.sinal.addEventListener("abort", parar, { once: true });

  (async () => {
    await pedir("initialize", { clientInfo: { name: "codefuse", title: "codefuse", version: "1.0.0" }, capabilities: null } satisfies P.InitializeParams, PRAZO.partidaMs);
    escrever({ method: "initialized" });
    if (!op.chaveApi) {
      const conta = await pedir<P.GetAccountResponse>("account/read", { refreshToken: false }, PRAZO.partidaMs);
      if (!conta.account && conta.requiresOpenaiAuth) return fim({ ok: false, erro: SEM_LOGIN });
      pedir<P.GetAccountRateLimitsResponse>("account/rateLimits/read").then(
        (r) => !ultimoLimite && op.eventos.limite((ultimoLimite = infoLimite(r.rateLimits))),
        () => {},
      );
    }
    const base: P.ThreadStartParams = { cwd: op.pasta, ...(op.semPedir ? POLITICA_LIVRE : POLITICA), ...(op.modelo && { model: op.modelo }) };
    let t: P.ThreadStartResponse | undefined;
    // conversa não achada nesta conta: começa outra (mesmo combinado de copiarConversa = false)
    if (op.sessaoId) t = await pedir<P.ThreadStartResponse>("thread/resume", { threadId: op.sessaoId, ...base }, PRAZO.partidaMs).catch(() => undefined);
    t ??= await pedir<P.ThreadStartResponse>("thread/start", base, PRAZO.partidaMs);
    threadId = t.thread.id;
    op.eventos.sessao(threadId);
    const input: P.UserInputText[] = [{ type: "text", text: op.texto + IDIOMA, text_elements: [] }];
    const r = await pedir<P.TurnStartResponse>("turn/start", { threadId, input, ...(op.modelo && { model: op.modelo }), ...(op.esforco && { effort: op.esforco }) } satisfies P.TurnStartParams, PRAZO.partidaMs);
    turnId = r.turn.id;
    if (op.sinal.aborted) parar();
  })().catch((e) => fim({ ok: false, erro: `Codex: ${curto(String(e?.message ?? e))}` }));

  const final = await resultado;
  if (usoAgora && usoAntes)
    final.uso = { tokensEntrada: usoAgora.inputTokens - usoAntes.inputTokens, tokensSaida: usoAgora.outputTokens - usoAntes.outputTokens, tokensCache: usoAgora.cachedInputTokens - usoAntes.cachedInputTokens };
  op.sinal.removeEventListener("abort", parar);
  proc.stdin.end(); // o app-server sai ao fechar o stdin; se não sair, mata a árvore (comandos e MCPs que ele abriu)
  const vivo = () => proc.exitCode === null && proc.signalCode === null;
  const matar = () => {
    if (process.platform === "win32" && proc.pid)
      spawn("taskkill", ["/pid", String(proc.pid), "/T", "/F"], { windowsHide: true, stdio: "ignore" }).on("error", () => proc.kill()); // assíncrono, como no acp.ts
    else proc.kill();
  };
  if (vivo()) setTimeout(() => vivo() && matar(), 2000).unref();
  return final;
}

/** account/read num app-server só para isso: o Codex diz o e-mail e o plano da conta ChatGPT. */
async function identidade(conta: ContaMotor): Promise<{ email?: string; plano?: string; semLogin?: true } | null> {
  const r = await perguntar<P.GetAccountResponse>(conta, "account/read", { refreshToken: false });
  return r.account ? { email: r.account.email || undefined, plano: r.account.planType || undefined } : r.requiresOpenaiAuth ? { semLogin: true } : null;
}

async function modelos(conta: ContaMotor): Promise<ModeloIa[]> {
  type Linha = { id: string; displayName?: string; hidden?: boolean; isDefault?: boolean; supportedReasoningEfforts?: { reasoningEffort: string }[] };
  const r = await perguntar<{ data?: Linha[] }>(conta, "model/list", {});
  return (r.data ?? []).filter((m) => !m.hidden).map((m) => ({ id: m.id, nome: m.displayName || m.id, esforcos: (m.supportedReasoningEfforts ?? []).map((e) => e.reasoningEffort), padrao: m.isDefault }));
}

/** Uma pergunta só, num app-server aberto para isso. */
function perguntar<T>(conta: ContaMotor, metodo: string, params: object): Promise<T> {
  const exe = executavelCodex();
  const opcoes = { cwd: conta.pasta, env: ambienteCodex(conta), windowsHide: true };
  const args = ["app-server", ...ARGS_CONTA];
  const proc = /\.m?js$/.test(exe) ? spawn(process.execPath, [exe, ...args], opcoes) : spawn(exe, args, opcoes);
  const escrever = (m: object) => proc.stdin.writable && proc.stdin.write(`${JSON.stringify(m)}\n`);
  proc.stdin.on("error", () => {});
  proc.stderr.on("data", () => {});
  return new Promise<T>((ok, falha) => {
    const timer = setTimeout(() => falha(new Error("Codex sem resposta.")), 30_000);
    proc.on("error", falha);
    proc.on("close", () => falha(new Error("Codex saiu.")));
    createInterface({ input: proc.stdout }).on("line", (l) => {
      let m: { id?: number; result?: unknown; error?: unknown };
      try {
        m = JSON.parse(l);
      } catch {
        return;
      }
      if (m.id === 1) {
        escrever({ method: "initialized" });
        escrever({ id: 2, method: metodo, params });
      } else if (m.id === 2) {
        clearTimeout(timer);
        if (m.error) return falha(new Error(`${metodo} falhou.`));
        ok(m.result as T);
      }
    });
    escrever({ id: 1, method: "initialize", params: { clientInfo: { name: "codefuse", title: "codefuse", version: "1.0.0" }, capabilities: null } });
  }).finally(
    // O app-server sai ao fechar o stdin; espera ele sair (até 2 s) e só então mata a árvore.
    () =>
      new Promise<void>((fim) => {
        proc.stdin.end();
        if (proc.exitCode !== null || proc.signalCode !== null) return fim();
        const t = setTimeout(() => {
          if (process.platform === "win32" && proc.pid) spawn("taskkill", ["/pid", String(proc.pid), "/T", "/F"], { windowsHide: true, stdio: "ignore" }).on("error", () => {});
          else proc.kill();
          fim();
        }, 2000);
        proc.once("close", () => (clearTimeout(t), fim()));
      }),
  );
}

export const motorCodex: Motor = {
  identidade,
  modelos,
  provedor: "codex",
  executarTurno: (op) => turno(op).catch((e) => ({ ok: false, erro: `Codex: ${curto(String(e?.message ?? e))}` })),
  arquivoLogin: (conta) => path.join(conta.pasta, "auth.json"),
  comandoLogin(conta) {
    fs.mkdirSync(conta.pasta, { recursive: true });
    return { exe: executavelCodex(), args: ["login", ...ARGS_CONTA], env: ambienteCodex(conta) };
  },
  copiarConversa(sessaoId, de, para) {
    const origem = acharConversa(de.pasta, sessaoId);
    if (!origem) return false;
    try {
      const destino = path.join(para.pasta, path.relative(de.pasta, origem));
      fs.mkdirSync(path.dirname(destino), { recursive: true });
      fs.copyFileSync(origem, destino);
      return true;
    } catch {
      return false;
    }
  },
  pastaPadrao: (id) => path.join(os.homedir(), `.codex-${id}`),
};
