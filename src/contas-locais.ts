// Contas já logadas neste PC: pastas conhecidas do Claude Code e do Codex, para o dono adicionar ao codefuse.
// Só confere se a pasta e o arquivo de login existem; nunca lê credencial.
import { readdirSync, statSync } from "node:fs";
import { basename, join, resolve } from "node:path";
import type { Provedor } from "./motores/contrato.js";

export interface PastaEncontrada {
  provedor: Provedor;
  pasta: string;
}

/** O que a tela Contas oferece para adicionar. */
export interface ContaEncontrada extends PastaEncontrada {
  nome: string; // sugerido
  email?: string;
  plano?: string;
}

const ehPasta = (p: string) => {
  try {
    return statSync(p).isDirectory();
  } catch {
    return false;
  }
};
const subpastas = (pai: string, re: RegExp) => {
  try {
    return readdirSync(pai).filter((n) => re.test(n)).map((n) => join(pai, n)).filter(ehPasta);
  } catch {
    return [];
  }
};

/** Pastas logadas que o codefuse ainda não usa. `logado`: contaLogada dos motores (existência do arquivo de login). */
export function procurarContas(casa: string, usadas: string[], logado: (provedor: Provedor, pasta: string) => boolean | null): PastaEncontrada[] {
  const ja = new Set(usadas.map((p) => resolve(p).toLowerCase()));
  const candidatas: PastaEncontrada[] = [
    ...[join(casa, ".claude"), ...subpastas(join(casa, ".claude-contas"), /^profile/i)].filter(ehPasta).map((pasta) => ({ provedor: "claude" as const, pasta })),
    ...[join(casa, ".codex"), ...subpastas(casa, /^\.codex-/i)].filter(ehPasta).map((pasta) => ({ provedor: "codex" as const, pasta })),
  ];
  return candidatas.filter((c) => !ja.has(resolve(c.pasta).toLowerCase()) && logado(c.provedor, c.pasta) === true);
}

/** Nome sugerido para a conta: o começo do e-mail ou o nome da pasta; com número se já existir. */
export function nomeSugerido(pasta: string, email: string | undefined, existentes: string[]): string {
  const base = email?.split("@")[0] || basename(pasta).replace(/^\./, "");
  const nomes = new Set(existentes.map((n) => n.toLowerCase()));
  if (!nomes.has(base.toLowerCase())) return base;
  let n = 2;
  while (nomes.has(`${base} ${n}`.toLowerCase())) n++;
  return `${base} ${n}`;
}

