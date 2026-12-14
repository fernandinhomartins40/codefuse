import { IDIOMA } from "./idioma.js";
// Motor do Antigravity (Google): `agy acp`, Agent Client Protocol por stdio (cliente em ./acp.ts).
// Verificado com o agy 1.5.1 no Windows 11 (instalador oficial em %LOCALAPPDATA%\agy\bin\agy.exe).
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { delimiter, join } from "node:path";
import { NOME_MCP, NOME_MCP_GRAFO, type AcessoMcp, type ContaMotor, type Motor, type OpcoesTurno, type ResultadoTurno } from "./contrato.js";
import { ClienteAcp, ErroRpc, metodoInexistente } from "./acp.js";
import { ambienteLimpo } from "../perfis.js";
import { edicaoLivre } from "./edicao.js";
import type { ConfigMcp } from "../orquestra/contratos.js";

export const MSG_SEM_LOGIN = "Conta Google do Antigravity sem login. Clique em Entrar na conta.";
export const MSG_CHAVE_RECUSADA = "Chave da API do Gemini recusada pelo Antigravity.";
export const MSG_SEM_AGY =
  "Antigravity CLI (agy) não encontrado. Instale com: irm https://antigravity.google/cli/install.ps1 | iex";
export const MSG_LIMITE = "Limite de uso do Antigravity atingido.";

/** AGY_EXECUTAVEL, senão agy.exe no PATH, senão o caminho do instalador oficial. */
export function acharAgy(): string {
  if (process.env.AGY_EXECUTAVEL) return process.env.AGY_EXECUTAVEL;
  const nome = process.platform === "win32" ? "agy.exe" : "agy";
  for (const dir of (process.env.PATH ?? "").split(delimiter)) if (dir && existsSync(join(dir, nome))) return join(dir, nome);
  const padrao = join(process.env.LOCALAPPDATA || join(homedir(), "AppData", "Local"), "agy", "bin", nome);
  return existsSync(padrao) ? padrao : nome;
}

/** Ambiente do processo: sem chaves de API herdadas (assinatura), a não ser no modo api.
 *  GOOGLE_GENAI_USE_VERTEXAI e GOOGLE_APPLICATION_CREDENTIALS saem: tirariam a sessão da conta escolhida (R1-08). */
export function ambienteAntigravity(chaveApi?: string): NodeJS.ProcessEnv {
  const env = ambienteLimpo(["GEMINI_API_KEY", "GOOGLE_API_KEY", "GOOGLE_GENAI_USE_VERTEXAI", "GOOGLE_APPLICATION_CREDENTIALS"]);
  if (chaveApi) env.GEMINI_API_KEY = chaveApi;
  return env;
}

// --gemini-dir (flag do `agy acp`) muda a pasta de configuração, conversas e logs: verificado que cria
// <pasta>\antigravity-cli e <pasta>\config sem tocar em %USERPROFILE%\.gemini.
const argsConta = (conta: ContaMotor) => ["acp", "--gemini-dir", conta.pasta];

/**
 * MCP do codefuse e o grafo de código em <pasta da conta>\config\mcp_config.json (o agy lê dali com --gemini-dir),
 * mantendo os outros servidores do arquivo. Sem mcp (ou sem grafo), tira só a entrada dele.
 * shortcut: a chave fica no arquivo enquanto o servidor roda (o agy não lê MCP do session/new); some no próximo turno sem MCP.
 */
export function gravarMcpAntigravity(conta: ContaMotor, mcp?: AcessoMcp, grafo?: ConfigMcp): void {
  const arquivo = join(conta.pasta, "config", "mcp_config.json");
  const texto = existsSync(arquivo) ? readFileSync(arquivo, "utf8").replace(/^﻿/, "") : "";
  let atual: any;
  try {
    atual = texto.trim() ? JSON.parse(texto) : {};
  } catch {
    return; // JSON do usuário inválido: não sobrescreve
  }
  const servidores = { ...(atual.mcpServers ?? {}) };
  const antes = JSON.stringify(servidores);
  if (mcp) servidores[NOME_MCP] = { serverUrl: mcp.url, headers: { Authorization: `Bearer ${mcp.chave}` } };
  else delete servidores[NOME_MCP];
  if (grafo) servidores[NOME_MCP_GRAFO] = { command: grafo.command, args: grafo.args, env: grafo.env ?? {} };
  else delete servidores[NOME_MCP_GRAFO];
  if (JSON.stringify(servidores) === antes) return;
  mkdirSync(join(conta.pasta, "config"), { recursive: true });
  writeFileSync(arquivo, JSON.stringify({ ...atual, mcpServers: servidores }, null, 2));
}

