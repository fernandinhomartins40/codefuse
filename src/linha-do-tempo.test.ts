import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AddressInfo } from "node:net";
import express from "express";
import type { Motor, OpcoesTurno, Provedor, ResultadoTurno } from "./motores/contrato.js";
import type { Perfil, Projeto } from "./config.js";

const DADOS = mkdtempSync(join(tmpdir(), "painel-linha-"));
process.env.PAINEL_DADOS = DADOS;
const { ProjetoSessoes, MAX_LINHA, ocultarSegredos, arquivoDaFerramenta } = await import("./sessoes.js");
const { lerLinhas, salvarLinhas, migrarEstado } = await import("./config.js");
const { registrarRotas } = await import("./rotas.js");

const contas: Perfil[] = [
  { id: "c", nome: "C", pasta: tmpdir(), provedor: "claude" },
  { id: "x", nome: "X", pasta: tmpdir(), provedor: "codex" },
];
const projeto = (): Projeto => ({
  id: "loja",
  nome: "Loja",
  pasta: tmpdir(),
  prioridade: 1,
  agentes: [
    { provedor: "claude", perfil: "c" },
    { provedor: "codex", perfil: "x", isolar: false },
  ],
});

/** Motor falso: cada turno usa uma ferramenta no arquivo do texto e responde. Nunca chama conta real. */
const motor = (provedor: Provedor): Motor => ({
  provedor,
  executarTurno: async (op: OpcoesTurno): Promise<ResultadoTurno> => {
    op.eventos.ferramenta("Edit", { file_path: `${op.texto}.ts` });
    op.eventos.texto(`${provedor} editou ${op.texto}`);
    return { ok: true, resumo: "Feito." };
  },
  arquivoLogin: () => undefined,
  comandoLogin: () => ({ exe: "x", args: [], env: {} }),
  pastaPadrao: (id) => id,
});

const abrir = (extra: Partial<ConstructorParameters<typeof ProjetoSessoes>[1]> = {}) =>
  new ProjetoSessoes(projeto(), { perfil: (id) => contas.find((c) => c.id === id), motor, ...extra });

test("linha do tempo junta os agentes em ordem, com autor, agente, detalhe e sequência", async () => {
  const ps = abrir();
  const eventos: number[] = [];
  ps.on("linha", (e: { n: number }) => eventos.push(e.n));
  await ps.enviar("a", "claude");
  await ps.enviar("b", "codex");
  assert.deepEqual(
    ps.linha.map((e) => [e.n, e.agente, e.autor, e.tipo, e.detalhe, e.arquivo]),
    [
      [1, "claude", "voce", "voce", false, undefined],
      [2, "claude", "claude", "ferramenta", true, "a.ts"],
      [3, "claude", "claude", "claude", false, undefined],
      [4, "codex", "voce", "voce", false, undefined],
      [5, "codex", "codex", "ferramenta", true, "b.ts"],
      [6, "codex", "codex", "claude", false, undefined],
    ],
  );
  assert.deepEqual(eventos, [1, 2, 3, 2, 4, 5, 6, 5]); // o passo volta com o mesmo n quando termina
  for (let i = 1; i < ps.linha.length; i++) assert.ok(ps.linha[i].quando >= ps.linha[i - 1].quando);
});

test("linha do tempo tem limite e a sequência continua depois do corte", () => {
  const ps = abrir();
  for (let i = 0; i < MAX_LINHA + 20; i++) ps.principal.registrar("sistema", `e${i}`);
  assert.equal(ps.linha.length, MAX_LINHA);
  assert.equal(ps.linha.at(-1)!.n, MAX_LINHA + 20);
  assert.equal(ps.linha[0].texto, "e20");
  // Reabrir com a linha salva continua a numeração.
  const ps2 = abrir({ linha: ps.linha });
  ps2.principal.registrar("sistema", "depois");
  assert.equal(ps2.linha.at(-1)!.n, MAX_LINHA + 21);
});

test("estado antigo sem linha do tempo: começa dos logs salvos, com autor migrado", () => {
  const antigo = migrarEstado({
    loja: {
      claude: { log: [{ tipo: "claude", texto: "c2", quando: 20 }, { tipo: "voce", texto: "c1", quando: 10 }] },
      codex: { log: [{ tipo: "claude", texto: "x1", quando: 15 }] },
    },
  });
  const ps = abrir({ salvo: (p) => antigo.loja[p] });
  assert.deepEqual(
    ps.linha.map((e) => [e.n, e.texto, e.autor, e.agente]),
    [
      [1, "c1", "voce", "claude"],
      [2, "x1", "codex", "codex"],
      [3, "c2", "claude", "claude"],
    ],
  );
});

test("segredos não entram no log, na linha do tempo nem no arquivo salvo", () => {
  const segredos = [
    "sk-ant-api03-AAAAAAAAAAAAAAAAAAAAAAAAAAAA",
    "sk-proj-BBBBBBBBBBBBBBBBBBBBBBBB",
    "AIzaSyCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCC",
    "ghp_DDDDDDDDDDDDDDDDDDDDDDDDDDDD",
    "Bearer eyJhbGciOiJIUzI1NiJ9.EEEEEEEEEEEE",
    "ANTHROPIC_API_KEY=FFFFFFFFFFFF",
    'senha: "GGGGGGGG"',
  ];
  for (const s of segredos) assert.doesNotMatch(ocultarSegredos(`rodou ${s} fim`), /[A-G]{6}/, s);
  assert.equal(ocultarSegredos("npm test em src/token.ts"), "npm test em src/token.ts");

  const ps = abrir();
  ps.principal.registrar("ferramenta", `Bash export OPENAI_API_KEY=${"z".repeat(30)}`);
  salvarLinhas({ loja: ps.linha });
  const disco = readFileSync(join(DADOS, "data", "linha-do-tempo.json"), "utf8");
  assert.doesNotMatch(disco, /zzzzzz/);
  assert.doesNotMatch(JSON.stringify(ps.principal.log), /zzzzzz/);
  assert.equal(lerLinhas().loja.length, 1);
});

test("arquivo da ferramenta nos formatos dos três motores", () => {
  assert.equal(arquivoDaFerramenta({ file_path: "C:\\p\\a.ts" }), "C:\\p\\a.ts");
  assert.equal(arquivoDaFerramenta({ arquivos: ["b.ts"] }), "b.ts");
  assert.equal(arquivoDaFerramenta({ locations: [{ path: "c.ts" }] }), "c.ts");
  assert.equal(arquivoDaFerramenta({ command: "ls" }), undefined);
  assert.equal(arquivoDaFerramenta(undefined), undefined);
});

test("rota GET /api/projetos/:id/linha", async () => {
  const ps = abrir();
  ps.principal.registrar("sistema", "oi");
  const app = express();
  registrarRotas(app, { gestao: {} as never, sessoes: new Map([["loja", ps]]), persistir: () => {}, reavaliar: () => {}, liberar: () => {} });
  const srv = app.listen(0, "127.0.0.1");
  await new Promise((r) => srv.once("listening", r));
  try {
    const base = `http://127.0.0.1:${(srv.address() as AddressInfo).port}`;
    const r = await fetch(`${base}/api/projetos/loja/linha`);
    assert.equal(r.status, 200);
    const { entradas } = (await r.json()) as { entradas: { texto: string; n: number }[] };
    assert.deepEqual(entradas.map((e) => [e.n, e.texto]), [[1, "oi"]]);
    assert.equal((await fetch(`${base}/api/projetos/nada/linha`)).status, 404);
  } finally {
    srv.close();
  }
});
