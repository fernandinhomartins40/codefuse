import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { criarCopia } from "../worktree.js";
import type { ResultadoPortao, Tarefa } from "../tipos.js";
import { juncao, pastaDaIntegracao, renovarCopia } from "./juncao.js";

const git = (cwd: string, ...args: string[]) => execFileSync("git", args, { cwd, encoding: "utf8" }).trim();
const ident = (pasta: string) => {
  git(pasta, "config", "user.email", "teste@codefuse");
  git(pasta, "config", "user.name", "Teste");
  git(pasta, "config", "core.autocrlf", "false");
};

/** Remoto bare com um commit na main e o clone do dono em <tmp>/loja. */
function cenario(): { pasta: string; remoto: string; projeto: { id: string; pasta: string } } {
  const tmp = mkdtempSync(join(tmpdir(), "juncao-"));
  const remoto = join(tmp, "remoto.git");
  git(tmp, "init", "-q", "--bare", "-b", "main", remoto);
  const semente = join(tmp, "semente");
  mkdirSync(semente);
  git(semente, "init", "-q", "-b", "main");
  ident(semente);
  writeFileSync(join(semente, "a.txt"), "um\n");
  git(semente, "add", "-A");
  git(semente, "commit", "-q", "-m", "inicio");
  git(semente, "push", "-q", remoto, "main");
  git(tmp, "clone", "-q", "-c", "core.autocrlf=false", remoto, "loja");
  const pasta = join(tmp, "loja");
  ident(pasta);
  return { pasta, remoto, projeto: { id: "loja", pasta } };
}

const tarefa = (titulo: string, resultado?: string) => ({ id: titulo, titulo, resultado, estado: "feito", criadaEm: 0, atualizadaEm: 0 }) as unknown as Tarefa;
const verde: ResultadoPortao = { etapas: [{ nome: "testes", ok: true, ms: 1 }], quando: 0 };
const vermelho: ResultadoPortao = { etapas: [{ nome: "testes", ok: false, ms: 1, erro: "falhou" }], quando: 0 };
const PLANO = "abcdef12-3456";

test("junta duas tarefas em ordem e envia na main sem reescrever histórico; limpa e renova as cópias", async () => {
  const { pasta, remoto, projeto } = cenario();
  const antes = git(remoto, "rev-parse", "main");
  assert.deepEqual(await juncao.preparar(projeto, PLANO), { ramo: "fuseco/plano-abcdef12" });
  const dir = pastaDaIntegracao(pasta, "loja");
  assert.equal(git(dir, "branch", "--show-current"), "fuseco/plano-abcdef12");

  const claude = (await criarCopia(pasta, "loja", "claude"))!;
  const codex = (await criarCopia(pasta, "loja", "codex"))!;
  writeFileSync(join(claude, "b.txt"), "do claude\n");
  const j1 = await juncao.juntar(projeto, PLANO, tarefa("Cria b", "fiz o b"), claude);
  assert.equal(j1.estado, "juntada");
  assert.ok(j1.commit);
  assert.match(git(claude, "log", "-1", "--format=%B"), /Cria b\s+fiz o b/);
  writeFileSync(join(codex, "c.txt"), "do codex\n");
  const j2 = await juncao.juntar(projeto, PLANO, tarefa("Cria c"), codex);
  assert.equal(j2.estado, "juntada");
  assert.deepEqual(await juncao.juntar(projeto, PLANO, tarefa("Cria c"), codex), { estado: "juntada", ramo: "fuseco/plano-abcdef12" }, "sem mudanças: sem commit");
  assert.equal(readFileSync(join(dir, "b.txt"), "utf8"), "do claude\n");
  assert.equal(readFileSync(join(dir, "c.txt"), "utf8"), "do codex\n");
  assert.equal(git(pasta, "status", "--porcelain"), "", "pasta do dono intacta");
  assert.ok(!existsSync(join(pasta, "b.txt")));

  const r = await juncao.finalizar(projeto, PLANO, { push: true, portao: verde });
  assert.deepEqual(r, { enviado: true, commit: j2.commit });
  assert.equal(git(remoto, "rev-parse", "main"), j2.commit);
  git(remoto, "merge-base", "--is-ancestor", antes, "main"); // lança se o histórico foi reescrito
  assert.ok(!existsSync(dir), "cópia de integração apagada");
  assert.equal(git(pasta, "branch", "--list", "fuseco/*"), "");

  assert.equal(await renovarCopia(projeto, claude), true);
  assert.equal(git(claude, "rev-parse", "HEAD"), j2.commit);
  writeFileSync(join(codex, "d.txt"), "solto\n");
  assert.equal(await renovarCopia(projeto, codex), false, "trabalho não juntado fica");
  assert.ok(existsSync(join(codex, "d.txt")));
});

test("conflito devolve os arquivos e deixa a cópia de integração limpa", async () => {
  const { pasta, projeto } = cenario();
  await juncao.preparar(projeto, PLANO);
  const dir = pastaDaIntegracao(pasta, "loja");
  const claude = (await criarCopia(pasta, "loja", "claude"))!;
  const codex = (await criarCopia(pasta, "loja", "codex"))!;
  writeFileSync(join(claude, "a.txt"), "claude\n");
  const j1 = await juncao.juntar(projeto, PLANO, tarefa("Muda a"), claude);
  writeFileSync(join(codex, "a.txt"), "codex\n");
  const j2 = await juncao.juntar(projeto, PLANO, tarefa("Muda a também"), codex);
  assert.deepEqual(j2, { estado: "conflito", ramo: "fuseco/plano-abcdef12", arquivos: ["a.txt"] });
  assert.equal(git(dir, "status", "--porcelain"), "");
  assert.equal(git(dir, "rev-parse", "HEAD"), j1.commit);
});

