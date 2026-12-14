// Camada local do Fuseco: comandos conhecidos resolvidos aqui, sem nenhuma chamada de IA.
// O que não casa devolve undefined e segue para o cérebro. Permitir só acontece com a palavra do dono, num pedido claro.
import { NOME_PROVEDOR } from "../motores/contrato.js";
import type { ProjetoResumo, Tarefa } from "../tipos.js";
import type { Cerebro, EventosResposta } from "./contratos.js";
import { iasDitas, nomeDito, type Fluxos } from "./fluxos.js";
import { controle, normalizar, pedidoDaVoz, prefixoDeProjeto, prefixoParecido, projetoParecido, projetosCitados } from "../voz/roteador.js";

export interface DepsComandos {
  projetos(): ProjetoResumo[];
  plano(projetoId: string): { tarefas: Tarefa[]; resumo: string; aguardando?: boolean }; // aguardando: plano proposto, espera o ok
  /** Pedido ao coordenador do projeto, como a mensagem sem menção da tela. */
  pedir(projetoId: string, texto: string): void;
  responderPermissao(projetoId: string, permissaoId: string, permitir: boolean): void;
  parar(projetoId: string): void;
  /** "Lembra que...": projeto citado ou o aberto na tela. */
  lembrar?(projetoId: string, fato: string): void;
  naTela?(): string | undefined;
  fluxos?: Fluxos; // abrir, criar, incluir IA, trocar conta: com cartão na tela
  relatorio?(): string; // "Fuseco, relatório": todos os projetos (relatorio.ts)
}

export interface RespostaLocal {
  fala: string;
  abrir?: string; // projeto que a tela deve abrir
}

const junta = (n: string[]) => (n.length < 2 ? (n[0] ?? "") : `${n.slice(0, -1).join(", ")} e ${n.at(-1)}`);
const curto = (t: string, n: number) => (t.length > n ? `${t.slice(0, n).trimEnd()}…` : t);
const ativos = (p: ProjetoResumo) => p.agentes.filter((a) => a.status === "trabalhando");
const ocupado = (p: ProjetoResumo) => p.agentes.some((a) => a.status === "trabalhando" || a.status === "aguardando_permissao");

