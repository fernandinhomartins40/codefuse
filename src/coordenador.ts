// Coordenador do projeto: recebe o pedido sem menção, propõe tarefas no plano, espera o ok do dono e leva o trabalho
// entre as IAs (código: Claude; imagem e vídeo: a IA de mídia do projeto). Pensa com a API do DeepSeek ou, sem ela, a da
// Fusai: nunca gasta o limite das contas Claude. Nunca troca de conta e nunca aprova permissão: isso é sempre do dono.
// Cópia isolada: com o orquestrador novo desligado (padrão), nunca junta; juntar é do dono. Com ele ligado no projeto
// (Projeto.orquestradorNovo, src/orquestra/), o Fuseco junta as cópias num ramo do plano e faz push na main depois do
// portão completo verde, por decisão do dono em 13/12/2026 (nunca push forçado; desligável por pushAutomatico).
import { randomUUID } from "node:crypto";
import { URL_PADRAO } from "./jarvis/cerebro.js";
import { custo, type UsoTokens } from "./voz/credito.js";
import { appendFileSync, existsSync, mkdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { DADOS, gravarAtomico, lerJsonDeDados } from "./config.js";
import { criarTarefa, editarTarefa, listarTarefas, ondeParei, apagarTarefa } from "./plano.js";
import { iaDeMidia, tipoDoArquivo, type PedidoMidia } from "./midia.js";
import { NOME_PROVEDOR, PROVEDORES, type Provedor } from "./motores/contrato.js";
import { corrente, pedirEmCorrente, SEM_CODIGO, type Conteudo, type IaPaga, type LeitorChaves } from "./ia.js";
import { consumoIa } from "./voz/consumo.js";
import { DADOS_DO_AGENTE, FIM_DADOS } from "./jarvis/cerebro.js";
import type { ProjetoSessoes, Sessao } from "./sessoes.js";
import type { CoordenadorNovo } from "./orquestra/coordenador-novo.js";
import type { EntradaLog, EstadoTarefa, EventoWs, Tarefa } from "./tipos.js";

/** Uma pergunta ao modelo: instrução de sistema e texto do usuário; devolve o texto da resposta. */
/** json: a resposta tem de ser um objeto JSON (o prompt precisa dizer isso). */
export type Pensar = (sistema: string, usuario: string, json?: boolean, forte?: boolean) => Promise<string>;
/** O modelo forte do DeepSeek, para decidir o plano. */
export const MODELO_FORTE = "deepseek-v4-pro";

export const SEM_CHAVE_COORDENADOR = "Sem a chave do DeepSeek: mandei direto para a IA principal. Cadastre a chave do DeepSeek em Preferências do Fuseco.";

const FALHAS: Record<number, string> = {
  401: "A chave não vale mais. Cole uma nova em Preferências.",
  402: "O saldo da conta acabou. Coloque crédito para o coordenador voltar.",
  403: "A chave não tem permissão para conversar. Crie outra.",
  429: "Muitos pedidos seguidos. Tente de novo em um minuto.",
};

/** Chat completions compatível com OpenAI, sem streaming, na corrente de ia.ts. A chave só vai no cabeçalho; nunca é logada. */
/** conteudo é obrigatório: "com-codigo" nunca chega a uma IA grátis, mesmo que a lista traga uma (ver ia.ts, SEM_CODIGO). */
export function criarPensar(
  conteudo: Conteudo,
  o: { ias?: () => IaPaga[]; fetch?: typeof fetch; aoChamar?: (servico: string) => void; aoGastar?: (uso: UsoTokens | undefined, ia: IaPaga) => void },
): Pensar {
  return async (sistema, usuario, json, forte) => {
    const buscar = o.fetch ?? fetch;
    const lista = (o.ias?.() ?? corrente(conteudo)).filter((ia) => conteudo === SEM_CODIGO || !ia.gratis);
    if (!lista.length) throw new Error("Falta a chave do DeepSeek.");
    let ia: IaPaga;
    let r: Response;
    try {
      ({ ia, resposta: r } = await pedirEmCorrente(
        lista,
        (ia, chave, signal) =>
          buscar(`${ia.url.replace(/\/+$/, "")}/chat/completions`, {
            method: "POST",
            headers: { "Content-Type": "application/json", Authorization: `Bearer ${chave}` },
            body: JSON.stringify({
              model: forte && ia.url === URL_PADRAO ? MODELO_FORTE : ia.modelo,
              messages: [
                { role: "system", content: sistema },
                { role: "user", content: usuario },
              ],
              max_tokens: 2000,
              ...(json && { response_format: { type: "json_object" } }),
              ...(ia.url === URL_PADRAO && { thinking: { type: "disabled" }, temperature: 0 }), // o raciocínio triplica o custo e a espera
            }),
            signal,
          }),
        { limiteMs: 120_000 },
      ));
    } catch {
      throw new Error(`A IA ${lista.at(-1)!.nome} não respondeu. Tente de novo.`);
    }
    if (!r.ok) throw new Error(`${ia.nome}: ${FALHAS[r.status] ?? `falhou agora (erro ${r.status}). Tente de novo.`}`);
    o.aoChamar?.(ia.servico ?? ia.nome);
    const corpo = (await r.json().catch(() => null)) as any;
    o.aoGastar?.(corpo?.usage, ia);
    const texto = corpo?.choices?.[0]?.message?.content;
    if (typeof texto !== "string" || !texto.trim()) throw new Error(`A IA ${ia.nome} respondeu vazio. Tente de novo.`);
    return texto.trim();
  };
}

const contar = (aoChamar?: () => void) => ({
  aoChamar: (servico: string) => consumoIa().registrar(servico),
  aoGastar: (uso: UsoTokens | undefined, ia: IaPaga) => {
    if (ia.url === URL_PADRAO) consumoIa().somar(custo(uso)); // as outras: gasto 0 ou sem tabela de preço
    aoChamar?.();
  },
});

/** Planejador, resumo, memória e roteador: só DeepSeek e Fusai, contando cada chamada. undefined sem chave paga. */
export function pensarDoCofre(aoChamar?: () => void, ler?: LeitorChaves): Pensar | undefined {
  return corrente("com-codigo", ler).length ? criarPensar("com-codigo", { ias: () => corrente("com-codigo", ler), ...contar(aoChamar) }) : undefined;
}

/** Só para texto sem código (correção da fala, relatório): DeepSeek, Fusai e as grátis de reserva. */
export function pensarSemCodigo(aoChamar?: () => void, ler?: LeitorChaves): Pensar | undefined {
  return corrente(SEM_CODIGO, ler).length ? criarPensar(SEM_CODIGO, { ias: () => corrente(SEM_CODIGO, ler), ...contar(aoChamar) }) : undefined;
}

type TipoPasso = "codigo" | "imagem" | "video";
interface Passo {
  tarefa: string; // id da tarefa no plano
  tipo: TipoPasso;
  instrucao: string;
  depende: string[]; // ids das tarefas que terminam antes
  arquivos?: string[]; // mídia entregue, passada às tarefas que dependem desta
  tentativas?: number; // vezes que o coordenador já pediu para refazer ou passou para outra IA
  tentou?: Provedor[]; // IAs que já pegaram esta tarefa
  resultado?: string; // o que a IA relatou, passado às tarefas que dependem desta
  porque?: string; // por que o coordenador escolheu esta IA
  extra?: string; // contexto para a próxima vez que a tarefa sair (o dono pediu para resolver), usado uma vez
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
  /** Orquestrador novo (src/orquestra/coordenador-novo.ts): recebe os projetos com a chave orquestradorNovo ligada. */
  novo?: CoordenadorNovo;
}

const ARQUIVO = () => join(DADOS, "data", "coordenador.json");
const MAX_PASSOS = 8;

// Medido em 13/12/2026 com seis pedidos: estas regras sem raciocínio acertam a ordem em todos, em 1,7 s e US$ 0,0002;
// com o raciocínio do modelo ligado eram 4,9 s e US$ 0,0006. O texto fixo vem primeiro: repetido, sai do cache (50 vezes mais barato).
// O plano usa o modelo mais forte do DeepSeek (cerca de US$ 0,002 por plano): é a decisão que mais pesa no resultado.
// O resto (correção de fala, resumo, memória) fica no rápido. A escolha da IA é do modelo; o código só confere se ela
// existe no projeto e está livre (rotear com regras fixas e deixar o modelo classificar é o que a comunidade recomenda).
const SISTEMA_PLANO = `Você é o coordenador de um projeto no Fuseco. Antes de mandar qualquer coisa às IAs, você entende o pedido, planeja e conversa com o dono.
Responda só com JSON:
{"resposta": "uma ou duas frases para o dono", "perguntas": [], "tarefas": [{"titulo": "até 60 letras", "tipo": "codigo", "instrucao": "o que fazer e o resultado esperado, em até 3 frases", "depende": [], "ia": "claude", "porque": "até 8 palavras"}]}

Primeiro decida se dá para planejar:
- Se falta algo essencial para fazer certo (qual tela, qual comportamento, onde fica), faça até 2 perguntas curtas em "perguntas" e deixe "tarefas" vazio. Não pergunte o que dá para descobrir olhando o código: isso é trabalho das IAs.
- Pedido claro, mesmo que grande: planeje direto, sem perguntar.
- Conversa ou pergunta sobre o projeto: responda em "resposta" com o que se sabe, sem tarefas.

Tarefas:
- Tipos: "codigo" (código, textos, comandos, SVG, revisão e testes), "imagem" (gerar uma imagem), "video" (gerar um vídeo).
- Correção ou mudança simples é UMA tarefa, já com o teste. Separe o que pode correr em paralelo em IAs diferentes, ou o que precisa esperar outra coisa. No máximo ${MAX_PASSOS}.
- A lista vai na ordem de execução. "depende" lista os números (começa em 1) das tarefas que precisam terminar antes. Imagem e vídeo vêm antes do código que os usa.
- As IAs conhecem o código: diga o objetivo e o critério de pronto, sem ensinar o passo a passo nem inventar arquivos.
- Termine pedidos de código com uma tarefa de revisão feita por OUTRA IA, quando o pedido não for trivial.

Quem faz cada tarefa de código ("ia"), escolhendo entre as IAs do projeto que estão livres:
- claude: arquitetura, mudanças grandes em vários arquivos, telas e design com bom gosto, código delicado (pagamento, segurança, dados), revisão final.
- codex: tarefas bem definidas e mecânicas, testes, scripts, migrações, investigar erros e lentidão rodando comandos, corrigir bugs localizados.
- antigravity: pesquisa na internet e documentação de bibliotecas, textos e conteúdo, revisão de textos e de usabilidade, segunda opinião, protótipos rápidos.
- Se o dono disse qual IA faz algo, obedeça. Espalhe o trabalho: não dê tudo para a mesma IA quando duas tarefas podem andar juntas. Evite IA ocupada ou no limite.
- "porque": o motivo da escolha, curto, para o dono entender.

Exemplo. Pedido: "põe um banner novo na home e pede pro Codex revisar". Tarefas: 1 imagem "Criar o banner"; 2 codigo "Colocar o banner na home", depende [1], ia "claude"; 3 codigo "Revisar a home", depende [2], ia "codex".
Português do Brasil, frases curtas, sem exclamação.`;

const SISTEMA_RESUMO = `Você resume onde um projeto parou, para o dono que acabou de abrir o projeto.
Escreva no máximo duas linhas curtas em português: o que já foi feito e o que falta ou está bloqueado. Sem introdução, sem lista, sem exclamação.`;

const semAcento = (t: string) => t.normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase();
/** "ok", "pode", "começa", "pode começar", "sim, manda"... A mensagem inteira é o ok; "ok, mas troque X" é ajuste. */
const OK = /^(?:ok|okay|pode|sim|comec\w*|manda|vai|bora|aprovado|segue)(?:[\s,.!]+(?:pode|comec\w*|ir|ver|seguir|segue|fazer|sim|ok|manda|vai|bora|la))*[\s.!]*$/;
export const ehOk = (texto: string) => OK.test(semAcento(texto.trim()));

/** JSON da resposta do modelo, mesmo dentro de ```json. Lança se não houver. */
export function lerPlanoDoModelo(texto: string): { resposta: string; perguntas: string[]; tarefas: { titulo: string; tipo: TipoPasso; instrucao: string; depende: number[]; ia?: Provedor; porque?: string }[] } {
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
      porque: String(t?.porque ?? "").trim().slice(0, 80) || undefined,
    }))
    .filter((t: { titulo: string }) => t.titulo);
  const perguntas = (Array.isArray(bruto?.perguntas) ? bruto.perguntas : []).map((x: unknown) => String(x ?? "").trim()).filter(Boolean).slice(0, 2);
  return { resposta: String(bruto?.resposta ?? "").trim().slice(0, 600), perguntas, tarefas };
}

