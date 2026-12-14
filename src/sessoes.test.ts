import { test } from "node:test";
import assert from "node:assert/strict";
import { tmpdir } from "node:os";
import type { Query, SDKMessage, Options } from "@anthropic-ai/claude-agent-sdk";
import { Sessao, ProjetoSessoes, MENSAGEM_RETOMADA, type Dependencias } from "./sessoes.js";
import type { Motor, OpcoesTurno, Provedor, RespostaPermissao, ResultadoTurno } from "./motores/contrato.js";
import { ambienteDoPerfil } from "./perfis.js";
import { criarMotorClaude } from "./motores/claude.js";
import type { EstadoProjetoSalvo, Perfil, Projeto } from "./config.js";
import type { Cobranca } from "./tipos.js";

const perfil: Perfil = { id: "pessoal", nome: "Pessoal", pasta: "C:\\perfis\\pessoal", provedor: "claude" };
const projeto = (cobranca?: Cobranca): Projeto => ({
  id: "loja",
  nome: "Loja",
  pasta: tmpdir(),
  prioridade: 1,
  agentes: [{ provedor: "claude", perfil: "pessoal", ...(cobranca && { cobranca }) }],
});
type QuerySdk = NonNullable<Parameters<typeof criarMotorClaude>[0]>;

/** Agente Claude com a query do SDK injetada no motor (o Motor é o ponto de injeção). */
const nova = (p: Projeto, pf: Perfil, salvo: EstadoProjetoSalvo = {}, { query, ...deps }: Dependencias & { query?: QuerySdk } = {}) =>
  new Sessao(p, p.agentes[0], pf, criarMotorClaude(query), salvo, deps);

/** query falsa: cada chamada emite as mensagens da vez e registra as opções recebidas. */
function queryFalsa(rodadas: Partial<SDKMessage>[][]) {
  const chamadas: { prompt: string; options?: Options }[] = [];
  const query = ((p: { prompt: string; options?: Options }) => {
    chamadas.push(p);
    const msgs = rodadas[chamadas.length - 1] ?? [];
    return (async function* () {
      for (const m of msgs) yield m as SDKMessage;
    })() as unknown as Query;
  }) as QuerySdk;
  return { query, chamadas };
}

function limite(info: Record<string, unknown>): Partial<SDKMessage> {
  return { type: "rate_limit_event", session_id: "s1", rate_limit_info: info } as Partial<SDKMessage>;
}

test("limite rejeitado pausa, agenda retomada e retoma na mesma conta", async () => {
  const resetSeg = Math.floor(Date.now() / 1000) + 3600;
  const { query, chamadas } = queryFalsa([
    [limite({ status: "rejected", resetsAt: resetSeg, utilization: 1 })],
    [{ type: "result", subtype: "success", is_error: false, result: "Feito.", session_id: "s1" } as Partial<SDKMessage>],
  ]);
  const agendados: { fn: () => void; ms: number }[] = [];
  const s = nova(projeto(), perfil, {}, { query, agendar: (fn, ms) => (agendados.push({ fn, ms }), () => {}) });
  const usos: [string, number][] = [];
  s.on("uso", (id: string, pct: number) => usos.push([id, pct]));

  await s.enviar("faz o checkout");

  assert.equal(s.status, "pausado_limite");
  assert.equal(s.pausadoAte, resetSeg * 1000);
  assert.equal(s.filaAtual[0], MENSAGEM_RETOMADA);
  assert.equal(s.perfil.id, "pessoal");
  assert.match(s.atividade, /^Retoma às \d\d:\d\d$/);
  assert.deepEqual(usos, [["pessoal", 100]]);
  assert.equal(agendados.length, 1);
  const esperado = resetSeg * 1000 - Date.now() + 60_000;
  assert.ok(Math.abs(agendados[0].ms - esperado) < 2000, `espera ${agendados[0].ms} perto de ${esperado}`);

  // Mensagem nova durante a pausa só entra na fila.
  await s.enviar("e depois o carrinho");
  assert.equal(chamadas.length, 1);
  assert.equal(s.filaAtual.length, 2);

  agendados[0].fn();
  await new Promise((r) => setImmediate(r));
  assert.ok(chamadas[1].prompt.startsWith(MENSAGEM_RETOMADA));
  assert.equal(chamadas[1].options?.env?.CLAUDE_CONFIG_DIR, perfil.pasta);
  assert.equal(chamadas[1].options?.permissionMode, "acceptEdits");
  assert.equal(s.perfil.id, "pessoal");
});

