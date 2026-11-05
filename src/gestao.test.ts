import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Perfil, Projeto } from "./config.js";
import type { EventoWs } from "./tipos.js";

// config.ts lê PAINEL_DADOS ao carregar: define antes do import (cada arquivo de teste roda no seu processo).
const DADOS = mkdtempSync(join(tmpdir(), "painel-gestao-"));
process.env.PAINEL_DADOS = DADOS;
const { criarGestao, ErroGestao, listarPastas } = await import("./gestao.js");
const { acharClaude, comandoLogin, scriptLogin } = await import("./gestao-login.js");
const { Sessao } = await import("./sessoes.js");
const { criarFerramentas } = await import("./jarvis/ferramentas.js");

const ler = (nome: string) => JSON.parse(readFileSync(join(DADOS, "config", nome), "utf8"));

function montar() {
  const perfis: Perfil[] = [];
  const sessoes = new Map<string, InstanceType<typeof Sessao>>();
  const eventos: EventoWs[] = [];
  const logins: string[] = [];
  const g = criarGestao({
    perfis,
    sessoes,
    abrirSessao: (projeto, perfil) => {
      const s = new Sessao(projeto, perfil, {});
      sessoes.set(projeto.id, s);
      return s;
    },
    resumoPerfis: () => perfis.map((p) => ({ id: p.id, nome: p.nome, logado: false })),
    transmitir: (e) => void eventos.push(e),
    reavaliar: () => {},
    abrirLogin: (p) => (logins.push(`abrir:${p.id}`), () => void logins.push(`cancelar:${p.id}`)),
  });
  return { g, perfis, sessoes, eventos, logins };
}

const status = (fn: () => unknown) => {
  try {
    fn();
  } catch (e) {
    if (e instanceof ErroGestao) return `${e.status} ${e.message}`;
    throw e;
  }
  return "ok";
};

test("criar, editar e remover projeto e conta, com as validações", () => {
  const { g, perfis, sessoes, eventos } = montar();
  const pasta = mkdtempSync(join(tmpdir(), "projeto-"));

  assert.match(status(() => g.criarProjeto({ nome: "Loja", pasta, perfil: "pessoal" })), /^400 Cadastre uma conta/);

  const conta = g.criarPerfil({ nome: "Pessoal", pasta: join(DADOS, "contas", "pessoal") });
  assert.deepEqual(conta, { id: "pessoal", nome: "Pessoal", logado: false });
  assert.ok(existsSync(join(DADOS, "contas", "pessoal")));
  assert.equal(ler("perfis.json")[0].id, "pessoal");
  assert.match(status(() => g.criarPerfil({ nome: "Outra", id: "pessoal" })), /^409 /);
  assert.match(status(() => g.criarPerfil({ nome: " " })), /^400 Informe o nome da conta/);
  assert.equal(eventos.at(-1)?.tipo, "perfis");

  assert.match(status(() => g.criarProjeto({ nome: "", pasta, perfil: "pessoal" })), /^400 Informe o nome/);
  assert.match(status(() => g.criarProjeto({ nome: "Loja", pasta: join(pasta, "nada"), perfil: "pessoal" })), /^400 A pasta não existe/);
  assert.match(status(() => g.criarProjeto({ nome: "Loja", pasta: "relativa", perfil: "pessoal" })), /^400 Use o caminho completo/);
  assert.match(status(() => g.criarProjeto({ nome: "Loja", pasta, perfil: "empresa" })), /^400 Conta desconhecida: empresa/);

  const p = g.criarProjeto({ nome: "Loja Virtual", pasta, perfil: "pessoal" });
  assert.equal(p.id, "loja-virtual");
  assert.equal(p.prioridade, 1);
  assert.equal(sessoes.get("loja-virtual")?.perfil, perfis[0]);
  assert.deepEqual(eventos.at(-1), { tipo: "projeto", projeto: sessoes.get("loja-virtual")!.resumo() });
  assert.equal((ler("projetos.json") as Projeto[])[0].pasta, pasta);
  assert.match(status(() => g.criarProjeto({ nome: "Outro", pasta, perfil: "pessoal" })), /^409 Essa pasta já é o projeto Loja Virtual/);
  const outra = mkdtempSync(join(tmpdir(), "projeto-"));
  assert.match(status(() => g.criarProjeto({ nome: "X", pasta: outra, perfil: "pessoal", id: "loja-virtual" })), /^409 Já existe um projeto/);
  assert.equal(g.criarProjeto({ nome: "Loja virtual", pasta: outra, perfil: "pessoal" }).id, "loja-virtual-2");

  assert.match(status(() => g.editarProjeto("loja-virtual", { perfil: "pessoal" })), /^400 Troque a conta pelo seletor/);
  assert.match(status(() => g.editarProjeto("nada", { nome: "x" })), /^404 /);
  const editado = g.editarProjeto("loja-virtual", { nome: "Loja", prioridade: 5 });
  assert.equal(editado.nome, "Loja");
  assert.equal((ler("projetos.json") as Projeto[]).find((x) => x.id === "loja-virtual")?.prioridade, 5);

  assert.match(status(() => g.removerPerfil("pessoal")), /^409 A conta está em uso por Loja, Loja virtual/);
  g.removerProjeto("loja-virtual");
  g.removerProjeto("loja-virtual-2");
  assert.equal(sessoes.size, 0);
  assert.deepEqual(ler("projetos.json"), []);
  assert.equal(eventos.at(-1)?.tipo, "estado");

  g.editarPerfil("pessoal", { nome: "Casa" });
  assert.equal(perfis[0].nome, "Casa");
  g.removerPerfil("pessoal");
  assert.deepEqual(ler("perfis.json"), []);
  assert.equal(perfis.length, 0);
});

