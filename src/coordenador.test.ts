import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Motor, OpcoesTurno, Provedor, ResultadoTurno } from "./motores/contrato.js";
import type { Perfil, Projeto } from "./config.js";
import type { EventoWs } from "./tipos.js";

const DADOS = mkdtempSync(join(tmpdir(), "painel-coord-"));
process.env.PAINEL_DADOS = DADOS;
const { criarCoordenador, ehOk, lerPlanoDoModelo, lerRelato, SEM_CHAVE_COORDENADOR } = await import("./coordenador.js");
const { ProjetoSessoes } = await import("./sessoes.js");
const { listarTarefas } = await import("./plano.js");

/** Motor falso: guarda os turnos; `segurar` deixa o turno aberto até liberar; `resultado` decide o fim. */
function motorFalso(provedor: Provedor) {
  const turnos: OpcoesTurno[] = [];
  const m: { turnos: OpcoesTurno[]; segurar: boolean; liberar: () => void; resultado: ResultadoTurno; motor: Motor } = {
    turnos,
    segurar: false,
    liberar: () => {},
    resultado: { ok: true, resumo: "Feito." } as ResultadoTurno,
    motor: {
      provedor,
      async executarTurno(op: OpcoesTurno) {
        turnos.push(op);
        if (m.segurar) await new Promise<void>((r) => (m.liberar = r));
        return m.resultado;
      },
      arquivoLogin: () => undefined,
      comandoLogin: () => ({ exe: "x", args: [], env: {} }),
      pastaPadrao: (id: string) => id,
    } as Motor,
  };
  return m;
}

let seq = 0;
function montar(respostas: string[], opcoes: { semCerebro?: boolean; midia?: (descricao: string) => Promise<string[]> } = {}) {
  const pasta = mkdtempSync(join(tmpdir(), "coord-proj-"));
  const perfis: Perfil[] = [
    { id: "pessoal", nome: "Pessoal", pasta, provedor: "claude" },
    { id: "gpt", nome: "ChatGPT", pasta, provedor: "codex" },
  ];
  const projeto: Projeto = {
    id: `teste-${++seq}`,
    nome: "Teste",
    pasta,
    prioridade: 1,
    agentes: [
      { provedor: "claude", perfil: "pessoal", isolar: false },
      { provedor: "codex", perfil: "gpt", isolar: false },
    ],
  };
  const motores = { claude: motorFalso("claude"), codex: motorFalso("codex") };
  const p = new ProjetoSessoes(projeto, { perfil: (id) => perfis.find((x) => x.id === id), motor: (x) => motores[x as "claude" | "codex"]?.motor });
  const sessoes = new Map([[projeto.id, p]]);
  const eventos: EventoWs[] = [];
  const perguntas: { sistema: string; usuario: string }[] = [];
  const midias: string[] = [];
  const c = criarCoordenador({
    sessoes,
    transmitir: (e) => eventos.push(e),
    pensar: () =>
      opcoes.semCerebro
        ? undefined
        : async (sistema, usuario) => {
            perguntas.push({ sistema, usuario });
            const r = respostas.shift();
            if (r === undefined) throw new Error("sem resposta");
            return r;
          },
    gerarMidia: async (pedido, projetoSessoes) => {
      midias.push(pedido.descricao);
      const arquivos = opcoes.midia ? await opcoes.midia(pedido.descricao) : [join(pasta, "assets", "sol.png")];
      for (const f of arquivos) projetoSessoes.agente("codex")!.registrar("claude", `A imagem gerada: ${f}`, { autor: "codex", arquivo: f });
      return arquivos;
    },
  });
  const coordenador = (t: string) => p.linha.filter((e) => e.autor === "coordenador" && e.tipo !== "voce").map((e) => e.texto);
  return { c, p, id: projeto.id, motores, eventos, perguntas, midias, coordenador };
}

async function esperar(cond: () => boolean, ms = 2000) {
  const fim = Date.now() + ms;
  while (!cond()) {
    if (Date.now() > fim) throw new Error("tempo esgotado");
    await new Promise((r) => setTimeout(r, 5));
  }
}

const PLANO_SOL = JSON.stringify({
  resposta: "Duas tarefas.",
  tarefas: [
    { titulo: "Imagem de um sol", tipo: "imagem", instrucao: "Um sol amarelo simples, fundo branco.", depende: [] },
    { titulo: "Criar ola.txt", tipo: "codigo", instrucao: "Crie ola.txt com uma frase e cite a imagem.", depende: [1] },
  ],
});

test("ok digitado: só frases inteiras de aprovação", () => {
  for (const t of ["ok", "Pode", "pode começar", "Começa.", "sim, manda", "OK!", "bora"]) assert.ok(ehOk(t), t);
  for (const t of ["ok, mas troque o sol pela lua", "não", "pode trocar a cor?", "começa pelo rodapé"]) assert.ok(!ehOk(t), t);
});