test("limite rejeitado com créditos extras liberados não pausa", async () => {
  const { query } = queryFalsa([
    [
      limite({ status: "rejected", resetsAt: Date.now() + 3_600_000, utilization: 97, overageStatus: "allowed" }),
      { type: "result", subtype: "success", is_error: false, result: "Feito.", session_id: "s1" } as Partial<SDKMessage>,
    ],
  ]);
  let agendou = false;
  const s = nova(projeto(), perfil, {}, { query, agendar: () => ((agendou = true), () => {}) });
  let uso = -1;
  s.on("uso", (_id: string, pct: number) => (uso = pct));

  await s.enviar("oi");

  assert.equal(s.status, "pronto");
  assert.equal(s.pausadoAte, undefined);
  assert.equal(agendou, false);
  assert.equal(uso, 97);
  assert.equal(s.atividade, "Feito.");
});

test("ambienteDoPerfil remove chaves e define CLAUDE_CONFIG_DIR", () => {
  process.env.ANTHROPIC_API_KEY = "x";
  process.env.ANTHROPIC_AUTH_TOKEN = "x";
  process.env.CLAUDE_CODE_OAUTH_TOKEN = "x";
  try {
    const env = ambienteDoPerfil(perfil);
    assert.equal(env.ANTHROPIC_API_KEY, undefined);
    assert.equal(env.ANTHROPIC_AUTH_TOKEN, undefined);
    assert.equal(env.CLAUDE_CODE_OAUTH_TOKEN, undefined);
    assert.equal(env.CLAUDE_CONFIG_DIR, perfil.pasta);
    assert.ok(env.PATH ?? env.Path, "mantém o resto do ambiente");
  } finally {
    delete process.env.ANTHROPIC_API_KEY;
    delete process.env.ANTHROPIC_AUTH_TOKEN;
    delete process.env.CLAUDE_CODE_OAUTH_TOKEN;
  }
});

test("modo api põe só a chave do cofre no ambiente; assinatura nunca", async () => {
  process.env.ANTHROPIC_API_KEY = "do-sistema";
  try {
    const { query, chamadas } = queryFalsa([[], []]);
    const lidas: string[] = [];
    const lerChave = (id: string) => (lidas.push(id), "sk-ant-do-cofre");
    const api = nova(projeto("api"), perfil, {}, { query, lerChave });
    await api.enviar("oi");
    assert.equal(chamadas[0].options?.env?.ANTHROPIC_API_KEY, "sk-ant-do-cofre");
    assert.equal(chamadas[0].options?.env?.CLAUDE_CONFIG_DIR, perfil.pasta);
    assert.deepEqual(lidas, ["loja"]);

    const assinatura = nova(projeto(), perfil, {}, { query, lerChave });
    await assinatura.enviar("oi");
    assert.equal(chamadas[1].options?.env?.ANTHROPIC_API_KEY, undefined);
    assert.deepEqual(lidas, ["loja"], "nem lê o cofre em modo assinatura");
    assert.equal(JSON.stringify(api.resumo()).includes("sk-ant"), false, "a chave não aparece no resumo");
  } finally {
    delete process.env.ANTHROPIC_API_KEY;
  }
});

test("modo api sem chave dá erro claro e não roda", async () => {
  const { query, chamadas } = queryFalsa([]);
  const s = nova(projeto("api"), perfil, {}, { query, lerChave: () => undefined });
  await s.enviar("oi");
  assert.equal(chamadas.length, 0);
  assert.equal(s.status, "erro");
  assert.match(s.atividade, /sem chave/);
  assert.equal(s.filaAtual.length, 1, "a mensagem fica na fila");
});

