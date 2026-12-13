import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import type { AgenteResumo, Cartao, PerfilResumo, ProjetoResumo } from "../tipos.js";
import type { Cerebro } from "./contratos.js";
import type { Gestao } from "../gestao.js";
import { contaPadrao, criarFluxos, iasDitas, nomeDito, pastasParecidas } from "./fluxos.js";
import { criarComandos, criarFuseco } from "./comandos.js";
import { dica, transcreverNaNuvem, wav } from "../voz/nuvem.js";

// As pastas de verdade do dono, com as parecidas que confundiam.
const NOMES = ["fuseaprova", "fuse-aprova-1.2.2-aab", "pilot-fuseaprova", "fuse-control", "fuse-control-wt", "fuse-acesso", "fusai", "fusemovie", "Kondify", "rapidinho-entrega", "garfeed", "garfeed-asaas", "velomail"];
const perfil = (id: string, provedor: PerfilResumo["provedor"], extra: Partial<PerfilResumo> = {}): PerfilResumo => ({ id, nome: id, provedor, pasta: id, logado: true, ...extra });

function montar(o: { perfis?: PerfilResumo[] } = {}) {
  const raiz = mkdtempSync(join(tmpdir(), "fuseco-"));
  for (const n of NOMES) mkdirSync(join(raiz, n));
  writeFileSync(join(raiz, "fuse-control-wt", ".git"), "gitdir: x");
  const projetos: ProjetoResumo[] = [];
  const contas: Record<string, string> = {};
  const acoes: string[] = [];
  const novo = (nome: string, pasta: string, agentes: [string, string][]) => {
    const p = { id: nome.toLowerCase().replace(/ /g, "-"), nome, pasta, status: "parado", permissoes: [], ultimoResumo: "", agentes: agentes.map(([provedor, pf]) => ({ provedor, perfil: pf, status: "parado", permissoes: [] }) as unknown as AgenteResumo) } as unknown as ProjetoResumo;
    projetos.push(p);
    return p;
  };
  const perfis = o.perfis ?? [perfil("claude-profile1", "claude", { usoPercentual: 0 }), perfil("claude-principal", "claude", { usoPercentual: 99, email: "dono@exemplo.com" }), perfil("codex-principal", "codex"), perfil("google", "antigravity", { logado: null })];
  const gestao = {
    criarProjeto: (n: { nome: string; pasta: string; perfil: string }) => novo(n.nome, n.pasta, [[perfis.find((p) => p.id === n.perfil)!.provedor, n.perfil]]),
    adicionarAgente: (id: string, a: { provedor: AgenteResumo["provedor"]; perfil: string }) => {
      const p = projetos.find((x) => x.id === id)!;
      p.agentes.push({ ...a, status: "parado", permissoes: [] } as unknown as AgenteResumo);
      return p;
    },
    trocarConta: (id: string, ia: string, conta: string) => void (contas[`${id}:${ia}`] = conta),
    removerProjeto: (id: string) => void projetos.splice(projetos.findIndex((p) => p.id === id), 1),
  } as unknown as Gestao;
  const pedir = (id: string, t: string) => void acoes.push(`${id}:${t}`);
  const fluxos = criarFluxos({ projetos: () => projetos, perfis: () => perfis, gestao: () => gestao, pedir, raizes: () => [raiz] });
  const ia: string[] = [];
  const cerebro: Cerebro = { conversar: async (t, ev) => (ia.push(t), ev.fim()), interromper() {}, esquecer() {}, encerrar: async () => {} };
  const { fuseco } = criarFuseco(() => cerebro, criarComandos({ projetos: () => projetos, plano: () => ({ tarefas: [], resumo: "" }), pedir, responderPermissao() {}, parar() {}, fluxos }), fluxos);
  const turno = async (f: (ev: Parameters<Cerebro["conversar"]>[1]) => Promise<void>) => {
    const r = { fala: "", abriu: "", cartao: undefined as Cartao | null | undefined };
    await f({ frase: (x) => (r.fala += x), fim() {}, erro: assert.fail, abrir: (id) => (r.abriu = id), cartao: (c) => (r.cartao = c) });
    return r;
  };
  return {
    raiz, projetos, perfis, contas, acoes, ia, novo, fluxos,
    dizer: (t: string) => turno((ev) => fuseco.conversar(t, ev)),
    tocar: (c: Cartao, ids: string[], texto?: string) => turno((ev) => fuseco.escolher!(c.id, ids, texto, ev)),
  };
}

