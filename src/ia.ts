// Qual IA barata o Fuseco, o roteador da voz e o coordenador usam: o DeepSeek, com a chave do dono no cofre; a Fusai
// é a reserva paga. Nunca uma conta Claude, Codex ou Antigravity.
// IAs grátis (NVIDIA, Groq, OpenRouter) são só reserva, e só para texto sem código das startups: vários serviços grátis
// usam o que recebem para treinar. Para entrarem na corrente é preciso passar a marca SEM_CODIGO de propósito.
import { lerChaveDeepSeek, lerChaveFusai, lerChaveGratis, type ServicoGratis } from "./chaves.js";
import { MODELO_PADRAO, URL_PADRAO } from "./jarvis/cerebro.js";

export interface IaPaga {
  nome: string; // para as mensagens: "do DeepSeek", "da Fusai"
  url: string;
  modelo: string;
  chave: () => string | undefined; // lida do cofre na hora da chamada; nunca logada
  servico?: string; // para o consumo do dia
  gratis?: true; // nunca recebe código
}

export const FUSAI = { url: "https://api.fusai.com.br/v1", modelo: "fuse/auto" };

// Modelos padrão das grátis (dez/2026): todos com ferramentas e bons em português. Trocar aqui.
export const MODELO_NVIDIA = "meta/llama-3.3-70b-instruct";
export const MODELO_GROQ = "llama-3.3-70b-versatile";
export const MODELO_OPENROUTER = "google/gemma-4-31b-it:free";
export const GRATIS: Record<ServicoGratis, { nome: string; url: string; modelo: string }> = {
  nvidia: { nome: "da NVIDIA", url: "https://integrate.api.nvidia.com/v1", modelo: MODELO_NVIDIA },
  groq: { nome: "da Groq", url: "https://api.groq.com/openai/v1", modelo: MODELO_GROQ },
  openrouter: { nome: "do OpenRouter", url: "https://openrouter.ai/api/v1", modelo: MODELO_OPENROUTER },
};
export const SERVICOS_GRATIS = Object.keys(GRATIS) as ServicoGratis[];

/** Marca de "pode ir para serviço grátis": só a conversa por voz, a correção da fala e o relatório. Nunca com código. */
export const SEM_CODIGO: unique symbol = Symbol("sem código das startups");
/** O que vai no pedido: "com-codigo" (planejador, mapa do projeto, memória, roteador, qualquer código) usa só as pagas. */
export type Conteudo = "com-codigo" | typeof SEM_CODIGO;

export interface LeitorChaves {
  deepSeek: () => string | undefined;
  fusai: () => string | undefined;
  gratis: (s: ServicoGratis) => string | undefined;
}
const DO_COFRE: LeitorChaves = { deepSeek: lerChaveDeepSeek, fusai: lerChaveFusai, gratis: lerChaveGratis };

/** As grátis com chave no cofre, na ordem NVIDIA, Groq, OpenRouter. Só existe com a marca SEM_CODIGO. */
export function iasGratis(_marca: typeof SEM_CODIGO, ler = DO_COFRE.gratis): IaPaga[] {
  return SERVICOS_GRATIS.filter((s) => ler(s)).map((s) => ({ ...GRATIS[s], servico: s, gratis: true as const, chave: () => ler(s) }));
}

/** DeepSeek, Fusai e, só com SEM_CODIGO, as grátis: as que têm chave, na ordem de tentar. Lido a cada pedido. */
export function corrente(conteudo: Conteudo, ler: LeitorChaves = DO_COFRE): IaPaga[] {
  const pagas: IaPaga[] = [];
  if (ler.deepSeek()) pagas.push({ nome: "do DeepSeek", url: URL_PADRAO, modelo: MODELO_PADRAO, servico: "deepseek", chave: ler.deepSeek });
  if (ler.fusai()) pagas.push({ nome: "da Fusai", ...FUSAI, servico: "fusai", chave: ler.fusai });
  return conteudo === SEM_CODIGO ? [...pagas, ...iasGratis(SEM_CODIGO, ler.gratis)] : pagas;
}

/** Quem falhou há pouco, por nome, e até quando fica de fora. */
export const FALHAS = new Map<string, number>();
export const PAUSA_FALHA_MS = 5 * 60_000;

/**
 * Pede a cada IA da lista, em ordem, até uma responder bem. Troca para a próxima no erro de rede, em qualquer status de
 * erro (429, 5xx, chave ou crédito) e se a resposta não começar em limiteMs. Quem falhou fica de fora por PAUSA_FALHA_MS,
 * a não ser que todas tenham falhado. Devolve a resposta (o corpo, com ou sem streaming, quem lê é o chamador); a última
 * resposta de erro também volta, para a mensagem certa. Lança o erro de rede da última, ou o do signal.
 */
export async function pedirEmCorrente(
  lista: IaPaga[],
  pedir: (ia: IaPaga, chave: string, signal: AbortSignal) => Promise<Response>,
  o: { limiteMs: number; signal?: AbortSignal; falhas?: Map<string, number>; agora?: () => number },
): Promise<{ ia: IaPaga; resposta: Response }> {
  const falhas = o.falhas ?? FALHAS;
  const agora = o.agora ?? Date.now;
  const vivas = lista.filter((ia) => !((falhas.get(ia.nome) ?? 0) > agora()));
  const fila = (vivas.length ? vivas : lista).filter((ia) => ia.chave()?.trim());
  if (!fila.length) throw new Error("Nenhuma IA com chave.");
  let erro: unknown;
  for (const [i, ia] of fila.entries()) {
    const ctrl = new AbortController();
    const repassa = () => ctrl.abort(o.signal?.reason);
    if (o.signal?.aborted) throw o.signal.reason;
    o.signal?.addEventListener("abort", repassa, { once: true });
    const timer = setTimeout(() => ctrl.abort(new Error("demorou")), o.limiteMs);
    try {
      const resposta = await pedir(ia, ia.chave()!.trim(), ctrl.signal);
      if (resposta.ok) {
        falhas.delete(ia.nome);
        return { ia, resposta }; // o corpo segue preso ao signal do chamador
      }
      falhas.set(ia.nome, agora() + PAUSA_FALHA_MS);
      if (i === fila.length - 1) return { ia, resposta };
      void resposta.body?.cancel().catch(() => {});
    } catch (e) {
      if (o.signal?.aborted) throw e;
      falhas.set(ia.nome, agora() + PAUSA_FALHA_MS);
      erro = e;
    } finally {
      clearTimeout(timer); // o limite é só até a resposta começar
    }
    o.signal?.removeEventListener("abort", repassa);
  }
  throw erro;
}