test("modo api não alimenta o uso da conta", async () => {
  const { query } = queryFalsa([[limite({ status: "allowed", utilization: 0.9 })]]);
  const s = nova(projeto("api"), perfil, {}, { query, lerChave: () => "sk-ant-x" });
  let emitiu = false;
  s.on("uso", () => (emitiu = true));
  await s.enviar("oi");
  assert.equal(emitiu, false);
});

test("pausa por limite sobrevive ao reinício do servidor e retoma na mesma conta", async () => {
  const resetSeg = Math.floor(Date.now() / 1000) + 3600;
  const { query } = queryFalsa([[limite({ status: "rejected", resetsAt: resetSeg, utilization: 1 })]]);
  const antes = nova(projeto(), perfil, {}, { query, agendar: () => () => {} });
  const salvos: ReturnType<Sessao["estadoSalvo"]>[] = [];
  antes.on("persistir", () => salvos.push(antes.estadoSalvo()));
  await antes.enviar("faz o checkout");
  await antes.enviar("e depois o carrinho");
  const salvo = JSON.parse(JSON.stringify(salvos.at(-1)));
  assert.deepEqual(salvo.pausa, { ate: resetSeg * 1000, fila: [MENSAGEM_RETOMADA, "e depois o carrinho"] });

  // Servidor reiniciado: nova Sessao a partir do estado.json.
  const depois = queryFalsa([[{ type: "result", subtype: "success", is_error: false, result: "Feito.", session_id: "s1" } as Partial<SDKMessage>]]);
  const agendados: (() => void)[] = [];
  const s = nova(projeto(), perfil, salvo, { query: depois.query, agendar: (fn) => (agendados.push(fn), () => {}) });
  assert.equal(s.status, "pausado_limite");
  assert.equal(s.pausadoAte, resetSeg * 1000);
  assert.equal(agendados.length, 1);
  agendados[0]();
  await new Promise((r) => setImmediate(r));
  assert.ok(depois.chamadas[0].prompt.startsWith(MENSAGEM_RETOMADA));
  assert.equal(depois.chamadas[0].options?.env?.CLAUDE_CONFIG_DIR, perfil.pasta);

  // Parar durante a pausa apaga a pausa salva.
  const p = nova(projeto(), perfil, salvo, { query: depois.query, agendar: () => () => {} });
  let ultimo = p.estadoSalvo();
  p.on("persistir", () => (ultimo = p.estadoSalvo()));
  p.parar();
  assert.equal(ultimo.pausa, undefined);
});

// ---------- Sessao genérica com Motor falso (igual para Claude, Codex e Antigravity) ----------

const contaCodex: Perfil = { id: "codex-a", nome: "Codex A", pasta: tmpdir(), provedor: "codex" };
const projetoCodex = (): Projeto => ({ id: "loja", nome: "Loja", pasta: tmpdir(), prioridade: 1, agentes: [{ provedor: "codex", perfil: "codex-a" }] });
type Roteiro = (op: OpcoesTurno) => Promise<ResultadoTurno>;

function motorFalso(provedor: Provedor = "codex", roteiro: Roteiro[] = []) {
  const turnos: OpcoesTurno[] = [];
  const m: Motor = {
    provedor,
    executarTurno: (op) => (turnos.push(op), (roteiro.shift() ?? (async () => ({ ok: true, resumo: "Feito." })))(op)),
    arquivoLogin: () => undefined,
    comandoLogin: () => ({ exe: "x", args: [], env: {} }),
    pastaPadrao: (id) => id,
  };
  return { m, turnos };
}

