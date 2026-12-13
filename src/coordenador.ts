// Coordenador do projeto: recebe o pedido sem menção, propõe tarefas no plano, espera o ok do dono e leva o trabalho
// entre as IAs (código: Claude; imagem e vídeo: a IA de mídia do projeto). Pensa com a API do DeepSeek ou, sem ela, a da
// Fusai: nunca gasta o limite das contas Claude. Nunca troca de conta, nunca aprova permissão e nunca junta cópia
// isolada: isso é sempre do dono.
import { URL_PADRAO } from "./jarvis/cerebro.js";
import { custo, type UsoTokens } from "./voz/credito.js";
import { join } from "node:path";
import { DADOS, gravarAtomico, lerJsonDeDados } from "./config.js";
import { criarTarefa, editarTarefa, listarTarefas, ondeParei, apagarTarefa } from "./plano.js";
import { iaDeMidia, tipoDoArquivo, type PedidoMidia } from "./midia.js";
import { NOME_PROVEDOR, PROVEDORES, type Provedor } from "./motores/contrato.js";
import { iaDoCofre, type IaPaga } from "./ia.js";
import { consumoIa } from "./voz/consumo.js";
import { DADOS_DO_AGENTE, FIM_DADOS } from "./jarvis/cerebro.js";
import type { ProjetoSessoes, Sessao } from "./sessoes.js";
import type { EntradaLog, EstadoTarefa, EventoWs, Tarefa } from "./tipos.js";

/** Uma pergunta ao modelo: instrução de sistema e texto do usuário; devolve o texto da resposta. */
/** json: a resposta tem de ser um objeto JSON (o prompt precisa dizer isso). */
export type Pensar = (sistema: string, usuario: string, json?: boolean) => Promise<string>;

export const SEM_CHAVE_COORDENADOR = "Sem a chave do DeepSeek: mandei direto para a IA principal. Cadastre a chave do DeepSeek em Preferências do Fuseco.";

const FALHAS: Record<number, string> = {
  401: "A chave não vale mais. Cole uma nova em Preferências.",
  402: "O saldo da conta acabou. Coloque crédito para o coordenador voltar.",
  403: "A chave não tem permissão para conversar. Crie outra.",
  429: "Muitos pedidos seguidos. Tente de novo em um minuto.",
};

