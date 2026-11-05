// Contrato entre servidor (src/) e painel (web/). Só tipos: o painel importa com `import type`.

export type Status =
  | "parado" // nunca rodou ou foi interrompido
  | "trabalhando"
  | "aguardando_permissao"
  | "pronto"
  | "pausado_limite"
  | "em_espera" // RF-17: conta acima de 80% e projeto de prioridade menor; a fila espera
  | "erro";

export type Cobranca = "assinatura" | "api"; // RF-16

export interface EntradaLog {
  tipo: "voce" | "claude" | "ferramenta" | "sistema";
  texto: string;
  quando: number; // epoch ms
}

export interface PermissaoResumo {
  id: string;
  ferramenta: string; // ex.: "Bash"
  resumo: string; // comando ou caminho, para ler antes de aprovar
  podeSempre: boolean; // o SDK mandou suggestions: dá para "Sempre neste projeto"
}

export interface ProjetoResumo {
  id: string;
  nome: string;
  pasta: string;
  prioridade: number;
  perfil: string; // id do perfil
  status: Status;
  sessionId?: string;
  atividade: string; // uma linha para a lista: "Editando checkout.ts", última linha do erro, etc.
  ultimoResumo: string;
  atualizadoEm: number; // epoch ms da última mudança de status
  pausadoAte?: number; // epoch ms
  filaPendente: number;
  permissoes: PermissaoResumo[];
  log: EntradaLog[]; // últimas 30 entradas
  cobranca: Cobranca;
  temChave: boolean; // há chave de API no Gerenciador de Credenciais; a chave nunca sai do servidor
  externa?: { evento: "Stop" | "Notification"; mensagem: string; quando: number }; // RF-15: sessão aberta no VS Code
}

export interface PerfilResumo {
  id: string;
  nome: string;
  logado: boolean;
  usoPercentual?: number; // 0-100; só exibição, nunca usado para escolher conta
}

export interface EstadoCompleto {
  perfis: PerfilResumo[];
  projetos: ProjetoResumo[];
}

export type MotivoAtencao = "permissao" | "pronto" | "erro" | "espera" | "externa";

/** Mensagens do servidor no WebSocket /ws. */
export type EventoWs =
  | ({ tipo: "estado" } & EstadoCompleto) // enviado ao conectar
  | { tipo: "projeto"; projeto: ProjetoResumo }
  | { tipo: "perfis"; perfis: PerfilResumo[] }
  | { tipo: "atencao"; projetoId: string; motivo: MotivoAtencao; texto: string }
  | { tipo: "voz"; modelo: EstadoModeloVoz }; // RF-18: progresso do download do modelo

/** RF-18: modelo local de transcrição. */
export interface EstadoModeloVoz {
  estado: "ausente" | "baixando" | "pronto" | "erro";
  progresso: number; // 0-100
  erro?: string;
}

/** RF-18: o que o roteador entendeu da fala. "pergunta": ambíguo, a próxima fala responde. */
export type IntencaoVoz =
  | { tipo: "mensagem"; projetoId: string; texto: string }
  | { tipo: "permitir" | "negar" | "parar"; projetoId?: string }
  | { tipo: "status" | "proximo" }
  | { tipo: "pergunta"; pergunta: string }
  | { tipo: "nada" }; // fala vazia ou não entendida

export interface RespostaVoz {
  texto: string; // transcrição (ou o texto recebido)
  intencao: IntencaoVoz;
  fala: string; // frase curta para mostrar e, se for o caso, falar: "Enviado para Financeiro"
  projetoId?: string; // projeto afetado, quando houver
  ms: { transcricao?: number; roteamento: number; origem: "regra" | "haiku" };
}

/**
 * API HTTP (corpo JSON; erro responde { erro: string } com 4xx):
 * GET  /api/estado                          -> EstadoCompleto
 * POST /api/projetos/:id/mensagem           { texto }
 * POST /api/projetos/:id/permissao/:pid     { permitir: boolean, sempre?: boolean }
 * POST /api/projetos/:id/parar
 * POST /api/projetos/:id/perfil             { perfil }   (409 se trabalhando)
 * POST /api/projetos/:id/nova-conversa                   (409 se trabalhando)
 * POST /api/projetos/:id/cobranca           { modo: Cobranca, chave?: string, esquecer?: boolean }  (409 se trabalhando)
 * POST /api/projetos/:id/liberar                         "Rodar mesmo assim" (409 se não está em espera)
 * POST /api/hooks                           JSON dos hooks Stop e Notification do Claude Code (sessões externas)
 * GET  /api/voz/estado                      -> EstadoModeloVoz
 * POST /api/voz/baixar                      baixa o modelo (~490 MB); progresso no evento WebSocket "voz"
 * POST /api/voz/transcrever?aberto=<id>     corpo application/octet-stream: Float32 16 kHz mono, até 60 s -> RespostaVoz
 * POST /api/voz/comando                     { texto, aberto? } -> RespostaVoz
 */