test("motor falso: fila, permissão com sempre e conversa retomada no turno seguinte", async () => {
  const respostas: RespostaPermissao[] = [];
  const { m, turnos } = motorFalso("codex", [
    async (op) => {
      op.eventos.sessao("conversa-1");
      op.eventos.ferramenta("shell", { command: "npm test" });
      respostas.push(await op.eventos.pedirPermissao({ ferramenta: "shell", resumo: "npm test", podeSempre: true }, op.sinal));
      op.eventos.texto("Testes passaram.");
      return { ok: true, resumo: "Testes passaram." };
    },
  ]);
  const p = projetoCodex();
  const s = new Sessao(p, p.agentes[0], contaCodex, m);
  const atencao: string[] = [];
  s.on("atencao", (motivo: string) => atencao.push(motivo));
  const turno = s.enviar("roda os testes");
  await s.enviar("depois o lint");
  await new Promise((r) => setImmediate(r));
  assert.equal(s.status, "aguardando_permissao");
  assert.equal(s.atividade, "Quer rodar npm test");
  assert.equal(s.filaAtual.length, 1, "a segunda mensagem espera na fila");
  const [pedido] = s.resumo().permissoes;
  assert.deepEqual({ ...pedido, id: "" }, { id: "", ferramenta: "shell", resumo: "npm test", podeSempre: true });
  assert.equal(s.responderPermissao("nada", true), false);
  assert.equal(s.responderPermissao(pedido.id, true, true), true);
  await turno;
  assert.deepEqual(respostas, [{ permitir: true, sempre: true }]);
  assert.deepEqual(
    turnos.map((t) => [t.texto, t.sessaoId, t.conta.id, t.pasta]),
    [
      ["roda os testes", undefined, "codex-a", tmpdir()],
      ["depois o lint", "conversa-1", "codex-a", tmpdir()],
    ],
  );
  assert.equal(s.status, "pronto");
  assert.deepEqual(atencao, ["permissao", "pronto", "pronto"]);
  assert.ok(s.log.some((e) => e.tipo === "ferramenta" && e.texto === "shell npm test"));
  assert.equal(s.resumo().provedor, "codex");
});

test("motor falso: parar durante a permissão nega, aborta o turno e não segue a fila", async () => {
  let sinal: AbortSignal | undefined;
  const respostas: RespostaPermissao[] = [];
  const { m, turnos } = motorFalso("antigravity", [
    async (op) => {
      sinal = op.sinal;
      respostas.push(await op.eventos.pedirPermissao({ ferramenta: "write", resumo: "a.ts", podeSempre: false }, op.sinal));
      return { ok: false, erro: "Interrompido." };
    },
  ]);
  const conta: Perfil = { ...contaCodex, provedor: "antigravity" };
  const p: Projeto = { ...projetoCodex(), agentes: [{ provedor: "antigravity", perfil: "codex-a" }] };
  const s = new Sessao(p, p.agentes[0], conta, m);
  const turno = s.enviar("um");
  await s.enviar("dois");
  await new Promise((r) => setImmediate(r));
  s.parar();
  await turno;
  assert.equal(sinal?.aborted, true);
  assert.deepEqual(respostas, [{ permitir: false }]);
  assert.equal(s.status, "parado");
  assert.equal(s.atividade, "Interrompido.");
  assert.equal(turnos.length, 1);
});

test("motor falso: limite recusado pausa e retoma na MESMA conta; sem horário pausa até retomar à mão", async () => {
  const renova = Date.now() + 3_600_000;
  const { m, turnos } = motorFalso("codex", [
    async (op) => {
      op.eventos.limite({ recusado: true, usoPercentual: 100, renovaEm: renova });
      return { ok: false, erro: "limite", limiteAtingido: true };
    },
  ]);
  const agendados: (() => void)[] = [];
  const p = projetoCodex();
  const s = new Sessao(p, p.agentes[0], contaCodex, m, {}, { agendar: (fn) => (agendados.push(fn), () => {}) });
  const usos: unknown[][] = [];
  s.on("uso", (...a: unknown[]) => usos.push(a));
  await s.enviar("faz o checkout");
  assert.equal(s.status, "pausado_limite");
  assert.equal(s.pausadoAte, renova);
  assert.deepEqual(usos, [["codex-a", 100, renova]]);
  assert.deepEqual(s.estadoSalvo().pausa, { ate: renova, fila: [MENSAGEM_RETOMADA] });
  agendados[0]();
  await new Promise((r) => setImmediate(r));
  assert.equal(turnos[1].texto, MENSAGEM_RETOMADA);
  assert.equal(turnos[1].conta.id, "codex-a", "retoma na mesma conta");
  assert.equal(s.perfil.id, "codex-a");

  const semHora = motorFalso("codex", [async () => ({ ok: false, erro: "sem cota", limiteAtingido: true })]);
  const t = new Sessao(p, p.agentes[0], contaCodex, semHora.m, {}, { agendar: () => () => {} });
  await t.enviar("oi");
  assert.equal(t.status, "pausado_limite");
  assert.equal(t.atividade, "Limite atingido");
  assert.equal(t.filaAtual[0], MENSAGEM_RETOMADA);
});