test("remover ou editar projeto trabalhando dá 409", () => {
  const { g, sessoes } = montar();
  g.criarPerfil({ nome: "Ocupada", pasta: join(DADOS, "contas", "ocupada") });
  g.criarProjeto({ nome: "Ativo", pasta: mkdtempSync(join(tmpdir(), "projeto-")), perfil: "ocupada" });
  sessoes.get("ativo")!.status = "trabalhando";
  assert.match(status(() => g.removerProjeto("ativo")), /^409 Pare o projeto/);
  assert.match(status(() => g.editarProjeto("ativo", { nome: "x" })), /^409 /);
  assert.ok(sessoes.has("ativo"));
});

test("listarPastas mostra só subpastas visíveis, com o pai; vazio lista as unidades", () => {
  const dir = mkdtempSync(join(tmpdir(), "pastas-"));
  for (const n of ["b", "A", ".git", "$Recycle.Bin", "node_modules"]) mkdirSync(join(dir, n));
  writeFileSync(join(dir, "arquivo.txt"), "");
  const l = listarPastas(dir);
  assert.deepEqual(l.pastas, ["A", "b"]);
  assert.equal(l.caminho, dir);
  assert.equal(l.pai, join(dir, ".."));
  assert.match(status(() => listarPastas(join(dir, "nada"))), /^404 /);
  assert.match(status(() => listarPastas("relativo")), /^400 /);
  if (process.platform === "win32") {
    assert.ok(listarPastas("").unidades?.includes("C:\\"));
    assert.equal(listarPastas("C:").caminho, "C:\\");
    assert.equal(listarPastas("C:\\").pai, "");
  }
});