const RELATORIO = /^(?:(?:o |um )?relatorio(?: geral| do dia| de hoje| dos projetos)?|(?:me )?(?:da|de|passa|manda|fala|faz|faca)(?: (?:o|um|ai o))? relatorio(?: geral| do dia| de hoje| dos projetos)?|como (?:estao|andam|vao) (?:os|meus|todos os) projetos)$/;
const STATUS = /^(?:status|resumo|novidades|como (?:esta|estao|anda|andam|vai|vao)(?: (?:tudo|as coisas|os projetos|meus projetos|todos os projetos))?|o que (?:esta|ta) (?:acontecendo|rolando)|quem (?:esta|ta) trabalhando|(?:alguem|algum projeto|quem) precisa de mim|me (?:da|de) um resumo)$/;
const FALTA = /^(?:o )?(?:que (?:ainda )?falta(?: fazer)?|que ficou faltando|onde (?:eu )?parei|onde paramos|plano)$/;
const DE_PROJETO = "(?: (?:no|na|do|da|para o|para a|pro|pra|o|a|em|de))?(?: projeto)? ";
const COMO_ESTA = new RegExp(`^(?:como (?:esta|ta|anda|vai|ficou)|status|resumo|novidades)${DE_PROJETO}(.+)$`);
const FALTA_NO = new RegExp(`^(?:o )?(?:que (?:ainda )?falta(?: fazer)?|onde (?:eu )?parei|onde paramos|plano)${DE_PROJETO}(.+)$`);
const ABRIR = /^(?:troc\w*|mud[ae]r?|abr[ae]r?|abrir|abre|vai|ir|entr[ae]r?|mostr[ae]r?)(?: (?:de projeto|para|pro|pra|no|na|o|a|ao))*(?: projeto)? (.+)$/;
const RESPONDE = /^(permit[ei]r?|aprov[ae]r?|autoriz[ae]r?|neg[ae]r?|recus[ae]r?|par[ae]r?|interromp[ae]r?)(?: (?:o|a|os|as|no|na|do|da|em|pedido|projeto))* (.+)$/;
// Pedidos dos fluxos prontos, do jeito que se fala: "eu queria que você abrisse o meu projeto X", "cria uma pasta Y".
const PEDIDO = "(?:(?:agora|entao|olha|ai|bom|oi) )*(?:(?:eu )?(?:quero|queria|gostaria|preciso|vamos|pode|poderia|voce pode|da para|me)(?: que (?:voce|vc))? )?";
const ABRIR_PROJETO = new RegExp(`^${PEDIDO}(?:abr\\w+|abrir) (.+)$`);
const CRIAR = new RegExp(`^${PEDIDO}(?:cri[ae]\\w*|criasse|faz\\w*|adicion\\w+|cadastr\\w+|novo|nova|comec\\w+)(?: (?:um|uma|o|a|outro|outra|novo|nova))* ?(?:projeto|pasta|app|aplicativo)(?: novo| nova)?(?: (?:chamad[oa](?: de)?|com o nome(?: de)?|de nome|para (?:o|a)|do|da|de))?(?: (.+))?$`);
const INCLUIR_IA = new RegExp(`^${PEDIDO}(?:adicion|coloc|poe|por|bot|inclu)\\w* (?:o |a |uma ia|outra ia)?(.*?) ?(?:(?:no|na|em|ao|pro|pra)(?: projeto)? (.+))?$`);
const TROCAR_CONTA = new RegExp(`^${PEDIDO}(?:troc|mud)\\w* (?:a |de |minha )?conta(?: (.+))?$`);
const TIRAR = new RegExp(`^${PEDIDO}(?:tir|remov|exclu)\\w* (?:o |a )?(?:projeto )?(.+?) (?:do painel|da lista|do fuseco|do app)$`);
const AJUDA = /^(?:ajuda|menu|opcoes|o que (?:voce|vc) (?:faz|sabe fazer|consegue fazer|pode fazer)|(?:me conta |me explica )?como (?:que )?(?:isso |voce |vc )?(?:funciona|usa|uso)(?: (?:aqui|isso|o app|o fuseco))?)$/;
const poucas = (s: string, n = 5) => s.split(" ").filter(Boolean).length <= n;
/** Respostas que também respondem a uma pergunta do Fuseco: logo depois de uma pergunta dele, vão para o cérebro. */
const SOLTAS = /^(?:sim|pode|nao|nao pode|para|pare)$/;

/** Estado de um projeto numa ou duas frases curtas. */
export function contarProjeto(p: ProjetoResumo): string {
  const pede = p.agentes.filter((a) => a.permissoes.length);
  const partes = [
    ...pede.map((a) => `o ${NOME_PROVEDOR[a.provedor]} espera você para ${acao(a.permissoes[0])}`),
    ...ativos(p).map((a) => `o ${NOME_PROVEDOR[a.provedor]} está trabalhando${a.atividade ? `: ${curto(a.atividade.charAt(0).toLowerCase() + a.atividade.slice(1), 80)}` : ""}`),
  ];
  if (partes.length) return `No ${p.nome}, ${junta(partes)}.`;
  const resumo = (p.agentes.find((a) => a.ultimoResumo)?.ultimoResumo ?? p.ultimoResumo ?? "").split("\n").find((l) => l.trim())?.trim();
  const fim = resumo ? ` ${curto(resumo.replace(/[.\s]*$/, ""), 160)}.` : "";
  const estado = { pronto: "terminou o que estava fazendo", erro: "parou com erro", pausado_limite: "está pausado pelo limite e volta sozinho na mesma conta", em_espera: "está na fila de espera", parado: "está parado", trabalhando: "está trabalhando", aguardando_permissao: "espera você" }[p.status];
  return `O ${p.nome} ${estado}.${fim}`;
}
const acao = (x: { ferramenta: string; resumo: string }) =>
  (["Bash", "PowerShell", "shell"].includes(x.ferramenta) ? `rodar ${curto(x.resumo.split("\n")[0], 70)}` : `usar ${x.ferramenta}`);

