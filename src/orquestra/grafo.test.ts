import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { criarGrafo, pastaPrincipal, pythonServe, type Rodar } from "./grafo.js";
import { argsGrafo } from "../motores/codex.js";
import { gravarMcpAntigravity } from "../motores/antigravity.js";

const temp = () => mkdtempSync(join(tmpdir(), "grafo-"));
const PACOTE = Buffer.from("pacote falso");
const pacote = { tamanho: PACOTE.length, sha256: createHash("sha256").update(PACOTE).digest("hex") };
const baixar = async (_u: string, destino: string, avancar: (n: number) => void) => (writeFileSync(destino, PACOTE), avancar(PACOTE.length));

/** Python falso: responde versão e caminho; venv, pip e graphify só anotam (o update grava um graph.json). */
function pythonFalso(versao = "3.13.1") {
  const chamadas: { exe: string; args: string[]; env?: NodeJS.ProcessEnv }[] = [];
  const rodar: Rodar = async (exe, args, env) => {
    chamadas.push({ exe, args, env });
    if (exe === "py" || exe === "python") return args.at(-1)!.includes("version_info") ? `${versao}\n` : "C:\\py\\python.exe\n";
    if (args[0] === "update") writeFileSync(join(env!.GRAPHIFY_OUT!, "graph.json"), "{}");
    return "";
  };
  return { rodar, chamadas };
}

test("versões do Python que o Graphify aceita", () => {
  assert.deepEqual(["3.11.4", "3.11.5", "3.13.15", "3.14.0", "3.15.0", "2.7.18", "lixo"].map(pythonServe), [false, true, true, true, false, false, false]);
});

test("cópia isolada (git worktree) usa a pasta principal; repositório normal fica como está", () => {
  const raiz = temp();
  const principal = join(raiz, "loja");
  mkdirSync(join(principal, ".git", "worktrees", "loja-codex"), { recursive: true });
  const copia = join(raiz, ".codefuse-worktrees", "loja-codex");
  mkdirSync(join(copia, "web"), { recursive: true });
  writeFileSync(join(copia, ".git"), `gitdir: ${join(principal, ".git", "worktrees", "loja-codex")}\n`);
  assert.equal(pastaPrincipal(principal), principal);
  assert.equal(pastaPrincipal(copia), principal);
  assert.equal(pastaPrincipal(join(copia, "web")), join(principal, "web"));
});

test("prepara o Graphify conferindo o sha256, indexa fora do projeto sem chaves de IA e serve o MCP", async () => {
  const amb = join(temp(), "graphify");
  const indice = temp();
  const projeto = temp();
  const { rodar, chamadas } = pythonFalso();
  const antes = process.env.ANTHROPIC_API_KEY;
  process.env.ANTHROPIC_API_KEY = "segredo";
  try {
    const g = criarGrafo({ pastaAmbiente: amb, pastaIndice: indice, baixar, rodar, pacote });
    assert.equal(g.servidorMcp(projeto), undefined);
    assert.deepEqual(await Promise.all([g.indexar(projeto), g.indexar(projeto)]), [true, true]);

    const venv = chamadas.find((c) => c.args.includes("venv"))!;
    assert.deepEqual(venv, { exe: "C:\\py\\python.exe", args: ["-m", "venv", amb], env: undefined });
    const pip = chamadas.find((c) => c.args.includes("pip"))!;
    assert.equal(pip.exe, join(amb, "Scripts", "python.exe"));
    assert.match(pip.args.at(-1)!, /^graphifyy\[mcp\] @ file:\/\/\/.*graphifyy-0\.9\.130-py3-none-any\.whl$/);
    assert.ok(existsSync(join(amb, "pronto.txt")));
    assert.ok(!existsSync(join(amb, "graphifyy-0.9.130-py3-none-any.whl")));

    const updates = chamadas.filter((c) => c.args[0] === "update");
    assert.equal(updates.length, 1);
    assert.deepEqual(updates[0].args, ["update", projeto, "--force"]);
    assert.ok(updates[0].env!.GRAPHIFY_OUT!.startsWith(indice));
    assert.equal(updates[0].env!.ANTHROPIC_API_KEY, undefined);

    const mcp = g.servidorMcp(projeto)!;
    assert.equal(mcp.command, join(amb, "Scripts", "graphify-mcp.exe"));
    assert.deepEqual(mcp.args, [join(updates[0].env!.GRAPHIFY_OUT!, "graph.json")]);
  } finally {
    if (antes === undefined) delete process.env.ANTHROPIC_API_KEY;
    else process.env.ANTHROPIC_API_KEY = antes;
  }
});

test("sem Python: grafo desligado, sem lançar e sem tentar de novo a cada turno", async () => {
  const chamadas: string[] = [];
  const rodar: Rodar = async (exe) => {
    chamadas.push(exe);
    throw new Error("não existe");
  };
  const g = criarGrafo({ pastaAmbiente: join(temp(), "g"), pastaIndice: temp(), baixar, pacote, rodar });
  assert.equal(await g.indexar("C:\\proj"), false);
  assert.match(g.estado().erro ?? "", /Python 3\.11 a 3\.14 não encontrado/);
  const n = chamadas.length;
  assert.equal(await g.garantir(), false);
  assert.equal(chamadas.length, n);
  assert.equal(g.servidorMcp("C:\\proj"), undefined);
});

test("Python velho ou download que não confere: nada fica pela metade", async () => {
  const velho = criarGrafo({ pastaAmbiente: join(temp(), "g"), pastaIndice: temp(), baixar, pacote, rodar: pythonFalso("3.10.2").rodar });
  assert.equal(await velho.garantir(), false);

  const amb = join(temp(), "g");
  const errado = criarGrafo({ pastaAmbiente: amb, pastaIndice: temp(), baixar, pacote: { ...pacote, sha256: "0".repeat(64) }, rodar: pythonFalso().rodar });
  assert.equal(await errado.garantir(), false);
  assert.match(errado.estado().erro ?? "", /não confere/);
  assert.ok(!existsSync(amb));
});

test("Codex recebe o grafo por -c e o Antigravity no mcp_config.json da conta, sem perder os outros servidores", () => {
  const grafo = { command: "C:\\g\\Scripts\\graphify-mcp.exe", args: ["C:\\i\\loja-1\\graph.json"] };
  assert.deepEqual(argsGrafo(grafo), [
    "-c", 'mcp_servers.grafo.command="C:\\\\g\\\\Scripts\\\\graphify-mcp.exe"',
    "-c", 'mcp_servers.grafo.args=["C:\\\\i\\\\loja-1\\\\graph.json"]',
    "-c", "mcp_servers.grafo.startup_timeout_sec=60",
    "-c", 'mcp_servers.grafo.default_tools_approval_mode="approve"',
  ]);

  const conta = { id: "a", pasta: temp() };
  mkdirSync(join(conta.pasta, "config"));
  const arquivo = join(conta.pasta, "config", "mcp_config.json");
  writeFileSync(arquivo, JSON.stringify({ mcpServers: { outro: { command: "x" } } }));
  gravarMcpAntigravity(conta, undefined, grafo);
  assert.deepEqual(JSON.parse(readFileSync(arquivo, "utf8")).mcpServers, { outro: { command: "x" }, grafo: { ...grafo, env: {} } });
  gravarMcpAntigravity(conta);
  assert.deepEqual(JSON.parse(readFileSync(arquivo, "utf8")).mcpServers, { outro: { command: "x" } });
});
