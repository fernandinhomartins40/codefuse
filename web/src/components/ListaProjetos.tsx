import type { ProjetoResumo } from "../../../src/tipos";
import { Button } from "@/components/ui/button";
import { GRUPOS, hora, quemTrabalha, tempoRelativo } from "@/lib/projetos";
import { Plus } from "lucide-react";
import { SeloLimite } from "./AvisoLimite";

export function ListaProjetos(props: {
  projetos: ProjetoResumo[]; // já ordenados
  selecionado?: string;
  agora: number;
  onAbrir: (id: string) => void;
  fila?: { posicao: number; total: number; onProximo: () => void }; // RF-19
  onNovo: () => void;
}) {
  return (
    <nav
      aria-label="Projetos"
      className="flex shrink-0 flex-col overflow-y-auto border-line bg-panel max-md:min-h-0 max-md:flex-1 md:w-[320px] md:border-r lg:w-[340px]"
    >
      <div className="flex items-center justify-between py-1.5 pr-2.5 pl-4">
        <span className="rotulo">Projetos</span>
        <button type="button" className="iconbtn size-7 max-md:size-11" aria-label="Novo projeto" title="Novo projeto" onClick={props.onNovo}>
          <Plus size={14} aria-hidden="true" />
        </button>
      </div>
      {props.projetos.length === 0 && (
        <div className="flex flex-col items-start gap-2.5 px-4 py-4 text-[13px] text-fg-2">
          Nenhum projeto. Adicione o primeiro.
          <Button onClick={props.onNovo}>+ Novo projeto</Button>
        </div>
      )}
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
                  <button type="button" className="rotulo border-0 bg-transparent p-0 underline max-md:min-h-11" onClick={props.fila.onProximo}>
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
                  <span className="row-sub block" title={quemTrabalha(p)}>
                    {quemTrabalha(p)}
                  </span>
                  <SeloLimite projeto={p} />
                </span>
                {p.permissoes.length > 0 ? (
                  <span
                    className="mt-0.5 rounded-full bg-need-bg px-1.5 font-mono text-[11px] text-need"
                    aria-label={p.permissoes.length === 1 ? "1 pedido esperando" : `${p.permissoes.length} pedidos esperando`}
                  >
                    {p.permissoes.length}
                  </span>
                ) : (
                  <span className="mt-0.5 font-mono text-xs text-fg-3">
                    {p.status === "pausado_limite" && p.pausadoAte ? hora(p.pausadoAte) : tempoRelativo(p.atualizadoEm, props.agora)}
                  </span>
                )}
              </button>
            ))}
          </section>
        );
      })}
    </nav>
  );
}
