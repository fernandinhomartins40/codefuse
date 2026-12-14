// Custo por tarefa e plano e pedidos que aproveitam o cache (contrato em contratos.ts). Implementação vazia: o agente da
// economia preenche este arquivo.
import type { Economia } from "./contratos.js";

export const economia: Economia = {
  registrar: () => {},
  total: () => ({ tokens: 0, usd: 0 }),
  montarPedido: (fixo, variavel) => fixo + variavel,
};
