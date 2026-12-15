// Contrato entre as peças do assistente de voz ("Jarvis"). Cada peça é feita por um módulo:
//   src/voz/fala.ts      -> export function criarFala(opcoes?: OpcoesFala): Fala
//   src/voz/vad.ts       -> export function criarVad(opcoes?: { pastaModelos?: string }): Vad
//   src/jarvis/cerebro.ts -> export function criarCerebro(opcoes: OpcoesCerebro): Cerebro  (API do DeepSeek)
// A integração (servidor, painel, Electron) depende só destes tipos.
import type { Cartao, EstadoModeloVoz, PerfilResumo, ProjetoResumo, Provedor } from "../tipos.js";

export interface Audio {
  amostras: Float32Array; // mono
  taxa: number; // Hz
}

// ---------- Fala (TTS local via sherpa-onnx: Canora pt-BR, arquitetura Kokoro, e Piper pt-BR) ----------

export type VozPiper = "faber-medium" | "cadu-medium" | "jeff-medium" | "miro-high" | "dii-high" | "edresson-low";
export const VOZES_PIPER: VozPiper[] = ["faber-medium", "cadu-medium", "jeff-medium", "miro-high", "dii-high", "edresson-low"];
/** Canora Portuguese (Apache 2.0): um modelo, duas vozes. Melhor que as Piper; mais pesada (~330 MB). */
export type VozCanora = "canora-rafael" | "canora-beatriz";
export const VOZES_CANORA: VozCanora[] = ["canora-rafael", "canora-beatriz"];
/** Supertonic 3 (OpenRAIL-M): um modelo leve (~140 MB), as cinco vozes masculinas. Fala mais depressa que a Canora. */
export type VozSuper = "super-1" | "super-2" | "super-3" | "super-4" | "super-5";
export const VOZES_SUPER: VozSuper[] = ["super-1", "super-2", "super-3", "super-4", "super-5"];
/** Kokoro 82M multilíngue (Apache 2.0, ~330 MB): três vozes em português, falando pelo espeak-ng pt-br. */
export type VozKokoro = "kokoro-alex" | "kokoro-santa" | "kokoro-dora";
export const VOZES_KOKORO: VozKokoro[] = ["kokoro-alex", "kokoro-santa", "kokoro-dora"];
/** Gemini TTS do Google (internet, chave do AI Studio): vozes masculinas. Sem rede ou chave, fala a voz local padrão. */
export type VozGemini = "gemini-charon" | "gemini-algieba" | "gemini-achird";
export const VOZES_GEMINI: VozGemini[] = ["gemini-charon", "gemini-algieba", "gemini-achird"];
export type Voz = VozSuper | VozCanora | VozKokoro | VozPiper | VozGemini;
export const VOZES: Voz[] = [...VOZES_SUPER, ...VOZES_CANORA, ...VOZES_KOKORO, ...VOZES_PIPER, ...VOZES_GEMINI];
export const VOZ_PADRAO: Voz = "super-3";

export interface OpcoesFala {
  pastaModelos?: string; // padrão: PAINEL_MODELOS ou data/modelos
  voz?: Voz; // padrão: VOZ_PADRAO
  chaveGoogle?: () => string | undefined; // vozes Gemini; lida a cada fala, nunca logada
  buscar?: typeof fetch; // testes
}

export interface Fala {
  estado(): EstadoModeloVoz; // da voz atual
  baixar(onProgresso?: (pct: number) => void): Promise<void>; // baixa a voz atual se faltar
  carregar(): Promise<void>;
  /** Sintetiza uma frase. velocidade 1 = normal (0.5 a 2). Não bloqueia o event loop. */
  sintetizar(texto: string, velocidade?: number): Promise<Audio>;
  trocarVoz(voz: Voz): Promise<void>; // baixa se preciso e passa a usar
  vozAtual(): Voz;
  descarregar(): Promise<void>;
}

// ---------- VAD (detecção de fala, Silero via sherpa-onnx) ----------

export interface EventosSegmentador {
  inicioFala(): void; // a pessoa começou a falar (usado para interromper a resposta falada)
  fimFala(audio: Float32Array, forcado?: boolean): void; // trecho completo, 16 kHz mono; forcado: o dono tocou em "terminei"
}

export interface Segmentador {
  alimentar(amostras16k: Float32Array): void; // pedaços de qualquer tamanho
  reiniciar(): void;
  /** O dono tocou em "terminei": entrega já o que estava falando. false: não havia fala em andamento. */
  encerrar?(): boolean;
}

export interface Vad {
  estado(): EstadoModeloVoz;
  baixar(onProgresso?: (pct: number) => void): Promise<void>;
  carregar(): Promise<void>;
  /** Um segmentador por conexão de microfone. */
  criarSegmentador(eventos: EventosSegmentador): Segmentador;
}

// ---------- Cérebro (sessão contínua do Claude com ferramentas do painel) ----------