/** Pedido no fim de cada tarefa: o coordenador lê sem gastar IA e sabe se acabou ou o que falta. */
export const PEDIDO_DE_RELATO = "\n\nQuando terminar, feche a resposta com estas duas linhas:\nFeito: o que você fez, numa frase\nFalta: o que ficou sem fazer desta tarefa, ou nada";

/** "Feito: ... / Falta: ..." no fim da resposta. Sem as linhas, undefined: a tarefa vale como feita, como antes. */
export function lerRelato(texto: string): { feito?: string; falta?: string } | undefined {
  const linha = (nome: string) => texto.match(new RegExp(`^\\W{0,4}${nome}\\W{0,4}:\\s*(.+)$`, "gim"))?.at(-1)?.replace(/^\W*\p{L}+\W*:\s*/u, "").replace(/[*_`]+/g, "").trim();
  const feito = linha("Feito");
  const falta = linha("Falta");
  if (feito === undefined && falta === undefined) return undefined;
  const nada = !falta || /^(?:(?:nada|nenhum[a]?|tudo feito|não falta)(?:\s|\W|$)|-+\W*$|n\/a\W*$)/i.test(falta);
  return { feito: feito && curto(feito, 300), falta: nada ? undefined : curto(falta!.replace(/[.;!\s]+$/, ""), 300) }; // sem ponto: vai no meio da frase
}

/** Primeira frase com conteúdo, para quando a IA não mandou o relato. */
const primeiraFrase = (t: string) => t.replace(/[*#`_>|]+/g, "").split(/\n|(?<=[.!?])\s/).map((x) => x.trim()).find((x) => x.length > 12);

/** .fuseco/plano.md na pasta do projeto: o mesmo plano para todas as IAs, com o id e o relato de cada tarefa. */
export function textoDoPlano(nome: string, pedido: string | undefined, tarefas: Tarefa[]): string {
  const marca: Record<EstadoTarefa, string> = { falta: "[ ]", fazendo: "[~]", feito: "[x]", bloqueado: "[!]" };
  return [
    `# Plano do ${nome}`,
    "Escrito pelo Fuseco, o coordenador. Cada IA recebe uma tarefa por vez; leia aqui o que as outras já fizeram. Não edite: o Fuseco reescreve a cada mudança.",
    pedido ? `Pedido do dono: ${pedido}` : "",
    ...tarefas.map((x) => `- ${marca[x.estado]} ${x.titulo}${x.provedor ? ` (${NOME_PROVEDOR[x.provedor]})` : ""} [id ${x.id.slice(0, 8)}]${x.resultado ? `\n  Feito: ${x.resultado}` : ""}${x.motivo ? `\n  Parado: ${x.motivo}` : ""}`),
  ]
    .filter(Boolean)
    .join("\n\n") + "\n";
}

const curto = (t: string, n: number) => (t.length > n ? `${t.slice(0, n)}…` : t);

export function criarCoordenador(d: DepsCoordenador) {
  const bruto = lerJsonDeDados(ARQUIVO()) as Partial<Salvo> | undefined;
  const salvo: Salvo = { propostas: {}, resumos: { ...(bruto?.resumos ?? {}) } };
  // Plano que estava andando quando o app fechou: volta esperando o ok do dono, com o que já foi feito guardado. Nunca
  // recomeça sozinho, para não gastar as contas sem ele saber.
  for (const [id, p] of Object.entries(bruto?.propostas ?? {})) {
    if (!p || !Array.isArray(p.passos)) continue;
    salvo.propostas[id] = p;
    if (!p.rodando) continue;
    p.rodando = false;
    for (const s of p.passos) {
      const t = listarTarefas(id).find((x) => x.id === s.tarefa);
      if (!t) continue;
      // depende, pedido e plano: o plano pode ser de uma versão que ainda não os guardava na tarefa.
      editarTarefa(id, t.id, { depende: s.depende, pedido: p.pedido, plano: t.plano ?? p.passos[0].tarefa, ...(t.estado === "fazendo" && { estado: "falta" }) });
    }
  }
  const resumindo = new Set<string>();
  const duvidas = new Map<string, string>(); // projeto -> pedido que esperou resposta a uma pergunta do coordenador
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
  /** Chave ligada no projeto: tudo do plano vai para o orquestrador novo; desligada, nada muda aqui. */
  const novo = (id: string) => (d.novo?.ligado(id) ? d.novo : undefined);

  /** Fala na linha do tempo como "coordenador", pela conversa do agente principal. */
  const falar = (p: ProjetoSessoes, texto: string) => p.principal?.registrar("claude", texto, { autor: "coordenador" });

  function estadoPlano(id: string) {
    const tarefas = listarTarefas(id);
    const n = novo(id);
    return { tarefas, resumo: resumo(id, tarefas), aguardando: n ? n.aguardando(id) : !!salvo.propostas[id] && !salvo.propostas[id].rodando };
  }
  const avisarPlano = (id: string) => {
    d.transmitir({ tipo: "plano", projetoId: id, ...estadoPlano(id) });
    escreverPlano(id);
  };

  /** Reescreve .fuseco/plano.md e o tira do git do dono (só na exclusão local, nada no .gitignore dele). */
  function escreverPlano(id: string) {
    const p = d.sessoes.get(id);
    const tarefas = listarTarefas(id);
    if (!p || !tarefas.length || !existsSync(p.projeto.pasta)) return;
    try {
      const pasta = join(p.projeto.pasta, ".fuseco");
      mkdirSync(pasta, { recursive: true });
      gravarAtomico(join(pasta, "plano.md"), textoDoPlano(p.projeto.nome, salvo.propostas[id]?.pedido, tarefas));
      const git = join(p.projeto.pasta, ".git");
      const exclui = join(git, "info", "exclude");
      if (existsSync(git) && statSync(git).isDirectory() && !(existsSync(exclui) && readFileSync(exclui, "utf8").includes(".fuseco/"))) {
        mkdirSync(join(git, "info"), { recursive: true });
        appendFileSync(exclui, "\n.fuseco/\n");
      }
    } catch (e) {
      console.error(`[coordenador] plano.md: ${(e as Error).message}`);
    }
  }

  /** Fala ao dono pela voz e pelo aviso, além da linha do tempo: o que acabou, o que travou, quando precisa dele. */
  function avisarDono(p: ProjetoSessoes, texto: string) {
    falar(p, texto);
    d.transmitir({ tipo: "atencao", projetoId: p.projeto.id, motivo: "plano", texto: `${p.projeto.nome}: ${texto.split("\n")[0]}` });
  }

  /** IA de cada tipo: código na que o dono pediu, no Claude se ele está no projeto ou na principal; mídia na IA de mídia do projeto. */
  function iaDoTipo(p: ProjetoSessoes, tipo: TipoPasso, pedida?: Provedor): Provedor {
    if (tipo !== "codigo") return iaDeMidia(p.projeto, tipo);
    const livre = (x: Provedor) => !!p.agente(x) && !["pausado_limite", "erro"].includes(p.agente(x)!.status);
    if (pedida && p.agente(pedida) && (livre(pedida) || !PROVEDORES.some(livre))) return pedida;
    return (["claude", "codex", "antigravity"] as Provedor[]).find(livre) ?? p.principal.provedor;
  }

  function descrever(p: ProjetoSessoes, prop: Proposta): string {
    const num = new Map(prop.passos.map((s, i) => [s.tarefa, i + 1]));
    const tarefas = listarTarefas(p.projeto.id);
    const linhas = prop.passos.map((s, i) => {
      const t = tarefas.find((x) => x.id === s.tarefa);
      const deps = s.depende.map((x) => num.get(x)).filter(Boolean);
      const ia = t?.provedor ? NOME_PROVEDOR[t.provedor] : "";
      return `${i + 1}. ${t?.titulo ?? "?"} (${ia}${s.porque ? `: ${s.porque}` : ""}${deps.length ? `, depois da ${deps.join(" e ")}` : ""})`;
    });
    return linhas.join("\n");
  }

  function descartarProposta(id: string) {
    const prop = salvo.propostas[id];
    if (!prop) return;
    const tarefas = listarTarefas(id);
    for (const s of prop.passos) {
      if (tarefas.find((t) => t.id === s.tarefa)?.estado !== "falta") continue; // plano retomado: o que já andou fica no histórico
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
    const situacao: Record<string, string> = { trabalhando: "ocupado", aguardando_permissao: "ocupado", pausado_limite: "no limite", erro: "com erro", em_espera: "na fila" };
    const ias = p.agentes.map((a) => `${NOME_PROVEDOR[a.provedor]} (${situacao[a.status] ?? "livre"})`).join(", ");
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
      plano = lerPlanoDoModelo(await pensar(SISTEMA_PLANO, usuario, true, true));
    } catch (e) {
      return falar(p, `Não consegui montar o plano. ${(e as Error).message}`);
    }
    descartarProposta(id);
    if (!plano.tarefas.length) {
      // Perguntas: o pedido fica guardado e a próxima mensagem do dono é a resposta.
      if (plano.perguntas.length) duvidas.set(id, pedido);
      avisarPlano(id);
      gravar();
      const texto = [plano.resposta, ...plano.perguntas].filter(Boolean).join("\n") || "Não vi tarefa nesse pedido. Diga o que fazer.";
      return plano.perguntas.length ? avisarDono(p, texto) : falar(p, texto);
    }
    const passos: Passo[] = [];
    const grupo = randomUUID();
    for (const t of plano.tarefas) {
      const depende = t.depende.map((n) => passos[n - 1].tarefa);
      const tarefa = criarTarefa(id, { titulo: t.titulo, provedor: iaDoTipo(p, t.tipo, t.ia), plano: grupo, pedido, depende, instrucao: t.instrucao });
      passos.push({ tarefa: tarefa.id, tipo: t.tipo, instrucao: t.instrucao, depende, porque: t.porque });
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

  /** O que a tarefa recebe das anteriores: o relato de cada uma e os arquivos entregues. Só isso, nunca a conversa inteira. */
  function anexos(prop: Proposta, passo: Passo, aqui?: { p: ProjetoSessoes; s: Sessao }): string {
    const antes = passo.depende.map((t) => prop.passos.find((s) => s.tarefa === t)).filter((s): s is Passo => !!s);
    const relatos = antes.filter((s) => s.resultado).map((s) => `- ${s.resultado}`);
    const arquivos = antes.flatMap((s) => s.arquivos ?? []);
    return [
      relatos.length ? `\n\nO que as tarefas anteriores fizeram:\n${relatos.join("\n")}` : "",
      arquivos.length ? `\n\nArquivos entregues na tarefa anterior:\n${arquivos.map((a) => `- ${a}`).join("\n")}` : "",
      copias(antes, aqui),
    ].join("");
  }

  /** Com várias IAs cada uma trabalha numa cópia (worktree): diz onde ver o trabalho das tarefas anteriores. */
  function copias(antes: Passo[], aqui?: { p: ProjetoSessoes; s: Sessao }): string {
    if (!aqui) return "";
    const outras = [...new Set(antes.map((x) => x.tentou?.at(-1)).filter((ia): ia is Provedor => !!ia && ia !== aqui.s.provedor))]
      .map((ia) => aqui.p.agente(ia))
      .filter((a): a is Sessao => !!a && a.pastaEfetiva !== aqui.s.pastaEfetiva);
    if (!outras.length) return "";
    const onde = outras.map((a) => `- ${NOME_PROVEDOR[a.provedor]}: ${a.pastaEfetiva}`).join("\n");
    return `\n\nAs tarefas anteriores foram feitas em outra cópia do projeto; veja lá o que mudou:\n${onde}\nJuntar as cópias na pasta principal é com o dono, não faz parte desta tarefa.`;
  }

  /** Título da tarefa, para as falas. */
  const tituloDe = (id: string, passo: Passo) => listarTarefas(id).find((x) => x.id === passo.tarefa)?.titulo ?? "a tarefa";

  function concluir(p: ProjetoSessoes, prop: Proposta, passo: Passo, ia: Provedor, estado: EstadoTarefa, motivo?: string) {
    ocupados.get(p.projeto.id)?.delete(ia);
    marcar(p.projeto.id, passo.tarefa, estado, motivo);
    gravar(); // resultado e arquivos do passo: se o app fechar, o plano continua daqui
    avancar(p, prop);
  }

  /** Código: manda pela fila do agente (ocupado, a tarefa espera a vez) e acompanha pelo status e pela linha do tempo. */
  function despacharCodigo(p: ProjetoSessoes, prop: Proposta, passo: Passo, s: Sessao, extra = "") {
    const n = prop.passos.indexOf(passo) + 1;
    const cabeca = `Tarefa ${n} de ${prop.passos.length} do plano do Fuseco. O plano inteiro, com o que as outras IAs já fizeram, está em ${join(p.projeto.pasta, ".fuseco", "plano.md")} (fora do git: abra pelo caminho, se precisar).\n\n`;
    const texto = `${cabeca}${extra}${passo.instrucao}${anexos(prop, passo, { p, s })}${PEDIDO_DE_RELATO}`;
    passo.tentou = [...new Set([...(passo.tentou ?? []), s.provedor])];
    let final = "";
    const arquivos: string[] = [];
    const aoRegistro = (e: EntradaLog) => {
      if (e.arquivo && e.tipo !== "ferramenta" && tipoDoArquivo(e.arquivo) && !arquivos.includes(e.arquivo)) arquivos.push(e.arquivo);
      if (e.tipo === "claude" && e.autor !== "coordenador") final = e.texto;
    };
    let acabou = false;
    const conferir = () => {
      if (acabou || s.ocupado) return;
      // Ainda na fila: espera a vez (também depois de um erro de outra mensagem, que segura a fila até o dono agir).
      if (s.status === "pausado_limite" || s.status === "em_espera" || s.filaAtual.includes(texto)) return;
      acabou = true;
      s.off("registro", aoRegistro);
      s.off("mudou", aoMudar);
      passo.arquivos = arquivos;
      avaliar(p, prop, passo, s, final || s.ultimoResumo);
    };
    // O "pronto" sai com o turno ainda fechando (ocupado): confere depois que a Sessao termina o ciclo.
    const aoMudar = () => setImmediate(conferir);
    s.on("registro", aoRegistro);
    s.on("mudou", aoMudar);
    void s.enviar(texto, "coordenador");
    conferir();
  }

  /**
   * Fim de uma tarefa de código. Sem gastar IA: o relato da própria IA e o estado dela dizem o que fazer.
   * Erro: pede de novo uma vez; depois passa para outra IA do projeto; sem saída, para e chama o dono.
   * Relato com algo faltando: pede para terminar uma vez; depois para e chama o dono. Parado à mão: respeita.
   */
  function avaliar(p: ProjetoSessoes, prop: Proposta, passo: Passo, s: Sessao, final: string) {
    const id = p.projeto.id;
    const ia = s.provedor;
    const nome = NOME_PROVEDOR[ia];
    const titulo = tituloDe(id, passo);
    const tentativas = passo.tentativas ?? 0;
    const refazer = (outra: Sessao, extra: string, aviso: string) => {
      passo.tentativas = tentativas + 1;
      ocupados.get(id)?.delete(ia);
      ocupados.get(id)?.add(outra.provedor);
      if (outra !== s) {
        try {
          editarTarefa(id, passo.tarefa, { provedor: outra.provedor });
        } catch {
          // apagada à mão
        }
        avisarPlano(id);
      }
      falar(p, aviso);
      // Depois do turno fechar: dentro dele a sessão ainda está ocupada e, com erro, seguraria a fila.
      setTimeout(() => despacharCodigo(p, prop, passo, outra, extra), 0);
    };
    if (s.status === "parado") return concluir(p, prop, passo, ia, "bloqueado", "Você parou a IA.");
    if (s.status === "erro") {
      const erro = curto((s.atividade || "erro sem detalhe").replace(/[.\s]+$/, ""), 300); // sem ponto: vai no meio da frase
      if (tentativas < 1) return refazer(s, `A tentativa anterior parou com este erro: ${erro}. Descubra a causa, corrija e termine.\n\n`, `O ${nome} parou com erro em "${titulo}". Pedi para ele tentar de novo.`);
      const outra = p.agentes.find((x) => x !== s && !passo.tentou?.includes(x.provedor) && x.status !== "pausado_limite" && x.status !== "erro" && !ocupados.get(id)?.has(x.provedor));
      if (outra && tentativas < 2)
        return refazer(outra, `O ${nome} tentou esta tarefa e parou com este erro: ${erro}. Veja o que ele deixou feito e termine.\n\n`, `O ${nome} não conseguiu "${titulo}". Passei para o ${NOME_PROVEDOR[outra.provedor]}.`);
      avisarDono(p, `"${titulo}" travou: ${erro}. Preciso de você para seguir.`);
      return concluir(p, prop, passo, ia, "bloqueado", erro);
    }
    const relato = lerRelato(final);
    passo.resultado = curto(`${nome}: ${relato?.feito ?? primeiraFrase(final) ?? titulo}`, 320);
    try {
      editarTarefa(id, passo.tarefa, { resultado: passo.resultado });
    } catch {
      // apagada à mão
    }
    if (relato?.falta) {
      if (tentativas < 1) return refazer(s, `Na tentativa anterior ficou faltando: ${relato.falta}. Termine isso.\n\n`, `O ${nome} disse que faltou ${relato.falta}. Pedi para terminar.`);
      avisarDono(p, `"${titulo}" ficou pela metade: ${relato.falta}. Preciso de você para decidir.`);
      return concluir(p, prop, passo, ia, "bloqueado", `Faltou: ${relato.falta}`);
    }
    concluir(p, prop, passo, ia, "feito");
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
      const extra = passo.extra;
      delete passo.extra;
      if (passo.tipo === "codigo") despacharCodigo(p, prop, passo, s!, extra);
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
    const feitos = prop.passos.map((x) => x.resultado).filter(Boolean);
    if (!bloqueadas.length && !presas)
      return avisarDono(p, `${feitas === 1 ? "Pronto, a tarefa foi feita." : `Pronto, as ${feitas} tarefas foram feitas.`}${feitos.length ? `\n${feitos.map((x) => `- ${x}`).join("\n")}` : ""}`);
    const motivos = bloqueadas.map((t) => `${t.titulo}: ${t.motivo ?? "bloqueada"}`).join("\n");
    avisarDono(p, `Parei com ${feitas} de ${tarefas.length} feitas. Preciso de você.\n${motivos}${presas ? `\n${presas === 1 ? "1 tarefa espera" : `${presas} tarefas esperam`} a bloqueada.` : ""}`);
  }

  /** Começar: o dono aprovou o plano proposto. Lança se não há plano esperando. */
  function comecar(id: string): void {
    const n = novo(id);
    if (n) return n.comecar(id);
    const p = projeto(id);
    const prop = salvo.propostas[id];
    if (!prop || prop.rodando) throw new Error("Nenhum plano esperando o seu ok.");
    prop.rodando = true;
    gravar();
    falar(p, "Começando.");
    avancar(p, prop);
  }

  /**
   * O dono pediu para resolver tarefas travadas, paradas no meio ou por fazer: cada uma volta para a IA dela com o que
   * já foi feito e o que travou. Entram no plano que está andando, ou num novo, só delas. Devolve quantas saíram.
   */
  function resolver(id: string, ids: string[]): number {
    const n = novo(id);
    if (n) return n.resolver(id, ids);
    const p = projeto(id);
    let prop = salvo.propostas[id];
    const tarefas = listarTarefas(id).filter((t) => ids.includes(t.id) && t.estado !== "feito");
    if (!tarefas.length) throw new Error("Nada para resolver: as tarefas já estão prontas.");
    if (prop && !prop.rodando && tarefas.some((t) => !prop!.passos.some((s) => s.tarefa === t.id)))
      throw new Error("Há um plano esperando o seu ok. Comece ou ajuste esse plano antes.");
    prop ??= salvo.propostas[id] = { pedido: tarefas[0].pedido ?? tarefas[0].titulo, passos: [] };
    const emUso = ocupados.get(id);
    const saem = tarefas.filter((t) => {
      const passo = prop!.passos.find((s) => s.tarefa === t.id);
      return !(passo && prop!.rodando && t.estado === "fazendo" && t.provedor && emUso?.has(t.provedor)); // já está com a IA agora
    });
    for (const t of saem) {
      const contexto = [
        t.resultado && `O que já foi feito: ${t.resultado}`,
        t.motivo && `Da última vez parou assim: ${t.motivo}`,
        `Termine o que falta. Se depender de uma decisão do dono, decida pelo mais seguro e diga o que escolheu.`,
      ]
        .filter(Boolean)
        .join("\n");
      let passo = prop.passos.find((s) => s.tarefa === t.id);
      if (!passo) prop.passos.push((passo = { tarefa: t.id, tipo: "codigo", instrucao: t.instrucao ?? t.titulo, depende: [] }));
      passo.depende = []; // o dono mandou fazer agora
      passo.tentativas = 0;
      passo.extra = `O dono pediu para resolver esta tarefa.\n${contexto}\n\n`;
      editarTarefa(id, t.id, { estado: "falta", motivo: null, provedor: t.provedor ?? iaDoTipo(p, "codigo") });
    }
    prop.rodando = true;
    gravar();
    if (saem.length) falar(p, saem.length === 1 ? `Mandei resolver "${saem[0].titulo}".` : `Mandei resolver ${saem.length} pendências.`);
    avancar(p, prop);
    return saem.length;
  }

  /**
   * Mensagem sem menção. Com plano esperando: ok começa, outro texto ajusta. Sem plano: pedido novo.
   * Sem chave do DeepSeek (nem da Fusai, a reserva), vai direto para a IA principal, como antes.
   */
  async function receber(id: string, texto: string): Promise<void> {
    const p = projeto(id);
    const n = novo(id);
    if (n) {
      // Proposta antiga esperando o ok: sai daqui; as tarefas abertas dela o orquestrador novo arquiva.
      if (salvo.propostas[id] && !salvo.propostas[id].rodando) {
        delete salvo.propostas[id];
        gravar();
      }
      return n.receber(id, texto);
    }
    const prop = salvo.propostas[id];
    if (prop?.rodando) return void p.principal.enviar(texto); // plano em andamento: conversa direto com a principal
    if (!d.pensar()) {
      falar(p, SEM_CHAVE_COORDENADOR);
      return void p.principal.enviar(texto);
    }
    p.principal.registrar("voce", texto, { autor: "voce", para: "coordenador" });
    if (prop && ehOk(texto)) return comecar(id);
    const antes = duvidas.get(id);
    duvidas.delete(id);
    await propor(p, prop ? prop.pedido : antes ? `${antes}\nResposta do dono à pergunta do coordenador: ${texto}` : texto, prop ? texto : undefined);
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
    d.novo?.esquecer(id);
    delete salvo.propostas[id];
    delete salvo.resumos[id];
    ocupados.delete(id);
    gravar();
  }

  return { receber, comecar, resolver, estadoPlano, abrir, esquecer };
}

export type Coordenador = ReturnType<typeof criarCoordenador>;
