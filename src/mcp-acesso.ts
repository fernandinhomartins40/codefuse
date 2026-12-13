// Chaves do MCP local do codefuse: uma por agente ("<projeto>:<provedor>"), aleatória, só em memória.
// Sem import de outros módulos do servidor: sessoes.ts usa isto em cada turno sem criar ciclo.
import { randomBytes, timingSafeEqual } from "node:crypto";
import type { AcessoMcp } from "./motores/contrato.js";

let porta: number | undefined;
const porAgente = new Map<string, string>();

/** Chamado uma vez pelo servidor. Sem isto (testes), os turnos seguem sem MCP. */
export function ligarMcp(p: number): void {
  porta = p;
}

export function acessoMcp(agenteId: string): AcessoMcp | undefined {
  if (porta === undefined) return undefined;
  let chave = porAgente.get(agenteId);
  if (!chave) porAgente.set(agenteId, (chave = randomBytes(32).toString("base64url")));
  return { url: `http://127.0.0.1:${porta}/mcp`, chave };
}

/** Agente dono da chave, comparando em tempo constante. */
export function agenteDaChave(chave: string | undefined): string | undefined {
  if (!chave) return undefined;
  const b = Buffer.from(chave);
  for (const [agente, c] of porAgente) {
    const a = Buffer.from(c);
    if (a.length === b.length && timingSafeEqual(a, b)) return agente;
  }
  return undefined;
}
