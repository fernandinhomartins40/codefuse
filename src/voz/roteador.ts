// RF-18: decide para qual PROJETO vai a fala. Nunca escolhe conta: o projeto já tem a sua.
import type { query as queryDoSdk } from "@anthropic-ai/claude-agent-sdk";
import type { IntencaoVoz, Status } from "../tipos.js";

export interface ProjetoRoteavel {
  id: string;
  nome: string;
  status: Status;
}

export interface Contexto {
  projetos: ProjetoRoteavel[];
  aberto?: string; // projeto que o usuário abriu no painel
}

export interface Roteado {
  intencao: IntencaoVoz;
  origem: "regra" | "haiku";
}

/** Minúsculas, sem acento, espaços simples. */
export const normalizar = (t: string) =>
  t.normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase().replace(/\s+/g, " ").trim();

const PALAVRAS_FRACAS = new Set(["app", "de", "do", "da", "dos", "das", "e", "o", "a", "os", "as", "projeto", "site"]);
const PREPOSICAO = /^(?:no|na|nos|nas|em|pro|pra|para o|para a|para|ao|a|o)\s+/;

// Comandos curtos que valem sozinhos (depois do prefixo do projeto, se houver).
const CONTROLE: [RegExp, IntencaoVoz["tipo"]][] = [
  [/^(?:permit[ei]r?|pode|aprov[ae]r?|sim|autoriz[ae]r?)$/, "permitir"],
  [/^(?:neg[ae]r?|nao pode|nao|recus[ae]r?)$/, "negar"],
  [/^(?:par[ae]r?|interromp[ae]r?|cancel[ae]r?)$/, "parar"],
  [/^(?:status|como (?:esta|estao)(?: tudo| os projetos)?|resumo)$/, "status"],
  [/^(?:proximo|pular|seguinte)$/, "proximo"],
];

/** Apelidos de cada projeto: id, nome e palavras fortes do nome que só ele usa. */
function apelidos(projetos: ProjetoRoteavel[]): [string, string][] {
  const lista: [string, string][] = [];
  const contagem = new Map<string, number>();
  const palavras = projetos.map((p) => [...new Set(normalizar(p.nome).split(" ").filter((w) => w.length >= 3 && !PALAVRAS_FRACAS.has(w)))]);
  for (const ws of palavras) for (const w of ws) contagem.set(w, (contagem.get(w) ?? 0) + 1);
  projetos.forEach((p, i) => {
    lista.push([normalizar(p.id), p.id], [normalizar(p.nome), p.id]);
    for (const w of palavras[i]) if (contagem.get(w) === 1) lista.push([w, p.id]);
  });
  return lista.sort((a, b) => b[0].length - a[0].length); // o mais longo vence: "loja virtual" antes de "loja"
}

/** Procura o nome de um projeto no início do texto. Devolve o projeto e o resto, com a pontuação original. */
export function prefixoDeProjeto(texto: string, projetos: ProjetoRoteavel[]): { projetoId: string; resto: string } | null {
  // Normalizar sem acento mantém o comprimento quando o texto vem em NFC, então os índices batem com o original.
  const original = texto.normalize("NFC").trim();
  const base = original.toLowerCase().normalize("NFD").replace(/[̀-ͯ]/g, "");
  if (base.length !== original.length) return null; // texto em forma estranha: deixa para o Haiku
  const prep = base.match(PREPOSICAO)?.[0] ?? "";
  for (const [apelido, projetoId] of apelidos(projetos)) {
    for (const inicio of prep ? [prep.length, 0] : [0]) {
      if (!base.startsWith(apelido, inicio)) continue;
      const depois = base.slice(inicio + apelido.length);
      // Separador obrigatório: pontuação, ou espaço quando veio com preposição ("no financeiro roda os testes").
      const sep = depois.match(/^\s*[,:;.\-–—]\s*/)?.[0] ?? (depois === "" ? "" : inicio > 0 ? (depois.match(/^\s+/)?.[0] ?? null) : null);
      if (sep === null) continue;
      return { projetoId, resto: original.slice(inicio + apelido.length + sep.length).trim() };
    }
  }
  return null;
}

function controle(texto: string): IntencaoVoz["tipo"] | null {
  const t = normalizar(texto).replace(/[.,!?;:]+/g, "").trim();
  return CONTROLE.find(([re]) => re.test(t))?.[1] ?? null;
}

