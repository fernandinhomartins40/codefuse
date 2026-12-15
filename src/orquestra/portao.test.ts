import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { comandosDoMapa, portao, primeiroErro } from "./portao.js";

function projeto(arquivos: Record<string, string>): string {
  const dir = mkdtempSync(join(tmpdir(), "portao-"));
  for (const [nome, conteudo] of Object.entries(arquivos)) {
    mkdirSync(join(dir, nome, ".."), { recursive: true });
    writeFileSync(join(dir, nome), conteudo);
  }
  return dir;
}
const pkg = (scripts: Record<string, string>, extra = {}) => JSON.stringify({ name: "falso", scripts, ...extra });
const vivo = (pid: number) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

test("detecta npm e pnpm pelos scripts, na ordem lint, tipos, testes, build", async () => {
  const scripts = { build: "x", test: "x", typecheck: "x", lint: "x", dev: "x" };
  const npm = await portao.comandos(projeto({ "package.json": pkg(scripts) }));
  assert.deepEqual(npm, [
    { nome: "lint", comando: "npm run lint", modo: "rapido" },
    { nome: "tipos", comando: "npm run typecheck", modo: "rapido" },
    { nome: "testes", comando: "npm run test", modo: "rapido" },
    { nome: "build", comando: "npm run build", modo: "completo" },
  ]);
  const pnpm = await portao.comandos(projeto({ "package.json": pkg({ check: "x", test: "x" }), "pnpm-lock.yaml": "" }));
  assert.deepEqual(pnpm.map((c) => c.comando), ["pnpm run check", "pnpm run test"]);
  const yarn = await portao.comandos(projeto({ "package.json": pkg({ test: "x" }), "yarn.lock": "" }));
  assert.deepEqual(yarn.map((c) => c.comando), ["yarn run test"]);
});

test("monorepo pnpm sem script na raiz roda com -r; Python pelo pyproject", async () => {
  const mono = projeto({
    "package.json": pkg({ build: "x" }),
    "pnpm-lock.yaml": "",
    "pnpm-workspace.yaml": "packages:\n  - 'apps/*'\n",
    "apps/web/package.json": pkg({ test: "vitest run", lint: "eslint ." }),
  });
  assert.deepEqual((await portao.comandos(mono)).map((c) => c.comando), ["pnpm -r --if-present run lint", "pnpm -r --if-present run test", "pnpm run build"]);
  const py = projeto({ "pyproject.toml": "[tool.ruff]\n[tool.pytest.ini_options]\n" });
  assert.deepEqual((await portao.comandos(py)).map((c) => c.comando), ["python -m ruff check .", "python -m pytest -q"]);
  assert.deepEqual(await portao.comandos(projeto({ "leia.txt": "" })), []);
});

test("mapa .fuseco/mapa.md manda nos comandos e aceita variações simples", async () => {
  const mapa = [
    "# Mapa",
    "## Comandos",
    "- testes: `pnpm test`",
    "* **Tipos** — `pnpm run typecheck`",
    "- lint: `pnpm lint`",
    "- build: `pnpm build`",
    "- deploy: `rm -rf /`",
    "- dev: sem comando",
    "## Pastas",
    "- testes: `outro`",
  ].join("\n");
  const dir = projeto({ ".fuseco/mapa.md": mapa, "package.json": pkg({ test: "x" }) });
  assert.deepEqual(await portao.comandos(dir), [
    { nome: "lint", comando: "pnpm lint", modo: "rapido" },
    { nome: "tipos", comando: "pnpm run typecheck", modo: "rapido" },
    { nome: "testes", comando: "pnpm test", modo: "rapido" },
    { nome: "build", comando: "pnpm build", modo: "completo" },
  ]);
  assert.deepEqual(comandosDoMapa("# Mapa\n## Pastas\n- src"), []);
});

test("P5: na cópia (sem .fuseco), os Comandos vêm do mapa da pasta principal do projeto", async () => {
  const principal = projeto({ ".fuseco/mapa.md": "# Mapa\n## Comandos\n- testes: `node -e \"process.exit(0)\"`", "package.json": pkg({ test: "x" }) });
  const copia = projeto({ "package.json": pkg({ test: "x" }) });
  assert.deepEqual(await portao.comandos(copia), [{ nome: "testes", comando: "npm run test", modo: "rapido" }]); // sem a pasta do mapa: detecta
  assert.deepEqual(await portao.comandos(copia, principal), [{ nome: "testes", comando: 'node -e "process.exit(0)"', modo: "rapido" }]);
  const r = await portao.rodar(copia, "rapido", 30_000, principal);
  assert.deepEqual(r.etapas.map((e) => [e.nome, e.ok]), [["testes", true]]);
});

test("rápido pula o build; falha para na etapa e devolve o erro exato", async () => {
  const dir = projeto({
    "package.json": pkg({ lint: "node ok.js", test: "node falha.js", build: "node ok.js" }),
    "ok.js": "console.log('tudo certo')",
    "falha.js": "console.log('rodando');console.error('Error: conta errada em soma.ts:42');process.exit(1)",
  });
  const r = await portao.rodar(dir, "rapido", 60_000);
  assert.deepEqual(r.etapas.map((e) => [e.nome, e.ok]), [["lint", true], ["testes", false]]);
  assert.equal(r.etapas[1].erro, "Error: conta errada em soma.ts:42");
  assert.match(r.etapas[1].saida ?? "", /rodando/);
  const verde = await portao.rodar(projeto({ "package.json": pkg({ test: "node -e \"process.exit(0)\"", build: "node -e \"process.exit(0)\"" }) }), "completo", 60_000);
  assert.deepEqual(verde.etapas.map((e) => [e.nome, e.ok]), [["testes", true], ["build", true]]);
});

