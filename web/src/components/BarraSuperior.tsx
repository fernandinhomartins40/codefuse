import type { ReactNode } from "react";
import type { PerfilResumo } from "../../../src/tipos";
import { NOME_PROVEDOR } from "@/lib/projetos";
import { IndicadorPonte } from "@/components/Ponte";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";

const IconeMic = () => (
  <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true">
    <rect x="9" y="3" width="6" height="11" rx="3" />
    <path d="M5 11a7 7 0 0 0 14 0M12 18v3" />
  </svg>
);
const IconeTema = () => (
  <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true">
    <circle cx="12" cy="12" r="8" />
    <path d="M12 4a8 8 0 0 1 0 16z" fill="currentColor" />
  </svg>
);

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
  return (
    <header className="flex flex-wrap items-center gap-2.5 border-b border-line bg-panel px-3.5 py-2.5">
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
        className="flex max-w-[360px] min-w-[140px] flex-1 max-sm:max-w-[34px] max-sm:min-w-[34px] max-sm:justify-center max-sm:px-0 items-center gap-2 rounded-lg border border-line bg-bg px-2.5 py-1.5 text-left text-[13px] text-fg-3"
      >
        <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true">
          <circle cx="11" cy="11" r="7" />
          <path d="m20 20-3.5-3.5" />
        </svg>
        <span className="flex-1 truncate max-sm:hidden">Buscar projeto</span>
        <span className="kbd max-sm:hidden">Ctrl K</span>
      </button>

      {!props.conectado && (
        <span role="status" className="text-xs text-err">
          {props.carregado ? "Desconectado. Tentando de novo." : "Conectando."}
        </span>
      )}

      <span className="flex-1" />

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
                <span className="flex-1">
                  {p.nome} ({NOME_PROVEDOR[p.provedor]})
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
    </header>
  );
}
