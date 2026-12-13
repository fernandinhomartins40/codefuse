import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Perfil, Projeto } from "./config.js";
import type { EventoWs } from "./tipos.js";
import type { Motor, Provedor } from "./motores/contrato.js";

// config.ts lê PAINEL_DADOS ao carregar: define antes do import (cada arquivo de teste roda no seu processo).
const DADOS = mkdtempSync(join(tmpdir(), "painel-gestao-"));
process.env.PAINEL_DADOS = DADOS;
const { criarGestao, ErroGestao, listarPastas } = await import("./gestao.js");
const { acharClaude, comandoLogin, scriptLogin } = await import("./gestao-login.js");
const { ProjetoSessoes, MENSAGEM_RETOMADA } = await import("./sessoes.js");
const { motorClaude } = await import("./motores/claude.js");
const { criarFerramentas } = await import("./jarvis/ferramentas.js");

const ler = (nome: string) => JSON.parse(readFileSync(join(DADOS, "config", nome), "utf8"));

/** Motor falso do Codex: só o que a gestão usa (pasta padrão, login, cópia da conversa). */
const motorCodex: Motor = {
  provedor: "codex",
  executarTurno: async () => ({ ok: true }),
  arquivoLogin: () => undefined,
  comandoLogin: (c) => ({ exe: "C:\\x\\codex.exe", args: ["login"], env: { CODEX_HOME: c.pasta } }),
  copiarConversa: () => true,
  pastaPadrao: (id) => join(DADOS, "contas", `.codex-${id}`),
};
const motores: Partial<Record<Provedor, Motor>> = { claude: motorClaude, codex: motorCodex };

