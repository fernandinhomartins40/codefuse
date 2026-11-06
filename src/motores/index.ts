// Registro dos motores. Ponto único de import dos três; o resto do servidor pede o motor pelo provedor.
import { existsSync } from "node:fs";
import type { ContaMotor, Motor, Provedor } from "./contrato.js";
import { motorClaude } from "./claude.js";
import { motorCodex } from "./codex.js";
import { motorAntigravity } from "./antigravity.js";

const motores = new Map<Provedor, Motor>([
  ["claude", motorClaude],
  ["codex", motorCodex],
  ["antigravity", motorAntigravity],
]);

export function motorDe(provedor: Provedor): Motor | undefined {
  return motores.get(provedor);
}

/** Login pela existência do arquivo do motor (nunca lê o conteúdo). null: o provedor não tem como conferir. */
export function contaLogada(provedor: Provedor, conta: ContaMotor): boolean | null {
  const arquivo = motorDe(provedor)?.arquivoLogin(conta);
  return arquivo === undefined ? null : existsSync(arquivo);
}