test("a conversa que travou em 13/12: abrir o Fuse Aprova em duas falas, sem IA e sem perguntar conta", async () => {
  for (const fala of ["Fuseco, abra o meu projeto Fuse à prova.", "eu queria que você abrisse o Fuse Aprova aqui pra mim ver", "abre o projeto Fusia Prova", "abrir fuse aprova"]) {
    const m = montar();
    const r = await m.dizer(fala);
    assert.equal(r.cartao?.titulo, "Abrir Fuseaprova com quais IAs?", fala);
    assert.equal(basename(r.cartao!.detalhe!), "fuseaprova", fala);
    assert.equal(r.cartao!.opcoes[0].detalhe, "claude-principal, dono@exemplo.com", "a conta aparece no cartão");
    assert.doesNotMatch(r.fala, /conta/);
    const fim = await m.dizer("Pode ser, o Claudio na conta principal.");
    assert.deepEqual([fim.abriu, fim.cartao], ["fuseaprova", null], fala);
    assert.deepEqual(m.projetos[0].agentes.map((a) => [a.provedor, a.perfil]), [["claude", "claude-principal"]]);
    assert.deepEqual(m.ia, [], `${fala}: não pode ir à IA`);
  }
});

test("as três IAs por voz ou por toque; a pasta já aberta só abre", async () => {
  const m = montar();
  await m.dizer("abre o kondify");
  assert.equal((await m.dizer("pode usar as três nele")).abriu, "kondify");
  assert.deepEqual(m.projetos[0].agentes.map((a) => a.perfil), ["claude-principal", "codex-principal", "google"]);
  const r = await m.dizer("abre o kondify");
  assert.deepEqual([r.abriu, r.cartao], ["kondify", null]);
  const c = (await m.dizer("abre o velo mail")).cartao!;
  assert.equal((await m.tocar(c, ["codex", "inventada"])).abriu, "velomail");
  assert.deepEqual(m.projetos[1].agentes.map((a) => a.provedor), ["codex"]);
  assert.equal((await m.tocar(c, ["claude"])).fala, "", "cartão que já saiu não age");
  assert.equal(m.projetos.length, 2);
});

test("nome duvidoso mostra as pastas parecidas; a escolha vale por ordem, nome ou toque", async () => {
  const m = montar();
  const r = await m.dizer("abre o Fuser Promp");
  assert.equal(r.cartao!.opcoes[0].rotulo, "fuseaprova");
  assert.equal(r.cartao!.pasta, "Escolher no computador");
  assert.equal(r.cartao!.inicio, m.raiz);
  assert.match((await m.dizer("a primeira")).cartao!.titulo, /Fuseaprova com quais/);
  assert.equal((await m.dizer("cancela")).cartao, null);
  assert.equal(m.projetos.length, 0);
  const outra = join(m.raiz, "fusai");
  const d = await m.dizer("abre o Fuser Promp");
  assert.equal((await m.tocar(d.cartao!, ["pasta"], outra)).cartao!.detalhe, outra);
});

test("criar projeto: pede só o nome e o lugar, e cria a pasta", async () => {
  const m = montar();
  assert.equal((await m.dizer("cria um projeto novo")).cartao!.campo, "Nome do projeto");
  const r = await m.dizer("Agenda Médica.");
  assert.equal(r.cartao!.opcoes[0].detalhe, join(m.raiz, "agenda-medica"));
  assert.ok(!existsSync(join(m.raiz, "agenda-medica")), "nada é criado antes da escolha");
  await m.dizer("pode");
  assert.ok(existsSync(join(m.raiz, "agenda-medica")));
  assert.equal((await m.dizer("codex e claude")).fala, "Pronto. Agenda medica aberto com Claude e Codex.");
  assert.match((await m.dizer("quero criar uma pasta chamada Robô de Vendas")).fala, /Robô de Vendas/);
  assert.deepEqual(m.ia, []);
});

