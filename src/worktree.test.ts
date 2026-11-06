import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import type { Motor, OpcoesTurno, Provedor, ResultadoTurno } from "./motores/contrato.js";
import type { Perfil, Projeto } from "./config.js";

const DADOS = mkdtempSync(join(tmpdir(), "painel-wt-"));
process.env.PAINEL_DADOS = DADOS;
const { criarCopia, descartarCopia, juntarCopia, pastaDaCopia, ErroCopia } = await import("./worktree.js");
const { ProjetoSessoes } = await import("./sessoes.js");
const { criarGestao, ErroGestao } = await import("./gestao.js");

const git = (cwd: string, ...args: string[]) => execFileSync("git", args, { cwd, encoding: "utf8" }).trim();

/** Repositório real numa pasta temporária própria (a cópia fica ao lado, em ..\.codefuse-worktrees). */
function repo(): string {
  const raiz = mkdtempSync(join(tmpdir(), "wt-"));
  const pasta = join(raiz, "loja");
  mkdirSync(pasta);
  git(pasta, "init", "-q", "-b", "main");
  git(pasta, "config", "user.email", "teste@codefuse");
  git(pasta, "config", "user.name", "Teste");
  git(pasta, "config", "core.autocrlf", "false");
  writeFileSync(join(pasta, "a.txt"), "um\n");
  git(pasta, "add", "-A");
  git(pasta, "commit", "-q", "-m", "inicio");
  return pasta;
}

test("cópia isolada: cria do HEAD, junta sem conflito, conflito devolve 409 e deixa o repo limpo, descarta", async () => {
  const pasta = repo();
  const copia = (await criarCopia(pasta, "loja", "codex"))!;
  assert.equal(copia, pastaDaCopia(pasta, "loja", "codex"));
  assert.equal(resolve(copia), resolve(pasta, "..", ".codefuse-worktrees", "loja-codex"));
  assert.equal(readFileSync(join(copia, "a.txt"), "utf8"), "um\n");
  assert.equal(git(copia, "branch", "--show-current"), "codefuse/loja-codex");
  assert.equal(await criarCopia(pasta, "loja", "codex"), copia, "reaproveita a mesma cópia");

  // Trabalho do agente sem commit: juntar salva na cópia e faz o merge na principal.
  writeFileSync(join(copia, "b.txt"), "do codex\n");
  const r = await juntarCopia(pasta, copia, "codex");
  assert.deepEqual(r.arquivos, ["b.txt"]);
  assert.equal(readFileSync(join(pasta, "b.txt"), "utf8"), "do codex\n");
  assert.equal(git(pasta, "status", "--porcelain"), "");
  assert.match(git(pasta, "log", "-1", "--format=%s"), /junta o trabalho do Codex/);
  assert.deepEqual((await juntarCopia(pasta, copia, "codex")).arquivos, [], "nada novo");

  // Pasta principal com mudança não salva: 409 sem tocar em nada.
  writeFileSync(join(pasta, "a.txt"), "sujo\n");
  await assert.rejects(juntarCopia(pasta, copia, "codex"), (e: InstanceType<typeof ErroCopia>) => e.status === 409 && e.arquivos.includes("a.txt"));
  git(pasta, "checkout", "--", "a.txt");

  // Conflito: os dois mudam a mesma linha.
  writeFileSync(join(pasta, "a.txt"), "principal\n");
  git(pasta, "commit", "-q", "-am", "muda na principal");
  writeFileSync(join(copia, "a.txt"), "codex\n");
  const cabeca = git(pasta, "rev-parse", "HEAD");
  await assert.rejects(juntarCopia(pasta, copia, "codex"), (e: InstanceType<typeof ErroCopia>) => {
    assert.equal(e.status, 409);
    assert.deepEqual(e.arquivos, ["a.txt"]);
    return true;
  });
  assert.equal(git(pasta, "status", "--porcelain"), "", "merge desfeito, repo limpo");
  assert.equal(git(pasta, "rev-parse", "HEAD"), cabeca);
  assert.equal(existsSync(join(pasta, ".git", "MERGE_HEAD")), false);
  assert.equal(readFileSync(join(pasta, "a.txt"), "utf8"), "principal\n");

  await descartarCopia(pasta, copia, "loja", "codex");
  assert.equal(existsSync(copia), false);
  assert.equal(git(pasta, "branch", "--list", "codefuse/loja-codex"), "");
  assert.equal(await criarCopia(mkdtempSync(join(tmpdir(), "sem-git-")), "x", "codex"), undefined, "fora de um repositório");
});

