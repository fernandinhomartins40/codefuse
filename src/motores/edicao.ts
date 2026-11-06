// Aprovação automática de edição (equivalente ao acceptEdits do Claude) nos motores Codex e Antigravity (R1-03).
import { realpathSync } from "node:fs";
import path from "node:path";

// Gravar aqui vira comando sem aprovação: hooks do git, hooks e configs dos agentes, tarefas do editor.
const PASTAS_DE_CONFIG = new Set([".git", ".claude", ".codex", ".gemini", ".antigravity", ".agents", ".vscode", ".husky"]);

/** Caminho real do trecho que já existe (resolve link e junction); o resto vem como está. */
function real(p: string): string {
  try {
    return realpathSync.native(p);
  } catch {
    const pai = path.dirname(p);
    return pai === p ? p : path.join(real(pai), path.basename(p));
  }
}

/** Edição aprovada sem perguntar: dentro da pasta do projeto (depois de resolver links) e fora das pastas de configuração. */
export function edicaoLivre(pasta: string, caminho: string): boolean {
  const raiz = real(path.resolve(pasta));
  const rel = path.relative(raiz, real(path.resolve(pasta, caminho)));
  if (!rel || rel === ".." || rel.startsWith(`..${path.sep}`) || path.isAbsolute(rel)) return false;
  // o Windows ignora caixa e ponto ou espaço no fim do nome (".git." é ".git")
  return !rel.split(path.sep).some((s) => PASTAS_DE_CONFIG.has(s.toLowerCase().replace(/[. ]+$/, "")));
}
