import type { PermissaoResumo, Provedor } from "../../../src/tipos";
import { NOME_PROVEDOR } from "@/lib/projetos";
import { PontoIa } from "./Gaveta";

/** Cada motor nomeia a ferramenta do seu jeito: Bash, shell e apply_patch; o Antigravity manda um título pronto. */
function titulo(ferramenta: string, provedor: Provedor) {
  if (["Bash", "PowerShell", "shell"].includes(ferramenta)) return "quer rodar";
  if (ferramenta === "apply_patch") return "quer alterar arquivos";
  return provedor === "antigravity" ? ferramenta : `quer usar ${ferramenta}`;
}

/** Pedido de permissão, preso acima da barra: sempre à vista, um por vez. */
export function PedidoPermissao({ pedido, provedor, outros, onResponder }: { pedido: PermissaoResumo; provedor: Provedor; outros: number; onResponder: (permitir: boolean, sempre?: boolean) => void }) {
  return (
    <div data-pid={pedido.id} role="group" aria-label={`Pedido de permissão: ${pedido.ferramenta}`} className="pedido">
      <div className="quem">
        <PontoIa ia={provedor} ativa />
        <b>{NOME_PROVEDOR[provedor]}</b> {titulo(pedido.ferramenta, provedor)}
        {outros > 0 && <span className="ml-auto">mais {outros}</span>}
      </div>
      <code title={pedido.resumo}>{pedido.resumo}</code>
      <div className="flex flex-wrap items-center gap-2">
        <button type="button" className="botao claro" title="Enter" onClick={() => onResponder(true)}>
          Permitir
        </button>
        <button type="button" className="botao" title="Esc" onClick={() => onResponder(false)}>
          Negar
        </button>
        {pedido.podeSempre && (
          <button type="button" className="botao" onClick={() => onResponder(true, true)}>
            Sempre neste projeto
          </button>
        )}
      </div>
    </div>
  );
}
