// Um passo de trabalho igual para as três IAs: cada uma nomeia e descreve as suas ferramentas de um jeito
// (Edit, apply_patch, "Editing file"), e a tela mostra "Editou Inicio.tsx +4 −1" para todas.
import { NOME_MCP } from "./motores/contrato.js";
import type { PassoTrabalho } from "./tipos.js";

const MAX_TRECHO = 1600; // letras guardadas por passo: o bastante para conferir, sem inchar a linha do tempo
const MAX_LINHAS = 40;

const texto = (v: unknown) => (typeof v === "string" ? v : "");
const linhas = (t: string) => (t === "" ? [] : t.replace(/\n$/, "").split("\n"));
function cortar(ls: string[]): string {
  const t = ls.slice(0, MAX_LINHAS).join("\n");
  const cabe = t.length > MAX_TRECHO ? t.slice(0, MAX_TRECHO) : t;
  return cabe.length < t.length || ls.length > MAX_LINHAS ? `${cabe}\n…` : cabe;
}

/** O que mudou entre dois textos, só o miolo diferente: linhas "-" e "+". */
export function mudanca(antes: string, depois: string): Pick<PassoTrabalho, "mais" | "menos" | "trecho"> {
  const a = linhas(antes);
  const b = linhas(depois);
  let ini = 0;
  while (ini < a.length && ini < b.length && a[ini] === b[ini]) ini++;
  let fim = 0;
  while (fim < a.length - ini && fim < b.length - ini && a[a.length - 1 - fim] === b[b.length - 1 - fim]) fim++;
  const saiu = a.slice(ini, a.length - fim);
  const entrou = b.slice(ini, b.length - fim);
  return { mais: entrou.length, menos: saiu.length, trecho: cortar([...saiu.map((l) => `-${l}`), ...entrou.map((l) => `+${l}`)]) };
}

/** Diff unificado do Codex: conta as linhas e tira os cabeçalhos. Arquivo novo vem só com o conteúdo, sem sinais. */
function doDiff(diff: string, novo: boolean): Pick<PassoTrabalho, "mais" | "menos" | "trecho"> {
  if (novo && !/^@@/m.test(diff)) return mudanca("", diff);
  const ls = linhas(diff).filter((l) => !/^(?:---|\+\+\+|@@|diff |index )/.test(l));
  return { mais: ls.filter((l) => l[0] === "+").length, menos: ls.filter((l) => l[0] === "-").length, trecho: cortar(ls.filter((l) => l[0] === "+" || l[0] === "-")) };
}

const soma = (ms: Pick<PassoTrabalho, "mais" | "menos" | "trecho">[]) => ({
  mais: ms.reduce((n, m) => n + (m.mais ?? 0), 0),
  menos: ms.reduce((n, m) => n + (m.menos ?? 0), 0),
  trecho: cortar(linhas(ms.map((m) => m.trecho).filter(Boolean).join("\n"))),
});

/** O Codex roda tudo por um PowerShell ("powershell.exe" -Command 'npm test'): mostra só o comando. */
const semCasca = (c: string) => c.match(/(?:powershell|pwsh|bash|cmd)(?:\.exe)?["']?\s+(?:-\w+\s+)*(?:-Command|-lc|-c|\/c)\s+(["']?)([\s\S]+)\1\s*$/i)?.[2] ?? c;

type Parte = Pick<PassoTrabalho, "acao" | "alvo"> & Partial<PassoTrabalho>;

/** Nome e entrada da ferramenta, como o motor mandou, viram um passo. */
export function lerPasso(nome: string, entrada: unknown): Parte {
  const e = (entrada && typeof entrada === "object" ? entrada : {}) as Record<string, any>;
  const arquivo = texto(e.file_path ?? e.notebook_path ?? e.TargetFile ?? e.AbsolutePath ?? e.path ?? e.locations?.[0]?.path) || undefined;
  const comando = texto(e.command ?? e.comando ?? e.CommandLine ?? e.cmd);
  const mcp = nome.replace(/^mcp__|^.*?\./, "").replace(`${NOME_MCP}__`, "");

  // Antigravity: o título é livre, mas o tipo (kind) e o diff vêm prontos.
  const diffs = Array.isArray(e.diffs) ? (e.diffs as { path?: string; oldText?: string; newText?: string }[]) : [];
  if (diffs.length) return { acao: diffs.every((d) => !d.oldText) ? "criar" : "editar", alvo: diffs[0].path ?? arquivo, ...soma(diffs.map((d) => mudanca(d.oldText ?? "", d.newText ?? ""))) };

  switch (nome) {
    case "Read":
    case "NotebookRead":
      return { acao: "ler", alvo: arquivo };
    case "Edit":
      return { acao: "editar", alvo: arquivo, ...mudanca(texto(e.old_string), texto(e.new_string)) };
    case "MultiEdit":
      return { acao: "editar", alvo: arquivo, ...soma((e.edits ?? []).map((x: any) => mudanca(texto(x?.old_string), texto(x?.new_string)))) };
    case "Write":
      return { acao: "criar", alvo: arquivo, ...mudanca("", texto(e.content)) };
    case "NotebookEdit":
      return { acao: "editar", alvo: arquivo, ...mudanca("", texto(e.new_source)) };
    case "apply_patch": {
      const ms = (e.mudancas ?? []) as { path: string; diff?: string; novo?: boolean }[];
      const alvos = (e.arquivos ?? ms.map((m) => m.path)) as string[];
      return { acao: ms.length && ms.every((m) => m.novo) ? "criar" : "editar", alvo: alvos[0], outros: Math.max(0, alvos.length - 1) || undefined, ...(ms.length && soma(ms.map((m) => doDiff(m.diff ?? "", !!m.novo)))) };
    }
    case "Bash":
    case "PowerShell":
    case "shell":
      return { acao: "rodar", alvo: semCasca(comando) || undefined };
    case "Grep":
    case "Glob":
      return { acao: "procurar", alvo: texto(e.pattern) || undefined };
    case "WebSearch":
    case "web_search":
      return { acao: "web", alvo: texto(e.query ?? e.consulta) || undefined };
    case "WebFetch":
      return { acao: "web", alvo: texto(e.url) || undefined };
    case "TodoWrite":
    case "TaskCreate":
    case "TaskUpdate":
      return { acao: "tarefas" };
    case "Task":
    case "Agent":
      return { acao: "ajudante", alvo: texto(e.description) || undefined };
  }
  if (/^gerar_(imagem|video)$/.test(mcp)) return { acao: "midia", alvo: texto(e.descricao) || undefined };
  const tipo: Record<string, PassoTrabalho["acao"]> = { read: "ler", edit: "editar", delete: "editar", move: "editar", search: "procurar", execute: "rodar", fetch: "web", think: "pensar" };
  const daKind = tipo[texto(e.kind)];
  if (daKind) return { acao: daKind, alvo: (daKind === "rodar" ? comando : arquivo) || nome };
  if (comando) return { acao: "rodar", alvo: comando };
  return { acao: "outra", alvo: mcp.replace(/_+/g, " ") };
}

/** Fim da saída de um comando: é onde estão o erro e o resultado. Sem cores de terminal. */
export function fimDaSaida(saida: string): string {
  const ls = linhas(saida.replace(/\x1b\[[0-9;?]*[A-Za-z]/g, "").replace(/\r/g, "").trimEnd()).filter((l, i, t) => l.trim() || t[i - 1]?.trim());
  const fim = ls.slice(-14).join("\n");
  return (ls.length > 14 ? "…\n" : "") + fim.slice(-MAX_TRECHO);
}