function intencaoDeControle(tipo: IntencaoVoz["tipo"], projetoId?: string): IntencaoVoz {
  if (tipo === "permitir" || tipo === "negar" || tipo === "parar") return { tipo, projetoId };
  return { tipo: tipo as "status" | "proximo" };
}

export function perguntaDeProjeto(projetos: ProjetoRoteavel[]): string {
  const nomes = projetos.map((p) => p.nome);
  if (nomes.length >= 2 && nomes.length <= 3) return `Para qual projeto: ${nomes.slice(0, -1).join(", ")} ou ${nomes.at(-1)}?`;
  return "Para qual projeto? Diga o nome.";
}

/**
 * Regra local determinística (instantânea). null = não resolveu, tenta o Haiku.
 * pendente: texto da fala anterior que gerou a pergunta "Para qual projeto?".
 */
export function regraLocal(texto: string, ctx: Contexto, pendente?: string): IntencaoVoz | null {
  if (!normalizar(texto)) return { tipo: "nada" };
  const prefixo = prefixoDeProjeto(texto, ctx.projetos);
  if (pendente !== undefined) {
    // Resposta à pergunta: "o da loja" vale para a fala anterior; "financeiro, outra coisa" vale por si.
    if (prefixo?.resto && !controle(prefixo.resto)) return { tipo: "mensagem", projetoId: prefixo.projetoId, texto: prefixo.resto };
    const citados = projetosCitados(texto, ctx.projetos);
    if (citados.length === 1) return { tipo: "mensagem", projetoId: citados[0], texto: pendente };
    const c = controle(texto);
    if (c === "parar" || c === "negar") return { tipo: "nada" }; // "cancela", "não": desiste da pergunta
  }
  if (prefixo) {
    if (!prefixo.resto) return { tipo: "nada" };
    const c = controle(prefixo.resto);
    return c ? intencaoDeControle(c, prefixo.projetoId) : { tipo: "mensagem", projetoId: prefixo.projetoId, texto: prefixo.resto };
  }
  const c = controle(texto);
  if (c) return intencaoDeControle(c);
  if (ctx.projetos.length === 1 && !vocativoDesconhecido(texto)) return { tipo: "mensagem", projetoId: ctx.projetos[0].id, texto: texto.trim() };
  return null;
}

/**
 * "financeiro, apaga a pasta" com um projeto só: a fala abre com um nome que não é do projeto (o apelido já teria
 * casado no prefixo), então não vai direto para ele; o Haiku, o projeto aberto ou a pergunta decidem.
 * shortcut: qualquer palavra única antes de vírgula ou dois-pontos conta ("Olha, roda os testes", "No backend: ..."),
 * e um nome no meio da frase não conta; trocar por uma lista de nomes conhecidos se a pergunta incomodar.
 */
const vocativoDesconhecido = (texto: string) => /^[\p{L}\d-]+\s*[,:]/u.test(normalizar(texto).replace(PREPOSICAO, ""));

/** Pedido de permissão que a voz pode responder. Sem projeto citado, só quando há exatamente um pendente no total. */
export function pedidoDaVoz<P extends { id: string; permissoes: { id: string }[] }>(
  projetos: P[],
  projetoId?: string,
): { projeto: P; pedidoId: string } | "nenhum" | "varios" {
  if (projetoId) {
    const p = projetos.find((x) => x.id === projetoId && x.permissoes.length);
    return p ? { projeto: p, pedidoId: p.permissoes[0].id } : "nenhum";
  }
  const comPedido = projetos.filter((p) => p.permissoes.length);
  const total = comPedido.reduce((n, p) => n + p.permissoes.length, 0);
  if (total === 0) return "nenhum";
  if (total > 1) return "varios"; // "sim" solto não escolhe entre pedidos (R1-02)
  return { projeto: comPedido[0], pedidoId: comPedido[0].permissoes[0].id };
}

/** Projetos cujo apelido aparece como palavra inteira em qualquer lugar do texto. */
function projetosCitados(texto: string, projetos: ProjetoRoteavel[]): string[] {
  const t = ` ${normalizar(texto).replace(/[^a-z0-9 ]+/g, " ")} `;
  return [...new Set(apelidos(projetos).filter(([a]) => t.includes(` ${a} `)).map(([, id]) => id))];
}

/** Regra quando o Haiku não resolve: vai para o projeto aberto; sem projeto aberto, pergunta. */
function fallback(texto: string, ctx: Contexto): IntencaoVoz {
  if (ctx.aberto && ctx.projetos.some((p) => p.id === ctx.aberto)) return { tipo: "mensagem", projetoId: ctx.aberto, texto: texto.trim() };
  return { tipo: "pergunta", pergunta: perguntaDeProjeto(ctx.projetos) };
}

