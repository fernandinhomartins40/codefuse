import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { corrigirNomes, criarCorretor } from "./corrigir.js";
import { criarConsumo } from "./consumo.js";
import { criarCredito, custo } from "./credito.js";

const NOMES = ["Fuse Aprova", "Kondify", "VeloMail", "App financeiro", "fuse-control", "rapidinho-entrega", "x", "provas"];

test("nomes: o que soa como um projeto vira o nome certo, e o resto fica como está", () => {
  const casos: [string, string][] = [
    ["arruma o login do fuse à prova.", "arruma o login do Fuse Aprova."],
    ["no Fusia Prova, muda a cor", "no Fuse Aprova, muda a cor"],
    ["abre o Condifai", "abre o Kondify"],
    ["o Vello Meil parou?", "o VeloMail parou?"],
    ["olha o fuse control", "olha o fuse-control"],
    // Não mexe no que não é nome.
    ["a prova de matemática está pronta", "a prova de matemática está pronta"],
    ["usa a fonte do site", "usa a fonte do site"],
    ["confirma a entrega rapidinho", "confirma a entrega rapidinho"],
    ["troca o fuse, a prova fica para depois", "troca o fuse, a prova fica para depois"],
    ["", ""],
  ];
  for (const [dito, certo] of casos) assert.equal(corrigirNomes(dito, NOMES), certo);
});

test("fala longa passa pela IA com os nomes e as falas anteriores; curta, demora, falha ou resposta estranha não mudam nada", async () => {
  const pedidos: [string, string][] = [];
  let resposta = "Quero que a tela de login do Fuse Aprova tenha um botão azul.";
  const c = criarCorretor({ nomes: () => NOMES, pensar: () => async (s, u) => (pedidos.push([s, u]), resposta) });
  assert.equal(await c.tudo("abre o fuse à prova"), "abre o Fuse Aprova");
  assert.equal(pedidos.length, 0, "comando curto não gasta IA");
  const longa = "quero que a tela de loguim do fuse à prova tenha um botam azul";
  assert.equal(await c.tudo(longa), resposta);
  assert.match(pedidos[0][0], /Fuse Aprova/);
  assert.match(pedidos[0][1], /- abre o Fuse Aprova[\s\S]*Corrija:\nquero que a tela de loguim do Fuse Aprova/);
  resposta = "Claro! " + "Aqui está uma explicação enorme sobre botões. ".repeat(6);
  assert.equal(await c.tudo(longa), "quero que a tela de loguim do Fuse Aprova tenha um botam azul");
  const falha = criarCorretor({ nomes: () => NOMES, pensar: () => async () => Promise.reject(new Error("402")) });
  assert.match(await falha.tudo(longa), /Fuse Aprova tenha um botam/);
});

test("gasto pelos tokens, dobro no pico, somado por dia; saldo lido da conta e aviso de pouco crédito", async () => {
  const uso = { prompt_tokens: 1_000_000, prompt_cache_hit_tokens: 500_000, completion_tokens: 100_000 };
  assert.equal(custo(uso, new Date("2026-12-13T15:00:00Z")).toFixed(4), "0.1365"); // domingo
  assert.equal(custo(uso, new Date("2026-12-14T07:00:00Z")).toFixed(4), "0.2730"); // segunda, pico
  assert.equal(custo(undefined), 0);
  let agora = new Date(2026, 11, 13);
  const arquivo = join(mkdtempSync(join(tmpdir(), "credito-")), "c.json");
  const consumo = criarConsumo(arquivo, () => agora);
  consumo.somar(0.02);
  agora = new Date(2026, 11, 14);
  consumo.somar(0.01);
  consumo.registrar();
  assert.deepEqual([consumo.gasto(1), Number(criarConsumo(arquivo, () => agora).gasto(30).toFixed(2))], [0.01, 0.03]);
  let pedidos = 0;
  const buscar = (async (url: string) => (pedidos++, assert.match(url, /^https:\/\/api\.deepseek\.com\/user\/balance$/), new Response(JSON.stringify({ balance_infos: [{ currency: "CNY", total_balance: "0" }, { currency: "USD", total_balance: "0.42" }] })))) as unknown as typeof fetch;
  let avisos = 0;
  const credito = criarCredito({ chave: () => "k", consumo: () => consumo, aoMudar: () => avisos++, fetch: buscar });
  await credito.atualizar();
  await credito.atualizar(); // no máximo uma leitura por minuto
  assert.deepEqual([pedidos, avisos], [1, 1]);
  assert.deepEqual(credito.estado(), { saldo: 0.42, moeda: "USD", pouco: true, hoje: 0.01, mes: credito.estado().mes, chamadasHoje: 1 });
});
