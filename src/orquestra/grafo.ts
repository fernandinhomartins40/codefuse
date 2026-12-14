// Grafo de código servido por MCP (contrato em contratos.ts): as IAs perguntam "onde está X" e "quem chama X" ao grafo
// em vez de abrir arquivos inteiros (~10x menos tokens, arXiv 2603.27277).
//
// Ferramenta escolhida: Graphify (github.com/Graphify-Labs/graphify, pacote graphifyy no PyPI), Apache 2.0, versão
// fixada 0.9.130 (13/12/2026). Lê o código com tree-sitter, sem IA e sem rede; sem telemetria (README: "No telemetry").
// Guarda só um registro local das consultas em ~/.cache/graphify-queries.log. Pacote de 2,2 MB, sha256 do PyPI conferido
// aqui; o ambiente Python com as dependências ocupa ~240 MB e leva ~3 min para instalar na primeira vez.
// Precisa de Python 3.11.5 a 3.14 no computador. Sem ele, garantir() dá false, o grafo fica desligado e as IAs trabalham
// como antes (nenhum turno espera por isto).
//
// Reprovado: codebase-memory-mcp (DeusData, MIT, 0.13.0, exe oficial para Windows de 50 MB, sem telemetria). Indexou
// uma vez em 8 s e depois travou em toda indexação neste Windows (o trabalhador fica parado na trava do projeto: bug
// aberto #2656, "100 ms CLI project-lock attempts can livelock"), além de recusar pastas com a permissão que o
// sandbox do Codex põe no perfil (#2023, #3106). Um grafo que não monta não economiza nada.
//
// O índice fica em <pasta do índice>\<nome>-<hash da pasta>\graph.json (GRAPHIFY_OUT), nunca dentro do repositório.
// Quando atualiza: ao abrir o projeto (ProjetoSessoes) e no fim de cada turno que editou, criou ou rodou algo (commit
// incluso), sempre o da pasta principal; uma cópia isolada (git worktree) usa o grafo da pasta principal. O servidor
// MCP relê o graph.json quando ele muda.
import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { createReadStream, createWriteStream, existsSync, readFileSync, statSync } from "node:fs";
import { mkdir, rename, rm, writeFile } from "node:fs/promises";
import { basename, dirname, join, relative, resolve } from "node:path";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { pathToFileURL } from "node:url";
import { DADOS } from "../config.js";
import { pastaModelosPadrao } from "../voz/transcricao.js";
import type { Grafo } from "./contratos.js";

export const VERSAO_GRAFO = "0.9.130";
export const PACOTE_GRAFO = {
  arquivo: `graphifyy-${VERSAO_GRAFO}-py3-none-any.whl`,
  url: `https://files.pythonhosted.org/packages/d7/56/2979769b605ad1d066f8495e496cb645573b8e1c414add2446766f63e2f3/graphifyy-${VERSAO_GRAFO}-py3-none-any.whl`,
  tamanho: 2_233_922,
  sha256: "2c591e202f0b90f5f48cd29243ecbd064673795af09d38e911c3747d38b24846",
};
const LIMITE_MS = 10 * 60_000; // o pip da primeira vez levou 6 min com o computador ocupado
const ESPERA_DEPOIS_DE_FALHA_MS = 10 * 60_000; // sem Python ou sem rede: não tenta a cada turno
const MARCA_PRONTO = "pronto.txt"; // o ambiente só vale depois do pip terminar

/** Pasta dos índices: nos dados do Fuseco (no app, %APPDATA%\codefuse\data\grafo). */
export const pastaIndiceGrafo = () => process.env.PAINEL_GRAFO ?? join(DADOS, "data", "grafo");

