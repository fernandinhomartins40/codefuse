import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Motor, OpcoesTurno, Provedor, ResultadoTurno } from "../motores/contrato.js";
import type { Perfil, Projeto } from "../config.js";
import type { EventoWs, ResultadoPortao, Tarefa } from "../tipos.js";
import type { EventoSupervisor, ModoPortao } from "./contratos.js";

process.env.PAINEL_DADOS = mkdtempSync(join(tmpdir(), "painel-coord-novo-"));
const { criarCoordenadorNovo, lerPlanoNovo, sequenciarAreas, areasCruzam, INSTRUCOES_PLANEJADOR, REGRAS_TAREFA, LINHA_GRAFO, ARQUIVADA, ESPERA_CONFLITO } = await import("./coordenador-novo.js");
const { criarCoordenador } = await import("../coordenador.js");
const { ProjetoSessoes } = await import("../sessoes.js");
const { listarTarefas, criarTarefa } = await import("../plano.js");
const { decidirCaminhoSeguro, TEXTO_RETOMAR } = await import("./supervisor.js");

const MAPA = "# Mapa do projeto\n## Visão\nLoja de café.\n## Áreas\n- `src/` → tudo\n## Comandos\n- testes: `npm test`";
const OK_RELATO: ResultadoTurno = { ok: true, resumo: "Pronto.\nFeito: mudei o que pediu\nFalta: nada" };
const verde = (): ResultadoPortao => ({ etapas: [{ nome: "testes", ok: true, ms: 1 }], quando: 1 });
const vermelho = (erro: string): ResultadoPortao => ({ etapas: [{ nome: "testes", ok: false, ms: 1, erro, saida: `linha 1\n${erro}\nfim da saída` }], quando: 1 });

function motorFalso(provedor: Provedor) {
  const m = {
    turnos: [] as OpcoesTurno[],
    segurar: false,
    liberar: () => {},
    responder: (_op: OpcoesTurno): ResultadoTurno => OK_RELATO,
    motor: {} as Motor,
  };
  m.motor = {
    provedor,
    async executarTurno(op: OpcoesTurno) {
      m.turnos.push(op);
      if (m.segurar) await new Promise<void>((r) => (m.liberar = r));
      return m.responder(op);
    },
    arquivoLogin: () => undefined,
    comandoLogin: () => ({ exe: "x", args: [], env: {} }),
    pastaPadrao: (id: string) => id,
  } as Motor;
  return m;
}

let seq = 0;
interface Opcoes {
  planos?: string[]; // respostas do planejador Claude, em ordem
  portao?: (pasta: string, modo: ModoPortao) => ResultadoPortao;
  juntar?: (tarefa: Tarefa) => { estado: string; ramo?: string; commit?: string; arquivos?: string[] };
  finalizar?: () => { enviado: boolean; commit?: string; erro?: string; precisaPortao?: boolean };
  claudeIndisponivel?: boolean;
  mainAFrente?: boolean;
  isolar?: boolean; // as IAs trabalham em cópias isoladas (junção entra)
  chave?: boolean;
  mesmo?: { id: string; pasta: string }; // reabre o mesmo projeto (reinício do app)
  supervisor?: boolean; // usa o supervisor real em vez do falso
  real?: string; // pasta de um repositório git real: cópias, junção e git de verdade
  salvo?: (provedor: Provedor) => Record<string, unknown>; // estado salvo das sessões (reinício com pausa)
}

function montar(o: Opcoes = {}) {
  const pasta = o.real ?? o.mesmo?.pasta ?? mkdtempSync(join(tmpdir(), "coord-novo-proj-"));
  const perfis: Perfil[] = [
    { id: "pessoal", nome: "Pessoal", pasta, provedor: "claude" },
    { id: "gpt", nome: "ChatGPT", pasta, provedor: "codex" },
  ];
  const projeto: Projeto = {
    id: o.mesmo?.id ?? `novo-${++seq}`,
    nome: "Café",
    pasta,
    prioridade: 1,
    orquestradorNovo: o.chave ?? true,
    agentes: [
      { provedor: "claude", perfil: "pessoal", ...(!o.real && { isolar: false }) },
      { provedor: "codex", perfil: "gpt", ...(!o.real && { isolar: false }) },
    ],
  };
  const motores = { claude: motorFalso("claude"), codex: motorFalso("codex") };
  const p = new ProjetoSessoes(projeto, {
    perfil: (id) => perfis.find((x) => x.id === id),
    motor: (x) => motores[x as "claude" | "codex"]?.motor,
    salvo: o.salvo as never,
    sessao: { grafo: { servidorMcp: () => undefined, indexar: async () => {} } } as never,
  });
  if (o.isolar) for (const s of p.agentes) s.copia = mkdtempSync(join(tmpdir(), `copia-${s.provedor}-`));
  const sessoes = new Map([[projeto.id, p]]);
  const planos = [...(o.planos ?? [])];
  const r = {
    eventos: [] as EventoWs[],
    planejados: [] as string[],
    pensados: [] as { sistema: string; usuario: string; forte?: boolean }[],
    portoes: [] as { pasta: string; modo: ModoPortao }[],
    mapaDe: [] as (string | undefined)[],
    juntados: [] as string[],
    finalizados: [] as { push: boolean; portao: ResultadoPortao }[],
    renovadas: [] as string[],
    usos: [] as Record<string, unknown>[],
    mapas: { gerar: 0, atualizar: 0 },
    ouvinte: (_e: EventoSupervisor) => {},
    travadas: 0,
    sobras: [] as { copia: string; msg: string }[],
  };
  const c = criarCoordenadorNovo({
    sessoes,
    transmitir: (e) => r.eventos.push(e),
    pensar: () => async (sistema, usuario, _json, forte) => {
      r.pensados.push({ sistema, usuario, forte });
      return planos.shift() ?? "{}";
    },
    planejarClaude: async (_pasta, conta, texto) => {
      assert.equal(conta.id, "pessoal"); // a conta do agente Claude do projeto, nunca outra
      r.planejados.push(texto);
      if (o.claudeIndisponivel) return { ok: false, erro: "Claude no limite." };
      return { ok: true, texto: planos.shift() ?? "{}", uso: { tokensEntrada: 1000, tokensSaida: 100, usd: 0.05 } };
    },
    mapa: {
      ler: () => ({ texto: MAPA, geradoEm: 1 }),
      gerar: async () => (r.mapas.gerar++, { texto: MAPA, geradoEm: 1 }),
      atualizar: async () => (r.mapas.atualizar++, { texto: MAPA, geradoEm: 2 }),
    },
    portao: {
      comandos: async () => [],
      rodar: async (pasta, modo, _limite, mapaDe) => {
        r.portoes.push({ pasta, modo });
        r.mapaDe.push(mapaDe);
        return (o.portao ?? verde)(pasta, modo);
      },
    },
    juncao: o.real ? undefined : {
      juntar: async (_alvo, _plano, tarefa) => {
        r.juntados.push(tarefa.titulo);
        return o.juntar ? o.juntar(tarefa) : { estado: "juntada", ramo: "fuseco/plano-x", commit: "c0ffee00" };
      },
      finalizar: async (_alvo, _plano, x) => {
        r.finalizados.push(x);
        return o.finalizar ? o.finalizar() : { enviado: true, commit: "abc12345def" };
      },
      renovarCopia: async (_alvo, copia) => (r.renovadas.push(copia), true),
    },
    grafo: { servidorMcp: () => ({ command: "grafo", args: [] }) },
    supervisor: {
      vigiar: () => () => {},
      aoEvento: (fn) => ((r.ouvinte = fn), () => {}),
      travou: (_id, t, h) => (r.travadas++, decidirCaminhoSeguro(t, h)),
    },
    economia: {
      registrar: (u) => void r.usos.push({ ...u }),
      total: () => ({ tokens: 12_000, usd: 0.31 }),
      montarPedido: (fixo, variavel) => `${fixo}\n\n${variavel}`,
    },
    passagem: async (_pasta, relato) => `Relato da tarefa anterior:\n${relato}`,
    git: o.real ? undefined : {
      cabeca: async () => "base123",
      trazerRamo: async () => true,
      integracao: async () => join(pasta, "integracao"),
      mainAFrente: async () => !!o.mainAFrente,
      guardarSobra: async (copia, msg) => (r.sobras.push({ copia, msg }), true),
    },
  });
  const falas = () => p.linha.filter((e) => e.autor === "coordenador" && e.tipo !== "voce").map((e) => e.texto);
  const tarefas = () => listarTarefas(projeto.id);
  return { c, p, id: projeto.id, pasta, motores, r, falas, tarefas, planos };
}

