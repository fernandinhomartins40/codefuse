// Contrato entre servidor (src/) e painel (web/). Só tipos: o painel importa com `import type`.

export type Status =
  | "parado" // nunca rodou ou foi interrompido
  | "trabalhando"
  | "aguardando_permissao"
  | "pronto"
  | "pausado_limite"
  | "erro";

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

/** Mensagens do servidor no WebSocket /ws. */
export type EventoWs =
  | ({ tipo: "estado" } & EstadoCompleto) // enviado ao conectar
  | { tipo: "projeto"; projeto: ProjetoResumo }
  | { tipo: "perfis"; perfis: PerfilResumo[] }
  | { tipo: "atencao"; projetoId: string; motivo: "permissao" | "pronto" | "erro"; texto: string };

/**
 * API HTTP (corpo JSON; erro responde { erro: string } com 4xx):
 * GET  /api/estado                          -> EstadoCompleto
 * POST /api/projetos/:id/mensagem           { texto }
 * POST /api/projetos/:id/permissao/:pid     { permitir: boolean, sempre?: boolean }
 * POST /api/projetos/:id/parar
 * POST /api/projetos/:id/perfil             { perfil }   (409 se trabalhando)
 * POST /api/projetos/:id/nova-conversa                   (409 se trabalhando)
 */