/** A pasta principal do projeto: numa cópia isolada (git worktree), a do repositório de onde ela saiu. */
export function pastaPrincipal(pasta: string): string {
  const alvo = resolve(pasta);
  for (let dir = alvo; ; dir = dirname(dir)) {
    const git = join(dir, ".git");
    if (existsSync(git)) {
      if (statSync(git).isDirectory()) return alvo;
      const gitdir = /gitdir:\s*(.+)/.exec(readFileSync(git, "utf8"))?.[1].trim();
      const real = gitdir ? resolve(dir, gitdir) : "";
      const i = real.lastIndexOf(join(".git", "worktrees"));
      return i > 0 ? resolve(real.slice(0, i), relative(dir, alvo)) : alvo;
    }
    if (dirname(dir) === dir) return alvo;
  }
}

/** Ambiente sem chaves de IA: o Graphify usa uma IA para documentos quando acha chave; o código vai só por tree-sitter. */
const semChaves = (env: NodeJS.ProcessEnv): NodeJS.ProcessEnv =>
  Object.fromEntries(Object.entries(env).filter(([k]) => !/(API_KEY|AUTH_TOKEN|OAUTH_TOKEN)$/i.test(k)));

/** Python 3.11.5 a 3.14 (o que o Graphify aceita). */
export function pythonServe(versao: string): boolean {
  const [a, b, c] = versao.trim().split(".").map(Number);
  return a === 3 && (b > 11 || (b === 11 && c >= 5)) && b < 15;
}

/** Roda um programa e devolve a saída; lança com a última linha do erro. */
export type Rodar = (exe: string, args: string[], env?: NodeJS.ProcessEnv) => Promise<string>;

export interface OpcoesGrafo {
  pastaAmbiente?: string; // padrão: <pasta dos modelos>\graphify-<versão>
  pastaIndice?: string;
  baixar?: (url: string, destino: string, aoAvancar: (recebido: number) => void) => Promise<void>; // testes: sem rede
  rodar?: Rodar; // testes: sem Python de verdade
  pacote?: { tamanho: number; sha256: string }; // testes
}

async function baixarPadrao(url: string, destino: string, aoAvancar: (recebido: number) => void) {
  const resp = await fetch(url);
  if (!resp.ok || !resp.body) throw new Error(`Falha ao baixar o grafo de código: HTTP ${resp.status}.`);
  let recebido = 0;
  await pipeline(
    Readable.fromWeb(resp.body as import("node:stream/web").ReadableStream),
    async function* (origem: AsyncIterable<Buffer>) {
      for await (const pedaco of origem) {
        aoAvancar((recebido += pedaco.length));
        yield pedaco;
      }
    },
    createWriteStream(destino),
  );
}

// Processo à parte: o laço do servidor segue livre enquanto instala ou indexa. No limite derruba a árvore inteira
// (graphify.exe abre outros Pythons, que o timeout do execFile deixaria vivos).
const rodarPadrao: Rodar = (exe, args, env) =>
  new Promise((ok, falha) => {
    const filho = execFile(exe, args, { env, windowsHide: true, maxBuffer: 16 << 20 }, (e, saida, erro) => {
      clearTimeout(limite);
      if (e) falha(new Error(String(erro).trim().split("\n").pop() || e.message));
      else ok(String(saida));
    });
    const limite = setTimeout(() => filho.pid && execFile("taskkill", ["/pid", String(filho.pid), "/T", "/F"], { windowsHide: true }, () => {}), LIMITE_MS);
    filho.stdin?.end();
  });

async function sha256(arquivo: string): Promise<string> {
  const h = createHash("sha256");
  await pipeline(createReadStream(arquivo), h);
  return h.digest("hex");
}

