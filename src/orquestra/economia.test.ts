import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Motor } from "../motores/contrato.js";
import type { Perfil, Projeto } from "../config.js";

const DADOS = mkdtempSync(join(tmpdir(), "painel-economia-"));
process.env.PAINEL_DADOS = DADOS;
const { economia, gastoDoProjeto, montarPassagem, passagemDaPasta } = await import("./economia.js");
const { Sessao } = await import("../sessoes.js");
const ARQUIVO = join(DADOS, "data", "economia.json");

test("soma por projeto, plano e tarefa, com a parte do cache", () => {
  economia.registrar({ projetoId: "loja", plano: "p1", tarefaId: "t1", provedor: "claude", tokensEntrada: 1000, tokensSaida: 100, tokensCache: 800, usd: 0.5 });
  economia.registrar({ projetoId: "loja", plano: "p1", tarefaId: "t2", provedor: "codex", tokensEntrada: 1000, tokensSaida: 50, tokensCache: 0 });
  economia.registrar({ projetoId: "loja", plano: "p2", tokens: 30, usd: 0.1 });
  economia.registrar({ projetoId: "blog", tokens: 999, usd: 9 });

  assert.deepEqual(economia.total({ projetoId: "loja", plano: "p1", tarefaId: "t1" }), { tokens: 1100, usd: 0.5, cache: 0.8 });
  assert.deepEqual(economia.total({ projetoId: "loja", plano: "p1" }), { tokens: 2150, usd: 0.5, cache: 0.4 });
  const loja = economia.total({ projetoId: "loja" });
  assert.equal(loja.tokens, 2180);
  assert.ok(Math.abs(loja.usd - 0.6) < 1e-9);
  assert.deepEqual(economia.total({ projetoId: "nada" }), { tokens: 0, usd: 0 });

  const g = gastoDoProjeto("loja", "p1");
  assert.equal(g.total.tokens, 2150);
  assert.deepEqual(g.tarefas.map((t) => [t.tarefaId, t.tokens]), [["t1", 1100], ["t2", 1050]]);
  assert.equal(JSON.parse(readFileSync(ARQUIVO, "utf8")).registros.length, 4); // está no disco, não só na memória
});

test("registros com mais de 90 dias saem na próxima gravação", () => {
  const velho = { projetoId: "antigo", tokens: 5, em: Date.now() - 91 * 86_400_000 };
  const disco = JSON.parse(readFileSync(ARQUIVO, "utf8"));
  writeFileSync(ARQUIVO, JSON.stringify({ registros: [velho, ...disco.registros] }));
  assert.equal(economia.total({ projetoId: "antigo" }).tokens, 5);
  economia.registrar({ projetoId: "blog", tokens: 1 });
  assert.equal(economia.total({ projetoId: "antigo" }).tokens, 0);
});

test("montarPedido: o fixo abre o pedido igual byte a byte, o variável vem depois", () => {
  const fixo = "Você é o executor do projeto Loja.\nRegras: ...";
  const a = economia.montarPedido(fixo, "Tarefa 1: checkout");
  const b = economia.montarPedido(fixo, "Tarefa 2: frete");
  assert.ok(a.startsWith(fixo) && b.startsWith(fixo));
  assert.equal(a.slice(0, fixo.length + 2), b.slice(0, fixo.length + 2));
  assert.ok(a.endsWith("Tarefa 1: checkout"));
});

test("passagem leva só relato e o que mudou, com limite de tamanho", async () => {
  const arquivos = Array.from({ length: 300 }, (_, i) => `src/a${i}.ts`);
  const stat = arquivos.map((a) => ` ${a} | 2 +-`).join("\n");
  const p = montarPassagem("x".repeat(10_000), stat, arquivos);
  assert.ok(p.length < 10_000);
  assert.match(p, /\.\.\. e mais 260/);
  assert.match(p, /\.\.\. e mais 200/);

  const pasta = mkdtempSync(join(tmpdir(), "economia-git-"));
  const git = (...a: string[]) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", ...a], { cwd: pasta });
  git("init", "-q");
  writeFileSync(join(pasta, "a.txt"), "1\n");
  git("add", ".");
  git("commit", "-qm", "c");
  writeFileSync(join(pasta, "a.txt"), "2\n");
  const daPasta = await passagemDaPasta(pasta, "Fiz o a.");
  assert.match(daPasta, /Fiz o a\./);
  assert.match(daPasta, /a\.txt \| 2 \+-/);
  assert.match(daPasta, /Arquivos alterados:\na\.txt/);
});

test("turno com uso informado pelo motor entra no gasto do projeto", async () => {
  const motor: Motor = {
    provedor: "codex",
    executarTurno: async () => ({ ok: true, resumo: "Feito.", uso: { tokensEntrada: 70, tokensSaida: 7, tokensCache: 35, usd: 0.02 } }),
    arquivoLogin: () => undefined,
    comandoLogin: () => ({ exe: "x", args: [], env: {} }),
    pastaPadrao: (id) => join(DADOS, id),
  };
  const perfil: Perfil = { id: "p", nome: "P", pasta: DADOS, provedor: "codex" };
  const projeto: Projeto = { id: "frete", nome: "Frete", pasta: tmpdir(), prioridade: 1, agentes: [{ provedor: "codex", perfil: "p" }] };
  await new Sessao(projeto, projeto.agentes[0], perfil, motor, {}).enviar("oi");
  assert.deepEqual(economia.total({ projetoId: "frete" }), { tokens: 77, usd: 0.02, cache: 0.5 });
  const ultimo = JSON.parse(readFileSync(ARQUIVO, "utf8")).registros.at(-1);
  assert.equal(ultimo.provedor, "codex");
  assert.equal(ultimo.plano, undefined);
});