test("motor falso: cobrança api lê a chave do provedor do agente; erro do motor vira status erro", async () => {
  const { m, turnos } = motorFalso("codex", [async () => ({ ok: false, erro: "Erro: falhou\nlinha final" })]);
  const p: Projeto = { ...projetoCodex(), agentes: [{ provedor: "codex", perfil: "codex-a", cobranca: "api" }] };
  const lidas: string[] = [];
  const s = new Sessao(p, p.agentes[0], contaCodex, m, {}, { lerChave: (id, prov) => (lidas.push(`${id}:${prov}`), "sk-openai") });
  await s.enviar("oi");
  assert.deepEqual(lidas, ["loja:codex"]);
  assert.equal(turnos[0].chaveApi, "sk-openai");
  assert.equal(s.status, "erro");
  assert.equal(s.atividade, "linha final");
});

test("projeto com dois agentes: estado por provedor, status mais urgente, permissões juntas e evento com o agente", async () => {
  const contaClaude: Perfil = { ...perfil, pasta: tmpdir() };
  const pedidos: Roteiro = async (op) => {
    await op.eventos.pedirPermissao({ ferramenta: "shell", resumo: "ls", podeSempre: false }, op.sinal);
    return { ok: true, resumo: "Listei." };
  };
  const claude = motorFalso("claude");
  const codex = motorFalso("codex", [pedidos]);
  const p: Projeto = {
    id: "loja",
    nome: "Loja",
    pasta: tmpdir(),
    prioridade: 1,
    agentes: [
      { provedor: "claude", perfil: "pessoal" },
      { provedor: "codex", perfil: "codex-a", isolar: false },
    ],
  };
  const salvos: Partial<Record<Provedor, EstadoProjetoSalvo>> = { claude: { sessionId: "c-claude" }, codex: { sessionId: "c-codex" } };
  const ps = new ProjetoSessoes(p, {
    perfil: (id) => [contaClaude, contaCodex].find((x) => x.id === id),
    motor: (prov) => (prov === "claude" ? claude.m : codex.m),
    salvo: (prov) => salvos[prov],
  });
  const persistidos: string[] = [];
  ps.on("persistir", (a: InstanceType<typeof Sessao>) => persistidos.push(a.provedor));
  assert.deepEqual(
    ps.resumo().agentes.map((a) => [a.provedor, a.sessionId]),
    [
      ["claude", "c-claude"],
      ["codex", "c-codex"],
    ],
  );
  assert.equal(ps.resumo().sessionId, "c-claude", "campos antigos vêm do principal");

  const turno = ps.enviar("lista", "codex");
  await new Promise((r) => setImmediate(r));
  const r = ps.resumo();
  assert.equal(r.status, "aguardando_permissao");
  assert.equal(r.permissoes.length, 1);
  assert.equal(r.atividade, "Codex: Quer rodar ls");
  assert.ok(persistidos.includes("codex"));
  assert.equal(ps.responderPermissao(r.permissoes[0].id, true), true, "o id do pedido acha o agente");
  await turno;
  assert.equal(codex.turnos[0].sessaoId, "c-codex");
  assert.equal(claude.turnos.length, 0);
  assert.equal(ps.agente("codex")!.status, "pronto");
  assert.equal(ps.principal.status, "parado");
  assert.equal(ps.resumo().status, "pronto");
  assert.equal(ps.agente("codex")!.estadoSalvo().sessionId, "c-codex");
});

