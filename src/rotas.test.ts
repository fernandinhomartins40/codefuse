import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AddressInfo } from "node:net";
import express from "express";
import type { Motor, OpcoesTurno, Provedor, RespostaPermissao } from "./motores/contrato.js";
import type { Perfil, Projeto } from "./config.js";
import type { PerfilResumo, ProjetoResumo } from "./tipos.js";

const DADOS = mkdtempSync(join(tmpdir(), "painel-rotas-"));
process.env.PAINEL_DADOS = DADOS;
const { registrarRotas } = await import("./rotas.js");
const { criarGestao } = await import("./gestao.js");
const { ProjetoSessoes } = await import("./sessoes.js");

/** Motor falso: registra os turnos; com "permissão" no texto pede permissão antes de terminar. */
function motorFalso(provedor: Provedor) {
  const turnos: OpcoesTurno[] = [];
  const respostas: RespostaPermissao[] = [];
  const m: Motor = {
    provedor,
    async executarTurno(op) {
      turnos.push(op);
      if (op.texto.includes("permissão")) respostas.push(await op.eventos.pedirPermissao({ ferramenta: "shell", resumo: "ls", podeSempre: false }, op.sinal));
      return { ok: true, resumo: "Feito." };
    },
    arquivoLogin: () => undefined,
    comandoLogin: (c) => ({ exe: `C:\\x\\${provedor}.exe`, args: ["login"], env: { PASTA: c.pasta } }),
    pastaPadrao: (id) => join(DADOS, "contas", `.${provedor}-${id}`),
  };
  return { m, turnos, respostas };
}

async function montar(o: { mapa?: import("./orquestra/contratos.js").Mapa } = {}) {
  const motores = { claude: motorFalso("claude"), codex: motorFalso("codex") } as Partial<Record<Provedor, ReturnType<typeof motorFalso>>>;
  const perfis: Perfil[] = [];
  const sessoes = new Map<string, InstanceType<typeof ProjetoSessoes>>();
  const motor = (p: Provedor) => motores[p]?.m;
  const gestao = criarGestao({
    perfis,
    sessoes,
    abrirSessao: (projeto: Projeto) => {
      const s = new ProjetoSessoes(projeto, { perfil: (id) => perfis.find((p) => p.id === id), motor });
      sessoes.set(projeto.id, s);
      return s;
    },
    motor,
    logado: () => null,
    resumoPerfis: (): PerfilResumo[] => perfis.map((p) => ({ id: p.id, nome: p.nome, provedor: p.provedor, pasta: p.pasta, logado: null })),
    transmitir: () => {},
    reavaliar: () => {},
  });
  const cofre: string[] = [];
  const app = express();
  app.use("/api", express.json());
  registrarRotas(app, {
    gestao,
    sessoes,
    persistir: () => {},
    reavaliar: () => {},
    liberar: () => {},
    cofre: { gravar: (id, _chave, p) => void cofre.push(`gravar:${id}:${p}`), apagar: (id, p) => (cofre.push(`apagar:${id}:${p}`), true) },
    mapa: o.mapa,
  });
  const servidor = app.listen(0, "127.0.0.1");
  await new Promise((r) => servidor.once("listening", r));
  const base = `http://127.0.0.1:${(servidor.address() as AddressInfo).port}`;
  const api = async (metodo: string, caminho: string, corpo?: unknown) => {
    const r = await fetch(base + caminho, { method: metodo, headers: { "Content-Type": "application/json" }, body: corpo === undefined ? undefined : JSON.stringify(corpo) });
    return { status: r.status, corpo: await r.json() };
  };
  return { api, motores, sessoes, cofre, fechar: () => new Promise((r) => servidor.close(r)) };
}

const tick = () => new Promise((r) => setTimeout(r, 20));

