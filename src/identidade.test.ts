import { test } from "node:test";
import assert from "node:assert/strict";
import { criarIdentidades, type Identidade } from "./identidade.js";
import type { Perfil } from "./config.js";

const p = (id: string, pasta = `C:\\c\\${id}`): Perfil => ({ id, nome: id, pasta, provedor: "claude" });

test("identidade: guarda e-mail e plano, avisa só quando muda e esquece a conta sem login", async () => {
  let resposta: Identidade | null = { email: "a@x.com", plano: "max" };
  let logado = true;
  let buscas = 0;
  let avisos = 0;
  const ids = criarIdentidades({
    buscar: async () => (buscas++, resposta),
    logado: () => logado,
    aoMudar: () => avisos++,
  });
  const a = p("a");
  await ids.atualizar(a);
  assert.deepEqual(ids.de(a), { email: "a@x.com", plano: "max" });
  assert.equal(avisos, 1);
  await ids.atualizar(a);
  assert.equal(avisos, 1, "igual: não avisa");
  assert.equal(ids.de(p("a", "C:\\outra")), undefined, "pasta nova: conta possivelmente outra");

  logado = false;
  await ids.atualizar(a);
  assert.equal(ids.de(a), undefined);
  assert.equal(buscas, 2, "sem login: nem roda o programa");
  assert.equal(avisos, 2);
});

test("identidade: falha mantém o que sabia; buscas simultâneas viram uma", async () => {
  let falhar = false;
  let buscas = 0;
  const ids = criarIdentidades({
    buscar: async () => {
      buscas++;
      if (falhar) throw new Error("timeout");
      return { email: "b@x.com" };
    },
    logado: () => true,
    aoMudar: () => {},
  });
  const b = p("b");
  await Promise.all([ids.atualizar(b), ids.atualizar(b)]);
  assert.equal(buscas, 1);
  falhar = true;
  await ids.atualizarTodos([b]);
  assert.deepEqual(ids.de(b), { email: "b@x.com", plano: undefined });
});

test("identidade: a IA dizendo que não há login fica guardado como semLogin", async () => {
  const ids = criarIdentidades({ buscar: async () => ({ semLogin: true }), logado: () => true, aoMudar: () => {} });
  const c = p("c");
  await ids.atualizar(c);
  assert.deepEqual(ids.de(c), { semLogin: true });
});