function contarTudo(ps: ProjetoResumo[]): string {
  if (!ps.length) return "Nenhum projeto cadastrado ainda.";
  const pedem = ps.filter((p) => p.permissoes.length).map((p) => p.nome);
  const erro = ps.filter((p) => p.status === "erro").map((p) => p.nome);
  const trab = ps.filter((p) => ativos(p).length).map((p) => p.nome);
  return [
    pedem.length ? `${junta(pedem)} ${pedem.length > 1 ? "precisam" : "precisa"} de você.` : "",
    erro.length ? `${junta(erro)} ${erro.length > 1 ? "pararam" : "parou"} com erro.` : "",
    trab.length ? `Trabalhando agora: ${junta(trab)}.` : "Ninguém está trabalhando agora.",
  ].filter(Boolean).join(" ");
}

function contarFalta(nome: string, plano: { tarefas: Tarefa[]; resumo: string }): string {
  const abertas = plano.tarefas.filter((t) => t.estado !== "feito");
  if (!plano.tarefas.length) return `O ${nome} não tem plano anotado.`;
  if (!abertas.length) return `No ${nome} não falta nada do plano.`;
  const resto = abertas.length > 3 ? ` e mais ${abertas.length - 3}` : "";
  return `No ${nome} ${abertas.length === 1 ? "falta" : "faltam"}: ${abertas.slice(0, 3).map((t) => t.titulo).join("; ")}${resto}.`;
}

/** "do claude no kondify" -> "kondify". */
const semIa = (t = "") => nomeDito(t.replace(/\b(?:claud\w*|codex|anti ?gravity|google)\b/g, " ")) || undefined;
/** O trecho final com os acentos e maiúsculas que a pessoa usou (a fala normalizada perde os dois). */
function comoFoiDito(original: string, fim = ""): string {
  const n = fim.split(" ").filter(Boolean).length;
  return n ? original.trim().replace(/[.!?]+$/, "").replace(/,?\s+por favor$/i, "").split(/\s+/).slice(-n).join(" ") : "";
}