test("lerPlanoDoModelo aceita ```json, limita dependências às tarefas anteriores e descarta sem título", () => {
  const r = lerPlanoDoModelo('```json\n{"resposta":"x","tarefas":[{"titulo":"A","tipo":"codigo","instrucao":"a","depende":[2,1]},{"titulo":"B","tipo":"foto","depende":[1,5]},{"titulo":""}]}\n```');
  assert.equal(r.tarefas.length, 2);
  assert.deepEqual(r.tarefas[0].depende, []);
  assert.deepEqual(r.tarefas[1].depende, [1]);
  assert.equal(r.tarefas[1].tipo, "codigo");
  assert.equal(r.tarefas[1].instrucao, "B");
  assert.throws(() => lerPlanoDoModelo("sem json"));
});

test("a tarefa de código vai para a IA que o dono pediu; IA fora do projeto ou inventada cai no Claude", async () => {
  const t = (titulo: string, ia: string | null) => ({ titulo, tipo: "codigo", instrucao: titulo, depende: [], ia });
  const { c, id } = montar([JSON.stringify({ resposta: "", tarefas: [t("a", "codex"), t("b", null), t("c", "antigravity"), t("d", "gemini")] })]);
  await c.receber(id, "o Codex faz a tarefa a");
  assert.deepEqual(listarTarefas(id).map((x) => x.provedor), ["codex", "claude", "claude", "claude"]);
});

test("pedido vira plano proposto e nada vai às IAs antes do ok; depois do ok a imagem passa o caminho para o Claude", async () => {
  const { c, p, id, motores, eventos, midias, coordenador } = montar([PLANO_SOL]);
  await c.receber(id, "crie um arquivo ola.txt com uma frase e uma imagem pequena de um sol");

  const tarefas = listarTarefas(id);
  assert.deepEqual(tarefas.map((t) => [t.titulo, t.provedor, t.estado]), [
    ["Imagem de um sol", "codex", "falta"],
    ["Criar ola.txt", "claude", "falta"],
  ]);
  assert.equal(c.estadoPlano(id).aguardando, true);
  assert.equal(motores.claude.turnos.length + motores.codex.turnos.length + midias.length, 0);
  assert.match(coordenador("").at(-1)!, /1\. Imagem de um sol \(Codex\)\n2\. Criar ola\.txt \(Claude, depois da 1\)/);
  assert.ok(eventos.some((e) => e.tipo === "plano" && e.aguardando === true));
  assert.ok(p.linha.some((e) => e.autor === "voce" && e.para === "coordenador" && e.texto.startsWith("crie um arquivo")));

  await c.receber(id, "pode começar");
  await esperar(() => coordenador("").at(-1)!.startsWith("Pronto"));
  assert.equal(midias.length, 1);
  assert.equal(motores.claude.turnos.length, 1);
  assert.match(motores.claude.turnos[0].texto, /Crie ola\.txt[\s\S]*Arquivos entregues na tarefa anterior:\n- .*sol\.png/);
  assert.deepEqual(listarTarefas(id).map((t) => t.estado), ["feito", "feito"]);
  assert.equal(c.estadoPlano(id).aguardando, false);
  // O pedido ao Claude aparece como do coordenador, e a fala final diz que acabou.
  assert.ok(p.linha.some((e) => e.tipo === "voce" && e.autor === "coordenador" && e.agente === "claude"));
  assert.match(coordenador("").at(-1) ?? "", /^Pronto, as 2 tarefas foram feitas\.\n- Claude: /);
});

test("Começar pela rota e ajuste: outro texto refaz o plano com o ajuste", async () => {
  const novo = JSON.stringify({ resposta: "", tarefas: [{ titulo: "Imagem de uma lua", tipo: "imagem", instrucao: "Uma lua.", depende: [] }] });
  const { c, id, perguntas, midias } = montar([PLANO_SOL, novo]);
  await c.receber(id, "uma imagem de um sol e ola.txt");
  await c.receber(id, "troque o sol por uma lua e tire o ola.txt");
  assert.match(perguntas[1].usuario, /Ajuste pedido pelo dono: troque o sol/);
  assert.match(perguntas[1].usuario, /1\. Imagem de um sol/);
  assert.deepEqual(listarTarefas(id).map((t) => t.titulo), ["Imagem de uma lua"]);
  assert.equal(midias.length, 0);
  c.comecar(id);
  await esperar(() => listarTarefas(id)[0].estado === "feito");
  assert.throws(() => c.comecar(id), /Nenhum plano/);
});