function resumoDaFerramenta(t: any): string {
  const e = t?.rawInput;
  const direto = e?.command ?? e?.cmd ?? e?.CommandLine ?? e?.path ?? e?.file_path ?? e?.TargetFile ?? t?.locations?.[0]?.path;
  if (typeof direto === "string" && direto) return direto;
  if (Array.isArray(direto)) return direto.join(" ");
  return t?.title || (e ? JSON.stringify(e).slice(0, 300) : t?.kind || "ferramenta");
}

/** A entrada da ferramenta com o tipo e os diffs, que o agy manda fora dela. */
const entradaDaFerramenta = (t: any) => {
  const diffs = (t?.content ?? []).filter((c: any) => c?.type === "diff");
  return { ...(t?.rawInput && typeof t.rawInput === "object" ? t.rawInput : {}), kind: t?.kind, locations: t?.locations, ...(diffs.length && { diffs }) };
};

const ehErroLogin = (e: unknown) => e instanceof ErroRpc && (e.code === -32000 || /auth/i.test(e.message));
const ehErroLimite = (e: unknown) => /quota|RESOURCE_EXHAUSTED|rate.?limit|\b429\b/i.test(String((e as Error)?.message ?? e));

const PARADAS: Record<string, string> = {
  max_tokens: "A resposta parou no limite de tamanho.",
  max_turn_requests: "O turno parou no limite de passos.",
  refusal: "O agente recusou o pedido.",
};

export interface ComandoBase {
  exe: string;
  args: string[]; // vem antes de "acp ..." (nos testes: o script do agente falso)
}

