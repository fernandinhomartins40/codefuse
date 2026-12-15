// Junção das cópias isoladas no ramo do plano e push na main (contrato em contratos.ts). Regra 5 do CLAUDE.md.
//
// - O ramo do plano (fuseco/plano-<id curto>) vive numa cópia de integração própria, em
//   <raiz>\..\.codefuse-worktrees\<projeto>-plano; a pasta principal do dono só recebe `git fetch` (refs, nunca arquivos).
// - juntar usa `git merge --no-ff` do ramo da cópia da IA (e não cherry-pick): leva de uma vez todos os commits que a
//   IA tenha feito, o git lembra o que já entrou (juntar de novo só traz o novo, sem duplicar) e `merge --abort` volta
//   tudo ao estado anterior no conflito.
// - finalizar só envia com push ligado e portão todo verde; nunca force, nunca no-verify, nunca reset: hooks e proteção
//   de ramo do remoto valem. Sem remoto (origin) não envia: devolve erro "sem remoto" e nada muda.
import { existsSync } from "node:fs";
import { join, resolve } from "node:path";
import { branchDaCopia, ErroCopia, git, identidade, linhas, raizGit, ultima } from "../worktree.js";
import type { EstadoJuncao, Juncao, ProjetoAlvo, ResultadoFinalizar, ResultadoPortao } from "./contratos.js";
import type { Tarefa } from "../tipos.js";

/** EstadoJuncao com os arquivos em conflito (para a tarefa "resolver conflito"). */
export interface EstadoJuntar extends EstadoJuncao {
  arquivos?: string[];
}

/** precisaPortao: a main andou e foi juntada no ramo do plano; rode o portão completo de novo e chame finalizar outra vez. */
export interface ResultadoEnvio extends ResultadoFinalizar {
  precisaPortao?: boolean;
  arquivos?: string[]; // conflito com a main nova
}

export const SEM_TESTES = "o projeto não tem testes (o portão não achou lint, tipos, testes nem build para conferir)";

export const ramoDoPlano = (plano: string) => `fuseco/plano-${plano.replace(/[^\w-]/g, "").slice(0, 8) || "sem-id"}`;

export const pastaDaIntegracao = (raiz: string, projetoId: string) => resolve(raiz, "..", ".codefuse-worktrees", `${projetoId}-plano`);

const ok = async (args: string[], cwd: string) => (await git(args, cwd)).codigo === 0;
const existeRef = (ref: string, cwd: string) => ok(["rev-parse", "--verify", "--quiet", ref], cwd);
const conflitos = async (cwd: string) => linhas((await git(["diff", "--name-only", "--diff-filter=U"], cwd)).saida);
const cabeca = async (cwd: string, ref = "HEAD") => (await git(["rev-parse", ref], cwd)).saida.trim();

interface Contexto {
  raiz: string;
  remoto: boolean;
  main: string;
}

