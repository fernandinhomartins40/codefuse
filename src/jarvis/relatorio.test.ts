import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AgenteResumo, ProjetoResumo, Tarefa } from "../tipos.js";

process.env.PAINEL_DADOS = mkdtempSync(join(tmpdir(), "codefuse-relatorio-"));
const { montarRelatorio, relatorio } = await import("./relatorio.js");
const { criarTarefa, editarTarefa } = await import("../plano.js");
const { criarComandos } = await import("./comandos.js");

const agente = (provedor: AgenteResumo["provedor"], status: AgenteResumo["status"]) => ({ provedor, status, permissoes: [] }) as unknown as AgenteResumo;
const projeto = (id: string, nome: string, agentes: AgenteResumo[], extra: Partial<ProjetoResumo> = {}) =>
  ({ id, nome, status: "pronto", agentes, permissoes: [], ...extra }) as unknown as ProjetoResumo;
const tarefa = (titulo: string, estado: Tarefa["estado"], atualizadaEm: number, motivo?: string) => ({ id: titulo, titulo, estado, atualizadaEm, criadaEm: 0, motivo }) as Tarefa;

test("relatório: mudanças, tarefas por projeto, IAs trabalhando, quem espera e o gasto", () => {
  const ps = [
    projeto("bora", "Boramarca", [agente("claude", "trabalhando")]),
    projeto("aprova", "Fuse Aprova", [agente("codex", "aguardando_permissao")], { status: "aguardando_permissao" }),
    projeto("loja", "Loja", [agente("claude", "pronto")]),
  ];
  const planos: Record<string, Tarefa[]> = {
    bora: [tarefa("Tela de cadastro", "feito", 200), tarefa("Testes", "fazendo", 50), tarefa("Logo", "feito", 50)],
    aprova: [tarefa("Teste do login", "bloqueado", 300, "o teste falhou.")],
  };
  const texto = montarRelatorio({ projetos: ps, tarefas: (id) => planos[id] ?? [], gastoHoje: 0.123, desde: 100 });
  assert.equal(
    texto,
    "Desde o último relatório, uma tarefa ficou pronta e uma travou. No Boramarca, duas de três tarefas feitas, uma em andamento. " +
      "No Fuse Aprova, uma tarefa, nenhuma feita ainda. Travou: Teste do login, o teste falhou. Trabalhando agora: Claude no Boramarca. " +
      "Fuse Aprova espera você. Hoje a IA paga custou doze centavos de dólar.",
  );
  assert.doesNotMatch(texto, /[*#`_\n]/, "sem markdown: vai ser falado");
});

test("relatório sem novidade, sem gasto e sem projetos", () => {
  const ps = [projeto("loja", "Loja", [agente("claude", "pronto")])];
  const texto = montarRelatorio({ projetos: ps, tarefas: () => [tarefa("Logo", "feito", 10)], gastoHoje: 0, desde: 100 });
  assert.equal(texto, "Nada mudou nos planos desde o último relatório. No Loja, tudo feito. Nenhuma IA trabalhando agora. Hoje não houve gasto com IA paga.");
  assert.equal(montarRelatorio({ projetos: [], tarefas: () => [], gastoHoje: 2.5 }), "Nenhum projeto no painel. Hoje a IA paga custou dois dólares e cinquenta centavos.");
});

test("relatorio() lê o plano gravado e o próximo conta só o que mudou depois", () => {
  const ps = [projeto("kondify", "Kondify", [])];
  const t = criarTarefa("kondify", { titulo: "Reservas" });
  const primeiro = relatorio(ps, 1000);
  assert.match(primeiro, /^No Kondify, uma tarefa, nenhuma feita ainda\./, "o primeiro não tem 'desde o último'");
  editarTarefa("kondify", t.id, { estado: "feito" });
  assert.match(relatorio(ps, Date.now() + 1000), /^Desde o último relatório, uma tarefa ficou pronta\. No Kondify, tudo feito\./);
  assert.match(relatorio(ps), /^Nada mudou/);
});

test("gatilhos por voz do relatório, sem IA", () => {
  const resolver = criarComandos({
    projetos: () => [],
    plano: () => ({ tarefas: [], resumo: "" }),
    pedir: assert.fail,
    responderPermissao: assert.fail,
    parar: assert.fail,
    relatorio: () => "RELATORIO",
  });
  for (const f of ["Fuseco, relatório.", "relatório", "me dá o relatório", "Me dê um relatório geral", "Como estão os projetos?", "como andam meus projetos"]) {
    assert.equal(resolver(f)?.fala, "RELATORIO", f);
  }
  assert.notEqual(resolver("status")?.fala, "RELATORIO");
});
