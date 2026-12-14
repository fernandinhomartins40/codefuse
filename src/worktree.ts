// Cópias isoladas (git worktree) para IAs em paralelo no mesmo projeto. Usa o git do sistema (Git for Windows).
// Cada agente isolado trabalha em <pasta>\..\.codefuse-worktrees\<projeto>-<provedor>, no branch codefuse/<projeto>-<provedor>.
// Cópias antigas (branch codefuse/<provedor>) seguem no branch delas: juntar e descartar leem o branch da própria cópia.
import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { join, relative, resolve } from "node:path";
import { NOME_PROVEDOR, type Provedor } from "./motores/contrato.js";

export const SEM_GIT = "Git não encontrado. Instale o Git for Windows para usar cópias isoladas.";

/** Erro com status HTTP e, no conflito, os arquivos envolvidos. */
export class ErroCopia extends Error {
  constructor(public status: number, mensagem: string, public arquivos: string[] = []) {
    super(mensagem);
  }
}

interface Saida {
  codigo: number;
  saida: string;
  erro: string;
}

export function git(args: string[], cwd: string): Promise<Saida> {
  if (!existsSync(cwd)) return Promise.reject(new ErroCopia(400, `A pasta não existe: ${cwd}.`));
  return new Promise((ok, falha) =>
    execFile("git", args, { cwd, windowsHide: true, maxBuffer: 16 << 20 }, (e, saida, erro) => {
      if ((e as NodeJS.ErrnoException | null)?.code === "ENOENT") return falha(new ErroCopia(400, SEM_GIT));
      const codigo = e ? (typeof e.code === "number" ? e.code : 1) : 0;
      ok({ codigo, saida: String(saida), erro: String(erro) });
    }),
  );
}

export const linhas = (t: string) => t.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
export const ultima = (r: Saida) => linhas(r.erro || r.saida).pop() ?? `git saiu com ${r.codigo}`;
/** Arquivos de `git status --porcelain`: "XY caminho". */
const doStatus = (t: string) => t.split(/\r?\n/).filter(Boolean).map((l) => l.slice(3).trim());

/** Por projeto: dois projetos no mesmo repositório (subpastas) não disputam o mesmo branch. */
export const branchDa = (projetoId: string, provedor: Provedor) => `codefuse/${projetoId}-${provedor}`;

/** Branch em uso na cópia; vazio se a cópia não existe ou está sem branch. */
export async function branchDaCopia(raizCopia: string | undefined): Promise<string> {
  return raizCopia ? (await git(["branch", "--show-current"], raizCopia)).saida.trim() : "";
}

/** Raiz do repositório que contém a pasta; undefined fora de um repositório. Lança ErroCopia sem git. */
export async function raizGit(pasta: string): Promise<string | undefined> {
  const r = await git(["rev-parse", "--show-toplevel"], pasta);
  return r.codigo === 0 ? resolve(r.saida.trim()) : undefined;
}

export function pastaDaCopia(raiz: string, projetoId: string, provedor: Provedor): string {
  return resolve(raiz, "..", ".codefuse-worktrees", `${projetoId}-${provedor}`);
}

/** Commit com a identidade do usuário; sem identidade configurada, assina como codefuse. */
export async function identidade(raiz: string): Promise<string[]> {
  const r = await git(["config", "user.email"], raiz);
  return r.codigo === 0 && r.saida.trim() ? [] : ["-c", "user.name=codefuse", "-c", "user.email=codefuse@localhost"];
}

/**
 * Cria (ou reaproveita) a cópia isolada do agente a partir do HEAD atual. Devolve a pasta equivalente à do projeto
 * dentro da cópia, ou undefined se a pasta não é um repositório git.
 */
