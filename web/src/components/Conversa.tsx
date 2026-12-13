import { useState } from "react";
import { ChevronRight } from "lucide-react";
import type { Autor, EntradaLinha } from "../../../src/tipos";
import { hora, NOME_PROVEDOR } from "@/lib/projetos";
import { ehMidia, Midia } from "./Midia";

/** Cor do nome de cada IA e do coordenador (tokens --ia-* do index.css). */
export const COR_AUTOR: Record<Autor, string> = {
  claude: "text-ia-claude",
  codex: "text-ia-codex",
  antigravity: "text-ia-antigravity",
  coordenador: "text-ia-coordenador",
  voce: "text-fg",
  sistema: "text-fg-3",
};

const nomeAutor = (a: Autor) => (a === "coordenador" ? "Coordenador" : a === "voce" ? "Você" : a === "sistema" ? "codefuse" : NOME_PROVEDOR[a]);

type Bloco = { tipo: "entrada"; e: EntradaLinha } | { tipo: "acoes"; itens: EntradaLinha[] };

/** Ações técnicas seguidas da mesma IA viram um bloco recolhido. */
function agrupar(linha: EntradaLinha[]): Bloco[] {
  const blocos: Bloco[] = [];
  for (const e of linha) {
    const ultimo = blocos.at(-1);
    if (e.detalhe && ultimo?.tipo === "acoes" && ultimo.itens[0].agente === e.agente) ultimo.itens.push(e);
    else if (e.detalhe) blocos.push({ tipo: "acoes", itens: [e] });
    else blocos.push({ tipo: "entrada", e });
  }
  return blocos;
}

function Acoes({ itens, comNome }: { itens: EntradaLinha[]; comNome: boolean }) {
  const [aberto, setAberto] = useState(false);
  const autor = itens[0].agente;
  return (
    <div>
      <button
        type="button"
        aria-expanded={aberto}
        onClick={() => setAberto(!aberto)}
        className="flex items-center gap-1.5 border-0 bg-transparent p-0 text-[12.5px] text-fg-3 hover:text-fg-2 max-md:min-h-11"
      >
        <ChevronRight size={12} aria-hidden="true" className={aberto ? "rotate-90" : undefined} />
        {comNome && <span className={COR_AUTOR[autor]}>{NOME_PROVEDOR[autor]}</span>}
        {aberto ? "Ocultar ações" : itens.length === 1 ? "Mostrar 1 ação" : `Mostrar ${itens.length} ações`}
      </button>
      {aberto && (
        <div className="mt-1 flex flex-col gap-1 pl-5 font-mono text-xs text-fg-3">
          {itens.map((e) => (
            <span key={e.n} className="break-all whitespace-pre-wrap">
              {e.texto}
            </span>
          ))}
        </div>
      )}
    </div>
  );
}

/** Conversa única do projeto: todas as IAs, você e o coordenador. Sistema fica limitado a 3 linhas até "Ver log completo". */
export function Conversa({ linha, logCompleto, varios, projetoId }: { linha: EntradaLinha[]; logCompleto: boolean; varios: boolean; projetoId?: string }) {
  let anterior: Autor | null = null;
  return (
    <>
      {agrupar(linha).map((b) => {
        if (b.tipo === "acoes") return <Acoes key={b.itens[0].n} itens={b.itens} comNome={varios} />;
        const { e } = b;
        const mudou = e.autor !== anterior;
        anterior = e.autor;
        if (e.autor === "voce")
          return (
            <div key={e.n} className="msg voce">
              {varios && <span className="dica block">{e.para === "coordenador" ? "Para o coordenador" : `Para ${NOME_PROVEDOR[e.agente]}`}</span>}
              {e.texto}
            </div>
          );
        const recolhido = e.tipo === "sistema" && !logCompleto;
        return (
          <div key={e.n} className="flex min-w-0 flex-col gap-0.5">
            {mudou && e.tipo !== "sistema" && (
              <span className="flex items-baseline gap-2 text-[12.5px]">
                <span className={`font-semibold ${COR_AUTOR[e.autor]}`}>{nomeAutor(e.autor)}</span>
                <span className="font-mono text-[11px] text-fg-3">{hora(e.quando)}</span>
              </span>
            )}
            {e.autor === "coordenador" && e.tipo === "voce" && <span className="dica">Para {NOME_PROVEDOR[e.agente]}</span>}
            <div className={`msg ${e.autor === "coordenador" ? "" : e.tipo}${recolhido ? " line-clamp-3" : ""}`} title={recolhido ? e.texto : undefined}>
              {e.texto}
            </div>
            {projetoId && !e.detalhe && ehMidia(e.arquivo) && <Midia projetoId={projetoId} arquivo={e.arquivo!} />}
          </div>
        );
      })}
    </>
  );
}
