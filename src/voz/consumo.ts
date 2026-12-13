// Contador de chamadas a IA paga feitas pela voz (cérebro do Fuseco e roteador) e pelo coordenador, por dia, em
// data/consumo-ia.json. Em espera nada aqui é chamado: a escuta é toda local (ver espera.test.ts).
import { join } from "node:path";
import { DADOS, gravarAtomico, lerJsonDeDados } from "../config.js";

const hoje = (agora = new Date()) =>
  `${agora.getFullYear()}-${String(agora.getMonth() + 1).padStart(2, "0")}-${String(agora.getDate()).padStart(2, "0")}`;

export function criarConsumo(arquivo = join(DADOS, "data", "consumo-ia.json"), relogio = () => new Date()) {
  const lido = lerJsonDeDados(arquivo) as { dia?: unknown; chamadas?: unknown } | undefined;
  let dia = typeof lido?.dia === "string" ? lido.dia : hoje(relogio());
  let chamadas = typeof lido?.chamadas === "number" && lido.chamadas >= 0 ? lido.chamadas : 0;
  const virar = () => {
    const d = hoje(relogio());
    if (d !== dia) {
      dia = d;
      chamadas = 0;
    }
  };
  return {
    /** Uma chamada a IA paga. */
    registrar(): void {
      virar();
      chamadas++;
      try {
        gravarAtomico(arquivo, JSON.stringify({ dia, chamadas }));
      } catch (e) {
        console.error(`[voz] consumo: ${(e as Error).message}`);
      }
    },
    hoje(): number {
      virar();
      return chamadas;
    },
  };
}

export type Consumo = ReturnType<typeof criarConsumo>;
let unico: Consumo | undefined;
/** O contador do painel, compartilhado entre o assistente e o roteador da voz. */
export const consumoIa = () => (unico ??= criarConsumo());
