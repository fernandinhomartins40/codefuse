import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AgenteResumo, ProjetoResumo, Tarefa } from "../tipos.js";
import type { Cerebro } from "./contratos.js";

const DADOS = mkdtempSync(join(tmpdir(), "codefuse-fuseco-"));
process.env.PAINEL_DADOS = DADOS;
const { criarComandos, criarFuseco } = await import("./comandos.js");
const { lerConfigVoz, lerHistoricoJarvis, migrarVoz, salvarConfigVoz, salvarHistoricoJarvis } = await import("../config.js");

const agente = (provedor: AgenteResumo["provedor"], status: AgenteResumo["status"], extra: Partial<AgenteResumo> = {}) =>
  ({ provedor, status, atividade: "", ultimoResumo: "", permissoes: [], ...extra }) as unknown as AgenteResumo;
const projeto = (id: string, nome: string, status: ProjetoResumo["status"], agentes: AgenteResumo[]) =>
  ({ id, nome, status, agentes, ultimoResumo: "", permissoes: agentes.flatMap((a) => a.permissoes) }) as unknown as ProjetoResumo;
const pedido = (id: string, resumo: string) => ({ id, ferramenta: "Bash", resumo, podeSempre: false });

function montar(o: { semPedido?: boolean; doisPedidos?: boolean; aguardando?: boolean } = {}) {
  const acoes: string[] = [];
  const ia: string[] = []; // o que chegou ao cérebro pago
  const aprova = agente("claude", o.semPedido ? "pronto" : "aguardando_permissao", { permissoes: o.semPedido ? [] : [pedido("p1", "npm install")], ultimoResumo: "Tela pronta." });
  const ps = [
    projeto("fuse-aprova", "Fuse Aprova", o.semPedido ? "pronto" : "aguardando_permissao", [aprova]),
    projeto("loja", "Loja", o.doisPedidos ? "aguardando_permissao" : "trabalhando", [agente("codex", "trabalhando", { atividade: "Rodando testes", permissoes: o.doisPedidos ? [pedido("p2", "git push")] : [] })]),
    projeto("kondify", "Kondify", "parado", [agente("claude", "parado")]),
  ];
  const tarefas = [{ titulo: "Tela de login", estado: "falta" }, { titulo: "Logo", estado: "feito" }] as Tarefa[];
  const resolver = criarComandos({
    projetos: () => ps,
    plano: (id) => ({ tarefas: id === "kondify" ? tarefas : [], resumo: "", aguardando: o.aguardando }),
    pedir: (id, t) => acoes.push(`pedir:${id}:${t}`),
    responderPermissao: (id, p, sim) => acoes.push(`${sim ? "permitir" : "negar"}:${id}:${p}`),
    parar: (id) => acoes.push(`parar:${id}`),
  });
  let respostaDaIa = "Certo.";
  const cerebro: Cerebro = {
    conversar: async (t, ev) => (ia.push(t), ev.frase(respostaDaIa), ev.fim()),
    interromper() {},
    esquecer() {},
    encerrar: async () => {},
  };
  const { fuseco } = criarFuseco(() => cerebro, resolver);
  return {
    acoes,
    ia,
    iaResponde: (t: string) => (respostaDaIa = t),
    dizer: async (t: string) => {
      const frases: string[] = [];
      let abriu = "";
      await fuseco.conversar(t, { frase: (f) => frases.push(f), fim() {}, erro: assert.fail, abrir: (id) => (abriu = id) });
      return { fala: frases.join(" "), abriu };
    },
  };
}

test("comandos conhecidos, com e sem acento: zero chamadas de IA", async () => {
  const casos: [string, RegExp, string?][] = [
    ["status", /Fuse Aprova precisa de você\. Trabalhando agora: Loja/],
    ["Como estão os projetos?", /Loja/],
    ["como estao os projetos", /Loja/],
    ["Fuseco, quem precisa de mim?", /Fuse Aprova/],
    ["como está o Fuse Aprova?", /Claude espera você para rodar npm install/],
    ["como ta o condifai", /Kondify está parado/],
    ["a loja está como?", /Codex está trabalhando: rodando testes/],
    ["o que falta no Kondify?", /falta: Tela de login/],
    ["o que falta", /No Kondify falta: Tela de login/],
    ["onde parei na kondify", /Tela de login/],
    ["permitir", /Permitido no Fuse Aprova: rodar npm install/, "permitir:fuse-aprova:p1"],
    ["Pode.", /Permitido/, "permitir:fuse-aprova:p1"],
    ["aprova o fuse aprova", /Permitido/, "permitir:fuse-aprova:p1"],
    ["nega", /Negado no Fuse Aprova/, "negar:fuse-aprova:p1"],
    ["não", /Negado/, "negar:fuse-aprova:p1"],
    ["para a loja", /Parei o Loja/, "parar:loja"],
    ["no Kondify, para", /já está parado/],
    ["no Kondify, corrige as reservas de domingo", /Passei para o Kondify/, "pedir:kondify:corrige as reservas de domingo"],
    ["na loja roda os testes", /Passei para o Loja/, "pedir:loja:roda os testes"],
    ["loja, como está?", /Codex está trabalhando/],
  ];
  for (const [fala, re, acao] of casos) {
    const m = montar();
    const r = await m.dizer(fala);
    assert.match(r.fala, re, fala);
    assert.deepEqual(m.acoes, acao ? [acao] : [], fala);
    assert.deepEqual(m.ia, [], `${fala}: não pode ir à IA`);
  }
});

