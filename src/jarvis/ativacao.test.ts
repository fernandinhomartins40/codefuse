import { test } from "node:test";
import assert from "node:assert/strict";
import { detectarAtivacao, ehDespedida } from "./ativacao.js";

test("aceita as grafias que o Parakeet devolve para \"Jarvis\" no começo da frase", () => {
  const casos: [string, string][] = [
    ["Jarvis, como está o financeiro?", "como está o financeiro?"],
    ["jarvis como está o financeiro", "como está o financeiro"],
    ["Jarvis.", ""],
    ["Jarvi, roda os testes.", "roda os testes."],
    ["Djarvis, roda os testes.", "roda os testes."],
    ["Jarves, roda os testes.", "roda os testes."],
    ["Járvis, roda os testes.", "roda os testes."],
    ["Javis, como está o financeiro?", "como está o financeiro?"], // Piper faber
    ["Ei, Jairvis, roda os testes da loja.", "roda os testes da loja."], // Piper cadu
    ["Ok, Jervis, para tudo.", "para tudo."], // Piper faber
    ["Ei Jarvis, roda os testes", "roda os testes"],
    ["ok Jarvis, para tudo.", "para tudo."],
    ["Eis Jarvis, com a dos testes da loja.", "com a dos testes da loja."], // Piper miro
    ["Jar vis, e a loja?", "e a loja?"],
  ];
  for (const [texto, resto] of casos) assert.deepEqual(detectarAtivacao(texto), { resto }, texto);
});

test("não ativa com frases comuns nem com a palavra no meio", () => {
  for (const texto of [
    "Já vi isso.",
    "Já vi isso antes.",
    "Essa jaqueta é bonita.",
    "Vou regar o jardim amanhã.",
    "Jardim.",
    "Como está o financeiro?",
    "Jarbas chegou cedo hoje.",
    "Jarpas chegou cedo hoje.",
    "Já vai chegou cedo hoje.",
    "O Jarvis disse que terminou.",
    "Javier chegou.",
    "Jaqueta.",
    "",
    "   ",
  ]) {
    assert.equal(detectarAtivacao(texto), null, texto);
  }
});

test("palavra configurável", () => {
  assert.deepEqual(detectarAtivacao("Sexta-feira, abre a loja", "Sexta-feira"), { resto: "abre a loja" });
  assert.deepEqual(detectarAtivacao("Ok computador, abre a loja", "computador"), { resto: "abre a loja" });
  assert.equal(detectarAtivacao("Jarvis, abre a loja", "computador"), null);
  assert.equal(detectarAtivacao("Oi, tudo bem?", "Ok"), null);
});

test("despedidas encerram; pedidos com despedida junto não", () => {
  for (const t of ["Obrigado.", "obrigada, Jarvis", "Pode parar.", "Tchau!", "Tchau, Jarvis.", "Valeu", "É só isso."]) assert.ok(ehDespedida(t), t);
  for (const t of ["Obrigado, agora roda os testes.", "Para o financeiro.", "Como está a loja?"]) assert.ok(!ehDespedida(t), t);
});

test("Fuseco: grafias que a transcrição devolve ativam; palavras parecidas não", () => {
  for (const t of ["Fuseco.", "Fuzeco, abre a loja", "Fuseko", "Fusé co.", "Fuse eco", "Fuzego.", "No Fuseco, como estão os projetos?", "Eu fuseco, abre a loja"]) assert.ok(detectarAtivacao(t, "Fuseco"), t);
  for (const t of ["Fusca azul.", "O fusca azul.", "Francisco chegou.", "Foco no trabalho.", "O Zeco abre o financeiro.", "O Zeca saiu.", "O Fuseco disse isso.", "Fazer o quê?", "Fica aqui."]) {
    assert.equal(detectarAtivacao(t, "Fuseco"), null, t);
  }
});

test("Fuseco como a transcrição já ouviu na voz do dono", () => {
  for (const t of ["Zé Cun, me conta aí", "The Zekoon, me conta aí", "Fuzé co me conta aí", "Zeco, me conta aí", "Foséco me conta aí", "Fusé com me conta aí", "Fuse com me conta aí", "Fusei com me conta aí", "Fujeku, me conta aí", "Em fuseco, me conta aí"]) assert.equal(detectarAtivacao(t, "Fuseco")?.resto, "me conta aí", t);
  for (const t of ["Se conseguir, me avisa", "Cinco horas", "Se com isso der certo", "Zé, vem cá", "Você viu o jogo?", "Eu sei como faz", "Sei, com certeza", "Fuse Aprova está pronto", "Fuse à prova, abre", "Em casa eu vejo"]) assert.equal(detectarAtivacao(t, "Fuseco"), null, t);
  assert.equal(detectarAtivacao("Fuzé.", "Fuseco")?.resto, ""); // a fala inteira é o chamado
});
