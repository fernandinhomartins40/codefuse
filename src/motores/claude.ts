import { IDIOMA } from "./idioma.js";
// Motor do Claude: Claude Agent SDK. Extraído da Sessao (antes só Claude); o comportamento é o mesmo.
import { execFile } from "node:child_process";
import { homedir } from "node:os";
import { join } from "node:path";
import {
  query as queryDoSdk,
  type EffortLevel,
  type PermissionResult,
  type SDKMessage,
  type SDKRateLimitInfo,
} from "@anthropic-ai/claude-agent-sdk";
import { NOME_MCP, NOME_MCP_GRAFO, type InfoLimite, type Motor, type OpcoesTurno, type ResultadoTurno, type UsoTurno } from "./contrato.js";
import { ambienteDoPerfil, copiarHistoricoDaSessao } from "../perfis.js";
import { acharClaude } from "../gestao-login.js";
import { resumirEntrada } from "../sessoes.js";

export const MSG_SEM_LOGIN = "Conta Claude sem login. Clique em Entrar na conta.";
export const MSG_CHAVE_RECUSADA = "Chave de API recusada pela Anthropic.";
export const semLogin = (detalhe: string) => /not logged in|please run \/login/i.test(detalhe);
/** Erros conhecidos do SDK em português; undefined para os outros. */
const traduzir = (detalhe: string) => (semLogin(detalhe) ? MSG_SEM_LOGIN : /invalid api key/i.test(detalhe) ? MSG_CHAVE_RECUSADA : undefined);
/** O SDK manda o próprio erro como texto do assistente ("Not logged in · Please run /login"): não vai para a conversa. */
const soAvisoDoSdk = (texto: string) => /^(not logged in|invalid api key)\b/i.test(texto.trim()) && texto.trim().length < 120;

const textoDoResultado = (c: unknown): string =>
  typeof c === "string" ? c : Array.isArray(c) ? c.map((x) => (x?.type === "text" ? x.text : "")).filter(Boolean).join("\n") : "";

/** utilization vem em 0-1 ou 0-100; resetsAt em segundos ou ms. Pausa só se recusou e não há excedente liberado. */
export function infoDoLimite(info: SDKRateLimitInfo): InfoLimite {
  const creditosExtras = info.overageStatus === "allowed" || info.overageStatus === "allowed_warning";
  return {
    recusado: info.status === "rejected" && !creditosExtras,
    usoPercentual: typeof info.utilization === "number" ? Math.round(info.utilization <= 1 ? info.utilization * 100 : info.utilization) : undefined,
    renovaEm: info.resetsAt ? (info.resetsAt < 1e12 ? info.resetsAt * 1000 : info.resetsAt) : undefined,
  };
}

