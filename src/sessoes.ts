import { EventEmitter } from "node:events";
import { existsSync } from "node:fs";
import { basename } from "node:path";
import { randomUUID } from "node:crypto";
import {
  query as queryDoSdk,
  type SDKMessage,
  type PermissionResult,
  type PermissionUpdate,
  type SDKRateLimitInfo,
} from "@anthropic-ai/claude-agent-sdk";
import type { EstadoProjetoSalvo, Perfil, Projeto } from "./config.js";
import type { EntradaLog, ProjetoResumo, Status } from "./tipos.js";
import { ambienteDoPerfil, copiarHistoricoDaSessao } from "./perfis.js";
import { lerChave as lerChaveDoCofre } from "./chaves.js";

interface PermissaoPendente {
  id: string;
  ferramenta: string;
  resumo: string;
  suggestions?: PermissionUpdate[];
  resolver: (r: PermissionResult) => void;
}

/** Agenda fn depois de ms e devolve a função que cancela. Injetável para teste. */
export type Agendar = (fn: () => void, ms: number) => () => void;

export interface Dependencias {
  query?: typeof queryDoSdk;
  agendar?: Agendar;
  lerChave?: (projetoId: string) => string | undefined; // RF-16; nos testes, sem tocar no cofre real
}

const agendarPadrao: Agendar = (fn, ms) => {
  const t = setTimeout(fn, ms);
  return () => clearTimeout(t);
};

const MAX_LOG = 80;
export const MENSAGEM_RETOMADA = "Continue de onde parou.";

/**
 * Eventos:
 * - "mudou" ()                                  qualquer mudança visível no resumo
 * - "persistir" ()                              sessionId ou log mudaram (RF-08)
 * - "atencao" (motivo, texto)                   MotivoAtencao
 * - "uso" (perfilId, percentual, renovaEm?)     uso da conta em modo assinatura; exibição e espera do RF-17, nunca escolha de conta
 */
export class Sessao extends EventEmitter {
  status: Status = "parado";
  sessionId?: string;
  log: EntradaLog[];
  ultimoResumo = "";
  atividade = "";
  atualizadoEm = Date.now();
  pausadoAte?: number;
  temChave = false; // definido pelo servidor; a chave em si nunca fica aqui
  externa?: ProjetoResumo["externa"];
  private espera?: string; // RF-17: motivo da espera, definido pelo servidor
  private fila: string[] = [];
  private permissoes = new Map<string, PermissaoPendente>();
  private abort?: AbortController;
  private cancelarTimer?: () => void;
  private limiteAtingidoNesteTurno = false;
  private consultar: typeof queryDoSdk;
  private agendar: Agendar;
  private lerChave: (projetoId: string) => string | undefined;

  constructor(public projeto: Projeto, public perfil: Perfil, salvo: EstadoProjetoSalvo = {}, deps: Dependencias = {}) {
    super();
    this.sessionId = salvo.sessionId;
    this.log = salvo.log ?? [];
    this.ultimoResumo = [...this.log].reverse().find((e) => e.tipo === "claude")?.texto.slice(0, 600) ?? "";
    this.consultar = deps.query ?? queryDoSdk;
    this.agendar = deps.agendar ?? agendarPadrao;
    this.lerChave = deps.lerChave ?? lerChaveDoCofre;
    const pausa = salvo.pausa;
    if (pausa && typeof pausa.ate === "number" && Array.isArray(pausa.fila)) {
      // Servidor reiniciado durante a pausa por limite: volta a pausar e retoma na mesma conta.
      this.fila = pausa.fila.filter((t) => typeof t === "string");
      if (this.fila[0] !== MENSAGEM_RETOMADA) this.fila.unshift(MENSAGEM_RETOMADA);
      this.agendarRetomada(pausa.ate);
    }
  }

  /** O que vai para data/estado.json (RF-08). */
  estadoSalvo(): EstadoProjetoSalvo {
    const pausa = this.status === "pausado_limite" && this.pausadoAte ? { ate: this.pausadoAte, fila: [...this.fila] } : undefined;
    return { sessionId: this.sessionId, log: this.log.slice(-30), pausa };
  }

  get filaAtual(): readonly string[] {
    return this.fila;
  }

  get cobranca() {
    return this.projeto.cobranca === "api" ? "api" : "assinatura";
  }

  get ocupado(): boolean {
    return this.status === "trabalhando" || this.status === "aguardando_permissao";
  }

