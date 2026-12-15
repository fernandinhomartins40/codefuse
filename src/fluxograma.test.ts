import { test } from "node:test";
import assert from "node:assert/strict";
import type { Tarefa } from "./tipos.js";
// O desenho do plano é da tela, mas é só conta: testado aqui, com os outros testes.
const { desenhar, etapas, grupoAtual, grupos } = (await import(new URL("../web/src/lib/fluxograma.ts", import.meta.url).href)) as any;

const t = (id: string, criadaEm: number, x: Partial<Tarefa> = {}): Tarefa => ({ id, titulo: id, estado: "falta", criadaEm, atualizadaEm: criadaEm, ...x });

test("plano: tarefas antigas se juntam pelo instante, as novas pelo plano; o atual é o último com algo por fazer", () => {
  const g = grupos([t("a", 1000), t("b", 1030), t("c", 90_000, { estado: "feito" }), t("d", 200_000, { plano: "p", pedido: "Tela nova", estado: "feito" }), t("e", 900_000, { plano: "p" }), t("f", 950_000, { plano: "a" })]);
  assert.deepEqual(g.map((x: any) => x.tarefas.map((y: Tarefa) => y.id).join("")), ["abf", "c", "de"]); // "f" foi posta à mão no primeiro plano
  assert.equal(g[2].pedido, "Tela nova");
  assert.equal(grupoAtual(g).id, "p");
  assert.equal(grupoAtual(g.map((x: any) => ({ ...x, tarefas: x.tarefas.map((y: Tarefa) => ({ ...y, estado: "feito" })) }))).id, "p");
});

test("plano: cada tarefa entra depois das que precisam acabar, mesmo com dependência em círculo ou apagada", () => {
  const n = etapas([t("a", 1), t("b", 1, { depende: ["a"] }), t("c", 1, { depende: ["a", "b"] }), t("d", 1, { depende: ["sumiu"] })]);
  assert.deepEqual([...n], [["a", 0], ["b", 1], ["c", 2], ["d", 0]]);
  assert.equal(etapas([t("x", 1, { depende: ["y"] }), t("y", 1, { depende: ["x"] })]).size, 2);
});

test("plano: nós e rótulos não se encavalam, no computador e no celular", () => {
  const tarefas = [t("a", 1), t("b", 1), t("c", 1), t("d", 1, { depende: ["a", "b"] }), t("e", 1, { depende: ["d"] }), t("f", 1, { depende: ["d"] }), t("g", 1, { depende: ["e", "f"] })];
  for (const lista of [tarefas, tarefas.map((x) => ({ ...x, depende: [] }))])
    for (const [w, h] of [[1440, 520], [1000, 420], [390, 520]]) {
      const d = desenhar(lista, w, h);
      for (const a of d.nos)
        for (const b of d.nos) if (a !== b && Math.abs(a.x - b.x) < d.texto && !d.vertical) assert.ok(Math.abs(a.y - b.y) >= a.r * 3 + 60, `${w}: ${a.id} sobre ${b.id}`);
      for (const a of d.nos) assert.ok(a.y - a.r * 1.5 >= 0 && a.y < d.altura && a.x > 0 && a.x < d.largura, `${w}: ${a.id} fora`);
    }
});

test("o texto da espera do conflito na tela é o mesmo que o coordenador grava", async () => {
  const { ESPERA_CONFLITO } = (await import(new URL("../web/src/lib/fluxograma.ts", import.meta.url).href)) as any;
  process.env.PAINEL_DADOS ??= (await import("node:fs")).mkdtempSync((await import("node:path")).join((await import("node:os")).tmpdir(), "fluxo-"));
  const servidor = await import("./orquestra/coordenador-novo.js");
  assert.equal(ESPERA_CONFLITO, servidor.ESPERA_CONFLITO);
});
