import type { PermissaoResumo } from "../../../src/tipos";
import { Button } from "@/components/ui/button";

export function PedidoPermissao(props: {
  pedido: PermissaoResumo;
  principal: boolean; // só o primeiro pedido tem o botão sólido
  onResponder: (permitir: boolean, sempre?: boolean) => void;
}) {
  const { pedido } = props;
  return (
    <div
      data-pid={pedido.id}
      role="group"
      aria-label={`Pedido de permissão: ${pedido.ferramenta}`}
      className="flex max-w-[560px] flex-col gap-2.5 rounded-xl border border-need bg-need-bg px-3.5 py-3"
    >
      <div className="text-[13px] font-medium text-need">
        {pedido.ferramenta === "Bash" ? "Quer rodar um comando" : `Quer usar ${pedido.ferramenta}`}
      </div>
      <div className="cmd">{pedido.resumo}</div>
      <div className="flex flex-wrap items-center gap-2">
        <Button variant={props.principal ? "solido" : "contorno"} onClick={() => props.onResponder(true)}>
          Permitir
        </Button>
        <Button onClick={() => props.onResponder(false)}>Negar</Button>
        {pedido.podeSempre && <Button onClick={() => props.onResponder(true, true)}>Sempre neste projeto</Button>}
        {props.principal && <span className="dica">Enter permite · Esc nega</span>}
      </div>
    </div>
  );
}