async function esperar(cond: () => boolean, ms = 3000) {
  const fim = Date.now() + ms;
  while (!cond()) {
    if (Date.now() > fim) throw new Error("tempo esgotado");
    await new Promise((r) => setTimeout(r, 5));
  }
}
const fechou = (m: ReturnType<typeof montar>, ms?: number) => esperar(() => m.falas().some((f) => /^Plano (pronto|fechado)/.test(f)), ms).catch((e) => (console.error(m.falas().join("\n---\n")), Promise.reject(e)));

const nova = (titulo: string, x: Record<string, unknown> = {}) => ({ titulo, objetivo: `Objetivo de ${titulo}`, area: [`src/${titulo}.ts`], criterio: "o teste passa", verificacao: "npm test", ia: "claude", depende: [], ...x });
const plano = (novas: unknown[], extra: Record<string, unknown> = {}) => JSON.stringify({ resposta: "Certo.", perguntas: [], acoes: { manter: [], mudar: [], cancelar: [], novas, ...extra } });

test("lerPlanoNovo: valida campos, IA inventada some, depende só para trás, ids do plano vivo ficam como texto", () => {
  const r = lerPlanoNovo(
    "```json\n" +
      JSON.stringify({
        resposta: "ok",
        perguntas: ["a", "b", "c"],
        acoes: {
          manter: ["abcd1234"],
          mudar: [{ id: "abcd1234", titulo: "Novo", ia: "gemini" }, { titulo: "sem id" }],
          cancelar: ["ffff0000"],
          novas: [nova("a", { depende: [1, 2] }), nova("b", { ia: "codex", depende: [1, "abcd1234", 5], area: "não é lista" }), { objetivo: "sem título" }],
        },
      }) +
      "\n```",
  );
  assert.equal(r.perguntas.length, 2);
  assert.deepEqual(r.acoes.manter, ["abcd1234"]);
  assert.deepEqual(r.acoes.mudar, [{ id: "abcd1234", titulo: "Novo" }]);
  assert.equal(r.acoes.novas.length, 2);
  assert.deepEqual(r.acoes.novas[0].depende, []);
  assert.deepEqual(r.acoes.novas[1].depende, [1, "abcd1234"]);
  assert.equal(r.acoes.novas[1].ia, "codex");
  assert.equal(r.acoes.novas[1].area, undefined);
  assert.throws(() => lerPlanoNovo("sem json"));
});

test("áreas: mesmo arquivo ou pasta que contém a outra cruzam; a que já anda vai primeiro; sem ciclo", () => {
  assert.ok(areasCruzam(["src/"], ["src\\a.ts"]));
  assert.ok(areasCruzam(["./src/a.ts"], ["src/a.ts"]));
  assert.ok(!areasCruzam(["src/ab"], ["src/a"]));
  assert.ok(!areasCruzam([], ["src"]));
  const t = (id: string, area: string[], estado: Tarefa["estado"] = "falta", depende?: string[]): Tarefa => ({ id, titulo: id, estado, area, depende, criadaEm: 0, atualizadaEm: 0 });
  const m = sequenciarAreas([t("a", ["src/x"]), t("b", ["src/x/y.ts"], "fazendo"), t("c", ["web"]), t("d", ["src/x/z.ts"], "falta", ["a"])]);
  assert.deepEqual(m.get("a"), ["b"]);
  assert.equal(m.has("d"), false); // já depende de "a", que agora depende de "b": nada a acrescentar
  assert.equal(m.has("c"), false);
});