function montar() {
  const perfis: Perfil[] = [];
  const sessoes = new Map<string, InstanceType<typeof ProjetoSessoes>>();
  const eventos: EventoWs[] = [];
  const logins: string[] = [];
  const terminar: (() => void)[] = []; // o aoTerminar de cada janela aberta
  const chavesApagadas: string[] = []; // cofre falso: o teste não toca no Gerenciador de Credenciais
  const g = criarGestao({
    apagarChave: (id, provedor) => (chavesApagadas.push(`${id}:${provedor}`), true),
    perfis,
    sessoes,
    abrirSessao: (projeto) => {
      const s = new ProjetoSessoes(projeto, { perfil: (id) => perfis.find((p) => p.id === id), motor: (p) => motores[p] });
      sessoes.set(projeto.id, s);
      return s;
    },
    motor: (p) => motores[p],
    logado: () => false,
    resumoPerfis: () => perfis.map((p) => ({ id: p.id, nome: p.nome, provedor: p.provedor, pasta: p.pasta, logado: false })),
    transmitir: (e) => void eventos.push(e),
    reavaliar: () => {},
    abrirLogin: (p, _c, _aoLogar, aoTerminar) => (logins.push(`abrir:${p.id}`), terminar.push(aoTerminar), () => void logins.push(`cancelar:${p.id}`)),
  });
  return { g, perfis, sessoes, eventos, logins, terminar, chavesApagadas };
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
  assert.deepEqual(conta, { id: "pessoal", nome: "Pessoal", provedor: "claude", pasta: join(DADOS, "contas", "pessoal"), logado: false });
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
  assert.equal(sessoes.get("loja-virtual")?.principal.perfil, perfis[0]);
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
  sessoes.get("ativo")!.principal.status = "trabalhando";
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
  const exe = join(DADOS, "claude.exe");
  writeFileSync(exe, "");
  const perfil: Perfil = { id: "casa", nome: "Casa d'Ana", pasta: join(DADOS, "contas", "casa"), provedor: "claude" };
  process.env.CLAUDE_EXECUTAVEL = exe;
  const doMotor = motorClaude.comandoLogin(perfil); // claude.exe auth login --claudeai, env sem as 3 variáveis
  delete process.env.CLAUDE_EXECUTAVEL;
  assert.deepEqual([doMotor.exe, ...doMotor.args], [exe, "auth", "login", "--claudeai"]);
  const c = comandoLogin(perfil, { ...doMotor, exe: "C:\\x\\claude.exe" });
  delete process.env.ANTHROPIC_API_KEY;
  assert.equal(c.env.CLAUDE_CONFIG_DIR, perfil.pasta);
  for (const v of ["ANTHROPIC_API_KEY", "ANTHROPIC_AUTH_TOKEN", "CLAUDE_CODE_OAUTH_TOKEN"]) assert.equal(c.env[v], undefined);
  assert.equal(c.arquivo, "powershell.exe");
  assert.match(c.linha, /^-NoProfile -NonInteractive -EncodedCommand [A-Za-z0-9+/=]+$/);
  const externo = Buffer.from(c.linha.split(" ").at(-1)!, "base64").toString("utf16le");
  // a janela visível vem do Start-Process; `cmd /c start` com windowsHide deixava o login invisível
  // WaitForExit espera só a janela; -Wait esperaria também o navegador aberto pelo login
  const interno = externo.match(/^\$p = Start-Process powershell\.exe -PassThru -ArgumentList '-NoProfile','-NoExit','-EncodedCommand','([A-Za-z0-9+/=]+)'; \$p\.WaitForExit\(\)$/)![1];
  assert.equal(Buffer.from(interno, "base64").toString("utf16le"), scriptLogin("Casa d'Ana", "C:\\x\\claude.exe"));
  assert.match(c.script, /WindowTitle = 'codefuse: entrar na conta Casa d''Ana'/);
  assert.match(c.script, /codefuse: entrar na conta Casa d''Ana\. O navegador vai abrir; entre com a conta Claude que deve ficar em Casa d''Ana\. Esta janela fecha sozinha quando terminar\./);
  assert.match(c.script, /& 'C:\\x\\claude\.exe' auth login --claudeai/);
  // o PowerShell também fecha a string em ‘ ’ ‚ ‛: todas dobradas
  assert.match(scriptLogin("Casa d\u2019Ana \u2018\u201A\u201B", "x"), /WindowTitle = 'codefuse: entrar na conta Casa d\u2019\u2019Ana \u2018\u2018\u201A\u201A\u201B\u201B'/);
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

test("contas e agentes por provedor: conta do Codex, agente novo, troca só no mesmo provedor", async () => {
  const { g, sessoes, perfis } = montar();
  const claude = g.criarPerfil({ nome: "Claude A", pasta: join(DADOS, "contas", "claude-a") });
  const claudeB = g.criarPerfil({ nome: "Claude B", pasta: join(DADOS, "contas", "claude-b") });
  const codex = g.criarPerfil({ nome: "Codex A", provedor: "codex" });
  assert.equal(codex.provedor, "codex");
  assert.equal(codex.pasta, join(DADOS, "contas", ".codex-codex-a"), "pasta padrão vem do motor");
  assert.ok(existsSync(codex.pasta));
  assert.equal((ler("perfis.json") as Perfil[]).find((p) => p.id === "codex-a")?.provedor, "codex");
  assert.match(status(() => g.criarPerfil({ nome: "X", provedor: "antigravity" })), /^400 O Antigravity não está disponível/);
  assert.match(status(() => g.criarPerfil({ nome: "X", provedor: "gpt" as never })), /^400 IA desconhecida/);

  const pasta = mkdtempSync(join(tmpdir(), "projeto-"));
  assert.match(status(() => g.criarProjeto({ nome: "Duas", pasta, perfil: claude.id, provedor: "codex" })), /^400 A conta Claude A é do Claude, não do Codex/);
  const p = g.criarProjeto({ nome: "Duas", pasta, perfil: claude.id });
  assert.deepEqual(p.agentes.map((a) => a.provedor), ["claude"]);

  assert.match(status(() => g.adicionarAgente("duas", { provedor: "codex", perfil: claude.id })), /^400 A conta Claude A é do Claude/);
  assert.match(status(() => g.adicionarAgente("duas", { provedor: "claude", perfil: claudeB.id })), /^409 O Claude já está/);
  const r = g.adicionarAgente("duas", { provedor: "codex", perfil: codex.id, isolar: false });
  assert.deepEqual(r.agentes.map((a) => [a.provedor, a.perfil]), [["claude", "claude-a"], ["codex", "codex-a"]]);
  assert.deepEqual((ler("projetos.json") as Projeto[]).find((x) => x.id === "duas")?.agentes, [
    { provedor: "claude", perfil: "claude-a" },
    { provedor: "codex", perfil: "codex-a", isolar: false },
  ]);

  // Troca manual de conta: nunca entre provedores diferentes.
  assert.match(status(() => g.trocarConta("duas", "codex", claudeB.id)), /^400 A conta Claude B é do Claude; este agente é do Codex/);
  assert.match(status(() => g.trocarConta("duas", undefined, codex.id)), /^400 A conta Codex A é do Codex; este agente é do Claude/);
  g.trocarConta("duas", undefined, claudeB.id);
  assert.equal(sessoes.get("duas")!.principal.perfil.id, "claude-b");
  assert.equal((ler("projetos.json") as Projeto[]).find((x) => x.id === "duas")?.agentes[0].perfil, "claude-b");
  assert.equal(sessoes.get("duas")!.agente("codex")!.perfil.id, "codex-a", "o outro agente não muda");

  assert.match(status(() => g.removerPerfil("codex-a")), /^409 A conta está em uso por Duas/);
  sessoes.get("duas")!.agente("codex")!.status = "trabalhando";
  assert.match(status(() => g.removerAgente("duas", "codex")), /^409 Pare o agente/);
  sessoes.get("duas")!.agente("codex")!.status = "parado";
  g.removerAgente("duas", "codex");
  assert.match(status(() => g.removerAgente("duas", "claude")), /^400 O projeto precisa de pelo menos um agente/);
  assert.equal((ler("projetos.json") as Projeto[]).find((x) => x.id === "duas")?.agentes.length, 1);
  assert.equal(perfis.length, 3);
  await assert.rejects(g.juntar("duas", "claude"), /não tem cópia isolada/);
});

test("projetos.json e perfis.json antigos são lidos no formato novo", async () => {
  const { lerConfig } = await import("./config.js");
  writeFileSync(join(DADOS, "config", "perfis.json"), JSON.stringify([{ id: "velha", nome: "Velha", pasta: "C:\\x" }]));
  writeFileSync(
    join(DADOS, "config", "projetos.json"),
    JSON.stringify([{ id: "antigo", nome: "Antigo", pasta: "C:\\y", perfil: "velha", prioridade: 1, cobranca: "api" }]),
  );
  assert.deepEqual(lerConfig("perfis.json"), [{ id: "velha", nome: "Velha", pasta: "C:\\x", provedor: "claude" }]);
  assert.deepEqual(lerConfig("projetos.json"), [
    { id: "antigo", nome: "Antigo", pasta: "C:\\y", prioridade: 1, agentes: [{ provedor: "claude", perfil: "velha", cobranca: "api" }] },
  ]);
});

test("fim do login: avisa quando a janela fecha, não ao cancelar nem ao reabrir", () => {
  const { g, eventos, terminar } = montar();
  g.criarPerfil({ nome: "Janela", pasta: join(DADOS, "contas", "janela") });
  const fins = () => eventos.filter((e) => e.tipo === "login");

  g.login("janela");
  terminar.at(-1)!();
  assert.deepEqual(fins(), [{ tipo: "login", perfil: "janela", fim: true }]);
  assert.equal(g.cancelarLogin("janela"), false, "a janela já fechou");

  g.login("janela");
  const primeira = terminar.at(-1)!;
  g.login("janela"); // reabrir cancela a anterior
  primeira();
  assert.equal(fins().length, 1);

  const atual = terminar.at(-1)!;
  g.cancelarLogin("janela");
  atual();
  assert.equal(fins().length, 1);
});

test("R2-04: nome de conta repetido no mesmo provedor é recusado (sem diferenciar maiúsculas); em outro provedor, aceito", () => {
  const { g } = montar();
  g.criarPerfil({ nome: "Repetida", pasta: join(DADOS, "contas", "repetida") });
  assert.equal(status(() => g.criarPerfil({ nome: "repetida", pasta: join(DADOS, "contas", "repetida-2") })), "409 Já existe a conta Repetida do Claude.");
  assert.equal(g.criarPerfil({ nome: "Repetida", provedor: "codex" }).provedor, "codex");
  g.criarPerfil({ nome: "Outra repetida", pasta: join(DADOS, "contas", "outra-repetida") });
  assert.equal(status(() => g.editarPerfil("outra-repetida", { nome: "REPETIDA" })), "409 Já existe a conta Repetida do Claude.");
  assert.equal(status(() => g.editarPerfil("repetida", { nome: "Repetida" })), "ok", "o próprio nome não conta");
});

test("R4-06: remover o projeto esquece as chaves de API dele no cofre, de todos os provedores", () => {
  const { g, chavesApagadas } = montar();
  g.criarPerfil({ nome: "Cofre", pasta: join(DADOS, "contas", "cofre") });
  g.criarProjeto({ nome: "Com chave", pasta: mkdtempSync(join(tmpdir(), "projeto-")), perfil: "cofre" });
  g.removerProjeto("com-chave");
  assert.deepEqual(chavesApagadas, ["com-chave:claude", "com-chave:codex", "com-chave:antigravity"]);
});

test("R5-11: perfis.json com BOM (Bloco de Notas, PowerShell 5.1) é lido", async () => {
  const { lerConfig } = await import("./config.js");
  const arquivo = join(DADOS, "config", "perfis.json");
  const antes = readFileSync(arquivo, "utf8");
  try {
    writeFileSync(arquivo, String.fromCharCode(0xfeff) + antes);
    assert.deepEqual(lerConfig("perfis.json"), JSON.parse(antes));
  } finally {
    writeFileSync(arquivo, antes);
  }
});

test("aviso de limite: Continuar em outra conta troca só com o clique e reenvia Continue de onde parou", async () => {
  const { g, sessoes } = montar();
  const x = g.criarPerfil({ nome: "Limite X", provedor: "codex" });
  const y = g.criarPerfil({ nome: "Limite Y", provedor: "codex" });
  const turnos: { texto: string; conta: string }[] = [];
  const original = motorCodex.executarTurno;
  motorCodex.executarTurno = async (op) => {
    turnos.push({ texto: op.texto, conta: op.conta.id });
    if (turnos.length > 1) return { ok: true, resumo: "Feito." };
    op.eventos.limite({ recusado: true, usoPercentual: 100, renovaEm: Date.now() + 3_600_000 });
    return { ok: false, erro: "limite", limiteAtingido: true };
  };
  try {
    g.criarProjeto({ nome: "Limitado", pasta: mkdtempSync(join(tmpdir(), "projeto-")), perfil: x.id, provedor: "codex" });
    const a = sessoes.get("limitado")!.principal;
    assert.match(status(() => g.continuarEm("limitado", "codex", y.id)), /^409 O agente não está pausado/);
    await a.enviar("faz o checkout");
    assert.equal(a.status, "pausado_limite");

    // Sem o clique, a conta não muda.
    await new Promise((r) => setImmediate(r));
    assert.equal(a.perfil.id, x.id);
    assert.equal(turnos.length, 1);

    assert.match(status(() => g.continuarEm("limitado", "codex", x.id)), /^400 Esta já é a conta atual/);
    g.continuarEm("limitado", "codex", y.id);
    await new Promise((r) => setImmediate(r));
    assert.deepEqual(turnos[1], { texto: MENSAGEM_RETOMADA, conta: y.id });
    assert.equal(a.perfil.id, y.id);
    assert.equal(a.status, "pronto");
    assert.equal((ler("projetos.json") as Projeto[]).find((p) => p.id === "limitado")?.agentes[0].perfil, y.id);
  } finally {
    motorCodex.executarTurno = original;
  }
});
