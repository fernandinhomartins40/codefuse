import type { Sessao } from "./sessoes.js";

export const LIMITE_USO = 80;

/**
 * RF-17: com o uso de uma conta em 80% ou mais, os projetos em modo assinatura dessa conta
 * com prioridade menor que a mais alta (número maior) seguram a fila, na mesma conta.
 * - A prioridade mais alta é contada só entre os projetos em modo assinatura da conta (os de API não gastam a conta).
 * - "Rodar mesmo assim" (liberados, por agente: Sessao.id) vale até o uso cair abaixo de 80%; se subir de novo, a espera volta.
 * - Cada agente conta como um projeto da sua conta (as contas são de um provedor só).
 * - Nunca muda a conta de ninguém: só liga ou desliga a espera.
 */
export function reavaliarEspera(sessoes: Sessao[], uso: ReadonlyMap<string, number>, liberados: Set<string>): void {
  for (const s of sessoes) {
    const pct = uso.get(s.perfil.id);
    const acima = pct !== undefined && pct >= LIMITE_USO;
    if (!acima) liberados.delete(s.id);
    const daConta = sessoes.filter((o) => o.perfil.id === s.perfil.id && o.cobranca === "assinatura");
    const maisAlta = Math.min(...daConta.map((o) => o.projeto.prioridade));
    const segura = acima && s.cobranca === "assinatura" && s.projeto.prioridade > maisAlta && !liberados.has(s.id);
    s.definirEspera(segura ? `Em espera: conta ${s.perfil.nome} acima de ${LIMITE_USO}%` : undefined);
  }
}