/** O que o cérebro pode ver e fazer no painel. Nada aqui troca ou escolhe conta. */
export interface FerramentasPainel {
  projetos(): ProjetoResumo[];
  perfis(): PerfilResumo[];
  /** agente: provedor do agente; sem ele vai para o principal, e dá erro se o projeto tem mais de um (o assistente pergunta). */
  enviarMensagem(projetoId: string, texto: string, agente?: Provedor): void;
  responderPermissao(projetoId: string, permissaoId: string, permitir: boolean): void; // o id do pedido acha o agente
  parar(projetoId: string, agente?: Provedor): void; // sem agente: todos
  liberar(projetoId: string, agente?: Provedor): void; // "Rodar mesmo assim" de um projeto em espera; sem agente: todos em espera
  /** Cadastra um projeto quando o usuário pede ("adiciona a pasta C:\dev\x como projeto Y na conta Pessoal").
   *  A conta vem do pedido do usuário; se ele não disser, o assistente pergunta. Devolve erro em texto. */
  criarProjeto(novo: import("../tipos.js").NovoProjeto): ProjetoResumo | { erro: string };
  /** Põe outra IA no projeto, com a conta dita pelo usuário. Devolve erro em texto. */
  adicionarAgente(projetoId: string, agente: Provedor, conta: string): ProjetoResumo | { erro: string };
  /** Pedido ao coordenador do projeto: ele monta o plano e espera o ok do dono. */
  pedirAoCoordenador?(projetoId: string, texto: string): void;
  plano?(projetoId: string): { tarefas: import("../tipos.js").Tarefa[]; resumo: string; aguardando?: boolean };
  /** O que o projeto é, numa linha (memoria.ts). */
  sobre?(projetoId: string): string;
  /** Guarda um fato que o dono mandou lembrar. */
  lembrar?(projetoId: string, fato: string): void;
  /** Relatório falado de todos os projetos, só com dados locais (relatorio.ts). */
  relatorio?(): string;
  /** Abrir, criar, incluir IA, trocar conta: fluxos prontos, com cartão na tela para o que o dono escolhe. */
  fluxos?: import("./fluxos.js").Fluxos;
}

/** Histórico guardado em data/jarvis.json para lembrar da conversa após reiniciar. */
export interface MensagemSalva {
  papel: "user" | "assistant";
  texto: string;
  quando: number; // epoch ms
}

/**
 * O cérebro usa a API do DeepSeek (compatível com OpenAI: chat completions com streaming e tools),
 * não a assinatura do Claude: conversar com o assistente não gasta o limite das contas dos projetos.
 */
export interface OpcoesCerebro {
  ferramentas: FerramentasPainel;
  /** Chave do DeepSeek lida do Gerenciador de Credenciais na hora de cada chamada. Nunca logar. */
  chave: () => string | undefined;
  modelo?: string; // padrão: o modelo de chat atual da DeepSeek
  /** Usada só quando não há chave do DeepSeek (a Fusai). */
  reserva?: { url: string; modelo: string; chave: () => string | undefined };
  /** Estado atual dos projetos, montado a cada chamada: evita rodadas de ferramenta só para olhar. */
  contexto?: () => string;
  /** IAs grátis de reserva, depois do DeepSeek e da Fusai (ia.ts: iasGratis(SEM_CODIGO)). A conversa não leva código. */
  gratis?: () => import("../ia.js").IaPaga[];
  /** Cada chamada atendida, com o serviço que atendeu, para o contador do dia. */
  aoChamar?: (servico: string) => void;
  /** Tokens de cada resposta do DeepSeek, para a conta do gasto. */
  aoGastar?: (uso: import("../voz/credito.js").UsoTokens) => void;
  urlBase?: string; // padrão: https://api.deepseek.com
  historicoSalvo?: MensagemSalva[];
  aoSalvarHistorico?: (historico: MensagemSalva[]) => void;
  /** Injeção para testes; padrão: fetch global. */
  fetch?: typeof fetch;
}

export interface EventosResposta {
  frase(texto: string): void; // frases completas, na ordem, prontas para falar
  fim(): void;
  erro(mensagem: string): void;
  abrir?(projetoId: string): void; // comando "abre o projeto X"
  cartao?(cartao: Cartao | null): void; // o cartão que fica na tela depois desta resposta
}

export interface Cerebro {
  /** Uma fala do usuário. A resposta sai frase por frase, para a voz começar antes do fim. */
  conversar(texto: string, eventos: EventosResposta): Promise<void>;
  /** Toque num cartão da tela. */
  escolher?(cartao: string, opcoes: string[], texto: string | undefined, eventos: EventosResposta): Promise<void>;
  /** A pessoa falou por cima: para de gerar a resposta atual. */
  interromper(): void;
  /** Começa uma conversa nova (esquece o histórico). */
  esquecer(): void;
  encerrar(): Promise<void>;
}
