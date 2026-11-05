// RF-19: fila de atenção falada e "Resumo ao voltar". Funções puras, usadas pelo painel.
import type { ProjetoResumo } from "../tipos.js";

export const precisaDeVoce = (p: ProjetoResumo) => p.status === "aguardando_permissao" || p.status === "erro";

/** Projetos em "Precisa de você", por prioridade (menor primeiro). */
export const filaAtencao = (projetos: ProjetoResumo[]) =>
  projetos.filter(precisaDeVoce).sort((a, b) => a.prioridade - b.prioridade);

/** O primeiro da fila que o usuário não pulou com "próximo". */
export const escolherNaFila = (fila: ProjetoResumo[], pulados: Set<string>) => fila.find((p) => !pulados.has(p.id));

const curto = (t: string, n = 80) => (t.length > n ? `${t.slice(0, n - 1)}…` : t);

export function textoAtencao(p: ProjetoResumo): string {
  if (p.status === "erro") return `${p.nome} encontrou um erro`;
  const pd = p.permissoes[0];
  if (!pd) return `${p.nome} pede permissão`;
  return pd.ferramenta === "Bash" && pd.resumo
    ? `${p.nome} pede permissão para rodar ${curto(pd.resumo)}`
    : `${p.nome} pede permissão para usar ${pd.ferramenta}`;
}

const juntar = (nomes: string[]) => (nomes.length <= 1 ? nomes.join("") : `${nomes.slice(0, -1).join(", ")} e ${nomes.at(-1)}`);

/**
 * Duas frases com o que mudou desde `desde`: quem terminou e quem errou; quem espera.
 * null quando nada mudou e ninguém espera. projetoId: o mais urgente, para o botão "Ver".
 */
export function resumoAoVoltar(projetos: ProjetoResumo[], desde: number): { texto: string; projetoId: string; nome: string } | null {
  const ordem = [...projetos].sort((a, b) => a.prioridade - b.prioridade);
  const mudou = ordem.filter((p) => p.atualizadoEm > desde);
  const terminaram = mudou.filter((p) => p.status === "pronto").map((p) => p.nome);
  const erraram = mudou.filter((p) => p.status === "erro").map((p) => p.nome);
  const esperam = ordem.filter((p) => p.status === "aguardando_permissao");
  if (!terminaram.length && !erraram.length && !esperam.length) return null;

  const partes = [
    terminaram.length ? `${juntar(terminaram)} ${terminaram.length > 1 ? "terminaram" : "terminou"}` : "",
    erraram.length ? `${juntar(erraram)} ${erraram.length > 1 ? "deram erro" : "deu erro"}` : "",
  ].filter(Boolean);
  const frase1 = partes.length ? `${partes.join(" e ")}.` : "Nenhum projeto terminou.";
  const frase2 = esperam.length
    ? `${juntar(esperam.map((p) => p.nome))} ${esperam.length > 1 ? "esperam" : "espera"} sua permissão.`
    : "Nenhum pedido pendente.";
  const alvo = esperam[0] ?? ordem.find((p) => p.status === "erro" && p.atualizadoEm > desde) ?? mudou.find((p) => p.status === "pronto")!;
  return { texto: `${frase1} ${frase2}`, projetoId: alvo.id, nome: alvo.nome };
}