test("incluir IA é direto; trocar conta só com a escolha do dono; tirar confirma", async () => {
  const m = montar();
  m.novo("Kondify", join(m.raiz, "Kondify"), [["claude", "claude-profile1"]]);
  m.novo("Loja", join(m.raiz, "loja"), [["claude", "claude-profile1"]]);
  assert.equal((await m.dizer("põe o Codex no Kondify")).fala, "Codex no Kondify.");
  assert.equal(m.projetos[0].agentes[1].perfil, "codex-principal");
  const c = (await m.dizer("troca a conta do Claude no Kondify")).cartao!;
  assert.deepEqual(c.opcoes.map((o) => [o.id, !!o.desligada]), [["claude-profile1", true], ["claude-principal", false]]);
  assert.deepEqual(m.contas, {}, "mostrar não troca");
  await m.tocar(c, ["claude-profile1"]);
  assert.deepEqual(m.contas, {}, "opção desligada não vale");
  await m.tocar(c, ["claude-principal"]);
  assert.deepEqual(m.contas, { "kondify:claude": "claude-principal" });
  await m.dizer("tira a Loja do painel");
  assert.equal(m.projetos.length, 2);
  await m.dizer("sim");
  assert.deepEqual(m.projetos.map((p) => p.id), ["kondify"]);
  assert.deepEqual(m.ia, []);
});

test("cartão na tela não captura um pedido novo, e o plano começa com um sim", async () => {
  const m = montar();
  const k = m.novo("Kondify", join(m.raiz, "Kondify"), [["claude", "claude-principal"]]);
  await m.dizer("abre o velomail");
  await m.dizer("no Kondify, manda o Claude revisar a tela de login");
  assert.deepEqual(m.acoes, ["kondify:manda o Claude revisar a tela de login"]);
  assert.equal(m.projetos.length, 1);
  m.fluxos.plano(k, [{ id: "1", titulo: "Revisar login", estado: "falta", provedor: "claude", criadaEm: 0, atualizadaEm: 0 }]);
  assert.deepEqual(m.fluxos.atual()!.linhas, ["1. Revisar login (Claude)"]);
  assert.equal((await m.dizer("sim")).fala, "Comecei o plano do Kondify.");
  assert.equal(m.acoes.at(-1), "kondify:ok");
  await m.dizer("abre o arquivo de configuração do banco de dados");
  assert.equal(m.ia.length, 1, "não é projeto: vai ao cérebro");
});

test("conta padrão: a marcada, a principal ou a primeira logada; nunca pelo uso", () => {
  const l = [perfil("a", "claude", { usoPercentual: 0 }), perfil("principal", "claude", { usoPercentual: 100 }), perfil("c", "claude", { logado: false, padrao: true })];
  assert.equal(contaPadrao(l, "claude")!.id, "principal");
  assert.equal(contaPadrao([...l, perfil("d", "claude", { padrao: true })], "claude")!.id, "d");
  assert.equal(contaPadrao(l, "codex"), undefined);
});

test("nomes e IAs como a transcrição entrega", () => {
  assert.equal(nomeDito("o meu projeto Fuse à prova aqui pra mim ver"), "fuse a prova");
  assert.deepEqual(iasDitas("o Claudio e o codecs"), ["claude", "codex"]);
  assert.deepEqual(iasDitas("anti-gravidade"), ["antigravity"]);
  const pastas = NOMES.map((nome) => ({ nome, caminho: nome, copia: nome.endsWith("-wt") }));
  assert.equal(pastasParecidas("fuse control", pastas).certa?.nome, "fuse-control");
  assert.equal(pastasParecidas("gar feed", pastas).certa?.nome, "garfeed");
  assert.deepEqual(pastasParecidas("planilha de custos", pastas), { certa: undefined, parecidas: [] });
});

test("transcrição pela internet: nomes como dica, chave só no cabeçalho, invenção do Whisper descartada", async () => {
  let pedido: { url: string; init: RequestInit } | undefined;
  const responde = (status: number, text = "") => (async (url: string, init: RequestInit) => ((pedido = { url, init }), new Response(JSON.stringify({ text }), { status }))) as unknown as typeof fetch;
  const chave = `gsk_${"x".repeat(30)}`;
  assert.equal(await transcreverNaNuvem(new Float32Array(1600), chave, ["Fuse Aprova"], responde(200, " Abre o Fuse Aprova. ")), "Abre o Fuse Aprova.");
  assert.match(pedido!.url, /^https:\/\/api\.groq\.com\//);
  const corpo = pedido!.init.body as FormData;
  assert.match(String(corpo.get("prompt")), /Fuse Aprova\.$/);
  assert.equal(corpo.get("language"), "pt");
  assert.equal(await transcreverNaNuvem(new Float32Array(1), chave, [], responde(200, "Legendas pela comunidade Amara.org")), "");
  await assert.rejects(transcreverNaNuvem(new Float32Array(1), chave, [], responde(401)), /recusou a chave/);
  assert.ok(dica(Array.from({ length: 200 }, (_, i) => `projeto-${i}`)).length < 600);
  assert.equal(wav(new Float32Array(10)).length, 64);
});