test("acharClaude: CLAUDE_EXECUTAVEL, depois PATH, depois o claude.exe do SDK", () => {
  const dir = mkdtempSync(join(tmpdir(), "exe-"));
  const proprio = join(dir, "meu-claude.exe");
  writeFileSync(proprio, "");
  writeFileSync(join(dir, "claude.cmd"), "");
  assert.equal(acharClaude({ CLAUDE_EXECUTAVEL: proprio, PATH: dir }), proprio);
  assert.equal(acharClaude({ CLAUDE_EXECUTAVEL: join(dir, "sumiu.exe"), PATH: dir }), join(dir, "claude.cmd"));
  if (process.platform === "win32") assert.match(acharClaude({ PATH: "" }) ?? "", /claude-agent-sdk-win32-x64[\\/]claude\.exe$/);
  assert.equal(acharClaude({ PATH: "" }, "pacote-que-nao-existe/package.json"), undefined);
});

test("comando de login: janela explícita, env limpo, CLAUDE_CONFIG_DIR da conta", () => {
  process.env.ANTHROPIC_API_KEY = "sk-ant-teste";
  const perfil = { id: "casa", nome: "Casa d'Ana", pasta: join(DADOS, "contas", "casa") };
  const c = comandoLogin(perfil, "C:\\x\\claude.exe");
  delete process.env.ANTHROPIC_API_KEY;
  assert.equal(c.env.CLAUDE_CONFIG_DIR, perfil.pasta);
  for (const v of ["ANTHROPIC_API_KEY", "ANTHROPIC_AUTH_TOKEN", "CLAUDE_CODE_OAUTH_TOKEN"]) assert.equal(c.env[v], undefined);
  assert.match(c.linha, /^\/d \/c start "codefuse" \/wait powershell\.exe -NoProfile -NoExit -EncodedCommand [A-Za-z0-9+/=]+$/);
  const codificado = c.linha.split(" ").at(-1)!;
  assert.equal(Buffer.from(codificado, "base64").toString("utf16le"), scriptLogin("Casa d'Ana", "C:\\x\\claude.exe"));
  assert.match(c.script, /WindowTitle = 'codefuse: entrar na conta Casa d''Ana'/);
  assert.match(c.script, /codefuse: entrar na conta Casa d''Ana\. O navegador vai abrir; entre com a conta Claude que deve ficar em Casa d''Ana\. Esta janela fecha sozinha quando terminar\./);
  assert.match(c.script, /& 'C:\\x\\claude\.exe' auth login --claudeai/);
});

test("login: simular só devolve o comando; abrir de novo cancela a janela anterior; cancelar", () => {
  const { g, logins } = montar();
  g.criarPerfil({ nome: "Login", pasta: join(DADOS, "contas", "login") });
  const r = g.login("login", true);
  assert.match(r.comando.script, /auth login/);
  assert.deepEqual(logins, []);
  g.login("login");
  g.login("login");
  assert.equal(g.cancelarLogin("login"), true);
  assert.equal(g.cancelarLogin("login"), false);
  assert.deepEqual(logins, ["abrir:login", "cancelar:login", "abrir:login", "cancelar:login"]);
  assert.match(status(() => g.login("nada")), /^404 /);
});

test("ferramenta criarProjeto usa a mesma gestão e devolve erro em texto", () => {
  const { g } = montar();
  g.criarPerfil({ nome: "Voz", pasta: join(DADOS, "contas", "voz") });
  const f = criarFerramentas({ sessoes: new Map(), perfis: () => [], liberar: () => {}, gestao: () => g });
  const pasta = mkdtempSync(join(tmpdir(), "projeto-"));
  const r = f.criarProjeto({ nome: "Pela voz", pasta, perfil: "voz" });
  assert.equal("erro" in r ? r.erro : r.id, "pela-voz");
  assert.deepEqual(f.criarProjeto({ nome: "Pela voz", pasta, perfil: "nada" }), { erro: "Conta desconhecida: nada. Contas: voz." });
  assert.deepEqual(criarFerramentas({ sessoes: new Map(), perfis: () => [], liberar: () => {}, gestao: () => undefined }).criarProjeto({ nome: "x", pasta, perfil: "voz" }), {
    erro: "A gestão de projetos não está disponível agora.",
  });
});
