import { test } from "node:test";
import assert from "node:assert/strict";
import { criarFerramentas, type SessaoFerramentas } from "./ferramentas.js";

function sessaoFalsa(id: string, ocupado = false, provedores = ["claude"]) {
  const chamadas: string[] = [];
  const s = {
    projeto: { id, nome: id, pasta: "", prioridade: 1, agentes: provedores.map((provedor) => ({ provedor, perfil: "p" })) },
    ocupado,
    agente: (p?: string) => (p === "codex" ? { ocupado: true } : { ocupado }),
    resumo: () => ({ id }) as ReturnType<SessaoFerramentas["resumo"]>,
    enviar: async (t: string, p?: string) => void chamadas.push(`enviar:${t}${p ? `:${p}` : ""}`),
    responderPermissao: (pid: string, permitir: boolean) => (chamadas.push(`permissao:${pid}:${permitir}`), pid === "p1"),
    parar: (p?: string) => void chamadas.push(`parar${p ? `:${p}` : ""}`),
  };
  return { s: s as unknown as SessaoFerramentas, chamadas };
}

test("com dois agentes: sem dizer qual dá erro para perguntar; com agente vai para ele; adicionarAgente usa a gestão", () => {
  const loja = sessaoFalsa("loja", false, ["claude", "codex"]);
  const liberados: string[] = [];
  const pedidos: unknown[] = [];
  const f = criarFerramentas({
    sessoes: new Map([["loja", loja.s]]),
    perfis: () => [],
    liberar: (id, p) => void liberados.push(`${id}:${p}`),
    gestao: () => ({ criarProjeto: () => ({}) as never, adicionarAgente: (id, novo) => (pedidos.push([id, novo]), { id }) as never }),
  });
  assert.throws(() => f.enviarMensagem("loja", "oi"), /tem mais de um agente \(Claude, Codex\)\. Pergunte qual/);
  f.enviarMensagem("loja", "oi", "codex");
  assert.throws(() => f.enviarMensagem("loja", "oi", "antigravity"), /não tem o Antigravity/);
  f.parar("loja", "codex");
  f.parar("loja", "claude"); // parado: nada a fazer
  f.liberar("loja", "codex");
  f.liberar("loja");
  assert.deepEqual(loja.chamadas, ["enviar:oi:codex", "parar:codex"]);
  assert.deepEqual(liberados, ["loja:codex", "loja:undefined"]);
  f.adicionarAgente("loja", "antigravity", "agy-a");
  assert.deepEqual(pedidos, [["loja", { provedor: "antigravity", perfil: "agy-a" }]]);
});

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