/** Motor que segura o turno até liberar, para ter dois agentes trabalhando ao mesmo tempo. */
function motorPreso(provedor: Provedor) {
  const turnos: OpcoesTurno[] = [];
  let soltar: (r: ResultadoTurno) => void = () => {};
  const m: Motor = {
    provedor,
    executarTurno: (op) => (turnos.push(op), new Promise((ok) => (soltar = ok))),
    arquivoLogin: () => undefined,
    comandoLogin: () => ({ exe: "x", args: [], env: {} }),
    pastaPadrao: (id) => id,
  };
  return { m, turnos, soltar: () => soltar({ ok: true, resumo: "Feito." }) };
}

function projetoDeDois(pasta: string, isolar?: boolean) {
  const perfis: Perfil[] = [
    { id: "claude-a", nome: "Claude A", pasta: tmpdir(), provedor: "claude" },
    { id: "codex-a", nome: "Codex A", pasta: tmpdir(), provedor: "codex" },
  ];
  const claude = motorPreso("claude");
  const codex = motorPreso("codex");
  const projeto: Projeto = {
    id: "loja",
    nome: "Loja",
    pasta,
    prioridade: 1,
    agentes: [
      { provedor: "claude", perfil: "claude-a" },
      { provedor: "codex", perfil: "codex-a", ...(isolar === false && { isolar }) },
    ],
  };
  const ps = new ProjetoSessoes(projeto, { perfil: (id) => perfis.find((p) => p.id === id), motor: (p) => (p === "claude" ? claude.m : codex.m) });
  return { ps, claude, codex, perfis };
}

const esperar = async (cond: () => boolean) => {
  for (let i = 0; i < 200 && !cond(); i++) await new Promise((r) => setTimeout(r, 10));
  assert.ok(cond(), "condição não aconteceu");
};

test("dois agentes ao mesmo tempo num repositório git: o segundo vai para a cópia isolada e fica nela", async () => {
  const pasta = repo();
  const { ps, claude, codex, perfis } = projetoDeDois(pasta);
  const t1 = ps.enviar("tarefa do claude");
  await esperar(() => claude.turnos.length === 1);
  const t2 = ps.enviar("tarefa do codex", "codex");
  await esperar(() => codex.turnos.length === 1);
  const copia = pastaDaCopia(pasta, "loja", "codex");
  assert.equal(claude.turnos[0].pasta, pasta);
  assert.equal(codex.turnos[0].pasta, copia, "cwd do codex é a cópia");
  const r = ps.resumo().agentes.find((a) => a.provedor === "codex")!;
  assert.equal(r.isolado, true);
  assert.equal(r.pasta, copia);
  assert.equal(ps.agente("codex")!.estadoSalvo().copia, copia, "persistida");
  claude.soltar();
  codex.soltar();
  await Promise.all([t1, t2]);

  // Depois, mesmo sozinho, o codex continua na cópia.
  const t3 = ps.enviar("mais uma", "codex");
  await esperar(() => codex.turnos.length === 2);
  assert.equal(codex.turnos[1].pasta, copia);
  codex.soltar();
  await t3;

  // Juntar e descartar pela gestão: o erro do git vira 409 com os arquivos.
  const sessoes = new Map([["loja", ps]]);
  const g = criarGestao({
    perfis,
    sessoes,
    abrirSessao: () => ps,
    motor: () => undefined,
    logado: () => null,
    resumoPerfis: () => [],
    transmitir: () => {},
    reavaliar: () => {},
  });
  writeFileSync(join(copia, "novo.txt"), "codex\n");
  assert.deepEqual(await g.juntar("loja", "codex"), { ok: true, arquivos: ["novo.txt"] });
  writeFileSync(join(pasta, "a.txt"), "principal\n");
  git(pasta, "commit", "-q", "-am", "principal");
  writeFileSync(join(copia, "a.txt"), "codex\n");
  await assert.rejects(g.juntar("loja", "codex"), (e: InstanceType<typeof ErroGestao>) => e.status === 409 && e.arquivos?.[0] === "a.txt");
  ps.agente("codex")!.status = "trabalhando";
  await assert.rejects(g.descartarCopia("loja", "codex"), (e: InstanceType<typeof ErroGestao>) => e.status === 409);
  ps.agente("codex")!.status = "pronto";
  await g.descartarCopia("loja", "codex");
  assert.equal(ps.agente("codex")!.copia, undefined);
  assert.equal(existsSync(copia), false);
  await assert.rejects(g.juntar("loja", "codex"), (e: InstanceType<typeof ErroGestao>) => e.status === 400);
});