test("motor sem copiarConversa: troca manual de conta começa conversa nova e registra; provedor diferente é recusado", () => {
  const { m } = motorFalso("antigravity");
  assert.equal(m.copiarConversa, undefined);
  const a: Perfil = { id: "agy-a", nome: "Agy A", pasta: tmpdir(), provedor: "antigravity" };
  const b: Perfil = { id: "agy-b", nome: "Agy B", pasta: tmpdir(), provedor: "antigravity" };
  const p: Projeto = { ...projetoCodex(), agentes: [{ provedor: "antigravity", perfil: "agy-a" }] };
  const s = new Sessao(p, p.agentes[0], a, m, { sessionId: "conversa-velha" });
  assert.throws(() => s.trocarPerfil(contaCodex), /é do Codex; este agente é do Antigravity/);
  s.trocarPerfil(b);
  assert.equal(s.sessionId, undefined);
  assert.equal(s.perfil.id, "agy-b");
  assert.equal(p.agentes[0].perfil, "agy-b");
  assert.ok(s.log.some((e) => e.tipo === "sistema" && e.texto.includes("inicia uma conversa nova")));
});

test("status do projeto: agente trabalhando vem antes de pausado e em espera; pedido e erro vêm antes dele", () => {
  const contaCodex: Perfil = { id: "codex-a", nome: "Codex A", pasta: tmpdir(), provedor: "codex" };
  const p: Projeto = {
    id: "dois",
    nome: "Dois",
    pasta: tmpdir(),
    prioridade: 1,
    agentes: [
      { provedor: "claude", perfil: "pessoal" },
      { provedor: "codex", perfil: "codex-a" },
    ],
  };
  const ps = new ProjetoSessoes(p, { perfil: (id) => [perfil, contaCodex].find((x) => x.id === id), motor: (prov) => motorFalso(prov).m });
  const [a, b] = ps.agentes;
  const caso = (x: Sessao["status"], y: Sessao["status"]) => ((a.status = x), (b.status = y), ps.resumo().status);
  assert.equal(caso("pausado_limite", "trabalhando"), "trabalhando");
  assert.equal(caso("em_espera", "trabalhando"), "trabalhando");
  assert.equal(caso("erro", "trabalhando"), "erro");
  assert.equal(caso("trabalhando", "aguardando_permissao"), "aguardando_permissao");
  assert.equal(caso("pausado_limite", "pronto"), "pausado_limite");
});

test("R3-01: depois do aviso de limite o turno segue contando; Parar + nova mensagem não abre 2º turno", async () => {
  let soltar!: () => void;
  const { m, turnos } = motorFalso("codex", [
    async (op) => {
      op.eventos.limite({ recusado: true, renovaEm: Date.now() + 3_600_000 });
      await new Promise<void>((r) => (soltar = r)); // o motor ainda não devolveu o turno
      return { ok: false, erro: "limite", limiteAtingido: true };
    },
  ]);
  const p = projetoCodex();
  const s = new Sessao(p, p.agentes[0], contaCodex, m, {}, { agendar: () => () => {} });
  const turno1 = s.enviar("um");
  await new Promise((r) => setImmediate(r));
  assert.equal(s.status, "pausado_limite");
  assert.equal(s.ocupado, true, "o turno ainda roda");
  assert.throws(() => s.trocarPerfil({ ...contaCodex, id: "codex-b", nome: "Codex B" }), /Pare o projeto antes/);
  s.parar();
  assert.equal(s.ocupado, true);
  await s.enviar("dois");
  assert.equal(turnos.length, 1, "nada de turno simultâneo");
  assert.throws(() => s.trocarPerfil({ ...contaCodex, id: "codex-b", nome: "Codex B" }), /Pare o projeto antes/);
  soltar();
  await turno1;
  assert.deepEqual(
    turnos.map((t) => [t.texto, t.conta.id]),
    [
      ["um", "codex-a"],
      ["dois", "codex-a"],
    ],
  );
  assert.equal(s.status, "pronto", "o fim do turno antigo não pisa no estado do novo");
  assert.equal(s.ocupado, false);
});

