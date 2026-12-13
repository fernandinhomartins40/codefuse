import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AddressInfo } from "node:net";
import express from "express";
import type { Motor, OpcoesTurno, Provedor, ResultadoTurno } from "./motores/contrato.js";
import type { Perfil, Projeto } from "./config.js";

const DADOS = mkdtempSync(join(tmpdir(), "painel-midia-"));
process.env.PAINEL_DADOS = DADOS;
const { ProjetoSessoes } = await import("./sessoes.js");
const { dentroDaPasta, gerarMidia, iaDeMidia, planejarDestino, ErroMidia } = await import("./midia.js");
const { registrarMcp } = await import("./mcp.js");
const { acessoMcp } = await import("./mcp-acesso.js");
const { gravarMcpAntigravity } = await import("./motores/antigravity.js");
const { argsMcp } = await import("./motores/codex.js");

const PNG = Buffer.from("89504e470d0a1a0a", "hex");

function cenario(midia?: Projeto["midia"]) {
  const pasta = mkdtempSync(join(tmpdir(), "proj-midia-"));
  const contas: Perfil[] = [
    { id: "c", nome: "Claude 1", pasta: mkdtempSync(join(tmpdir(), "conta-c-")), provedor: "claude" },
    { id: "x", nome: "Codex 1", pasta: mkdtempSync(join(tmpdir(), "conta-x-")), provedor: "codex" },
  ];
  const projeto: Projeto = { id: "loja", nome: "Loja", pasta, prioridade: 1, midia, agentes: [{ provedor: "claude", perfil: "c" }, { provedor: "codex", perfil: "x" }] };
  const turnos: { provedor: Provedor; op: OpcoesTurno }[] = [];
  /** Motor falso: o Codex "gera" em generated_images/<conversa>; os outros salvam no caminho pedido no texto. */
  const motor = (provedor: Provedor): Motor => ({
    provedor,
    executarTurno: async (op): Promise<ResultadoTurno> => {
      turnos.push({ provedor, op });
      op.eventos.sessao("conv1");
      if (provedor === "codex") {
        const d = join(op.conta.pasta, "generated_images", "conv1");
        mkdirSync(d, { recursive: true });
        writeFileSync(join(d, "ig_1.png"), Buffer.concat([PNG, Buffer.from(String(turnos.length))]));
      } else {
        const alvo = op.texto.split("\n").find((l) => /\.(mp4|png)$/.test(l))!;
        writeFileSync(alvo, "video");
      }
      return { ok: true, resumo: "ok" };
    },
    arquivoLogin: () => undefined,
    comandoLogin: () => ({ exe: "x", args: [], env: {} }),
    pastaPadrao: (id) => id,
  });
  const ps = new ProjetoSessoes(projeto, { perfil: (id) => contas.find((c) => c.id === id), motor });
  const logados = new Set(["c", "x"]);
  const ctx = (pedinte: Provedor = "claude") => ({
    projeto: ps,
    pedinte,
    motor,
    logado: (_p: Provedor, conta: { id: string }) => logados.has(conta.id),
    lerChave: () => undefined,
  });
  return { pasta, contas, ps, turnos, ctx, logados };
}

test("caminho: dentro do projeto passa; .., absoluto fora e fluxo alternativo não", () => {
  const raiz = mkdtempSync(join(tmpdir(), "raiz-"));
  assert.equal(dentroDaPasta(raiz, "assets/a.png"), join(raiz, "assets", "a.png"));
  assert.equal(dentroDaPasta(raiz, join(raiz, "x")), join(raiz, "x"));
  for (const ruim of ["../fora.png", "assets/../../fora", tmpdir(), "a.png:oculto", "C:\\Windows\\x.png"])
    assert.throws(() => dentroDaPasta(raiz, ruim), ErroMidia, ruim);
});

test("destino: pasta padrão assets, arquivo pedido e tipo errado", () => {
  const raiz = mkdtempSync(join(tmpdir(), "raiz-"));
  const d = planejarDestino(raiz, "imagem", "Logo azul!", undefined);
  assert.equal(d.pasta, join(raiz, "assets"));
  assert.match(d.base, /^logo-azul-\d{14}$/);
  assert.deepEqual(planejarDestino(raiz, "video", "x", "midia/intro.mp4"), { pasta: join(raiz, "midia"), base: "intro" });
  assert.throws(() => planejarDestino(raiz, "imagem", "x", "a.mp4"), /não é de imagem/);
});

