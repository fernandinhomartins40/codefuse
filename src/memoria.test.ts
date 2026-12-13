import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { EntradaLinha } from "./tipos.js";

process.env.PAINEL_DADOS = mkdtempSync(join(tmpdir(), "memoria-dados-"));
const { apresentacao, criarMemoria } = await import("./memoria.js");
const espera = (ms: number) => new Promise((r) => setTimeout(r, ms));

function montar(resposta: object) {
  const pasta = mkdtempSync(join(tmpdir(), "memoria-"));
  writeFileSync(join(pasta, "package.json"), JSON.stringify({ name: "agenda", scripts: { dev: "x", test: "y" }, dependencies: { react: "1" } }));
  writeFileSync(join(pasta, "README.md"), "# Agenda\n<img src=x>Marca consultas. " + "z".repeat(5000));
  mkdirSync(join(pasta, "apps"));
  mkdirSync(join(pasta, "node_modules"));
  const linha: EntradaLinha[] = [];
  const p = { projeto: { id: "agenda", nome: "Agenda", pasta }, linha, ocupado: false };
  const pedidos: string[] = [];
  const estado = { resposta };
  const arquivo = join(pasta, "memoria.json");
  const nova = () => criarMemoria({ sessoes: new Map([["agenda", p]]) as never, pensar: () => async (_s, u) => (pedidos.push(u), JSON.stringify(estado.resposta)), arquivo, esperaMs: 5 });
  const falar = (autor: string, texto: string, detalhe = false) => linha.push({ n: linha.length + 1, autor, agente: "claude", tipo: autor === "voce" ? "voce" : "claude", texto, detalhe, quando: 0 } as EntradaLinha);
  return { m: nova(), nova, pasta, p, pedidos, estado, falar };
}

test("conhece o projeto uma vez, pela apresentação, sem ler o projeto inteiro", async () => {
  const { m, pasta, pedidos, nova } = montar({ sobre: "Agenda de consultas", fatos: ["Roda com npm run dev", "Roda com npm run dev"], termos: ["Agenda"] });
  const t = apresentacao(pasta);
  assert.match(t, /agenda[\s\S]*Comandos: dev, test[\s\S]*Usa: react[\s\S]*Marca consultas[\s\S]*apps\//);
  assert.ok(t.length < 2500 && !t.includes("node_modules") && !t.includes("<img"));
  await m.conhecer("agenda");
  await m.conhecer("agenda");
  assert.equal(pedidos.length, 1);
  assert.equal(m.cartao("agenda"), "Agenda de consultas\n- Roda com npm run dev");
  assert.equal(nova().sobre("agenda"), "Agenda de consultas", "fica guardado");
});

test("aprende só o que é novo, depois que o trabalho assenta; o que o dono mandou lembrar não some", async () => {
  const { m, pedidos, estado, falar, p } = montar({ sobre: "Agenda", fatos: ["a"], termos: [] });
  await m.conhecer("agenda");
  m.lembrar("agenda", "O deploy é só pela main");
  estado.resposta = { sobre: "Agenda", fatos: ["Login fica em apps/web"], termos: ["Asaas"] };
  falar("voce", "Arruma o login da agenda, sempre com testes");
  falar("claude", "Read apps/web/login.tsx", true);
  falar("claude", "Corrigi o login em apps/web/login.tsx");
  m.aoTerminar("agenda");
  m.aoTerminar("agenda"); // dois avisos seguidos: uma leitura
  await espera(40);
  assert.equal(pedidos.length, 2);
  assert.match(pedidos[1], /Memória anterior:[\s\S]*\[dono\] O deploy é só pela main[\s\S]*\[dono\] Arruma o login[\s\S]*\[claude\] Corrigi/);
  assert.ok(!pedidos[1].includes("Read apps"), "passos técnicos ficam de fora");
  assert.deepEqual(m.de("agenda").fatos, ["[dono] O deploy é só pela main", "Login fica em apps/web"]);
  assert.deepEqual(m.termos(), ["Asaas"]);
  m.aoTerminar("agenda");
  await espera(40);
  assert.equal(pedidos.length, 2, "nada novo: não gasta");
  falar("voce", "Agora muda a cor do botão principal");
  falar("claude", "Mudei a cor do botão para verde");
  p.ocupado = true;
  m.aoTerminar("agenda");
  await espera(40);
  assert.equal(pedidos.length, 2, "ainda trabalhando: espera");
});

test("resposta estragada ou vazia não apaga o que já sabia; o dono edita à mão", async () => {
  const { m, estado } = montar({ sobre: "Agenda", fatos: ["a", "b"], termos: [] });
  await m.conhecer("agenda");
  estado.resposta = {};
  await m.conhecer("agenda", true);
  assert.deepEqual(m.de("agenda").fatos, ["a", "b"]);
  assert.deepEqual(m.editar("agenda", { fatos: ["b", 3, ""] }).fatos, ["b", "3"]);
});
