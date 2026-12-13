import { test } from "node:test";
import assert from "node:assert/strict";
import { criarRoteador, pedidoDaVoz, regraLocal, type Contexto } from "./roteador.js";

const ctx: Contexto = {
  projetos: [
    { id: "loja", nome: "Loja virtual", status: "pronto" },
    { id: "financeiro", nome: "App Financeiro", status: "trabalhando" },
    { id: "blog", nome: "Blog Pessoal", status: "parado" },
  ],
};
const msg = (projetoId: string, texto: string) => ({ tipo: "mensagem", projetoId, texto });

test("prefixo do projeto com preposição, dois pontos e acento", () => {
  assert.deepEqual(regraLocal("No financeiro, roda os testes e me avisa.", ctx), msg("financeiro", "roda os testes e me avisa."));
  assert.deepEqual(regraLocal("financeiro: roda os testes", ctx), msg("financeiro", "roda os testes"));
  assert.deepEqual(regraLocal("FINANCEIRO - roda os testes", ctx), msg("financeiro", "roda os testes"));
  assert.deepEqual(regraLocal("no financeiro roda os testes", ctx), msg("financeiro", "roda os testes"));
  assert.deepEqual(regraLocal("Na Loja Virtual, revisa o checkout", ctx), msg("loja", "revisa o checkout"));
  assert.deepEqual(regraLocal("Pro blog: corrige o título", ctx), msg("blog", "corrige o título"));
  // Acento no nome configurado e na fala
  const c2: Contexto = { projetos: [{ id: "cafe", nome: "Café", status: "pronto" }, ...ctx.projetos] };
  assert.deepEqual(regraLocal("no cafe, sobe a versão", c2), msg("cafe", "sobe a versão"));
  assert.deepEqual(regraLocal("No Café: sobe a versão", c2), msg("cafe", "sobe a versão"));
});

test("sem separador ou nome no meio não conta como prefixo", () => {
  assert.equal(regraLocal("financeiros roda tudo", ctx), null);
  assert.equal(regraLocal("roda os testes do financeiro", ctx), null);
  assert.equal(regraLocal("no financeirox roda", ctx), null);
});

test("comandos de controle", () => {
  assert.deepEqual(regraLocal("Permitir.", ctx), { tipo: "permitir", projetoId: undefined });
  assert.deepEqual(regraLocal("financeiro, pode", ctx), { tipo: "permitir", projetoId: "financeiro" });
  assert.deepEqual(regraLocal("Nega", ctx), { tipo: "negar", projetoId: undefined });
  assert.deepEqual(regraLocal("loja: para", ctx), { tipo: "parar", projetoId: "loja" });
  assert.deepEqual(regraLocal("Próximo", ctx), { tipo: "proximo" });
  assert.deepEqual(regraLocal("como estão os projetos?", ctx), { tipo: "status" });
  assert.deepEqual(regraLocal("   ", ctx), { tipo: "nada" });
});

test("palavra do nome repetida em dois projetos não vira apelido", () => {
  const c: Contexto = { projetos: [{ id: "a", nome: "Loja nova", status: "pronto" }, { id: "b", nome: "Loja velha", status: "pronto" }] };
  assert.equal(regraLocal("loja, roda os testes", c), null);
  assert.deepEqual(regraLocal("loja nova, roda os testes", c), msg("a", "roda os testes"));
});

test("ambíguo sem IA e sem projeto aberto pergunta; a próxima fala responde", async () => {
  const r = criarRoteador();
  const p = await r.rotear("roda os testes", ctx);
  assert.equal(p.intencao.tipo, "pergunta");
  assert.ok(r.temPergunta());
  const resp = await r.rotear("O da loja.", ctx);
  assert.deepEqual(resp.intencao, msg("loja", "roda os testes"));
  assert.equal(resp.origem, "regra");
  assert.ok(!r.temPergunta());
});

test("resposta com instrução nova e cancelamento", async () => {
  const r = criarRoteador();
  await r.rotear("roda os testes", ctx);
  assert.deepEqual((await r.rotear("blog, publica o post", ctx)).intencao, msg("blog", "publica o post"));
  await r.rotear("roda os testes", ctx);
  assert.deepEqual((await r.rotear("cancela", ctx)).intencao, { tipo: "nada" });
  assert.ok(!r.temPergunta());
});