test("R3-03: pausa sem horário é salva, sobrevive ao reinício e Retomar segue a fila na MESMA conta", async () => {
  const { m } = motorFalso("antigravity", [async () => ({ ok: false, erro: "sem cota", limiteAtingido: true })]);
  const conta: Perfil = { ...contaCodex, provedor: "antigravity" };
  const p: Projeto = { ...projetoCodex(), agentes: [{ provedor: "antigravity", perfil: "codex-a" }] };
  const agendados: (() => void)[] = [];
  const antes = new Sessao(p, p.agentes[0], conta, m, {}, { agendar: (fn) => (agendados.push(fn), () => {}) });
  let salvo = antes.estadoSalvo();
  antes.on("persistir", () => (salvo = antes.estadoSalvo()));
  await antes.enviar("faz o checkout");
  await antes.enviar("e o carrinho");
  assert.equal(antes.status, "pausado_limite");
  assert.deepEqual(salvo.pausa, { ate: 0, fila: [MENSAGEM_RETOMADA, "e o carrinho"] });
  assert.throws(() => new Sessao(p, p.agentes[0], conta, m).retomar(), /não está pausado/);

  // Reinício: volta pausado, sem agendar nada.
  const depois = motorFalso("antigravity");
  const s = new Sessao(p, p.agentes[0], conta, depois.m, JSON.parse(JSON.stringify(salvo)), { agendar: (fn) => (agendados.push(fn), () => {}) });
  assert.equal(s.status, "pausado_limite");
  assert.equal(agendados.length, 0);
  let ultimo = s.estadoSalvo();
  s.on("persistir", () => (ultimo = s.estadoSalvo()));
  s.retomar();
  await new Promise((r) => setImmediate(r));
  await new Promise((r) => setImmediate(r));
  assert.deepEqual(
    depois.turnos.map((t) => [t.texto, t.conta.id]),
    [
      [MENSAGEM_RETOMADA, "codex-a"],
      ["e o carrinho", "codex-a"],
    ],
  );
  assert.equal(s.perfil.id, "codex-a");
  assert.equal(s.status, "pronto");
  assert.equal(ultimo.pausa, undefined);

  // Parar a pausa sem horário também tira a pausa salva.
  const q = new Sessao(p, p.agentes[0], conta, depois.m, JSON.parse(JSON.stringify(salvo)));
  let doQ = q.estadoSalvo();
  q.on("persistir", () => (doQ = q.estadoSalvo()));
  q.parar();
  assert.equal(doQ.pausa, undefined);
});

test("R4-08: depois de um erro a fila fica parada e segue, na ordem, com a próxima mensagem", async () => {
  const { m, turnos } = motorFalso("codex", [async () => ({ ok: false, erro: "Erro: caiu" })]);
  const p = projetoCodex();
  const s = new Sessao(p, p.agentes[0], contaCodex, m);
  const turno = s.enviar("primeira");
  await s.enviar("segunda");
  await turno;
  assert.equal(s.status, "erro");
  assert.deepEqual(s.filaAtual, ["segunda"]);
  assert.equal(turnos.length, 1);
  await s.enviar("terceira");
  assert.deepEqual(
    turnos.map((t) => t.texto),
    ["primeira", "segunda", "terceira"],
  );
  assert.equal(s.status, "pronto");
});

test("autor de cada entrada e arquivo em que o agente mexe agora", async () => {
  let arquivoNoTurno: string | undefined;
  const { m } = motorFalso("codex", [
    async (op) => {
      op.eventos.ferramenta("apply_patch", { arquivos: ["src/a.ts", "src/b.ts"] });
      arquivoNoTurno = s.resumo().arquivo;
      op.eventos.ferramenta("shell", { comando: "npm test", pasta: op.pasta }); // comando não troca o arquivo
      op.eventos.texto("Feito.");
      return { ok: true, resumo: "Feito." };
    },
  ]);
  const p = projetoCodex();
  const s = new Sessao(p, p.agentes[0], contaCodex, m);
  await s.enviar("corrige", "coordenador");
  assert.equal(arquivoNoTurno, "src/a.ts");
  assert.equal(s.resumo().arquivo, undefined, "o arquivo some quando o turno acaba");
  assert.deepEqual(
    s.log.map((e) => [e.tipo, e.autor, e.arquivo]),
    [
      ["voce", "coordenador", undefined],
      ["ferramenta", "codex", "src/a.ts"],
      ["ferramenta", "codex", undefined],
      ["claude", "codex", undefined],
    ],
  );
  s.registrar("sistema", "x");
  assert.equal(s.log.at(-1)!.autor, "sistema");
});

