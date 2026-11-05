import { useEffect, useRef, useState } from "react";
import type { PerfilResumo, ProjetoResumo } from "../../../src/tipos";
import { Button } from "@/components/ui/button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { Conversa } from "./Conversa";
import { PedidoPermissao } from "./PedidoPermissao";
import { post } from "@/lib/socket";
import { hora, ocupado } from "@/lib/projetos";

export function responder(projetoId: string, pid: string, permitir: boolean, sempre = false) {
  return post(`/projetos/${projetoId}/permissao/${pid}`, { permitir, sempre });
}

export function ProjetoAberto({ projeto: p, perfis }: { projeto: ProjetoResumo; perfis: PerfilResumo[] }) {
  const [contaPendente, setContaPendente] = useState<string | null>(null);
  const [logCompleto, setLogCompleto] = useState(false);
  const [texto, setTexto] = useState("");
  const conversaRef = useRef<HTMLDivElement>(null);
  const travado = ocupado(p);
  const base = `/projetos/${p.id}`;
  const nomePerfil = (id: string) => perfis.find((x) => x.id === id)?.nome ?? id;
  // Um botão sólido por vez: Enviar só é sólido quando nada mais pede ação.
  const outraAcao = p.permissoes.length > 0 || p.status === "erro" || contaPendente !== null;

  useEffect(() => {
    const c = conversaRef.current;
    if (c) c.scrollTop = c.scrollHeight;
  }, [p.log.length, p.permissoes.length, p.status, logCompleto]);

  async function enviar(t: string) {
    if (!t.trim()) return;
    if (await post(`${base}/mensagem`, { texto: t.trim() })) setTexto("");
  }

  async function trocarConta() {
    if (contaPendente && (await post(`${base}/perfil`, { perfil: contaPendente }))) setContaPendente(null);
  }

  return (
    <main className="flex min-h-0 min-w-0 flex-1 flex-col">
      <div className="flex flex-wrap items-center gap-x-4 gap-y-2.5 border-b border-line px-5 py-3.5">
        <div className="flex min-w-0 flex-1 flex-col gap-0.5">
          <h1 className="m-0 truncate text-[22px] leading-tight font-semibold tracking-[-0.02em]">{p.nome}</h1>
          <span className="truncate font-mono text-xs text-fg-3" title={p.pasta}>
            {p.pasta}
          </span>
        </div>
        <label
          className="flex items-center gap-1.5 rounded-lg border border-line bg-bg px-2.5 py-1.5 text-[13px]"
          title={travado ? "Pare o projeto para trocar a conta" : "Conta usada por este projeto"}
        >
          <span className="dica">Conta</span>
          <select
            className="border-0 bg-transparent text-fg"
            disabled={travado}
            value={contaPendente ?? p.perfil}
            onChange={(e) => setContaPendente(e.target.value === p.perfil ? null : e.target.value)}
          >
            {perfis.map((x) => (
              <option key={x.id} value={x.id} className="bg-panel">
                {x.nome}
                {x.logado ? "" : " (sem login)"}
              </option>
            ))}
          </select>
        </label>
        {travado && (
          <Button onClick={() => post(`${base}/parar`)} title="Ctrl .">
            Parar
          </Button>
        )}
        <DropdownMenu>
          <DropdownMenuTrigger className="iconbtn" aria-label="Mais ações">
            <svg width="16" height="16" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
              <circle cx="5" cy="12" r="1.6" />
              <circle cx="12" cy="12" r="1.6" />
              <circle cx="19" cy="12" r="1.6" />
            </svg>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end">
            <DropdownMenuItem disabled={travado} onSelect={() => post(`${base}/nova-conversa`)}>
              Nova conversa
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
        {contaPendente && (
          <div className="basis-full rounded-lg border border-line px-3 py-2.5 text-[13px] text-fg-2" role="group" aria-label="Confirmar troca de conta">
            Trocar {p.nome} para a conta {nomePerfil(contaPendente)}? A conversa continua de onde parou.
            <div className="mt-2 flex gap-2">
              <Button variant="solido" onClick={trocarConta}>
                Trocar
              </Button>
              <Button onClick={() => setContaPendente(null)}>Cancelar</Button>
            </div>
          </div>
        )}
      </div>

      <div ref={conversaRef} className="flex min-h-0 flex-1 flex-col gap-3.5 overflow-y-auto px-5 py-[18px]">
        {p.log.length === 0 && <p className="dica">Nenhuma mensagem ainda. Escreva abaixo para começar.</p>}
        <Conversa log={p.log} logCompleto={logCompleto} />
        {p.permissoes.map((pd, i) => (
          <PedidoPermissao
            key={pd.id}
            pedido={pd}
            principal={i === 0}
            onResponder={(ok, sempre) => responder(p.id, pd.id, ok, sempre)}
          />
        ))}
        {p.status === "pausado_limite" && p.pausadoAte && (
          <p className="dica text-[13px]">
            Retoma sozinho às {hora(p.pausadoAte)} com "Continue de onde parou". Para seguir antes, ative créditos extras na conta ou use
            uma chave de API neste projeto.
          </p>
        )}
        {p.status === "erro" && (
          <div className="flex flex-wrap gap-2">
            <Button variant="solido" onClick={() => enviar("Corrija o erro e continue.")}>
              Pedir para corrigir
            </Button>
            {!logCompleto && <Button onClick={() => setLogCompleto(true)}>Ver log completo</Button>}
          </div>
        )}
        {p.filaPendente > 0 && (
          <p className="dica">{p.filaPendente === 1 ? "1 mensagem na fila" : `${p.filaPendente} mensagens na fila`}</p>
        )}
      </div>

      <form
        className="flex items-center gap-2 border-t border-line px-4 py-3"
        onSubmit={(e) => {
          e.preventDefault();
          void enviar(texto);
        }}
      >
        <input
          className="campo min-w-0 flex-1"
          aria-label={`Mensagem para ${p.nome}`}
          placeholder={`Mensagem para ${p.nome}`}
          autoComplete="off"
          value={texto}
          onChange={(e) => setTexto(e.target.value)}
        />
        <Button type="submit" variant={outraAcao ? "contorno" : "solido"} disabled={!texto.trim()}>
          Enviar
        </Button>
      </form>
    </main>
  );
}
