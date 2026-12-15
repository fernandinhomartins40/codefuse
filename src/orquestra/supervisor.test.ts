import { test } from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ProjetoSessoes, Sessao } from "../sessoes.js";
import type { Status, Tarefa } from "../tipos.js";
import type { EventoSupervisor } from "./contratos.js";

process.env.PAINEL_DADOS = mkdtempSync(join(tmpdir(), "painel-supervisor-"));
const { criarSupervisor, decidirCaminhoSeguro, ferramentaCaiu, retomar, interromperComResumo, TEXTO_RETOMAR, TEXTO_RESUMO } = await import("./supervisor.js");

const MIN = 60_000;

class SessaoFalsa extends EventEmitter {
  status: Status = "parado";
  enviados: string[] = [];
  parou = 0;
  constructor(public provedor: "claude" | "codex") {
    super();
  }
  get ocupado() {
    return this.status === "trabalhando" || this.status === "aguardando_permissao";
  }
  parar() {
    this.parou++;
    this.status = "parado";
  }
  enviar(texto: string) {
    this.enviados.push(texto);
    return Promise.resolve();
  }
}

function montar(tarefas: Tarefa[] = []) {
  let relogio = 0;
  const claude = new SessaoFalsa("claude");
  const codex = new SessaoFalsa("codex");
  const proj = Object.assign(new EventEmitter(), { projeto: { id: "loja" }, agentes: [claude, codex], agente: (p: string) => [claude, codex].find((s) => s.provedor === p) });
  let cancelou = false;
  const sup = criarSupervisor({
    agora: () => relogio,
    repetir: () => () => (cancelou = true),
    tarefas: () => tarefas,
  });
  const eventos: EventoSupervisor[] = [];
  sup.aoEvento((e) => eventos.push(e));
  const parar = sup.vigiar(proj as unknown as ProjetoSessoes);
  const passar = (ms: number) => {
    relogio += ms;
    sup.verificar();
  };
  return { sup, claude, codex, eventos, passar, parar, cancelou: () => cancelou, tipos: () => eventos.map((e) => e.tipo) };
}

const tarefa = (x: Partial<Tarefa> & { id: string }): Tarefa => ({ titulo: x.id, estado: "falta", criadaEm: 0, atualizadaEm: 0, ...x });

test("parada: trabalhando sem registro por 10 minutos avisa uma vez; atividade zera a conta", () => {
  const m = montar();
  m.claude.status = "trabalhando";
  m.passar(0);
  m.passar(9 * MIN);
  assert.deepEqual(m.tipos(), []);
  m.claude.emit("parcial", "escrevendo");
  m.passar(9 * MIN);
  assert.deepEqual(m.tipos(), []);
  m.passar(MIN);
  assert.deepEqual(m.eventos, [{ tipo: "parada", projetoId: "loja", provedor: "claude", desde: 9 * MIN }]);
  m.passar(5 * MIN);
  assert.equal(m.eventos.length, 1); // não repete
  m.claude.emit("registro", { tipo: "ferramenta", texto: "Read a.ts" });
  m.passar(10 * MIN);
  assert.deepEqual(m.tipos(), ["parada", "parada"]);
});

test("caiu: mensagens reais dos motores no registro", () => {
  for (const t of ["Erro: Claude Code process exited with code 1", "O Codex fechou antes de terminar o turno.", "Erro do Antigravity: O agente encerrou (código 1).", "As ferramentas caíram, não consigo seguir."])
    assert.ok(ferramentaCaiu(t), t);
  assert.ok(!ferramentaCaiu("Limite atingido. Retoma sozinho às 14:00, na mesma conta."));
  const m = montar();
  m.codex.emit("registro", { tipo: "sistema", texto: "Codex saiu." });
  m.codex.emit("registro", { tipo: "ferramenta", texto: "Bash echo Codex saiu." }); // comando da IA não conta
  assert.deepEqual(m.eventos, [{ tipo: "caiu", projetoId: "loja", provedor: "codex", texto: "Codex saiu." }]);
});

test("estourou: tarefa com a IA trabalhando há 45 minutos", () => {
  const m = montar([tarefa({ id: "t1", estado: "fazendo", provedor: "claude" })]);
  m.claude.status = "trabalhando";
  m.passar(0);
  for (let i = 0; i < 4; i++) {
    m.claude.emit("parcial", "x"); // sem parada no meio
    m.passar(9 * MIN);
  }
  m.claude.emit("parcial", "x");
  m.passar(9 * MIN);
  assert.deepEqual(m.eventos, [{ tipo: "estourou", projetoId: "loja", provedor: "claude", tarefaId: "t1", ms: 45 * MIN }]);
  m.claude.emit("parcial", "x");
  m.passar(MIN);
  assert.equal(m.eventos.length, 1); // não repete
});