test("pedido vira plano válido e começa sozinho; tarefas antigas são arquivadas; pedido da tarefa tem regras, mapa, grafo, relato e campos", async () => {
  const m = montar({ planos: [plano([nova("rodape", { naoTocar: ["src/pagamento"] })])] });
  const velha = criarTarefa(m.id, { titulo: "Tarefa de um plano antigo", plano: "velho" });
  await m.c.receber(m.id, "corrige o rodapé");

  assert.ok(m.r.planejados[0].startsWith(INSTRUCOES_PLANEJADOR));
  assert.match(m.r.planejados[0], /MAPA DO PROJETO:\n# Mapa do projeto[\s\S]*PLANO VIVO \(tarefas abertas\):\n\(vazio\)[\s\S]*PEDIDO DO DONO:\ncorrige o rodapé/);
  assert.equal(m.tarefas().find((t) => t.id === velha.id)!.motivo, ARQUIVADA);
  await fechou(m);
  const t = m.tarefas().find((x) => x.titulo === "rodape")!;
  assert.equal(t.estado, "feito");
  assert.equal(t.objetivo, "Objetivo de rodape");
  assert.deepEqual(t.portao?.etapas.map((e) => e.ok), [true]);
  assert.equal(m.motores.claude.turnos.length, 1);
  const pedido = m.motores.claude.turnos[0].texto;
  assert.ok(pedido.startsWith(REGRAS_TAREFA));
  assert.ok(pedido.includes(LINHA_GRAFO));
  assert.match(pedido, /Feito: [\s\S]*Falta: [\s\S]*TAREFA \w{8}: rodape\nObjetivo: Objetivo de rodape\nÁrea \(pode mexer\): src\/rodape\.ts\nNão tocar: src\/pagamento\nPronto quando: o teste passa\nVerificação: npm test/);
  assert.deepEqual(m.r.portoes, [{ pasta: m.pasta, modo: "rapido" }]);
  assert.equal(m.r.juntados.length, 0); // sem cópia isolada o trabalho já está na pasta: nada a juntar nem enviar
  assert.equal(m.r.finalizados.length, 0);
  assert.equal(m.r.mapas.atualizar, 1);
  assert.ok(m.r.usos.some((u) => u.plano === t.plano && u.provedor === "claude" && u.usd === 0.05)); // o planejador conta no plano
  assert.match(m.falas().at(-1)!, /^Plano pronto: a tarefa foi feita e passou no portão\. Gasto do plano: 12 mil tokens, US\$ 0,31\./);
  assert.ok(m.r.eventos.some((e) => e.tipo === "atencao"));
});

test("pedido novo muda o plano vivo sem duplicar: mantém, muda, cancela e acrescenta no mesmo plano", async () => {
  const m = montar({ planos: [plano([nova("a"), nova("b", { depende: [1] }), nova("c", { depende: [1] })])] });
  m.motores.claude.segurar = true;
  await m.c.receber(m.id, "faz a, b e c");
  const [a, b, c] = m.tarefas();
  assert.equal(a.estado, "fazendo");
  m.planos.push(plano([nova("d", { ia: "codex", area: ["web/d.ts"] })], { manter: [a.id.slice(0, 8)], mudar: [{ id: b.id.slice(0, 8), titulo: "b azul" }], cancelar: [c.id.slice(0, 8), a.id.slice(0, 8)] }));
  await m.c.receber(m.id, "o b agora é azul, tira o c e faz o d");
  assert.match(m.r.planejados[1], new RegExp(`id ${a.id.slice(0, 8)} \\| fazendo \\| a[\\s\\S]*id ${b.id.slice(0, 8)} \\| falta \\| b`));
  const ts = m.tarefas();
  assert.deepEqual(ts.map((t) => t.titulo), ["a", "b azul", "d"]); // c saiu; a (andando) não se cancela no meio
  assert.ok(ts.every((t) => t.plano === a.plano));
  assert.equal(ts.find((t) => t.titulo === "d")!.estado, "fazendo"); // o codex estava livre: começou sozinho
  await esperar(() => m.motores.claude.turnos.length === 1);
  m.motores.claude.segurar = false;
  m.motores.claude.liberar();
  await fechou(m);
  assert.deepEqual(m.tarefas().map((t) => t.estado), ["feito", "feito", "feito"]);
});

test("áreas cruzadas viram sequência: só uma IA anda de cada vez naquela pasta", async () => {
  const m = montar({ planos: [plano([nova("x", { area: ["src/x"] }), nova("y", { ia: "codex", area: ["src/x/y.ts"] })])] });
  m.motores.claude.segurar = true;
  await m.c.receber(m.id, "mexe em x e em y");
  const [x, y] = m.tarefas();
  assert.deepEqual(y.depende, [x.id]);
  await esperar(() => m.motores.claude.turnos.length === 1);
  assert.equal(m.motores.codex.turnos.length, 0);
  m.motores.claude.liberar();
  await fechou(m);
  assert.equal(m.motores.codex.turnos.length, 1);
  assert.match(m.motores.codex.turnos[0].texto, /O QUE AS TAREFAS ANTERIORES DEIXARAM:\nRelato da tarefa anterior:\nmudei o que pediu/);
});

test("portão vermelho devolve o erro exato à mesma IA e retenta até passar", async () => {
  let n = 0;
  const m = montar({ planos: [plano([nova("a")])], portao: () => (++n === 1 ? vermelho("src/a.ts(3,1): error TS2304: Cannot find name 'x'.") : verde()) });
  await m.c.receber(m.id, "faz a");
  await fechou(m);
  assert.equal(m.motores.claude.turnos.length, 2);
  assert.match(m.motores.claude.turnos[1].texto, /Erro exato:\nO portão \(testes\) falhou: src\/a\.ts\(3,1\): error TS2304: Cannot find name 'x'\.\nÚltimas linhas:\nlinha 1\n[\s\S]*fim da saída/);
  assert.equal(m.tarefas()[0].estado, "feito");
});

test("esgotado: 3 vezes na mesma IA, 1 na outra, o supervisor decide e o plano segue", async () => {
  const m = montar({ planos: [plano([nova("a")])], portao: () => vermelho("falhou o teste") });
  await m.c.receber(m.id, "faz a");
  await fechou(m);
  assert.equal(m.motores.claude.turnos.length, 3);
  assert.equal(m.motores.codex.turnos.length, 1);
  assert.match(m.motores.codex.turnos[0].texto, /O Claude tentou esta tarefa e não passou/);
  assert.equal(m.r.travadas, 1);
  const t = m.tarefas()[0];
  assert.equal(t.estado, "bloqueado");
  assert.match(t.decisao!, /Travou depois de 4 tentativas/);
  assert.match(m.falas().at(-1)!, /^Plano fechado: 0 de 1 tarefas feitas; 1 travou\.[\s\S]*Decisões tomadas:\n- "a": Travou/);
});

test("conflito na junção vira tarefa para a IA da segunda parte; resolvido, entra no ramo e sobe", async () => {
  let n = 0;
  const m = montar({
    isolar: true,
    planos: [plano([nova("a"), nova("b", { depende: [1] })])],
    juntar: () => {
      if (++n === 2) {
        // P6: até a resolução juntar, "a" não está feita: espera, e "b" (que depende dela) não andou.
        const a = m.tarefas().find((t) => t.titulo === "a")!;
        assert.equal(a.estado, "bloqueado");
        assert.equal(a.motivo, ESPERA_CONFLITO);
        assert.equal(m.tarefas().find((t) => t.titulo === "b")!.estado, "falta");
      }
      return n === 1 ? { estado: "conflito", ramo: "fuseco/plano-x", arquivos: ["src/a.ts"] } : { estado: "juntada", ramo: "fuseco/plano-x", commit: "c1" };
    },
  });
  await m.c.receber(m.id, "faz a e b");
  await fechou(m);
  const ts = m.tarefas();
  const resolver = ts.find((t) => t.titulo === "Resolver conflito em src/a.ts")!;
  assert.ok(resolver);
  assert.equal(resolver.provedor, "claude");
  assert.match(resolver.objetivo!, /git merge fuseco\/plano-x/);
  assert.ok(ts.find((t) => t.titulo === "b")!.depende!.includes(resolver.id)); // b espera a resolução
  assert.deepEqual(m.r.juntados, ["a", "Resolver conflito em src/a.ts", "b"]);
  assert.equal(m.r.finalizados.length, 1);
  const a = m.tarefas().find((t) => t.titulo === "a")!;
  assert.equal(a.estado, "feito"); // virou feita quando a resolução juntou
  assert.equal(a.juncao?.estado, "enviada");
  assert.ok(!m.r.sobras.some((x) => x.msg.includes('"a"'))); // a resolução usa a cópia com o trabalho que conflitou
});

test("fim do plano: portão completo verde na integração chama finalizar com push e renova as cópias", async () => {
  const m = montar({ isolar: true, planos: [plano([nova("a")])] });
  await m.c.receber(m.id, "faz a");
  await fechou(m);
  assert.deepEqual(m.r.portoes.at(-1), { pasta: join(m.pasta, "integracao"), modo: "completo" });
  assert.equal(m.r.finalizados.length, 1);
  assert.equal(m.r.finalizados[0].push, true);
  assert.equal(m.tarefas()[0].juncao?.estado, "enviada");
  assert.equal(m.r.renovadas.length, 2);
  assert.match(m.falas().at(-1)!, /Subiu para a main no commit abc12345\./);
});

test("main andou: precisaPortao roda o portão completo de novo e chama finalizar outra vez", async () => {
  let n = 0;
  const m = montar({ isolar: true, planos: [plano([nova("a")])], finalizar: () => (++n === 1 ? { enviado: false, precisaPortao: true, erro: "A main andou" } : { enviado: true, commit: "feed1234" }) });
  await m.c.receber(m.id, "faz a");
  await fechou(m);
  assert.equal(m.r.portoes.filter((x) => x.modo === "completo").length, 2);
  assert.equal(m.r.finalizados.length, 2);
  assert.match(m.falas().at(-1)!, /Subiu para a main no commit feed1234/);
});

test("main local do dono à frente do origin: não envia e avisa", async () => {
  const m = montar({ isolar: true, mainAFrente: true, planos: [plano([nova("a")])] });
  await m.c.receber(m.id, "faz a");
  await fechou(m);
  assert.equal(m.r.finalizados.length, 0);
  assert.match(m.falas().at(-1)!, /Não subi: a main da sua pasta \(ou um ramo seu que entrou no plano\) tem commits/);
});

test("parar vindo do supervisor não bloqueia a tarefa: a mesma IA continua e a resposta é avaliada", async () => {
  const m = montar({ planos: [plano([nova("a")])] });
  m.motores.claude.segurar = true;
  await m.c.receber(m.id, "faz a");
  await esperar(() => m.motores.claude.turnos.length === 1);
  m.r.ouvinte({ tipo: "parada", projetoId: m.id, provedor: "claude", desde: 0 });
  m.motores.claude.segurar = false;
  m.motores.claude.liberar(); // o turno parado fecha como "parado"; a fila segue com o pedido de continuar
  await fechou(m);
  assert.equal(m.motores.claude.turnos[1].texto, TEXTO_RETOMAR);
  assert.equal(m.tarefas()[0].estado, "feito");
  assert.ok(!m.falas().some((f) => f.includes("Você parou")));
});

test("limite da conta com tarefa: passa para outra IA livre, nunca para outra conta", async () => {
  const m = montar({ planos: [plano([nova("a")])] });
  m.motores.claude.segurar = true;
  await m.c.receber(m.id, "faz a");
  await esperar(() => m.motores.claude.turnos.length === 1);
  const claude = m.p.agente("claude")!;
  const conta = claude.perfil.id;
  m.r.ouvinte({ tipo: "limite", projetoId: m.id, provedor: "claude", tarefaId: m.tarefas()[0].id });
  await fechou(m);
  m.motores.claude.liberar();
  assert.equal(m.motores.codex.turnos.length, 1);
  assert.match(m.motores.codex.turnos[0].texto, /parou no limite da conta/);
  assert.equal(claude.perfil.id, conta);
  assert.equal(m.tarefas()[0].provedor, "codex");
});

test("reserva: Claude no limite planeja pelo DeepSeek forte com o mapa", async () => {
  const m = montar({ claudeIndisponivel: true, planos: [plano([nova("a")])] });
  await m.c.receber(m.id, "faz a");
  await fechou(m);
  assert.equal(m.r.pensados.length, 1);
  assert.equal(m.r.pensados[0].forte, true);
  assert.match(m.r.pensados[0].sistema, /MAPA DO PROJETO:\n# Mapa do projeto/);
  assert.match(m.r.pensados[0].usuario, /PEDIDO DO DONO:\nfaz a/);
});

test("chave desligada: o coordenador atual segue igual e o novo nem é chamado", async () => {
  for (const chave of [false, true]) {
    const m = montar({ chave });
    const chamados: string[] = [];
    const pensou: string[] = [];
    const c = criarCoordenador({
      sessoes: new Map([[m.id, m.p]]),
      transmitir: () => {},
      pensar: () => async (_s, u) => (pensou.push(u), JSON.stringify({ resposta: "Oi.", tarefas: [] })),
      gerarMidia: async () => [],
      novo: { ligado: (id: string) => !!m.p.projeto.orquestradorNovo && id === m.id, receber: async (_id: string, t: string) => void chamados.push(t), comecar: () => {}, resolver: () => 0, aguardando: () => false, esquecer: () => {} },
    });
    await c.receber(m.id, "oi");
    assert.deepEqual(chamados, chave ? ["oi"] : []);
    assert.equal(pensou.length, chave ? 0 : 1);
  }
});

// ---------- A10: cenários que faltavam ----------

const { editarTarefa } = await import("../plano.js");
const { TEXTO_RESUMO } = await import("./supervisor.js");
const { gitPadrao } = await import("./coordenador-novo.js");
const { execFileSync } = await import("node:child_process");
const { writeFileSync, mkdirSync } = await import("node:fs");

test("tarefa órfã: a que está sendo acompanhada fica; a sem IA volta para a fila e anda", async () => {
  const m = montar({ planos: [plano([nova("a")])] });
  m.motores.claude.segurar = true;
  await m.c.receber(m.id, "faz a");
  await esperar(() => m.motores.claude.turnos.length === 1);
  const a = m.tarefas()[0];
  m.r.ouvinte({ tipo: "orfa", projetoId: m.id, tarefaId: a.id, provedor: "claude", desde: 0 });
  assert.equal(m.tarefas()[0].estado, "fazendo"); // a IA está nela: não é órfã de verdade
  const orfa = criarTarefa(m.id, { titulo: "orfa", plano: a.plano, estado: "fazendo", provedor: "codex", area: ["web/o.ts"] });
  m.r.ouvinte({ tipo: "orfa", projetoId: m.id, tarefaId: orfa.id, provedor: "codex", desde: 0 });
  await esperar(() => m.motores.codex.turnos.length === 1); // voltou a "falta" e o Codex, livre, pegou
  m.motores.claude.segurar = false;
  m.motores.claude.liberar();
  await fechou(m);
  assert.deepEqual(m.tarefas().map((t) => t.estado), ["feito", "feito"]);
  assert.equal(m.motores.codex.turnos.length, 1); // sem tarefa duplicada
});

test("tempo estourado: interrompe, pede o resumo à mesma IA e avalia a resposta", async () => {
  const m = montar({ planos: [plano([nova("a")])] });
  m.motores.claude.segurar = true;
  await m.c.receber(m.id, "faz a");
  await esperar(() => m.motores.claude.turnos.length === 1);
  m.r.ouvinte({ tipo: "estourou", projetoId: m.id, provedor: "claude", tarefaId: m.tarefas()[0].id, ms: 46 * 60_000 });
  m.motores.claude.segurar = false;
  m.motores.claude.liberar();
  await fechou(m);
  assert.equal(m.motores.claude.turnos[1].texto, TEXTO_RESUMO);
  assert.equal(m.motores.claude.turnos.length, 2);
  assert.equal(m.tarefas()[0].estado, "feito");
  assert.ok(!m.falas().some((f) => f.includes("Você parou")));
});

test("reinício no meio do plano: o que andava volta a 'falta', nada anda sozinho e o Começar segue sem duplicar", async () => {
  const m = montar({ planos: [plano([nova("a"), nova("b", { ia: "codex", area: ["web/b.ts"] })])] });
  m.motores.claude.segurar = true;
  m.motores.codex.segurar = true;
  await m.c.receber(m.id, "faz a e b");
  await esperar(() => m.motores.claude.turnos.length === 1 && m.motores.codex.turnos.length === 1);
  // O app fecha aqui: as sessões antigas somem junto (nunca liberadas).
  const m2 = montar({ mesmo: { id: m.id, pasta: m.pasta } });
  assert.deepEqual(m2.tarefas().map((t) => t.estado), ["falta", "falta"]);
  assert.equal(m2.c.aguardando(m.id), true);
  await new Promise((r) => setTimeout(r, 30));
  assert.equal(m2.motores.claude.turnos.length + m2.motores.codex.turnos.length, 0); // não gasta conta sem o dono saber
  m2.c.comecar(m.id);
  await fechou(m2);
  assert.deepEqual(m2.tarefas().map((t) => t.estado), ["feito", "feito"]);
  assert.equal(m2.motores.claude.turnos.length, 1);
  assert.equal(m2.motores.codex.turnos.length, 1);
});

test("IA no limite sem outra livre: a tarefa espera a MESMA conta, sem trocar de IA nem de conta", async () => {
  const m = montar({ planos: [plano([nova("a"), nova("b", { ia: "codex", area: ["web/b.ts"] })])] });
  m.motores.claude.segurar = true;
  m.motores.codex.segurar = true;
  await m.c.receber(m.id, "faz a e b");
  await esperar(() => m.motores.claude.turnos.length === 1 && m.motores.codex.turnos.length === 1);
  const a = m.tarefas().find((t) => t.titulo === "a")!;
  m.r.ouvinte({ tipo: "limite", projetoId: m.id, provedor: "claude", tarefaId: a.id });
  await new Promise((r) => setTimeout(r, 30));
  const depois = m.tarefas().find((t) => t.id === a.id)!;
  assert.equal(depois.provedor, "claude");
  assert.equal(depois.estado, "fazendo");
  assert.equal(m.motores.codex.turnos.length, 1);
  assert.equal(m.p.agente("claude")!.perfil.id, "pessoal");
  for (const x of ["claude", "codex"] as const) {
    m.motores[x].segurar = false;
    m.motores[x].liberar();
  }
  await fechou(m);
});

test("chave desligada no meio do plano: nada novo sai e não há fim de plano nem push", async () => {
  const m = montar({ isolar: true, planos: [plano([nova("a"), nova("b", { depende: [1] })])] });
  m.motores.claude.segurar = true;
  await m.c.receber(m.id, "faz a e b");
  await esperar(() => m.motores.claude.turnos.length === 1);
  m.p.projeto.orquestradorNovo = false;
  m.motores.claude.segurar = false;
  m.motores.claude.liberar();
  await esperar(() => m.tarefas()[0].estado === "feito");
  await new Promise((r) => setTimeout(r, 30));
  assert.equal(m.tarefas()[1].estado, "falta");
  assert.equal(m.motores.claude.turnos.length, 1);
  assert.equal(m.r.finalizados.length, 0);
  m.p.projeto.orquestradorNovo = true;
  m.c.comecar(m.id);
  await fechou(m);
  assert.equal(m.r.finalizados.length, 1);
});

test("sobra de outra tarefa na cópia vai para o stash antes da próxima; a retentativa da mesma tarefa não mexe", async () => {
  let n = 0;
  const m = montar({ isolar: true, planos: [plano([nova("a"), nova("b", { depende: [1] })])], portao: () => (++n === 1 ? vermelho("x") : verde()) });
  await m.c.receber(m.id, "faz a e b");
  await fechou(m);
  // A cópia nova (sem tarefa) também passa pela limpeza; depois, só ao passar de "a" para "b": a retentativa de "a" mantém o trabalho.
  assert.deepEqual(m.r.sobras.map((x) => x.msg), ["fuseco: sobra de fora do plano", 'fuseco: sobra de "a"']);
});

test("push recusado ou sem remoto: diz o motivo, nada fica como enviado e o trabalho segue no ramo", async () => {
  for (const erro of ["Push recusado pelo remoto: protegido.", "Sem remoto: o projeto não tem origin, então nada foi enviado."]) {
    const m = montar({ isolar: true, planos: [plano([nova("a")])], finalizar: () => ({ enviado: false, erro }) });
    await m.c.receber(m.id, "faz a");
    await fechou(m);
    assert.equal(m.tarefas()[0].juncao?.estado, "juntada");
    assert.equal(m.r.renovadas.length, 0);
    assert.match(m.falas().at(-1)!, new RegExp(`Não subi: ${erro.slice(0, 12)}[\\s\\S]*ramo fuseco/plano-x`));
  }
});

test("resumo não diz 'passou no portão' com tarefa feita com ressalva", async () => {
  const m = montar({ planos: [plano([nova("Revisar textos")])], portao: () => vermelho("falhou") });
  await m.c.receber(m.id, "revisa");
  await fechou(m);
  assert.equal(m.tarefas()[0].estado, "feito");
  assert.match(m.falas().at(-1)!, /^Plano fechado: 1 de 1 tarefas feitas \(1 com ressalva, sem passar no portão\)/);
});

// ---------- git real ----------

const g = (cwd: string, ...args: string[]) => execFileSync("git", args, { cwd, encoding: "utf8" }).trim();
function repo() {
  const tmp = mkdtempSync(join(tmpdir(), "a10-git-"));
  const remoto = join(tmp, "remoto.git");
  g(tmp, "init", "-q", "--bare", "-b", "main", remoto);
  const pasta = join(tmp, "loja");
  mkdirSync(pasta);
  g(pasta, "init", "-q", "-b", "main");
  g(pasta, "config", "user.email", "t@t");
  g(pasta, "config", "user.name", "T");
  writeFileSync(join(pasta, "a.txt"), "um\n");
  g(pasta, "add", "-A");
  g(pasta, "commit", "-q", "-m", "inicio");
  g(pasta, "remote", "add", "origin", remoto);
  g(pasta, "push", "-q", "-u", "origin", "main");
  g(pasta, "remote", "set-head", "origin", "main");
  const commit = (msg: string) => (writeFileSync(join(pasta, `${msg}.txt`), msg), g(pasta, "add", "-A"), g(pasta, "commit", "-q", "-m", msg));
  return { pasta, commit };
}

test("git real: main local à frente bloqueia; commit de ramo do dono no plano bloqueia; só trabalho do plano libera", async () => {
  const r = repo();
  r.commit("local");
  assert.equal(await gitPadrao.mainAFrente(r.pasta), true);
  g(r.pasta, "push", "-q", "origin", "main");
  assert.equal(await gitPadrao.mainAFrente(r.pasta), false);
  // Plano só com trabalho da IA: libera.
  g(r.pasta, "switch", "-q", "-c", "fuseco/plano-x");
  r.commit("da-ia");
  g(r.pasta, "switch", "-q", "main");
  assert.equal(await gitPadrao.mainAFrente(r.pasta, "fuseco/plano-x"), false);
  // Dono num ramo dele com commit não enviado; a cópia nasceu dali e o commit entrou no plano.
  g(r.pasta, "switch", "-q", "-c", "minha-feature");
  r.commit("do-dono");
  g(r.pasta, "switch", "-q", "fuseco/plano-x");
  g(r.pasta, "merge", "-q", "--no-edit", "minha-feature");
  g(r.pasta, "switch", "-q", "main");
  assert.equal(await gitPadrao.mainAFrente(r.pasta, "fuseco/plano-x"), true);
});

test("git real: guardarSobra põe no stash o que está solto (com arquivo novo) e não perde nada", async () => {
  const r = repo();
  writeFileSync(join(r.pasta, "a.txt"), "mudado\n");
  writeFileSync(join(r.pasta, "novo.txt"), "novo\n");
  assert.equal(await gitPadrao.guardarSobra(r.pasta, "fuseco: sobra de \"x\""), true);
  assert.equal(g(r.pasta, "status", "--porcelain"), "");
  assert.match(g(r.pasta, "stash", "list"), /fuseco: sobra de "x"/);
  assert.equal(await gitPadrao.guardarSobra(r.pasta, "nada"), false); // limpa: não cria stash vazio
  g(r.pasta, "stash", "pop", "-q");
  assert.match(g(r.pasta, "status", "--porcelain"), /a\.txt[\s\S]*novo\.txt/);
});

test("projeto com uma IA só e chave ligada: o turno vai para a cópia isolada; chave desligada: pasta do dono", async () => {
  for (const chave of [true, false]) {
    const r = repo();
    const motor = motorFalso("claude");
    const projeto: Projeto = { id: `so-um-${chave}`, nome: "Só um", pasta: r.pasta, prioridade: 1, orquestradorNovo: chave, agentes: [{ provedor: "claude", perfil: "p" }] };
    const p = new ProjetoSessoes(projeto, { perfil: () => ({ id: "p", nome: "P", pasta: r.pasta, provedor: "claude" }), motor: () => motor.motor, sessao: { grafo: { servidorMcp: () => undefined, indexar: async () => {} } } as never });
    await p.agente("claude")!.enviar("oi");
    const s = p.agente("claude")!;
    if (chave) {
      assert.ok(s.copia && s.copia !== r.pasta);
      assert.equal(motor.turnos[0].pasta, s.copia);
    } else {
      assert.equal(s.copia, undefined);
      assert.equal(motor.turnos[0].pasta, r.pasta);
    }
  }
});

// ---------- A11: correções antes do push automático ----------

const { MENSAGEM_RETOMADA } = await import("../sessoes.js");
const { existsSync, readFileSync } = await import("node:fs");

test("P3: reinício com a conta pausada pelo limite: a fila salva perde a tarefa e o Começar não duplica", async () => {
  const m = montar({ planos: [plano([nova("a")])] });
  m.motores.claude.segurar = true;
  await m.c.receber(m.id, "faz a");
  await esperar(() => m.motores.claude.turnos.length === 1);
  // O app fecha com o Claude pausado no limite no meio da tarefa: a fila salva tem só o "continue de onde parou".
  const m2 = montar({ mesmo: { id: m.id, pasta: m.pasta }, salvo: (x) => (x === "claude" ? { pausa: { ate: 0, fila: [MENSAGEM_RETOMADA] } } : {}) });
  const claude = m2.p.agente("claude")!;
  assert.equal(claude.status, "pausado_limite");
  assert.deepEqual(claude.filaAtual, []); // a tarefa saiu da fila da sessão: está só no plano
  m2.c.comecar(m.id);
  await fechou(m2);
  claude.retomar(); // a conta renovou: nada da tarefa anda de novo no Claude
  await new Promise((r) => setTimeout(r, 30));
  assert.equal(m2.motores.claude.turnos.length, 0);
  assert.equal(m2.motores.codex.turnos.length, 1); // feita uma vez só, pela IA livre
  assert.equal(m2.tarefas()[0].estado, "feito");
  assert.equal(claude.perfil.id, "pessoal"); // mesma conta
});

test("P3: no reinício, o 'continue' da conversa do dono fica; só o pedido da tarefa (que nem começou) sai", async () => {
  const m = montar({ planos: [plano([nova("a")])] });
  m.motores.claude.segurar = true;
  await m.c.receber(m.id, "faz a");
  await esperar(() => m.motores.claude.turnos.length === 1);
  const pedido = m.motores.claude.turnos[0].texto;
  const m2 = montar({ mesmo: { id: m.id, pasta: m.pasta }, salvo: (x) => (x === "claude" ? { pausa: { ate: 0, fila: [MENSAGEM_RETOMADA, pedido, "pergunta do dono"] } } : {}) });
  assert.deepEqual(m2.p.agente("claude")!.filaAtual, [MENSAGEM_RETOMADA, "pergunta do dono"]);
  m.motores.claude.liberar();
});

test("P4: portão sem nenhum comando: a tarefa vale, mas nada sobe e o resumo diz que o projeto não tem testes", async () => {
  const m = montar({ isolar: true, planos: [plano([nova("a")])], portao: () => ({ etapas: [], quando: 1 }) });
  await m.c.receber(m.id, "faz a");
  await fechou(m);
  assert.equal(m.tarefas()[0].estado, "feito");
  assert.equal(m.r.finalizados.length, 0); // nem chama a junção para enviar
  assert.equal(m.tarefas()[0].juncao?.estado, "juntada");
  const fim = m.falas().at(-1)!;
  assert.match(fim, /^Plano pronto: a tarefa foi feita, mas o projeto não tem testes: nada foi conferido\./);
  assert.match(fim, /Não subi: o projeto não tem testes[\s\S]*ficou no ramo fuseco\/plano-x para você revisar/);
});

test("P5: o portão (rápido e completo) recebe a pasta principal do projeto para ler os Comandos do mapa", async () => {
  const m = montar({ isolar: true, planos: [plano([nova("a")])] });
  await m.c.receber(m.id, "faz a");
  await fechou(m);
  assert.ok(m.r.portoes.length >= 2);
  assert.deepEqual(new Set(m.r.mapaDe), new Set([m.pasta]));
});

// ---------- git real: P1 e P2 ----------

/** Motor que faz o trabalho de verdade na pasta da IA: cria <título>.txt e faz commit (como uma IA que comita sozinha). */
function motorQueComita(m: ReturnType<typeof montar>, x: "claude" | "codex") {
  let n = 0;
  m.motores[x].responder = (op) => {
    const titulo = /TAREFA \w+: (\S+)/.exec(op.texto)?.[1] ?? "sem-titulo";
    writeFileSync(join(op.pasta, `${titulo}.txt`), `${titulo} ${++n}\n`);
    g(op.pasta, "add", "-A");
    g(op.pasta, "commit", "-q", "-m", `ia: ${titulo}`);
    return OK_RELATO;
  };
}
const naMain = (pasta: string) => g(pasta, "ls-tree", "--name-only", "origin/main").split("\n");
const guardas = (pasta: string) => g(pasta, "branch", "--list", "fuseco/guarda-*").split("\n").map((x) => x.replace(/^[*+ ]+/, "").trim()).filter(Boolean);

test("git real P2: commits da IA numa tarefa travada saem da cópia para um ramo de guarda e não sobem com a próxima", async () => {
  const r = repo();
  const m = montar({
    real: r.pasta,
    planos: [plano([nova("quebra"), nova("boa")])],
    portao: (pasta) => (existsSync(join(pasta, "quebra.txt")) ? vermelho("quebrou") : verde()),
  });
  motorQueComita(m, "claude");
  motorQueComita(m, "codex");
  await m.c.receber(m.id, "faz as duas");
  await fechou(m, 60_000);
  g(r.pasta, "fetch", "-q", "origin");
  const main = naMain(r.pasta);
  assert.ok(main.includes("boa.txt"));
  assert.ok(!main.includes("quebra.txt"), "o trabalho da tarefa travada não pode subir");
  const [guarda] = guardas(r.pasta);
  assert.ok(guarda, "o trabalho travado fica num ramo de guarda");
  assert.match(g(r.pasta, "show", `${guarda}:quebra.txt`), /quebra/); // nada se perdeu
  assert.equal(m.tarefas().find((t) => t.titulo === "quebra")!.estado, "bloqueado");
  const fim = m.falas().at(-1)!;
  assert.match(fim, /Subiu para a main/);
  assert.match(fim, /Ficou fora do envio \(nada se perdeu\):\n- \d+ commits? de "quebra" na cópia do Claude ficaram no ramo fuseco\/guarda-/);
});

test("git real P1: plano que não subiu não escapa no push do plano seguinte; o dono é avisado do ramo preso", async () => {
  const r = repo();
  let completoVermelho = true;
  const m = montar({
    real: r.pasta,
    planos: [plano([nova("VINTE")]), plano([nova("contarItens")])],
    portao: (_pasta, modo) => (modo === "completo" && completoVermelho ? vermelho("build quebrou") : verde()),
  });
  motorQueComita(m, "claude");
  await m.c.receber(m.id, "faz o vinte");
  await fechou(m, 60_000);
  assert.match(m.falas().at(-1)!, /Não subi: Portão vermelho/);
  const ramo1 = m.tarefas().find((t) => t.titulo === "VINTE")!.juncao!.ramo!;
  assert.match(g(r.pasta, "show", `${ramo1}:VINTE.txt`), /VINTE/); // o trabalho do plano 1 está no ramo dele

  completoVermelho = false;
  await m.c.receber(m.id, "agora o contarItens");
  await esperar(() => m.falas().filter((f) => /^Plano (pronto|fechado)/.test(f)).length === 2, 60_000);
  g(r.pasta, "fetch", "-q", "origin");
  const main = naMain(r.pasta);
  assert.ok(main.includes("contarItens.txt"));
  assert.ok(!main.includes("VINTE.txt"), "o trabalho do plano anterior não pode subir junto");
  assert.ok(m.falas().some((f) => f.includes(`O plano anterior não subiu: o trabalho dele segue no ramo ${ramo1}`)));
  const fim = m.falas().at(-1)!;
  assert.match(fim, /Subiu para a main/);
  assert.match(fim, new RegExp(`Ficou fora do envio[\\s\\S]*ramo ${ramo1}`));
  assert.match(fim, /de "VINTE" na cópia do Claude ficaram no ramo fuseco\/guarda-/);
  assert.match(g(r.pasta, "show", `${ramo1}:VINTE.txt`), /VINTE/); // nada se perdeu
});

test("git real: isolarCopia não mexe no que é da main, do plano atual ou de ramo do dono; com cópia suja, lança", async () => {
  const { isolarCopia } = await import("./juncao.js");
  const { criarCopia } = await import("../worktree.js");
  const r = repo();
  const projeto = { id: "iso", pasta: r.pasta };
  const copia = (await criarCopia(r.pasta, "iso", "claude"))!;
  assert.equal(await isolarCopia(projeto, copia, undefined, "fuseco/guarda-x1"), 0); // cópia nova: nada
  // commit no ramo do plano atual: fica
  g(copia, "switch", "-q", "-c", "fuseco/plano-atual");
  writeFileSync(join(copia, "p.txt"), "p");
  g(copia, "add", "-A");
  g(copia, "commit", "-q", "-m", "plano");
  g(copia, "switch", "-q", "codefuse/iso-claude");
  g(copia, "merge", "-q", "--no-edit", "fuseco/plano-atual");
  assert.equal(await isolarCopia(projeto, copia, "fuseco/plano-atual", "fuseco/guarda-x2"), 0);
  // commit de fora (tarefa travada): sai para a guarda; a cópia volta ao plano
  writeFileSync(join(copia, "t.txt"), "t");
  g(copia, "add", "-A");
  g(copia, "commit", "-q", "-m", "travada");
  const antes = g(copia, "rev-parse", "HEAD");
  writeFileSync(join(copia, "solto.txt"), "solto");
  await assert.rejects(isolarCopia(projeto, copia, "fuseco/plano-atual", "fuseco/guarda-x3"), /mudanças soltas/);
  assert.equal(g(copia, "rev-parse", "HEAD"), antes); // nada mudou
  g(copia, "stash", "push", "-q", "--include-untracked");
  assert.equal(await isolarCopia(projeto, copia, "fuseco/plano-atual", "fuseco/guarda-x3"), 1);
  assert.equal(g(copia, "rev-parse", "HEAD"), g(copia, "rev-parse", "fuseco/plano-atual"));
  assert.equal(g(copia, "rev-parse", "fuseco/guarda-x3"), antes);
  assert.ok(!existsSync(join(copia, "t.txt")));
  assert.equal(readFileSync(join(copia, "p.txt"), "utf8"), "p");
});