test("padrão do projeto: imagem Codex e vídeo Claude; a configuração muda", () => {
  assert.equal(iaDeMidia({}, "imagem"), "codex");
  assert.equal(iaDeMidia({}, "video"), "claude");
  assert.equal(iaDeMidia({ midia: { imagem: "antigravity" } }, "imagem"), "antigravity");
});

test("gerar_imagem roda no Codex com a conta do projeto, copia para assets e entra na linha do tempo", async () => {
  const c = cenario();
  const arquivos = await gerarMidia({ tipo: "imagem", descricao: "gato laranja" }, c.ctx());
  assert.equal(c.turnos.length, 1);
  assert.equal(c.turnos[0].provedor, "codex");
  assert.equal(c.turnos[0].op.conta.id, "x"); // a conta do agente Codex do projeto, nunca outra
  assert.equal(c.turnos[0].op.sessaoId, undefined); // turno separado, fora da conversa do agente
  assert.equal(c.turnos[0].op.mcp, undefined); // sem MCP no turno de mídia: não chama a si mesmo
  assert.match(c.turnos[0].op.texto, /^\$imagegen gato laranja/);
  assert.equal(arquivos.length, 1);
  assert.ok(arquivos[0].startsWith(join(c.pasta, "assets", "gato-laranja-")));
  assert.ok(readFileSync(arquivos[0]).subarray(0, 8).equals(PNG));
  const e = c.ps.linha.at(-1)!;
  assert.equal(e.autor, "codex");
  assert.equal(e.agente, "codex");
  assert.equal(e.arquivo, arquivos[0]);
  assert.match(e.texto, /A imagem gerada: assets/);
});

test("gerar_video roda no Claude e o arquivo fica no destino pedido", async () => {
  const c = cenario();
  const [f] = await gerarMidia({ tipo: "video", descricao: "abertura", destino: "midia/intro.mp4", duracao: 5 }, c.ctx("codex"));
  assert.equal(c.turnos[0].provedor, "claude");
  assert.match(c.turnos[0].op.texto, /cerca de 5 segundos/);
  assert.equal(f, join(c.pasta, "midia", "intro.mp4"));
  assert.equal(c.ps.linha.at(-1)!.autor, "claude");
});

test("roteamento pela configuração do projeto: vídeo pelo Codex", async () => {
  const c = cenario({ video: "codex" });
  await assert.rejects(gerarMidia({ tipo: "video", descricao: "x" }, c.ctx()), /terminou sem gerar/); // o Codex falso só gera png
  assert.equal(c.turnos[0].provedor, "codex");
});

test("sem login, sem limite ou sem a IA no projeto: erro claro e nenhum turno", async () => {
  const c = cenario();
  c.logados.delete("x");
  await assert.rejects(gerarMidia({ tipo: "imagem", descricao: "x" }, c.ctx()), /A conta Codex 1 do Codex está sem login.*A imagem não foi gerada/);
  const d = cenario({ imagem: "antigravity" });
  await assert.rejects(gerarMidia({ tipo: "imagem", descricao: "x" }, d.ctx()), /O projeto não tem o Antigravity/);
  await assert.rejects(gerarMidia({ tipo: "video", descricao: "x", destino: "../fora" }, d.ctx()), /dentro da pasta do projeto/);
  assert.equal(c.turnos.length + d.turnos.length, 0);
});

test("limite recusado no turno de mídia: erro em português, sem trocar de conta", async () => {
  const c = cenario();
  const motor = (provedor: Provedor): Motor => ({
    provedor,
    executarTurno: async (op) => (op.eventos.limite({ recusado: true }), { ok: false, limiteAtingido: true, erro: "limite" }),
    arquivoLogin: () => undefined,
    comandoLogin: () => ({ exe: "x", args: [], env: {} }),
    pastaPadrao: (id) => id,
  });
  await assert.rejects(gerarMidia({ tipo: "imagem", descricao: "x" }, { ...c.ctx(), motor }), /atingiu o limite.*não foi gerada/);
});

