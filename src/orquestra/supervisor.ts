// Supervisor das sessões e das tarefas travadas (contrato em contratos.ts). Implementação vazia: o agente do supervisor
// preenche este arquivo.
import type { Supervisor } from "./contratos.js";

export const supervisor: Supervisor = {
  vigiar: () => () => {},
  aoEvento: () => () => {},
};
