// Portão: lint, tipos, testes e build rodados pelo próprio Fuseco, fora da IA, com limite de tempo por etapa (contrato
// em contratos.ts). Só roda o que veio do mapa do projeto ou dos scripts dele; nunca instala nada.
//
// Formato lido em .fuseco/mapa.md (o agente do mapa escreve assim):
//
//   ## Comandos
//   - lint: `pnpm run lint`
//   - tipos: `pnpm run typecheck`
//   - testes: `pnpm test`
//   - build: `pnpm run build`
//
// Aceita "#" a "###" no título, "-" ou "*" no item, nome em negrito, ":" ou "—" depois do nome e os sinônimos
// typecheck/tipagem/types (tipos), teste/test/tests (testes). Item sem comando entre crases é ignorado. A seção vai
// até o próximo título. Se ela tiver ao menos um comando, vale só ela; senão o portão detecta pelo projeto.
import { spawn } from "node:child_process";
import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import type { ComandoPortao, EtapaPortao, ModoPortao, Portao, ResultadoPortao } from "./contratos.js";

export const LIMITE_PADRAO_MS = 15 * 60_000;
const ORDEM = ["lint", "tipos", "testes", "build"] as const;
type NomeEtapa = (typeof ORDEM)[number];
const SINONIMOS: Record<string, NomeEtapa> = {
  lint: "lint",
  tipos: "tipos", tipo: "tipos", tipagem: "tipos", typecheck: "tipos", types: "tipos",
  testes: "testes", teste: "testes", test: "testes", tests: "testes",
  build: "build",
};
const SCRIPTS: Record<NomeEtapa, string[]> = {
  lint: ["lint"],
  tipos: ["typecheck", "type-check", "check", "tsc"],
  testes: ["test"],
  build: ["build"],
};
const MAX_GUARDADO = 128 * 1024; // por ponta (começo e fim) da saída de cada etapa

const modoDe = (nome: string): ModoPortao => (nome === "build" ? "completo" : "rapido");
const ordenar = (c: ComandoPortao[]) => c.sort((a, b) => ORDEM.indexOf(a.nome as NomeEtapa) - ORDEM.indexOf(b.nome as NomeEtapa));

function lerTexto(arquivo: string): string | undefined {
  try {
    return readFileSync(arquivo, "utf8");
  } catch {
    return undefined;
  }
}

function lerJson(arquivo: string): any {
  try {
    return JSON.parse(lerTexto(arquivo) ?? "");
  } catch {
    return undefined;
  }
}

