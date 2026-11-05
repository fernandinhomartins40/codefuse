import { EventEmitter } from "node:events";
import { existsSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { query, type SDKMessage, type PermissionResult } from "@anthropic-ai/claude-agent-sdk";
import type { Perfil, Projeto } from "./config.js";
import { ambienteDoPerfil, copiarHistoricoDaSessao } from "./perfis.js";

export type Status =
  | "parado"
  | "trabalhando"
  | "aguardando_permissao"
  | "pronto"
  | "pausado_limite"
  | "erro";

export interface EntradaLog {
  tipo: "voce" | "claude" | "ferramenta" | "sistema";
  texto: string;
  quando: number;
}

interface PermissaoPendente {
  id: string;
  ferramenta: string;
  resumo: string;
  resolver: (r: PermissionResult) => void;
}

const MAX_LOG = 80;
const MENSAGEM_RETOMADA = "O limite de uso foi renovado. Continue de onde parou.";

export class Sessao extends EventEmitter {
  status: Status = "parado";
  sessionId?: string;
  log: EntradaLog[] = [];
  ultimoResumo = "";
  pausadoAte?: number;
  usoPercentual?: number;
  private fila: string[] = [];
  private permissoes = new Map<string, PermissaoPendente>();
  private abort?: AbortController;
  private timerRetomada?: NodeJS.Timeout;
  private limiteAtingidoNesteTurno = false;

  constructor(public projeto: Projeto, public perfil: Perfil, sessionIdSalvo?: string) {
    super();
    this.sessionId = sessionIdSalvo;
  }

  /** Visao serializavel para o painel. */
  resumo() {
    return {
      id: this.projeto.id,
      nome: this.projeto.nome,
      pasta: this.projeto.pasta,
      prioridade: this.projeto.prioridade,
      perfil: this.perfil.id,
      status: this.status,
      sessionId: this.sessionId,
      ultimoResumo: this.ultimoResumo,
      pausadoAte: this.pausadoAte,
      usoPercentual: this.usoPercentual,
      filaPendente: this.fila.length,
      permissoes: [...this.permissoes.values()].map(({ id, ferramenta, resumo }) => ({ id, ferramenta, resumo })),
      log: this.log.slice(-30),
    };
  }

  enviar(texto: string): void {
    this.fila.push(texto);
    this.registrar("voce", texto);
    if (this.status !== "trabalhando" && this.status !== "aguardando_permissao") void this.processarFila();
    else this.mudou();
  }

  responderPermissao(id: string, permitir: boolean): void {
    const p = this.permissoes.get(id);
    if (!p) return;
    this.permissoes.delete(id);
    p.resolver(permitir ? { behavior: "allow" } : { behavior: "deny", message: "Negado pelo usuario no painel." });
    this.registrar("sistema", `${permitir ? "Permitido" : "Negado"}: ${p.ferramenta}`);
    if (this.permissoes.size === 0 && this.status === "aguardando_permissao") this.definirStatus("trabalhando");
  }

  parar(): void {
    this.fila = [];
    this.abort?.abort();
    for (const p of this.permissoes.values()) p.resolver({ behavior: "deny", message: "Sessao interrompida.", interrupt: true });
    this.permissoes.clear();
  }

  /** Troca manual de conta. So permitida com o projeto parado. */
  trocarPerfil(novo: Perfil): void {
    if (this.status === "trabalhando" || this.status === "aguardando_permissao") {
      throw new Error("Pare o projeto antes de trocar a conta.");
    }
    if (novo.id === this.perfil.id) return;
    if (this.sessionId) {
      const copiou = copiarHistoricoDaSessao(this.sessionId, this.perfil, novo);
      if (!copiou) {
        this.registrar("sistema", "Historico nao encontrado na conta anterior; a proxima mensagem inicia uma conversa nova.");
        this.sessionId = undefined;
      }
    }
    this.cancelarRetomada();
    this.registrar("sistema", `Conta alterada: ${this.perfil.nome} -> ${novo.nome}`);
    this.perfil = novo;
    this.projeto.perfil = novo.id;
    if (this.status === "pausado_limite") this.definirStatus("parado");
    else this.mudou();
  }

  private async processarFila(): Promise<void> {
    const texto = this.fila.shift();
    if (texto === undefined) return;
    this.limiteAtingidoNesteTurno = false;
    this.definirStatus("trabalhando");
    this.abort = new AbortController();

    if (!existsSync(this.projeto.pasta)) {
      this.registrar("sistema", `A pasta do projeto nao existe: ${this.projeto.pasta}. Corrija em config/projetos.json.`);
      this.fila.unshift(texto);
      this.definirStatus("erro");
      return;
    }

    try {
      const conversa = query({
        prompt: texto,
        options: {
          cwd: this.projeto.pasta,
          resume: this.sessionId,
          env: ambienteDoPerfil(this.perfil),
          abortController: this.abort,
          permissionMode: "acceptEdits",
          settingSources: ["user", "project", "local"],
          // Opcional: usar o Claude Code instalado na maquina em vez do binario que vem com o SDK.
          pathToClaudeCodeExecutable: process.env.CLAUDE_EXECUTAVEL || undefined,
          canUseTool: (ferramenta, entrada) => this.pedirPermissao(ferramenta, entrada),
        },
      });
      for await (const msg of conversa) this.tratarMensagem(msg);
    } catch (erro) {
      if (this.abort.signal.aborted) {
        this.registrar("sistema", "Interrompido.");
        this.definirStatus("parado");
      } else if (!this.limiteAtingidoNesteTurno) {
        this.registrar("sistema", `Erro: ${(erro as Error).message}`);
        this.definirStatus("erro");
      }
    }

    if (this.status === "trabalhando") this.definirStatus("pronto");
    if (this.status !== "pausado_limite" && this.fila.length > 0) void this.processarFila();
  }

  private tratarMensagem(msg: SDKMessage): void {
    if ("session_id" in msg && msg.session_id && msg.session_id !== this.sessionId) {
      this.sessionId = msg.session_id;
      this.emit("sessao", this.projeto.id, this.sessionId);
    }

    switch (msg.type) {
      case "assistant":
        for (const bloco of msg.message.content) {
          if (bloco.type === "text" && bloco.text.trim()) this.registrar("claude", bloco.text);
          if (bloco.type === "tool_use") this.registrar("ferramenta", `${bloco.name} ${resumirEntrada(bloco.input)}`);
        }
        break;

      case "rate_limit_event": {
        const info = msg.rate_limit_info;
        if (typeof info.utilization === "number") this.usoPercentual = Math.round(info.utilization * (info.utilization <= 1 ? 100 : 1));
        if (info.status === "rejected") this.pausarPorLimite(info.resetsAt);
        else this.mudou();
        break;
      }

      case "result":
        if (msg.subtype === "success" && !msg.is_error) {
          this.ultimoResumo = msg.result.slice(0, 600);
        } else if (!this.limiteAtingidoNesteTurno) {
          const detalhe = "result" in msg && typeof msg.result === "string" ? msg.result : msg.subtype;
          this.registrar("sistema", `O turno terminou com erro: ${detalhe}`);
          this.definirStatus("erro");
        }
        break;
    }
  }

  /** Limite da conta atual atingido: pausa e agenda a retomada na mesma conta. */
  private pausarPorLimite(resetsAt?: number): void {
    this.limiteAtingidoNesteTurno = true;
    this.cancelarRetomada();
    const ms = resetsAt ? (resetsAt < 1e12 ? resetsAt * 1000 : resetsAt) : undefined;
    this.pausadoAte = ms;
    this.fila.unshift(MENSAGEM_RETOMADA);
    this.definirStatus("pausado_limite");
    this.registrar("sistema", ms ? `Limite atingido. Retoma automaticamente as ${new Date(ms).toLocaleTimeString("pt-BR")}.` : "Limite atingido. Horario de renovacao desconhecido; retome manualmente.");
    if (ms) {
      const espera = Math.max(ms - Date.now() + 60_000, 60_000);
      this.timerRetomada = setTimeout(() => {
        this.pausadoAte = undefined;
        this.registrar("sistema", "Limite renovado. Retomando.");
        this.definirStatus("parado");
        void this.processarFila();
      }, espera);
    }
  }

  private cancelarRetomada(): void {
    if (this.timerRetomada) clearTimeout(this.timerRetomada);
    this.timerRetomada = undefined;
    this.pausadoAte = undefined;
    if (this.fila[0] === MENSAGEM_RETOMADA) this.fila.shift();
  }

  private pedirPermissao(ferramenta: string, entrada: Record<string, unknown>): Promise<PermissionResult> {
    return new Promise((resolver) => {
      const id = randomUUID();
      this.permissoes.set(id, { id, ferramenta, resumo: resumirEntrada(entrada), resolver });
      this.definirStatus("aguardando_permissao");
      this.emit("atencao", this.projeto.id, `${this.projeto.nome} pede permissao para usar ${ferramenta}`);
    });
  }

  private registrar(tipo: EntradaLog["tipo"], texto: string): void {
    this.log.push({ tipo, texto: texto.slice(0, 2000), quando: Date.now() });
    if (this.log.length > MAX_LOG) this.log.splice(0, this.log.length - MAX_LOG);
    this.mudou();
  }

  private definirStatus(s: Status): void {
    const anterior = this.status;
    this.status = s;
    if (s === "pronto" && anterior !== "pronto") this.emit("atencao", this.projeto.id, `${this.projeto.nome} terminou`);
    if (s === "erro") this.emit("atencao", this.projeto.id, `${this.projeto.nome} encontrou um erro`);
    this.mudou();
  }

  private mudou(): void {
    this.emit("mudou", this.projeto.id);
  }
}

function resumirEntrada(entrada: unknown): string {
  if (entrada && typeof entrada === "object") {
    const e = entrada as Record<string, unknown>;
    const principal = e.command ?? e.file_path ?? e.path ?? e.pattern ?? e.url ?? e.description;
    if (typeof principal === "string") return principal.slice(0, 200);
  }
  const json = JSON.stringify(entrada) ?? "";
  return json.length > 200 ? json.slice(0, 200) + "..." : json;
}
