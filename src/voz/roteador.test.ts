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

test("ambíguo sem Haiku e sem projeto aberto pergunta; a próxima fala responde", async () => {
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

test("sem Haiku e com projeto aberto, vai para o aberto", async () => {
  const r = criarRoteador();
  assert.deepEqual((await r.rotear("roda os testes", { ...ctx, aberto: "blog" })).intencao, msg("blog", "roda os testes"));
});

type Q = NonNullable<Parameters<typeof criarRoteador>[0]>["query"];
function haiku(resposta: unknown, espiar?: (opcoes: any) => void): Q {
  return ((args: { prompt: string; options: any }) => {
    espiar?.(args);
    return (async function* () {
      yield { type: "result", subtype: "success", structured_output: resposta };
    })();
  }) as unknown as Q;
}
const ambiente = () => ({ CLAUDE_CONFIG_DIR: "C:\\perfis\\pessoal" });

test("Haiku resolve o projeto, sem ferramentas e com saída estruturada", async () => {
  let visto: any;
  const r = criarRoteador({ ambiente, query: haiku({ intencao: "mensagem", projetoId: "financeiro", texto: "rode os testes" }, (a) => (visto = a)) });
  const res = await r.rotear("roda os testes das contas a pagar", ctx);
  assert.deepEqual(res, { intencao: msg("financeiro", "rode os testes"), origem: "haiku" });
  assert.equal(visto.options.model, "haiku");
  assert.deepEqual(visto.options.tools, []);
  assert.equal(visto.options.outputFormat.type, "json_schema");
  assert.equal(visto.options.env.CLAUDE_CONFIG_DIR, "C:\\perfis\\pessoal");
  assert.match(visto.prompt, /financeiro/);
});

test("Haiku ambíguo gera pergunta; projeto inventado cai na regra", async () => {
  const r = criarRoteador({ ambiente, query: haiku({ intencao: "ambiguo", projetoId: null, texto: "" }) });
  const res = await r.rotear("roda os testes", ctx);
  assert.equal(res.intencao.tipo, "pergunta");
  assert.match((res.intencao as { pergunta: string }).pergunta, /Loja virtual, App Financeiro ou Blog Pessoal/);

  const r2 = criarRoteador({ ambiente, query: haiku({ intencao: "mensagem", projetoId: "inventado", texto: "x" }) });
  assert.equal((await r2.rotear("roda os testes", ctx)).intencao.tipo, "pergunta");
});

test("Haiku que falha cai na regra; sem perfil não chama o Haiku", async () => {
  const falha = (() => {
    throw new Error("sem rede");
  }) as unknown as Q;
  const r = criarRoteador({ ambiente, query: falha });
  assert.deepEqual((await r.rotear("roda os testes", { ...ctx, aberto: "loja" })), { intencao: msg("loja", "roda os testes"), origem: "regra" });

  let chamou = false;
  const r2 = criarRoteador({ ambiente: () => undefined, query: haiku({}, () => (chamou = true)) });
  await r2.rotear("roda os testes", ctx);
  assert.equal(chamou, false);
});

test("regra local não chama o Haiku", async () => {
  let chamou = false;
  const r = criarRoteador({ ambiente, query: haiku({}, () => (chamou = true)) });
  const t0 = performance.now();
  const res = await r.rotear("no financeiro, roda os testes", ctx);
  assert.ok(performance.now() - t0 < 50);
  assert.equal(res.origem, "regra");
  assert.equal(chamou, false);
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