test("fora de um repositório git ou com isolar false: avisa no log e segue na mesma pasta", async () => {
  for (const [pasta, isolar] of [
    [mkdtempSync(join(tmpdir(), "sem-git-")), undefined],
    [repo(), false],
  ] as const) {
    const { ps, claude, codex } = projetoDeDois(pasta, isolar);
    const t1 = ps.enviar("um");
    await esperar(() => claude.turnos.length === 1);
    const t2 = ps.enviar("dois", "codex");
    await esperar(() => codex.turnos.length === 1);
    assert.equal(codex.turnos[0].pasta, pasta);
    assert.ok(ps.agente("codex")!.log.some((e) => e.tipo === "sistema" && e.texto.includes("Os dois agentes estão usando a mesma pasta ao mesmo tempo")));
    assert.equal(ps.agente("codex")!.copia, undefined);
    claude.soltar();
    codex.soltar();
    await Promise.all([t1, t2]);
  }
});

test("R3-04: dois projetos em subpastas do mesmo repositório isolam em branches próprios; cópia antiga segue no branch dela", async () => {
  const pasta = repo();
  for (const sub of ["web", "api"]) {
    mkdirSync(join(pasta, sub));
    writeFileSync(join(pasta, sub, "x.txt"), `${sub}\n`);
  }
  git(pasta, "add", "-A");
  git(pasta, "commit", "-q", "-m", "subpastas");
  const web = (await criarCopia(join(pasta, "web"), "web", "codex"))!;
  const api = (await criarCopia(join(pasta, "api"), "api", "codex"))!;
  assert.equal(git(web, "branch", "--show-current"), "codefuse/web-codex");
  assert.equal(git(api, "branch", "--show-current"), "codefuse/api-codex");
  await descartarCopia(join(pasta, "web"), web, "web", "codex");
  assert.ok(git(pasta, "rev-parse", "--verify", "refs/heads/codefuse/api-codex"), "descartar um não apaga o branch do outro");

  // Cópia criada antes da mudança (branch codefuse/<provedor>): juntar e descartar usam o branch dela.
  const antiga = pastaDaCopia(pasta, "loja", "claude");
  git(pasta, "worktree", "add", "-b", "codefuse/claude", antiga, "HEAD");
  writeFileSync(join(antiga, "velho.txt"), "antigo\n");
  assert.deepEqual((await juntarCopia(pasta, antiga, "claude")).arquivos, ["velho.txt"]);
  await descartarCopia(pasta, antiga, "loja", "claude");
  assert.equal(git(pasta, "branch", "--list", "codefuse/claude"), "");
});