test("trocar de projeto e próximo abrem na tela, sem IA", async () => {
  const m = montar();
  for (const f of ["troca para o projeto Loja", "abre a loja", "vai para Loja"]) assert.equal((await m.dizer(f)).abriu, "loja", f);
  assert.equal((await m.dizer("próximo")).abriu, "fuse-aprova");
  assert.deepEqual([m.ia, m.acoes], [[], []]);
});

test("aprovação só com pedido claro: vários pedidos pergunta; sim a uma pergunta da IA não aprova nada", async () => {
  const dois = montar({ doisPedidos: true });
  assert.match((await dois.dizer("permitir")).fala, /Diga qual projeto/);
  assert.deepEqual(dois.acoes, []);
  await dois.dizer("permite no loja");
  assert.deepEqual(dois.acoes, ["permitir:loja:p2"]);

  const m = montar();
  m.iaResponde("Quer que eu crie o projeto?");
  await m.dizer("pensa num projeto novo de agenda");
  await m.dizer("sim");
  assert.deepEqual([m.ia.length, m.acoes], [2, []]);

  const plano = montar({ semPedido: true, aguardando: true });
  await plano.dizer("loja, pode");
  assert.deepEqual(plano.acoes, ["pedir:loja:ok"]);
});

test("o que não é comando vai à IA uma vez", async () => {
  const m = montar();
  for (const f of ["qual projeto devo priorizar hoje?", "explica o erro de ontem", "para amanhã preciso de ideias"]) await m.dizer(f);
  assert.equal(m.ia.length, 3);
  assert.deepEqual(m.acoes, []);
});

test("dados antigos: conversa do jarvis.json continua, e a voz salva passa uma vez para a padrão", () => {
  mkdirSync(join(DADOS, "data"), { recursive: true });
  mkdirSync(join(DADOS, "config"), { recursive: true });
  const antigo = JSON.stringify({ historico: [{ papel: "user", texto: "oi", quando: 1 }] });
  writeFileSync(join(DADOS, "data", "jarvis.json"), antigo);
  assert.equal(lerHistoricoJarvis<{ texto: string }>()[0].texto, "oi");
  salvarHistoricoJarvis([{ papel: "user", texto: "novo", quando: 2 }]);
  assert.equal(lerHistoricoJarvis<{ texto: string }>()[0].texto, "novo");
  assert.equal(readFileSync(join(DADOS, "data", "jarvis.json"), "utf8"), antigo, "o arquivo antigo fica intacto");

  writeFileSync(join(DADOS, "config", "voz.json"), JSON.stringify({ voz: "miro-high", velocidade: 1.2, palavraAtivacao: "Jarvis" }));
  assert.equal(migrarVoz(), true);
  const c = lerConfigVoz() as Record<string, unknown>;
  assert.deepEqual([c.voz, c.velocidade, c.palavraAtivacao], ["super-3", 1.2, "Fuseco"]);
  salvarConfigVoz({ voz: "faber-medium" });
  assert.equal(migrarVoz(), false);
  assert.equal(lerConfigVoz().voz, "faber-medium", "a escolha feita depois fica");
  // Quem estava na Rafael desde a 1.1 passa uma vez; voltar a ela depois é escolha.
  writeFileSync(join(DADOS, "config", "voz.json"), JSON.stringify({ voz: "canora-rafael", fuseco: true }));
  assert.deepEqual([migrarVoz(), lerConfigVoz().voz], [true, "super-3"]);
  salvarConfigVoz({ voz: "canora-rafael" });
  assert.deepEqual([migrarVoz(), lerConfigVoz().voz], [false, "canora-rafael"]);
});
