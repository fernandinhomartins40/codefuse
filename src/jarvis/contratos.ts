// Contrato entre as peças do assistente de voz ("Jarvis"). Cada peça é feita por um módulo:
//   src/voz/fala.ts      -> export function criarFala(opcoes?: OpcoesFala): Fala
//   src/voz/vad.ts       -> export function criarVad(opcoes?: { pastaModelos?: string }): Vad
//   src/jarvis/cerebro.ts -> export function criarCerebro(opcoes: OpcoesCerebro): Cerebro
// A integração (servidor, painel, Electron) depende só destes tipos.
import type { EstadoModeloVoz, PerfilResumo, ProjetoResumo } from "../tipos.js";

export interface Audio {
  amostras: Float32Array; // mono
  taxa: number; // Hz
}

// ---------- Fala (TTS local, Piper pt-BR via sherpa-onnx) ----------

export type VozPiper = "faber-medium" | "cadu-medium" | "jeff-medium" | "miro-high" | "dii-high" | "edresson-low";
export const VOZES_PIPER: VozPiper[] = ["faber-medium", "cadu-medium", "jeff-medium", "miro-high", "dii-high", "edresson-low"];

export interface OpcoesFala {
  pastaModelos?: string; // padrão: PAINEL_MODELOS ou data/modelos
  voz?: VozPiper; // padrão: "faber-medium"
}

export interface Fala {
  estado(): EstadoModeloVoz; // da voz atual
  baixar(onProgresso?: (pct: number) => void): Promise<void>; // baixa a voz atual se faltar
  carregar(): Promise<void>;
  /** Sintetiza uma frase. velocidade 1 = normal (0.5 a 2). Não bloqueia o event loop. */
  sintetizar(texto: string, velocidade?: number): Promise<Audio>;
  trocarVoz(voz: VozPiper): Promise<void>; // baixa se preciso e passa a usar
  vozAtual(): VozPiper;
  descarregar(): Promise<void>;
}

// ---------- VAD (detecção de fala, Silero via sherpa-onnx) ----------

export interface EventosSegmentador {
  inicioFala(): void; // a pessoa começou a falar (usado para interromper a resposta falada)
  fimFala(audio: Float32Array): void; // trecho completo, 16 kHz mono
}

export interface Segmentador {
  alimentar(amostras16k: Float32Array): void; // pedaços de qualquer tamanho
  reiniciar(): void;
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
  enviarMensagem(projetoId: string, texto: string): void;
  responderPermissao(projetoId: string, permissaoId: string, permitir: boolean): void;
  parar(projetoId: string): void;
  liberar(projetoId: string): void; // "Rodar mesmo assim" de um projeto em espera
}

export interface OpcoesCerebro {
  ferramentas: FerramentasPainel;
  /** Ambiente limpo do perfil fixo escolhido pelo usuário em config/voz.json (nunca escolhido por limite). */
  ambiente: () => Record<string, string>;
  modelo?: string; // padrão "sonnet"
  sessionIdSalvo?: string; // para lembrar da conversa após reiniciar
  aoSalvarSessao?: (sessionId: string) => void;
  /** Injeção para testes; padrão: query do Agent SDK. */
  query?: typeof import("@anthropic-ai/claude-agent-sdk").query;
}

export interface EventosResposta {
  frase(texto: string): void; // frases completas, na ordem, prontas para falar
  fim(): void;
  erro(mensagem: string): void;
}

export interface Cerebro {
  /** Uma fala do usuário. A resposta sai frase por frase, para a voz começar antes do fim. */
  conversar(texto: string, eventos: EventosResposta): Promise<void>;
  /** A pessoa falou por cima: para de gerar a resposta atual. */
  interromper(): void;
  /** Começa uma conversa nova (esquece o histórico). */
  esquecer(): void;
  encerrar(): Promise<void>;
}
