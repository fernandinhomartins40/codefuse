// Camada local do Fuseco: comandos conhecidos resolvidos aqui, sem nenhuma chamada de IA.
// O que não casa devolve undefined e segue para o cérebro. Permitir só acontece com a palavra do dono, num pedido claro.
import { NOME_PROVEDOR } from "../motores/contrato.js";
import type { ProjetoResumo, Tarefa } from "../tipos.js";
import type { Cerebro } from "./contratos.js";
import { controle, normalizar, pedidoDaVoz, prefixoDeProjeto, prefixoParecido, projetoParecido } from "../voz/roteador.js";

export interface DepsComandos {
  projetos(): ProjetoResumo[];
  plano(projetoId: string): { tarefas: Tarefa[]; resumo: string; aguardando?: boolean }; // aguardando: plano proposto, espera o ok
  /** Pedido ao coordenador do projeto, como a mensagem sem menção da tela. */
  pedir(projetoId: string, texto: string): void;
  responderPermissao(projetoId: string, permissaoId: string, permitir: boolean): void;
  parar(projetoId: string): void;
}

export interface RespostaLocal {
  fala: string;
  abrir?: string; // projeto que a tela deve abrir
}

const junta = (n: string[]) => (n.length < 2 ? (n[0] ?? "") : `${n.slice(0, -1).join(", ")} e ${n.at(-1)}`);
const curto = (t: string, n: number) => (t.length > n ? `${t.slice(0, n).trimEnd()}…` : t);
const ativos = (p: ProjetoResumo) => p.agentes.filter((a) => a.status === "trabalhando");
const ocupado = (p: ProjetoResumo) => p.agentes.some((a) => a.status === "trabalhando" || a.status === "aguardando_permissao");

const STATUS = /^(?:status|resumo|novidades|como (?:esta|estao|anda|andam|vai|vao)(?: (?:tudo|as coisas|os projetos|meus projetos|todos os projetos))?|o que (?:esta|ta) (?:acontecendo|rolando)|quem (?:esta|ta) trabalhando|(?:alguem|algum projeto|quem) precisa de mim|me (?:da|de) um resumo)$/;
const FALTA = /^(?:o )?(?:que (?:ainda )?falta(?: fazer)?|que ficou faltando|onde (?:eu )?parei|onde paramos|plano)$/;
const DE_PROJETO = "(?: (?:no|na|do|da|para o|para a|pro|pra|o|a|em|de))?(?: projeto)? ";
const COMO_ESTA = new RegExp(`^(?:como (?:esta|ta|anda|vai|ficou)|status|resumo|novidades)${DE_PROJETO}(.+)$`);
const FALTA_NO = new RegExp(`^(?:o )?(?:que (?:ainda )?falta(?: fazer)?|onde (?:eu )?parei|onde paramos|plano)${DE_PROJETO}(.+)$`);
const ABRIR = /^(?:troc\w*|mud[ae]r?|abr[ae]r?|abrir|abre|vai|ir|entr[ae]r?|mostr[ae]r?)(?: (?:de projeto|para|pro|pra|no|na|o|a|ao))*(?: projeto)? (.+)$/;
const RESPONDE = /^(permit[ei]r?|aprov[ae]r?|autoriz[ae]r?|neg[ae]r?|recus[ae]r?|par[ae]r?|interromp[ae]r?)(?: (?:o|a|os|as|no|na|do|da|em|pedido|projeto))* (.+)$/;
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
export function criarFuseco(cerebro: () => Cerebro, resolver: ReturnType<typeof criarComandos>) {
  let perguntou = false; // a última fala dele terminou com uma pergunta
  let locais: string[] = []; // últimas falas resolvidas aqui, que o cérebro não viu
  const fuseco: Cerebro = {
    async conversar(texto, eventos) {
      let r: RespostaLocal | undefined;
      try {
        r = resolver(texto, perguntou);
      } catch (e) {
        r = { fala: (e as Error).message };
      }
      if (r) {
        cerebro().interromper(); // uma resposta antiga não continua por cima do comando
        perguntou = false;
        locais = [...locais, `Luiz: ${texto.trim()} / Fuseco: ${r.fala}`].slice(-3);
        eventos.frase(r.fala);
        if (r.abrir) eventos.abrir?.(r.abrir);
        return eventos.fim();
      }
      let ultima = "";
      await cerebro().conversar(texto, { ...eventos, frase: (f) => ((ultima = f), eventos.frase(f)) });
      perguntou = /\?\s*$/.test(ultima);
      locais = [];
    },
    interromper: () => cerebro().interromper(),
    esquecer: () => ((perguntou = false), (locais = []), cerebro().esquecer()),
    encerrar: () => cerebro().encerrar(),
  };
  return { fuseco, ultimasLocais: () => locais };
}
