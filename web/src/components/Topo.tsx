import { useState, type ReactNode } from "react";
import { Ellipsis, Search, SlidersHorizontal, SunMoon, Volume2, VolumeX } from "lucide-react";
import { IndicadorPonte } from "@/components/Ponte";

export type Aba = "central" | "projetos" | "contas";
const ABAS: [Aba, string][] = [
  ["central", "Central"],
  ["projetos", "Projetos"],
  ["contas", "Contas"],
];

/** Navegação em vidro: abas, conexão com as chamadas de IA do dia e o menu com o resto. */
export function Topo(p: {
  aba: Aba;
  onAba: (a: Aba) => void;
  conectado: boolean;
  iaHoje: number;
  semLogin: number; // contas sem login: selo na aba Contas
  voz: boolean;
  onVoz: () => void;
  temaClaro: boolean;
  onTema: () => void;
  onBusca: () => void;
  onFuseco: () => void; // preferências do Fuseco (voz, chaves, palavra)
  escuta?: ReactNode; // microfone sempre à vista (privacidade); na Central quem mostra é a barra de comando
}) {
  const [menu, setMenu] = useState(false);
  return (
    <header className="topo">
      <button type="button" className="marca" onClick={() => p.onAba("central")} aria-label="Fuseco, ir para a Central">
        <i aria-hidden="true" />
        Fuseco
      </button>
      <nav className="abas vidro" aria-label="Telas">
        {ABAS.map(([id, nome]) => (
          <button key={id} type="button" aria-current={p.aba === id ? "page" : undefined} onClick={() => p.onAba(id)}>
            {nome}
            {id === "contas" && p.semLogin > 0 && <span className="aviso-aba" aria-label={`${p.semLogin} sem login`} />}
          </button>
        ))}
      </nav>
      {p.escuta && <div className="escuta">{p.escuta}</div>}
      <div className="gasto vidro" role="status" title="Chamadas de IA paga do Fuseco e do coordenador hoje. Comandos conhecidos não gastam nada.">
        <span className={`ponto${p.conectado ? "" : " fora"}`} aria-hidden="true" />
        <span className="so-pc">{p.conectado ? "Painel conectado ·" : "Sem conexão ·"}</span> IA hoje <b>{p.iaHoje}</b>
      </div>
      <button type="button" className="redondo menor vidro" aria-label="Mais opções" aria-expanded={menu} onClick={() => setMenu(!menu)}>
        <Ellipsis size={18} aria-hidden="true" />
      </button>
      {menu && <div className="fixed inset-0 z-30" aria-hidden="true" onClick={() => setMenu(false)} />}
      {menu && (
        <div
          className="menu-topo"
          onClick={(e) => {
            // O túnel abre outra janela de dentro do menu: cliques nela (portal) e no botão dela deixam o menu montado.
            const el = e.target as Element;
            if (e.currentTarget.contains(el) && !el.closest("[aria-haspopup]")) setMenu(false);
          }}
          onKeyDown={(e) => e.key === "Escape" && e.currentTarget.contains(e.target as Node) && (e.stopPropagation(), setMenu(false))}
        >
          <div className="so-celular">
            {ABAS.map(([id, nome]) => (
              <button key={id} type="button" aria-current={p.aba === id ? "page" : undefined} onClick={() => p.onAba(id)}>
                {nome}
              </button>
            ))}
            <hr />
          </div>
          <button type="button" onClick={p.onBusca}>
            <Search size={16} aria-hidden="true" /> Buscar projeto <span className="kbd ml-auto max-md:hidden">Ctrl K</span>
          </button>
          <button type="button" onClick={p.onFuseco}>
            <SlidersHorizontal size={16} aria-hidden="true" /> Preferências do Fuseco
          </button>
          <button type="button" aria-pressed={p.voz} onClick={p.onVoz}>
            {p.voz ? <Volume2 size={16} aria-hidden="true" /> : <VolumeX size={16} aria-hidden="true" />} {p.voz ? "Desligar avisos falados" : "Ligar avisos falados"}
          </button>
          <button type="button" aria-pressed={p.temaClaro} onClick={p.onTema}>
            <SunMoon size={16} aria-hidden="true" /> {p.temaClaro ? "Usar tema escuro" : "Usar tema claro"}
          </button>
          <div className="linha-menu">
            <IndicadorPonte />
          </div>
        </div>
      )}
    </header>
  );
}
