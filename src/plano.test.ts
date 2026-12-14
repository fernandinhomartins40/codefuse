import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AddressInfo } from "node:net";
import express from "express";
import type { EventoWs, Tarefa } from "./tipos.js";

const DADOS = mkdtempSync(join(tmpdir(), "painel-plano-"));
process.env.PAINEL_DADOS = DADOS;
const plano = await import("./plano.js");
const { registrarRotas } = await import("./rotas.js");
const ARQUIVO = join(DADOS, "data", "plano.json");

test("armazenamento: cria, edita, apaga e sobrevive à releitura do arquivo", () => {
  const a = plano.criarTarefa("loja", { titulo: "  Checkout  ", provedor: "claude" });
  assert.equal(a.titulo, "Checkout");
  assert.equal(a.estado, "falta");
  assert.equal(a.provedor, "claude");
  const b = plano.criarTarefa("loja", { titulo: "Frete", estado: "bloqueado", motivo: "Falta a chave dos Correios" });
  plano.criarTarefa("blog", { titulo: "Post" });

  // O que está no disco é o que volta: nada fica só na memória.
  const disco = JSON.parse(readFileSync(ARQUIVO, "utf8"));
  assert.deepEqual(Object.keys(disco).sort(), ["blog", "loja"]);
  assert.deepEqual(plano.listarTarefas("loja"), disco.loja);

  // Sair de bloqueado limpa o motivo; null tira a IA.
  const b2 = plano.editarTarefa("loja", b.id, { estado: "fazendo", provedor: "codex" });
  assert.equal(b2.motivo, undefined);
  assert.equal(b2.provedor, "codex");
  assert.ok(b2.atualizadaEm >= b.atualizadaEm);
  assert.equal(plano.editarTarefa("loja", b.id, { provedor: null }).provedor, undefined);
  assert.equal(plano.editarTarefa("loja", a.id, { titulo: "Checkout novo" }).estado, "falta");

  plano.apagarTarefa("loja", a.id);
  assert.deepEqual(plano.listarTarefas("loja").map((t) => t.id), [b.id]);
  assert.throws(() => plano.apagarTarefa("loja", a.id), { status: 404 });
  assert.throws(() => plano.editarTarefa("loja", "nada", { titulo: "x" }), { status: 404 });

  plano.apagarPlano("blog");
  assert.deepEqual(plano.listarTarefas("blog"), []);
  assert.ok(!("blog" in JSON.parse(readFileSync(ARQUIVO, "utf8"))));
  // Gravação atômica: nenhum temporário sobra na pasta.
  assert.deepEqual(readdirSync(join(DADOS, "data")).filter((f) => f.endsWith(".tmp")), []);
});

test("armazenamento: valida o pedido", () => {
  assert.throws(() => plano.criarTarefa("x", {}), { status: 400 });
  assert.throws(() => plano.criarTarefa("x", { titulo: "   " }), { status: 400 });
  assert.throws(() => plano.criarTarefa("x", { titulo: "a".repeat(201) }), { status: 400 });
  assert.throws(() => plano.criarTarefa("x", { titulo: "a", estado: "pronto" }), { status: 400 });
  assert.throws(() => plano.criarTarefa("x", { titulo: "a", provedor: "gpt" }), { status: 400 });
  assert.throws(() => plano.criarTarefa("x", { titulo: "a", motivo: 3 }), { status: 400 });
  assert.deepEqual(plano.listarTarefas("x"), []);
});

test("arquivo corrompido é guardado e o plano recomeça vazio", () => {
  writeFileSync(ARQUIVO, "{ quebrado");
  assert.deepEqual(plano.listarTarefas("loja"), []);
  assert.ok(readdirSync(join(DADOS, "data")).some((f) => f.startsWith("plano.json.corrompido-")));
  plano.criarTarefa("loja", { titulo: "De novo" });
  assert.equal(plano.listarTarefas("loja").length, 1);
});

test("onde parei: fazendo, falta e bloqueado, sem IA", () => {
  const t = (titulo: string, estado: Tarefa["estado"], extra: Partial<Tarefa> = {}): Tarefa => ({ id: titulo, titulo, estado, criadaEm: 0, atualizadaEm: 0, ...extra });
  assert.equal(plano.ondeParei([]), "Nenhuma tarefa no plano.");
  assert.equal(plano.ondeParei([t("A", "feito"), t("B", "feito")]), "Tudo feito: 2 tarefas.");
  assert.equal(
    plano.ondeParei([t("A", "fazendo", { provedor: "claude" }), t("B", "falta"), t("C", "falta"), t("D", "falta"), t("E", "falta"), t("F", "bloqueado", { motivo: "sem acesso" }), t("G", "feito")]),
    "Fazendo: A (Claude). Falta: B; C; D e mais 1. Bloqueado: F, sem acesso.",
  );
});

