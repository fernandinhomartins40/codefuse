import { test } from "node:test";
import assert from "node:assert/strict";
import { escolherNaFila, filaAtencao, resumoAoVoltar, textoAtencao } from "./atencao.js";
import type { ProjetoResumo, Status } from "../tipos.js";

const p = (id: string, prioridade: number, status: Status, atualizadoEm = 0, permissoes: ProjetoResumo["permissoes"] = []): ProjetoResumo => ({
  id, nome: id[0].toUpperCase() + id.slice(1), pasta: "", prioridade, perfil: "x", status, atividade: "", ultimoResumo: "",
  atualizadoEm, filaPendente: 0, permissoes, log: [], cobranca: "assinatura", temChave: false, agentes: [],
});
const bash = [{ id: "1", ferramenta: "Bash", resumo: "npm test", podeSempre: false }];

test("fila por prioridade, um por vez, com próximo", () => {
  const fila = filaAtencao([p("blog", 3, "erro"), p("loja", 1, "pronto"), p("financeiro", 2, "aguardando_permissao", 0, bash), p("api", 1, "aguardando_permissao", 0, bash)]);
  assert.deepEqual(fila.map((x) => x.id), ["api", "financeiro", "blog"]);
  assert.equal(escolherNaFila(fila, new Set())?.id, "api");
  assert.equal(escolherNaFila(fila, new Set(["api"]))?.id, "financeiro");
  assert.equal(escolherNaFila(fila, new Set(["api", "financeiro", "blog"])), undefined);
  assert.equal(textoAtencao(fila[1]), "Financeiro pede permissão para rodar npm test");
  assert.equal(textoAtencao(fila[2]), "Blog encontrou um erro");
});

test("resumo ao voltar: duas frases e o projeto mais urgente", () => {
  const r = resumoAoVoltar([p("loja", 1, "pronto", 200), p("blog", 3, "erro", 300), p("financeiro", 2, "aguardando_permissao", 50, bash), p("velho", 4, "pronto", 10)], 100);
  assert.deepEqual(r, { texto: "Loja terminou e Blog deu erro. Financeiro espera sua permissão.", projetoId: "financeiro", nome: "Financeiro" });
  const r2 = resumoAoVoltar([p("loja", 1, "pronto", 200), p("blog", 2, "pronto", 300)], 100);
  assert.equal(r2?.texto, "Loja e Blog terminaram. Nenhum pedido pendente.");
  assert.equal(resumoAoVoltar([p("loja", 1, "pronto", 10), p("blog", 2, "trabalhando", 300)], 100), null);
});