export async function criarCopia(pasta: string, projetoId: string, provedor: Provedor): Promise<string | undefined> {
  const raiz = await raizGit(pasta);
  if (!raiz) return undefined;
  const dir = pastaDaCopia(raiz, projetoId, provedor);
  if (!existsSync(join(dir, ".git"))) {
    const branch = branchDa(projetoId, provedor);
    const existe = (await git(["rev-parse", "--verify", "--quiet", `refs/heads/${branch}`], raiz)).codigo === 0;
    const r = await git(existe ? ["worktree", "add", dir, branch] : ["worktree", "add", "-b", branch, dir, "HEAD"], raiz);
    if (r.codigo !== 0) throw new ErroCopia(500, `Não deu para criar a cópia isolada: ${ultima(r)}.`);
  }
  const rel = relative(raiz, resolve(pasta));
  return rel ? join(dir, rel) : dir;
}

/**
 * Junta o trabalho da cópia na pasta principal: salva o que estiver pendente na cópia (commit no branch dela) e faz
 * `git merge` na principal. Pasta principal com mudanças ou conflito: 409 com os arquivos, e nada fica pela metade.
 */
export async function juntarCopia(pasta: string, copia: string, provedor: Provedor): Promise<{ arquivos: string[] }> {
  const raiz = await raizGit(pasta);
  const raizCopia = existsSync(copia) ? await raizGit(copia) : undefined;
  if (!raiz || !raizCopia) throw new ErroCopia(400, "A cópia isolada não existe mais.");
  const nome = NOME_PROVEDOR[provedor];
  const branch = await branchDaCopia(raizCopia);
  if (!branch) throw new ErroCopia(400, "A cópia isolada está sem branch.");

  if ((await git(["status", "--porcelain"], raizCopia)).saida.trim()) {
    await git(["add", "-A"], raizCopia);
    const c = await git([...(await identidade(raizCopia)), "commit", "-m", `codefuse: trabalho do ${nome}`], raizCopia);
    if (c.codigo !== 0) throw new ErroCopia(500, `Não deu para salvar o trabalho da cópia: ${ultima(c)}.`);
  }

  const sujos = doStatus((await git(["status", "--porcelain"], raiz)).saida);
  if (sujos.length) throw new ErroCopia(409, "A pasta principal tem mudanças não salvas. Salve ou descarte antes de juntar.", sujos);

  const arquivos = linhas((await git(["diff", "--name-only", `HEAD...${branch}`], raiz)).saida);
  if (!arquivos.length) return { arquivos };

  const m = await git(["merge", "--no-commit", "--no-ff", branch], raiz);
  if (m.codigo !== 0) {
    const conflitos = linhas((await git(["diff", "--name-only", "--diff-filter=U"], raiz)).saida);
    await git(["merge", "--abort"], raiz);
    throw new ErroCopia(409, conflitos.length ? `Conflito ao juntar o trabalho do ${nome}.` : `Não deu para juntar: ${ultima(m)}.`, conflitos);
  }
  const c = await git([...(await identidade(raiz)), "commit", "-m", `codefuse: junta o trabalho do ${nome} (${branch})`], raiz);
  if (c.codigo !== 0) {
    await git(["merge", "--abort"], raiz);
    throw new ErroCopia(500, `Não deu para concluir a junção: ${ultima(c)}.`);
  }
  return { arquivos };
}

/** Remove a cópia isolada e o branch dela. O que não foi juntado se perde: é o "Descartar". */
export async function descartarCopia(pasta: string, copia: string, projetoId: string, provedor: Provedor): Promise<void> {
  const raiz = await raizGit(pasta);
  if (!raiz) throw new ErroCopia(400, "A pasta do projeto não é um repositório git.");
  const raizCopia = existsSync(copia) ? await raizGit(copia) : undefined;
  const dir = raizCopia || copia;
  const branch = (await branchDaCopia(raizCopia)) || branchDa(projetoId, provedor);
  const r = await git(["worktree", "remove", "--force", dir], raiz);
  if (r.codigo !== 0 && existsSync(dir)) throw new ErroCopia(500, `Não deu para remover a cópia: ${ultima(r)}.`);
  await git(["worktree", "prune"], raiz);
  await git(["branch", "-D", branch], raiz);
}
