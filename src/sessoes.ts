import { EventEmitter } from "node:events";
import { existsSync } from "node:fs";
import { basename, resolve } from "node:path";
import { randomUUID } from "node:crypto";
import { autorPadrao, chavesOrquestrador, type AgenteProjeto, type EstadoProjetoSalvo, type Perfil, type Projeto } from "./config.js";
import type { AgenteResumo, Autor, EntradaLinha, EntradaLog, PassoTrabalho, ProjetoResumo, Status } from "./tipos.js";
import { fimDaSaida, lerPasso } from "./passos.js";
import { frasear } from "./frases-passos.js";
import { NOME_PROVEDOR, type InfoLimite, type Motor, type PedidoPermissao, type Provedor, type RespostaPermissao } from "./motores/contrato.js";
import { acessoMcp } from "./mcp-acesso.js";
import { iaDeMidia } from "./midia.js";
import { lerChave as lerChaveDoCofre } from "./chaves.js";
import { branchDa, criarCopia } from "./worktree.js";
import { economia } from "./orquestra/economia.js";
import { grafo as grafoPadrao } from "./orquestra/grafo.js";
import type { Grafo } from "./orquestra/contratos.js";

interface PermissaoPendente {
  id: string;
  ferramenta: string;
  resumo: string;
  podeSempre: boolean;
  resolver: (r: RespostaPermissao) => void;
}

/** Agenda fn depois de ms e devolve a função que cancela. Injetável para teste. */
export type Agendar = (fn: () => void, ms: number) => () => void;

export interface Dependencias {
  agendar?: Agendar;
  lerChave?: (projetoId: string, provedor: Provedor) => string | undefined; // RF-16; nos testes, sem tocar no cofre real
  antesDoTurno?: (s: Sessao) => Promise<void>; // o projeto decide a pasta (cópia isolada) antes de cada turno
  grafo?: Pick<Grafo, "indexar" | "servidorMcp">; // grafo de código do orquestrador novo; nos testes, um falso
}

const agendarPadrao: Agendar = (fn, ms) => {
  const t = setTimeout(fn, ms);
  return () => clearTimeout(t);
};

const MAX_LOG = 80;
const MAX_RESPOSTA = 12_000; // letras de uma resposta da IA
const RITMO_PARCIAL_MS = 90;
export const MAX_LINHA = 300; // entradas da linha do tempo guardadas por projeto
export const MENSAGEM_RETOMADA = "Continue de onde parou.";

/** Modelo, esforço e permissão de cada IA, escolhidos em Ajustes (ias.ts). Lido a cada turno; sem o servidor, pede permissão. */
type ComoTrabalha = { modelo?: string; esforco?: string; semPedir?: boolean };
let comoTrabalha: (p: Provedor) => ComoTrabalha = () => ({});
export function definirComoTrabalha(f: (p: Provedor) => ComoTrabalha): void {
  comoTrabalha = f;
}
export const comoTrabalhaA = (p: Provedor) => comoTrabalha(p);