  resumo(): ProjetoResumo {
    return {
      id: this.projeto.id,
      nome: this.projeto.nome,
      pasta: this.projeto.pasta,
      prioridade: this.projeto.prioridade,
      perfil: this.perfil.id,
      status: this.status,
      sessionId: this.sessionId,
      atividade: this.atividade,
      ultimoResumo: this.ultimoResumo,
      atualizadoEm: this.atualizadoEm,
      pausadoAte: this.pausadoAte,
      filaPendente: this.fila.length,
      permissoes: [...this.permissoes.values()].map(({ id, ferramenta, resumo, suggestions }) => ({
        id,
        ferramenta,
        resumo,
        podeSempre: (suggestions?.length ?? 0) > 0,
      })),
      log: this.log.slice(-30),
      cobranca: this.cobranca,
      temChave: this.temChave,
      externa: this.externa,
    };
  }

  /** Põe a mensagem na fila (RF-07). Devolve a promessa do turno iniciado, se houver. */
  enviar(texto: string): Promise<void> {
    this.fila.push(texto);
    this.registrar("voce", texto);
    // Pausado por limite: a mensagem espera a retomada na mesma conta. Em espera (RF-17): espera a liberação.
    if (this.ocupado || this.status === "pausado_limite" || this.status === "em_espera") return Promise.resolve();
    return this.processarFila();
  }

  /** Devolve false se o pedido não existe mais. */
  responderPermissao(id: string, permitir: boolean, sempre = false): boolean {
    const p = this.permissoes.get(id);
    if (!p) return false;
    this.permissoes.delete(id);
    if (!permitir) p.resolver({ behavior: "deny", message: "Negado pelo usuário no painel." });
    else if (sempre && p.suggestions?.length) p.resolver({ behavior: "allow", updatedPermissions: p.suggestions });
    else p.resolver({ behavior: "allow" });
    this.registrar("sistema", `${permitir ? (sempre ? "Sempre permitido" : "Permitido") : "Negado"}: ${p.ferramenta}`);
    this.depoisDePermissao();
    return true;
  }

  parar(): void {
    this.fila = [];
    this.abort?.abort();
    for (const p of this.permissoes.values()) p.resolver({ behavior: "deny", message: "Sessão interrompida.", interrupt: true });
    this.permissoes.clear();
    if (this.status === "pausado_limite" || this.status === "em_espera") {
      this.cancelarRetomada();
      this.definirStatus("parado", "Interrompido.");
    } else this.mudou();
  }

  /** Esquece o ID da conversa. Só com o projeto parado. */
  novaConversa(): void {
    if (this.ocupado) throw new Error("Pare o projeto antes.");
    this.cancelarRetomada();
    this.sessionId = undefined;
    this.ultimoResumo = "";
    this.registrar("sistema", "Nova conversa.");
    this.definirStatus("parado", "");
  }

  /** Troca manual de conta (RF-10). Só com o projeto parado. */
  trocarPerfil(novo: Perfil): void {
    if (this.ocupado) throw new Error("Pare o projeto antes de trocar a conta.");
    if (novo.id === this.perfil.id) return;
    if (this.sessionId) {
      const copiou = copiarHistoricoDaSessao(this.sessionId, this.perfil, novo);
      if (!copiou) {
        this.registrar("sistema", "Histórico não encontrado na conta anterior. A próxima mensagem inicia uma conversa nova.");
        this.sessionId = undefined;
      }
    }
    this.cancelarRetomada();
    this.registrar("sistema", `Conta alterada: ${this.perfil.nome} para ${novo.nome}.`);
    this.perfil = novo;
    this.projeto.perfil = novo.id;
    if (this.status === "pausado_limite") this.definirStatus("parado", "");
    else this.mudou();
  }

  /**
   * RF-17: com motivo, a próxima mensagem não começa (o turno em andamento segue).
   * Sem motivo, sai da espera e continua a fila. Nunca muda a conta.
   */
  definirEspera(motivo?: string): void {
    if (motivo === this.espera) return;
    this.espera = motivo;
    if (this.status !== "em_espera") return;
    if (motivo) return this.definirStatus("em_espera", motivo);
    this.registrar("sistema", "Fim da espera. Seguindo com a fila.");
    this.definirStatus("parado", "");
    void this.processarFila();
  }

  /** RF-15: hook de uma sessão deste projeto aberta fora do painel (VS Code). */
  marcarExterna(evento: "Stop" | "Notification", mensagem: string): void {
    this.externa = { evento, mensagem: mensagem.slice(0, 600), quando: Date.now() };
    this.emit("atencao", "externa", evento === "Stop" ? `${this.projeto.nome} terminou no VS Code` : mensagem.slice(0, 200));
    this.mudou();
  }

