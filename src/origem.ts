// Qualquer página aberta no navegador consegue mandar POST para 127.0.0.1 (CSRF) ou apontar o próprio domínio
// para cá (DNS rebinding). Só o painel, na porta dele, e clientes fora do navegador (curl, hooks) passam.

const local = (hostname: string) => hostname === "127.0.0.1" || hostname === "localhost";

/** Host deve ser 127.0.0.1 ou localhost na porta do painel. Barra o DNS rebinding. */
export function hostLocal(host: string | undefined, porta: number): boolean {
  if (!host) return false;
  try {
    const u = new URL(`http://${host}`);
    return local(u.hostname) && Number(u.port || 80) === porta;
  } catch {
    return false;
  }
}

/** Origin ausente (curl, hooks, app) passa; presente, só a do próprio painel. Barra o CSRF. */
export function origemLocal(origem: string | undefined, porta: number): boolean {
  if (origem === undefined) return true;
  try {
    const u = new URL(origem);
    return u.protocol === "http:" && local(u.hostname) && Number(u.port || 80) === porta;
  } catch {
    return false;
  }
}

/** Pedido que pode agir no painel: Host local e, se vier do navegador, Origin do painel. */
export function pedidoLocal(cabecalhos: { host?: string; origin?: string }, porta: number): boolean {
  return hostLocal(cabecalhos.host, porta) && origemLocal(cabecalhos.origin, porta);
}
