import type { ProjetoResumo } from "../../../src/tipos";
import { GRUPOS, hora, tempoRelativo } from "@/lib/projetos";

export function ListaProjetos(props: {
  projetos: ProjetoResumo[]; // já ordenados
  selecionado?: string;
  agora: number;
  onAbrir: (id: string) => void;
  fila?: { posicao: number; total: number; onProximo: () => void }; // RF-19
}) {
  return (
    <nav
      aria-label="Projetos"
      className="flex shrink-0 flex-col overflow-y-auto border-line bg-panel max-md:max-h-[40vh] max-md:border-b md:w-[320px] md:border-r lg:w-[340px]"
    >
      {props.projetos.length === 0 && <p className="px-4 py-6 text-[13px] text-fg-3">Nenhum projeto em config/projetos.json.</p>}
      {GRUPOS.map((g) => {
        const itens = props.projetos.filter((p) => g.status.includes(p.status));
        if (!itens.length) return null;
        return (
          <section key={g.titulo} aria-label={g.titulo}>
            <div className="rotulo flex justify-between px-4 pt-3.5 pb-1.5">
              <span>{g.titulo}</span>
              {g.titulo === "Precisa de você" && props.fila && props.fila.posicao > 0 && props.fila.total > 1 ? (
                <span className="flex items-center gap-2">
                  <span aria-label={`Aviso ${props.fila.posicao} de ${props.fila.total}`}>
                    {props.fila.posicao} de {props.fila.total}
                  </span>
                  <button type="button" className="rotulo border-0 bg-transparent p-0 underline" onClick={props.fila.onProximo}>
                    Próximo
                  </button>
                </span>
              ) : (
                <span>{itens.length}</span>
              )}
            </div>
            {itens.map((p) => (
              <button
                key={p.id}
                type="button"
                className={`row ${p.status}`}
                aria-current={p.id === props.selecionado ? "true" : undefined}
                onClick={() => props.onAbrir(p.id)}
              >
                <span className={`dot s-${p.status}`} aria-hidden="true" />
                <span className="min-w-0">
                  <span className="block text-sm font-semibold tracking-[-0.01em]">{p.nome}</span>
                  <span className="row-sub block">{p.atividade}</span>
                </span>
                <span className="mt-0.5 font-mono text-xs text-fg-3">
                  {p.status === "pausado_limite" && p.pausadoAte ? hora(p.pausadoAte) : tempoRelativo(p.atualizadoEm, props.agora)}
                </span>
              </button>
            ))}
          </section>
        );
      })}
    </nav>
  );
}
