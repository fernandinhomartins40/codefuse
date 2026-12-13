// Qual IA paga o Fuseco, o roteador da voz e o coordenador usam: o DeepSeek, com a chave do dono no cofre.
// A Fusai é só reserva, usada quando não há chave do DeepSeek. Nunca uma conta Claude, Codex ou Antigravity.
import { lerChaveDeepSeek, lerChaveFusai } from "./chaves.js";
import { MODELO_PADRAO, URL_PADRAO } from "./jarvis/cerebro.js";

export interface IaPaga {
  nome: string; // para as mensagens: "do DeepSeek", "da Fusai"
  url: string;
  modelo: string;
  chave: () => string | undefined; // lida do cofre na hora da chamada; nunca logada
}

export const FUSAI = { url: "https://api.fusai.com.br/v1", modelo: "fuse/auto" };

/** DeepSeek se houver chave; senão Fusai; senão nenhuma. Lido a cada pedido. */
export function iaDoCofre(deepSeek = lerChaveDeepSeek, fusai = lerChaveFusai): IaPaga | undefined {
  if (deepSeek()) return { nome: "do DeepSeek", url: URL_PADRAO, modelo: MODELO_PADRAO, chave: deepSeek };
  if (fusai()) return { nome: "da Fusai", ...FUSAI, chave: fusai };
  return undefined;
}
