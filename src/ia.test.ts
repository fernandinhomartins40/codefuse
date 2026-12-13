import { test } from "node:test";
import assert from "node:assert/strict";
import { iaDoCofre } from "./ia.js";

test("DeepSeek é o padrão; a Fusai só entra sem chave do DeepSeek", () => {
  const sim = () => "chave-de-teste";
  const nao = () => undefined;
  assert.match(iaDoCofre(sim, sim)!.url, /deepseek/);
  assert.match(iaDoCofre(sim, nao)!.url, /deepseek/);
  assert.match(iaDoCofre(nao, sim)!.url, /fusai/);
  assert.equal(iaDoCofre(nao, nao), undefined);
});
