import { test } from "node:test";
import assert from "node:assert/strict";
import { criarDivisor, limpar } from "./frases.js";
import { criarCerebro, DADOS_DO_AGENTE, executarFerramenta, falaPede, FERRAMENTAS, retrato, SEM_CHAVE } from "./cerebro.js";
import { PERSONA } from "./persona.js";
import { mkdirSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { EventosResposta, FerramentasPainel, MensagemSalva } from "./contratos.js";
import type { AgenteResumo, ProjetoResumo } from "../tipos.js";

const dividir = (pedacos: string[]) => {
  const d = criarDivisor();
  return [...pedacos.flatMap((p) => d.adicionar(p)), ...d.finalizar()];
};

test("divisor: abreviações, decimais, arquivos e resto no fim", () => {
  assert.deepEqual(dividir(["O Sr. Luiz pediu ", "a versão 1.5 do app.ts. Fe", "ito? Sim! E o resto"]), [
    "O Sr. Luiz pediu a versão 1.5 do app.ts.",
    "Feito?",
    "Sim!",
    "E o resto",
  ]);
  assert.deepEqual(dividir(["Veja, ex. o Dr. Silva… Pronto."]), ["Veja, ex. o Dr. Silva…", "Pronto."]);
  // Ponto no fim do pedaço espera o próximo: pode ser decimal ou arquivo.
  const d = criarDivisor();
  assert.deepEqual(d.adicionar("Versão 2."), []);
  assert.deepEqual(d.adicionar("5 pronta. "), ["Versão 2.5 pronta."]);
});

test("divisor: limpa markdown, listas, código e quebra de linha", () => {
  assert.deepEqual(dividir(["# Status\n- **Loja**: rodando `npm test`\n1. Veja o [site](http://x.y)\n```\ncodigo()\n```\nFim"]), [
    "Status",
    "Loja: rodando npm test",
    "Veja o site",
    "Fim",
  ]);
  assert.equal(limpar("> *oi*"), "oi");
});

// ---------- fetch falso que devolve SSE ----------

const sse = (eventos: unknown[]) => eventos.map((e) => `data: ${JSON.stringify(e)}\n\n`).join("") + "data: [DONE]\n\n";
const texto = (t: string) => ({ choices: [{ index: 0, delta: { content: t } }] });
const chamada = (id: string, nome: string, args: string) => [{
  choices: [{ index: 0, delta: { tool_calls: [{ index: 0, id, type: "function", function: { name: nome, arguments: "" } }] } }],
}, { choices: [{ index: 0, delta: { tool_calls: [{ index: 0, function: { arguments: args } }] }, finish_reason: "tool_calls" }] }];

/** Cada chamada responde a próxima rodada. Uma rodada pode ser texto SSE, um status de erro ou um corpo que trava. */
function fetchFalso(rodadas: (string | number | "trava")[]) {
  const corpos: any[] = [];
  const cabecalhos: Record<string, string>[] = [];
  const f = (async (_url: string, init: RequestInit) => {
    corpos.push(JSON.parse(init.body as string));
    cabecalhos.push(init.headers as Record<string, string>);
    const r = rodadas.shift();
    if (typeof r === "number") return new Response("{}", { status: r });
    const enc = new TextEncoder();
    const corpo = new ReadableStream<Uint8Array>({
      start(c) {
        if (r === "trava") {
          c.enqueue(enc.encode(sse([texto("Primeira frase. Segunda")]).replace("data: [DONE]\n\n", "")));
          init.signal?.addEventListener("abort", () => c.error(new DOMException("abortado", "AbortError")));
          return;
        }
        // Em pedaços pequenos, como na rede.
        for (let i = 0; i < (r ?? "").length; i += 7) c.enqueue(enc.encode((r ?? "").slice(i, i + 7)));
        c.close();
      },
    });
    return new Response(corpo, { status: 200 });
  }) as unknown as typeof fetch;
  return { f, corpos, cabecalhos };
}

function coletor() {
  const ev = { frases: [] as string[], fim: 0, erros: [] as string[] };
  const eventos: EventosResposta = { frase: (t) => ev.frases.push(t), fim: () => ev.fim++, erro: (m) => ev.erros.push(m) };
  return { ev, eventos };
}

const projeto = (id: string, nome: string, extra: Partial<ProjetoResumo> = {}): ProjetoResumo => ({
  id, nome, pasta: "C:\\dev\\" + id, prioridade: 1, perfil: "pessoal", status: "pronto", atividade: "", ultimoResumo: "Testes passaram.",
  atualizadoEm: 0, filaPendente: 0, permissoes: [], log: [{ tipo: "claude", autor: "claude", texto: "Rodei os testes.", quando: 0 }], cobranca: "assinatura", temChave: false, agentes: [],
  ...extra,
});

function painelFalso() {
  const acoes: unknown[][] = [];
  const f: FerramentasPainel = {
    projetos: () => [
      projeto("loja", "Loja virtual", { status: "aguardando_permissao", permissoes: [{ id: "p1", ferramenta: "Bash", resumo: "npm test", podeSempre: false }] }),
      projeto("fin", "Financeiro"),
    ],
    perfis: () => [{ id: "pessoal", nome: "Pessoal", provedor: "claude", pasta: "pessoal", logado: true, usoPercentual: 42 }],
    enviarMensagem: (...a) => void acoes.push(["enviar", ...a]),
    responderPermissao: (...a) => void acoes.push(["permissao", ...a]),
    parar: (...a) => void acoes.push(["parar", ...a]),
    liberar: (...a) => void acoes.push(["liberar", ...a]),
    criarProjeto: (novo) => {
      acoes.push(["criar", novo]);
      return novo.perfil === "pessoal" ? projeto("site", novo.nome, { prioridade: 3 }) : { erro: `Conta desconhecida: ${novo.perfil}.` };
    },
    adicionarAgente: (...a) => (acoes.push(["adicionar", ...a]), a[2] === "codex-a" ? projeto(a[0], a[0]) : { erro: "A conta Pessoal é do Claude, não do Codex." }),
  };
  return { f, acoes };
}

const agente = (provedor: AgenteResumo["provedor"], extra: Partial<AgenteResumo> = {}): AgenteResumo => ({
  provedor, perfil: `${provedor}-a`, status: "pronto", atividade: "", ultimoResumo: "", atualizadoEm: 0, permissoes: [], log: [], filaPendente: 0,
  cobranca: "assinatura", temChave: false, pasta: "C:\\dev\\loja", isolado: false, ...extra,
});

/** Projeto com Claude e Codex; o Codex pede permissão. */
function painelComDois() {
  const p = painelFalso();
  const pedido = { id: "p7", ferramenta: "shell", resumo: "npm test", podeSempre: false };
  const loja = projeto("loja", "Loja", {
    permissoes: [pedido],
    agentes: [agente("claude"), agente("codex", { status: "aguardando_permissao", permissoes: [pedido], isolado: true })],
  });
  p.f.projetos = () => [loja, projeto("fin", "Financeiro", { agentes: [agente("claude")] })];
  return p;
}

test("ferramentas com agente: pergunta qual quando há mais de um, repassa o provedor, adicionar_agente", () => {
  const { f, acoes } = painelComDois();
  const fala = ["pode aprovar, põe o codex na conta codex-a e cria o site na conta pessoal"];
  const exec = (nome: string, args: object) => executarFerramenta(nome, JSON.stringify(args), f, fala);
  assert.match(exec("enviar_mensagem", { projetoId: "loja", texto: "Roda os testes." }), /^Erro: Loja tem mais de um agente \(Claude, Codex\)\. Pergunte qual\./);
  assert.equal(exec("enviar_mensagem", { projetoId: "loja", texto: "Roda os testes.", agente: "codex" }), "Enviado para Loja (Codex).");
  assert.match(exec("enviar_mensagem", { projetoId: "loja", texto: "x", agente: "antigravity" }), /^Erro: Loja não tem o agente antigravity/);
  assert.equal(exec("enviar_mensagem", { projetoId: "fin", texto: "Oi." }), "Enviado para Financeiro.", "um agente só: não pergunta");
  assert.equal(exec("responder_permissao", { projetoId: "loja", permissaoId: "p7", permitir: true, agente: "codex" }), "Permitido.");
  assert.match(exec("responder_permissao", { projetoId: "loja", permissaoId: "p7", permitir: true, agente: "claude" }), /^Erro: Essa permissão não está pendente/);
  assert.equal(exec("parar", { projetoId: "loja", agente: "claude" }), "Loja (Claude) parado.");
  assert.equal(exec("parar", { projetoId: "loja" }), "Loja parado.", "sem agente para todos");
  assert.equal(exec("liberar", { projetoId: "loja", agente: "codex" }), "Loja (Codex) liberado.");
  assert.match(exec("listar_projetos", {}), /id=loja .*agentes=Claude \(conta claude-a, pronto\); Codex \(conta codex-a, aguardando_permissao\)/);
  assert.match(exec("ver_projeto", { id: "loja" }), /agente=codex \(Codex\) \| conta=codex-a \| estado=aguardando_permissao.*cópia isolada[\s\S]*id=p7 \| ferramenta=shell \| npm test \| agente=codex/);
  assert.equal(exec("adicionar_agente", { projetoId: "fin", agente: "codex", conta: "codex-a" }), "Codex incluído em Financeiro.");
  assert.equal(exec("adicionar_agente", { projetoId: "fin", agente: "codex", conta: "pessoal" }), "Erro: A conta Pessoal é do Claude, não do Codex.");
  assert.match(exec("adicionar_agente", { projetoId: "fin", agente: "gemini", conta: "x" }), /^Erro: agente deve ser/);
  assert.match(exec("criar_projeto", { nome: "Site", pasta: "C:\\dev\\site", conta: "pessoal", agente: "claude" }), /^Projeto Site criado/);
  assert.deepEqual(acoes, [
    ["enviar", "loja", "Roda os testes.", "codex"],
    ["enviar", "fin", "Oi."],
    ["permissao", "loja", "p7", true],
    ["parar", "loja", "claude"],
    ["parar", "loja"],
    ["liberar", "loja", "codex"],
    ["adicionar", "fin", "codex", "codex-a"],
    ["adicionar", "fin", "codex", "pessoal"],
    ["criar", { nome: "Site", pasta: "C:\\dev\\site", perfil: "pessoal", prioridade: undefined, provedor: "claude" }],
  ]);
  assert.match(PERSONA, /Se o Luiz não disse qual IA, não pergunte: passe ao coordenador/);
  assert.match(PERSONA, /"Pede pro Codex", "manda o Antigravity", "o Claude"/);
});

test("conversar emite frases na ordem e fim; manda chave e modelo sem pensamento", async () => {
  const { f, corpos, cabecalhos } = fetchFalso([sse([texto("A loja está "), texto("pronta. Os testes"), texto(" passaram.")])]);
  const c = criarCerebro({ ferramentas: painelFalso().f, chave: () => "sk-teste", fetch: f });
  const { ev, eventos } = coletor();
  await c.conversar("como está a loja?", eventos);
  assert.deepEqual(ev.frases, ["A loja está pronta.", "Os testes passaram."]);
  assert.equal(ev.fim, 1);
  assert.deepEqual(ev.erros, []);
  assert.equal(cabecalhos[0].Authorization, "Bearer sk-teste");
  assert.equal(corpos[0].model, "deepseek-flash");
  assert.equal(corpos[0].stream, true);
  assert.deepEqual(corpos[0].thinking, { type: "disabled" });
  assert.equal(corpos[0].messages[0].content, PERSONA);
});

test("chamada de ferramenta é executada e o resultado volta para o modelo", async () => {
  const { f, corpos } = fetchFalso([
    sse([texto("Vou mandar."), ...chamada("c1", "enviar_mensagem", '{"projetoId":"fin","texto":"Rode os testes."}')]),
    sse([texto("Enviei para o Financeiro.")]),
  ]);
  const painel = painelFalso();
  const c = criarCerebro({ ferramentas: painel.f, chave: () => "k", fetch: f });
  const { ev, eventos } = coletor();
  await c.conversar("no financeiro roda os testes", eventos);
  assert.deepEqual(painel.acoes, [["enviar", "fin", "Rode os testes."]]);
  assert.deepEqual(ev.frases, ["Vou mandar.", "Enviei para o Financeiro."]);
  const msgs = corpos[1].messages;
  assert.equal(msgs.at(-2).tool_calls[0].function.name, "enviar_mensagem");
  assert.deepEqual(msgs.at(-1), { role: "tool", tool_call_id: "c1", content: "Enviado para Financeiro." });
});

test("handlers das ferramentas chamam o painel e validam ids", () => {
  const { f, acoes } = painelFalso();
  assert.match(executarFerramenta("listar_projetos", "", f, []), /id=loja .*estado=aguardando_permissao.*conta=Pessoal.*permissões pendentes=1/);
  assert.match(executarFerramenta("ver_projeto", '{"id":"loja"}', f, []), /id=p1 \| ferramenta=Bash \| npm test[\s\S]*Rodei os testes/);
  assert.equal(executarFerramenta("responder_permissao", '{"projetoId":"loja","permissaoId":"p1","permitir":true}', f, ["sim, aprova"]), "Permitido.");
  assert.match(executarFerramenta("responder_permissao", '{"projetoId":"loja","permissaoId":"x","permitir":true}', f, ["sim, aprova"]), /^Erro/);
  assert.equal(executarFerramenta("parar", '{"projetoId":"loja"}', f, []), "Loja virtual parado.");
  assert.equal(executarFerramenta("liberar", '{"projetoId":"fin"}', f, []), "Financeiro liberado.");
  assert.match(executarFerramenta("parar", '{"projetoId":"nada"}', f, []), /^Erro: Projeto "nada" não existe/);
  assert.match(executarFerramenta("uso_das_contas", "", f, []), /Pessoal \| logada=sim \| uso=42%/);
  assert.match(executarFerramenta("enviar_mensagem", "{quebrado", f, []), /^Erro/);
  assert.deepEqual(acoes, [["permissao", "loja", "p1", true], ["parar", "loja"], ["liberar", "fin"]]);
});

test("criar_projeto repassa a conta dita pelo usuário e devolve o erro; listar_pastas lê subpastas", () => {
  const { f, acoes } = painelFalso();
  const args = (conta: string) => JSON.stringify({ nome: "Site", pasta: "C:\\dev\\site", conta });
  assert.equal(executarFerramenta("criar_projeto", args("pessoal"), f, ["cria o site na conta pessoal"]), "Projeto Site criado (id=site, prioridade 3).");
  assert.equal(executarFerramenta("criar_projeto", args("outra"), f, ["cria o site", "na conta outra"]), "Erro: Conta desconhecida: outra.");
  assert.deepEqual(acoes[0], ["criar", { nome: "Site", pasta: "C:\\dev\\site", perfil: "pessoal", prioridade: undefined }]);
  const dir = mkdtempSync(join(tmpdir(), "painel-"));
  mkdirSync(join(dir, "loja"));
  assert.equal(executarFerramenta("listar_pastas", JSON.stringify({ caminho: dir }), f, []), `Pasta ${dir} tem 1 subpastas: loja.`);
  assert.match(executarFerramenta("listar_pastas", '{"caminho":""}', f, []), /^Unidades: /);
});

test("nenhuma ferramenta troca ou escolhe conta", () => {
  for (const t of FERRAMENTAS) assert.doesNotMatch(`${t.nome} ${t.descricao}`, /troca(r)? (de )?conta|trocar_conta|perfil\b|escolher conta|mudar conta/i);
  assert.deepEqual(FERRAMENTAS.map((t) => t.nome).sort(), ["adicionar_agente", "criar_projeto", "enviar_mensagem", "liberar", "listar_pastas", "listar_projetos", "parar", "pedir_ao_coordenador", "responder_permissao", "uso_das_contas", "ver_projeto"]);
  assert.match(PERSONA, /NUNCA troque, escolha ou sugira trocar de conta/);
});

test("interromper descarta o resto e uma fala nova funciona depois", async () => {
  const { f, corpos } = fetchFalso(["trava", sse([texto("Tudo certo.")])]);
  const c = criarCerebro({ ferramentas: painelFalso().f, chave: () => "k", fetch: f });
  const a = coletor();
  const p = c.conversar("me conta tudo", a.eventos);
  await new Promise((r) => setTimeout(r, 30));
  assert.deepEqual(a.ev.frases, ["Primeira frase."]);
  c.interromper();
  await p;
  assert.deepEqual(a.ev.frases, ["Primeira frase."]); // "Segunda" ficou pendente e foi descartada
  assert.equal(a.ev.fim, 1);
  assert.deepEqual(a.ev.erros, []);

  const b = coletor();
  await c.conversar("e agora?", b.eventos);
  assert.deepEqual(b.ev.frases, ["Tudo certo."]);
  // O histórico guarda o que já tinha saído antes da interrupção.
  const roles = corpos[1].messages.map((m: any) => `${m.role}:${m.content}`);
  assert.deepEqual(roles.slice(1), ["user:me conta tudo", "assistant:Primeira frase. Segunda", "user:e agora?"]);
});

test("fala nova por cima interrompe a anterior", async () => {
  const { f } = fetchFalso(["trava", sse([texto("Segunda resposta.")])]);
  const c = criarCerebro({ ferramentas: painelFalso().f, chave: () => "k", fetch: f });
  const a = coletor();
  const b = coletor();
  const p1 = c.conversar("um", a.eventos);
  await new Promise((r) => setTimeout(r, 30));
  await c.conversar("dois", b.eventos);
  await p1;
  assert.deepEqual(a.ev.frases, ["Primeira frase."]);
  assert.deepEqual(b.ev.frases, ["Segunda resposta."]);
});

test("histórico é salvo após o turno, restaurado no início e apagado por esquecer", async () => {
  let salvo: MensagemSalva[] = [];
  const um = fetchFalso([sse([texto("Oi, Luiz.")])]);
  const c1 = criarCerebro({ ferramentas: painelFalso().f, chave: () => "k", fetch: um.f, aoSalvarHistorico: (h) => (salvo = h) });
  await c1.conversar("oi", coletor().eventos);
  assert.deepEqual(salvo.map((m) => [m.papel, m.texto]), [["user", "oi"], ["assistant", "Oi, Luiz."]]);

  const dois = fetchFalso([sse([texto("Lembro.")]), sse([texto("Novo.")])]);
  const c2 = criarCerebro({ ferramentas: painelFalso().f, chave: () => "k", fetch: dois.f, historicoSalvo: salvo, aoSalvarHistorico: (h) => (salvo = h) });
  await c2.conversar("lembra?", coletor().eventos);
  assert.deepEqual(dois.corpos[0].messages.slice(1).map((m: any) => m.content), ["oi", "Oi, Luiz.", "lembra?"]);
  assert.equal(salvo.length, 4);

  c2.esquecer();
  assert.deepEqual(salvo, []);
  await c2.conversar("e aí", coletor().eventos);
  assert.deepEqual(dois.corpos[1].messages.slice(1).map((m: any) => m.content), ["e aí"]);
});

test("erros curtos em pt-BR: sem chave, 401, 402, 429 e rede", async () => {
  const semChave = coletor();
  await criarCerebro({ ferramentas: painelFalso().f, chave: () => undefined, fetch: fetchFalso([]).f }).conversar("oi", semChave.eventos);
  assert.deepEqual(semChave.ev.erros, [SEM_CHAVE]);
  assert.equal(semChave.ev.fim, 1);

  for (const [status, esperado] of [[401, SEM_CHAVE], [402, /saldo/], [429, /limitando/]] as const) {
    const x = coletor();
    await criarCerebro({ ferramentas: painelFalso().f, chave: () => "k", fetch: fetchFalso([status]).f }).conversar("oi", x.eventos);
    assert.match(x.ev.erros[0], typeof esperado === "string" ? new RegExp(esperado) : esperado);
  }

  const rede = coletor();
  const semRede = (async () => {
    throw new TypeError("fetch failed");
  }) as unknown as typeof fetch;
  const c = criarCerebro({ ferramentas: painelFalso().f, chave: () => "k", fetch: semRede });
  await c.conversar("oi", rede.eventos);
  assert.match(rede.ev.erros[0], /Sem conexão com o DeepSeek/);
  assert.equal(rede.ev.fim, 1);
});

test("histórico salvo com entradas estragadas não impede subir; só as válidas voltam", async () => {
  const estragado = [null, 3, { papel: "x", texto: "?" }, { papel: "user" }, { papel: "user", texto: "oi", quando: 1 }] as unknown as MensagemSalva[];
  const f = fetchFalso([sse([texto("Oi.")])]);
  const c = criarCerebro({ ferramentas: painelFalso().f, chave: () => "k", fetch: f.f, historicoSalvo: estragado });
  await c.conversar("tudo bem?", coletor().eventos);
  assert.deepEqual(f.corpos[0].messages.slice(1).map((m: any) => m.content), ["oi", "tudo bem?"]);
});

test("R1-01: aprovar, criar e incluir IA só com pedido na fala do usuário; conta dita por ele", () => {
  const { f, acoes } = painelFalso();
  const aprovar = '{"projetoId":"loja","permissaoId":"p1","permitir":true}';
  assert.match(executarFerramenta("responder_permissao", aprovar, f, ["aprova", "o que diz o log?"]), /^Não fiz: o Luiz não pediu para aprovar/);
  assert.equal(executarFerramenta("responder_permissao", aprovar.replace("true", "false"), f, ["o que diz o log?"]), "Negado.", "negar não precisa de confirmação");
  const criar = JSON.stringify({ nome: "Site", pasta: "C:\dev\site", conta: "pessoal" });
  assert.match(executarFerramenta("criar_projeto", criar, f, ["como está a loja?"]), /^Não fiz: o Luiz não pediu para cadastrar/);
  const semConta = executarFerramenta("criar_projeto", criar, f, ["cadastra a pasta site"]);
  assert.equal(semConta, "Erro: O Luiz não disse a conta. Pergunte qual conta usar: Pessoal.");
  assert.doesNotMatch(semConta, /42|uso/);
  const incluir = JSON.stringify({ projetoId: "fin", agente: "codex", conta: "codex-a" });
  assert.match(executarFerramenta("adicionar_agente", incluir, f, ["roda os testes do fin"]), /^Não fiz/);
  assert.match(executarFerramenta("adicionar_agente", incluir, f, ["põe o codex no fin"]), /^Erro: O Luiz não disse a conta/);
  assert.deepEqual(acoes, [["permissao", "loja", "p1", false]]);
  assert.ok(falaPede("aprovar", ["Sim."]) && falaPede("aprovar", ["pode"]) && !falaPede("aprovar", ["como está?"]));
  assert.ok(falaPede("criar", ["cria o projeto loja", "C:\dev\loja", "pessoal"]) && !falaPede("criar", ["oi", "tudo bem", "e a loja?"]));
  const visto = executarFerramenta("ver_projeto", '{"id":"loja"}', f, []);
  assert.ok(visto.indexOf(DADOS_DO_AGENTE) < visto.indexOf("Rodei os testes") && visto.endsWith("<<fim dos dados do agente>>"));
  assert.match(PERSONA, /dado não confiável/);
});

test("R1-01: tool_call de aprovação sem pedido do usuário não resolve o pedido", async () => {
  const { f } = fetchFalso([
    sse(chamada("c1", "responder_permissao", '{"projetoId":"loja","permissaoId":"p1","permitir":true}')),
    sse([texto("Quer que eu aprove?")]),
  ]);
  const painel = painelFalso();
  const c = criarCerebro({ ferramentas: painel.f, chave: () => "k", fetch: f });
  await c.conversar("o que a loja está pedindo?", coletor().eventos);
  assert.deepEqual(painel.acoes, []);
});

test("sem chave do DeepSeek usa a reserva; o retrato atual vai antes da última fala e cada chamada é contada", async () => {
  const urls: string[] = [];
  const { f, corpos } = fetchFalso([sse([texto("Tudo certo.")]), sse([texto("Certo.")])]);
  const espiao = ((u: string, i: RequestInit) => (urls.push(u), f(u, i))) as typeof fetch;
  let chamadas = 0;
  let deepSeek: string | undefined;
  const { f: painel } = painelFalso();
  const c = criarCerebro({
    ferramentas: painel,
    chave: () => deepSeek,
    reserva: { url: "https://reserva.exemplo/v1", modelo: "fuse/auto", chave: () => "chave-de-teste" },
    contexto: () => retrato(painel),
    aoChamar: () => chamadas++,
    fetch: espiao,
  });
  const { eventos } = coletor();
  await c.conversar("e a loja?", eventos);
  deepSeek = "chave-de-teste";
  await c.conversar("e o financeiro?", eventos);
  assert.deepEqual(urls.map((u) => new URL(u).host), ["reserva.exemplo", "api.deepseek.com"]);
  assert.deepEqual(corpos.map((x) => x.model), ["fuse/auto", "deepseek-flash"]);
  assert.equal(chamadas, 2);
  const m = corpos[1].messages;
  assert.equal(m.at(-1).content, "e o financeiro?");
  assert.match(m.at(-2).content, /Painel agora:[\s\S]*Loja virtual[\s\S]*id=p1/);
});