test("aviso de limite: avisa com a conta e a hora, e sem clique nada troca de conta", async () => {
  const renova = Date.now() + 3_600_000;
  const { m, turnos } = motorFalso("codex", [
    async (op) => {
      op.eventos.limite({ recusado: true, usoPercentual: 100, renovaEm: renova });
      return { ok: false, erro: "limite", limiteAtingido: true };
    },
  ]);
  const agendados: (() => void)[] = [];
  const p = projetoCodex();
  const s = new Sessao(p, p.agentes[0], contaCodex, m, {}, { agendar: (fn) => (agendados.push(fn), () => {}) });
  const avisos: string[][] = [];
  s.on("atencao", (motivo: string, texto: string) => avisos.push([motivo, texto]));
  await s.enviar("faz o checkout");
  const limite = avisos.filter(([motivo]) => motivo === "limite");
  assert.equal(limite.length, 1);
  assert.match(limite[0][1], /^Loja atingiu o limite da conta Codex A\. Renova às \d\d:\d\d\. Escolha como seguir\.$/);

  // Sem resposta do dono: várias voltas do laço de eventos e nada muda.
  for (let i = 0; i < 5; i++) await new Promise((r) => setImmediate(r));
  assert.equal(s.status, "pausado_limite");
  assert.equal(s.perfil.id, "codex-a");
  assert.equal(turnos.length, 1);
  assert.deepEqual(s.filaAtual, [MENSAGEM_RETOMADA]);

  agendados[0]();
  await new Promise((r) => setImmediate(r));
  assert.equal(turnos[1].conta.id, "codex-a", "renovou: retoma na mesma conta");
  assert.equal(avisos.filter(([motivo]) => motivo === "limite").length, 1, "um aviso por pausa");
});

test("orquestrador novo: grafo vai para a IA e reindexa a pasta principal depois de editar", async () => {
  const editar = { type: "assistant", parent_tool_use_id: null, session_id: "s1", message: { content: [{ type: "tool_use", id: "t1", name: "Edit", input: { file_path: "a.ts", old_string: "a", new_string: "b" } }] } } as unknown as Partial<SDKMessage>;
  const fim = { type: "result", subtype: "success", is_error: false, result: "Feito.", session_id: "s1" } as Partial<SDKMessage>;
  const indexados: string[] = [];
  const grafo = { servidorMcp: () => ({ command: "C:\\g\\cbm.exe", args: ["--tool-profile", "scout"], env: { CBM_CACHE_DIR: "C:\\i" } }), indexar: async (p: string) => (indexados.push(p), true) };

  const { query, chamadas } = queryFalsa([[editar, fim], [fim]]);
  const p = { ...projeto(), orquestradorNovo: true };
  const s = nova(p, perfil, {}, { query, grafo });
  await s.enviar("muda o a");
  const op = chamadas[0].options as any;
  assert.deepEqual(op.mcpServers.grafo, { type: "stdio", command: "C:\\g\\cbm.exe", args: ["--tool-profile", "scout"], env: { CBM_CACHE_DIR: "C:\\i" } });
  assert.ok(op.allowedTools.includes("mcp__grafo"));
  assert.deepEqual(indexados, [p.pasta]);
  await s.enviar("só pergunta"); // sem edição: não reindexa
  assert.deepEqual(indexados, [p.pasta]);

  const desligado = queryFalsa([[editar, fim]]);
  await nova(projeto(), perfil, {}, { query: desligado.query, grafo }).enviar("muda o a");
  assert.equal((desligado.chamadas[0].options as any).mcpServers?.grafo, undefined);
  assert.deepEqual(indexados, [p.pasta]);
});