test("rotas novas e antigas: conta do Codex, projeto com Claude, agente Codex, mensagens, permissão, troca de conta", async () => {
  const { api, motores, sessoes, cofre, fechar } = await montar();
  try {
    const codex = await api("POST", "/api/perfis", { nome: "Codex A", provedor: "codex" });
    assert.equal(codex.status, 200);
    assert.equal(codex.corpo.provedor, "codex");
    assert.equal(codex.corpo.pasta, join(DADOS, "contas", ".codex-codex-a"));
    assert.equal(codex.corpo.logado, null);
    await api("POST", "/api/perfis", { nome: "Claude A", pasta: join(DADOS, "contas", "claude-a") });
    await api("POST", "/api/perfis", { nome: "Claude B", pasta: join(DADOS, "contas", "claude-b") });
    assert.equal((await api("POST", "/api/perfis", { nome: "X", provedor: "gemini" })).status, 400);

    const pasta = mkdtempSync(join(tmpdir(), "projeto-"));
    const criado = await api("POST", "/api/projetos", { nome: "Loja", pasta, perfil: "claude-a" });
    assert.equal(criado.status, 200);
    assert.deepEqual((criado.corpo as ProjetoResumo).agentes.map((a) => a.provedor), ["claude"]);

    assert.equal((await api("POST", "/api/projetos/loja/agentes", { provedor: "codex", perfil: "claude-a" })).status, 400);
    const dois = await api("POST", "/api/projetos/loja/agentes", { provedor: "codex", perfil: "codex-a" });
    assert.equal(dois.status, 200);
    assert.deepEqual((dois.corpo as ProjetoResumo).agentes.map((a) => [a.provedor, a.perfil, a.isolado]), [["claude", "claude-a", false], ["codex", "codex-a", false]]);
    assert.equal((await api("POST", "/api/projetos/loja/agentes", { provedor: "codex", perfil: "codex-a" })).status, 409);
    const salvo = JSON.parse(readFileSync(join(DADOS, "config", "projetos.json"), "utf8"));
    assert.equal(salvo[0].agentes.length, 2);

    // Mensagem: rota antiga vai para o principal; a nova, para o agente.
    assert.equal((await api("POST", "/api/projetos/loja/mensagem", { texto: "oi claude" })).status, 200);
    assert.equal((await api("POST", "/api/projetos/loja/agentes/codex/mensagem", { texto: "oi codex" })).status, 200);
    assert.equal((await api("POST", "/api/projetos/loja/agentes/codex/mensagem", { texto: " " })).status, 400);
    assert.equal((await api("POST", "/api/projetos/loja/agentes/antigravity/mensagem", { texto: "x" })).status, 404);
    assert.equal((await api("POST", "/api/projetos/loja/agentes/gemini/parar")).status, 404);
    await tick();
    assert.deepEqual(motores.claude!.turnos.map((t) => t.texto), ["oi claude"]);
    assert.deepEqual(motores.codex!.turnos.map((t) => [t.texto, t.conta.id]), [["oi codex", "codex-a"]]);

    // Permissão do Codex respondida pela rota antiga (o painel atual mostra os pedidos de todos os agentes).
    await api("POST", "/api/projetos/loja/agentes/codex/mensagem", { texto: "pede permissão" });
    await tick();
    const pedido = sessoes.get("loja")!.resumo().permissoes[0];
    assert.equal(sessoes.get("loja")!.resumo().status, "aguardando_permissao");
    assert.equal((await api("POST", `/api/projetos/loja/agentes/claude/permissao/${pedido.id}`, { permitir: true })).status, 404);
    assert.equal((await api("POST", `/api/projetos/loja/permissao/${pedido.id}`, { permitir: true })).status, 200);
    await tick();
    assert.deepEqual(motores.codex!.respostas, [{ permitir: true, sempre: false }]);

    // Troca de conta: só entre contas do mesmo provedor.
    assert.equal((await api("POST", "/api/projetos/loja/agentes/codex/perfil", { perfil: "claude-b" })).status, 400);
    const cruzada = await api("POST", "/api/projetos/loja/perfil", { perfil: "codex-a" });
    assert.equal(cruzada.status, 400);
    assert.match(cruzada.corpo.erro, /é do Codex; este agente é do Claude/);
    assert.equal((await api("POST", "/api/projetos/loja/perfil", { perfil: "claude-b" })).status, 200);
    assert.equal(sessoes.get("loja")!.principal.perfil.id, "claude-b");

    // Cobrança por agente, com a chave do formato do provedor e o cofre por (projeto, provedor).
    const errada = await api("POST", "/api/projetos/loja/agentes/codex/cobranca", { modo: "api", chave: "AIzaSyD-chave-do-gemini-123456789012345" });
    assert.equal(errada.status, 400);
    assert.match(errada.corpo.erro, /começa com sk-/);
    assert.equal((await api("POST", "/api/projetos/loja/agentes/codex/cobranca", { modo: "api", chave: "sk-proj-abcdefghijklmnopqrstuvwxyz" })).status, 200);
    assert.deepEqual(cofre, ["gravar:loja:codex"]);
    assert.equal(sessoes.get("loja")!.agente("codex")!.cobranca, "api");
    assert.equal(sessoes.get("loja")!.principal.cobranca, "assinatura");
    assert.equal(JSON.parse(readFileSync(join(DADOS, "config", "projetos.json"), "utf8"))[0].agentes[1].cobranca, "api");

    assert.equal((await api("POST", "/api/projetos/loja/agentes/codex/liberar")).status, 409);
    assert.equal((await api("POST", "/api/projetos/loja/agentes/codex/nova-conversa")).status, 200);
    assert.equal((await api("POST", "/api/projetos/loja/agentes/codex/juntar")).status, 400);
    assert.equal((await api("POST", "/api/projetos/loja/agentes/codex/descartar-copia")).status, 400);
    assert.match((await api("POST", "/api/perfis/codex-a/login?simular=1")).corpo.comando.script, /& 'C:\\x\\codex\.exe' login/);

    sessoes.get("loja")!.agente("codex")!.status = "trabalhando";
    assert.equal((await api("DELETE", "/api/projetos/loja/agentes/codex")).status, 409);
    sessoes.get("loja")!.agente("codex")!.status = "parado";
    const um = await api("DELETE", "/api/projetos/loja/agentes/codex");
    assert.equal(um.status, 200);
    assert.deepEqual((um.corpo as ProjetoResumo).agentes.map((a) => a.provedor), ["claude"]);
    assert.equal((await api("DELETE", "/api/projetos/loja/agentes/claude")).status, 400);
    assert.equal((await api("POST", "/api/projetos/nada/parar")).status, 404);
  } finally {
    await fechar();
  }
});