test("sem node_modules com dependências: falha pedindo a instalação, sem rodar nada", async () => {
  const dir = projeto({ "package.json": pkg({ test: "node -e \"require('fs').writeFileSync('rodou','')\"" }, { devDependencies: { vitest: "1" } }) });
  const r = await portao.rodar(dir, "rapido", 60_000);
  assert.equal(r.etapas.length, 1);
  assert.equal(r.etapas[0].ok, false);
  assert.match(r.etapas[0].erro ?? "", /rode a instalação/);
});

test("comando travado é morto no limite junto com os filhos", async () => {
  const dir = projeto({
    ".fuseco/mapa.md": "## Comandos\n- testes: `node trava.js`\n", // cmd.exe -> node trava.js -> node filho
    "trava.js": [
      "const { spawn } = require('child_process');",
      "const f = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore' });",
      "require('fs').writeFileSync('pids', process.pid + ' ' + f.pid);",
      "console.log('esperando para sempre');",
      "setInterval(() => {}, 1000);",
    ].join("\n"),
  });
  const r = await portao.rodar(dir, "rapido", 3000);
  assert.equal(r.etapas[0].ok, false);
  assert.match(r.etapas[0].erro ?? "", /limite/);
  assert.ok(r.etapas[0].ms < 30_000, `demorou ${r.etapas[0].ms} ms`);
  const pids = readFileSync(join(dir, "pids"), "utf8").split(" ").map(Number);
  for (let i = 0; i < 20 && pids.some(vivo); i++) await new Promise((ok) => setTimeout(ok, 250));
  assert.deepEqual(pids.filter(vivo), [], "processo ou filho ainda vivo");
});

test("primeiroErro reconhece tsc, eslint, vitest, node:test e pytest", () => {
  assert.equal(primeiroErro("> tsc\nsrc/a.ts(3,5): error TS2322: Type 'x' is not assignable.\n"), "src/a.ts(3,5): error TS2322: Type 'x' is not assignable.");
  assert.equal(primeiroErro("\nC:\\p\\src\\a.ts\n  3:5  error  'x' is unused  no-unused-vars\n"), "C:\\p\\src\\a.ts 3:5  error  'x' is unused  no-unused-vars");
  assert.equal(primeiroErro(" FAIL  src/a.test.ts > soma\nAssertionError: expected 2 to be 3\n"), "FAIL  src/a.test.ts > soma: AssertionError: expected 2 to be 3");
  assert.equal(primeiroErro("✖ soma (1ms)\n  AssertionError [ERR_ASSERTION]: Expected values\n"), "✖ soma (1ms): AssertionError [ERR_ASSERTION]: Expected values");
  assert.equal(primeiroErro("tests/t.py F\nE       assert 1 == 2\nFAILED tests/t.py::test_a - assert 1 == 2\n"), "FAILED tests/t.py::test_a - assert 1 == 2");
  assert.equal(primeiroErro("\x1b[31mtudo certo\x1b[0m"), undefined);
});

test("cópia isolada (.git arquivo) sem node_modules instala pelo lockfile; a pasta do dono nunca é instalada", async () => {
  const { execFileSync } = await import("node:child_process");
  const { existsSync, rmSync } = await import("node:fs");
  const base = mkdtempSync(join(tmpdir(), "portao-copia-"));
  const dep = join(base, "dep");
  mkdirSync(dep);
  writeFileSync(join(dep, "package.json"), JSON.stringify({ name: "dep", version: "1.0.0", main: "i.js" }));
  writeFileSync(join(dep, "i.js"), "module.exports = 42;");
  const dir = join(base, "copia");
  mkdirSync(dir);
  writeFileSync(join(dir, "package.json"), pkg({ test: "node -e \"process.exit(require('dep') === 42 ? 0 : 1)\"" }, { dependencies: { dep: "file:../dep" } }));
  execFileSync("npm", ["install", "--package-lock-only", "--offline", "--no-audit", "--no-fund"], { cwd: dir, shell: true, stdio: "ignore" });
  const dono = join(base, "dono");
  mkdirSync(join(dono, ".git"), { recursive: true });
  for (const f of ["package.json", "package-lock.json"]) writeFileSync(join(dono, f), readFileSync(join(dir, f)));
  writeFileSync(join(dir, ".git"), "gitdir: ../dono/.git/worktrees/copia\n"); // como o git worktree deixa

  const r = await portao.rodar(dir, "rapido", 120_000);
  assert.deepEqual(r.etapas.map((e) => [e.nome, e.ok]), [["instalar", true], ["testes", true]]);
  assert.ok(existsSync(join(dir, "node_modules")));

  const rd = await portao.rodar(dono, "rapido", 60_000);
  assert.equal(rd.etapas[0].ok, false);
  assert.match(rd.etapas[0].erro ?? "", /rode a instalação/);
  assert.ok(!existsSync(join(dono, "node_modules")));
  rmSync(base, { recursive: true, force: true });
});
