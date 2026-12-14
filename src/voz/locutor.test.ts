import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { cosseno, criarLocutor, decidirLocutor, impressao, LIMIAR_PADRAO, limiarDaVoz } from "./locutor.js";

const pasta = mkdtempSync(join(tmpdir(), "codefuse-locutor-"));
after(() => rmSync(pasta, { recursive: true, force: true }));

test("decisão com vetores falsos: mesma direção aceita, outra rejeita, limiar ajusta", () => {
  const dono = impressao([[1, 0, 0.1], [0.9, 0.1, 0]]);
  assert.ok(decidirLocutor([2, 0.1, 0.1], dono).aceitar, "mais alto, mesma voz");
  const outra = decidirLocutor([0.2, 1, 0.3], dono);
  assert.ok(!outra.aceitar && outra.similaridade! < LIMIAR_PADRAO);
  assert.ok(decidirLocutor([0.2, 1, 0.3], dono, 0.1).aceitar, "limiar frouxo");
  assert.deepEqual(decidirLocutor([0, 1, 0], null), { aceitar: true, similaridade: null }, "sem voz ensinada aceita tudo");
  assert.equal(Math.round(cosseno([1, 0], [0, 1]) * 100), 0);
});

test("preferências do locutor ficam no arquivo; sem voz ensinada a verificação fica desligada", () => {
  const arquivo = join(pasta, "locutor.json");
  const l = criarLocutor({ pastaModelos: pasta, arquivo });
  assert.deepEqual(l.estado(), { modelo: { estado: "ausente", progresso: 0 }, ensinado: false, ativo: false, limiar: LIMIAR_PADRAO, limiarEfetivo: LIMIAR_PADRAO, ultimas: [] });
  l.ajustar({ limiar: 0.6, ativo: true });
  assert.equal(l.estado().ativo, false, "nada ensinado ainda");
  assert.equal(JSON.parse(readFileSync(arquivo, "utf8")).limiar, 0.6);
  assert.throws(() => l.ajustar({ limiar: 5 }), /limiar/);
  assert.throws(() => l.ensinar([new Float32Array(100)]), /curta/);
  assert.ok(l.aceitar(new Float32Array(16000)), "desligado aceita tudo");
});

test("limiar que vale: desce até a voz do dono no microfone de todo dia, nunca abaixo de 0,3 nem acima do escolhido", () => {
  assert.equal(limiarDaVoz(0.6), 0.6); // sem medidas
  assert.equal(limiarDaVoz(0.6, [0.5, 0.52]), 0.6); // poucas
  assert.equal(limiarDaVoz(0.6, [0.48, 0.5, 0.55, 0.62, 0.7]), 0.45);
  assert.equal(limiarDaVoz(0.6, [0.2, 0.25, 0.3, 0.31]), 0.3);
  assert.equal(limiarDaVoz(0.5, [0.8, 0.85, 0.9]), 0.5);
});
