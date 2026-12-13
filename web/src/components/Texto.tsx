import { memo, useRef, useState, type ReactNode } from "react";
import Markdown from "react-markdown";
import remarkGfm from "remark-gfm";
import { Check, Copy } from "lucide-react";

/** Botão de copiar que confirma no próprio ícone. */
export function Copiar({ texto, nome }: { texto: () => string; nome: string }) {
  const [copiado, setCopiado] = useState(false);
  return (
    <button
      type="button"
      className="copiar"
      aria-label={copiado ? "Copiado" : nome}
      title={nome}
      onClick={() =>
        void navigator.clipboard.writeText(texto()).then(() => {
          setCopiado(true);
          setTimeout(() => setCopiado(false), 1500);
        })
      }
    >
      {copiado ? <Check size={14} aria-hidden="true" /> : <Copy size={14} aria-hidden="true" />}
    </button>
  );
}

function Codigo({ children }: { children?: ReactNode }) {
  const bloco = useRef<HTMLPreElement>(null);
  return (
    <div className="codigo">
      <Copiar nome="Copiar código" texto={() => bloco.current?.textContent ?? ""} />
      <pre ref={bloco}>{children}</pre>
    </div>
  );
}

/**
 * Texto de uma IA com a formatação que ela usou: títulos, listas, tabelas e código. HTML no texto não é interpretado.
 * `escrevendo`: ainda está saindo; o cursor fica no fim.
 */
export const Texto = memo(function Texto({ children, escrevendo = false }: { children: string; escrevendo?: boolean }) {
  return (
    <div className={`texto${escrevendo ? " escrevendo" : ""}`}>
      <Markdown
        remarkPlugins={[remarkGfm]}
        components={{
          pre: ({ children }) => <Codigo>{children}</Codigo>,
          a: ({ href, children }) => (
            <a href={href} target="_blank" rel="noreferrer">
              {children}
            </a>
          ),
          table: ({ children }) => (
            <div className="tabela">
              <table>{children}</table>
            </div>
          ),
          img: ({ alt }) => <em>{alt || "imagem"}</em>, // imagem de fora não é carregada; as do projeto aparecem como mídia
        }}
      >
        {children}
      </Markdown>
    </div>
  );
});