const ESQUEMA = {
  type: "object",
  properties: {
    intencao: { type: "string", enum: ["mensagem", "permitir", "negar", "parar", "status", "proximo", "ambiguo"] },
    projetoId: { type: ["string", "null"] },
    texto: { type: "string" },
  },
  required: ["intencao", "projetoId", "texto"],
  additionalProperties: false,
};

const INSTRUCOES = `Você roteia comandos falados em português para projetos de programação.
Responda só com o JSON pedido.
- intencao "mensagem": instrução para um projeto. projetoId = id do projeto citado; texto = a instrução sem o nome do projeto.
- "permitir", "negar", "parar": aprovar, recusar ou interromper. projetoId se o projeto foi citado, senão null.
- "status": perguntar como estão os projetos. "proximo": pular para o próximo aviso.
- "ambiguo": não dá para saber o projeto com segurança. Nunca chute.
O projeto aberto só vale quando a fala claramente se refere a ele ("aqui", "neste").`;

export interface DependenciasRoteador {
  query?: typeof queryDoSdk; // injetável para teste
  ambiente?: () => Record<string, string> | undefined; // ambiente limpo do perfil fixo do roteador; undefined = sem Haiku
  limiteMs?: number;
}

async function perguntarAoHaiku(texto: string, ctx: Contexto, deps: DependenciasRoteador): Promise<IntencaoVoz | null> {
  const env = deps.ambiente?.();
  if (!deps.query || !env) return null;
  const abort = new AbortController();
  const timer = setTimeout(() => abort.abort(), deps.limiteMs ?? 8000);
  try {
    const prompt = JSON.stringify({ projetos: ctx.projetos, aberto: ctx.aberto ?? null, fala: texto });
    const conversa = deps.query({
      prompt,
      options: {
        model: "haiku",
        tools: [], // sem ferramentas
        maxTurns: 2, // a saída estruturada usa um turno próprio
        outputFormat: { type: "json_schema", schema: ESQUEMA },
        systemPrompt: INSTRUCOES,
        settingSources: [],
        persistSession: false,
        env,
        abortController: abort,
        pathToClaudeCodeExecutable: process.env.CLAUDE_EXECUTAVEL || undefined,
      },
    });
    for await (const msg of conversa) {
      if (msg.type !== "result") continue;
      const r = (msg.subtype === "success" ? msg.structured_output : undefined) as { intencao?: string; projetoId?: string | null; texto?: string } | undefined;
      if (!r || typeof r.intencao !== "string") return null;
      const projetoId = ctx.projetos.some((p) => p.id === r.projetoId) ? (r.projetoId as string) : undefined;
      if (r.intencao === "ambiguo") return { tipo: "pergunta", pergunta: perguntaDeProjeto(ctx.projetos) };
      if (r.intencao === "mensagem") {
        const t = typeof r.texto === "string" && r.texto.trim() ? r.texto.trim() : texto.trim();
        return projetoId ? { tipo: "mensagem", projetoId, texto: t } : null;
      }
      if (["permitir", "negar", "parar", "status", "proximo"].includes(r.intencao)) return intencaoDeControle(r.intencao as IntencaoVoz["tipo"], projetoId);
      return null;
    }
    return null;
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

/** Roteador com memória da última pergunta: a fala seguinte é tratada como resposta. */
export function criarRoteador(deps: DependenciasRoteador = {}) {
  let pendente: { texto: string; ate: number } | undefined;

  async function rotear(texto: string, ctx: Contexto): Promise<Roteado> {
    const anterior = pendente && pendente.ate > Date.now() ? pendente.texto : undefined;
    pendente = undefined;
    let origem: Roteado["origem"] = "regra";
    let intencao = regraLocal(texto, ctx, anterior);
    if (!intencao) {
      // Resposta que não cita projeto vira comando novo.
      const haiku = await perguntarAoHaiku(texto, ctx, deps);
      if (haiku) origem = "haiku";
      intencao = haiku ?? fallback(texto, ctx);
    }
    if (intencao.tipo === "pergunta") pendente = { texto, ate: Date.now() + 60_000 };
    return { intencao, origem };
  }

  return { rotear, temPergunta: () => !!pendente && pendente.ate > Date.now() };
}