test("limite: sessão pausada pelo limite com tarefa avisa uma vez por pausa", () => {
  const m = montar([tarefa({ id: "t1", estado: "fazendo", provedor: "codex" })]);
  m.codex.status = "pausado_limite";
  m.passar(0);
  m.passar(MIN);
  assert.deepEqual(m.eventos, [{ tipo: "limite", projetoId: "loja", provedor: "codex", tarefaId: "t1" }]);
  m.passar(60 * MIN);
  assert.deepEqual(m.tipos(), ["limite"]); // pausada não é órfã
});

test("orfa: tarefa fazendo sem a IA trabalhando há 15 minutos; antiga avisa logo", () => {
  const tarefas = [tarefa({ id: "t1", estado: "fazendo", provedor: "claude" })];
  const m = montar(tarefas);
  m.claude.status = "trabalhando";
  m.passar(100 * MIN); // ocupada: não é órfã
  m.claude.status = "pronto";
  m.passar(14 * MIN);
  assert.ok(!m.tipos().includes("orfa"));
  m.passar(MIN);
  assert.deepEqual(m.eventos.filter((e) => e.tipo === "orfa"), [{ tipo: "orfa", projetoId: "loja", tarefaId: "t1", provedor: "claude", desde: 100 * MIN }]);

  const velha = montar([tarefa({ id: "t2", estado: "fazendo", provedor: "codex", atualizadaEm: 0 })]);
  velha.passar(20 * 60 * MIN); // app fechado: 20 horas sem IA
  assert.deepEqual(velha.tipos(), ["orfa"]);
});

test("parar de vigiar solta os eventos e o intervalo", () => {
  const m = montar();
  m.parar();
  assert.ok(m.cancelou());
  m.claude.emit("registro", { tipo: "sistema", texto: "Codex saiu." });
  m.claude.status = "trabalhando";
  m.passar(0);
  m.passar(60 * MIN);
  assert.deepEqual(m.eventos, []);
  assert.equal(m.claude.listenerCount("registro"), 0);
});

test("retomar e interromper param a sessão ocupada e pedem na mesma IA", async () => {
  const s = new SessaoFalsa("claude");
  s.status = "trabalhando";
  await retomar(s as unknown as Sessao);
  assert.equal(s.parou, 1);
  await interromperComResumo(s as unknown as Sessao);
  assert.equal(s.parou, 1); // já parada: só pede
  assert.deepEqual(s.enviados, [TEXTO_RETOMAR, TEXTO_RESUMO]);
});

test("decide e segue: sensível chama o dono, revisão fica feita com ressalva, dependência só chama sem saída", () => {
  const h = (tarefas: Tarefa[] = []) => ({ tentativas: 3, erro: "falhou", tarefas });
  assert.equal(decidirCaminhoSeguro(tarefa({ id: "a", titulo: "Ajustar checkout", area: ["src/x.ts"] }), h()).acao, "chamar_dono");
  assert.equal(decidirCaminhoSeguro(tarefa({ id: "a", titulo: "Mexer na tela", area: ["src/auth/sessao.ts"] }), h()).acao, "chamar_dono");
  const rev = decidirCaminhoSeguro(tarefa({ id: "a", titulo: "Revisão do código" }), h());
  assert.equal(rev.acao, "feita_com_ressalva");
  assert.match(rev.texto, /3 tentativas.*Último erro: falhou/);
  assert.equal(decidirCaminhoSeguro(tarefa({ id: "a", titulo: "Trocar a cor do botão" }), h()).acao, "pular_opcional");
  // Visto no teste real: critério citando "o comentário da primeira linha" marcava código de verdade como feito.
  const frete = tarefa({ id: "a", titulo: "Frete grátis a partir de R$ 150", criterio: "o comentário da primeira linha fala em R$ 150; passa no lint" });
  assert.equal(decidirCaminhoSeguro(frete, h()).acao, "pular_opcional");

  const base = tarefa({ id: "a", titulo: "Criar componente" });
  const filha = tarefa({ id: "b", depende: ["a"] });
  const neta = tarefa({ id: "c", depende: ["b"] });
  assert.equal(decidirCaminhoSeguro(base, h([base, filha, neta])).acao, "chamar_dono"); // nada mais anda
  const solta = tarefa({ id: "d" });
  assert.equal(decidirCaminhoSeguro(base, h([base, filha, neta, solta])).acao, "pular_opcional");
});

test("travou avisa travada e decisao", () => {
  const m = montar();
  const d = m.sup.travou("loja", tarefa({ id: "t9", titulo: "Deploy na VPS" }), { tentativas: 2, tarefas: [] });
  assert.equal(d.acao, "chamar_dono");
  assert.deepEqual(m.eventos, [
    { tipo: "travada", projetoId: "loja", tarefaId: "t9", tentativas: 2 },
    { tipo: "decisao", projetoId: "loja", tarefaId: "t9", texto: d.texto },
  ]);
});