export function criarComandos(d: DepsComandos) {
  /** `esperaResposta`: a última fala do Fuseco foi uma pergunta; "sim" e "não" soltos são a resposta dela. */
  return function resolver(texto: string, esperaResposta = false): RespostaLocal | undefined {
    const ps = d.projetos();
    const original = texto.trim().replace(/^fuseco\s*[,:.]?\s*/i, "");
    const t = normalizar(original).replace(/[.,!?;:…"“”]+/g, " ").replace(/\s+/g, " ").trim().replace(/ por favor$/, "");
    if (!t) return undefined;
    const projeto = (nome: string) => {
      const id = projetoParecido(nome, ps);
      return ps.find((p) => p.id === id);
    };

    function responder(permitir: boolean, id?: string): RespostaLocal | undefined {
      const alvo = pedidoDaVoz(ps, id);
      const nome = ps.find((p) => p.id === id)?.nome;
      if (alvo === "nenhum" && permitir && id && d.plano(id).aguardando) {
        d.pedir(id, "ok"); // o dono aprovou o plano que o coordenador propôs
        return { fala: `Comecei o plano do ${nome}.` };
      }
      if (alvo === "nenhum") return { fala: nome ? `O ${nome} não tem pedido pendente.` : "Nenhum pedido pendente." };
      if (alvo === "varios") return { fala: `Há pedidos em ${junta(ps.filter((p) => p.permissoes.length).map((p) => p.nome))}. Diga qual projeto.` };
      const pedido = alvo.projeto.permissoes.find((x) => x.id === alvo.pedidoId)!;
      d.responderPermissao(alvo.projeto.id, alvo.pedidoId, permitir);
      return { fala: `${permitir ? "Permitido" : "Negado"} no ${alvo.projeto.nome}: ${acao(pedido)}.` };
    }
    function parar(id?: string): RespostaLocal {
      const rodando = ps.filter(ocupado);
      const p = id ? ps.find((x) => x.id === id) : rodando.length === 1 ? rodando[0] : undefined;
      if (!p) return { fala: rodando.length ? `Parar qual: ${junta(rodando.map((x) => x.nome))}?` : "Ninguém está trabalhando agora." };
      if (!ocupado(p)) return { fala: `O ${p.nome} já está parado.` };
      d.parar(p.id);
      return { fala: `Parei o ${p.nome}.` };
    }
    function comando(tipo: ReturnType<typeof controle>, id?: string): RespostaLocal | undefined {
      if (tipo === "permitir" || tipo === "negar") return responder(tipo === "permitir", id);
      if (tipo === "parar") return parar(id);
      if (tipo === "status") return { fala: id ? contarProjeto(ps.find((p) => p.id === id)!) : contarTudo(ps) };
      if (tipo === "proximo") {
        const p = ps.find((x) => x.permissoes.length) ?? ps.find((x) => x.status === "erro");
        return p ? { fala: contarProjeto(p), abrir: p.id } : { fala: "Nada pede sua atenção." };
      }
      return undefined;
    }

    // 1. Comandos inteiros, sem projeto.
    if (d.relatorio && RELATORIO.test(t)) return { fala: d.relatorio() };
    if (STATUS.test(t)) return { fala: contarTudo(ps) };
    if (FALTA.test(t)) {
      const com = ps.map((p) => ({ p, plano: d.plano(p.id) })).filter((x) => x.plano.tarefas.some((y) => y.estado !== "feito"));
      if (!com.length) return { fala: "Nenhum plano tem tarefa em aberto." };
      return { fala: com.slice(0, 2).map((x) => contarFalta(x.p.nome, x.plano)).join(" ") + (com.length > 2 ? ` Também há tarefas em ${junta(com.slice(2).map((x) => x.p.nome))}.` : "") };
    }
    const solto = controle(original);
    if (solto) {
      if (SOLTAS.test(t) && (esperaResposta || (solto !== "parar" && !ps.some((p) => p.permissoes.length)))) return undefined;
      return comando(solto);
    }

    // "Lembra que no Kondify o deploy é pela main": guarda na hora, com as palavras dele.
    const lembra = original.match(/^(?:(?:não|nao) (?:se )?esque[cç]\w*|lembr\w*|anot\w*|guard\w*)(?:[- ]se)?(?: de)? que (.{8,})$/i);
    if (lembra && d.lembrar) {
      const fato = lembra[1].trim();
      const alvo = prefixoDeProjeto(fato, ps)?.projetoId ?? projetosCitados(fato, ps)[0] ?? d.naTela?.() ?? (ps.length === 1 ? ps[0].id : undefined);
      const p = ps.find((x) => x.id === alvo);
      if (p) {
        d.lembrar(p.id, fato.charAt(0).toUpperCase() + fato.slice(1));
        return { fala: `Anotado no ${p.nome}.` };
      }
    }

    // 1b. Fluxos prontos: criar, incluir IA, trocar conta e tirar do painel (abrir vem depois de achar o projeto pelo nome).
    const fx = d.fluxos;
    if (fx) {
      if (AJUDA.test(t)) return fx.ajuda();
      const troca = t.match(TROCAR_CONTA);
      if (troca) return fx.trocarConta(semIa(troca[1]), iasDitas(troca[1] ?? "")[0]);
      const novo = t.match(CRIAR);
      if (novo && poucas(novo[1] ?? "")) return fx.criar(comoFoiDito(original, novo[1]));
      const tira = t.match(TIRAR);
      if (tira && poucas(tira[1])) return fx.tirar(tira[1]);
      const inclui = t.match(INCLUIR_IA);
      if (inclui && iasDitas(inclui[1]).length === 1 && poucas(inclui[1], 2)) return fx.adicionarIa(inclui[2], iasDitas(inclui[1])[0]);
    }

    // 2. Comandos que citam o projeto no fim.
    const noFim = (re: RegExp) => {
      const nome = t.match(re)?.at(-1);
      return nome ? projeto(nome) : undefined;
    };
    const como = noFim(COMO_ESTA) ?? projeto(t.match(/^(?:o |a )?(.+) (?:como (?:esta|ta|anda)|(?:esta|ta) como)$/)?.[1] ?? "");
    if (como) return { fala: contarProjeto(como) };
    const falta = noFim(FALTA_NO);
    if (falta) return { fala: contarFalta(falta.nome, d.plano(falta.id)) };
    const abrir = noFim(ABRIR);
    if (abrir) return { fala: `Abrindo o ${abrir.nome}.`, abrir: abrir.id };
    const pasta = fx && t.match(ABRIR_PROJETO)?.[1];
    if (pasta && poucas(nomeDito(pasta), 4)) {
      // Nada com nome parecido (ou "abre o arquivo X"): quem entende é o cérebro.
      const achou = nomeDito(pasta) || /projeto|pasta/.test(pasta) ? fx.abrir(pasta, true) : undefined;
      if (achou) return achou;
    }
    const r = t.match(RESPONDE);
    const alvo = r && projeto(r[2]);
    if (r && alvo) return comando(controle(r[1]), alvo.id);

    // 3. "no <projeto>, <tarefa>": vai ao coordenador do projeto.
    const exato = prefixoDeProjeto(original, ps);
    const pre = exato?.resto ? exato : prefixoParecido(original, ps);
    if (pre?.resto) {
      const p = ps.find((x) => x.id === pre.projetoId)!;
      const resto = normalizar(pre.resto).replace(/[.,!?;:]+/g, "").trim();
      const c = controle(pre.resto);
      if (c && c !== "proximo") return comando(c, p.id);
      if (STATUS.test(resto)) return { fala: contarProjeto(p) };
      if (FALTA.test(resto)) return { fala: contarFalta(p.nome, d.plano(p.id)) };
      // Outro projeto citado na tarefa ("na loja, copia o menu do blog") continua sendo tarefa deste.
      d.pedir(p.id, pre.resto);
      return { fala: `Passei para o ${p.nome}.` };
    }
    return undefined;
  };
}

/** O Fuseco inteiro: primeiro a camada local; só o que sobra vai ao cérebro (IA paga). */
export function criarFuseco(cerebro: () => Cerebro, resolver: ReturnType<typeof criarComandos>, fluxos?: Fluxos) {
  let perguntou = false; // a última fala dele terminou com uma pergunta
  let locais: string[] = []; // últimas falas resolvidas aqui, que o cérebro não viu
  /** Executa aqui, sem IA. O que a ação recusar vira a própria resposta. */
  function local(acao: () => RespostaLocal | undefined): RespostaLocal | undefined {
    try {
      return acao();
    } catch (e) {
      return { fala: (e as Error).message };
    }
  }
  function entregar(r: RespostaLocal, texto: string, eventos: EventosResposta): void {
    cerebro().interromper(); // uma resposta antiga não continua por cima do comando
    perguntou = false;
    locais = [...locais, `Luiz: ${texto.trim()} / Fuseco: ${r.fala}`].slice(-3);
    eventos.cartao?.(fluxos?.atual() ?? null); // antes da fala: o cartão aparece enquanto a voz sintetiza
    if (r.abrir) eventos.abrir?.(r.abrir);
    eventos.frase(r.fala);
    eventos.fim();
  }
  const fuseco: Cerebro = {
    async conversar(texto, eventos) {
      // A resposta de um cartão na tela vem antes dos comandos: "sim" é dele, não de uma permissão.
      const r = local(() => fluxos?.ouvir(texto) ?? resolver(texto, perguntou));
      if (r) return entregar(r, texto, eventos);
      let ultima = "";
      await cerebro().conversar(texto, { ...eventos, frase: (f) => ((ultima = f), eventos.frase(f)) });
      perguntou = /\?\s*$/.test(ultima);
      locais = [];
    },
    async escolher(cartao, opcoes, texto, eventos) {
      const rotulos = fluxos?.atual()?.opcoes.filter((o) => opcoes.includes(o.id)).map((o) => o.rotulo).join(", ");
      const r = local(() => fluxos?.escolher(cartao, opcoes, texto));
      if (r) return entregar(r, rotulos || texto || "escolheu", eventos);
      eventos.cartao?.(fluxos?.atual() ?? null); // cartão que já saiu: a tela acompanha
      eventos.fim();
    },
    interromper: () => cerebro().interromper(),
    esquecer: () => ((perguntou = false), (locais = []), cerebro().esquecer()),
    encerrar: () => cerebro().encerrar(),
  };
  return { fuseco, ultimasLocais: () => locais };
}
