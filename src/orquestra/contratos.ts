// Contratos do orquestrador novo (ligado por projeto em Projeto.orquestradorNovo). Cada módulo tem o seu arquivo em
// src/orquestra/<nome>.ts com uma implementação vazia que o agente responsável troca pela real: os outros dependem só
// destas interfaces, então trabalham em paralelo sem mexer no arquivo de ninguém.
import type { ProjetoSessoes } from "../sessoes.js";
import type { EstadoJuncao, Provedor, ResultadoPortao, Tarefa } from "../tipos.js";
export type { EstadoJuncao, EtapaPortao, ResultadoPortao } from "../tipos.js";

/** O projeto como os módulos o veem: id para guardar dados, pasta principal para o git e os comandos. */
export interface ProjetoAlvo {
  id: string;
  pasta: string;
}

/** Mapa do projeto em texto curto: o Claude planeja lendo ele em vez de varrer as pastas (economia de tokens). */
export interface MapaProjeto {
  texto: string;
  commit?: string; // commit em que foi gerado; outro commit na main pede atualizar
  geradoEm: number; // epoch ms
  custo?: { tokens: number; usd: number }; // gasto da geração ou atualização que acabou de rodar; sem IA, não vem
}

/** Por que existe: planejar com um mapa pronto custa uma fração de explorar o projeto a cada plano. */
export interface Mapa {
  /** Gera do zero e guarda. undefined: não deu (pasta sem git, sem permissão). */
  gerar(projeto: ProjetoAlvo): Promise<MapaProjeto | undefined>;
  /** Refaz só se o commit mudou desde o último mapa; devolve o mapa em vigor. */
  atualizar(projeto: ProjetoAlvo): Promise<MapaProjeto | undefined>;
  /** O mapa guardado, sem gerar nada. */
  ler(projeto: ProjetoAlvo): MapaProjeto | undefined;
}

/** Servidor MCP para a IA consultar o grafo de código, no formato que os motores passam adiante. */
export interface ConfigMcp {
  command: string;
  args: string[];
  env?: Record<string, string>;
}

/** Por que existe: a IA pergunta "quem chama X" ao grafo em vez de ler arquivos inteiros. */
export interface Grafo {
  /** Confere (e prepara, se faltar) a ferramenta do grafo. false: segue sem grafo. */
  garantir(): Promise<boolean>;
  /** Indexa ou reindexa a pasta. false: não deu; nada quebra por isso. */
  indexar(pasta: string): Promise<boolean>;
  /** Config do MCP do grafo desta pasta; undefined: sem grafo, a sessão segue sem ele. */
  servidorMcp(pasta: string): ConfigMcp | undefined;
}

export type ModoPortao = "rapido" | "completo";

/** Um comando do portão, descoberto no projeto (package.json, etc.). */
export interface ComandoPortao {
  nome: string; // "lint", "tipos", "testes", "build"
  comando: string; // linha de comando, rodada na pasta
  modo: ModoPortao; // "rapido" roda nos dois modos; "completo" só no completo
}

/** Por que existe: o próprio Fuseco confere lint, tipos, testes e build; não confia só no relato da IA. */
export interface Portao {
  /** pastaDoMapa: pasta principal do projeto, de onde vêm os Comandos do .fuseco/mapa.md quando o portão roda numa cópia. */
  comandos(pasta: string, pastaDoMapa?: string): Promise<ComandoPortao[]>;
  /**
   * Roda os comandos do modo, cada um com limite de tempo. Etapas vazias: projeto sem testes; a tarefa pode valer, mas
   * com o orquestrador novo nada sobe sozinho (o trabalho fica no ramo do plano para o dono revisar).
   */
  rodar(pasta: string, modo: ModoPortao, limiteMs: number, pastaDoMapa?: string): Promise<ResultadoPortao>;
}

/** Resultado do fim do plano: enviado = push na main feito (nunca forçado). */
export interface ResultadoFinalizar {
  enviado: boolean;
  commit?: string;
  erro?: string; // por que não foi: portão vermelho, push recusado, push desligado
}

/** Por que existe: o trabalho das cópias isoladas vai para um ramo do plano e só chega à main com o portão verde. */
export interface Juncao {
  /** Cria (ou retoma) o ramo do plano a partir da main. undefined: pasta sem git. */
  preparar(projeto: ProjetoAlvo, plano: string): Promise<{ ramo: string } | undefined>;
  /** Junta a cópia isolada da tarefa no ramo do plano; conflito volta como estado, nada fica pela metade. */
  juntar(projeto: ProjetoAlvo, plano: string, tarefa: Tarefa, copia: string): Promise<EstadoJuncao>;
  /** Leva o ramo do plano à main e faz push se `push` (chave pushAutomatico) e o portão completo deu verde. */
  finalizar(projeto: ProjetoAlvo, plano: string, o: { push: boolean; portao: ResultadoPortao }): Promise<ResultadoFinalizar>;
}

/** O que o supervisor avisa. decisao: ele escolheu o caminho mais seguro numa tarefa travada e anotou o porquê. */
export type EventoSupervisor =
  | { tipo: "parada"; projetoId: string; provedor: Provedor; desde: number } // sessão sem progresso há tempo demais
  | { tipo: "travada"; projetoId: string; tarefaId: string; tentativas: number } // falhou nas tentativas e na outra IA
  | { tipo: "decisao"; projetoId: string; tarefaId: string; texto: string }
  | { tipo: "caiu"; projetoId: string; provedor: Provedor; texto: string } // ferramenta ou processo do motor caiu no meio
  | { tipo: "estourou"; projetoId: string; provedor: Provedor; tarefaId: string; ms: number } // tarefa passou do tempo máximo
  | { tipo: "limite"; projetoId: string; provedor: Provedor; tarefaId: string } // conta no limite com tarefa: outra IA livre, nunca outra conta
  | { tipo: "orfa"; projetoId: string; tarefaId: string; provedor?: Provedor; desde: number }; // "fazendo" sem IA nela

/** Por que existe: o plano anda sozinho; alguém precisa notar sessão parada e decidir tarefa travada. */
export interface Supervisor {
  /** Começa a vigiar as sessões do projeto; devolve a função que para. */
  vigiar(projeto: ProjetoSessoes): () => void;
  /** Assina os eventos; devolve a função que cancela. */
  aoEvento(fn: (e: EventoSupervisor) => void): () => void;
}

/** Um gasto de IA; sem tarefa, conta só no plano. */
export interface UsoIa {
  projetoId: string;
  plano?: string;
  tarefaId?: string;
  provedor?: Provedor;
  tokens?: number;
  usd?: number;
}

/** Por que existe: saber quanto cada tarefa e plano custam e montar pedidos que aproveitam o cache do modelo. */
export interface Economia {
  registrar(uso: UsoIa): void;
  /** Soma do projeto, do plano ou da tarefa. */
  total(filtro: { projetoId: string; plano?: string; tarefaId?: string }): { tokens: number; usd: number };
  /** Parte fixa primeiro (igual entre pedidos, entra no cache), variável depois. */
  montarPedido(fixo: string, variavel: string): string;
}
