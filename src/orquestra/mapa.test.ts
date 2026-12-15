import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { query } from "@anthropic-ai/claude-agent-sdk";

process.env.PAINEL_DADOS = mkdtempSync(join(tmpdir(), "painel-mapa-"));
const { criarMapa, excluirFuseco, FERRAMENTAS_LEITURA, PEDIDO_ATUALIZAR, PEDIDO_GERAR } = await import("./mapa.js");

const MAPA = (v: string) =>
  `# Mapa do projeto\n## Visão\nCafé ${v}.\n## Áreas\n- \`src/\` → tudo\n## Fluxos principais\n\`\`\`mermaid\nflowchart LR\n a-->b\n\`\`\`\n## Comandos\nsem testes\n## Regras e convenções\n-\n## Áreas sensíveis\nnenhuma\n## Onde mexer com cuidado\n-`;

/** IA falsa no lugar do SDK: o motor Claude de verdade roda em volta dela; guarda prompt e opções de cada chamada. */
function iaFalsa() {
  const chamadas: { prompt: string; options: Record<string, unknown> }[] = [];
  let resposta = MAPA("v1");
  const consultar = ((args: { prompt: string; options: Record<string, unknown> }) => {
    chamadas.push(args);
    return (async function* () {
      yield { type: "result", subtype: "success", is_error: false, result: resposta, total_cost_usd: 0.25, usage: { input_tokens: 100, output_tokens: 50, cache_creation_input_tokens: 10, cache_read_input_tokens: 40 } };
    })();
  }) as unknown as typeof query;
  return { chamadas, consultar, responder: (r: string) => (resposta = r) };
}

const g = (pasta: string, ...a: string[]) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", "-c", "core.autocrlf=false", ...a], { cwd: pasta, encoding: "utf8" }).trim();

function repo() {
  const pasta = mkdtempSync(join(tmpdir(), "mapa-proj-"));
  g(pasta, "init", "-q");
  for (const n of ["a", "b", "c", "d", "e"]) writeFileSync(join(pasta, `${n}.ts`), `export const ${n} = 1;\n`);
  g(pasta, "add", ".");
  g(pasta, "commit", "-qm", "início");
  return pasta;
}

test("gerar: sessão só de leitura na conta do projeto, grava .fuseco/mapa.md com o commit, exclui do git e devolve o custo", async () => {
  const pasta = repo();
  const ia = iaFalsa();
  const m = criarMapa({ contaDe: (id) => (id === "cafe" ? { id: "pessoal", pasta: join(pasta, "conta") } : undefined), consultar: ia.consultar });
  const alvo = { id: "cafe", pasta };

  const r = await m.gerar(alvo);
  assert.equal(ia.chamadas.length, 1);
  const { prompt, options } = ia.chamadas[0];
  assert.ok(prompt.startsWith(PEDIDO_GERAR));
  assert.deepEqual(options.tools, FERRAMENTAS_LEITURA);
  assert.deepEqual(options.allowedTools, FERRAMENTAS_LEITURA);
  assert.equal(options.permissionMode, "dontAsk");
  assert.equal(options.mcpServers, undefined);
  assert.equal((options.env as Record<string, string>).CLAUDE_CONFIG_DIR, join(pasta, "conta"));

  const commit = g(pasta, "rev-parse", "HEAD");
  assert.equal(r?.commit, commit);
  assert.deepEqual(r?.custo, { tokens: 200, usd: 0.25 });
  const arquivo = readFileSync(join(pasta, ".fuseco", "mapa.md"), "utf8");
  assert.match(arquivo, new RegExp(`^<!-- fuseco-mapa commit: ${commit} \\| gerado: `));
  assert.ok(arquivo.includes("Café v1."));
  assert.ok(readFileSync(join(pasta, ".git", "info", "exclude"), "utf8").includes(".fuseco/"));
  assert.equal(g(pasta, "status", "--porcelain"), ""); // o mapa não aparece para o git do dono

  const lido = m.ler(alvo);
  assert.equal(lido?.commit, commit);
  assert.ok(lido?.texto.startsWith("# Mapa do projeto"));
  assert.equal(lido?.custo, undefined);

  // Sem conta Claude ou resposta sem as seções: nada gravado por cima.
  assert.equal(await criarMapa({ contaDe: () => undefined, consultar: ia.consultar }).gerar(alvo), undefined);
  ia.responder("não sei");
  assert.equal(await m.gerar(alvo), undefined);
  assert.ok(readFileSync(join(pasta, ".fuseco", "mapa.md"), "utf8").includes("Café v1."));
});

test("atualizar: sem commit novo não chama a IA; com commit novo manda só o mapa e a lista de mudanças", async () => {
  const pasta = repo();
  const ia = iaFalsa();
  const m = criarMapa({ contaDe: () => ({ id: "pessoal", pasta }), consultar: ia.consultar });
  const alvo = { id: "cafe", pasta };
  const antigo = (await m.gerar(alvo))!.commit!;

  const mesmo = await m.atualizar(alvo);
  assert.equal(ia.chamadas.length, 1);
  assert.equal(mesmo?.commit, antigo);
  assert.equal(mesmo?.custo, undefined);

  writeFileSync(join(pasta, "a.ts"), "export const a = 2; // SEGREDO_DO_CONTEUDO\n");
  g(pasta, "commit", "-qam", "muda a");
  const novo = g(pasta, "rev-parse", "HEAD");
  ia.responder(MAPA("v2"));
  const r = await m.atualizar(alvo);
  assert.equal(ia.chamadas.length, 2);
  const { prompt } = ia.chamadas[1];
  assert.ok(prompt.startsWith(PEDIDO_ATUALIZAR));
  assert.ok(prompt.includes("Café v1.")); // o mapa atual
  assert.ok(prompt.includes("M\ta.ts"));
  assert.ok(prompt.includes("a.ts | 2"));
  assert.ok(!prompt.includes("b.ts"));
  assert.ok(!prompt.includes("SEGREDO_DO_CONTEUDO")); // só a lista, nunca o conteúdo
  assert.equal(r?.commit, novo);
  assert.deepEqual(r?.custo, { tokens: 200, usd: 0.25 });
  assert.equal(m.ler(alvo)?.commit, novo);
  assert.ok(m.ler(alvo)?.texto.includes("Café v2."));

  // Mudou mais de 40% dos arquivos: regenera do zero.
  for (const n of ["b", "c", "d"]) writeFileSync(join(pasta, `${n}.ts`), "export {};\n");
  g(pasta, "commit", "-qam", "muda quase tudo");
  await m.atualizar(alvo);
  assert.ok(ia.chamadas[2].prompt.startsWith(PEDIDO_GERAR));
});

test("P8: projeto em subpasta do repositório: .fuseco/ entra na exclusão do git do repositório e não aparece no status", async () => {
  const { mkdirSync } = await import("node:fs");
  const raiz = mkdtempSync(join(tmpdir(), "mapa-sub-"));
  execFileSync("git", ["init", "-q"], { cwd: raiz });
  const sub = join(raiz, "apps", "loja");
  mkdirSync(join(sub, ".fuseco"), { recursive: true });
  writeFileSync(join(sub, ".fuseco", "plano.md"), "plano");
  excluirFuseco(sub);
  excluirFuseco(sub); // uma vez só
  const exclui = readFileSync(join(raiz, ".git", "info", "exclude"), "utf8");
  assert.equal(exclui.split(".fuseco/").length - 1, 1);
  assert.equal(execFileSync("git", ["status", "--porcelain", "--untracked-files=all"], { cwd: raiz, encoding: "utf8" }).trim(), "");
});
