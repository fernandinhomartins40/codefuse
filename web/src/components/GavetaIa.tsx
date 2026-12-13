import { useEffect, useState } from "react";
import { Check, ChevronRight, Square } from "lucide-react";
import type { AgenteResumo, EntradaLinha, PerfilResumo, ProjetoResumo } from "../../../src/tipos";
import { CONFIRMA, CopiaIsolada, FormCobranca } from "./FormulariosProjeto";
import { PassosDaIa } from "./Gaveta";
import { api, mostrarErro, post } from "@/lib/socket";
import { agenteOcupado, NOME_PROVEDOR, quemEhConta, rotaAgente } from "@/lib/projetos";

/** Tudo de uma IA do projeto: o que fez, a conta e as ações. Só aparece quando o dono toca nela. */
export function GavetaIa({
  projeto: p,
  agente: a,
  perfis,
  linha,
  onPassar,
  onEntrar,
  onContas,
  onFechar,
}: {
  projeto: ProjetoResumo;
  agente: AgenteResumo;
  perfis: PerfilResumo[];
  linha: EntradaLinha[];
  onPassar: (outro: AgenteResumo) => void;
  onEntrar: (perfilId: string) => void;
  onContas: () => void;
  onFechar: () => void;
}) {
  const [trocando, setTrocando] = useState(false);
  const [pendente, setPendente] = useState<PerfilResumo | null>(null); // conta tocada, à espera da confirmação
  const [pedindo, setPedindo] = useState<"cobranca" | "remover" | null>(null);
  const [copia, setCopia] = useState<"juntar" | "descartar" | null>(null);
  const base = rotaAgente(p.id, a.provedor);
  const nome = NOME_PROVEDOR[a.provedor];
  const travado = agenteOcupado(a);
  const contas = perfis.filter((x) => x.provedor === a.provedor);
  const atual = contas.find((x) => x.id === a.perfil);
  const outros = p.agentes.filter((x) => x !== a);
  const uso = atual?.usoPercentual;

  // Começou a trabalhar com a troca por confirmar: ela só vale com a IA parada.
  useEffect(() => {
    if (!travado) return;
    setPendente(null);
    setTrocando(false);
    setCopia(null);
  }, [travado]);

  return (
    <div className="faixas">
      {travado && (
        <button type="button" className="botao mb-3 w-full" onClick={() => void post(`${base}/parar`)}>
          <Square size={13} aria-hidden="true" /> Parar o {nome}
        </button>
      )}

      <section className="faixa" aria-label="Passos">
        <PassosDaIa agente={a} linha={linha} />
      </section>

      <section className="faixa" aria-label="Conta">
        <header>
          <b>Conta</b>
          {a.cobranca === "api" && <span>Cobrada pela chave de API</span>}
        </header>
        {!contas.length ? (
          <button type="button" className="botao" onClick={onContas}>
            Conectar conta do {nome}
          </button>
        ) : (
          <div className="opcoes">
            {(trocando ? contas : atual ? [atual] : []).map((c) => (
              <button
                key={c.id}
                type="button"
                className="opcao"
                aria-checked={c.id === a.perfil}
                role="radio"
                disabled={travado && trocando}
                onClick={() => {
                  if (travado) return;
                  if (c.logado === false) return onEntrar(c.id);
                  if (!trocando) return setTrocando(true);
                  setPendente(c.id === a.perfil ? null : c);
                }}
              >
                <span>
                  <b>{c.nome}</b>
                  <small>{[c.logado === false ? "Sem login. Toque para entrar" : quemEhConta(c), c.usoPercentual === undefined ? "" : `${Math.round(c.usoPercentual)}% usado`].filter(Boolean).join(", ")}</small>
                </span>
                {trocando && c.id === a.perfil && <Check size={16} aria-hidden="true" />}
              </button>
            ))}
            {!trocando && (contas.length > 1 || !atual) && (
              <button type="button" className="ligacao" disabled={travado} title={travado ? `Pare o ${nome} para trocar a conta` : undefined} onClick={() => setTrocando(true)}>
                {atual ? "Trocar a conta" : "Escolher a conta"}
              </button>
            )}
          </div>
        )}
        {uso !== undefined && (
          <div className="uso" role="img" aria-label={`${Math.round(uso)}% da conta usada`}>
            <i className={uso >= 80 ? "alto" : undefined} style={{ width: `${Math.min(100, uso)}%` }} />
          </div>
        )}
        {pendente && (
          <div className={`${CONFIRMA} mt-2`} role="group" aria-label="Confirmar troca de conta">
            Usar {pendente.nome} no {p.nome}? {a.provedor === "antigravity" ? "A conversa recomeça: o Antigravity não copia conversa." : "A conversa continua de onde parou."}
            <div className="mt-3 flex gap-2">
              <button
                type="button"
                className="botao claro"
                onClick={async () => {
                  if (await post(`${base}/perfil`, { perfil: pendente.id })) setPendente(null), setTrocando(false);
                }}
              >
                Trocar
              </button>
              <button type="button" className="botao" onClick={() => setPendente(null)}>
                Cancelar
              </button>
            </div>
          </div>
        )}
      </section>

      {a.isolado && (
        <section className="faixa">
          <CopiaIsolada projetoId={p.id} agente={a} confirma={copia} setConfirma={setCopia} />
        </section>
      )}

      <section className="faixa acoes-ia" aria-label="Ações">
        {outros.map((o) => (
          <button key={o.provedor} type="button" disabled={!a.ultimoResumo} onClick={() => onPassar(o)}>
            Passar o trabalho para o {NOME_PROVEDOR[o.provedor]} <ChevronRight size={16} aria-hidden="true" />
          </button>
        ))}
        <button type="button" disabled={travado} onClick={async () => (await post(`${base}/nova-conversa`)) && onFechar()}>
          Começar conversa nova <ChevronRight size={16} aria-hidden="true" />
        </button>
        <button type="button" disabled={travado} aria-expanded={pedindo === "cobranca"} onClick={() => setPedindo(pedindo === "cobranca" ? null : "cobranca")}>
          Cobrança <ChevronRight size={16} aria-hidden="true" />
        </button>
        {pedindo === "cobranca" && <FormCobranca rota={`${base}/cobranca`} agente={a} onFechar={() => setPedindo(null)} />}
        {outros.length > 0 && (
          <button type="button" disabled={travado} aria-expanded={pedindo === "remover"} onClick={() => setPedindo(pedindo === "remover" ? null : "remover")}>
            Tirar o {nome} do projeto <ChevronRight size={16} aria-hidden="true" />
          </button>
        )}
        {pedindo === "remover" && (
          <div className={CONFIRMA} role="group" aria-label="Confirmar remoção">
            A pasta do projeto fica como está{a.isolado ? " e a cópia isolada continua no disco" : ""}.
            <div className="mt-3 flex gap-2">
              <button
                type="button"
                className="botao claro"
                onClick={async () => {
                  const r = await api("DELETE", base);
                  if (r.ok) onFechar();
                  else mostrarErro(r.erro);
                }}
              >
                Tirar o {nome}
              </button>
              <button type="button" className="botao" onClick={() => setPedindo(null)}>
                Cancelar
              </button>
            </div>
          </div>
        )}
      </section>
    </div>
  );
}
