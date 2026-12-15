// Contador de chamadas a IA paga feitas pela voz (cérebro do Fuseco e roteador) e pelo coordenador, por dia, em
// data/consumo-ia.json. Em espera nada aqui é chamado: a escuta é toda local (ver espera.test.ts).
import { join } from "node:path";
import { DADOS, gravarAtomico, lerJsonDeDados } from "../config.js";

const hoje = (agora = new Date()) =>
  `${agora.getFullYear()}-${String(agora.getMonth() + 1).padStart(2, "0")}-${String(agora.getDate()).padStart(2, "0")}`;

interface Dia {
  chamadas: number;
  usd: number; // calculado pelos tokens (credito.ts)
  servicos?: Record<string, number>; // quem atendeu: deepseek, fusai, nvidia, groq, openrouter (as grátis custam 0)
}

export function criarConsumo(arquivo = join(DADOS, "data", "consumo-ia.json"), relogio = () => new Date()) {
  const lido = lerJsonDeDados(arquivo) as { dia?: unknown; chamadas?: unknown; dias?: Record<string, Partial<Dia>> } | undefined;
  const positivo = (v: unknown) => (typeof v === "number" && v >= 0 ? v : 0);
  const dias: Record<string, Dia> = {};
  for (const [k, v] of Object.entries(lido?.dias ?? {})) {
    dias[k] = { chamadas: positivo(v?.chamadas), usd: positivo(v?.usd) };
    if (v?.servicos && typeof v.servicos === "object") dias[k].servicos = Object.fromEntries(Object.entries(v.servicos).map(([s, n]) => [s, positivo(n)]));
  }
  // Formato antigo: só o contador de um dia.
  if (typeof lido?.dia === "string" && !dias[lido.dia]) dias[lido.dia] = { chamadas: positivo(lido.chamadas), usd: 0 };
  const deHoje = () => (dias[hoje(relogio())] ??= { chamadas: 0, usd: 0 });

  function gravar(): void {
    for (const k of Object.keys(dias).sort().slice(0, -62)) delete dias[k];
    try {
      gravarAtomico(arquivo, JSON.stringify({ dias }));
    } catch (e) {
      console.error(`[voz] consumo: ${(e as Error).message}`);
    }
  }
  return {
    /** Uma chamada a IA, com o serviço que atendeu. */
    registrar(servico?: string): void {
      const d = deHoje();
      d.chamadas++;
      if (servico) (d.servicos ??= {})[servico] = (d.servicos[servico] ?? 0) + 1;
      gravar();
    },
    /** O que ela custou, quando a resposta traz os tokens. */
    somar(usd: number): void {
      if (!(usd > 0)) return;
      deHoje().usd += usd;
      gravar();
    },
    hoje: () => deHoje().chamadas,
    /** Chamadas de hoje por serviço. */
    servicosHoje: () => ({ ...deHoje().servicos }),
    /** US$ dos últimos n dias, contando hoje. */
    gasto(n: number): number {
      const desde = new Date(relogio());
      desde.setDate(desde.getDate() - (n - 1));
      return Object.entries(dias).reduce((t, [k, v]) => (k >= hoje(desde) ? t + v.usd : t), 0);
    },
  };
}

export type Consumo = ReturnType<typeof criarConsumo>;
let unico: Consumo | undefined;
/** O contador do painel, compartilhado entre o assistente e o roteador da voz. */
export const consumoIa = () => (unico ??= criarConsumo());