  private async processarFila(): Promise<void> {
    if (this.fila.length === 0) return;
    if (this.espera) {
      if (this.status !== "em_espera") this.registrar("sistema", `${this.espera}. A fila continua quando o uso cair ou a conta renovar.`);
      return this.definirStatus("em_espera", this.espera);
    }
    const texto = this.fila.shift()!;
    this.limiteAtingidoNesteTurno = false;
    this.definirStatus("trabalhando", "Pensando");
    const abort = (this.abort = new AbortController());

    if (!existsSync(this.projeto.pasta)) {
      this.fila.unshift(texto);
      const erro = `A pasta do projeto não existe: ${this.projeto.pasta}. Corrija em config/projetos.json.`;
      this.registrar("sistema", erro);
      this.definirStatus("erro", erro);
      return;
    }

    let chaveApi: string | undefined;
    if (this.cobranca === "api") {
      chaveApi = this.lerChave(this.projeto.id);
      if (!chaveApi) {
        this.fila.unshift(texto);
        const erro = "Modo API sem chave. Cadastre a chave em Cobrança, no menu do projeto.";
        this.registrar("sistema", erro);
        this.definirStatus("erro", erro);
        return;
      }
    }

    try {
      const conversa = this.consultar({
        prompt: texto,
        options: {
          cwd: this.projeto.pasta,
          resume: this.sessionId,
          env: ambienteDoPerfil(this.perfil, chaveApi),
          abortController: abort,
          permissionMode: "acceptEdits", // sem isto o SDK usa 'auto' (RF-09)
          settingSources: ["user", "project", "local"],
          // Opcional: usar o Claude Code instalado na máquina em vez do binário do SDK.
          pathToClaudeCodeExecutable: process.env.CLAUDE_EXECUTAVEL || undefined,
          canUseTool: (ferramenta, entrada, { signal, suggestions }) => this.pedirPermissao(ferramenta, entrada, signal, suggestions),
        },
      });
      for await (const msg of conversa) this.tratarMensagem(msg);
    } catch (erro) {
      if (abort.signal.aborted) {
        this.registrar("sistema", "Interrompido.");
        this.definirStatus("parado", "Interrompido.");
      } else if (!this.limiteAtingidoNesteTurno) {
        const texto = `Erro: ${(erro as Error)?.message ?? String(erro)}`;
        this.registrar("sistema", texto);
        this.definirStatus("erro", ultimaLinha(texto));
      }
    }

    if (this.ocupado) this.definirStatus("pronto", primeiraLinha(this.ultimoResumo) || "Pronto");
    if (this.status !== "pausado_limite" && this.status !== "erro" && this.fila.length > 0) return this.processarFila();
  }

  private tratarMensagem(msg: SDKMessage): void {
    if ("session_id" in msg && msg.session_id && msg.session_id !== this.sessionId) {
      this.sessionId = msg.session_id;
      this.emit("persistir");
    }

    switch (msg.type) {
      case "assistant":
        for (const bloco of msg.message.content) {
          if (bloco.type === "text" && bloco.text.trim()) this.registrar("claude", bloco.text);
          if (bloco.type === "tool_use") {
            this.registrar("ferramenta", `${bloco.name} ${resumirEntrada(bloco.input)}`);
            if (this.status === "trabalhando") this.atividade = descreverFerramenta(bloco.name, bloco.input);
          }
        }
        break;

      case "rate_limit_event":
        this.tratarLimite(msg.rate_limit_info);
        break;

      case "result":
        if (msg.subtype === "success" && !msg.is_error) {
          this.ultimoResumo = msg.result.slice(0, 600);
        } else if (!this.limiteAtingidoNesteTurno) {
          const detalhe = msg.subtype === "success" ? msg.result : msg.errors?.join("\n") || msg.subtype;
          const texto = `O turno terminou com erro: ${detalhe}`;
          this.registrar("sistema", texto);
          this.definirStatus("erro", ultimaLinha(texto));
        }
        break;
    }
  }

  /** RF-11: uso em % para exibição; pausa só quando a conta recusa e não há créditos extras liberados. */
  private tratarLimite(info: SDKRateLimitInfo): void {
    // Em modo api o evento fala do limite da chave, não da conta: fica fora do indicador e do RF-17.
    if (typeof info.utilization === "number" && this.cobranca === "assinatura") {
      const percentual = Math.round(info.utilization <= 1 ? info.utilization * 100 : info.utilization);
      const renovaEm = info.resetsAt ? (info.resetsAt < 1e12 ? info.resetsAt * 1000 : info.resetsAt) : undefined;
      this.emit("uso", this.perfil.id, percentual, renovaEm);
    }
    const creditosExtras = info.overageStatus === "allowed" || info.overageStatus === "allowed_warning";
    if (info.status === "rejected" && !creditosExtras) this.pausarPorLimite(info.resetsAt);
    else this.mudou();
  }

