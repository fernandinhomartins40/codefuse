// Contrato comum das IAs que o codefuse controla (um "motor" por provedor).
//   src/motores/claude.ts      -> export const motorClaude: Motor       (Claude Agent SDK; extraído de sessoes.ts)
//   src/motores/codex.ts       -> export const motorCodex: Motor        (codex app-server, JSON-RPC por stdio)
//   src/motores/antigravity.ts -> export const motorAntigravity: Motor  (agy acp, Agent Client Protocol por stdio)
// A Sessao (fila, status, pausa por limite, permissões no painel, persistência) é a mesma para todos.
// REGRA INEGOCIÁVEL: nenhum motor troca ou escolhe conta. A conta vem pronta da Sessao, escolhida pelo usuário.

export type Provedor = "claude" | "codex" | "antigravity";
export const PROVEDORES: Provedor[] = ["claude", "codex", "antigravity"];
export const NOME_PROVEDOR: Record<Provedor, string> = { claude: "Claude", codex: "Codex", antigravity: "Antigravity" };

/** Uma conta é uma pasta com o login próprio do provedor (CLAUDE_CONFIG_DIR, CODEX_HOME, ...). */
export interface ContaMotor {
  id: string;
  pasta: string;
}

export interface PedidoPermissao {
  ferramenta: string; // ex.: "Bash", "shell", "apply_patch"
  resumo: string; // comando ou caminho, para ler antes de aprovar
  podeSempre: boolean; // o motor sabe lembrar "sempre neste projeto"
}

export interface RespostaPermissao {
  permitir: boolean;
  sempre?: boolean;
}

/** Limite de uso informado pelo provedor. Só exibição e pausa na MESMA conta. */
export interface InfoLimite {
  recusado: boolean; // a conta recusou por limite e não há excedente liberado: a Sessao pausa
  usoPercentual?: number; // 0-100
  renovaEm?: number; // epoch ms
}

export interface EventosTurno {
  sessao(id: string): void; // id da conversa para retomar depois
  texto(texto: string): void; // resposta do agente (blocos completos)
  ferramenta(nome: string, entrada: unknown, id?: string): void; // ação em andamento, para o log e a atividade
  /** A ferramenta respondeu. nome e entrada só quando o fim trouxe mais do que o começo (o diff do Antigravity). */
  resultado?(id: string, r: { ok: boolean; saida?: string; nome?: string; entrada?: unknown }): void;
  /** Um ajudante (subagente) aberto pela ferramenta `pai` usou uma ferramenta. */
  ajudante?(pai: string, nome: string, entrada: unknown): void;
  /** O texto que a IA está escrevendo, inteiro até aqui. O bloco completo chega depois em texto(). */
  parcial?(texto: string): void;
  pedirPermissao(p: PedidoPermissao, sinal: AbortSignal): Promise<RespostaPermissao>;
  limite(info: InfoLimite): void;
}

/** MCP local do codefuse (gerar_imagem, gerar_video): só em 127.0.0.1, chave do agente só em memória. */
export interface AcessoMcp {
  url: string;
  chave: string; // vai como Authorization: Bearer <chave>
}
export const NOME_MCP = "codefuse";
/** Grafo de código local (src/orquestra/grafo.ts), servidor MCP por stdio. Ferramentas: mcp__grafo__search_graph etc. */
export const NOME_MCP_GRAFO = "grafo";

export interface OpcoesTurno {
  texto: string;
  pasta: string; // cwd do projeto (ou da cópia isolada)
  sessaoId?: string; // retomar a conversa
  conta: ContaMotor;
  chaveApi?: string; // só no modo api do projeto; lida do cofre na hora
  sinal: AbortSignal; // Parar
  eventos: EventosTurno;
  modelo?: string; // escolhido pelo dono; sem ele, o padrão da IA
  esforco?: string;
  semPedir?: boolean; // o dono liberou tudo: o motor não deve segurar nada numa caixa de areia
  mcp?: AcessoMcp; // sem ele, o turno roda sem as ferramentas do codefuse (turnos de mídia e testes)
  grafo?: import("../orquestra/contratos.js").ConfigMcp; // só com o orquestrador novo e o grafo pronto; se falhar, a IA segue sem ele
}

export interface ResultadoTurno {
  ok: boolean;
  resumo?: string; // texto final do turno
  erro?: string; // mensagem curta em pt-BR
  limiteAtingido?: boolean;
  uso?: UsoTurno; // gasto do turno, quando a IA informa; sem ele, o turno só não entra na conta do gasto
}

/** Tokens e custo de um turno. tokensEntrada inclui os do cache; tokensCache = parte da entrada lida do cache. */
export interface UsoTurno {
  tokensEntrada?: number;
  tokensSaida?: number;
  tokensCache?: number;
  usd?: number;
}

export interface ComandoLogin {
  exe: string;
  args: string[];
  env: Record<string, string>; // ambiente limpo com a pasta da conta
}

export interface Motor {
  provedor: Provedor;
  /** Um turno completo: manda o texto, transmite eventos, resolve permissões pelo painel. Nunca lança: devolve erro. */
  executarTurno(op: OpcoesTurno): Promise<ResultadoTurno>;
  /** Arquivo cuja EXISTÊNCIA indica login feito (nunca ler o conteúdo). undefined se o provedor não usa arquivo. */
  arquivoLogin(conta: ContaMotor): string | undefined;
  /** Comando para a janela de login (aberta pelo servidor num terminal visível). */
  comandoLogin(conta: ContaMotor): ComandoLogin;
  /** Copia a conversa para outra conta do MESMO provedor na troca manual. false = não achou (começa conversa nova). */
  copiarConversa?(sessaoId: string, de: ContaMotor, para: ContaMotor): boolean;
  /** Quem está logado na conta (e-mail e plano), pelo próprio programa da IA; nunca lendo o arquivo de credencial. */
  identidade?(conta: ContaMotor): Promise<{ email?: string; plano?: string; semLogin?: true } | null>;
  /** Modelos que a IA oferece nesta conta, ditos pelo programa dela. */
  modelos?(conta: ContaMotor): Promise<import("../tipos.js").ModeloIa[]>;
  /** Pasta padrão de uma conta nova, ex.: %USERPROFILE%\.claude-<id>, %USERPROFILE%\.codex-<id>. */
  pastaPadrao(idConta: string): string;
}
