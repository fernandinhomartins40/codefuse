import type { ProjetoResumo } from "../../../src/tipos";
import { GRUPOS, hora, quemTrabalha, tempoRelativo } from "@/lib/projetos";
import { Plus } from "lucide-react";
import { PontoIa } from "./Gaveta";
import { agenteOcupado } from "@/lib/projetos";

/** Todos os projetos, sem limite de quantos: a Central mostra só os da vez. */
export function ListaProjetos(props: {
  projetos: ProjetoResumo[]; // já ordenados
  agora: number;
  onAbrir: (id: string) => void;
  fila?: { posicao: number; total: number; onProximo: () => void }; // RF-19
  onNovo: () => void;
}) {
  return (
    <main className="lista-projetos">
      <div className="lista-dentro">
        <header>
          <h1>Projetos</h1>
          <button type="button" className="botao claro" onClick={props.onNovo}>
            <Plus size={16} aria-hidden="true" /> Novo projeto
          </button>
        </header>
        {GRUPOS.map((g) => {
          const itens = props.projetos.filter((p) => g.status.includes(p.status));
          if (!itens.length) return null;
          const { fila } = props;
          return (
            <section key={g.titulo} aria-label={g.titulo}>
              <h2>
                {g.titulo}
                {g.titulo === "Precisa de você" && fila && fila.posicao > 0 && fila.total > 1 && (
                  <button type="button" onClick={fila.onProximo}>
                    Próximo ({fila.posicao} de {fila.total})
                  </button>
                )}
              </h2>
              {itens.map((p) => (
                <button key={p.id} type="button" className={`linha-projeto ${p.status}`} onClick={() => props.onAbrir(p.id)}>
                  <span className="ias" aria-hidden="true">
                    {p.agentes.map((a) => (
                      <PontoIa key={a.provedor} ia={a.provedor} ativa={agenteOcupado(a)} />
                    ))}
                  </span>
                  <span className="min-w-0 flex-1">
                    <b>{p.nome}</b>
                    <small>{p.status === "pausado_limite" ? "Limite da conta atingido. Abra para escolher como seguir" : quemTrabalha(p) || p.pasta}</small>
                  </span>
                  {p.permissoes.length > 0 ? (
                    <span className="selo" aria-label={p.permissoes.length === 1 ? "1 pedido esperando" : `${p.permissoes.length} pedidos esperando`}>
                      {p.permissoes.length}
                    </span>
                  ) : (
                    <time>{p.status === "pausado_limite" && p.pausadoAte ? `volta às ${hora(p.pausadoAte)}` : tempoRelativo(p.atualizadoEm, props.agora)}</time>
                  )}
                </button>
              ))}
            </section>
          );
        })}
      </div>
    </main>
  );
}
