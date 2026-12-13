// Saldo e gasto do DeepSeek. O saldo vem da API deles; o gasto, dos tokens que cada resposta informa, pelo preço da tabela.
import type { CreditoIa } from "../tipos.js";
import type { Consumo } from "./consumo.js";

/** US$ por 1 milhão de tokens fora do horário de pico; no pico custa o dobro. https://api-docs.deepseek.com/quick_start/pricing (13/12/2026) */
const PRECO = { cache: 0.003, entrada: 0.15, saida: 0.6 };

export interface UsoTokens {
  prompt_tokens?: number;
  completion_tokens?: number;
  prompt_cache_hit_tokens?: number;
}

/** Pico: segunda a sexta, 1h às 4h e 6h às 10h UTC (22h à 1h e 3h às 7h em Brasília). Feriado chinês não conta: erra para mais. */
const pico = (q: Date) => q.getUTCDay() >= 1 && q.getUTCDay() <= 5 && ((q.getUTCHours() >= 1 && q.getUTCHours() < 4) || (q.getUTCHours() >= 6 && q.getUTCHours() < 10));

export function custo(uso: UsoTokens | undefined, quando = new Date()): number {
  const n = (v: unknown) => (typeof v === "number" && v > 0 ? v : 0);
  const cache = Math.min(n(uso?.prompt_cache_hit_tokens), n(uso?.prompt_tokens));
  const usd = (cache * PRECO.cache + (n(uso?.prompt_tokens) - cache) * PRECO.entrada + n(uso?.completion_tokens) * PRECO.saida) / 1e6;
  return pico(quando) ? usd * 2 : usd;
}

export const POUCO = 1; // US$: abaixo disso a tela avisa

export function criarCredito(d: { chave: () => string | undefined; consumo: () => Consumo; aoMudar: () => void; fetch?: typeof fetch }) {
  let saldo: Pick<CreditoIa, "saldo" | "moeda"> = {};
  let lidoEm = 0;
  let lendo = false;

  /** No máximo uma leitura por minuto: o saldo só muda quando o Fuseco gasta ou o dono põe crédito. */
  async function atualizar(forcar = false): Promise<void> {
    const chave = d.chave();
    if (!chave) return void (saldo = {});
    if (lendo || (!forcar && Date.now() - lidoEm < 60_000)) return;
    lendo = true;
    try {
      const r = await (d.fetch ?? fetch)("https://api.deepseek.com/user/balance", { headers: { Authorization: `Bearer ${chave}` }, signal: AbortSignal.timeout(10_000) });
      if (!r.ok) return;
      const contas = ((await r.json()) as { balance_infos?: { currency?: string; total_balance?: string }[] }).balance_infos ?? [];
      const c = contas.find((x) => x.currency === "USD") ?? contas[0];
      const valor = Number(c?.total_balance);
      if (!c || !Number.isFinite(valor)) return;
      lidoEm = Date.now();
      const mudou = saldo.saldo !== valor;
      saldo = { saldo: valor, moeda: c.currency ?? "USD" };
      if (mudou) d.aoMudar();
    } catch {
      // sem internet: fica o último saldo conhecido
    } finally {
      lendo = false;
    }
  }

  function estado(): CreditoIa {
    const c = d.consumo();
    return { ...saldo, hoje: c.gasto(1), mes: c.gasto(30), chamadasHoje: c.hoje(), pouco: saldo.moeda === "USD" && saldo.saldo! < POUCO };
  }
  return { atualizar, estado };
}