test("sem chave do DeepSeek nem da Fusai: vai direto para a IA principal e avisa", async () => {
  const { c, id, motores, coordenador } = montar([], { semCerebro: true });
  await c.receber(id, "corrige o rodapé");
  await esperar(() => motores.claude.turnos.length === 1);
  assert.equal(motores.claude.turnos[0].texto, "corrige o rodapé");
  assert.deepEqual(coordenador(""), [SEM_CHAVE_COORDENADOR]);
  assert.equal(listarTarefas(id).length, 0);
});

test("IA ocupada recebe a tarefa na fila; erro bloqueia e a dependente espera; permissão nunca é aprovada pelo coordenador", async () => {
  const plano = JSON.stringify({
    tarefas: [
      { titulo: "Código", tipo: "codigo", instrucao: "faça o código", depende: [] },
      { titulo: "Depois", tipo: "codigo", instrucao: "use o código", depende: [1] },
    ],
  });
  const { c, p, id, motores, coordenador } = montar([plano]);
  const claude = p.agente("claude")!;
  motores.claude.segurar = true;
  void claude.enviar("trabalho do dono", "voce"); // ocupado com outra coisa
  await c.receber(id, "faz o código");
  await c.receber(id, "ok");
  assert.equal(listarTarefas(id)[0].estado, "fazendo");
  assert.equal(claude.filaAtual.length, 1); // na fila dela, sem furar
  assert.match(claude.filaAtual[0], /^Tarefa 1 de 2 do plano do Fuseco[\s\S]*faça o código[\s\S]*Feito: [\s\S]*Falta: /); // com o plano e o pedido de relato
  motores.claude.resultado = { ok: false, erro: "Falhou o build." };
  motores.claude.liberar(); // o trabalho do dono termina com erro: a Sessao segura a fila
  await esperar(() => !claude.ocupado);
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(listarTarefas(id)[0].estado, "fazendo"); // a tarefa espera na fila, não é culpa dela
  // O dono manda outra mensagem, a fila segue e a tarefa do coordenador também falha.
  motores.claude.segurar = false;
  void claude.enviar("segue", "voce");
  // Primeiro erro da tarefa: o coordenador pede de novo à mesma IA (sem outra IA no projeto, não passa adiante).
  await esperar(() => coordenador("").some((t) => t.includes("Pedi para ele tentar de novo")));
  await esperar(() => !claude.ocupado && claude.filaAtual.length === 1 && claude.filaAtual[0].startsWith("Tarefa 1")); // a nova tentativa espera atrás do "segue", que falhou
  motores.codex.resultado = { ok: false, erro: "Falhou o build." }; // a outra IA também falha
  void claude.enviar("mais uma", "voce");
  await esperar(() => coordenador("").at(-1)!.startsWith("Parei"));
  assert.ok(coordenador("").some((t) => t.includes("Passei para o Codex")));
  assert.deepEqual(listarTarefas(id).map((t) => t.estado), ["bloqueado", "falta"]);
  assert.match(listarTarefas(id)[0].motivo ?? "", /Falhou o build/);
  assert.match(coordenador("").at(-1)!, /1 tarefa espera a bloqueada/);
  assert.equal(p.resumo().permissoes.length, 0);
});

test("pedido de permissão fica com o dono: a tarefa espera em fazendo", async () => {
  const plano = JSON.stringify({ tarefas: [{ titulo: "Rodar", tipo: "codigo", instrucao: "rode o build", depende: [] }] });
  const { c, p, id, motores } = montar([plano]);
  motores.claude.motor.executarTurno = async (op) => {
    const r = await op.eventos.pedirPermissao({ ferramenta: "Bash", resumo: "npm run build", podeSempre: false }, op.sinal);
    return { ok: r.permitir, resumo: "ok" };
  };
  await c.receber(id, "roda o build");
  c.comecar(id);
  await esperar(() => p.resumo().permissoes.length === 1);
  await new Promise((r) => setTimeout(r, 30));
  assert.equal(p.resumo().permissoes.length, 1);
  assert.equal(listarTarefas(id)[0].estado, "fazendo");
  assert.ok(p.responderPermissao(p.resumo().permissoes[0].id, true));
  await esperar(() => listarTarefas(id)[0].estado === "feito");
});

