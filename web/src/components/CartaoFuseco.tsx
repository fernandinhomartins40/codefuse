import { useEffect, useRef, useState } from "react";
import { Check, ChevronRight, Folder, X } from "lucide-react";
import type { Cartao } from "../../../src/tipos";
import { COR_IA } from "@/lib/nucleo";
import { NavegadorPastas } from "@/components/Gestao";

/** A escolha que o Fuseco pede, em qualquer aba: toque numa opção ou diga o nome dela. */
export function CartaoFuseco({
  cartao: c,
  onEscolher,
  onFechar,
}: {
  cartao: Cartao;
  onEscolher: (id: string, opcoes: string[], texto?: string) => void;
  onFechar: () => void;
}) {
  const [marcadas, setMarcadas] = useState(() => c.opcoes.filter((o) => o.marcada).map((o) => o.id));
  const [texto, setTexto] = useState("");
  const [navegando, setNavegando] = useState(false);
  const caixa = useRef<HTMLElement>(null);
  const fechar = useRef(onFechar);
  fechar.current = onFechar;

  useEffect(() => {
    const antes = document.activeElement as HTMLElement | null;
    (caixa.current?.querySelector<HTMLElement>("input") ?? caixa.current)?.focus({ preventScroll: true });
    const tecla = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopImmediatePropagation(); // Esc fecha o cartão antes de negar um pedido
        fechar.current();
      } else if (e.key === "Enter" && e.target === caixa.current) e.stopImmediatePropagation(); // nem Enter aprova um pedido por trás
    };
    window.addEventListener("keydown", tecla, true);
    return () => {
      window.removeEventListener("keydown", tecla, true);
      if (document.contains(antes)) antes?.focus({ preventScroll: true });
    };
  }, []);

  async function escolherPasta() {
    const janela = window.painelApp?.escolherPasta; // a janela de pastas do Windows, no app
    if (!janela) return setNavegando(true);
    const caminho = await janela();
    if (caminho) onEscolher(c.id, ["pasta"], caminho);
  }
  const alternar = (id: string) => setMarcadas((m) => (m.includes(id) ? m.filter((x) => x !== id) : [...m, id]));
  const pronto = c.campo ? !!texto.trim() : marcadas.length > 0;

  return (
    <section ref={caixa} tabIndex={-1} className="cartao" role="dialog" aria-label={c.titulo}>
      <header>
        <div>
          <h2>{c.titulo}</h2>
          {c.detalhe && <p>{c.detalhe}</p>}
        </div>
        <button type="button" className="redondo menor" aria-label="Cancelar" onClick={onFechar}>
          <X size={16} aria-hidden="true" />
        </button>
      </header>

      {c.linhas && (
        <ol className="linhas">
          {c.linhas.map((l) => (
            <li key={l}>{l}</li>
          ))}
        </ol>
      )}

      {navegando ? (
        <NavegadorPastas inicial={c.inicio ?? ""} onUsar={(p) => onEscolher(c.id, ["pasta"], p)} onFechar={() => setNavegando(false)} />
      ) : (
        <form
          onSubmit={(e) => {
            e.preventDefault();
            if (pronto) onEscolher(c.id, marcadas, c.campo ? texto.trim() : undefined);
          }}
        >
          {c.campo && <input className="campo" aria-label={c.campo} placeholder={c.campo} maxLength={60} autoComplete="off" value={texto} onChange={(e) => setTexto(e.target.value)} />}
          {c.opcoes.length > 0 && (
            <div className="opcoes">
              {c.opcoes.map((o) => {
                const sim = !!c.varias && marcadas.includes(o.id);
                return (
                  <button
                    key={o.id}
                    type="button"
                    className={`opcao${c.linhas && o === c.opcoes[0] ? " principal" : ""}`}
                    disabled={o.desligada}
                    {...(c.varias ? { role: "checkbox", "aria-checked": sim } : {})}
                    onClick={() => (c.varias ? alternar(o.id) : onEscolher(c.id, [o.id]))}
                  >
                    {o.ia && <i className="cor" style={{ background: `rgb(${COR_IA[o.ia]})` }} aria-hidden="true" />}
                    <span>
                      <b>{o.rotulo}</b>
                      {o.detalhe && <small>{o.detalhe}</small>}
                    </span>
                    {c.varias ? <span className="marca-opcao">{sim && <Check size={14} aria-hidden="true" />}</span> : <ChevronRight size={16} aria-hidden="true" />}
                  </button>
                );
              })}
            </div>
          )}
          {(c.pasta || c.confirmar) && (
            <footer>
              {c.pasta && (
                <button type="button" className="botao" onClick={() => void escolherPasta()}>
                  <Folder size={16} aria-hidden="true" /> {c.pasta}
                </button>
              )}
              {c.confirmar && (
                <button type="submit" className="botao claro" disabled={!pronto}>
                  {c.confirmar}
                </button>
              )}
            </footer>
          )}
        </form>
      )}
    </section>
  );
}
