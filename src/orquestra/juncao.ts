// Junção das cópias isoladas no ramo do plano e push na main (contrato em contratos.ts). Implementação vazia: o agente
// da junção preenche este arquivo. Nunca push forçado.
import type { Juncao } from "./contratos.js";

export const juncao: Juncao = {
  preparar: async () => undefined,
  juntar: async () => ({ estado: "pendente" }),
  finalizar: async () => ({ enviado: false, erro: "Junção ainda não implementada." }),
};
