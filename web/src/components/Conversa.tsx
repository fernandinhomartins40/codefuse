import { useState } from "react";
import type { EntradaLog } from "../../../src/tipos";

type Bloco = { tipo: "entrada"; e: EntradaLog } | { tipo: "ferramentas"; itens: EntradaLog[] };

function agrupar(log: EntradaLog[]): Bloco[] {
  const blocos: Bloco[] = [];
  for (const e of log) {
    const ultimo = blocos[blocos.length - 1];
    if (e.tipo === "ferramenta" && ultimo?.tipo === "ferramentas") ultimo.itens.push(e);
    else if (e.tipo === "ferramenta") blocos.push({ tipo: "ferramentas", itens: [e] });
    else blocos.push({ tipo: "entrada", e });
  }
  return blocos;
}

function Ferramentas({ itens }: { itens: EntradaLog[] }) {
  const [aberto, setAberto] = useState(false);
  return (
    <div>
      <button
        type="button"
        aria-expanded={aberto}
        onClick={() => setAberto(!aberto)}
        className="flex items-center gap-2 border-0 bg-transparent p-0 text-[12.5px] text-fg-3 hover:text-fg-2"
      >
        <svg
          width="12"
          height="12"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth="2"
          aria-hidden="true"
          style={{ transform: `rotate(${aberto ? 90 : 0}deg)` }}
        >
          <path d="m9 6 6 6-6 6" />
        </svg>
        {itens.length === 1 ? "1 ferramenta usada" : `${itens.length} ferramentas usadas`}
      </button>
      {aberto && (
        <div className="mt-1 flex flex-col gap-1 pl-5 font-mono text-xs text-fg-3">
          {itens.map((e, i) => (
            <span key={i} className="break-all whitespace-pre-wrap">
              {e.texto}
            </span>
          ))}
        </div>
      )}
    </div>
  );
}

/** Sistema fica limitado a 3 linhas até "Ver log completo". */
export function Conversa({ log, logCompleto }: { log: EntradaLog[]; logCompleto: boolean }) {
  return (
    <>
      {agrupar(log).map((b, i) => {
        if (b.tipo === "ferramentas") return <Ferramentas key={i} itens={b.itens} />;
        const recolhido = b.e.tipo === "sistema" && !logCompleto;
        return (
          <div key={i} className={`msg ${b.e.tipo}${recolhido ? " line-clamp-3" : ""}`} title={recolhido ? b.e.texto : undefined}>
            {b.e.texto}
          </div>
        );
      })}
    </>
  );
}
