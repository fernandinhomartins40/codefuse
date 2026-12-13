import { useState } from "react";
import { Ban, Circle, CircleCheck, CircleDot, Plus, Trash2, type LucideIcon } from "lucide-react";
import type { EstadoTarefa, Provedor, Tarefa } from "../../../src/tipos";
import { Button } from "@/components/ui/button";
import { api, mostrarErro } from "@/lib/socket";
import { NOME_PROVEDOR } from "@/lib/projetos";
import type { Plano as DadosPlano } from "@/lib/plano";

// A ordem dos grupos é a de "onde parei": o que anda, o que falta, o que trava, o que acabou.
const ESTADOS: { estado: EstadoTarefa; nome: string; Icone: LucideIcon; cor: string }[] = [
  { estado: "fazendo", nome: "Fazendo", Icone: CircleDot, cor: "text-work" },
  { estado: "falta", nome: "Falta", Icone: Circle, cor: "text-fg-3" },
  { estado: "bloqueado", nome: "Bloqueado", Icone: Ban, cor: "text-err" },
  { estado: "feito", nome: "Feito", Icone: CircleCheck, cor: "text-done" },
];
const ALVO = "min-h-11"; // 44 px de toque

/** Aba Plano: tarefas do projeto, editáveis à mão. */
export function Plano({
  projetoId,
  provedores,
  plano,
  recarregar,
}: {
  projetoId: string;
  provedores: Provedor[]; // as IAs do projeto, para escolher a responsável
  plano: DadosPlano | null;
  recarregar: () => void;
}) {
  const [titulo, setTitulo] = useState("");
  const [provedor, setProvedor] = useState<Provedor | "">("");
  const rota = `/projetos/${projetoId}/plano`;

  async function mudar(metodo: string, caminho: string, corpo?: unknown) {
    const r = await api(metodo, caminho, corpo);
    if (!r.ok) mostrarErro(r.erro);
    recarregar();
    return r.ok;
  }

  if (!plano) return <p className="dica px-5 py-4">Carregando o plano.</p>;

  return (
    <div className="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto px-5 py-4">
      <p className="m-0 text-[13px] text-fg-2" role="status">
        {plano.resumo}
      </p>

      <form
        className="flex flex-col gap-2 sm:flex-row sm:items-center"
        onSubmit={async (e) => {
          e.preventDefault();
          if (await mudar("POST", rota, { titulo, ...(provedor && { provedor }) })) setTitulo("");
        }}
      >
        <input
          className={`campo min-w-0 flex-1 ${ALVO}`}
          aria-label="Nova tarefa"
          placeholder="Nova tarefa"
          autoComplete="off"
          maxLength={200}
          value={titulo}
          onChange={(e) => setTitulo(e.target.value)}
        />
        <SeletorIa className={ALVO} provedores={provedores} valor={provedor} onMudar={setProvedor} />
        <Button type="submit" variant="solido" className={ALVO} disabled={!titulo.trim()}>
          <Plus size={16} aria-hidden="true" />
          Adicionar
        </Button>
      </form>

      {ESTADOS.map(({ estado, nome, Icone, cor }) => {
        const tarefas = plano.tarefas.filter((t) => t.estado === estado);
        if (!tarefas.length) return null;
        return (
          <section key={estado} aria-label={nome} className="flex flex-col gap-2">
            <h2 className="m-0 flex items-center gap-1.5 text-[13px] font-semibold text-fg-2">
              <Icone size={15} className={cor} aria-hidden="true" />
              {nome}
              <span className="font-mono text-xs font-normal text-fg-3">{tarefas.length}</span>
            </h2>
            <ul className="m-0 flex list-none flex-col gap-2 p-0">
              {tarefas.map((t) => (
                <LinhaTarefa key={`${t.id}:${t.atualizadaEm}`} tarefa={t} provedores={provedores} rota={`${rota}/${t.id}`} mudar={mudar} />
              ))}
            </ul>
          </section>
        );
      })}
    </div>
  );
}

function SeletorIa({
  provedores,
  valor,
  onMudar,
  className = "",
}: {
  provedores: Provedor[];
  valor: Provedor | "";
  onMudar: (p: Provedor | "") => void;
  className?: string;
}) {
  // A IA já escolhida continua na lista mesmo se saiu do projeto.
  const opcoes = valor && !provedores.includes(valor) ? [...provedores, valor] : provedores;
  return (
    <select className={`campo shrink-0 ${className}`} aria-label="IA responsável" value={valor} onChange={(e) => onMudar(e.target.value as Provedor | "")}>
      <option value="">Sem IA</option>
      {opcoes.map((p) => (
        <option key={p} value={p}>
          {NOME_PROVEDOR[p]}
        </option>
      ))}
    </select>
  );
}

/** Uma tarefa: título e motivo gravam ao sair do campo; estado e IA, na hora. */
function LinhaTarefa({
  tarefa: t,
  provedores,
  rota,
  mudar,
}: {
  tarefa: Tarefa;
  provedores: Provedor[];
  rota: string;
  mudar: (metodo: string, caminho: string, corpo?: unknown) => Promise<boolean>;
}) {
  const [titulo, setTitulo] = useState(t.titulo);
  const [motivo, setMotivo] = useState(t.motivo ?? "");
  const salvarTitulo = () => {
    if (titulo.trim() && titulo.trim() !== t.titulo) void mudar("PATCH", rota, { titulo });
    else setTitulo(t.titulo);
  };
  const salvarMotivo = () => motivo.trim() !== (t.motivo ?? "") && void mudar("PATCH", rota, { motivo: motivo || null });

  return (
    <li className="flex flex-col gap-2 rounded-lg border border-line bg-panel p-2.5 sm:flex-row sm:flex-wrap sm:items-center">
      <input
        className={`campo min-w-0 flex-1 sm:basis-64 ${ALVO} ${t.estado === "feito" ? "text-fg-3 line-through" : ""}`}
        aria-label="Título da tarefa"
        maxLength={200}
        value={titulo}
        onChange={(e) => setTitulo(e.target.value)}
        onBlur={salvarTitulo}
        onKeyDown={(e) => e.key === "Enter" && e.currentTarget.blur()}
      />
      <div className="flex gap-2">
        <select
          className={`campo min-w-0 flex-1 ${ALVO}`}
          aria-label="Estado"
          value={t.estado}
          onChange={(e) => void mudar("PATCH", rota, { estado: e.target.value })}
        >
          {ESTADOS.map((x) => (
            <option key={x.estado} value={x.estado}>
              {x.nome}
            </option>
          ))}
        </select>
        <SeletorIa
          className={`flex-1 ${ALVO}`}
          provedores={provedores}
          valor={t.provedor ?? ""}
          onMudar={(p) => void mudar("PATCH", rota, { provedor: p || null })}
        />
        <button
          type="button"
          className={`iconbtn shrink-0 ${ALVO} min-w-11 hover:text-err`}
          aria-label={`Apagar ${t.titulo}`}
          title="Apagar tarefa"
          onClick={() => void mudar("DELETE", rota)}
        >
          <Trash2 size={16} aria-hidden="true" />
        </button>
      </div>
      {t.estado === "bloqueado" && (
        <input
          className={`campo min-w-0 basis-full ${ALVO}`}
          aria-label="Motivo do bloqueio"
          placeholder="Motivo do bloqueio"
          maxLength={500}
          value={motivo}
          onChange={(e) => setMotivo(e.target.value)}
          onBlur={salvarMotivo}
          onKeyDown={(e) => e.key === "Enter" && e.currentTarget.blur()}
        />
      )}
    </li>
  );
}