test("MCP: chave por agente, initialize, tools/list, tools/call e rota da mídia", async () => {
  const c = cenario();
  const app = express();
  const servidor = app.listen(0, "127.0.0.1");
  await new Promise((r) => servidor.once("listening", r));
  const porta = (servidor.address() as AddressInfo).port;
  const sessoes = new Map([["loja", c.ps]]);
  registrarMcp(app, { sessoes, porta, contexto: { motor: c.ctx().motor, logado: c.ctx().logado, lerChave: () => undefined } });
  try {
    const acesso = acessoMcp("loja:claude")!;
    assert.equal(acesso.url, `http://127.0.0.1:${porta}/mcp`);
    assert.equal(acessoMcp("loja:claude")!.chave, acesso.chave);
    assert.notEqual(acessoMcp("loja:codex")!.chave, acesso.chave);
    const rpc = (corpo: object, chave = acesso.chave) =>
      fetch(acesso.url, { method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${chave}` }, body: JSON.stringify(corpo) });
    assert.equal((await rpc({ jsonrpc: "2.0", id: 1, method: "tools/list" }, "errada")).status, 401);
    const init = await (await rpc({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-06-18" } })).json();
    assert.equal(init.result.protocolVersion, "2025-06-18");
    assert.equal((await rpc({ jsonrpc: "2.0", method: "notifications/initialized" })).status, 202);
    const lista = await (await rpc({ jsonrpc: "2.0", id: 2, method: "tools/list" })).json();
    assert.deepEqual(lista.result.tools.map((t: { name: string }) => t.name), ["gerar_imagem", "gerar_video"]);
    const r = await (await rpc({ jsonrpc: "2.0", id: 3, method: "tools/call", params: { name: "gerar_imagem", arguments: { descricao: "sol" } } })).json();
    assert.equal(r.result.isError, undefined);
    const caminho = r.result.content[0].text.split("\n")[1];
    assert.ok(existsSync(caminho));
    const ruim = await (await rpc({ jsonrpc: "2.0", id: 4, method: "tools/call", params: { name: "gerar_imagem", arguments: { descricao: "" } } })).json();
    assert.equal(ruim.result.isError, true);
    assert.match(ruim.result.content[0].text, /Descreva/);

    const base = `http://127.0.0.1:${porta}/api/projetos/loja/midia?caminho=`;
    const img = await fetch(base + encodeURIComponent(caminho));
    assert.equal(img.status, 200);
    assert.match(img.headers.get("content-type") ?? "", /image\/png/);
    writeFileSync(join(c.pasta, "segredo.txt"), "x");
    assert.equal((await fetch(base + "segredo.txt")).status, 400);
    assert.equal((await fetch(base + encodeURIComponent("../fora.png"))).status, 404);
    assert.equal((await fetch(`http://127.0.0.1:${porta}/mcp`)).status, 405);
  } finally {
    servidor.close();
  }
});

test("Antigravity: mcp_config.json da conta ganha o codefuse sem perder os outros servidores", () => {
  const conta = { id: "g", pasta: mkdtempSync(join(tmpdir(), "conta-g-")) };
  const arquivo = join(conta.pasta, "config", "mcp_config.json");
  mkdirSync(join(conta.pasta, "config"));
  writeFileSync(arquivo, JSON.stringify({ mcpServers: { outro: { command: "x" } } }));
  gravarMcpAntigravity(conta, { url: "http://127.0.0.1:1/mcp", chave: "k" });
  assert.deepEqual(JSON.parse(readFileSync(arquivo, "utf8")).mcpServers, {
    outro: { command: "x" },
    codefuse: { serverUrl: "http://127.0.0.1:1/mcp", headers: { Authorization: "Bearer k" } },
  });
  gravarMcpAntigravity(conta);
  assert.deepEqual(JSON.parse(readFileSync(arquivo, "utf8")).mcpServers, { outro: { command: "x" } });
});

test("Codex: MCP por -c, com a chave só no ambiente", () => {
  const args = argsMcp({ url: "http://127.0.0.1:1/mcp", chave: "segredo" }).join(" ");
  assert.match(args, /mcp_servers\.codefuse\.url="http:\/\/127\.0\.0\.1:1\/mcp"/);
  assert.match(args, /bearer_token_env_var="CODEFUSE_MCP_CHAVE"/);
  assert.doesNotMatch(args, /segredo/);
});
