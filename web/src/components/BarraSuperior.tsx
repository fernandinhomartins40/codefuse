import { useState, type ReactNode } from "react";
import type { PerfilResumo } from "../../../src/tipos";
import { NOME_PROVEDOR, quemEhConta } from "@/lib/projetos";
import { IndicadorPonte } from "@/components/Ponte";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { Menu, Mic, Search, SunMoon } from "lucide-react";

const IconeMic = () => <Mic size={16} aria-hidden="true" />;
const IconeTema = () => <SunMoon size={16} aria-hidden="true" />;

export function BarraSuperior(props: {
  perfis: PerfilResumo[];
  conectado: boolean;
  carregado: boolean;
  voz: boolean;
  onVoz: () => void;
  temaClaro: boolean;
  onTema: () => void;
  onBusca: () => void;
  botaoConversa?: ReactNode; // assistente de voz
  onContas?: () => void;
  onEntrar?: (perfilId: string) => void;
}) {
  const semLogin = props.perfis.filter((p) => p.logado === false).length;
  const [menu, setMenu] = useState(false); // celular: o que não cabe na linha fica neste menu
  return (
    <header className="relative flex flex-wrap items-center gap-2.5 border-b border-line bg-panel px-3.5 py-2.5 max-md:flex-nowrap max-md:py-1.5">
      <div className="flex items-center gap-2 font-semibold tracking-[-0.01em]">
        <span className="relative size-[18px] rounded-[5px] border-[1.5px] border-fg" aria-hidden="true">
          <span className="absolute inset-[3px] rounded-[2px] bg-accent" />
        </span>
        codefuse
      </div>

      <button
        type="button"
        onClick={props.onBusca}
        aria-label="Buscar projeto"
        title="Buscar projeto (Ctrl K)"
        className="flex max-w-[360px] min-w-[140px] flex-1 max-md:max-w-none max-md:min-w-0 max-md:min-h-11 items-center gap-2 rounded-lg border border-line bg-bg px-2.5 py-1.5 text-left text-[13px] text-fg-3"
      >
        <Search size={14} aria-hidden="true" />
        <span className="flex-1 truncate">Buscar projeto</span>
        <span className="kbd max-md:hidden">Ctrl K</span>
      </button>

      {!props.conectado && (
        <span role="status" className="text-xs text-err max-md:truncate">
          {props.carregado ? "Desconectado. Tentando de novo." : "Conectando."}
        </span>
      )}

      <button
        type="button"
        className="iconbtn shrink-0 md:hidden"
        aria-label="Mais opções"
        aria-expanded={menu}
        onClick={() => setMenu(!menu)}
      >
        <Menu size={18} aria-hidden="true" />
      </button>
      {menu && <div className="fixed inset-0 z-30 md:hidden" aria-hidden="true" onClick={() => setMenu(false)} />}
      {/* No PC o contêiner some (contents) e tudo fica na linha como antes. */}
      <div
        className={`menu-barra md:contents ${menu ? "max-md:flex" : "max-md:hidden"} max-md:absolute max-md:top-full max-md:right-2 max-md:z-40 max-md:mt-1 max-md:w-64 max-md:flex-wrap max-md:gap-1 max-md:rounded-xl max-md:border max-md:border-line max-md:bg-panel max-md:p-2 max-md:shadow-xl`}
        onClick={(e) => {
          // Fecha ao escolher; liga-desliga e o que abre outra janela deixam o menu aberto.
          if (!(e.target as Element).closest("[aria-pressed], [aria-haspopup]")) setMenu(false);
        }}
      >
      <span className="flex-1 max-md:hidden" />

      {props.perfis.length > 1 ? (
        // Várias contas: um menu só, para o topo caber em uma linha. O resumo mostra quantas estão sem login.
        <DropdownMenu>
          <DropdownMenuTrigger className="flex items-center gap-2 rounded-lg border-0 bg-transparent px-2 py-1 text-xs text-fg-2 hover:bg-raised">
            Contas ({props.perfis.length})
            {semLogin > 0 && <span className="rounded-md border border-accent bg-accent-bg px-1.5 text-accent">{semLogin} sem login</span>}
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end">
            {props.perfis.map((p) => (
              <DropdownMenuItem
                key={p.id}
                className="flex items-center gap-2 text-xs"
                onSelect={() => (p.logado === false && props.onEntrar ? props.onEntrar(p.id) : props.onContas?.())}
              >
                <span className={`dot ${p.logado ? "s-pronto" : "s-parado"} mt-0`} aria-hidden="true" />
                <span className="flex flex-1 flex-col">
                  <span>
                    {p.nome} ({NOME_PROVEDOR[p.provedor]})
                  </span>
                  {quemEhConta(p) && <span className="text-fg-3">{quemEhConta(p)}</span>}
                </span>
                <span className={`font-mono${(p.usoPercentual ?? 0) > 80 ? " text-err" : ""}`}>{p.usoPercentual === undefined ? "—" : `${Math.round(p.usoPercentual)}%`}</span>
                {p.logado === false ? (
                  <span className="text-accent">Sem login · Entrar</span>
                ) : (
                  <span className="text-fg-3">{p.logado ? "logada" : "login desconhecido"}</span>
                )}
              </DropdownMenuItem>
            ))}
            {props.onContas && (
              <DropdownMenuItem className="text-xs" onSelect={props.onContas}>
                Abrir contas
              </DropdownMenuItem>
            )}
          </DropdownMenuContent>
        </DropdownMenu>
      ) : (
        props.perfis.map((p) => {
          const uso = p.usoPercentual;
          return (
            <div key={p.id} className="flex items-center gap-1">
              <button
                type="button"
                onClick={props.onContas}
                className="flex items-center gap-2 rounded-lg border-0 bg-transparent px-2 py-1 text-xs text-fg-2 hover:bg-raised"
                title={`Conta ${p.nome} (${NOME_PROVEDOR[p.provedor]}): uso na janela atual${p.logado === false ? " · sem login" : p.logado === null ? " · login desconhecido" : ""}. Abrir contas.`}
              >
                <span>{p.nome}</span>
                <span className={`meter${uso !== undefined && uso > 80 ? " hot" : ""}`} aria-hidden="true">
                  <i style={{ width: `${Math.min(100, uso ?? 0)}%` }} />
                </span>
                <span className="font-mono" aria-label={uso === undefined ? "uso sem dado" : `uso ${Math.round(uso)}%`}>
                  {uso === undefined ? "—" : `${Math.round(uso)}%`}
                </span>
              </button>
              {p.logado === false && props.onEntrar && (
                <button
                  type="button"
                  className="rounded-md border border-accent bg-accent-bg px-2 py-0.5 text-xs text-accent"
                  aria-label={`Entrar na conta ${p.nome}`}
                  onClick={() => props.onEntrar!(p.id)}
                >
                  Entrar
                </button>
              )}
            </div>
          );
        })
      )}
      {props.perfis.length === 0 && props.onContas && (
        <button type="button" className="rounded-lg border-0 bg-transparent px-2 py-1 text-xs text-fg-2 underline" onClick={props.onContas}>
          Contas
        </button>
      )}

      <IndicadorPonte />
      {props.botaoConversa}
      <button
        type="button"
        className="iconbtn"
        aria-pressed={props.voz}
        aria-label="Avisos falados"
        title={props.voz ? "Desligar avisos falados" : "Ligar avisos falados"}
        onClick={props.onVoz}
      >
        <IconeMic />
      </button>
      <button
        type="button"
        className="iconbtn"
        aria-pressed={props.temaClaro}
        aria-label="Tema claro"
        title={props.temaClaro ? "Usar tema escuro" : "Usar tema claro"}
        onClick={props.onTema}
      >
        <IconeTema />
      </button>
      </div>
    </header>
  );
}