test("portão vermelho, push desligado e sem remoto não enviam", async () => {
  const { pasta, remoto, projeto } = cenario();
  const antes = git(remoto, "rev-parse", "main");
  await juncao.preparar(projeto, PLANO);
  const claude = (await criarCopia(pasta, "loja", "claude"))!;
  writeFileSync(join(claude, "b.txt"), "b\n");
  await juncao.juntar(projeto, PLANO, tarefa("Cria b"), claude);
  const r1 = await juncao.finalizar(projeto, PLANO, { push: true, portao: vermelho });
  assert.equal(r1.enviado, false);
  assert.match(r1.erro!, /Portão vermelho/);
  const r2 = await juncao.finalizar(projeto, PLANO, { push: false, portao: verde });
  assert.equal(r2.enviado, false);
  assert.match(r2.erro!, /desligado/);
  // P4: portão sem nenhum comando (projeto sem testes) nunca envia, mesmo com push ligado.
  const r4 = await juncao.finalizar(projeto, PLANO, { push: true, portao: { etapas: [], quando: 0 } });
  assert.equal(r4.enviado, false);
  assert.match(r4.erro!, /não tem testes/);
  assert.equal(git(remoto, "rev-parse", "main"), antes);

  git(pasta, "remote", "remove", "origin");
  const r3 = await juncao.finalizar(projeto, PLANO, { push: true, portao: verde });
  assert.equal(r3.enviado, false);
  assert.match(r3.erro!, /Sem remoto/);
});

test("main andou: junta e pede portão de novo; conflito com a main não envia", async () => {
  const { pasta, remoto, projeto } = cenario();
  await juncao.preparar(projeto, PLANO);
  const claude = (await criarCopia(pasta, "loja", "claude"))!;
  writeFileSync(join(claude, "b.txt"), "b\n");
  await juncao.juntar(projeto, PLANO, tarefa("Cria b"), claude);

  const outro = join(pasta, "..", "outro");
  git(join(pasta, ".."), "clone", "-q", "-c", "core.autocrlf=false", remoto, "outro");
  ident(outro);
  writeFileSync(join(outro, "x.txt"), "x\n");
  git(outro, "add", "-A");
  git(outro, "commit", "-q", "-m", "outra pessoa");
  git(outro, "push", "-q", "origin", "main");
  const delas = git(outro, "rev-parse", "HEAD");

  const r1 = await juncao.finalizar(projeto, PLANO, { push: true, portao: verde });
  assert.equal(r1.enviado, false);
  assert.equal(r1.precisaPortao, true);
  assert.equal(git(remoto, "rev-parse", "main"), delas);
  const r2 = await juncao.finalizar(projeto, PLANO, { push: true, portao: verde });
  assert.equal(r2.enviado, true);
  git(remoto, "merge-base", "--is-ancestor", delas, "main");

  // Conflito com a main nova.
  await juncao.preparar(projeto, "outroplano");
  const codex = (await criarCopia(pasta, "loja", "codex"))!;
  git(codex, "merge", "-q", "--ff-only", "origin/main");
  writeFileSync(join(codex, "x.txt"), "codex\n");
  await juncao.juntar(projeto, "outroplano", tarefa("Muda x"), codex);
  git(outro, "pull", "-q", "--ff-only");
  writeFileSync(join(outro, "x.txt"), "outra\n");
  git(outro, "commit", "-q", "-am", "muda x");
  git(outro, "push", "-q", "origin", "main");
  const r3 = await juncao.finalizar(projeto, "outroplano", { push: true, portao: verde });
  assert.equal(r3.enviado, false);
  assert.deepEqual(r3.arquivos, ["x.txt"]);
  assert.equal(git(pastaDaIntegracao(pasta, "loja"), "status", "--porcelain"), "");
});

test("push recusado pelo remoto (hook) volta como erro e não força", async () => {
  const { pasta, remoto, projeto } = cenario();
  const antes = git(remoto, "rev-parse", "main");
  writeFileSync(join(remoto, "hooks", "pre-receive"), "#!/bin/sh\necho protegido >&2\nexit 1\n", { mode: 0o755 });
  await juncao.preparar(projeto, PLANO);
  const claude = (await criarCopia(pasta, "loja", "claude"))!;
  writeFileSync(join(claude, "b.txt"), "b\n");
  await juncao.juntar(projeto, PLANO, tarefa("Cria b"), claude);
  const r = await juncao.finalizar(projeto, PLANO, { push: true, portao: verde });
  assert.equal(r.enviado, false);
  assert.match(r.erro!, /Push recusado/);
  assert.equal(git(remoto, "rev-parse", "main"), antes);
  assert.ok(existsSync(pastaDaIntegracao(pasta, "loja")), "sem envio, o trabalho fica no ramo do plano");
});

test("o código da junção nunca força nem pula hooks", () => {
  const fonte = readFileSync(new URL("./juncao.ts", import.meta.url), "utf8").replace(/^\s*\/\/.*$/gm, "");
  assert.doesNotMatch(fonte, /--force|"-f"|--no-verify|"reset"|\+\$\{/);
});