/** Ramo principal: o HEAD do origin, senão main ou master, senão o ramo atual da pasta do dono. */
async function ramoPrincipal(raiz: string): Promise<string> {
  const s = await git(["symbolic-ref", "--short", "refs/remotes/origin/HEAD"], raiz);
  if (s.codigo === 0 && s.saida.trim()) return s.saida.trim().replace(/^origin\//, "");
  for (const n of ["main", "master"]) if ((await existeRef(`refs/heads/${n}`, raiz)) || (await existeRef(`refs/remotes/origin/${n}`, raiz))) return n;
  return (await git(["branch", "--show-current"], raiz)).saida.trim() || "main";
}

async function contexto(pasta: string): Promise<Contexto | undefined> {
  const raiz = await raizGit(pasta);
  if (!raiz) return undefined;
  return { raiz, remoto: await ok(["remote", "get-url", "origin"], raiz), main: await ramoPrincipal(raiz) };
}

/** A main mais nova que se conhece: origin/<main> se houver, senão a local. */
async function base(c: Contexto): Promise<string> {
  return c.remoto && (await existeRef(`refs/remotes/origin/${c.main}`, c.raiz)) ? `origin/${c.main}` : c.main;
}

/** Busca a main do remoto; só mexe em refs/remotes/origin, nunca nos arquivos nem nos ramos do dono. */
const buscar = (c: Contexto) => git(["fetch", "--quiet", "origin", c.main], c.raiz);

/** A cópia de integração existe e está no ramo do plano. */
const pronta = async (dir: string, ramo: string) => existsSync(join(dir, ".git")) && (await branchDaCopia(dir)) === ramo;

async function preparar(projeto: ProjetoAlvo, plano: string): Promise<{ ramo: string } | undefined> {
  const c = await contexto(projeto.pasta);
  if (!c) return undefined;
  const ramo = ramoDoPlano(plano);
  const dir = pastaDaIntegracao(c.raiz, projeto.id);
  if (await pronta(dir, ramo)) return { ramo };
  if (c.remoto) await buscar(c); // sem rede segue com a main que já tem; finalizar confere de novo
  const de = await base(c);
  const existe = await existeRef(`refs/heads/${ramo}`, c.raiz);
  if (!existsSync(join(dir, ".git"))) {
    const r = await git(existe ? ["worktree", "add", dir, ramo] : ["worktree", "add", "-b", ramo, dir, de], c.raiz);
    if (r.codigo !== 0) throw new ErroCopia(500, `Não deu para criar a cópia de integração: ${ultima(r)}.`);
  } else {
    // Cópia de integração de outro plano: troca de ramo; o ramo antigo fica guardado.
    const r = await git(existe ? ["switch", ramo] : ["switch", "-c", ramo, de], dir);
    if (r.codigo !== 0) throw new ErroCopia(409, `Não deu para trocar a cópia de integração para ${ramo}: ${ultima(r)}.`);
  }
  return { ramo };
}

async function juntar(projeto: ProjetoAlvo, plano: string, tarefa: Tarefa, copia: string): Promise<EstadoJuntar> {
  const raizCopia = existsSync(copia) ? await raizGit(copia) : undefined;
  const preparado = raizCopia && (await preparar(projeto, plano));
  if (!raizCopia || !preparado) throw new ErroCopia(400, "A cópia isolada não existe mais.");
  const { ramo } = preparado;
  const dir = pastaDaIntegracao((await raizGit(projeto.pasta))!, projeto.id);
  const branch = await branchDaCopia(raizCopia);
  if (!branch) throw new ErroCopia(400, "A cópia isolada está sem branch.");

  if ((await git(["status", "--porcelain"], raizCopia)).saida.trim()) {
    await git(["add", "-A"], raizCopia);
    const relato = tarefa.resultado?.trim() ? ["-m", tarefa.resultado.trim()] : [];
    const r = await git([...(await identidade(raizCopia)), "commit", "-q", "-m", tarefa.titulo, ...relato], raizCopia);
    if (r.codigo !== 0) throw new ErroCopia(500, `Não deu para salvar o trabalho da cópia: ${ultima(r)}.`);
  }

  if ((await git(["status", "--porcelain"], dir)).saida.trim()) throw new ErroCopia(409, "A cópia de integração tem mudanças soltas.");
  if (await ok(["merge-base", "--is-ancestor", branch, "HEAD"], dir)) return { estado: "juntada", ramo }; // nada novo

  const m = await git([...(await identidade(dir)), "merge", "--no-ff", "--no-edit", "-m", `fuseco: junta "${tarefa.titulo}" (${branch})`, branch], dir);
  if (m.codigo !== 0) {
    const arquivos = await conflitos(dir);
    await git(["merge", "--abort"], dir);
    if (!arquivos.length) throw new ErroCopia(500, `Não deu para juntar: ${ultima(m)}.`);
    return { estado: "conflito", ramo, arquivos };
  }
  return { estado: "juntada", ramo, commit: await cabeca(dir) };
}

async function finalizar(projeto: ProjetoAlvo, plano: string, o: { push: boolean; portao: ResultadoPortao }): Promise<ResultadoEnvio> {
  if (!o.push) return { enviado: false, erro: "Push automático desligado neste projeto." };
  // Sem nenhum comando no portão nada foi conferido: sem testes, nada sobe sozinho (o dono revisa o ramo do plano).
  if (!o.portao.etapas.length) return { enviado: false, erro: SEM_TESTES };
  const vermelha = o.portao.etapas.find((e) => !e.ok);
  if (vermelha) return { enviado: false, erro: `Portão vermelho em ${vermelha.nome}: nada foi enviado.` };
  const c = await contexto(projeto.pasta);
  if (!c) return { enviado: false, erro: "A pasta do projeto não é um repositório git." };
  const ramo = ramoDoPlano(plano);
  const dir = pastaDaIntegracao(c.raiz, projeto.id);
  if (!(await pronta(dir, ramo))) return { enviado: false, erro: "O ramo do plano não foi preparado." };
  if (!c.remoto) return { enviado: false, erro: "Sem remoto: o projeto não tem origin, então nada foi enviado." };

  const f = await buscar(c);
  if (f.codigo !== 0) return { enviado: false, erro: `Não deu para buscar a ${c.main} do remoto: ${ultima(f)}.` };
  const main = await base(c);
  if (!(await ok(["merge-base", "--is-ancestor", main, "HEAD"], dir))) {
    const m = await git([...(await identidade(dir)), "merge", "--no-ff", "--no-edit", "-m", `fuseco: atualiza ${ramo} com a ${c.main}`, main], dir);
    if (m.codigo !== 0) {
      const arquivos = await conflitos(dir);
      await git(["merge", "--abort"], dir);
      const erro = arquivos.length ? `A ${c.main} andou e conflita com o plano: ${arquivos.join(", ")}.` : `Não deu para juntar a ${c.main} nova: ${ultima(m)}.`;
      return { enviado: false, arquivos, erro };
    }
    return { enviado: false, precisaPortao: true, erro: `A ${c.main} andou e foi juntada no plano: rode o portão completo de novo antes de enviar.` };
  }
  const commit = await cabeca(dir);
  if (commit === (await cabeca(dir, main))) return { enviado: false, erro: "Nada para enviar: o plano não mudou a main." };

  // Sem force e sem no-verify: recusa do remoto (proteção, hook, não fast-forward) volta como erro, sem nova tentativa.
  const p = await git(["push", "origin", `${ramo}:refs/heads/${c.main}`], dir);
  if (p.codigo !== 0) return { enviado: false, erro: `Push recusado pelo remoto: ${ultima(p)}.` };

  // Limpeza: tudo já está na main remota.
  await git(["worktree", "remove", dir], c.raiz);
  await git(["worktree", "prune"], c.raiz);
  await git(["branch", "-D", ramo], c.raiz);
  return { enviado: true, commit };
}

/**
 * Depois do envio, leva a cópia da IA para a main nova, só por fast-forward. Cópia com mudanças soltas ou com commits
 * que não chegaram à main fica como está (nada se perde) e devolve false.
 */
export async function renovarCopia(projeto: ProjetoAlvo, copia: string): Promise<boolean> {
  const c = await contexto(projeto.pasta);
  const raizCopia = existsSync(copia) ? await raizGit(copia) : undefined;
  if (!c || !raizCopia || (await git(["status", "--porcelain"], raizCopia)).saida.trim()) return false;
  if (c.remoto) await buscar(c);
  return ok(["merge", "--ff-only", "--quiet", await base(c)], raizCopia);
}

/**
 * Antes de outra tarefa na cópia da IA: os commits dela que não estão na main, no ramo do plano atual nem num ramo do
 * dono (de tarefa travada ou pulada, de plano que não subiu, de conversa solta) saem da linha da cópia para o ramo
 * `guarda`, sem perder nada (o ramo da cópia é renomeado, nada é apagado), e a cópia volta ao ramo do plano (ou à main). Assim só o trabalho da tarefa atual entra no
 * plano. As mudanças soltas vão para o stash antes (guardarSobra); com a cópia suja, lança e nada muda.
 * Devolve quantos commits foram guardados (0: nada a fazer).
 */
export async function isolarCopia(projeto: ProjetoAlvo, copia: string, ramoPlano: string | undefined, guarda: string): Promise<number> {
  const c = await contexto(projeto.pasta);
  const raizCopia = existsSync(copia) ? await raizGit(copia) : undefined;
  if (!c || !raizCopia) return 0;
  const main = await base(c);
  const plano = ramoPlano && (await existeRef(`refs/heads/${ramoPlano}`, c.raiz)) ? ramoPlano : undefined;
  const r = await git(["rev-list", "HEAD", "--not", main, ...(plano ? [plano] : []), "--exclude=codefuse/*", "--exclude=fuseco/*", "--branches"], raizCopia);
  if (r.codigo !== 0) throw new ErroCopia(500, `Não deu para conferir os commits da cópia: ${ultima(r)}.`);
  const fora = linhas(r.saida);
  if (!fora.length) return 0;
  if ((await git(["status", "--porcelain"], raizCopia)).saida.trim()) throw new ErroCopia(409, "A cópia tem mudanças soltas: não dá para guardar os commits dela.");
  const ramoCopia = await branchDaCopia(raizCopia);
  if (!ramoCopia) throw new ErroCopia(400, "A cópia isolada está sem branch.");
  // Sem reset: o ramo da cópia, com tudo, passa a se chamar `guarda`; a cópia ganha um ramo novo com o mesmo nome, na base.
  const b = await git(["branch", "-m", guarda], raizCopia);
  if (b.codigo !== 0) throw new ErroCopia(500, `Não deu para guardar os commits da cópia no ramo ${guarda}: ${ultima(b)}.`);
  const v = await git(["switch", "-q", "-c", ramoCopia, plano ?? main], raizCopia);
  if (v.codigo !== 0) {
    await git(["branch", "-m", ramoCopia], raizCopia); // volta como estava
    throw new ErroCopia(500, `Não deu para levar a cópia de volta a ${plano ?? main}: ${ultima(v)}.`);
  }
  return fora.length;
}

export const juncao = { preparar, juntar, finalizar } satisfies Juncao;
