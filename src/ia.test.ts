import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { corrente, FALHAS, pedirEmCorrente, SEM_CODIGO, type IaPaga, type LeitorChaves } from "./ia.js";
import { criarPensar, pensarDoCofre, pensarSemCodigo } from "./coordenador.js";
import { criarConsumo } from "./voz/consumo.js";

const todas: LeitorChaves = { deepSeek: () => "k", fusai: () => "k", gratis: () => "k" };
const nenhumaPaga = { deepSeek: () => undefined, fusai: () => undefined };
const hosts = (l: IaPaga[]) => l.map((i) => new URL(i.url).host);
const ok = (texto: string) => new Response(JSON.stringify({ choices: [{ message: { content: texto } }] }), { status: 200 });

test("DeepSeek é o padrão, a Fusai vem depois e as grátis só com a marca SEM_CODIGO", () => {
  assert.deepEqual(hosts(corrente("com-codigo", todas)), ["api.deepseek.com", "api.fusai.com.br"]);
  assert.deepEqual(hosts(corrente(SEM_CODIGO, todas)), ["api.deepseek.com", "api.fusai.com.br", "integrate.api.nvidia.com", "api.groq.com", "openrouter.ai"]);
  // Sem chave fica de fora.
  const soGroq: LeitorChaves = { ...nenhumaPaga, gratis: (s) => (s === "groq" ? "k" : undefined) };
  assert.deepEqual(hosts(corrente(SEM_CODIGO, soGroq)), ["api.groq.com"]);
  assert.deepEqual(corrente("com-codigo", soGroq), []);
  assert.ok(corrente(SEM_CODIGO, todas).slice(2).every((i) => i.gratis));
});

/** fetch falso: por host, um status, "rede" (lança) ou "trava" (só termina no abort). */
function falso(por: Record<string, number | "rede" | "trava">) {
  const pedidos: string[] = [];
  const f = (async (url: string, init: RequestInit) => {
    const host = new URL(url).host;
    pedidos.push(host);
    const r = por[host] ?? 200;
    if (r === "rede") throw new TypeError("fetch failed");
    if (r === "trava") return new Promise<Response>((_, falha) => init.signal!.addEventListener("abort", () => falha(init.signal!.reason)));
    return r === 200 ? ok(host) : new Response("{}", { status: r });
  }) as typeof fetch;
  return { f, pedidos };
}
const pedir = (f: typeof fetch) => (ia: IaPaga, _chave: string, signal: AbortSignal) => f(`${ia.url}/chat/completions`, { signal });

test("corrente: troca no 429, no 5xx, no erro de rede e na demora; lembra quem falhou", async () => {
  const lista = corrente(SEM_CODIGO, todas);
  const falhas = new Map<string, number>();
  let agora = 1_000;
  const { f, pedidos } = falso({ "api.deepseek.com": 429, "api.fusai.com.br": 503, "integrate.api.nvidia.com": "rede", "api.groq.com": "trava" });
  const r = await pedirEmCorrente(lista, pedir(f), { limiteMs: 30, falhas, agora: () => agora });
  assert.equal(r.ia.servico, "openrouter");
  assert.deepEqual(pedidos, ["api.deepseek.com", "api.fusai.com.br", "integrate.api.nvidia.com", "api.groq.com", "openrouter.ai"]);
  // Logo depois não insiste nas que falharam.
  pedidos.length = 0;
  await pedirEmCorrente(lista, pedir(f), { limiteMs: 30, falhas, agora: () => agora });
  assert.deepEqual(pedidos, ["openrouter.ai"]);
  // Passada a pausa, o DeepSeek volta a ser o primeiro.
  agora += 6 * 60_000;
  const { f: bom, pedidos: p2 } = falso({});
  assert.equal((await pedirEmCorrente(lista, pedir(bom), { limiteMs: 30, falhas, agora: () => agora })).ia.servico, "deepseek");
  assert.deepEqual(p2, ["api.deepseek.com"]);
});

test("corrente: a última resposta de erro volta para a mensagem; todas falhando, tenta todas de novo", async () => {
  const lista = corrente("com-codigo", todas);
  const falhas = new Map<string, number>();
  const { f, pedidos } = falso({ "api.deepseek.com": 429, "api.fusai.com.br": 402 });
  assert.equal((await pedirEmCorrente(lista, pedir(f), { limiteMs: 1000, falhas })).resposta.status, 402);
  pedidos.length = 0;
  await pedirEmCorrente(lista, pedir(f), { limiteMs: 1000, falhas });
  assert.deepEqual(pedidos, ["api.deepseek.com", "api.fusai.com.br"]);
  const { f: semRede } = falso({ "api.deepseek.com": "rede", "api.fusai.com.br": "rede" });
  await assert.rejects(pedirEmCorrente(lista, pedir(semRede), { limiteMs: 1000, falhas }), /fetch failed/);
});

test("planejador nunca usa IA grátis, mesmo com as pagas falhando e as grátis cadastradas", async () => {
  FALHAS.clear();
  const { f, pedidos } = falso({ "api.deepseek.com": 429, "api.fusai.com.br": 503 });
  const pensar = pensarDoCofre(undefined, todas)!;
  const original = globalThis.fetch;
  globalThis.fetch = f;
  try {
    await assert.rejects(pensar("planeje", "mapa do projeto com código", true, true));
    await assert.rejects(pensar("planeje", "de novo", true, true));
  } finally {
    globalThis.fetch = original;
    FALHAS.clear();
  }
  assert.deepEqual(pedidos, ["api.deepseek.com", "api.fusai.com.br", "api.deepseek.com", "api.fusai.com.br"]);
  // Só grátis no cofre: o planejador fica sem IA.
  assert.equal(pensarDoCofre(undefined, { ...nenhumaPaga, gratis: () => "k" }), undefined);
  // Mesmo que alguém passe uma grátis na lista, "com-codigo" a tira antes de pedir.
  const { f: f2, pedidos: p2 } = falso({});
  const soGratis = () => corrente(SEM_CODIGO, { ...nenhumaPaga, gratis: () => "k" });
  await assert.rejects(criarPensar("com-codigo", { ias: soGratis, fetch: f2 })("s", "código"), /Falta a chave/);
  assert.deepEqual(p2, []);
});

test("sem código: cai na grátis e o consumo registra quem atendeu, sem gasto", async () => {
  const pasta = mkdtempSync(join(tmpdir(), "codefuse-ia-"));
  try {
    const arquivo = join(pasta, "consumo.json");
    const consumo = criarConsumo(arquivo);
    const { f, pedidos } = falso({ "api.deepseek.com": 429, "api.fusai.com.br": 500, "integrate.api.nvidia.com": 429 });
    const pensar = criarPensar(SEM_CODIGO, { ias: () => corrente(SEM_CODIGO, todas), fetch: f, aoChamar: (s) => consumo.registrar(s) });
    assert.equal(await pensar("corrija", "fala"), "api.groq.com");
    assert.deepEqual(pedidos, ["api.deepseek.com", "api.fusai.com.br", "integrate.api.nvidia.com", "api.groq.com"]);
    assert.deepEqual(consumo.servicosHoje(), { groq: 1 });
    assert.equal(consumo.gasto(1), 0);
    assert.equal(criarConsumo(arquivo).servicosHoje().groq, 1, "relido do arquivo");
  } finally {
    FALHAS.clear();
    rmSync(pasta, { recursive: true, force: true });
  }
  assert.ok(pensarSemCodigo(undefined, { ...nenhumaPaga, gratis: (s) => (s === "groq" ? "k" : undefined) }));
});