  /** RF-12: limite da conta atual atingido. Pausa e agenda a retomada na MESMA conta. */
  private pausarPorLimite(resetsAt?: number): void {
    this.limiteAtingidoNesteTurno = true;
    this.cancelarRetomada();
    const ms = resetsAt ? (resetsAt < 1e12 ? resetsAt * 1000 : resetsAt) : undefined;
    this.pausadoAte = ms;
    this.fila.unshift(MENSAGEM_RETOMADA);
    if (ms) {
      this.agendarRetomada(ms);
      this.registrar("sistema", `Limite atingido. Retoma sozinho às ${hora(ms)}, na mesma conta.`);
    } else {
      this.registrar("sistema", "Limite atingido. Horário de renovação desconhecido. Retome manualmente.");
      this.definirStatus("pausado_limite", "Limite atingido");
    }
  }

  private agendarRetomada(ms: number): void {
    this.pausadoAte = ms;
    this.definirStatus("pausado_limite", `Retoma às ${hora(ms)}`);
    this.cancelarTimer = this.agendar(() => {
      this.cancelarTimer = undefined;
      this.pausadoAte = undefined;
      this.registrar("sistema", "Limite renovado. Retomando.");
      this.definirStatus("parado", "");
      void this.processarFila();
    }, Math.max(ms - Date.now() + 60_000, 60_000));
  }

  private cancelarRetomada(): void {
    const pausado = this.pausadoAte !== undefined;
    this.cancelarTimer?.();
    this.cancelarTimer = undefined;
    this.pausadoAte = undefined;
    if (this.fila[0] === MENSAGEM_RETOMADA) this.fila.shift();
    if (pausado) this.emit("persistir"); // a pausa salva não pode voltar depois de parar ou trocar a conta
  }

  private pedirPermissao(
    ferramenta: string,
    entrada: Record<string, unknown>,
    signal: AbortSignal,
    suggestions?: PermissionUpdate[],
  ): Promise<PermissionResult> {
    return new Promise((resolver) => {
      const id = randomUUID();
      const resumo = resumirEntrada(entrada);
      this.permissoes.set(id, { id, ferramenta, resumo, suggestions, resolver });
      signal.addEventListener(
        "abort",
        () => {
          if (this.permissoes.delete(id)) this.depoisDePermissao();
        },
        { once: true },
      );
      this.definirStatus("aguardando_permissao", `Quer rodar ${resumo}`);
      this.emit("atencao", "permissao", `${this.projeto.nome} pede permissão para usar ${ferramenta}`);
    });
  }

  private depoisDePermissao(): void {
    const proxima = this.permissoes.values().next().value;
    if (proxima) this.definirStatus("aguardando_permissao", `Quer rodar ${proxima.resumo}`);
    else if (this.status === "aguardando_permissao") this.definirStatus("trabalhando", "Pensando");
    else this.mudou();
  }

  private registrar(tipo: EntradaLog["tipo"], texto: string): void {
    this.log.push({ tipo, texto: texto.slice(0, 2000), quando: Date.now() });
    if (this.log.length > MAX_LOG) this.log.splice(0, this.log.length - MAX_LOG);
    this.emit("persistir");
    this.mudou();
  }

  private definirStatus(s: Status, atividade: string): void {
    const anterior = this.status;
    this.atividade = atividade;
    if (s !== anterior) {
      this.status = s;
      this.atualizadoEm = Date.now();
      if (s === "pronto") this.emit("atencao", "pronto", `${this.projeto.nome} terminou`);
      if (s === "erro") this.emit("atencao", "erro", `${this.projeto.nome} encontrou um erro`);
      if (s === "em_espera") this.emit("atencao", "espera", `${this.projeto.nome} em espera. ${atividade.replace(/^Em espera: c/, "C")}`);
    }
    this.mudou();
  }

  private mudou(): void {
    this.emit("mudou");
  }
}

function hora(ms: number): string {
  return new Date(ms).toLocaleTimeString("pt-BR", { hour: "2-digit", minute: "2-digit" });
}

function primeiraLinha(texto: string): string {
  return (texto.split("\n").find((l) => l.trim()) ?? "").trim().slice(0, 200);
}

function ultimaLinha(texto: string): string {
  return (texto.split("\n").filter((l) => l.trim()).pop() ?? "").trim().slice(0, 200);
}

function descreverFerramenta(nome: string, entrada: unknown): string {
  const e = (entrada && typeof entrada === "object" ? entrada : {}) as Record<string, unknown>;
  const arquivo = typeof e.file_path === "string" ? basename(e.file_path) : typeof e.notebook_path === "string" ? basename(e.notebook_path) : "";
  if (["Edit", "MultiEdit", "Write", "NotebookEdit"].includes(nome)) return `Editando ${arquivo}`.trim();
  if (nome === "Read") return `Lendo ${arquivo}`.trim();
  if ((nome === "Bash" || nome === "PowerShell") && typeof e.command === "string") return `Rodando ${primeiraLinha(e.command).slice(0, 120)}`;
  return `Usando ${nome}`;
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
