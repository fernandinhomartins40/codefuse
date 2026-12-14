// Portão: lint, tipos, testes e build rodados pelo Fuseco (contrato em contratos.ts). Implementação vazia: o agente do
// portão preenche este arquivo.
import type { Portao } from "./contratos.js";

export const portao: Portao = {
  comandos: async () => [],
  rodar: async () => ({ etapas: [], quando: Date.now() }),
};
