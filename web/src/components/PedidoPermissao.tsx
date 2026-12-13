import type { ReactNode } from "react";
import type { PermissaoResumo, Provedor } from "../../../src/tipos";
import { Button } from "@/components/ui/button";

/** Cada motor nomeia a ferramenta do seu jeito: Bash, shell e apply_patch; o Antigravity manda um título pronto. */
function titulo(ferramenta: string, provedor: Provedor) {
  if (ferramenta === "Bash" || ferramenta === "shell") return "Quer rodar um comando";
  if (ferramenta === "apply_patch") return "Quer alterar arquivos";
  return provedor === "antigravity" ? ferramenta : `Quer usar ${ferramenta}`;
}

export function PedidoPermissao(props: {
  pedido: PermissaoResumo;
  provedor: Provedor;
  nome?: ReactNode; // quem pede, quando há mais de uma IA à vista
  principal: boolean; // só o primeiro pedido tem o botão sólido
  oculto?: boolean; // celular: recolhido atrás de "Ver os outros"
  onResponder: (permitir: boolean, sempre?: boolean) => void;
}) {
  const { pedido } = props;
  return (
    <div
      data-pid={pedido.id}
      role="group"
      aria-label={`Pedido de permissão: ${pedido.ferramenta}`}
      className={`flex max-w-[560px] flex-col gap-2.5 rounded-xl border border-need bg-need-bg px-3.5 py-3 max-md:gap-1.5 max-md:px-3 max-md:py-2 ${props.oculto ? "max-md:hidden" : ""}`}
    >
      <div className="text-[13px] font-medium text-need">
        {props.nome && <>{props.nome} · </>}
        {titulo(pedido.ferramenta, props.provedor)}
      </div>
      <div className="cmd max-md:max-h-[54px] max-md:overflow-y-hidden" title={pedido.resumo}>
        {pedido.resumo}
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <Button variant={props.principal ? "solido" : "contorno"} onClick={() => props.onResponder(true)}>
          Permitir
        </Button>
        <Button onClick={() => props.onResponder(false)}>Negar</Button>
        {pedido.podeSempre && <Button onClick={() => props.onResponder(true, true)}>Sempre neste projeto</Button>}
        {props.principal && <span className="dica max-md:hidden">Enter permite · Esc nega</span>}
      </div>
    </div>
  );
}