test("rotas do plano: listar, criar, editar, apagar, 404 e aviso pelo /ws", async () => {
  const eventos: EventoWs[] = [];
  const sessoes = new Map([["site", {}]]) as never;
  const gestao = { transmitir: (e: EventoWs) => eventos.push(e) } as never;
  const app = express();
  app.use("/api", express.json());
  registrarRotas(app, { gestao, sessoes, persistir: () => {}, reavaliar: () => {}, liberar: () => {} });
  const servidor = app.listen(0, "127.0.0.1");
  await new Promise((r) => servidor.once("listening", r));
  const base = `http://127.0.0.1:${(servidor.address() as AddressInfo).port}/api/projetos`;
  const api = async (metodo: string, caminho: string, corpo?: unknown) => {
    const r = await fetch(base + caminho, { method: metodo, headers: { "Content-Type": "application/json" }, body: corpo === undefined ? undefined : JSON.stringify(corpo) });
    return { status: r.status, corpo: await r.json() };
  };
  try {
    assert.deepEqual((await api("GET", "/site/plano")).corpo, { tarefas: [], resumo: "Nenhuma tarefa no plano." });
    assert.equal((await api("GET", "/outro/plano")).status, 404);
    assert.equal((await api("POST", "/outro/plano", { titulo: "x" })).status, 404);
    assert.equal(eventos.length, 0);

    const criada = await api("POST", "/site/plano", { titulo: "Tela de login", provedor: "codex", estado: "fazendo" });
    assert.equal(criada.status, 200);
    const id = criada.corpo.id as string;
    assert.deepEqual(eventos.at(-1), { tipo: "plano", projetoId: "site", tarefas: [criada.corpo], resumo: "Fazendo: Tela de login (Codex)." });

    assert.equal((await api("POST", "/site/plano", { titulo: "" })).status, 400);
    assert.equal(eventos.length, 1); // pedido recusado não avisa

    const bloq = await api("PATCH", `/site/plano/${id}`, { estado: "bloqueado", motivo: "Esperando o layout" });
    assert.equal(bloq.corpo.motivo, "Esperando o layout");
    assert.equal((await api("PATCH", "/site/plano/nada", { estado: "feito" })).status, 404);

    const lista = await api("GET", "/site/plano");
    assert.equal(lista.corpo.resumo, "Bloqueado: Tela de login (Codex), Esperando o layout.");

    assert.deepEqual((await api("DELETE", `/site/plano/${id}`)).corpo, { ok: true });
    assert.deepEqual(eventos.at(-1), { tipo: "plano", projetoId: "site", tarefas: [], resumo: "Nenhuma tarefa no plano." });
    assert.equal((await api("DELETE", `/site/plano/${id}`)).status, 404);
    assert.ok(existsSync(join(DADOS, "data", "plano.json")));
  } finally {
    await new Promise((r) => servidor.close(r));
  }
});

test("campos do orquestrador novo: aceitos com limite, lixo some, null tira e plano antigo segue valendo", () => {
  const antiga = plano.criarTarefa("orq", { titulo: "Antiga" });
  assert.equal(antiga.objetivo, undefined);
  const t = plano.criarTarefa("orq", {
    titulo: "Nova",
    objetivo: "  Cobrar frete  ",
    area: ["src/frete", "", 3, "x".repeat(400)],
    naoTocar: ["config/"],
    criterio: "c".repeat(2000),
    verificacao: "npm test",
    portao: { etapas: [{ nome: "tipos", ok: true, ms: 120 }, { nome: "testes", ok: false, ms: -5, erro: "falhou", saida: "s".repeat(5000) }, { nome: "sem ok" }], quando: 7 },
    juncao: { estado: "juntada", commit: "abc123", ramo: "fuseco/plano-1" },
    custo: { tokens: 1500, usd: "caro" },
    decisao: "Segui pelo caminho seguro.",
  });
  assert.equal(t.objetivo, "Cobrar frete");
  assert.deepEqual(t.area, ["src/frete", "x".repeat(300)]);
  assert.deepEqual(t.naoTocar, ["config/"]);
  assert.equal(t.criterio!.length, 1000);
  assert.deepEqual(t.portao!.etapas.map((e) => [e.nome, e.ok, e.ms]), [["tipos", true, 120], ["testes", false, 0]]);
  assert.equal(t.portao!.etapas[1].saida!.length, 4000);
  assert.equal(t.portao!.quando, 7);
  assert.deepEqual(t.juncao, { estado: "juntada", commit: "abc123", ramo: "fuseco/plano-1" });
  assert.deepEqual(t.custo, { tokens: 1500 });

  // O disco guarda o mesmo; null tira o campo; estado de junção desconhecido é recusado.
  assert.deepEqual(JSON.parse(readFileSync(ARQUIVO, "utf8")).orq[1].juncao, t.juncao);
  const sem = plano.editarTarefa("orq", t.id, { juncao: null, custo: null, area: [] });
  assert.equal(sem.juncao, undefined);
  assert.equal(sem.custo, undefined);
  assert.equal(sem.area, undefined);
  assert.equal(sem.objetivo, "Cobrar frete");
  assert.throws(() => plano.editarTarefa("orq", t.id, { juncao: { estado: "feita" } }), { status: 400 });
});