export function criarGrafo(o: OpcoesGrafo = {}) {
  const amb = o.pastaAmbiente ?? join(pastaModelosPadrao(), `graphify-${VERSAO_GRAFO}`);
  const cli = join(amb, "Scripts", "graphify.exe");
  const mcp = join(amb, "Scripts", "graphify-mcp.exe");
  const indice = o.pastaIndice ?? pastaIndiceGrafo();
  const baixar = o.baixar ?? baixarPadrao;
  const rodar = o.rodar ?? rodarPadrao;
  const pacote = o.pacote ?? PACOTE_GRAFO;
  const pronto = () => existsSync(join(amb, MARCA_PRONTO));
  const saida = (principal: string) =>
    join(indice, `${basename(principal) || "raiz"}-${createHash("sha1").update(principal.toLowerCase()).digest("hex").slice(0, 8)}`);
  let preparo: Promise<boolean> | null = null;
  let falhouEm = 0;
  let progresso = 0;
  let erro: string | undefined;
  const indexando = new Map<string, Promise<boolean>>();

  async function acharPython(): Promise<string> {
    const versao = ["-c", "import sys; print('%d.%d.%d' % sys.version_info[:3])"];
    for (const [exe, pre] of [["py", ["-3"]], ["python", []]] as const) {
      const v = await rodar(exe, [...pre, ...versao]).catch(() => "");
      if (v && pythonServe(v)) return (await rodar(exe, [...pre, "-c", "import sys; print(sys.executable)"])).trim();
    }
    throw new Error("Python 3.11 a 3.14 não encontrado; o grafo de código fica desligado até instalar o Python.");
  }

  async function preparar(): Promise<boolean> {
    const python = await acharPython();
    await rm(amb, { recursive: true, force: true });
    await mkdir(amb, { recursive: true });
    const whl = join(amb, PACOTE_GRAFO.arquivo);
    const parcial = `${whl}.part`;
    try {
      progresso = 0;
      await baixar(PACOTE_GRAFO.url, parcial, (r) => (progresso = Math.min(30, Math.floor((r / pacote.tamanho) * 30))));
      const hash = await sha256(parcial);
      if (hash !== pacote.sha256) throw new Error(`Grafo de código baixado não confere (sha256 ${hash.slice(0, 12)}...).`);
      await rename(parcial, whl);
      await rodar(python, ["-m", "venv", amb]);
      progresso = 40;
      await rodar(join(amb, "Scripts", "python.exe"), ["-m", "pip", "install", "--disable-pip-version-check", "--no-input", "-q", `graphifyy[mcp] @ ${pathToFileURL(whl).href}`]);
      await rm(whl, { force: true });
      await writeFile(join(amb, MARCA_PRONTO), VERSAO_GRAFO);
      progresso = 100;
      return true;
    } catch (e) {
      await rm(amb, { recursive: true, force: true }); // nada pela metade
      throw e;
    }
  }

  const grafo: Grafo = {
    garantir() {
      if (pronto()) return Promise.resolve(true);
      if (Date.now() - falhouEm < ESPERA_DEPOIS_DE_FALHA_MS) return Promise.resolve(false);
      preparo ??= preparar()
        .then((ok) => ((erro = undefined), ok))
        .catch((e: Error) => {
          erro = e.message;
          falhouEm = Date.now();
          console.warn(`[grafo] ${e.message}`);
          return false;
        })
        .finally(() => (preparo = null));
      return preparo;
    },

    indexar(pasta) {
      const principal = pastaPrincipal(pasta);
      // Pedido igual com um em andamento pega o mesmo.
      let p = indexando.get(principal);
      if (!p) {
        p = (async () => {
          if (!(await grafo.garantir())) return false;
          const out = saida(principal);
          await mkdir(out, { recursive: true });
          // --force: depois de apagar código o grafo encolhe, e sem ele o Graphify recusa gravar o menor.
          await rodar(cli, ["update", principal, "--force"], { ...semChaves(process.env), GRAPHIFY_OUT: out });
          return true;
        })()
          .catch((e: Error) => {
            console.warn(`[grafo] não indexou ${principal}: ${e.message}`);
            return false;
          })
          .finally(() => indexando.delete(principal));
        indexando.set(principal, p);
      }
      return p;
    },

    servidorMcp(pasta) {
      const grafoJson = join(saida(pastaPrincipal(pasta)), "graph.json");
      return pronto() && existsSync(grafoJson) ? { command: mcp, args: [grafoJson] } : undefined;
    },
  };

  return {
    ...grafo,
    /** Para a tela, se um dia mostrar: preparando com progresso, erro do último preparo (ex.: sem Python), ou pronto. */
    estado: () => ({ pronto: pronto(), preparando: preparo !== null, progresso, erro }),
  };
}

export const grafo = criarGrafo();
