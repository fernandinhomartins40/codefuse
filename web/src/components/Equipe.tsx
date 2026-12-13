import { useState } from "react";
import { ChevronDown, FileCode, Plus, UserRound } from "lucide-react";
import type { AgenteResumo, PerfilResumo, ProjetoResumo, Provedor, Status } from "../../../src/tipos";
import { contaCompleta, NOME_PROVEDOR, primeiroPedido, PROVEDORES } from "@/lib/projetos";
import { COR_AUTOR } from "./Conversa";
import { PedidoPermissao } from "./PedidoPermissao";

export const NOME_STATUS: Record<Status, string> = {
  parado: "Parado",
  trabalhando: "Trabalhando",
  aguardando_permissao: "Esperando você",
  pronto: "Pronto",
  pausado_limite: "Limite atingido",
  em_espera: "Em espera",
  erro: "Erro",
};

/** Só o fim do caminho: o cartão é estreito. */
const fimDoCaminho = (f: string) => f.split(/[\\/]/).slice(-2).join("/");

function Cartao({ agente: a, conta, escolhido, onEscolher }: { agente: AgenteResumo; conta?: PerfilResumo; escolhido: boolean; onEscolher: () => void }) {
  const uso = conta?.usoPercentual;
  return (
    <button
      type="button"
      aria-pressed={escolhido}
      title={`Mostrar conta e ações do ${NOME_PROVEDOR[a.provedor]}`}
      onClick={onEscolher}
      className={`flex min-w-0 flex-col gap-1 rounded-xl border px-3 py-2.5 text-left ${escolhido ? "border-line-strong bg-raised" : "border-line bg-transparent hover:bg-raised"}`}
    >
      <span className="flex min-w-0 items-center gap-2">
        <span className={`dot s-${a.status} mt-0 shrink-0`} aria-hidden="true" />
        <span className={`text-sm font-semibold ${COR_AUTOR[a.provedor]}`}>{NOME_PROVEDOR[a.provedor]}</span>
        <span className="dica ml-auto shrink-0">{NOME_STATUS[a.status]}</span>
      </span>
      <span className="row-sub" title={a.atividade}>
        {a.atividade || "Sem tarefa agora"}
      </span>
      {a.arquivo && (
        <span className="flex min-w-0 items-center gap-1.5 font-mono text-xs text-fg-3" title={a.arquivo}>
          <FileCode size={12} aria-hidden="true" className="shrink-0" />
          <span className="truncate">{fimDoCaminho(a.arquivo)}</span>
        </span>
      )}
      <span className="flex min-w-0 items-center gap-1.5 text-xs text-fg-3">
        <UserRound size={12} aria-hidden="true" className="shrink-0" />
        <span className="truncate" title={conta ? contaCompleta(conta) : undefined}>
          {conta ? contaCompleta(conta) : a.perfil}
        </span>
        {uso !== undefined && (
          <span className="ml-auto flex shrink-0 items-center gap-1.5" title="Uso da conta">
            <span className={`meter${uso >= 80 ? " hot" : ""}`} aria-hidden="true">
              <i style={{ width: `${uso}%` }} />
            </span>
            <span className="font-mono">{uso}%</span>
          </span>
        )}
      </span>
    </button>
  );
}

/** Quadro Equipe agora: um cartão por IA e os pedidos de permissão de todas num cartão só. No celular, os cartões recolhem. */
export function EquipeAgora({
  projeto: p,
  escolhido,
  perfis,
  onEscolher,
  onResponder,
  onAdicionar,
  adicionando,
}: {
  projeto: ProjetoResumo;
  escolhido: Provedor;
  perfis: PerfilResumo[];
  onEscolher: (provedor: Provedor) => void;
  onResponder: (provedor: Provedor, pid: string, permitir: boolean, sempre?: boolean) => void;
  onAdicionar: () => void;
  adicionando: boolean;
}) {
  const [aberta, setAberta] = useState(false); // só vale no celular
  const [todosPedidos, setTodosPedidos] = useState(false); // celular: com mais de 1 pedido, só o principal fica à vista
  const trabalhando = p.agentes.filter((a) => a.status === "trabalhando").length;
  const pedidos = p.agentes.flatMap((a) => a.permissoes.map((pd) => ({ a, pd })));
  const principal = primeiroPedido(p, escolhido)?.pedido.id ?? pedidos[0]?.pd.id;
  const resumo = [trabalhando === 1 ? "1 trabalhando" : trabalhando ? `${trabalhando} trabalhando` : "", `${p.agentes.length} ${p.agentes.length === 1 ? "IA" : "IAs"}`]
    .filter(Boolean)
    .join(" · ");

  return (
    <section aria-label="Equipe agora" className="flex flex-col gap-2.5 border-b border-line px-5 py-3 max-md:px-4">
      <div className="flex items-center gap-2">
        <button
          type="button"
          className="flex min-w-0 flex-1 items-center gap-2 border-0 bg-transparent p-0 text-left md:cursor-default max-md:min-h-11"
          aria-expanded={aberta}
          onClick={() => setAberta(!aberta)}
        >
          <span className="rotulo">Equipe agora</span>
          <span className="dica truncate">{resumo}</span>
          <ChevronDown size={16} aria-hidden="true" className={`ml-auto text-fg-3 md:hidden ${aberta ? "rotate-180" : ""}`} />
        </button>
        {p.agentes.length < PROVEDORES.length && (
          <button
            type="button"
            className="flex items-center gap-1 border-0 bg-transparent px-1 py-0 text-xs text-fg-2 hover:text-fg max-md:min-h-11"
            aria-expanded={adicionando}
            onClick={onAdicionar}
          >
            <Plus size={14} aria-hidden="true" />
            Adicionar IA
          </button>
        )}
      </div>
      <div className={`grid gap-2 sm:grid-cols-2 xl:grid-cols-3 ${aberta ? "" : "max-md:hidden"}`}>
          {p.agentes.map((a) => (
            <Cartao
              key={a.provedor}
              agente={a}
              conta={perfis.find((x) => x.id === a.perfil)}
              escolhido={a.provedor === escolhido}
              onEscolher={() => onEscolher(a.provedor)}
            />
          ))}
      </div>
      {pedidos.length > 0 && (
        <div role="group" aria-label="Precisa de você" className="flex flex-col gap-2">
          <span className="flex items-center gap-2">
            <span className="rotulo text-need">Precisa de você · {pedidos.length}</span>
            {pedidos.length > 1 && (
              <button
                type="button"
                className="ml-auto flex items-center gap-1 border-0 bg-transparent p-0 text-xs text-fg-2 md:hidden max-md:min-h-11"
                aria-expanded={todosPedidos}
                onClick={() => setTodosPedidos(!todosPedidos)}
              >
                {todosPedidos ? "Mostrar só o primeiro" : `Ver os outros ${pedidos.length - 1}`}
                <ChevronDown size={14} aria-hidden="true" className={todosPedidos ? "rotate-180" : undefined} />
              </button>
            )}
          </span>
          {pedidos.map(({ a, pd }) => (
            <PedidoPermissao
              key={pd.id}
              oculto={!todosPedidos && pd.id !== principal}
              pedido={pd}
              provedor={a.provedor}
              nome={<span className={COR_AUTOR[a.provedor]}>{NOME_PROVEDOR[a.provedor]}</span>}
              principal={pd.id === principal}
              onResponder={(ok, sempre) => onResponder(a.provedor, pd.id, ok, sempre)}
            />
          ))}
        </div>
      )}
    </section>
  );
}