/** comando injetável para os testes. */
export function criarMotorAntigravity(comando: () => ComandoBase = () => ({ exe: acharAgy(), args: [] })): Motor {
  async function executarTurno(op: OpcoesTurno): Promise<ResultadoTurno> {
    if (op.sinal.aborted) return { ok: false, erro: "Interrompido." };
    const base = comando();
    try {
      gravarMcpAntigravity(op.conta, op.mcp, op.grafo);
    } catch {
      // sem gravar o MCP o turno segue, só sem gerar_imagem, gerar_video e o grafo
    }
    const fim = new AbortController(); // cancela pedidos de permissão abertos
    const ferramentas = new Map<string, any>(); // toolCallId -> último estado conhecido
    let sessionId: string | undefined;
    let carregando = false; // session/load reenvia o histórico como session/update: ignorar
    let bloco = "";
    let ultimo = "";
    const soltarTexto = () => {
      if (bloco.trim()) op.eventos.texto((ultimo = bloco));
      bloco = "";
    };

    const cliente = new ClienteAcp({
      exe: base.exe,
      args: [...base.args, ...argsConta(op.conta)],
      env: ambienteAntigravity(op.chaveApi),
      cwd: op.pasta,
      aoNotificar(metodo, params) {
        if (metodo !== "session/update" || carregando || params?.sessionId !== sessionId) return;
        const u = params.update ?? {};
        if (u.sessionUpdate === "agent_message_chunk" && u.content?.type === "text") {
          bloco += u.content.text; // fora da chamada: sem quem ouça o parcial, o argumento nem seria calculado
          op.eventos.parcial?.(bloco);
        }
        else if (u.sessionUpdate === "tool_call") {
          ferramentas.set(u.toolCallId, u);
          soltarTexto();
          op.eventos.ferramenta(u.title || u.kind || "ferramenta", entradaDaFerramenta(u), u.toolCallId);
        } else if (u.sessionUpdate === "tool_call_update" && u.toolCallId) {
          const t = { ...ferramentas.get(u.toolCallId), ...u };
          ferramentas.set(u.toolCallId, t);
          if (u.status === "completed" || u.status === "failed")
            op.eventos.resultado?.(u.toolCallId, {
              ok: u.status === "completed",
              saida: (t.content ?? []).map((c: any) => (c?.type === "content" && c.content?.type === "text" ? c.content.text : "")).filter(Boolean).join("\n"),
              nome: t.title || t.kind || "ferramenta",
              entrada: entradaDaFerramenta(t),
            });
        }
      },
      async aoPedir(metodo, params) {
        if (metodo !== "session/request_permission") throw metodoInexistente(metodo);
        const t = { ...ferramentas.get(params?.toolCall?.toolCallId), ...params?.toolCall };
        const opcoes: any[] = params?.options ?? [];
        const opcao = (...tipos: string[]) => tipos.map((k) => opcoes.find((o) => o.kind === k)).find(Boolean)?.optionId;
        const escolher = (id?: string) => (id ? { outcome: { outcome: "selected", optionId: id } } : { outcome: { outcome: "cancelled" } });
        soltarTexto();
        // Edição de arquivo dentro do projeto, fora das pastas de configuração: aprovada sozinha (como o acceptEdits do Claude). Comandos pedem aprovação.
        const caminhos: string[] = (t.locations ?? []).map((l: any) => l?.path).filter(Boolean);
        if (t.kind === "edit" && caminhos.length && caminhos.every((c) => edicaoLivre(op.pasta, c))) return escolher(opcao("allow_once", "allow_always"));
        const r = await op.eventos.pedirPermissao(
          { ferramenta: t.title || t.kind || "ferramenta", resumo: resumoDaFerramenta(t), podeSempre: !!opcao("allow_always") },
          fim.signal,
        );
        if (fim.signal.aborted) return escolher(undefined);
        if (!r.permitir) return escolher(opcao("reject_once", "reject_always"));
        return escolher(r.sempre ? opcao("allow_always", "allow_once") : opcao("allow_once", "allow_always"));
      },
    });

    const aoParar = () => {
      fim.abort();
      if (sessionId) cliente.notificar("session/cancel", { sessionId });
      void cliente.encerrar();
    };
    op.sinal.addEventListener("abort", aoParar, { once: true });

    try {
      const init = await cliente.pedir(
        "initialize",
        {
          protocolVersion: 1,
          clientCapabilities: { fs: { readTextFile: false, writeTextFile: false }, terminal: false }, // o agy usa as próprias ferramentas
          clientInfo: { name: "codefuse", version: "1.0.0" },
        },
        60_000,
      );
      if (op.chaveApi) {
        try {
          await cliente.pedir("authenticate", { methodId: "gemini-api-key" }, 60_000);
        } catch (e) {
          if (op.sinal.aborted) throw e;
          return { ok: false, erro: MSG_CHAVE_RECUSADA };
        }
      }

      if (op.sessaoId && init?.agentCapabilities?.loadSession) {
        carregando = true;
        sessionId = op.sessaoId;
        try {
          await cliente.pedir("session/load", { sessionId: op.sessaoId, cwd: op.pasta, mcpServers: [] }, 120_000);
        } catch (e) {
          if (ehErroLogin(e) || op.sinal.aborted) throw e;
          sessionId = undefined;
          op.eventos.texto("Não deu para retomar a conversa anterior do Antigravity. Começando uma nova.");
        }
        carregando = false;
      }
      if (!sessionId) {
        if (op.sessaoId && !init?.agentCapabilities?.loadSession)
          op.eventos.texto("Este Antigravity não retoma conversas. Começando uma nova.");
        const nova = await cliente.pedir("session/new", { cwd: op.pasta, mcpServers: [] }, 120_000);
        sessionId = String(nova.sessionId);
      }
      op.eventos.sessao(sessionId);
      // Modelo e esforço são opções da sessão. Um valor que este agy não conhece não derruba o turno: fica o padrão dele.
      for (const [configId, value] of [["model", op.modelo], ["thought_level", op.esforco]] as const)
        if (value) await cliente.pedir("session/set_config_option", { sessionId, configId, value }, 30_000).catch(() => {});

      const r = await cliente.pedir("session/prompt", { sessionId, prompt: [{ type: "text", text: op.texto + IDIOMA }] });
      soltarTexto();
      if (op.sinal.aborted || r?.stopReason === "cancelled") return { ok: false, erro: "Interrompido." };
      // O agy 1.5.1 encerra com end_turn e só este texto quando a API falha (ex.: chave inválida); detalhes no log do agy.
      // Conta barrada pela checagem de segurança do Google: o agy também encerra como se fosse sucesso, só com este aviso.
      if (/^\W*Verification Required\W*$/i.test(ultimo))
        return { ok: false, erro: "O Google pediu para verificar esta conta. Abra o Antigravity no terminal com o comando agy, mande um oi e siga o link de verificação." };
      if (/Agent execution terminated due to error/i.test(ultimo))
        return { ok: false, erro: `O Antigravity parou com erro. Detalhes em ${join(op.conta.pasta, "antigravity-cli", "log")}.` };
      if (r?.stopReason && r.stopReason !== "end_turn") return { ok: false, resumo: ultimo || undefined, erro: PARADAS[r.stopReason] ?? `O turno parou: ${r.stopReason}.` };
      // usage do session/prompt é opcional no ACP (instável); o agy 1.5.1 não manda: fica sem gasto.
      const u = r?.usage;
      const uso = u && typeof u.inputTokens === "number" ? { tokensEntrada: u.inputTokens, tokensSaida: u.outputTokens, tokensCache: u.cachedReadTokens } : undefined;
      return { ok: true, resumo: ultimo || undefined, ...(uso && { uso }) };
    } catch (e) {
      soltarTexto();
      if (op.sinal.aborted) return { ok: false, erro: "Interrompido." };
      if (ehErroLogin(e)) return { ok: false, erro: op.chaveApi ? MSG_CHAVE_RECUSADA : MSG_SEM_LOGIN };
      if (ehErroLimite(e)) {
        op.eventos.limite({ recusado: true });
        return { ok: false, erro: MSG_LIMITE, limiteAtingido: true };
      }
      const msg = String((e as Error)?.message ?? e);
      if (/ENOENT/.test(msg)) return { ok: false, erro: MSG_SEM_AGY };
      return { ok: false, erro: `Erro do Antigravity: ${msg}` };
    } finally {
      op.sinal.removeEventListener("abort", aoParar);
      fim.abort();
      await cliente.encerrar();
    }
  }

  return {
    provedor: "antigravity",
    executarTurno,
    // shortcut: o agy guarda o login no Gerenciador de Credenciais do Windows (keyring, nome fixo), não em arquivo na pasta
    // da conta, então não há arquivo para checar e o painel mostra status desconhecido. O --gemini-dir separa config e
    // conversas, mas provavelmente NÃO separa o login: na prática só uma conta Google por usuário do Windows.
    // Reavaliar se o agy passar a gravar o token em arquivo dentro do --gemini-dir.
    arquivoLogin: () => undefined,
    comandoLogin(conta) {
      const base = comando();
      // acharAgy devolve o nome puro quando não acha: a janela de login só mostraria um erro genérico do PowerShell.
      if (base.exe === "agy" || base.exe === "agy.exe") throw new Error(MSG_SEM_AGY);
      // `agy acp --login`: login interativo com código colado no terminal, depois sai.
      return { exe: base.exe, args: [...base.args, ...argsConta(conta), "--login"], env: ambienteAntigravity() as Record<string, string> };
    },
    async modelos(conta) {
      const base = comando();
      const cliente = new ClienteAcp({ exe: base.exe, args: [...base.args, ...argsConta(conta)], env: ambienteAntigravity(), cwd: homedir(), aoNotificar() {}, aoPedir: async (m) => { throw metodoInexistente(m); } });
      try {
        await cliente.pedir("initialize", { protocolVersion: 1, clientCapabilities: { fs: { readTextFile: false, writeTextFile: false }, terminal: false }, clientInfo: { name: "codefuse", version: "1.0.0" } }, 30_000);
        const nova = await cliente.pedir("session/new", { cwd: homedir(), mcpServers: [] }, 60_000);
        const opcao = (id: string) => (nova?.configOptions ?? []).find((o: any) => o.id === id);
        const esforcos = (opcao("thought_level")?.options ?? []).map((o: any) => String(o.value));
        return (opcao("model")?.options ?? []).map((o: any) => ({ id: String(o.value), nome: String(o.name ?? o.value), esforcos, padrao: o.value === opcao("model").currentValue }));
      } finally {
        await cliente.encerrar();
      }
    },
    pastaPadrao: (id) => join(process.env.USERPROFILE || homedir(), `.antigravity-${id}`),
  };
}

export const motorAntigravity: Motor = criarMotorAntigravity();
