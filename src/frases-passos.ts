// Cada passo numa frase simples em português, para quem não lê terminal: "Rodou os testes" em vez de "npm test 2>&1 | tail -12".
// Puro de propósito: o servidor (atividade da IA) e a tela (cartões) usam o mesmo texto.
import type { PassoTrabalho } from "./tipos.js";

type Acao = PassoTrabalho["acao"];
/** [em andamento, terminado] */
type Frase = [string, string];

const VERBO: Record<Acao, Frase> = {
  ler: ["Lendo", "Leu"],
  editar: ["Editando", "Editou"],
  criar: ["Criando", "Criou"],
  rodar: ["Rodando", "Rodou"],
  procurar: ["Procurando", "Procurou"],
  web: ["Pesquisando", "Pesquisou"],
  midia: ["Gerando", "Gerou"],
  tarefas: ["Organizando as tarefas", "Organizou as tarefas"],
  ajudante: ["Ajudante em", "Ajudante terminou:"],
  pensar: ["Pensando", "Pensou"],
  outra: ["Usando", "Usou"],
};

// O primeiro que casar vale: do mais específico ao mais geral.
const COMANDOS: [RegExp, Frase][] = [
  [/\b(?:test|vitest|jest|pytest|playwright)\b/i, ["Rodando os testes", "Rodou os testes"]],
  [/\b(?:npm|pnpm|yarn|bun) (?:ci|i|install|add)\b|\bpip install\b/i, ["Instalando o que o projeto precisa", "Instalou o que o projeto precisa"]],
  [/\b(?:lint|eslint|typecheck|tsc|prettier|run check)\b/i, ["Conferindo o código", "Conferiu o código"]],
  [/\b(?:run build|vite build|next build|turbo build|docker build)\b/i, ["Montando o projeto", "Montou o projeto"]],
  [/\bgit push\b/i, ["Publicando no GitHub", "Publicou no GitHub"]],
  [/\bgit commit\b/i, ["Salvando a versão", "Salvou a versão"]],
  [/\bgit (?:status|diff|log|show|branch)\b/i, ["Vendo o que mudou", "Viu o que mudou"]],
  [/\b(?:db:migrate|migrate|drizzle|prisma)\b/i, ["Mexendo no banco de dados", "Mexeu no banco de dados"]],
  [/\b(?:run dev|run start|npm start|vite|next dev)\b/i, ["Abrindo o projeto", "Abriu o projeto"]],
  [/\bsed -i\b|\bSet-Content\b|\bOut-File\b|\btee\b/i, ["Editando arquivos", "Editou arquivos"]],
  [/\b(?:rm|del|rmdir|Remove-Item)\b/i, ["Apagando arquivos", "Apagou arquivos"]],
  [/\b(?:mkdir|New-Item|cp|mv|Copy-Item|Move-Item)\b/i, ["Arrumando os arquivos", "Arrumou os arquivos"]],
  [/\b(?:curl|wget|Invoke-WebRequest|Invoke-RestMethod)\b/i, ["Acessando a internet", "Acessou a internet"]],
  [/\b(?:rg|grep|findstr|Select-String)\b/i, ["Procurando no código", "Procurou no código"]],
  [/^\s*(?:cat|ls|dir|head|tail|type|tree|find|pwd|Get-Content|Get-ChildItem|Test-Path|if \(Test-Path)\b/i, ["Olhando os arquivos", "Olhou os arquivos"]],
];

/** Sem o "cd pasta &&" do começo, que se repete em todo comando e esconde o que importa. */
export const comandoLimpo = (c: string) => c.replace(/^\s*(?:cd|Set-Location)\s+(?:"[^"]*"|'[^']*'|\S+)\s*(?:&&|;)\s*/i, "").trim();

const nomeDoArquivo = (c: string) => c.split(/[\\/]/).filter(Boolean).pop() ?? c;

/** "Editou" + "Inicio.tsx"; "Rodou os testes", sem alvo. codigo: o alvo é nome de arquivo ou comando, não texto. */
export function frasear(p: Pick<PassoTrabalho, "acao" | "alvo" | "outros">, terminado: boolean): { texto: string; alvo?: string; codigo?: boolean } {
  const i = terminado ? 1 : 0;
  if (p.acao === "rodar") {
    const c = comandoLimpo(p.alvo ?? "");
    const conhecido = COMANDOS.find(([re]) => re.test(c));
    return conhecido ? { texto: conhecido[1][i] } : { texto: VERBO.rodar[i], alvo: c.split("\n")[0] || "um comando", codigo: !!c };
  }
  const arquivo = p.acao === "ler" || p.acao === "editar" || p.acao === "criar";
  const alvo = p.alvo && (arquivo ? nomeDoArquivo(p.alvo) : p.alvo.split("\n")[0]);
  return { texto: VERBO[p.acao][i], alvo: alvo && p.outros ? `${alvo} e mais ${p.outros}` : alvo, codigo: arquivo || p.acao === "procurar" };
}