/** Comandos da seção "Comandos" do mapa; vazio se não houver seção ou comando. */
export function comandosDoMapa(texto: string): ComandoPortao[] {
  const linhas = texto.split(/\r?\n/);
  const inicio = linhas.findIndex((l) => /^#{1,3}\s*comandos\b/i.test(l.trim()));
  if (inicio < 0) return [];
  const achados = new Map<NomeEtapa, string>();
  for (const l of linhas.slice(inicio + 1)) {
    if (/^#{1,3}\s/.test(l.trim())) break;
    const m = /^\s*[-*]\s*\**\s*([\p{L}-]+)\s*\**\s*[:—–-]\s*`([^`]+)`/u.exec(l);
    const nome = m && SINONIMOS[m[1].normalize("NFD").replace(/\p{M}/gu, "").toLowerCase()];
    if (nome && !achados.has(nome) && m[2].trim()) achados.set(nome, m[2].trim());
  }
  return ordenar([...achados].map(([nome, comando]) => ({ nome, comando, modo: modoDe(nome) })));
}

/** Pastas dos pacotes do pnpm-workspace.yaml. shortcut: só entende "pasta/*" e caminhos exatos; globs com ** ficam de fora. */
function pacotesPnpm(pasta: string): string[] {
  const yaml = lerTexto(join(pasta, "pnpm-workspace.yaml"));
  if (!yaml) return [];
  const saida: string[] = [];
  for (const m of yaml.matchAll(/^\s*-\s*["']?([^"'\s#]+)["']?/gm)) {
    const padrao = m[1];
    if (padrao.startsWith("!") || padrao.includes("**")) continue;
    if (padrao.endsWith("/*")) {
      const base = join(pasta, padrao.slice(0, -2));
      try {
        for (const d of readdirSync(base, { withFileTypes: true })) if (d.isDirectory()) saida.push(join(base, d.name));
      } catch {}
    } else saida.push(join(pasta, padrao));
  }
  return saida;
}

function comandosNode(pasta: string): ComandoPortao[] {
  const raiz = lerJson(join(pasta, "package.json"));
  if (!raiz) return [];
  const gerente = existsSync(join(pasta, "pnpm-lock.yaml")) ? "pnpm" : existsSync(join(pasta, "yarn.lock")) ? "yarn" : "npm";
  const pacotes = gerente === "pnpm" ? pacotesPnpm(pasta).map((p) => lerJson(join(p, "package.json"))?.scripts ?? {}) : [];
  const saida: ComandoPortao[] = [];
  for (const nome of ORDEM) {
    const naRaiz = SCRIPTS[nome].find((s) => typeof raiz.scripts?.[s] === "string");
    if (naRaiz) {
      saida.push({ nome, comando: `${gerente} run ${naRaiz}`, modo: modoDe(nome) });
      continue;
    }
    // monorepo pnpm sem o script na raiz: roda em cada pacote que o tem
    const noPacote = SCRIPTS[nome].find((s) => pacotes.some((p) => typeof p[s] === "string"));
    if (noPacote) saida.push({ nome, comando: `pnpm -r --if-present run ${noPacote}`, modo: modoDe(nome) });
  }
  return saida;
}

function comandosPython(pasta: string): ComandoPortao[] {
  const py = lerTexto(join(pasta, "pyproject.toml")) ?? "";
  const temPytest = /pytest/.test(py) || existsSync(join(pasta, "pytest.ini")) || existsSync(join(pasta, "conftest.py"));
  const saida: ComandoPortao[] = [];
  if (/\[tool\.ruff/.test(py)) saida.push({ nome: "lint", comando: "python -m ruff check .", modo: "rapido" });
  if (/\[tool\.mypy/.test(py)) saida.push({ nome: "tipos", comando: "python -m mypy .", modo: "rapido" });
  if (temPytest) saida.push({ nome: "testes", comando: "python -m pytest -q", modo: "rapido" });
  return saida;
}

/** pastaDoMapa: onde está o .fuseco/mapa.md (a pasta principal do projeto; a cópia da IA não tem o .fuseco). */
async function comandos(pasta: string, pastaDoMapa: string = pasta): Promise<ComandoPortao[]> {
  const doMapa = comandosDoMapa(lerTexto(join(pastaDoMapa, ".fuseco", "mapa.md")) ?? "");
  if (doMapa.length) return doMapa;
  const node = comandosNode(pasta);
  const nomes = new Set(node.map((c) => c.nome));
  return ordenar([...node, ...comandosPython(pasta).filter((c) => !nomes.has(c.nome))]);
}

const semCor = (s: string) => s.replace(/\x1b\[[0-9;?]*[ -/]*[@-~]/g, "");

/** A linha mais útil para dizer por que a etapa falhou (tsc, eslint, vitest/jest/node:test, pytest; senão a 1ª com "error"). */
export function primeiroErro(saida: string): string | undefined {
  const linhas = semCor(saida).split(/\r?\n/).map((l) => l.trimEnd());
  const achar = (re: RegExp) => linhas.findIndex((l) => re.test(l));
  let i = achar(/error TS\d+:/); // tsc
  if (i >= 0) return linhas[i].trim();
  i = achar(/^\s+\d+:\d+\s+error\s/); // eslint: arquivo numa linha, erros indentados abaixo
  if (i >= 0) {
    const arquivo = linhas.slice(0, i).reverse().find((l) => l && !/^\s/.test(l));
    return `${arquivo ? arquivo + " " : ""}${linhas[i].trim()}`;
  }
  i = achar(/^(FAILED|ERROR)\s+\S+::/); // pytest, resumo
  if (i >= 0) return linhas[i].trim();
  i = achar(/^E\s{2,}\S/); // pytest, detalhe
  if (i >= 0) return linhas[i].slice(1).trim();
  // vitest/jest/node:test: o nome do teste e a primeira mensagem de erro depois dele
  i = achar(/^\s*(FAIL\s|●\s|not ok \d|✖\s|×\s)/);
  if (i >= 0) {
    const msg = linhas.slice(i + 1).find((l) => /\b(\w*Error|ERR_\w+)\b[:\s]|expected|esperado/i.test(l));
    return msg ? `${linhas[i].trim()}: ${msg.trim()}` : linhas[i].trim();
  }
  i = achar(/\b(\w*Error|ERR!|ERR_\w+)\b|\berro\b|\berror\b|\bfailed\b/i);
  return i >= 0 ? linhas[i].trim() : undefined;
}

/** Mata o processo e todos os filhos. Windows: taskkill /T /F na árvore; outros: o grupo inteiro (spawn detached). */
function matarArvore(pid: number) {
  if (process.platform === "win32") spawn("taskkill", ["/pid", String(pid), "/T", "/F"], { windowsHide: true, stdio: "ignore" }).on("error", () => {});
  else {
    try {
      process.kill(-pid, "SIGKILL");
    } catch {}
  }
}

function rodarEtapa(pasta: string, c: ComandoPortao, limiteMs: number): Promise<EtapaPortao> {
  const inicio = Date.now();
  return new Promise((resolve) => {
    let comeco = "";
    let fim = "";
    let estourou = false;
    let pronto = false;
    let folga: NodeJS.Timeout | undefined;
    const guardar = (b: Buffer) => {
      const s = b.toString("utf8");
      if (comeco.length < MAX_GUARDADO) comeco += s.slice(0, MAX_GUARDADO - comeco.length);
      else fim = (fim + s).slice(-MAX_GUARDADO);
    };
    // npm_* do Fuseco (rodando via npm) faria o npm do projeto usar a pasta do Fuseco (npm_config_local_prefix)
    const herdado = Object.entries(process.env).filter(([k]) => !/^npm_/i.test(k) && k !== "NODE_TEST_CONTEXT");
    const env = { ...Object.fromEntries(herdado), CI: "1", FORCE_COLOR: "0", NO_COLOR: "1" };
    const proc = spawn(c.comando, { cwd: pasta, env, shell: true, windowsHide: true, stdio: ["ignore", "pipe", "pipe"], detached: process.platform !== "win32" });
    const terminar = (codigo: number | null, falhaSpawn?: string) => {
      if (pronto) return;
      pronto = true;
      clearTimeout(relogio);
      clearTimeout(folga);
      const texto = semCor(comeco + (fim ? "\n…\n" + fim : ""));
      const saida = texto.split(/\r?\n/).slice(-60).join("\n").trim();
      const ok = !estourou && !falhaSpawn && codigo === 0;
      const erro = ok
        ? undefined
        : estourou
          ? `${c.nome}: passou do limite de ${Math.round(limiteMs / 1000)} s e foi encerrado (o comando e os filhos)`
          : (falhaSpawn ?? primeiroErro(texto) ?? `${c.nome}: saiu com código ${codigo}`);
      resolve({ nome: c.nome, ok, ms: Date.now() - inicio, ...(erro ? { erro } : {}), ...(saida ? { saida } : {}) });
    };
    const relogio = setTimeout(() => {
      estourou = true;
      if (proc.pid) matarArvore(proc.pid);
      folga = setTimeout(() => terminar(null), 10_000); // se algum neto segurar a saída aberta, não espera para sempre
    }, limiteMs);
    proc.stdout.on("data", guardar);
    proc.stderr.on("data", guardar);
    proc.on("error", (e) => terminar(null, `${c.nome}: não deu para rodar "${c.comando}": ${e.message}`));
    proc.on("close", (codigo) => terminar(codigo));
  });
}

/** Projeto Node com dependências declaradas e sem node_modules: nada roda direito, avisa logo. */
function faltaInstalar(pasta: string): boolean {
  const pkg = lerJson(join(pasta, "package.json"));
  const temDeps = pkg && Object.keys({ ...pkg.dependencies, ...pkg.devDependencies }).length > 0;
  return !!temDeps && !existsSync(join(pasta, "node_modules"));
}

/**
 * Cópia isolada do Fuseco (git worktree: ".git" é arquivo) nasce sem node_modules: instala pelo lockfile, só nela.
 * A pasta do dono nunca é instalada. shortcut: só na raiz da cópia; projeto em subpasta de monorepo segue pedindo a instalação.
 */
function instalarNaCopia(pasta: string): ComandoPortao | undefined {
  try {
    if (!statSync(join(pasta, ".git")).isFile()) return undefined;
  } catch {
    return undefined;
  }
  if (existsSync(join(pasta, "pnpm-lock.yaml"))) return { nome: "instalar", comando: "pnpm install --frozen-lockfile", modo: "rapido" };
  if (existsSync(join(pasta, "yarn.lock"))) return { nome: "instalar", comando: "yarn install --frozen-lockfile", modo: "rapido" };
  if (existsSync(join(pasta, "package-lock.json"))) return { nome: "instalar", comando: "npm ci", modo: "rapido" };
  return undefined;
}

async function rodar(pasta: string, modo: ModoPortao, limiteMs: number = LIMITE_PADRAO_MS, pastaDoMapa?: string): Promise<ResultadoPortao> {
  const lista = (await comandos(pasta, pastaDoMapa)).filter((c) => modo === "completo" || c.modo === "rapido");
  const etapas: EtapaPortao[] = [];
  const limite = limiteMs > 0 ? limiteMs : LIMITE_PADRAO_MS;
  if (lista.length && faltaInstalar(pasta)) {
    const instalar = instalarNaCopia(pasta);
    const e = instalar && (await rodarEtapa(pasta, instalar, limite));
    etapas.push(e || { nome: lista[0].nome, ok: false, ms: 0, erro: "Falta node_modules: rode a instalação das dependências do projeto antes do portão" });
    if (!e || !e.ok) return { etapas, quando: Date.now() };
  }
  for (const c of lista) {
    const e = await rodarEtapa(pasta, c, limite);
    etapas.push(e);
    if (!e.ok) break;
  }
  return { etapas, quando: Date.now() };
}

export const portao: Portao = { comandos, rodar };