test("sem IA e com projeto aberto, vai para o aberto", async () => {
  const r = criarRoteador();
  assert.deepEqual((await r.rotear("roda os testes", { ...ctx, aberto: "blog" })).intencao, msg("blog", "roda os testes"));
});

/** IA falsa: devolve o JSON pedido e guarda o que recebeu. */
const ia = (resposta: unknown, espiar?: (usuario: string) => void) => () => async (_s: string, usuario: string) => (espiar?.(usuario), JSON.stringify(resposta));
const proibida = () => async () => assert.fail("não podia chamar a IA");

test("IA barata resolve o que as regras não resolvem", async () => {
  let visto = "";
  const r = criarRoteador({ pensar: ia({ intencao: "mensagem", projetoId: "financeiro", texto: "rode os testes" }, (u) => (visto = u)) });
  assert.deepEqual(await r.rotear("roda os testes das contas a pagar", ctx), { intencao: msg("financeiro", "rode os testes"), origem: "ia" });
  assert.match(visto, /contas a pagar/);
});

test("IA ambígua gera pergunta; projeto inventado, permitir inventado e falha caem na regra", async () => {
  const p = await criarRoteador({ pensar: ia({ intencao: "ambiguo", projetoId: null, texto: "" }) }).rotear("roda os testes", ctx);
  assert.match((p.intencao as { pergunta: string }).pergunta, /Loja virtual, App Financeiro ou Blog Pessoal/);
  for (const resposta of [{ intencao: "mensagem", projetoId: "inventado", texto: "x" }, { intencao: "permitir", projetoId: "loja", texto: "" }]) {
    assert.equal((await criarRoteador({ pensar: ia(resposta) }).rotear("roda os testes", ctx)).intencao.tipo, "pergunta");
  }
  const falha = () => async () => { throw new Error("sem rede"); };
  assert.deepEqual(await criarRoteador({ pensar: falha }).rotear("roda os testes", { ...ctx, aberto: "loja" }), { intencao: msg("loja", "roda os testes"), origem: "regra" });
});

test("nome do projeto quase certo ou no meio da frase: resolvido aqui, sem IA", async () => {
  const c: Contexto = { projetos: [...ctx.projetos, { id: "kondify", nome: "Kondify", status: "parado" }, { id: "velomail", nome: "VeloMail", status: "parado" }] };
  const r = criarRoteador({ pensar: proibida });
  const casos: [string, string, string][] = [
    ["no financeiro, roda os testes", "financeiro", "roda os testes"],
    ["no finançeiro roda os testes", "financeiro", "roda os testes"],
    ["No Condify, corrige as reservas", "kondify", "corrige as reservas"],
    ["no velo mail muda a cor do botão", "velomail", "muda a cor do botão"],
    ["roda os testes do financeiro", "financeiro", "roda os testes do financeiro"],
  ];
  for (const [fala, id, tarefa] of casos) assert.deepEqual(await r.rotear(fala, c), { intencao: msg(id, tarefa), origem: "regra" }, fala);
});

test("um projeto só: fala que abre com outro nome não vai para ele (R3-05)", () => {
  const um: Contexto = { projetos: [{ id: "loja", nome: "Loja", status: "pronto" }] };
  assert.equal(regraLocal("financeiro, apaga a pasta dist", um), null);
  assert.equal(regraLocal("No financeiro: roda os testes", um), null);
  assert.deepEqual(regraLocal("loja, roda os testes", um), msg("loja", "roda os testes"));
  assert.deepEqual(regraLocal("roda os testes, depois o build", um), msg("loja", "roda os testes, depois o build"));
});

test("sim sem projeto só responde quando há um pedido pendente no total (R1-02)", () => {
  const p = (id: string, ...pedidos: string[]) => ({ id, permissoes: pedidos.map((x) => ({ id: x })) });
  assert.equal(pedidoDaVoz([p("a"), p("b")]), "nenhum");
  assert.deepEqual(pedidoDaVoz([p("a"), p("b", "x")]), { projeto: p("b", "x"), pedidoId: "x" });
  assert.equal(pedidoDaVoz([p("a", "x"), p("b", "y")]), "varios");
  assert.equal(pedidoDaVoz([p("a", "x", "y")]), "varios");
  assert.deepEqual(pedidoDaVoz([p("a", "x"), p("b", "y")], "b"), { projeto: p("b", "y"), pedidoId: "y" });
  assert.equal(pedidoDaVoz([p("a", "x")], "b"), "nenhum");
});
