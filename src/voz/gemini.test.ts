import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { VOZ_PADRAO, VOZES } from "../jarvis/contratos.js";
import { criarFala } from "./fala.js";
import { criarVozGemini, pcmParaFloat, TAXA_GEMINI } from "./gemini.js";

const vazia = mkdtempSync(join(tmpdir(), "painel-gemini-"));
after(() => rmSync(vazia, { recursive: true, force: true }));

const CHAVE = "AIza" + "x".repeat(35); // falsa
const pcm = Buffer.from(new Int16Array([0, 16384, -32768, 32767]).buffer);
const resposta = { steps: [{ type: "model_output", content: [{ type: "audio", mime_type: "audio/l16", data: pcm.toString("base64") }] }] };

function buscaFalsa(r: () => Promise<Response>) {
  const chamadas: { url: string; corpo: Record<string, unknown> }[] = [];
  const buscar = (async (url: string, init?: RequestInit) => {
    chamadas.push({ url, corpo: JSON.parse(String(init?.body)) });
    return r();
  }) as typeof fetch;
  return { buscar, chamadas };
}
const ok = () => Promise.resolve(Response.json(resposta));

test("síntese ok vira amostras Float32 a 24 kHz, com a voz e o português pedidos", async () => {
  const { buscar, chamadas } = buscaFalsa(ok);
  const a = await criarVozGemini({ chave: () => CHAVE, buscar }).sintetizar("Oi.", "gemini-charon");
  assert.equal(a?.taxa, TAXA_GEMINI);
  assert.deepEqual([...a!.amostras], [0, 0.5, -1, 32767 / 32768]);
  const corpo = chamadas[0].corpo as { generation_config: { speech_config: { voice: string }[] }; input: { content: { annotations: { style: string }[] }[] }[] };
  assert.equal(corpo.generation_config.speech_config[0].voice, "Charon");
  assert.match(corpo.input[0].content[0].annotations[0].style, /português do Brasil/);
});

test("WAV com cabeçalho também vira amostras", () => {
  const wav = Buffer.concat([Buffer.from("RIFF"), Buffer.alloc(40), pcm]);
  assert.equal(pcmParaFloat(wav).length, 4);
});

test("sem chave não tenta", async () => {
  const { buscar, chamadas } = buscaFalsa(ok);
  assert.equal(await criarVozGemini({ chave: () => undefined, buscar }).sintetizar("Oi.", "gemini-charon"), undefined);
  assert.equal(chamadas.length, 0);
});

test("429 cai para a local e lembra por alguns minutos", async () => {
  let t = 0;
  const { buscar, chamadas } = buscaFalsa(() => Promise.resolve(new Response("{}", { status: 429 })));
  const g = criarVozGemini({ chave: () => CHAVE, buscar, agora: () => t });
  assert.equal(await g.sintetizar("Oi.", "gemini-charon"), undefined);
  t = 60_000;
  assert.equal(await g.sintetizar("Oi de novo.", "gemini-charon"), undefined);
  assert.equal(chamadas.length, 1, "os pedaços seguintes nem tentam");
  t = 6 * 60_000;
  await g.sintetizar("Agora sim.", "gemini-charon");
  assert.equal(chamadas.length, 2, "passados os minutos, tenta de novo");
});

test("demora acima do limite cai para a local", async () => {
  const buscar = ((_u: string, init?: RequestInit) =>
    new Promise<Response>((_r, rej) => init?.signal?.addEventListener("abort", () => rej(init.signal!.reason)))) as typeof fetch;
  const inicio = Date.now();
  assert.equal(await criarVozGemini({ chave: () => CHAVE, buscar, limiteMs: 50 }).sintetizar("Oi.", "gemini-charon"), undefined);
  assert.ok(Date.now() - inicio < 2000);
});

test("sem rede ou resposta estranha cai para a local", async () => {
  for (const r of [() => Promise.reject(new TypeError("fetch failed")), () => Promise.resolve(Response.json({ steps: [] }))]) {
    const { buscar } = buscaFalsa(r);
    assert.equal(await criarVozGemini({ chave: () => CHAVE, buscar }).sintetizar("Oi.", "gemini-charon"), undefined);
  }
});

test("Fala com voz Gemini: ok usa o Google; falha vai para a voz local padrão", async () => {
  const boa = criarFala({ pastaModelos: vazia, voz: "gemini-algieba", chaveGoogle: () => CHAVE, buscar: buscaFalsa(ok).buscar });
  assert.equal((await boa.sintetizar("Pronto.")).taxa, TAXA_GEMINI);
  // Estado, download e reserva são da voz local padrão (aqui ausente: o erro prova que caiu nela).
  assert.deepEqual(boa.estado(), { estado: "ausente", progresso: 0 });
  const ruim = criarFala({ pastaModelos: vazia, voz: "gemini-algieba", chaveGoogle: () => CHAVE, buscar: buscaFalsa(() => Promise.resolve(new Response("", { status: 500 }))).buscar });
  await assert.rejects(ruim.sintetizar("Pronto."), new RegExp(`Voz ${VOZ_PADRAO} ausente`));
  const semChave = buscaFalsa(ok);
  await assert.rejects(criarFala({ pastaModelos: vazia, voz: "gemini-algieba", buscar: semChave.buscar }).sintetizar("Pronto."), /ausente/);
  assert.equal(semChave.chamadas.length, 0);
});

test("a voz padrão não muda: Gemini é só opção", () => {
  assert.equal(VOZ_PADRAO, "super-3");
  assert.ok(VOZES.includes("gemini-charon"));
  assert.equal(criarFala({ pastaModelos: vazia }).vozAtual(), "super-3");
});
