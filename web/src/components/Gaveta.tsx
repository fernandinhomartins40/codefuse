import { useEffect, useRef, type ReactNode } from "react";
import { X } from "lucide-react";
import type { AgenteResumo, EntradaLinha, Provedor } from "../../../src/tipos";
import { COR_IA } from "@/lib/nucleo";

/** Gaveta da direita (embaixo, no celular). `aberta`: o que ela mostra agora; sem ele, desliza para fora com o conteúdo. */
export function Gaveta({ aberta, titulo, marca, acao, onFechar, children }: { aberta?: string; titulo: string; marca?: ReactNode; acao?: ReactNode; onFechar: () => void; children: ReactNode }) {
  const ultimo = useRef<{ titulo: string; marca?: ReactNode; acao?: ReactNode; children: ReactNode } | null>(null);
  if (aberta) ultimo.current = { titulo, marca, acao, children };
  const c = ultimo.current;
  const fechar = useRef<HTMLButtonElement>(null);
  const aoFechar = useRef(onFechar);
  aoFechar.current = onFechar;
  const estaAberta = !!aberta;
  useEffect(() => {
    if (!estaAberta) return;
    const volta = document.activeElement as HTMLElement | null;
    fechar.current?.focus();
    const tecla = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      e.stopImmediatePropagation(); // Esc fecha a gaveta antes de negar um pedido
      aoFechar.current();
    };
    window.addEventListener("keydown", tecla, true);
    return () => {
      window.removeEventListener("keydown", tecla, true);
      volta?.focus?.();
    };
  }, [estaAberta]);
  return (
    <>
      <div className="veu" data-aberta={estaAberta} onClick={onFechar} aria-hidden="true" />
      <aside className="gaveta" data-aberta={estaAberta} aria-hidden={!estaAberta} aria-label={c?.titulo}>
        {c && (
          <>
            <div className="cabeca">
              {c.marca}
              <h2>{c.titulo}</h2>
              {c.acao}
              <button type="button" className="redondo" ref={fechar} aria-label="Fechar" onClick={onFechar}>
                <X size={18} aria-hidden="true" />
              </button>
            </div>
            {c.children}
          </>
        )}
      </aside>
    </>
  );
}

export const PontoIa = ({ ia, ativa = false }: { ia: Provedor; ativa?: boolean }) => (
  <i className={`ponto-ia${ativa ? " ativa" : ""}`} style={{ background: `rgb(${COR_IA[ia]})`, color: `rgb(${COR_IA[ia]})` }} aria-hidden="true" />
);

const VERBO: Record<string, string> = { Read: "Leu", Edit: "Editou", MultiEdit: "Editou", Write: "Escreveu", Bash: "Rodou", PowerShell: "Rodou", shell: "Rodou", Grep: "Procurou", Glob: "Procurou", WebFetch: "Abriu", WebSearch: "Pesquisou", apply_patch: "Alterou arquivos", TodoWrite: "Atualizou a lista de tarefas" };
/** "Edit C:\...\Inicio.tsx" -> "Editou" + "Inicio.tsx". */
function passo(e: EntradaLinha): { texto: string; codigo?: string } {
  const [nome, ...resto] = e.texto.split(" ");
  const entrada = resto.join(" ").split("\n")[0];
  const curto = e.arquivo?.split(/[\\/]/).pop() ?? (/[\\/]/.test(entrada) && !/[ *]/.test(entrada) ? entrada.split(/[\\/]/).pop()! : entrada);
  const verbo = VERBO[nome] ?? (/gerar_(imagem|video)/.test(nome) ? "Gerou mídia" : `Usou ${nome}`);
  return { texto: verbo, codigo: ["TodoWrite", "apply_patch"].includes(nome) ? undefined : curto || undefined };
}

/** O que a IA fez por último e o que faz agora. */
export function PassosDaIa({ agente: a, linha }: { agente: AgenteResumo; linha: EntradaLinha[] }) {
  const feitos = linha
    .filter((e) => e.agente === a.provedor && e.autor !== "coordenador" && (e.detalhe || (e.tipo === "claude" && e.texto.trim())))
    .slice(-9)
    .map((e) => (e.detalhe ? passo(e) : { texto: e.texto.split("\n")[0].slice(0, 160), codigo: undefined }));
  const pedido = a.permissoes[0];
  const agora = pedido ? { texto: "Esperando você para rodar", codigo: pedido.resumo.split("\n")[0] } : a.status === "trabalhando" ? { texto: a.atividade || "Trabalhando", codigo: undefined } : undefined;
  return (
    <>
      {feitos.map((f, i) => (
        <div key={i} className="passo">
          {f.texto} {f.codigo && <code>{f.codigo}</code>}
        </div>
      ))}
      {agora ? (
        <div className="passo agora">
          {agora.texto} {agora.codigo && <code>{agora.codigo}</code>}
        </div>
      ) : (
        <div className="passo">{feitos.length ? "Sem tarefa agora" : "Nenhum passo ainda"}</div>
      )}
    </>
  );
}
