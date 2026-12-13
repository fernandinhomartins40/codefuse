import assert from "node:assert/strict";
import { test } from "node:test";
import { normalizarFala, pedacosParaFalar, porExtenso } from "./normalizar.js";

test("números por extenso", () => {
  assert.equal(porExtenso(0), "zero");
  assert.equal(porExtenso(21), "vinte e um");
  assert.equal(porExtenso(100), "cem");
  assert.equal(porExtenso(101), "cento e um");
  assert.equal(porExtenso(1000), "mil");
  assert.equal(porExtenso(1100), "mil e cem");
  assert.equal(porExtenso(1234), "mil duzentos e trinta e quatro");
  assert.equal(porExtenso(2026), "dois mil e vinte e seis");
  assert.equal(porExtenso(2_000_000), "dois milhões");
  assert.equal(porExtenso(2, "f"), "duas");
  assert.equal(porExtenso(200, "f"), "duzentas");
});

test("concordância com a palavra seguinte", () => {
  assert.equal(normalizarFala("Faltam 2 telas e 1 projeto."), "Faltam duas telas e um projeto.");
  assert.equal(normalizarFala("Tentei 2 vezes"), "Tentei duas vezes");
});

test("dinheiro, horas, datas, porcentagem, ordinais e decimais", () => {
  assert.equal(normalizarFala("Custa R$ 5,50."), "Custa cinco reais e cinquenta centavos.");
  assert.equal(normalizarFala("R$1.200"), "mil e duzentos reais");
  assert.equal(normalizarFala("R$ 1,00"), "um real");
  assert.equal(normalizarFala("Sai às 14h35."), "Sai às catorze horas e trinta e cinco minutos.");
  assert.equal(normalizarFala("Reunião 9:05"), "Reunião nove horas e cinco minutos");
  assert.equal(normalizarFala("às 1h"), "às uma hora");
  assert.equal(normalizarFala("Em 13/12/2026."), "Em treze de dezembro de dois mil e vinte e seis.");
  assert.equal(normalizarFala("1/3"), "primeiro de março");
  assert.equal(normalizarFala("Subiu 12%."), "Subiu doze por cento.");
  assert.equal(normalizarFala("O 2º lugar e a 1ª vez"), "O segundo lugar e a primeira vez");
  assert.equal(normalizarFala("Versão 1,5"), "Versão um vírgula cinco");
});

test("siglas soletradas e pronúncias conhecidas", () => {
  assert.equal(normalizarFala("A API caiu."), "A á pê i caiu.");
  assert.equal(normalizarFala("Abri 3 PRs"), "Abri três pê érres");
  assert.equal(normalizarFala("Tudo OK com o JSON"), "Tudo okei com o jêisson");
  assert.equal(normalizarFala("O Claude terminou"), "O Clóde terminou");
  assert.equal(normalizarFala("Oi, eu sou o Fuseco."), "Oi, eu sou o Fuseco.");
});

test("frase longa vira pedaços nas vírgulas; frase curta fica inteira", () => {
  assert.deepEqual(pedacosParaFalar("Oi, tudo bem?"), ["Oi, tudo bem?"]);
  assert.deepEqual(pedacosParaFalar("O Claude terminou a tela de boas-vindas, o Codex está gerando a imagem e o deploy sai depois."), [
    "O Claude terminou a tela de boas-vindas,",
    "o Codex está gerando a imagem e o deploy sai depois.",
  ]);
  assert.deepEqual(pedacosParaFalar("Primeiro ponto importante aqui, ok."), ["Primeiro ponto importante aqui, ok."]);
});
