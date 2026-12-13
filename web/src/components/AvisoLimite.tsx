import { useState } from "react";
import type { AgenteResumo, PerfilResumo, ProjetoResumo } from "../../../src/tipos";
import { Button } from "@/components/ui/button";
import { Hourglass } from "lucide-react";
import { post } from "@/lib/socket";
import { contaCompleta, hora, NOME_PROVEDOR, rotaAgente } from "@/lib/projetos";
import type { Plano } from "@/lib/plano";

const MENSAGEM_RETOMADA = "Continue de onde parou.";

/** A pausa atual: a última entrada "Limite atingido" do log. Fechar o aviso vale só para ela. */
const chavePausa = (p: ProjetoResumo, a: AgenteResumo) => {
  const e = [...a.log].reverse().find((x) => x.tipo === "sistema" && x.texto.startsWith("Limite atingido"));
  return `aviso-limite:${p.id}:${a.provedor}:${e?.quando ?? a.pausadoAte ?? 0}`;
};

/** O que estava sendo feito: a tarefa do plano em andamento ou o último pedido. */
function tarefaAtual(a: AgenteResumo, plano: Plano | null) {
  const t = plano?.tarefas.find((x) => x.estado === "fazendo" && (!x.provedor || x.provedor === a.provedor));
  if (t) return t.titulo;
  return [...a.log].reverse().find((x) => x.tipo === "voce" && x.texto !== MENSAGEM_RETOMADA)?.texto;
}

/**
 * Aviso de limite. Só mostra as saídas: nada troca de conta sem o clique, e a lista segue a ordem das contas,
 * nunca o uso. Sem resposta, a retomada na mesma conta acontece sozinha.
 */
export function AvisoLimite({
  projeto: p,
  agente: a,
  perfis,
  plano,
  outros,
  onPassar,
}: {
  projeto: ProjetoResumo;
  agente: AgenteResumo;
  perfis: PerfilResumo[];
  plano: Plano | null;
  outros: AgenteResumo[];
  onPassar: (outro: AgenteResumo) => void;
}) {
  const chave = chavePausa(p, a);
  const [fechada, setFechada] = useState<string | null>(null);
  const contas = perfis.filter((x) => x.provedor === a.provedor);
  const atual = contas.find((x) => x.id === a.perfil);
  const nomeAtual = atual?.nome ?? a.perfil;
  const base = rotaAgente(p.id, a.provedor);
  const tarefa = tarefaAtual(a, plano);

  if (fechada === chave || localStorage.getItem(chave) === "1") {
    return (
      <div className="flex flex-col items-start gap-2 text-[13px]">
        <p className="dica m-0 text-[13px]">
          {a.pausadoAte
            ? `Retoma sozinho às ${hora(a.pausadoAte)} com "Continue de onde parou", na conta ${nomeAtual}.`
            : `Limite atingido sem horário de renovação. Quando a conta renovar, use Retomar: segue na conta ${nomeAtual}.`}
        </p>
        <Button onClick={() => post(`${base}/retomar`)}>Retomar</Button>
      </div>
    );
  }

  const fechar = () => {
    localStorage.setItem(chave, "1");
    setFechada(chave);
  };

  return (
    <section
      role="alert"
      aria-label="Limite da conta atingido"
      className="flex flex-col gap-3 rounded-xl border border-need bg-need-bg px-4 py-3.5 text-[13px]"
    >
      <h2 className="m-0 flex items-center gap-2 text-[15px] font-semibold text-fg">
        <Hourglass size={16} className="shrink-0 text-need" aria-hidden="true" />
        Limite da conta {nomeAtual} atingido
      </h2>
      <dl className="m-0 grid grid-cols-[auto_minmax(0,1fr)] gap-x-3 gap-y-1 text-fg-2">
        <dt className="text-fg-3">Renova</dt>
        <dd className="m-0 text-fg">{a.pausadoAte ? `às ${hora(a.pausadoAte)}` : "sem horário informado"}</dd>
        {tarefa && (
          <>
            <dt className="text-fg-3">Tarefa</dt>
            <dd className="m-0 line-clamp-2 text-fg" title={tarefa}>
              {tarefa}
            </dd>
          </>
        )}
      </dl>
      <div className="flex flex-col gap-1">
        <span className="rotulo">Contas do {NOME_PROVEDOR[a.provedor]}</span>
        <ul className="m-0 flex list-none flex-col gap-1 p-0">
          {contas.map((x) => (
            <li key={x.id} className="flex items-center justify-between gap-3 border-b border-line py-1 last:border-0">
              <span className="min-w-0 truncate text-fg" title={contaCompleta(x)}>
                {contaCompleta(x)}
                {x.id === a.perfil ? <span className="dica"> · atual</span> : x.logado === false ? <span className="dica"> · sem login</span> : null}
              </span>
              <span className="shrink-0 font-mono text-xs text-fg-2" aria-label={`Uso da conta ${x.nome}`}>
                {x.usoPercentual === undefined ? "uso —" : `uso ${Math.round(x.usoPercentual)}%`}
              </span>
            </li>
          ))}
        </ul>
      </div>
      <div className="flex flex-wrap gap-2">
        {contas
          .filter((x) => x.id !== a.perfil && x.logado !== false)
          .map((x) => (
            <Button key={x.id} className="max-md:min-h-11" onClick={() => post(`${base}/continuar-em`, { perfil: x.id })}>
              Continuar em {x.nome}
            </Button>
          ))}
        {outros.map((o) => (
          <Button key={o.provedor} className="max-md:min-h-11" disabled={!a.ultimoResumo} onClick={() => onPassar(o)}>
            Passar para {NOME_PROVEDOR[o.provedor]}
          </Button>
        ))}
        <Button className="max-md:min-h-11" onClick={fechar}>
          Esperar renovar
        </Button>
      </div>
      {outros.length === 0 && <p className="dica m-0">Para passar a outra IA, use Adicionar IA no quadro Equipe agora.</p>}
    </section>
  );
}

/** Destaque na lista de projetos: algum agente parou por limite. Abrir o projeto mostra as saídas. */
export function SeloLimite({ projeto: p }: { projeto: ProjetoResumo }) {
  const a = p.agentes.find((x) => x.status === "pausado_limite");
  if (!a) return null;
  const ia = p.agentes.length > 1 ? ` do ${NOME_PROVEDOR[a.provedor]}` : "";
  return (
    <span className="mt-1.5 flex items-center gap-1.5 rounded-md border border-need bg-need-bg px-2 py-1 text-xs text-need">
      <Hourglass size={12} className="shrink-0" aria-hidden="true" />
      <span className="truncate">Limite{ia}. Escolha a conta</span>
    </span>
  );
}