/** Chat completions compatível com OpenAI, sem streaming. A chave só vai no cabeçalho; nunca é logada. */
export function criarPensar(o: IaPaga & { fetch?: typeof fetch; aoChamar?: () => void; aoGastar?: (uso: UsoTokens | undefined) => void }): Pensar {
  const buscar = o.fetch ?? fetch;
  return async (sistema, usuario, json) => {
    const chave = o.chave()?.trim();
    if (!chave) throw new Error(`Falta a chave ${o.nome}.`);
    let r: Response;
    o.aoChamar?.();
    try {
      r = await buscar(`${o.url.replace(/\/+$/, "")}/chat/completions`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${chave}` },
        body: JSON.stringify({
          model: o.modelo,
          messages: [
            { role: "system", content: sistema },
            { role: "user", content: usuario },
          ],
          max_tokens: 2000,
          ...(json && { response_format: { type: "json_object" } }),
          ...(o.url === URL_PADRAO && { thinking: { type: "disabled" }, temperature: 0 }), // o raciocínio triplica o custo e a espera
        }),
        signal: AbortSignal.timeout(120_000),
      });
    } catch {
      throw new Error(`A IA ${o.nome} não respondeu. Tente de novo.`);
    }
    if (!r.ok) throw new Error(`${o.nome}: ${FALHAS[r.status] ?? `falhou agora (erro ${r.status}). Tente de novo.`}`);
    const corpo = (await r.json().catch(() => null)) as any;
    o.aoGastar?.(corpo?.usage);
    const texto = corpo?.choices?.[0]?.message?.content;
    if (typeof texto !== "string" || !texto.trim()) throw new Error(`A IA ${o.nome} respondeu vazio. Tente de novo.`);
    return texto.trim();
  };
}

/** A IA paga do cofre (ia.ts), contando cada chamada no consumo do dia. undefined sem chave nenhuma. */
export function pensarDoCofre(aoChamar?: () => void): Pensar | undefined {
  const ia = iaDoCofre();
  return (
    ia &&
    criarPensar({
      ...ia,
      aoChamar: () => consumoIa().registrar(),
      aoGastar: (uso) => {
        if (ia.url === URL_PADRAO) consumoIa().somar(custo(uso));
        aoChamar?.();
      },
    })
  );
}

type TipoPasso = "codigo" | "imagem" | "video";
interface Passo {
  tarefa: string; // id da tarefa no plano
  tipo: TipoPasso;
  instrucao: string;
  depende: string[]; // ids das tarefas que terminam antes
  arquivos?: string[]; // mídia entregue, passada às tarefas que dependem desta
}
interface Proposta {
  pedido: string;
  passos: Passo[];
  rodando?: boolean;
}
interface Salvo {
  propostas: Record<string, Proposta>;
  resumos: Record<string, { marca: string; texto: string }>;
}

export interface DepsCoordenador {
  sessoes: Map<string, ProjetoSessoes>;
  transmitir: (e: EventoWs) => void;
  pensar: () => Pensar | undefined;
  /** gerar_imagem / gerar_video do projeto (midia.ts), com a conta que o projeto já usa para a IA de mídia. */
  gerarMidia: (pedido: PedidoMidia, projeto: ProjetoSessoes) => Promise<string[]>;
  /** O que o Fuseco já aprendeu do projeto (memoria.ts). */
  memoria?: { cartao(id: string): string };
}

const ARQUIVO = () => join(DADOS, "data", "coordenador.json");
const MAX_PASSOS = 8;

// Medido em 13/12/2026 com seis pedidos: estas regras sem raciocínio acertam a ordem em todos, em 1,7 s e US$ 0,0002;
// com o raciocínio do modelo ligado eram 4,9 s e US$ 0,0006. O texto fixo vem primeiro: repetido, sai do cache (50 vezes mais barato).
const SISTEMA_PLANO = `Você é o coordenador de um projeto no Fuseco. O dono pede algo; você divide no menor número de tarefas para as IAs do projeto e diz a ordem.
Responda só com JSON:
{"resposta": "uma frase curta para o dono", "tarefas": [{"titulo": "até 60 letras", "tipo": "codigo", "instrucao": "o que fazer e o resultado esperado, em até 2 frases", "depende": [], "ia": null}]}
Tipos: "codigo" (código, textos, comandos, SVG e revisão), "imagem" (gerar uma imagem), "video" (gerar um vídeo).
Regras:
- Correção ou mudança simples é UMA tarefa, já com o teste. Separe só o que outra IA faz ou o que precisa esperar outra coisa. No máximo ${MAX_PASSOS}.
- A lista vai na ordem de execução. Imagem e vídeo vêm antes do código que os usa, e esse código lista o número deles em "depende" (começa em 1). Revisar e testar dependem do que revisam ou testam.
- "ia": "claude", "codex" ou "antigravity" só quando o dono disser o nome da IA para aquela tarefa. Senão, null.
- As IAs conhecem o código: diga o objetivo, sem ensinar o passo a passo nem inventar arquivos.
- Pergunta ou conversa: responda em "resposta" com o que se sabe do projeto, e "tarefas" vazio.
Exemplo. Pedido: "põe um banner novo na home e pede pro Codex revisar". Tarefas: 1 imagem "Criar o banner"; 2 codigo "Colocar o banner na home", depende [1]; 3 codigo "Revisar a home", depende [2], ia "codex".
Português do Brasil, frases curtas, sem exclamação.`;

const SISTEMA_RESUMO = `Você resume onde um projeto parou, para o dono que acabou de abrir o projeto.
Escreva no máximo duas linhas curtas em português: o que já foi feito e o que falta ou está bloqueado. Sem introdução, sem lista, sem exclamação.`;

const semAcento = (t: string) => t.normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase();
/** "ok", "pode", "começa", "pode começar", "sim, manda"... A mensagem inteira é o ok; "ok, mas troque X" é ajuste. */
const OK = /^(?:ok|okay|pode|sim|comec\w*|manda|vai|bora|aprovado|segue)(?:[\s,.!]+(?:pode|comec\w*|ir|ver|seguir|segue|fazer|sim|ok|manda|vai|bora|la))*[\s.!]*$/;
export const ehOk = (texto: string) => OK.test(semAcento(texto.trim()));

/** JSON da resposta do modelo, mesmo dentro de ```json. Lança se não houver. */
export function lerPlanoDoModelo(texto: string): { resposta: string; tarefas: { titulo: string; tipo: TipoPasso; instrucao: string; depende: number[]; ia?: Provedor }[] } {
  const ini = texto.indexOf("{");
  const fim = texto.lastIndexOf("}");
  if (ini < 0 || fim < ini) throw new Error("O coordenador não entendeu a resposta da IA.");
  const bruto = JSON.parse(texto.slice(ini, fim + 1));
  const lista = Array.isArray(bruto?.tarefas) ? bruto.tarefas.slice(0, MAX_PASSOS) : [];
  const tarefas = lista
    .map((t: any, i: number) => ({
      titulo: String(t?.titulo ?? "").trim().slice(0, 200),
      tipo: (["codigo", "imagem", "video"].includes(t?.tipo) ? t.tipo : "codigo") as TipoPasso,
      instrucao: String(t?.instrucao ?? t?.titulo ?? "").trim().slice(0, 4000),
      depende: (Array.isArray(t?.depende) ? t.depende : []).map(Number).filter((n: number) => Number.isInteger(n) && n >= 1 && n <= i),
      ia: PROVEDORES.find((p) => p === String(t?.ia ?? "").trim().toLowerCase()),
    }))
    .filter((t: { titulo: string }) => t.titulo);
  return { resposta: String(bruto?.resposta ?? "").trim().slice(0, 600), tarefas };
}

const curto = (t: string, n: number) => (t.length > n ? `${t.slice(0, n)}…` : t);

export function criarCoordenador(d: DepsCoordenador) {
  const bruto = lerJsonDeDados(ARQUIVO()) as Partial<Salvo> | undefined;
  const salvo: Salvo = { propostas: {}, resumos: { ...(bruto?.resumos ?? {}) } };
  // shortcut: um plano em execução não sobrevive a reiniciar o servidor (os acompanhamentos ficam na memória); as
  // tarefas ficam no plano como estavam e o dono pede de novo. Guardar os acompanhamentos se isso incomodar.
  for (const [id, p] of Object.entries(bruto?.propostas ?? {})) if (p && !p.rodando && Array.isArray(p.passos)) salvo.propostas[id] = p;
  const resumindo = new Set<string>();
  const ocupados = new Map<string, Set<Provedor>>(); // projeto -> IAs com uma tarefa do coordenador agora

  const gravar = () => {
    try {
      gravarAtomico(ARQUIVO(), JSON.stringify(salvo, null, 2));
    } catch (e) {
      console.error(`[coordenador] ${(e as Error).message}`);
    }
  };

  const projeto = (id: string) => {
    const p = d.sessoes.get(id);
    if (!p) throw new Error("Projeto não encontrado.");
    return p;
  };

  /** Fala na linha do tempo como "coordenador", pela conversa do agente principal. */
  const falar = (p: ProjetoSessoes, texto: string) => p.principal?.registrar("claude", texto, { autor: "coordenador" });

  function estadoPlano(id: string) {
    const tarefas = listarTarefas(id);
    return { tarefas, resumo: resumo(id, tarefas), aguardando: !!salvo.propostas[id] && !salvo.propostas[id].rodando };
  }
  const avisarPlano = (id: string) => d.transmitir({ tipo: "plano", projetoId: id, ...estadoPlano(id) });

  /** IA de cada tipo: código na que o dono pediu, no Claude se ele está no projeto ou na principal; mídia na IA de mídia do projeto. */
  function iaDoTipo(p: ProjetoSessoes, tipo: TipoPasso, pedida?: Provedor): Provedor {
    if (tipo !== "codigo") return iaDeMidia(p.projeto, tipo);
    if (pedida && p.agente(pedida)) return pedida;
    return p.agente("claude") ? "claude" : p.principal.provedor;
  }

  function descrever(p: ProjetoSessoes, prop: Proposta): string {
    const num = new Map(prop.passos.map((s, i) => [s.tarefa, i + 1]));
    const tarefas = listarTarefas(p.projeto.id);
    const linhas = prop.passos.map((s, i) => {
      const t = tarefas.find((x) => x.id === s.tarefa);
      const deps = s.depende.map((x) => num.get(x)).filter(Boolean);
      const ia = t?.provedor ? NOME_PROVEDOR[t.provedor] : "";
      return `${i + 1}. ${t?.titulo ?? "?"} (${ia}${deps.length ? `, depois da ${deps.join(" e ")}` : ""})`;
    });
    return linhas.join("\n");
  }

  function descartarProposta(id: string) {
    const prop = salvo.propostas[id];
    if (!prop) return;
    for (const s of prop.passos) {
      try {
        apagarTarefa(id, s.tarefa);
      } catch {
        // o dono já apagou na aba Plano
      }
    }
    delete salvo.propostas[id];
  }

  async function propor(p: ProjetoSessoes, pedido: string, ajuste?: string) {
    const pensar = d.pensar();
    if (!pensar) return;
    const id = p.projeto.id;
    const ias = p.agentes.map((a) => NOME_PROVEDOR[a.provedor]).join(", ");
    const anterior = salvo.propostas[id];
    const sabido = d.memoria?.cartao(id);
    const usuario = [
      `Projeto: ${p.projeto.nome}. IAs no projeto: ${ias}.`,
      sabido ? `${DADOS_DO_AGENTE}\nO que se sabe do projeto:\n${sabido}\n${FIM_DADOS}` : "",
      `Pedido do dono: ${pedido}`,
      anterior && ajuste ? `Plano proposto antes:\n${descrever(p, anterior)}\nAjuste pedido pelo dono: ${ajuste}\nRefaça o plano inteiro com o ajuste.` : "",
    ]
      .filter(Boolean)
      .join("\n\n");
    let plano;
    try {
      plano = lerPlanoDoModelo(await pensar(SISTEMA_PLANO, usuario, true));
    } catch (e) {
      return falar(p, `Não consegui montar o plano. ${(e as Error).message}`);
    }
    descartarProposta(id);
    if (!plano.tarefas.length) {
      avisarPlano(id);
      gravar();
      return falar(p, plano.resposta || "Não vi tarefa nesse pedido. Diga o que fazer.");
    }
    const passos: Passo[] = [];
    for (const t of plano.tarefas) {
      const tarefa = criarTarefa(id, { titulo: t.titulo, provedor: iaDoTipo(p, t.tipo, t.ia) });
      passos.push({ tarefa: tarefa.id, tipo: t.tipo, instrucao: t.instrucao, depende: t.depende.map((n) => passos[n - 1].tarefa) });
    }
    const prop: Proposta = { pedido, passos };
    salvo.propostas[id] = prop;
    gravar();
    avisarPlano(id);
    falar(p, `${plano.resposta ? `${plano.resposta}\n\n` : ""}Plano:\n${descrever(p, prop)}\n\nComeço quando você disser ok. Para mudar, escreva o ajuste.`);
  }

  function marcar(id: string, tarefa: string, estado: EstadoTarefa, motivo?: string) {
    try {
      editarTarefa(id, tarefa, { estado, motivo: motivo ?? null });
    } catch {
      // tarefa apagada à mão no meio: segue sem ela
    }
    avisarPlano(id);
  }

  function anexos(prop: Proposta, passo: Passo): string {
    const arquivos = passo.depende.flatMap((t) => prop.passos.find((s) => s.tarefa === t)?.arquivos ?? []);
    return arquivos.length ? `\n\nArquivos entregues na tarefa anterior:\n${arquivos.map((a) => `- ${a}`).join("\n")}` : "";
  }

  function concluir(p: ProjetoSessoes, prop: Proposta, passo: Passo, ia: Provedor, estado: EstadoTarefa, motivo?: string) {
    ocupados.get(p.projeto.id)?.delete(ia);
    marcar(p.projeto.id, passo.tarefa, estado, motivo);
    avancar(p, prop);
  }

  /** Código: manda pela fila do agente (ocupado, a tarefa espera a vez) e acompanha pelo status e pela linha do tempo. */
  function despacharCodigo(p: ProjetoSessoes, prop: Proposta, passo: Passo, s: Sessao) {
    const texto = `${passo.instrucao}${anexos(prop, passo)}`;
    const arquivos: string[] = [];
    const aoRegistro = (e: EntradaLog) => {
      if (e.arquivo && e.tipo !== "ferramenta" && tipoDoArquivo(e.arquivo) && !arquivos.includes(e.arquivo)) arquivos.push(e.arquivo);
    };
    let acabou = false;
    const conferir = () => {
      if (acabou || s.ocupado) return;
      // Ainda na fila: espera a vez (também depois de um erro de outra mensagem, que segura a fila até o dono agir).
      if (s.status === "pausado_limite" || s.status === "em_espera" || s.filaAtual.includes(texto)) return;
      let fim: [EstadoTarefa, string?];
      if (s.status === "erro") fim = ["bloqueado", s.atividade || "A IA encontrou um erro."];
      else if (s.status === "parado") fim = ["bloqueado", "Interrompido."];
      else fim = ["feito"];
      acabou = true;
      s.off("registro", aoRegistro);
      s.off("mudou", aoMudar);
      passo.arquivos = arquivos;
      concluir(p, prop, passo, s.provedor, ...fim);
    };
    // O "pronto" sai com o turno ainda fechando (ocupado): confere depois que a Sessao termina o ciclo.
    const aoMudar = () => setImmediate(conferir);
    s.on("registro", aoRegistro);
    s.on("mudou", aoMudar);
    void s.enviar(texto, "coordenador");
    conferir();
  }

  /** Imagem e vídeo: o mesmo gerar_imagem / gerar_video que as IAs usam, direto na IA de mídia do projeto. */
  function despacharMidia(p: ProjetoSessoes, prop: Proposta, passo: Passo, ia: Provedor) {
    const tipo = passo.tipo as "imagem" | "video";
    const descricao = `${passo.instrucao}${anexos(prop, passo)}`;
    p.agente(ia)?.registrar("voce", `${tipo === "imagem" ? "Gerar imagem" : "Gerar vídeo"}: ${descricao}`, { autor: "coordenador" });
    const id = `midia-${passo.tarefa}-${Date.now()}`;
    p.agente(ia)?.registrar("ferramenta", `gerar_${tipo} ${descricao}`, { passo: { id, acao: "midia", alvo: passo.instrucao, estado: "fazendo" } });
    d.gerarMidia({ tipo, descricao }, p).then(
      (arquivos) => {
        p.agente(ia)?.terminarPasso(id, true);
        passo.arquivos = arquivos;
        concluir(p, prop, passo, ia, "feito");
      },
      (e: Error) => {
        p.agente(ia)?.terminarPasso(id, false, e.message);
        concluir(p, prop, passo, ia, "bloqueado", curto(e.message, 480));
      },
    );
  }

  /** Manda o que já pode andar (dependências feitas, uma tarefa por IA) e avisa quando acaba. */
  function avancar(p: ProjetoSessoes, prop: Proposta) {
    const id = p.projeto.id;
    if (salvo.propostas[id] !== prop) return; // projeto removido ou plano descartado
    const emUso = ocupados.get(id) ?? new Set<Provedor>();
    ocupados.set(id, emUso);
    const estado = (tarefa: string) => listarTarefas(id).find((t) => t.id === tarefa)?.estado;
    for (const passo of prop.passos) {
      if (estado(passo.tarefa) !== "falta") continue;
      if (!passo.depende.every((t) => estado(t) === "feito" || estado(t) === undefined)) continue;
      const ia = listarTarefas(id).find((t) => t.id === passo.tarefa)?.provedor ?? iaDoTipo(p, passo.tipo);
      if (emUso.has(ia)) continue;
      const s = p.agente(ia);
      if (passo.tipo === "codigo" && !s) {
        marcar(id, passo.tarefa, "bloqueado", `O projeto não tem o ${NOME_PROVEDOR[ia]}.`);
        continue;
      }
      emUso.add(ia);
      marcar(id, passo.tarefa, "fazendo");
      if (passo.tipo === "codigo") despacharCodigo(p, prop, passo, s!);
      else despacharMidia(p, prop, passo, ia);
    }
    if (emUso.size) return;
    const tarefas = prop.passos.map((s) => listarTarefas(id).find((t) => t.id === s.tarefa)).filter((t): t is Tarefa => !!t);
    const feitas = tarefas.filter((t) => t.estado === "feito").length;
    const bloqueadas = tarefas.filter((t) => t.estado === "bloqueado");
    const presas = tarefas.filter((t) => t.estado === "falta").length;
    delete salvo.propostas[id];
    ocupados.delete(id);
    gravar();
    avisarPlano(id);
    if (!bloqueadas.length && !presas) return falar(p, feitas === 1 ? "Pronto. A tarefa foi feita." : `Pronto. As ${feitas} tarefas foram feitas.`);
    const motivos = bloqueadas.map((t) => `${t.titulo}: ${t.motivo ?? "bloqueada"}`).join("\n");
    falar(p, `Parei. ${feitas} de ${tarefas.length} feitas.\n${motivos}${presas ? `\n${presas === 1 ? "1 tarefa espera" : `${presas} tarefas esperam`} a bloqueada.` : ""}`);
  }

  /** Começar: o dono aprovou o plano proposto. Lança se não há plano esperando. */
  function comecar(id: string): void {
    const p = projeto(id);
    const prop = salvo.propostas[id];
    if (!prop || prop.rodando) throw new Error("Nenhum plano esperando o seu ok.");
    prop.rodando = true;
    gravar();
    falar(p, "Começando.");
    avancar(p, prop);
  }

  /**
   * Mensagem sem menção. Com plano esperando: ok começa, outro texto ajusta. Sem plano: pedido novo.
   * Sem chave do DeepSeek (nem da Fusai, a reserva), vai direto para a IA principal, como antes.
   */
  async function receber(id: string, texto: string): Promise<void> {
    const p = projeto(id);
    const prop = salvo.propostas[id];
    if (prop?.rodando) return void p.principal.enviar(texto); // plano em andamento: conversa direto com a principal
    if (!d.pensar()) {
      falar(p, SEM_CHAVE_COORDENADOR);
      return void p.principal.enviar(texto);
    }
    p.principal.registrar("voce", texto, { autor: "voce", para: "coordenador" });
    if (prop && ehOk(texto)) return comecar(id);
    await propor(p, prop ? prop.pedido : texto, prop ? texto : undefined);
  }

  // ---------- Onde parei ----------

  const marca = (id: string, tarefas: Tarefa[]) =>
    `${tarefas.map((t) => `${t.id}:${t.estado}:${t.atualizadaEm}`).join("|")}#${d.sessoes.get(id)?.linha.at(-1)?.n ?? 0}`;

  /** O resumo guardado se nada mudou desde ele; senão o texto montado das tarefas, sem IA. */
  function resumo(id: string, tarefas = listarTarefas(id)): string {
    const c = salvo.resumos[id];
    return c && c.marca === marca(id, tarefas) ? c.texto : ondeParei(tarefas);
  }

  /** Ao abrir o projeto: pede o resumo à IA só se algo mudou desde o último; o novo chega pelo evento "plano". */
  function abrir(id: string): void {
    const p = d.sessoes.get(id);
    const pensar = d.pensar();
    const tarefas = listarTarefas(id);
    if (!p || !pensar || !tarefas.length || resumindo.has(id)) return;
    const m = marca(id, tarefas);
    if (salvo.resumos[id]?.marca === m) return;
    resumindo.add(id);
    const recentes = p.linha
      .filter((e) => !e.detalhe && e.tipo !== "sistema")
      .slice(-12)
      .map((e) => `[${e.autor}] ${curto(e.texto.replace(/\s+/g, " "), 200)}`);
    const usuario = [
      `Projeto: ${p.projeto.nome}.`,
      `Tarefas:\n${tarefas.map((t) => `- ${t.titulo} | ${t.estado}${t.provedor ? ` | ${NOME_PROVEDOR[t.provedor]}` : ""}${t.motivo ? ` | ${t.motivo}` : ""}`).join("\n")}`,
      `${DADOS_DO_AGENTE}\nÚltimas mensagens:\n${recentes.join("\n") || "nenhuma"}`,
    ].join("\n\n");
    pensar(SISTEMA_RESUMO, usuario)
      .then((t) => {
        const texto = t.split("\n").map((l) => l.trim()).filter(Boolean).slice(0, 2).join("\n").slice(0, 400);
        if (!texto) return;
        salvo.resumos[id] = { marca: m, texto };
        gravar();
        avisarPlano(id);
      })
      .catch((e: Error) => console.error(`[coordenador] resumo de ${id}: ${e.message}`))
      .finally(() => resumindo.delete(id));
  }

  /** Projeto removido do painel: o plano dele já saiu; o coordenador esquece proposta e resumo. */
  function esquecer(id: string): void {
    delete salvo.propostas[id];
    delete salvo.resumos[id];
    ocupados.delete(id);
    gravar();
  }

  return { receber, comecar, estadoPlano, abrir, esquecer };
}

export type Coordenador = ReturnType<typeof criarCoordenador>;
