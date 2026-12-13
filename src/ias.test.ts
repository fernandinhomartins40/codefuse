import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Motor, OpcoesTurno } from "./motores/contrato.js";

const DADOS = mkdtempSync(join(tmpdir(), "ias-"));
process.env.PAINEL_DADOS = DADOS;
const { criarListaDeModelos, lerIas, salvarIas } = await import("./ias.js");
const { definirComoTrabalha, Sessao } = await import("./sessoes.js");

test("sem pedir permissão é o padrão; modelo e esforço ficam guardados por IA", () => {
  assert.deepEqual(lerIas(), { semPedir: true, ias: { claude: {}, codex: {}, antigravity: {} } });
  salvarIas({ ias: { claude: { modelo: "claude-fable-5-1[1m]", esforco: "low" } } });
  salvarIas({ semPedir: false, ias: { codex: { modelo: 'x" --perigo', esforco: "low" } } });
  assert.deepEqual(lerIas(), { semPedir: false, ias: { claude: { modelo: "claude-fable-5-1[1m]", esforco: "low" }, codex: { esforco: "low" }, antigravity: {} } });
  mkdirSync(join(DADOS, "config"), { recursive: true });
  writeFileSync(join(DADOS, "config", "ias.json"), "{quebrado");
  assert.equal(lerIas().semPedir, true);
});

test("liberado, o pedido é aceito na hora e o modelo vai no turno; desligado, volta a perguntar", async () => {
  const turnos: OpcoesTurno[] = [];
  const motor = {
    provedor: "codex",
    executarTurno: async (op: OpcoesTurno) => {
      turnos.push(op);
      const r = await op.eventos.pedirPermissao({ ferramenta: "shell", resumo: "npm test", podeSempre: true }, op.sinal);
      return { ok: true, resumo: r.permitir ? "rodou" : "negado" };
    },
  } as unknown as Motor;
  const agente = { provedor: "codex" as const, perfil: "c" };
  const s = new Sessao({ id: "x", nome: "X", pasta: tmpdir(), prioridade: 1, agentes: [agente] }, agente, { id: "c", nome: "C", pasta: tmpdir(), provedor: "codex" }, motor, {}, {});
  definirComoTrabalha(() => ({ modelo: "m1", esforco: "low", semPedir: true }));
  await s.enviar("roda os testes");
  assert.deepEqual([s.ultimoResumo, s.status, turnos[0].modelo, turnos[0].esforco, turnos[0].semPedir], ["rodou", "pronto", "m1", "low", true]);
  definirComoTrabalha(() => ({}));
  const fim = s.enviar("de novo");
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(s.status, "aguardando_permissao");
  s.responderPermissao(s.resumo().permissoes[0].id, false);
  await fim;
  assert.equal(s.ultimoResumo, "negado");
});

test("a lista de modelos é perguntada uma vez; uma falha não fica guardada", async () => {
  let vezes = 0;
  let falha = true;
  const modelosDe = criarListaDeModelos({
    conta: () => ({ id: "c", pasta: "x" }),
    motor: () => ({ modelos: async () => { vezes++; if (falha) throw new Error("sem login"); return [{ id: "a", nome: "A", esforcos: [] }]; } }) as unknown as Motor,
  });
  await assert.rejects(modelosDe("claude"));
  falha = false;
  await modelosDe("claude");
  assert.equal((await modelosDe("claude"))[0].id, "a");
  assert.equal(vezes, 2);
});

test("passos ao vivo: fecham com o resultado, o ajudante conta no pai, o texto parcial passa e nada fica fazendo", async () => {
  const { ProjetoSessoes } = await import("./sessoes.js");
  const motor = {
    provedor: "claude",
    executarTurno: async ({ eventos: e }: OpcoesTurno) => {
      e.parcial?.("Vou olh");
      e.texto("Vou olhar.");
      e.ferramenta("Bash", { command: "npm test" }, "1");
      e.resultado?.("1", { ok: false, saida: "falhou TOKEN=abcdefghij" });
      e.ferramenta("Agent", { description: "Revisar" }, "2");
      e.ajudante?.("2", "Read", { file_path: "a.ts" });
      e.ajudante?.("2", "Edit", { file_path: "b.ts", old_string: "a", new_string: "b" });
      e.ferramenta("Read", { file_path: "c.ts" }, "3");
      return { ok: true, resumo: "fim" };
    },
  } as unknown as Motor;
  const p = new ProjetoSessoes({ id: "y", nome: "Y", pasta: tmpdir(), prioridade: 1, agentes: [{ provedor: "claude", perfil: "c" }] }, { perfil: () => ({ id: "c", nome: "C", pasta: tmpdir(), provedor: "claude" }), motor: () => motor });
  const parciais: string[] = [];
  const mandadas: number[] = [];
  p.on("parcial", (_ia: string, t: string) => parciais.push(t));
  p.on("linha", (e: { n: number }) => mandadas.push(e.n));
  await p.enviar("vai");
  const passos = p.linha.filter((e) => e.passo).map((e) => e.passo!);
  assert.deepEqual(passos.map((x) => [x.acao, x.estado]), [["rodar", "erro"], ["ajudante", "ok"], ["ler", "ok"]]);
  assert.equal(passos[0].trecho, "falhou TOKEN=***");
  assert.deepEqual(passos[1].ajudante, { passos: 2, acao: "editar", alvo: "b.ts" });
  assert.ok(passos.every((x) => x.fim));
  assert.equal(parciais.at(-1), "", "o parcial some quando o texto completo chega");
  assert.equal(new Set(mandadas).size, p.linha.length, "passo terminado volta com o mesmo n");
  assert.ok(mandadas.length > p.linha.length);
});
