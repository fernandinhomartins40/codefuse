// Mapa do projeto (contrato em contratos.ts): .fuseco/mapa.md, escrito pelo Claude uma vez e depois atualizado só no que
// mudou, para nenhuma IA reler o projeto inteiro a cada pedido. A sessão do Claude é SÓ DE LEITURA: só Read, Grep e Glob
// existem para ela (tools), e qualquer outra coisa é negada sem perguntar (dontAsk e pedirPermissao que sempre nega).
import { execFile } from "node:child_process";
import { appendFileSync, existsSync, mkdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { promisify } from "node:util";
import { query as queryDoSdk, type SDKMessage } from "@anthropic-ai/claude-agent-sdk";
import { carregarPerfis, gravarAtomico, lerConfig, type Projeto } from "../config.js";
import { criarMotorClaude } from "../motores/claude.js";
import type { ContaMotor } from "../motores/contrato.js";
import type { Mapa, MapaProjeto, ProjetoAlvo } from "./contratos.js";

const git = promisify(execFile);
export const FERRAMENTAS_LEITURA = ["Read", "Grep", "Glob"];
const SECOES = ["Visão", "Áreas", "Fluxos principais", "Comandos", "Regras e convenções", "Áreas sensíveis", "Onde mexer com cuidado"];
const LIMITE_MS = 15 * 60_000;
const PARTE_GRANDE = 0.4; // mudou mais que isso dos arquivos: regenera em vez de remendar
const MAX_LINHAS_DIFF = 200;

/** Parte fixa primeiro (igual em todo pedido, entra no cache do modelo). */
export const PEDIDO_GERAR = `Escreva o MAPA deste projeto para outras IAs usarem em vez de reler o projeto a cada pedido.
Você só pode ler (Read, Grep, Glob); não altere nenhum arquivo. Leia CLAUDE.md, AGENTS.md e README se existirem e NÃO repita o que eles já dizem: aponte "ver CLAUDE.md" quando for o caso.
Responda SÓ com o mapa em Markdown, começando pela linha "# Mapa do projeto", com exatamente estas seções, nesta ordem:
## Visão — até 5 linhas: o que é, para quem, stack principal.
## Áreas — uma linha por pasta: \`pasta/\` → responsabilidade (arquivos-chave entre parênteses).
## Fluxos principais — 2 a 6 fluxos; cada um com um título curto e um bloco \`\`\`mermaid com flowchart LR, nós com nomes reais de arquivos ou funções.
## Comandos — instalar, lint, tipos, testes, build, rodar: exatamente como rodam neste projeto (package.json, scripts, CI). Escreva "sem testes" se não houver testes e "não há" para o que faltar.
## Regras e convenções — regras concretas que um código novo precisa seguir, cada uma com um arquivo de exemplo.
## Áreas sensíveis — pagamento, login, dados pessoais, deploy, migrações: onde ficam (caminhos) e o risco; "nenhuma" se não houver.
## Onde mexer com cuidado — arquivos centrais ou frágeis e por quê.
Seja concreto: caminhos, nomes de funções, comandos reais. Nada genérico como "boas práticas" ou "código limpo". Português do Brasil. No máximo 150 linhas.`;

export const PEDIDO_ATUALIZAR = `Atualize o MAPA deste projeto. Abaixo vêm o mapa atual e a lista de mudanças desde o commit em que ele foi escrito.
Você só pode ler (Read, Grep, Glob); não altere nenhum arquivo. Leia só os arquivos mudados que precisar.
Devolva o mapa INTEIRO, com as mesmas seções e na mesma ordem, começando pela linha "# Mapa do projeto". Mude só as seções afetadas pelas mudanças; copie as outras exatamente como estão. Responda só com o mapa: nada antes nem depois dele, sem comentário sobre o que mudou e sem o comentário de cabeçalho. Português do Brasil.`;

type Custo = NonNullable<MapaProjeto["custo"]>;

export interface DepsMapa {
  /** Conta do agente Claude do projeto (escolhida pelo dono). Sem ela, não gera. */
  contaDe(projetoId: string): ContaMotor | undefined;
  consultar?: typeof queryDoSdk; // injetável para os testes
}

const arquivoMapa = (pasta: string) => join(pasta, ".fuseco", "mapa.md");
const cabecalho = (commit: string, em: number) => `<!-- fuseco-mapa commit: ${commit} | gerado: ${new Date(em).toISOString()} -->`;

async function rodarGit(pasta: string, ...args: string[]): Promise<string | undefined> {
  try {
    return (await git("git", args, { cwd: pasta, windowsHide: true, maxBuffer: 32 * 1024 * 1024 })).stdout;
  } catch {
    return undefined;
  }
}

/** O mapa vem como resposta final: do "# Mapa do projeto" em diante, sem cabeçalho nem cerca de código em volta. */
export function extrairMapa(resposta: string): string | undefined {
  const i = resposta.indexOf("# Mapa do projeto");
  if (i < 0) return undefined;
  let texto = resposta.slice(i).replace(/^<!-- fuseco-mapa.*-->\r?\n?/gm, "").trim();
  if ((texto.match(/^```/gm)?.length ?? 0) % 2 === 1) texto = texto.replace(/\n```\s*$/, "").trim(); // cerca ```markdown aberta antes do título
  return SECOES.every((s) => texto.includes(`## ${s}`)) ? texto : undefined;
}

/** Mesmo .fuseco/ do plano (coordenador): fora do git do dono só pela exclusão local. */
function gravar(pasta: string, texto: string, commit: string, em: number) {
  gravarAtomico(arquivoMapa(pasta), `${cabecalho(commit, em)}\n${texto}\n`);
  excluirFuseco(pasta);
}

/**
 * Põe ".fuseco/" na exclusão local do repositório que contém a pasta (sobe até achar o .git: projeto em subpasta
 * também). Sem a barra no começo, o padrão vale em qualquer nível. Pasta que é cópia (.git é arquivo) fica como está.
 */
export function excluirFuseco(pasta: string) {
  for (let dir = resolve(pasta); ; dir = dirname(dir)) {
    const g = join(dir, ".git");
    if (existsSync(g)) {
      if (!statSync(g).isDirectory()) return;
      const exclui = join(g, "info", "exclude");
      if (existsSync(exclui) && readFileSync(exclui, "utf8").includes(".fuseco/")) return;
      mkdirSync(join(g, "info"), { recursive: true });
      return appendFileSync(exclui, "\n.fuseco/\n");
    }
    if (dirname(dir) === dir) return;
  }
}

function lerMapa(projeto: ProjetoAlvo): MapaProjeto | undefined {
  const arq = arquivoMapa(projeto.pasta);
  if (!existsSync(arq)) return undefined;
  const bruto = readFileSync(arq, "utf8");
  const m = /^<!-- fuseco-mapa commit: (\w*) \| gerado: (\S+) -->\r?\n/.exec(bruto);
  if (!m) return { texto: bruto.trim(), geradoEm: statSync(arq).mtimeMs };
  return { texto: bruto.slice(m[0].length).trim(), commit: m[1] || undefined, geradoEm: Date.parse(m[2]) || statSync(arq).mtimeMs };
}

// Um mapa por pasta de cada vez, para todas as instâncias: dois cliques não pagam duas gerações.
const andando = new Map<string, Promise<MapaProjeto | undefined>>();
function umPorVez(pasta: string, fazer: () => Promise<MapaProjeto | undefined>) {
  const ja = andando.get(pasta);
  if (ja) return ja;
  const p = fazer().finally(() => andando.delete(pasta));
  andando.set(pasta, p);
  return p;
}

export function criarMapa(d: DepsMapa): Mapa {
  const consultar = d.consultar ?? queryDoSdk;

  /** Um turno do Claude só de leitura, na conta do projeto; devolve o mapa da resposta final e o gasto que o SDK informou. */
  async function perguntar(projeto: ProjetoAlvo, texto: string): Promise<{ texto: string; custo: Custo } | undefined> {
    const conta = d.contaDe(projeto.id);
    if (!conta) return void console.error(`[mapa] ${projeto.id}: sem conta Claude no projeto.`);
    const custo: Custo = { tokens: 0, usd: 0 };
    // O motor monta env da conta, idioma e eventos; aqui só se trocam as permissões e se lê o gasto do resultado.
    const soLeitura = ((args: Parameters<typeof queryDoSdk>[0]) => {
      const q = consultar({
        ...args,
        options: { ...args.options, tools: FERRAMENTAS_LEITURA, allowedTools: FERRAMENTAS_LEITURA, permissionMode: "dontAsk", mcpServers: undefined },
      });
      return (async function* () {
        for await (const msg of q as AsyncIterable<SDKMessage>) {
          if (msg.type === "result") {
            const u = msg.usage;
            custo.usd += msg.total_cost_usd ?? 0;
            custo.tokens += (u?.input_tokens ?? 0) + (u?.output_tokens ?? 0) + (u?.cache_creation_input_tokens ?? 0) + (u?.cache_read_input_tokens ?? 0);
          }
          yield msg;
        }
      })();
    }) as unknown as typeof queryDoSdk;
    const r = await criarMotorClaude(soLeitura).executarTurno({
      texto,
      pasta: projeto.pasta,
      conta,
      sinal: AbortSignal.timeout(LIMITE_MS),
      eventos: {
        sessao: () => {},
        texto: () => {},
        ferramenta: () => {},
        limite: () => {},
        pedirPermissao: async () => ({ permitir: false }), // nada além da leitura, e ninguém para perguntar
      },
    });
    const mapa = r.ok && r.resumo ? extrairMapa(r.resumo) : undefined;
    if (!mapa) return void console.error(`[mapa] ${projeto.id}: ${r.erro ?? "resposta sem as seções do mapa."} (gasto US$ ${custo.usd.toFixed(4)})`);
    return { texto: mapa, custo };
  }

  async function gerar(projeto: ProjetoAlvo, commit?: string): Promise<MapaProjeto | undefined> {
    commit ??= (await rodarGit(projeto.pasta, "rev-parse", "HEAD"))?.trim();
    if (!commit) return undefined; // sem git ou sem commit: não haveria como saber depois o que mudou
    const r = await perguntar(projeto, PEDIDO_GERAR);
    if (!r) return undefined;
    const geradoEm = Date.now();
    gravar(projeto.pasta, r.texto, commit, geradoEm);
    return { texto: r.texto, commit, geradoEm, custo: r.custo };
  }

  async function atualizar(projeto: ProjetoAlvo): Promise<MapaProjeto | undefined> {
    const atual = lerMapa(projeto);
    const commit = (await rodarGit(projeto.pasta, "rev-parse", "HEAD"))?.trim();
    if (!commit) return atual;
    if (!atual?.commit) return gerar(projeto, commit);
    if (atual.commit === commit) return atual; // nada mudou: sem IA
    const nomes = await rodarGit(projeto.pasta, "diff", "--name-status", atual.commit, commit);
    const mudados = nomes?.split("\n").filter(Boolean) ?? [];
    const total = (await rodarGit(projeto.pasta, "ls-files"))?.split("\n").filter(Boolean).length ?? 0;
    // Commit do mapa sumiu (rebase) ou mudou demais: remendar sairia mais caro e pior que refazer.
    if (nomes === undefined || mudados.length > Math.max(total, 1) * PARTE_GRANDE) return gerar(projeto, commit);
    const stat = (await rodarGit(projeto.pasta, "diff", "--stat=120", atual.commit, commit)) ?? "";
    const corta = (linhas: string[]) => (linhas.length > MAX_LINHAS_DIFF ? [...linhas.slice(0, MAX_LINHAS_DIFF), `... e mais ${linhas.length - MAX_LINHAS_DIFF}`] : linhas).join("\n");
    const variavel =
      `\n\nMAPA ATUAL (commit ${atual.commit}):\n${atual.texto}` +
      `\n\nMUDANÇAS de ${atual.commit.slice(0, 8)} até ${commit.slice(0, 8)} (git diff --stat):\n${corta(stat.split("\n").filter(Boolean))}` +
      `\n\nARQUIVOS (git diff --name-status):\n${corta(mudados)}`;
    const r = await perguntar(projeto, PEDIDO_ATUALIZAR + variavel);
    if (!r) return undefined;
    const geradoEm = Date.now();
    gravar(projeto.pasta, r.texto, commit, geradoEm);
    return { texto: r.texto, commit, geradoEm, custo: r.custo };
  }

  return {
    gerar: (p) => umPorVez(p.pasta, () => gerar(p)),
    atualizar: (p) => umPorVez(p.pasta, () => atualizar(p)),
    ler: lerMapa,
  };
}

/** Conta pela config salva: a do agente Claude do projeto. */
function contaPelaConfig(projetoId: string): ContaMotor | undefined {
  const perfil = lerConfig<Projeto>("projetos.json").find((p) => p.id === projetoId)?.agentes.find((a) => a.provedor === "claude")?.perfil;
  const conta = perfil ? carregarPerfis().find((p) => p.id === perfil && p.provedor === "claude") : undefined;
  return conta && { id: conta.id, pasta: conta.pasta };
}

export const mapa: Mapa = criarMapa({ contaDe: contaPelaConfig });