test("onde parei: a IA resume ao abrir, em duas linhas, e não é chamada de novo se nada mudou", async () => {
  const plano = JSON.stringify({ tarefas: [{ titulo: "Uma", tipo: "codigo", instrucao: "x", depende: [] }] });
  const { c, id, perguntas, eventos } = montar([plano, "Linha um.\nLinha dois.\nLinha três."]);
  await c.receber(id, "faça uma");
  assert.equal(c.estadoPlano(id).resumo, "Falta: Uma (Claude).");
  c.abrir(id);
  await esperar(() => perguntas.length === 2);
  await esperar(() => c.estadoPlano(id).resumo === "Linha um.\nLinha dois.");
  assert.ok(eventos.some((e) => e.tipo === "plano" && e.resumo === "Linha um.\nLinha dois."));
  c.abrir(id);
  c.abrir(id);
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(perguntas.length, 2);
  // Algo mudou: volta ao texto montado e a próxima abertura pergunta de novo.
  c.comecar(id);
  await esperar(() => listarTarefas(id)[0].estado === "feito");
  assert.notEqual(c.estadoPlano(id).resumo, "Linha um.\nLinha dois.");
  c.abrir(id);
  await esperar(() => perguntas.length === 3);
});

test("relato da IA: Feito e Falta no fim, nada vira sem falta, sem ponto final na falta", () => {
  assert.equal(lerRelato("Só texto, sem relato."), undefined);
  assert.deepEqual(lerRelato("Mexi no preço.\n\n**Feito:** troquei o total.\nFalta: nada."), { feito: "troquei o total.", falta: undefined });
  assert.equal(lerRelato("Feito: revisei\nFalta: nada desta tarefa")?.falta, undefined);
  assert.deepEqual(lerRelato("Feito: li o código\nFalta: rodar os testes, sem npm aqui."), { feito: "li o código", falta: "rodar os testes, sem npm aqui" });
});

test("app fecha com o plano andando: ele volta esperando o ok, com o feito guardado, e ajustar não apaga o que foi feito", async () => {
  const plano = JSON.stringify({ tarefas: [{ titulo: "Um", tipo: "codigo", instrucao: "faça um", depende: [] }, { titulo: "Dois", tipo: "codigo", instrucao: "faça dois", depende: [1] }, { titulo: "Três", tipo: "codigo", instrucao: "faça três", depende: [2] }] });
  const { c, p, id, motores } = montar([plano]);
  await c.receber(id, "faz tudo");
  const [um, dois] = listarTarefas(id);
  assert.deepEqual([dois.depende, dois.pedido, dois.plano === um.plano], [[um.id], "faz tudo", true]);
  // A primeira termina; a segunda fica aberta quando o app "fecha".
  const rodar = motores.claude.motor.executarTurno;
  motores.claude.motor.executarTurno = async (op) => {
    motores.claude.segurar = op.texto.includes("faça dois");
    return rodar(op);
  };
  c.comecar(id);
  await esperar(() => listarTarefas(id)[1].estado === "fazendo");
  const resposta = JSON.stringify({ tarefas: [{ titulo: "Dois e meio", tipo: "codigo", instrucao: "outra coisa", depende: [] }] });
  const denovo = criarCoordenador({ sessoes: new Map([[id, p]]), transmitir: () => {}, pensar: () => async () => resposta, gerarMidia: async () => [] });
  assert.deepEqual(listarTarefas(id).map((t) => t.estado), ["feito", "falta", "falta"]);
  assert.equal(denovo.estadoPlano(id).aguardando, true); // não recomeça sozinho
  await denovo.receber(id, "troca o resto");
  assert.deepEqual(listarTarefas(id).map((t) => t.titulo), ["Um", "Dois e meio"]);
  motores.claude.liberar();
});

test("resolver: a tarefa travada volta para a IA com o motivo; de um plano já fechado, vira um plano só dela", async () => {
  const plano = JSON.stringify({ tarefas: [{ titulo: "Um", tipo: "codigo", instrucao: "faça um", depende: [] }] });
  const { c, id, motores, coordenador } = montar([plano]);
  motores.claude.resultado = motores.codex.resultado = { ok: false, erro: "Falhou o build." }; // as duas IAs falham: o plano trava
  await c.receber(id, "faz um");
  c.comecar(id);
  await esperar(() => coordenador("").at(-1)!.startsWith("Parei"));
  const [um] = listarTarefas(id);
  assert.equal(um.estado, "bloqueado");
  assert.throws(() => c.resolver(id, ["nao-existe"]), /Nada para resolver/);
  motores.claude.resultado = motores.codex.resultado = { ok: true, resumo: "Feito: corrigi o build\nFalta: nada" } as never;
  const ia = motores[listarTarefas(id)[0].provedor as "claude" | "codex"]; // a tarefa pode ter passado para a outra IA
  const antes = ia.turnos.length;
  assert.equal(c.resolver(id, [um.id]), 1);
  await esperar(() => coordenador("").at(-1)!.startsWith("Pronto"));
  const pedido = ia.turnos[antes]?.texto ?? "";
  assert.match(pedido, /O dono pediu para resolver[\s\S]*Falhou o build[\s\S]*faça um/);
  assert.equal(listarTarefas(id)[0].estado, "feito");
  assert.equal(listarTarefas(id)[0].motivo, undefined);
});