/** query injetável para os testes. */
export function criarMotorClaude(consultar: typeof queryDoSdk = queryDoSdk): Motor {
  /** usage do result soma o turno inteiro; input_tokens não conta os tokens lidos ou gravados no cache. */
  function usoDoResultado(msg: { usage?: Partial<Record<string, unknown>>; total_cost_usd?: number }): UsoTurno | undefined {
    const u = msg.usage;
    if (!u && msg.total_cost_usd === undefined) return undefined;
    const n = (v: unknown) => (typeof v === "number" ? v : 0);
    const cache = n(u?.cache_read_input_tokens);
    return {
      ...(u && { tokensEntrada: n(u.input_tokens) + cache + n(u.cache_creation_input_tokens), tokensSaida: n(u.output_tokens), tokensCache: cache }),
      ...(typeof msg.total_cost_usd === "number" && { usd: msg.total_cost_usd }),
    };
  }

  async function executarTurno(op: OpcoesTurno): Promise<ResultadoTurno> {
    const abort = new AbortController();
    const aoParar = () => abort.abort();
    if (op.sinal.aborted) abort.abort();
    op.sinal.addEventListener("abort", aoParar, { once: true });
    let resultado: ResultadoTurno = { ok: true };
    let limiteAtingido = false;
    let escrevendo = "";
    try {
      const conversa = consultar({
        prompt: op.texto + IDIOMA,
        options: {
          cwd: op.pasta,
          resume: op.sessaoId,
          env: ambienteDoPerfil(op.conta, op.chaveApi),
          abortController: abort,
          ...(op.modelo && op.modelo !== "default" && { model: op.modelo }),
          ...(op.esforco && { effort: op.esforco as EffortLevel }),
          includePartialMessages: true, // o texto aparece enquanto ele escreve
          permissionMode: "acceptEdits", // sem isto o SDK usa 'auto' (RF-09)
          settingSources: ["user", "project", "local"],
          systemPrompt: { type: "preset", preset: "claude_code", append: IDIOMA }, // o dono só lê português
          settings: { language: "Português do Brasil" },
          // Opcional: usar o Claude Code instalado na máquina em vez do binário do SDK.
          pathToClaudeCodeExecutable: process.env.CLAUDE_EXECUTAVEL || undefined,
          // MCP do codefuse: as ferramentas dele rodam sem pedido no painel (o turno de mídia pede o que precisar).
          // Grafo de código (stdio, só leitura): consultas liberadas como as do codefuse.
          ...((op.mcp || op.grafo) && {
            mcpServers: {
              ...(op.mcp && { [NOME_MCP]: { type: "http" as const, url: op.mcp.url, headers: { Authorization: `Bearer ${op.mcp.chave}` }, timeout: 1_800_000 } }),
              ...(op.grafo && { [NOME_MCP_GRAFO]: { type: "stdio" as const, ...op.grafo } }),
            },
            allowedTools: [...(op.mcp ? [`mcp__${NOME_MCP}`] : []), ...(op.grafo ? [`mcp__${NOME_MCP_GRAFO}`] : [])],
          }),
          canUseTool: async (ferramenta, entrada, { signal, suggestions }): Promise<PermissionResult> => {
            const r = await op.eventos.pedirPermissao(
              { ferramenta, resumo: resumirEntrada(entrada), podeSempre: (suggestions?.length ?? 0) > 0 },
              signal,
            );
            if (op.sinal.aborted) return { behavior: "deny", message: "Sessão interrompida.", interrupt: true };
            if (!r.permitir) return { behavior: "deny", message: "Negado pelo usuário no painel." };
            if (r.sempre && suggestions?.length) return { behavior: "allow", updatedPermissions: suggestions };
            return { behavior: "allow" };
          },
        },
      });
      for await (const msg of conversa as AsyncIterable<SDKMessage>) {
        if ("session_id" in msg && msg.session_id) op.eventos.sessao(msg.session_id);
        if (msg.type === "stream_event") {
          const ev = msg.event;
          if (msg.parent_tool_use_id) continue; // ajudante: só o resultado dele interessa
          if (ev.type === "content_block_start") escrevendo = "";
          else if (ev.type === "content_block_delta" && ev.delta.type === "text_delta") {
            escrevendo += ev.delta.text;
            op.eventos.parcial?.(escrevendo);
          }
          continue;
        }
        if (msg.type === "user" && Array.isArray(msg.message.content)) {
          for (const b of msg.message.content)
            if (typeof b === "object" && b.type === "tool_result") op.eventos.resultado?.(b.tool_use_id, { ok: !b.is_error, saida: textoDoResultado(b.content) });
          continue;
        }
        if (msg.type === "assistant" && msg.parent_tool_use_id) {
          for (const b of msg.message.content) if (b.type === "tool_use") op.eventos.ajudante?.(msg.parent_tool_use_id, b.name, b.input);
        } else if (msg.type === "assistant") {
          for (const bloco of msg.message.content) {
            if (bloco.type === "text" && bloco.text.trim() && !soAvisoDoSdk(bloco.text)) op.eventos.texto(bloco.text);
            if (bloco.type === "tool_use") op.eventos.ferramenta(bloco.name, bloco.input, bloco.id);
          }
        } else if (msg.type === "rate_limit_event") {
          const info = infoDoLimite(msg.rate_limit_info);
          if (info.recusado) limiteAtingido = true;
          op.eventos.limite(info);
        } else if (msg.type === "result") {
          if (msg.subtype === "success" && !msg.is_error) resultado = { ok: true, resumo: msg.result };
          else {
            const detalhe = msg.subtype === "success" ? msg.result : msg.errors?.join("\n") || msg.subtype;
            resultado = { ok: false, erro: traduzir(detalhe) ?? `O turno terminou com erro: ${detalhe}` };
          }
          resultado.uso = usoDoResultado(msg);
        }
      }
    } catch (erro) {
      const detalhe = (erro as Error)?.message ?? String(erro);
      resultado = { ok: false, erro: abort.signal.aborted ? "Interrompido." : (traduzir(detalhe) ?? `Erro: ${detalhe}`) };
    } finally {
      op.sinal.removeEventListener("abort", aoParar);
    }
    return { ...resultado, limiteAtingido };
  }

  return {
    provedor: "claude",
    executarTurno,
    arquivoLogin: (conta) => join(conta.pasta, ".credentials.json"),
    comandoLogin(conta) {
      const exe = acharClaude();
      if (!exe) throw new Error("Claude Code não encontrado. Reinstale o Fuseco.");
      // ambienteDoPerfil: sem ANTHROPIC_API_KEY, ANTHROPIC_AUTH_TOKEN e CLAUDE_CODE_OAUTH_TOKEN, com CLAUDE_CONFIG_DIR da conta.
      return { exe, args: ["auth", "login", "--claudeai"], env: ambienteDoPerfil(conta) };
    },
    copiarConversa: (sessaoId, de, para) => copiarHistoricoDaSessao(sessaoId, de, para),
    // `claude auth status --json` no ambiente da conta, como no login: o próprio Claude diz o e-mail e o plano.
    identidade: (conta) =>
      new Promise((ok, falha) => {
        const exe = acharClaude();
        if (!exe) return ok(null);
        execFile(exe, ["auth", "status", "--json"], { env: ambienteDoPerfil(conta), timeout: 30_000, windowsHide: true }, (erro, saida) => {
          if (erro && !saida) return falha(erro);
          try {
            const j = JSON.parse(String(saida));
            ok(j.loggedIn === false ? { semLogin: true } : { email: j.email || undefined, plano: j.subscriptionType || j.planTier || undefined });
          } catch (e) {
            falha(e as Error);
          }
        });
      }),
    async modelos(conta) {
      const abort = new AbortController();
      const limite = setTimeout(() => abort.abort(), 45_000);
      // Uma conversa que nunca manda nada: só para o Claude dizer os modelos da conta.
      async function* vazia(): AsyncGenerator<never> {
        await new Promise((r) => abort.signal.addEventListener("abort", r));
      }
      try {
        const lista = await consultar({ prompt: vazia(), options: { env: ambienteDoPerfil(conta), abortController: abort, pathToClaudeCodeExecutable: process.env.CLAUDE_EXECUTAVEL || undefined } }).supportedModels();
        const padrao = lista.find((m) => m.value === "default")?.resolvedModel;
        return lista
          .filter((m) => m.value !== "default")
          .map((m) => ({ id: m.value, nome: m.description.split("·")[0].trim() || m.displayName, esforcos: m.supportedEffortLevels ?? [], padrao: m.resolvedModel === padrao }));
      } finally {
        clearTimeout(limite);
        abort.abort();
      }
    },
    pastaPadrao: (id) => join(process.env.USERPROFILE || homedir(), `.claude-${id}`),
  };
}

export const motorClaude: Motor = criarMotorClaude();
