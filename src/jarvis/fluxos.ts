// O que dá para fazer no app pelo Fuseco, como fluxos prontos: abrir, criar, incluir IA, trocar conta, tirar do painel.
// Cada fluxo acha sozinho o que pode (pasta, conta padrão) e, quando falta uma escolha, põe um cartão na tela.
// Nada aqui chama IA: o cérebro só diz qual fluxo, e os pedidos comuns nem passam por ele (comandos.ts).
import { existsSync, mkdirSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { gerarId, listarPastas, type Gestao } from "../gestao.js";
import { NOME_PROVEDOR, PROVEDORES, type Provedor } from "../motores/contrato.js";
import type { Cartao, OpcaoCartao, PerfilResumo, ProjetoResumo, Tarefa } from "../tipos.js";
import { distancia, normalizar, projetoParecido, som } from "../voz/roteador.js";

export interface Passo {
  fala: string;
  abrir?: string; // projeto que a tela deve abrir
}

export interface Pasta {
  nome: string;
  caminho: string;
  copia?: boolean; // git worktree: cópia de outro projeto, fica para o fim
  quando?: number; // última mudança: no empate, a pasta em uso vem antes
}

export interface DepsFluxos {
  projetos(): ProjetoResumo[];
  perfis(): PerfilResumo[];
  gestao(): Pick<Gestao, "criarProjeto" | "adicionarAgente" | "trocarConta" | "removerProjeto"> | undefined;
  /** Pedido ao coordenador do projeto ("ok" começa o plano que espera). */
  pedir(projetoId: string, texto: string): void;
  raizes?: () => string[]; // pastas onde moram os projetos; padrão: raizesDoPc
}

const junta = (n: string[], e = "e") => (n.length < 2 ? (n[0] ?? "") : `${n.slice(0, -1).join(", ")} ${e} ${n.at(-1)}`);
const tratar = (nome: string) => nome.charAt(0).toUpperCase() + nome.slice(1).replace(/[-_]+/g, " ");
const limpo = (t: string) => normalizar(t).replace(/[^a-z0-9 ]+/g, " ").replace(/\s+/g, " ").trim();
const VALIDADE = 10 * 60_000; // cartão esquecido na tela não captura uma fala de outro assunto

/**
 * Conta de cada IA para projeto novo: a que o dono marcou como padrão; sem marca, a que tem "principal" no nome; senão a
 * primeira logada da lista. O uso da conta nunca entra aqui (regra 1), e o cartão mostra qual é antes de confirmar.
 */
export function contaPadrao(perfis: PerfilResumo[], provedor: Provedor): PerfilResumo | undefined {
  const servem = perfis.filter((p) => p.provedor === provedor && p.logado !== false);
  return servem.find((p) => p.padrao) ?? servem.find((p) => /principal/i.test(`${p.id} ${p.nome}`)) ?? servem[0];
}

/** Onde moram os projetos: a pasta de cima dos já cadastrados, e as pastas de trabalho comuns (C:\FuseDev, C:\dev...). */
export function raizesDoPc(projetos: ProjetoResumo[]): string[] {
  const dasUnidades = (listarPastas("").unidades ?? []).flatMap((u) => {
    try {
      return listarPastas(u).pastas.filter((n) => /dev|proj|code|codigo|repos|workspace/i.test(n)).map((n) => join(u, n));
    } catch {
      return []; // unidade sem disco
    }
  });
  const daCasa = ["Projetos", "Projects", "dev", join("source", "repos")].map((n) => join(homedir(), n));
  // A raiz de uma unidade (C:\) tem de tudo: não serve para procurar projeto.
  const todas = [...projetos.map((p) => dirname(p.pasta)), ...dasUnidades, ...daCasa].filter((c) => dirname(c) !== c && existsSync(c));
  return [...new Map(todas.map((c) => [resolve(c).toLowerCase(), resolve(c)])).values()];
}

function pastasDe(raizes: string[]): Pasta[] {
  return raizes.flatMap((r) => {
    try {
      return listarPastas(r).pastas.map((nome) => {
        const caminho = join(r, nome);
        const git = statSync(join(caminho, ".git"), { throwIfNoEntry: false });
        return { nome, caminho, copia: !!git?.isFile(), quando: (git ?? statSync(caminho, { throwIfNoEntry: false }))?.mtimeMs };
      });
    } catch {
      return [];
    }
  });
}

const SOBRA = /^(?:(?:o|a|os|as|um|uma|meu|minha|projeto|projetos|pasta|app|aplicativo|sistema|site|aqui|do|da|de|no|na|chamad[oa])\s+)+|\s+(?:aqui|agora|por favor|para mim(?: ver)?|pra mim(?: ver)?|pra eu ver|no painel|na tela)$/g;
/** "o meu projeto Fuse à prova aqui pra mim" -> "fuse a prova". */
export function nomeDito(t: string): string {
  let antes = "";
  let s = limpo(t);
  while (s !== antes) (antes = s), (s = s.replace(SOBRA, "").trim());
  return s;
}

/**
 * Pastas que o nome falado pode querer dizer, da mais parecida à menos. `certa`: dá para seguir sem perguntar.
 * Compara pelo som e sem espaços: "Fuse à prova" é fuseaprova; "Fuser Promp" fica entre as parecidas.
 */
export function pastasParecidas(nome: string, pastas: Pasta[]): { certa?: Pasta; parecidas: Pasta[] } {
  const alvo = som(nome);
  if (alvo.length < 2) return { parecidas: [] };
  const notas = pastas
    .map((p) => {
      const s = som(p.nome);
      let nota = distancia(alvo, s) / Math.max(alvo.length, s.length);
      if (nota > 0.25 && alvo.length >= 4 && s.startsWith(alvo)) nota = 0.25; // "fuse control" e fuse-control-wt
      return { p, nota: nota + (p.copia && nota > 0 ? 0.15 : 0) };
    })
    .filter((x) => x.nota <= 0.45)
    .sort((a, b) => a.nota - b.nota || (b.p.quando ?? 0) - (a.p.quando ?? 0));
  const [um, dois] = notas;
  const certa = um && um.nota <= 0.2 && (!dois || dois.nota - um.nota >= 0.08) ? um.p : undefined;
  return { certa, parecidas: notas.slice(0, 5).map((x) => x.p) };
}

const NOME_FALADO: Record<Provedor, RegExp> = {
  claude: /\b(?:claud\w*|clod\w*|cloud|clau)\b/,
  codex: /\b(?:code ?x|codec\w*|codi?c?s|code ?cs)\b/,
  antigravity: /\b(?:anti ?gra\w*|google|gemini)\b/,
};
/** IAs citadas na fala, aceitando o que a transcrição costuma trocar ("Claudio", "codecs", "anti gravidade"). */
export const iasDitas = (t: string) => PROVEDORES.filter((p) => NOME_FALADO[p].test(limpo(t)));

const CANCELA = /^(?:cancel\w*|deixa(?: pra la| para la)?|esquec\w*|nao(?: quero| precisa)?|nenhum\w*|fech\w*|sai|sair)$/;
const CONFIRMA = /^(?:sim|pode(?: ser| ir| abrir| comecar)?|isso(?: mesmo)?|abr\w+|ok|okay|confirm\w*|vai|bora|manda|comec\w*|certo|beleza|esse mesmo|essa mesmo)$/;
const TODAS = /\b(?:tod[oa]s|as tres|os tres|tudo)\b/;
const ORDEM = [/\b(?:primeir[oa]|opcao 1|numero 1|1)\b/, /\b(?:segund[oa]|opcao 2|numero 2|2)\b/, /\b(?:terceir[oa]|opcao 3|numero 3|3)\b/, /\b(?:quart[oa]|4)\b/, /\b(?:quint[oa]|5)\b/];
const ENCHE = /\b(?:pode|usar|usa|ser|o|a|os|as|com|no|na|em|de|do|da|e|eu|quero|so|nele|nela|isso|mesmo|por|favor|conta|principal|vai|coloca|coloque|bota|abre|abrir|entao|sim|projeto|pasta|opcao|numero)\b/g;

export function criarFluxos(d: DepsFluxos) {
  let seq = 0;
  let aberto: { cartao: Cartao; ate: number; seguir(ids: string[], texto?: string): Passo } | undefined;

  const raizes = () => d.raizes?.() ?? raizesDoPc(d.projetos());
  const projetoPorNome = (nome: string) => {
    const ps = d.projetos();
    return ps.find((p) => p.id === nome) ?? ps.find((p) => p.id === projetoParecido(nomeDito(nome) || nome, ps));
  };
  const gestao = () => {
    const g = d.gestao();
    if (!g) throw new Error("A gestão de projetos não está disponível agora.");
    return g;
  };

  function perguntar(fala: string, cartao: Omit<Cartao, "id">, seguir: (ids: string[], texto?: string) => Passo): Passo {
    aberto = { cartao: { ...cartao, id: String(++seq), ...(cartao.pasta && { inicio: raizes()[0] }) }, ate: Date.now() + VALIDADE, seguir };
    return { fala };
  }
  const atual = () => (aberto && aberto.ate > Date.now() ? aberto.cartao : undefined);

  const quem = (c: PerfilResumo) => (c.email ? `${c.nome}, ${c.email}` : c.nome);
  function opcoesDeIa(provedores: Provedor[]): OpcaoCartao[] {
    const l = provedores.map((ia): OpcaoCartao => {
      const c = contaPadrao(d.perfis(), ia);
      return { id: ia, ia, rotulo: NOME_PROVEDOR[ia], detalhe: c ? quem(c) : "Nenhuma conta logada", desligada: !c };
    });
    const primeira = l.find((o) => !o.desligada);
    if (primeira) primeira.marcada = true;
    return l;
  }

  // ---------- Abrir e criar ----------

  /** Última escolha de um projeto novo: só as IAs. A conta é a padrão de cada uma e aparece no cartão. */
  function comQuaisIas(pasta: string): Passo {
    const jaTem = d.projetos().find((p) => resolve(p.pasta).toLowerCase() === resolve(pasta).toLowerCase());
    if (jaTem) return { fala: `Abrindo o ${jaTem.nome}.`, abrir: jaTem.id };
    const nome = tratar(basename(pasta)).slice(0, 60);
    const opcoes = opcoesDeIa(PROVEDORES);
    const servem = opcoes.filter((o) => !o.desligada);
    if (!servem.length) return { fala: "Nenhuma conta está logada. Entre em uma na aba Contas." };
    const criar = (ids: string[]): Passo => {
      const ias = PROVEDORES.filter((ia) => ids.includes(ia));
      if (!ias.length) throw new Error("Escolha pelo menos uma IA.");
      const conta = (ia: Provedor) => {
        const c = contaPadrao(d.perfis(), ia);
        if (!c) throw new Error(`Nenhuma conta do ${NOME_PROVEDOR[ia]} está logada.`);
        return c.id;
      };
      const p = gestao().criarProjeto({ nome, pasta, perfil: conta(ias[0]) });
      for (const ia of ias.slice(1)) gestao().adicionarAgente(p.id, { provedor: ia, perfil: conta(ia) });
      return { fala: `Pronto. ${nome} aberto com ${junta(ias.map((ia) => NOME_PROVEDOR[ia]))}.`, abrir: p.id };
    };
    if (servem.length === 1) return criar([servem[0].id]);
    return perguntar(
      `Achei o ${nome}. ${junta(servem.map((o) => o.rotulo), "ou")}?`,
      { titulo: `Abrir ${nome} com quais IAs?`, detalhe: pasta, opcoes, varias: true, confirmar: "Abrir projeto" },
      criar,
    );
  }

  const opcaoDePasta = (p: Pasta): OpcaoCartao => ({ id: p.caminho, rotulo: p.nome, detalhe: p.caminho });
  /** Os ids são caminhos que o próprio cartão ofereceu; o texto é a pasta escolhida na janela do Windows. */
  const daPasta = (ids: string[], texto?: string) => comQuaisIas(texto ?? ids[0]);

  function escolherPasta(fala: string, titulo: string, pastas: Pasta[]): Passo {
    return perguntar(fala, { titulo, opcoes: pastas.map(opcaoDePasta), pasta: "Escolher no computador" }, daPasta);
  }

  /** `soAchando`: sem nada parecido devolve undefined, para a fala seguir ao cérebro. */
  function abrir(dito: string, soAchando = false): Passo | undefined {
    const nome = nomeDito(dito);
    const p = projetoPorNome(dito);
    if (p) return { fala: `Abrindo o ${p.nome}.`, abrir: p.id };
    if (!nome) return soAchando ? undefined : qualAbrir();
    const { certa, parecidas } = pastasParecidas(nome, pastasDe(raizes()));
    if (certa) return comQuaisIas(certa.caminho);
    if (parecidas.length) return escolherPasta(parecidas.length === 1 ? `É a pasta ${parecidas[0].nome}?` : "Achei pastas parecidas. Qual delas?", `Qual pasta é “${nome}”?`, parecidas);
    if (soAchando) return undefined;
    return escolherPasta(`Não achei ${dito.trim()}. Escolha a pasta.`, "Onde está o projeto?", []);
  }

  function qualAbrir(): Passo {
    const ps = d.projetos().slice(0, 8);
    return perguntar(
      "Qual projeto?",
      { titulo: "Qual projeto abrir?", opcoes: ps.map((p) => ({ id: p.id, rotulo: p.nome, detalhe: p.pasta })), pasta: "Abrir outra pasta" },
      ([id], texto) => (texto ? comQuaisIas(texto) : { fala: `Abrindo o ${ps.find((p) => p.id === id)?.nome}.`, abrir: id }),
    );
  }

  function criar(dito = ""): Passo {
    const nome = dito.trim().replace(/[.,!?;:]+$/, "").slice(0, 60);
    if (!nome) {
      return perguntar("Qual o nome do projeto?", { titulo: "Projeto novo", opcoes: [], campo: "Nome do projeto", pasta: "Usar uma pasta que já existe", confirmar: "Continuar" }, (ids, texto) =>
        ids[0] === "pasta" ? comQuaisIas(texto!) : criar(texto),
      );
    }
    const lista = raizes();
    const { certa } = pastasParecidas(nome, pastasDe(lista));
    if (certa) return comQuaisIas(certa.caminho); // a pasta já existe: é ela
    const nova = gerarId(nome);
    return perguntar(
      `Onde crio a pasta ${nome}?`,
      { titulo: `Criar a pasta “${nova}” onde?`, opcoes: lista.slice(0, 5).map((r) => ({ id: r, rotulo: basename(r), detalhe: join(r, nova) })), pasta: "Usar uma pasta que já existe" },
      ([raiz], texto) => {
        if (texto) return comQuaisIas(texto);
        const pasta = join(raiz, nova);
        mkdirSync(pasta, { recursive: true });
        return comQuaisIas(pasta);
      },
    );
  }

  // ---------- IAs, contas e painel ----------

  /** O projeto citado; sem nome (ou sem achar), o único do painel ou um cartão para escolher. */
  function comProjeto(dito: string | undefined, titulo: string, seguir: (p: ProjetoResumo) => Passo): Passo {
    const ps = d.projetos();
    const p = (dito && projetoPorNome(dito)) || (ps.length === 1 ? ps[0] : undefined);
    if (p) return seguir(p);
    if (!ps.length) return { fala: "Nenhum projeto no painel ainda." };
    return perguntar("Em qual projeto?", { titulo, opcoes: ps.slice(0, 8).map((x) => ({ id: x.id, rotulo: x.nome })) }, ([id]) => seguir(ps.find((x) => x.id === id)!));
  }

  const adicionarIa = (projeto?: string, ia?: Provedor): Passo =>
    comProjeto(projeto, "Incluir IA em qual projeto?", (p) => {
      const faltam = PROVEDORES.filter((x) => !p.agentes.some((a) => a.provedor === x));
      if (ia && !faltam.includes(ia)) return { fala: `O ${NOME_PROVEDOR[ia]} já está no ${p.nome}.` };
      if (!faltam.length) return { fala: `O ${p.nome} já tem as três IAs.` };
      const incluir = (ids: string[]): Passo => {
        const ias = faltam.filter((x) => ids.includes(x));
        if (!ias.length) throw new Error("Escolha pelo menos uma IA.");
        for (const x of ias) {
          const c = contaPadrao(d.perfis(), x);
          if (!c) throw new Error(`Nenhuma conta do ${NOME_PROVEDOR[x]} está logada. Entre em uma na aba Contas.`);
          gestao().adicionarAgente(p.id, { provedor: x, perfil: c.id });
        }
        return { fala: `${junta(ias.map((x) => NOME_PROVEDOR[x]))} no ${p.nome}.`, abrir: p.id };
      };
      if (ia) return incluir([ia]);
      return perguntar(`Qual IA no ${p.nome}?`, { titulo: `Incluir qual IA no ${p.nome}?`, opcoes: opcoesDeIa(faltam), varias: true, confirmar: "Incluir" }, incluir);
    });

  /** Regra 1: a troca é do dono. Isto só mostra as contas; quem troca é o toque (ou o nome dito) dele. */
  const trocarConta = (projeto?: string, ia?: Provedor): Passo =>
    comProjeto(projeto, "Trocar a conta de qual projeto?", (p) => {
      const daIa = (x: Provedor): Passo => {
        const agora = p.agentes.find((a) => a.provedor === x)?.perfil;
        const contas = d.perfis().filter((c) => c.provedor === x);
        return perguntar(
          `Qual conta do ${NOME_PROVEDOR[x]}?`,
          {
            titulo: `Conta do ${NOME_PROVEDOR[x]} no ${p.nome}`,
            opcoes: contas.map((c) => ({ id: c.id, ia: x, rotulo: c.nome, detalhe: c.id === agora ? "Em uso" : c.logado === false ? "Sem login" : (c.email ?? ""), desligada: c.id === agora || c.logado === false })),
          },
          ([conta]) => {
            gestao().trocarConta(p.id, x, conta);
            return { fala: `O ${NOME_PROVEDOR[x]} do ${p.nome} agora usa ${contas.find((c) => c.id === conta)?.nome}.` };
          },
        );
      };
      if (ia && p.agentes.some((a) => a.provedor === ia)) return daIa(ia);
      if (p.agentes.length === 1) return daIa(p.agentes[0].provedor);
      return perguntar("De qual IA?", { titulo: `Trocar a conta de qual IA no ${p.nome}?`, opcoes: p.agentes.map((a) => ({ id: a.provedor, ia: a.provedor, rotulo: NOME_PROVEDOR[a.provedor] })) }, ([x]) => daIa(x as Provedor));
    });

  const tirar = (projeto?: string): Passo =>
    comProjeto(projeto, "Tirar qual projeto do painel?", (p) =>
      perguntar(`Tiro o ${p.nome} do painel?`, { titulo: `Tirar ${p.nome} do painel?`, detalhe: "A pasta e os arquivos continuam no computador.", opcoes: [{ id: "tirar", rotulo: "Tirar do painel" }] }, () => {
        gestao().removerProjeto(p.id);
        return { fala: `Tirei o ${p.nome} do painel.` };
      }),
    );

  /** O coordenador terminou de montar o plano: mostra as tarefas e espera o ok. */
  function plano(p: ProjetoResumo, tarefas: Tarefa[]): Passo {
    const faltam = tarefas.filter((t) => t.estado === "falta");
    const linhas = faltam.map((t, i) => `${i + 1}. ${t.titulo}${t.provedor ? ` (${NOME_PROVEDOR[t.provedor]})` : ""}`);
    return perguntar(
      `O plano do ${p.nome} tem ${faltam.length === 1 ? "uma tarefa" : `${faltam.length} tarefas`}. Começo?`,
      { titulo: `Plano do ${p.nome}`, linhas, opcoes: [{ id: "ok", rotulo: "Começar agora" }, { id: "ver", rotulo: "Ver no projeto", detalhe: "Dá para ajustar antes" }] },
      ([id]) => {
        if (id === "ver") return { fala: `Abrindo o ${p.nome}.`, abrir: p.id };
        d.pedir(p.id, "ok");
        return { fala: `Comecei o plano do ${p.nome}.` };
      },
    );
  }

  const ACOES: { id: string; rotulo: string; detalhe: string; fazer(): Passo }[] = [
    { id: "abrir", rotulo: "Abrir um projeto", detalhe: "“Abre o Fuse Aprova”", fazer: qualAbrir },
    { id: "criar", rotulo: "Criar um projeto", detalhe: "“Cria o projeto Agenda”", fazer: () => criar() },
    { id: "ia", rotulo: "Incluir uma IA", detalhe: "“Põe o Codex no Kondify”", fazer: () => adicionarIa() },
    { id: "conta", rotulo: "Trocar uma conta", detalhe: "“Troca a conta do Claude”", fazer: () => trocarConta() },
    { id: "tirar", rotulo: "Tirar um projeto", detalhe: "A pasta continua no computador", fazer: () => tirar() },
  ];
  const ajuda = (): Passo =>
    perguntar("Diga o projeto e o que fazer, ou toque numa opção.", { titulo: "O que dá para fazer", opcoes: ACOES.map(({ id, rotulo, detalhe }) => ({ id, rotulo, detalhe })) }, ([id]) => ACOES.find((a) => a.id === id)!.fazer());

  // ---------- Resposta ao cartão ----------

  function seguir(ids: string[], texto?: string): Passo {
    const a = aberto!;
    aberto = undefined;
    try {
      return a.seguir(ids, texto);
    } catch (e) {
      aberto ??= a; // a escolha falhou (conta sem login, pasta repetida): o cartão volta para escolher de novo
      throw e;
    }
  }

  /** Toque num cartão. Só valem as opções que o próprio cartão ofereceu. */
  function escolher(id: string, ids: string[], texto?: string): Passo | undefined {
    if (atual()?.id !== id) return undefined; // toque num cartão que já saiu
    const c = atual()!;
    const servem = c.opcoes.filter((o) => ids.includes(o.id) && !o.desligada).map((o) => o.id);
    const digitado = texto?.trim();
    if (digitado && ids[0] === "pasta" && c.pasta) return seguir(["pasta"], digitado);
    if (digitado && c.campo) return seguir([], digitado);
    if (!servem.length) return undefined;
    return seguir(c.varias ? servem : servem.slice(0, 1));
  }

  /** A fala responde ao cartão da tela? undefined: é outro assunto e segue o caminho normal. */
  function ouvir(fala: string): Passo | undefined {
    const c = atual();
    const t = limpo(fala).replace(/^fuseco /, "");
    if (!c || !t) return undefined;
    if (CANCELA.test(t)) {
      aberto = undefined;
      return { fala: "Cancelado." };
    }
    const servem = c.opcoes.filter((o) => !o.desligada);
    if (CONFIRMA.test(t)) {
      const ids = c.varias ? servem.filter((o) => o.marcada).map((o) => o.id) : servem.length === 1 || c.linhas ? [servem[0].id] : [];
      return ids.length ? seguir(ids) : undefined;
    }
    // Resposta é curta: sobrando mais que duas palavras além da escolha, é um pedido novo ("no Loja, manda o Claude revisar").
    const resposta = (resto: string) => resto.replace(ENCHE, " ").split(/\s+/).filter(Boolean).length <= 2;
    const ias = iasDitas(t).filter((ia) => servem.some((o) => o.id === ia));
    if (ias.length || (c.varias && TODAS.test(t))) {
      const resto = PROVEDORES.reduce((s, ia) => s.replace(NOME_FALADO[ia], " "), t.replace(TODAS, " "));
      if (!resposta(resto)) return undefined;
      return seguir(ias.length ? (c.varias ? ias : ias.slice(0, 1)) : servem.map((o) => o.id));
    }
    const n = ORDEM.findIndex((re, i) => i < c.opcoes.length && re.test(t));
    if (n >= 0 && !c.opcoes[n].desligada && resposta(t.replace(ORDEM[n], " "))) return seguir([c.opcoes[n].id]);
    const parecida = projetoParecido(nomeDito(t), servem.map((o) => ({ id: o.id, nome: o.rotulo, status: "parado" })));
    if (parecida) return seguir([parecida]);
    if (c.campo) {
      const nome = fala.trim().replace(/^(?:(?:o|a)?\s*(?:nome|projeto)?\s*(?:é|vai ser|vai se chamar|se chama|chama|pode ser)\s+)/i, "").replace(/[.!]+$/, "");
      if (nome && nome.split(/\s+/).length <= 5) return seguir([], nome);
    }
    return undefined;
  }

  let nomes: { lista: string[]; ate: number } | undefined;
  /** Para a transcrição conhecer os nomes. Guardado por um minuto: é lido a cada fala. */
  function nomesDePastas(): string[] {
    if (!nomes || nomes.ate < Date.now()) nomes = { lista: pastasDe(raizes()).filter((p) => !p.copia).map((p) => p.nome), ate: Date.now() + 60_000 };
    return nomes.lista;
  }

  return { nomesDePastas, abrir, criar, adicionarIa, trocarConta, tirar, ajuda, plano, atual, escolher, ouvir, fechar: () => void (aberto = undefined) };
}

export type Fluxos = ReturnType<typeof criarFluxos>;