test("chave do orquestrador novo: desligada por padrão, push ligado junto com ela, salva no projetos.json", async () => {
  const { api, sessoes, fechar } = await montar();
  try {
    await api("POST", "/api/perfis", { nome: "Claude Orq", pasta: join(DADOS, "contas", "claude-orq") });
    const pasta = mkdtempSync(join(tmpdir(), "projeto-orq-"));
    assert.equal((await api("POST", "/api/projetos", { nome: "Feira", pasta, perfil: "claude-orq" })).status, 200);
    const caminho = "/api/projetos/feira/orquestrador";
    const salvo = () => JSON.parse(readFileSync(join(DADOS, "config", "projetos.json"), "utf8")).find((p: Projeto) => p.id === "feira");

    // Sem nada ligado: tudo como antes, e o push nunca vale sem o orquestrador novo.
    assert.deepEqual((await api("POST", caminho, {})).corpo, { orquestradorNovo: false, pushAutomatico: false });
    assert.equal(salvo().orquestradorNovo, undefined);
    assert.deepEqual((await api("POST", caminho, { pushAutomatico: true })).corpo, { orquestradorNovo: false, pushAutomatico: false });

    assert.deepEqual((await api("POST", caminho, { orquestradorNovo: true })).corpo, { orquestradorNovo: true, pushAutomatico: true });
    assert.deepEqual((await api("POST", caminho, { pushAutomatico: false })).corpo, { orquestradorNovo: true, pushAutomatico: false });
    assert.equal(salvo().orquestradorNovo, true);
    assert.equal(salvo().pushAutomatico, false);
    assert.equal(sessoes.get("feira")!.projeto.orquestradorNovo, true);

    assert.equal((await api("POST", caminho, { orquestradorNovo: "sim" })).status, 400);
    assert.equal((await api("POST", "/api/projetos/nada/orquestrador", { orquestradorNovo: true })).status, 404);
  } finally {
    await fechar();
  }
});

test("mapa do projeto: com o orquestrador novo desligado responde 409; ligado, lê", async () => {
  const { api, fechar } = await montar();
  try {
    await api("POST", "/api/perfis", { nome: "Claude Mapa", pasta: join(DADOS, "contas", "claude-mapa") });
    const pasta = mkdtempSync(join(tmpdir(), "projeto-mapa-"));
    assert.equal((await api("POST", "/api/projetos", { nome: "Padaria", pasta, perfil: "claude-mapa" })).status, 200);
    for (const metodo of ["GET", "POST"]) {
      const r = await api(metodo, "/api/projetos/padaria/mapa");
      assert.equal(r.status, 409);
      assert.match(r.corpo.erro, /orquestrador novo/);
    }
    assert.equal((await api("GET", "/api/projetos/nada/mapa")).status, 404);
    await api("POST", "/api/projetos/padaria/orquestrador", { orquestradorNovo: true });
    assert.deepEqual((await api("GET", "/api/projetos/padaria/mapa")).corpo, { mapa: null });
  } finally {
    await fechar();
  }
});

test("P9: mapa feito pela tela entra no gasto do projeto com o custo que o mapa devolve", async () => {
  const mapa = {
    ler: () => undefined,
    gerar: async () => ({ texto: "# Mapa do projeto", geradoEm: 1, custo: { tokens: 5000, usd: 0.12 } }),
    atualizar: async () => undefined,
  };
  const { api, fechar } = await montar({ mapa });
  try {
    await api("POST", "/api/perfis", { nome: "Claude Gasto", pasta: join(DADOS, "contas", "claude-gasto") });
    const pasta = mkdtempSync(join(tmpdir(), "projeto-gasto-"));
    assert.equal((await api("POST", "/api/projetos", { nome: "Confeitaria", pasta, perfil: "claude-gasto" })).status, 200);
    await api("POST", "/api/projetos/confeitaria/orquestrador", { orquestradorNovo: true });
    assert.equal((await api("POST", "/api/projetos/confeitaria/mapa")).status, 200);
    const g = (await api("GET", "/api/projetos/confeitaria/gasto")).corpo;
    assert.equal(g.total.usd, 0.12);
    assert.equal(g.total.tokens, 5000);
  } finally {
    await fechar();
  }
});