/**
 * Um agente (Claude, Codex ou Antigravity) de um projeto. Igual para os três: o motor só executa o turno.
 * Eventos:
 * - "mudou" ()                                  qualquer mudança visível no resumo
 * - "persistir" ()                              sessionId, log ou cópia isolada mudaram (RF-08)
 * - "registro" (entrada: EntradaLog)            entrada nova no log (vai para a linha do tempo do projeto)
 * - "passo" (entrada: EntradaLog)               um passo do log terminou (a mesma entrada, mudada)
 * - "parcial" (texto)                           o que a IA escreve agora; "" quando o bloco acaba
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
  copia?: string; // pasta da cópia isolada (git worktree), quando houver
  arquivo?: string; // arquivo da última ferramenta do turno em andamento; some quando o turno acaba
  marcaUso?: { plano?: string; tarefaId?: string }; // o coordenador novo marca a tarefa do turno: o gasto entra nela e no plano
  private desde?: number; // começo do turno em andamento
  private espera?: string; // RF-17: motivo da espera, definido pelo servidor
  private fila: string[] = [];
  private permissoes = new Map<string, PermissaoPendente>();
  private abort?: AbortController;
  private cancelarTimer?: () => void;
  private limiteAtingidoNesteTurno = false;
  private emTurno = false; // executarTurno ainda não voltou, mesmo com o status já em pausado_limite ou parado
  private agendar: Agendar;
  private lerChave: (projetoId: string, provedor: Provedor) => string | undefined;
  private antesDoTurno?: (s: Sessao) => Promise<void>;
  private grafo: Pick<Grafo, "indexar" | "servidorMcp">;

  constructor(
    public projeto: Projeto,
    public agente: AgenteProjeto,
    public perfil: Perfil,
    public motor: Motor,
    salvo: EstadoProjetoSalvo = {},
    deps: Dependencias = {},
  ) {
    super();
    this.sessionId = salvo.sessionId;
    this.log = (salvo.log ?? []).map(semFicarFazendo);
    this.copia = typeof salvo.copia === "string" && existsSync(salvo.copia) ? salvo.copia : undefined;
    this.ultimoResumo = [...this.log].reverse().find((e) => e.tipo === "claude")?.texto.slice(0, 600) ?? "";
    this.agendar = deps.agendar ?? agendarPadrao;
    this.lerChave = deps.lerChave ?? lerChaveDoCofre;
    this.antesDoTurno = deps.antesDoTurno;
    this.grafo = deps.grafo ?? grafoPadrao;
    const pausa = salvo.pausa;
    if (pausa && typeof pausa.ate === "number" && Array.isArray(pausa.fila)) {
      // Servidor reiniciado durante a pausa por limite: volta a pausar e retoma na mesma conta.
      this.fila = pausa.fila.filter((t) => typeof t === "string");
      // Fila vazia: o coordenador novo levou a tarefa de volta ao plano (tirarDaFila); não há o que retomar.
      if (this.fila.length && this.fila[0] !== MENSAGEM_RETOMADA) this.fila.unshift(MENSAGEM_RETOMADA);
      if (pausa.ate > 0) this.agendarRetomada(pausa.ate);
      else this.definirStatus("pausado_limite", "Limite atingido"); // sem horário: espera o Retomar
    }
  }

  get provedor(): Provedor {
    return this.agente.provedor;
  }

  /** Chave única do agente: "<projeto>:<provedor>". */
  get id(): string {
    return `${this.projeto.id}:${this.provedor}`;
  }

  /** Onde o agente trabalha: a cópia isolada ou a pasta do projeto. */
  get pastaEfetiva(): string {
    return this.copia ?? this.projeto.pasta;
  }

  /** "Loja" com um agente; "Loja (Codex)" quando o projeto tem mais de um. */
  get nome(): string {
    return this.projeto.agentes.length > 1 ? `${this.projeto.nome} (${NOME_PROVEDOR[this.provedor]})` : this.projeto.nome;
  }

  /** O que vai para data/estado.json (RF-08). */
  estadoSalvo(): EstadoProjetoSalvo {
    const pausa = this.status === "pausado_limite" ? { ate: this.pausadoAte ?? 0, fila: [...this.fila] } : undefined;
    return { sessionId: this.sessionId, log: this.log.slice(-30), pausa, copia: this.copia };
  }

  get filaAtual(): readonly string[] {
    return this.fila;
  }

  /** Tira da fila o que `tirar` apontar (no reinício, o coordenador novo leva a tarefa de volta ao plano: nunca em duas filas). */
  tirarDaFila(tirar: (texto: string) => boolean): void {
    const antes = this.fila.length;
    this.fila = this.fila.filter((t) => !tirar(t));
    if (this.fila.length !== antes) this.emit("persistir");
  }

  get cobranca() {
    return this.agente.cobranca === "api" ? "api" : "assinatura";
  }

  /** Inclui o turno que ainda roda depois do aviso de limite ou do Parar: um turno por agente, sempre. */
  get ocupado(): boolean {
    return this.emTurno || this.status === "trabalhando" || this.status === "aguardando_permissao";
  }

  resumo(): AgenteResumo {
    return {
      provedor: this.provedor,
      perfil: this.perfil.id,
      status: this.status,
      atividade: this.atividade,
      ultimoResumo: this.ultimoResumo,
      atualizadoEm: this.atualizadoEm,
      permissoes: [...this.permissoes.values()].map(({ id, ferramenta, resumo, podeSempre }) => ({ id, ferramenta, resumo, podeSempre })),
      log: this.log.slice(-30),
      filaPendente: this.fila.length,
      pausadoAte: this.pausadoAte,
      sessionId: this.sessionId,
      cobranca: this.cobranca,
      temChave: this.temChave,
      pasta: this.pastaEfetiva,
      isolado: this.copia !== undefined,
      ...(this.arquivo && { arquivo: this.arquivo }),
      ...(this.desde && { desde: this.desde }),
    };
  }

  temPermissao(id: string): boolean {
    return this.permissoes.has(id);
  }

  /** Põe a mensagem na fila (RF-07). Devolve a promessa do turno iniciado, se houver. */
  enviar(texto: string, autor: "voce" | "coordenador" = "voce"): Promise<void> {
    this.fila.push(texto);
    this.registrar("voce", texto, { autor });
    // Pausado por limite: a mensagem espera a retomada na mesma conta. Em espera (RF-17): espera a liberação.
    if (this.ocupado || this.status === "pausado_limite" || this.status === "em_espera") return Promise.resolve();
    return this.processarFila();
  }

  /** Devolve false se o pedido não existe mais. */
  responderPermissao(id: string, permitir: boolean, sempre = false): boolean {
    const p = this.permissoes.get(id);
    if (!p) return false;
    this.permissoes.delete(id);
    p.resolver({ permitir, sempre: permitir && sempre && p.podeSempre });
    this.registrar("sistema", `${permitir ? (sempre ? "Sempre permitido" : "Permitido") : "Negado"}: ${p.ferramenta}`);
    this.depoisDePermissao();
    return true;
  }

  parar(): void {
    this.fila = [];
    this.abort?.abort();
    // O sinal já está abortado: o motor responde "interrompido" ao provedor.
    for (const p of this.permissoes.values()) p.resolver({ permitir: false });
    this.permissoes.clear();
    if (this.status === "pausado_limite" || this.status === "em_espera") {
      this.cancelarRetomada();
      this.definirStatus("parado", "Interrompido.");
      this.emit("persistir"); // já parado: a pausa salva (com ou sem horário) sai do estado.json
    } else this.mudou();
  }

  /**
   * RF-12: sai da pausa por limite antes do horário (ou quando não há horário) e segue a fila com "Continue de onde
   * parou", SEMPRE na mesma conta. Se a conta ainda estiver no limite, o turno pausa de novo.
   */
  retomar(): void {
    if (this.status !== "pausado_limite") throw new Error("O projeto não está pausado por limite.");
    this.cancelarTimer?.();
    this.cancelarTimer = undefined;
    this.pausadoAte = undefined;
    this.registrar("sistema", `Retomado à mão, na mesma conta (${this.perfil.nome}).`);
    this.definirStatus("parado", "");
    this.emit("persistir"); // a pausa salva sai do estado.json
    void this.processarFila(); // com um turno ainda rodando, a fila segue quando ele terminar
  }

  /** Esquece o ID da conversa. Só com o agente parado. */
  novaConversa(): void {
    if (this.ocupado) throw new Error("Pare o projeto antes.");
    this.cancelarRetomada();
    this.sessionId = undefined;
    this.ultimoResumo = "";
    this.registrar("sistema", "Nova conversa.");
    this.definirStatus("parado", "");
  }

  /** Troca manual de conta (RF-10), só entre contas do mesmo provedor. Só com o agente parado. */
  trocarPerfil(novo: Perfil): void {
    if (novo.provedor !== this.provedor) {
      throw new Error(`A conta ${novo.nome} é do ${NOME_PROVEDOR[novo.provedor]}; este agente é do ${NOME_PROVEDOR[this.provedor]}.`);
    }
    if (this.ocupado) throw new Error("Pare o projeto antes de trocar a conta.");
    if (novo.id === this.perfil.id) return;
    if (this.sessionId) {
      const copiou = this.perfil.pasta ? (this.motor.copiarConversa?.(this.sessionId, this.perfil, novo) ?? false) : false;
      if (!copiou) {
        this.registrar("sistema", "Histórico não encontrado na conta anterior. A próxima mensagem inicia uma conversa nova.");
        this.sessionId = undefined;
      }
    }
    this.cancelarRetomada();
    this.registrar("sistema", `Conta alterada: ${this.perfil.nome} para ${novo.nome}.`);
    this.perfil = novo;
    this.agente.perfil = novo.id;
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

  private async processarFila(): Promise<void> {
    if (this.emTurno || this.fila.length === 0) return; // turno rodando: a fila segue quando ele terminar
    if (this.espera) {
      if (this.status !== "em_espera") this.registrar("sistema", `${this.espera}. A fila continua quando o uso cair ou a conta renovar.`);
      return this.definirStatus("em_espera", this.espera);
    }
    const texto = this.fila.shift()!;
    this.emTurno = true;
    try {
      await this.turno(texto);
    } finally {
      this.emTurno = false;
      this.desde = undefined;
      if (this.arquivo) {
        this.arquivo = undefined;
        this.mudou();
      }
    }
    // Depois de um erro a fila fica parada: o erro tende a se repetir (sem login, sem chave, pasta sumida) e a
    // mensagem seguinte pode depender da que falhou. Ela segue, na ordem, quando o usuário mandar outra mensagem.
    if (this.status !== "pausado_limite" && this.status !== "erro" && this.fila.length > 0) return this.processarFila();
  }

  private async turno(texto: string): Promise<void> {
    this.limiteAtingidoNesteTurno = false;
    this.definirStatus("trabalhando", "Pensando");
    const abort = (this.abort = new AbortController());
    this.desde = Date.now();

    if (this.antesDoTurno) {
      await this.antesDoTurno(this).catch((e: Error) => this.registrar("sistema", e.message));
      if (abort.signal.aborted) {
        this.registrar("sistema", "Interrompido.");
        return this.definirStatus("parado", "Interrompido.");
      }
    }

    const falha = (erro: string) => {
      this.fila.unshift(texto);
      this.registrar("sistema", erro);
      this.definirStatus("erro", erro);
    };
    if (!this.perfil.pasta) return falha(`A conta ${this.agente.perfil} não existe mais. Escolha a conta do agente.`);
    if (!existsSync(this.pastaEfetiva)) return falha(`A pasta do projeto não existe: ${this.pastaEfetiva}. Corrija a pasta no projeto.`);

    let chaveApi: string | undefined;
    if (this.cobranca === "api") {
      chaveApi = this.lerChave(this.projeto.id, this.provedor);
      if (!chaveApi) return falha("Modo API sem chave. Cadastre a chave em Cobrança, no menu do projeto.");
    }

    // Grafo de código, só com o orquestrador novo: sempre o da pasta principal. Sem ele pronto (primeira vez, ou sem
    // Python), prepara e indexa por fora e o turno segue sem; depois de uma falha o grafo espera 10 min para tentar de novo.
    const comGrafo = chavesOrquestrador(this.projeto).orquestradorNovo;
    const grafo = comGrafo ? this.grafo.servidorMcp(this.projeto.pasta) : undefined;
    if (comGrafo && !grafo) void this.grafo.indexar(this.projeto.pasta);
    let mexeu = false; // editou, criou ou rodou comando (commit incluso): o grafo reindexa no fim do turno

    let r;
    try {
      r = await this.motor.executarTurno({
        texto,
        pasta: this.pastaEfetiva,
        sessaoId: this.sessionId,
        conta: this.perfil,
        chaveApi,
        sinal: abort.signal,
        ...comoTrabalha(this.provedor),
        mcp: acessoMcp(this.id),
        grafo,
        eventos: {
          sessao: (id) => {
            if (id && id !== this.sessionId) {
              this.sessionId = id;
              this.emit("persistir");
            }
          },
          texto: (t) => {
            this.parcial("");
            if (t.trim()) this.registrar("claude", t);
          },
          ferramenta: (nome, entrada, id) => {
            this.parcial("");
            const arquivo = arquivoDaFerramenta(entrada);
            if (arquivo) this.arquivo = arquivo;
            const passo = lerPasso(nome, entrada);
            if (passo.acao === "editar" || passo.acao === "criar" || passo.acao === "rodar") mexeu = true;
            this.registrar("ferramenta", `${nome} ${resumirEntrada(entrada)}`, { arquivo, passo: { id: id ?? randomUUID(), estado: "fazendo", ...passo } });
            if (this.status === "trabalhando") this.atividade = descreverFerramenta(nome, entrada);
          },
          resultado: (id, r) => this.terminarPasso(id, r.ok, r.saida, r.nome ? lerPasso(r.nome, r.entrada) : undefined),
          parcial: (t) => this.parcial(t),
          ajudante: (pai, nome, entrada) => this.passoDoAjudante(pai, nome, entrada),
          pedirPermissao: (p, sinal) => this.pedirPermissao(p.ferramenta, p.resumo, p.podeSempre, sinal),
          limite: (info) => this.tratarLimite(info),
        },
      });
    } catch (erro) {
      r = { ok: false, erro: `Erro: ${(erro as Error)?.message ?? String(erro)}` }; // o motor não deveria lançar
    }

    // plano e tarefa: só quando o coordenador novo marcou o turno; senão o gasto entra só no projeto
    if ("uso" in r && r.uso) economia.registrar({ projetoId: this.projeto.id, provedor: this.provedor, ...this.marcaUso, ...r.uso });
    if (comGrafo && mexeu) void this.grafo.indexar(this.projeto.pasta); // processo à parte; nunca lança
    this.parcial("");
    this.fecharPassos(r.ok && !abort.signal.aborted);
    if (abort.signal.aborted) {
      this.registrar("sistema", "Interrompido.");
      this.definirStatus("parado", "Interrompido.");
    } else if (r.limiteAtingido && !this.limiteAtingidoNesteTurno) {
      this.pausarPorLimite(undefined); // o motor viu o limite sem evento com horário
    } else if (r.ok) {
      if (r.resumo !== undefined) this.ultimoResumo = r.resumo.slice(0, 600);
    } else if (!this.limiteAtingidoNesteTurno) {
      const texto = r.erro || "O turno terminou com erro.";
      this.registrar("sistema", texto);
      this.definirStatus("erro", ultimaLinha(texto));
    }

    if (this.status === "trabalhando" || this.status === "aguardando_permissao") this.definirStatus("pronto", primeiraLinha(this.ultimoResumo) || "Pronto");
  }

  /** RF-11: uso em % para exibição; pausa só quando a conta recusa (o motor já descontou o excedente liberado). */
  private tratarLimite(info: InfoLimite): void {
    // Em modo api o evento fala do limite da chave, não da conta: fica fora do indicador e do RF-17.
    if (typeof info.usoPercentual === "number" && this.cobranca === "assinatura") {
      this.emit("uso", this.perfil.id, info.usoPercentual, info.renovaEm);
    }
    if (info.recusado) this.pausarPorLimite(info.renovaEm);
    else this.mudou();
  }

  /** RF-12: limite da conta atual atingido. Pausa e agenda a retomada na MESMA conta. */
  private pausarPorLimite(ms?: number): void {
    this.limiteAtingidoNesteTurno = true;
    this.cancelarRetomada();
    this.pausadoAte = ms;
    this.fila.unshift(MENSAGEM_RETOMADA);
    if (ms) {
      this.agendarRetomada(ms);
      this.registrar("sistema", `Limite atingido. Retoma sozinho às ${hora(ms)}, na mesma conta.`);
    } else {
      this.definirStatus("pausado_limite", "Limite atingido"); // antes do registrar: o "persistir" dele já salva a pausa
      this.registrar("sistema", "Limite atingido. Horário de renovação desconhecido. Use Retomar quando a conta renovar, na mesma conta.");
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

  private pedirPermissao(ferramenta: string, resumo: string, podeSempre: boolean, signal: AbortSignal): Promise<RespostaPermissao> {
    // O dono liberou tudo em Ajustes. O que foi feito continua na linha do tempo, pelos passos da IA.
    if (comoTrabalha(this.provedor).semPedir) return Promise.resolve({ permitir: !signal.aborted });
    return new Promise((resolver) => {
      const id = randomUUID();
      this.permissoes.set(id, { id, ferramenta, resumo, podeSempre, resolver });
      signal.addEventListener(
        "abort",
        () => {
          // O sinal pode ser o do próprio turno (parar): o pedido precisa ser resolvido, senão o motor espera para sempre.
          if (!this.permissoes.delete(id)) return;
          resolver({ permitir: false });
          this.depoisDePermissao();
        },
        { once: true },
      );
      this.definirStatus("aguardando_permissao", `Quer rodar ${resumo}`);
      this.emit("atencao", "permissao", `${this.nome} pede permissão para usar ${ferramenta}`);
    });
  }

  /** Pedido de um turno de mídia (fora da fila): aparece no painel deste agente; depois o status volta ao de antes. */
  async permissaoDeMidia(p: PedidoPermissao, sinal: AbortSignal): Promise<RespostaPermissao> {
    const antes = { status: this.status, atividade: this.atividade };
    const r = await this.pedirPermissao(p.ferramenta, p.resumo, p.podeSempre, sinal);
    if (!this.emTurno && this.permissoes.size === 0) {
      this.status = antes.status;
      this.atividade = antes.atividade;
      this.mudou();
    }
    return r;
  }

  private depoisDePermissao(): void {
    const proxima = this.permissoes.values().next().value;
    if (proxima) this.definirStatus("aguardando_permissao", `Quer rodar ${proxima.resumo}`);
    else if (this.status === "aguardando_permissao") this.definirStatus("trabalhando", "Pensando");
    else this.mudou();
  }

  /** Sem autor: pelo tipo (voce, sistema) ou o provedor do agente (claude, ferramenta). */
  registrar(tipo: EntradaLog["tipo"], texto: string, extra: { autor?: Autor; arquivo?: string; para?: "coordenador"; passo?: PassoTrabalho } = {}): void {
    const entrada: EntradaLog = { tipo, autor: extra.autor ?? autorPadrao(tipo, this.provedor), texto: ocultarSegredos(texto).slice(0, tipo === "claude" ? MAX_RESPOSTA : 2000), quando: Date.now() };
    if (extra.arquivo) entrada.arquivo = ocultarSegredos(extra.arquivo).slice(0, 300);
    if (extra.para) entrada.para = extra.para;
    if (extra.passo) entrada.passo = limparPasso(extra.passo);
    this.log.push(entrada);
    if (this.log.length > MAX_LOG) this.log.splice(0, this.log.length - MAX_LOG);
    this.emit("registro", entrada);
    this.emit("persistir");
    this.mudou();
  }

  private passoAberto(id: string): (EntradaLog & { passo: PassoTrabalho }) | undefined {
    return this.log.filter((x): x is EntradaLog & { passo: PassoTrabalho } => x.passo?.id === id && x.passo.estado === "fazendo").at(-1);
  }

  /** Um ajudante chamado pela IA deu mais um passo: conta nele, sem encher a conversa. */
  private passoDoAjudante(pai: string, nome: string, entrada: unknown): void {
    const e = this.passoAberto(pai);
    if (!e) return;
    const { acao, alvo } = lerPasso(nome, entrada);
    e.passo = limparPasso({ ...e.passo, ajudante: { passos: (e.passo.ajudante?.passos ?? 0) + 1, acao, alvo: alvo && ocultarSegredos(alvo).slice(0, 200) } });
    this.emit("passo", e);
  }

  /** A ferramenta respondeu: o passo fecha com o resultado. Sem o passo (já saiu do log), nada. */
  terminarPasso(id: string, ok: boolean, saida = "", visto?: Partial<PassoTrabalho>): void {
    const e = this.passoAberto(id);
    if (!e) return;
    const p = { ...e.passo, ...visto, id, estado: ok ? ("ok" as const) : ("erro" as const), fim: Date.now() };
    // Leitura e busca que deram certo: o conteúdo do arquivo não interessa. Comando e erro, sim.
    if (saida.trim() && (!ok || p.acao === "rodar")) p.trecho = fimDaSaida(saida);
    e.passo = limparPasso(p);
    this.emit("passo", e);
    this.emit("persistir");
  }

  /** Fim do turno: nenhum passo fica "fazendo" para sempre. */
  private fecharPassos(ok: boolean): void {
    for (const e of this.log) if (e.passo?.estado === "fazendo") this.terminarPasso(e.passo.id, ok);
  }

  private textoParcial = "";
  private timerParcial?: ReturnType<typeof setTimeout>;
  /** O texto que a IA escreve agora, para a tela. Só passa; não é guardado. */
  private parcial(texto: string): void {
    if (!texto && !this.textoParcial) return;
    this.textoParcial = texto;
    const mandar = () => {
      this.timerParcial = undefined;
      this.emit("parcial", ocultarSegredos(this.textoParcial).slice(0, MAX_RESPOSTA));
    };
    if (!texto) return clearTimeout(this.timerParcial), mandar();
    this.timerParcial ??= setTimeout(mandar, RITMO_PARCIAL_MS);
  }

  private definirStatus(s: Status, atividade: string): void {
    const anterior = this.status;
    this.atividade = atividade;
    if (s !== anterior) {
      this.status = s;
      this.atualizadoEm = Date.now();
      if (s === "pronto") this.emit("atencao", "pronto", `${this.nome} terminou`);
      if (s === "erro") this.emit("atencao", "erro", `${this.nome} encontrou um erro`);
      if (s === "pausado_limite") {
        const renova = this.pausadoAte ? `Renova às ${hora(this.pausadoAte)}` : "Sem horário de renovação";
        this.emit("atencao", "limite", `${this.nome} atingiu o limite da conta ${this.perfil.nome}. ${renova}. Escolha como seguir.`);
      }
      if (s === "em_espera") this.emit("atencao", "espera", `${this.nome} em espera. ${atividade.replace(/^Em espera: c/, "C")}`);
    }
    this.mudou();
  }

  private mudou(): void {
    this.emit("mudou");
  }
}

/** Do mais urgente para o menos: o status geral do projeto é o primeiro que algum agente tiver. */
const URGENCIA: Status[] = ["aguardando_permissao", "erro", "trabalhando", "pausado_limite", "em_espera", "pronto", "parado"];

const mesmaPasta = (a: string, b: string) => resolve(a).toLowerCase() === resolve(b).toLowerCase();

export interface DepsProjeto {
  perfil(id: string): Perfil | undefined;
  motor(provedor: Provedor): Motor | undefined;
  salvo?(provedor: Provedor): EstadoProjetoSalvo | undefined;
  sessao?: Omit<Dependencias, "antesDoTurno">; // agendar e lerChave, nos testes
  linha?: EntradaLinha[]; // linha do tempo salva; sem ela, começa dos logs salvos dos agentes
}

/** Motor que só explica por que o agente não roda (motor ausente nesta versão). */
function motorIndisponivel(provedor: Provedor): Motor {
  const erro = `O ${NOME_PROVEDOR[provedor]} não está disponível nesta versão do Fuseco.`;
  return {
    provedor,
    executarTurno: async () => ({ ok: false, erro }),
    arquivoLogin: () => undefined,
    comandoLogin: () => {
      throw new Error(erro);
    },
    pastaPadrao: (id) => id,
  };
}

/**
 * Um projeto e seus agentes (um por provedor). Repassa os eventos dos agentes:
 * - "mudou" ()
 * - "persistir" (sessao)
 * - "atencao" (motivo, texto, provedor)
 * - "uso" (perfilId, percentual, renovaEm?)
 * - "agente" (sessao)                           agente novo adicionado
 * - "linha" (entrada: EntradaLinha)             entrada nova na linha do tempo, ou a mesma n com o passo terminado
 * - "parcial" (provedor, texto)
 */
export class ProjetoSessoes extends EventEmitter {
  agentes: Sessao[] = [];
  /** Linha do tempo do projeto: todos os agentes, em ordem de chegada; só as últimas MAX_LINHA. */
  linha: EntradaLinha[];

  constructor(public projeto: Projeto, private d: DepsProjeto) {
    super();
    for (const a of projeto.agentes) this.abrir(a);
    if (chavesOrquestrador(projeto).orquestradorNovo) void (d.sessao?.grafo ?? grafoPadrao).indexar(projeto.pasta); // ao abrir o projeto
    this.linha = d.linha?.slice(-MAX_LINHA).map(semFicarFazendo) ?? juntarLogs(this.agentes);
  }

  private anotar(s: Sessao, e: EntradaLog): void {
    const n = (this.linha.at(-1)?.n ?? 0) + 1;
    const entrada: EntradaLinha = { ...e, n, agente: s.provedor, detalhe: e.tipo === "ferramenta" };
    this.linha.push(entrada);
    if (this.linha.length > MAX_LINHA) this.linha.splice(0, this.linha.length - MAX_LINHA);
    this.emit("linha", entrada);
  }

  private abrir(agente: AgenteProjeto): Sessao {
    // Conta sumida não é trocada por outra: o agente fica parado até o usuário escolher.
    const perfil = this.d.perfil(agente.perfil) ?? { id: agente.perfil, nome: agente.perfil, pasta: "", provedor: agente.provedor };
    const motor = this.d.motor(agente.provedor) ?? motorIndisponivel(agente.provedor);
    const s = new Sessao(this.projeto, agente, perfil, motor, this.d.salvo?.(agente.provedor) ?? {}, {
      ...this.d.sessao,
      antesDoTurno: (x) => this.antesDoTurno(x),
    });
    s.on("mudou", () => this.emit("mudou"));
    s.on("registro", (e: EntradaLog) => this.anotar(s, e));
    s.on("passo", (e: EntradaLog) => {
      const i = this.linha.map((x) => x.agente === s.provedor && x.passo?.id === e.passo?.id).lastIndexOf(true);
      if (i >= 0) this.emit("linha", (this.linha[i] = { ...this.linha[i], passo: e.passo }));
    });
    s.on("parcial", (texto: string) => this.emit("parcial", s.provedor, texto));
    s.on("persistir", () => this.emit("persistir", s));
    s.on("atencao", (motivo: string, texto: string) => this.emit("atencao", motivo, texto, s.provedor));
    s.on("uso", (...a: unknown[]) => this.emit("uso", ...a));
    this.agentes.push(s);
    return s;
  }

  get principal(): Sessao {
    return this.agentes[0];
  }

  /** Sem provedor: o principal. */
  agente(provedor?: Provedor): Sessao | undefined {
    return provedor ? this.agentes.find((s) => s.provedor === provedor) : this.principal;
  }

  get ocupado(): boolean {
    return this.agentes.some((s) => s.ocupado);
  }

  /** Inclui no projeto (e no projeto.agentes) um agente novo. Quem chama valida conta e provedor. */
  adicionar(agente: AgenteProjeto): Sessao {
    if (!this.projeto.agentes.includes(agente)) this.projeto.agentes.push(agente);
    const s = this.abrir(agente);
    this.emit("agente", s);
    this.emit("mudou");
    return s;
  }

  remover(provedor: Provedor): void {
    const s = this.agente(provedor);
    if (!s) return;
    s.removeAllListeners();
    s.parar(); // cancela a retomada agendada de uma pausa
    this.agentes.splice(this.agentes.indexOf(s), 1);
    this.projeto.agentes.splice(this.projeto.agentes.indexOf(s.agente), 1);
    this.emit("mudou");
  }

  enviar(texto: string, provedor?: Provedor): Promise<void> {
    const s = this.agente(provedor);
    if (!s) throw new Error("Agente não encontrado.");
    return s.enviar(texto);
  }

  /** O id do pedido é único: acha o agente dono. */
  responderPermissao(id: string, permitir: boolean, sempre = false): boolean {
    return this.agentes.find((s) => s.temPermissao(id))?.responderPermissao(id, permitir, sempre) ?? false;
  }

  /** Sem provedor: para todos os agentes. */
  parar(provedor?: Provedor): void {
    for (const s of provedor ? this.agentes.filter((x) => x.provedor === provedor) : this.agentes) s.parar();
  }

  /**
   * IAs em paralelo: se outro agente já trabalha na mesma pasta, este passa para uma cópia isolada (git worktree,
   * branch codefuse/<projeto>-<provedor>), criada uma vez e guardada. Sem git ou fora de um repositório: avisa e segue junto.
   */
  private async antesDoTurno(s: Sessao): Promise<void> {
    if (s.copia) return;
    // Orquestrador novo: toda IA trabalha numa cópia, mesmo sozinha; só assim o trabalho passa pelo portão e pela
    // junção e chega à main. Sem ele, a cópia só existe quando outra IA usa a mesma pasta ao mesmo tempo.
    const sempre = chavesOrquestrador(this.projeto).orquestradorNovo;
    const outro = this.agentes.find((o) => o !== s && o.ocupado && mesmaPasta(o.pastaEfetiva, s.pastaEfetiva));
    if (!outro && !sempre) return;
    const aviso = outro
      ? `Os dois agentes estão usando a mesma pasta ao mesmo tempo (${NOME_PROVEDOR[outro.provedor]} também está trabalhando).`
      : "Sem cópia isolada, o trabalho fica na pasta do projeto e não passa pelo portão nem chega à main.";
    if (s.agente.isolar === false) return s.registrar("sistema", aviso);
    try {
      const copia = await criarCopia(this.projeto.pasta, this.projeto.id, s.provedor);
      if (!copia) return s.registrar("sistema", `A pasta não é um repositório git. ${aviso}`);
      s.copia = copia;
      s.registrar("sistema", `Cópia isolada em ${copia}, no branch ${branchDa(this.projeto.id, s.provedor)}. Use Juntar para trazer o trabalho.`);
    } catch (e) {
      s.registrar("sistema", `${(e as Error).message} ${aviso}`);
    }
  }

  resumo(): ProjetoResumo {
    const p = this.principal;
    const agentes = this.agentes.map((s) => s.resumo());
    const status = URGENCIA.find((u) => agentes.some((a) => a.status === u)) ?? "parado";
    const atividade =
      agentes.length === 1
        ? agentes[0].atividade
        : agentes
            .filter((a) => a.atividade)
            .map((a) => `${NOME_PROVEDOR[a.provedor]}: ${a.atividade}`)
            .join(" · ")
            .slice(0, 200);
    return {
      id: this.projeto.id,
      nome: this.projeto.nome,
      pasta: this.projeto.pasta,
      prioridade: this.projeto.prioridade,
      perfil: p?.perfil.id ?? "",
      status,
      sessionId: p?.sessionId,
      atividade,
      ultimoResumo: p?.ultimoResumo ?? "",
      atualizadoEm: Math.max(0, ...agentes.map((a) => a.atualizadoEm)),
      pausadoAte: p?.pausadoAte,
      filaPendente: p?.filaAtual.length ?? 0,
      permissoes: agentes.flatMap((a) => a.permissoes),
      log: p?.log.slice(-30) ?? [],
      cobranca: p?.cobranca ?? "assinatura",
      temChave: p?.temChave ?? false,
      agentes,
      midia: { imagem: iaDeMidia(this.projeto, "imagem"), video: iaDeMidia(this.projeto, "video") },
      ...chavesOrquestrador(this.projeto),
    };
  }
}

/** Estado antigo sem linha do tempo: os logs salvos dos agentes, juntados por quando. */
function juntarLogs(agentes: Sessao[]): EntradaLinha[] {
  return agentes
    .flatMap((s) => s.log.map((e) => ({ ...e, agente: s.provedor, detalhe: e.tipo === "ferramenta" })))
    .sort((a, b) => a.quando - b.quando)
    .slice(-MAX_LINHA)
    .map((e, i) => ({ ...e, n: i + 1 }));
}

/** O app fechou no meio do turno: o passo salvo como "fazendo" não volta a andar. */
const semFicarFazendo = <E extends EntradaLog>(e: E): E => (e.passo?.estado === "fazendo" ? { ...e, passo: { ...e.passo, estado: "erro" as const } } : e);

function limparPasso(p: PassoTrabalho): PassoTrabalho {
  const limpo = { ...p };
  if (p.alvo) limpo.alvo = ocultarSegredos(p.alvo).slice(0, 400);
  if (p.trecho) limpo.trecho = ocultarSegredos(p.trecho);
  else delete limpo.trecho;
  return limpo;
}

/** Caminho do arquivo que a ferramenta toca: Claude (file_path, notebook_path, path), Codex (arquivos), Antigravity (locations). */
export function arquivoDaFerramenta(entrada: unknown): string | undefined {
  if (!entrada || typeof entrada !== "object") return undefined;
  const e = entrada as Record<string, any>;
  const c = e.file_path ?? e.notebook_path ?? e.path ?? e.TargetFile ?? e.arquivos?.[0] ?? e.locations?.[0]?.path;
  return typeof c === "string" && c ? c : undefined;
}

/**
 * Troca por *** o que parece chave, token ou senha: sk-ant-, sk-, AIza, fai_, ghp_, xox?-, Bearer e NOME_KEY=valor.
 * Aplicado em todo texto que entra no log e na linha do tempo.
 */
export function ocultarSegredos(texto: string): string {
  return texto
    .replace(/\b(sk-ant-|sk-|AIza|fai_|gh[pousr]_|xox[abprs]-)[A-Za-z0-9_-]{16,}/g, "$1***")
    .replace(/\b(Bearer\s+)[A-Za-z0-9._~+/-]{16,}=*/gi, "$1***")
    .replace(/\b([A-Za-z_]*(?:api[_-]?key|token|secret|password|passwd|senha)[A-Za-z_]*)(\s*[:=]\s*["']?)[^\s"'&]{6,}/gi, "$1$2***");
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
  const f = frasear(lerPasso(nome, entrada), false);
  return [f.texto, f.alvo].filter(Boolean).join(" ").slice(0, 140);
}

/** Uma linha da entrada de uma ferramenta: comando, caminho, padrão... Usado no log e nos pedidos de permissão. */
export function resumirEntrada(entrada: unknown): string {
  if (entrada && typeof entrada === "object") {
    const e = entrada as Record<string, unknown>;
    const principal = e.command ?? e.file_path ?? e.path ?? e.pattern ?? e.url ?? e.description;
    if (typeof principal === "string") return principal.slice(0, 200);
  }
  const json = JSON.stringify(entrada) ?? "";
  return json.length > 200 ? json.slice(0, 200) + "..." : json;
}
