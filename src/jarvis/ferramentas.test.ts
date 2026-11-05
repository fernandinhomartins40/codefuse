import { test } from "node:test";
import assert from "node:assert/strict";
import { criarFerramentas, type SessaoFerramentas } from "./ferramentas.js";

function sessaoFalsa(id: string, ocupado = false) {
  const chamadas: string[] = [];
  const s = {
    projeto: { id, nome: id, pasta: "", perfil: "p", prioridade: 1 },
    ocupado,
    resumo: () => ({ id }) as ReturnType<SessaoFerramentas["resumo"]>,
    enviar: async (t: string) => void chamadas.push(`enviar:${t}`),
    responderPermissao: (pid: string, permitir: boolean) => (chamadas.push(`permissao:${pid}:${permitir}`), pid === "p1"),
    parar: () => void chamadas.push("parar"),
  };
  return { s: s as unknown as SessaoFerramentas, chamadas };
}

function montar() {
  const loja = sessaoFalsa("loja", true);
  const fin = sessaoFalsa("financeiro");
  const liberados: string[] = [];
  const f = criarFerramentas({
    sessoes: new Map([["loja", loja.s], ["financeiro", fin.s]]),
    perfis: () => [],
    liberar: (id) => void liberados.push(id),
  });
  return { f, loja, fin, liberados };
}

test("enviarMensagem vai para a sessão certa e recusa projeto desconhecido", () => {
  const { f, fin } = montar();
  f.enviarMensagem("financeiro", "  roda os testes ");
  assert.deepEqual(fin.chamadas, ["enviar:roda os testes"]);
  assert.throws(() => f.enviarMensagem("nada", "oi"), /Projeto desconhecido/);
  assert.throws(() => f.enviarMensagem("financeiro", " "), /vazia/);
});

test("responderPermissao repassa e avisa quando o pedido não existe", () => {
  const { f, loja } = montar();
  f.responderPermissao("loja", "p1", true);
  assert.deepEqual(loja.chamadas, ["permissao:p1:true"]);
  assert.throws(() => f.responderPermissao("loja", "p9", false), /não encontrado/);
});

test("parar só para projeto ocupado; liberar passa pelo servidor", () => {
  const { f, loja, fin, liberados } = montar();
  f.parar("loja");
  f.parar("financeiro");
  assert.deepEqual(loja.chamadas, ["parar"]);
  assert.deepEqual(fin.chamadas, []);
  f.liberar("financeiro");
  assert.deepEqual(liberados, ["financeiro"]);
  assert.equal(f.projetos().length, 2);
});
