import { useEffect, useRef, useState, type ReactNode } from "react";
import type { PerfilResumo, ProjetoResumo } from "../../../src/tipos";
import { Button } from "@/components/ui/button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { Conversa } from "./Conversa";
import { PedidoPermissao } from "./PedidoPermissao";
import { api, mostrarErro, post } from "@/lib/socket";
import { hora, ocupado } from "@/lib/projetos";

async function apagar(rota: string) {
  const r = await api("DELETE", rota);
  if (!r.ok) mostrarErro(r.erro);
  return r.ok;
}

export function responder(projetoId: string, pid: string, permitir: boolean, sempre = false) {
  return post(`/projetos/${projetoId}/permissao/${pid}`, { permitir, sempre });
}

export function ProjetoAberto({
  projeto: p,
  perfis,
  faixaVoz,
  botaoMic,
  paraAssistente,
  acaoNaFaixa = false,
  onEditar,
  onRemovido,
  onEntrar,
}: {
  projeto: ProjetoResumo;
  perfis: PerfilResumo[];
  faixaVoz?: ReactNode; // RF-18: faixa acima do campo
  botaoMic?: ReactNode; // RF-18: microfone do campo (não é o liga/desliga dos avisos no topo)
  paraAssistente?: (texto: string) => void; // o mesmo campo pode escrever para o assistente de voz
  acaoNaFaixa?: boolean; // a faixa do assistente já mostra um botão sólido
  onEditar?: () => void;
  onRemovido?: () => void;
  onEntrar?: (perfilId: string) => void; // conta sem login no seletor leva ao login
}) {
  const [removendo, setRemovendo] = useState(false);
  const [contaPendente, setContaPendente] = useState<string | null>(null);
  const [editandoCobranca, setEditandoCobranca] = useState(false);
  const [logCompleto, setLogCompleto] = useState(false);
  const [texto, setTexto] = useState("");
  const [destino, setDestino] = useState<"projeto" | "assistente">("projeto");
  const conversaRef = useRef<HTMLDivElement>(null);
  const focoNaCobranca = useRef(false); // o foco vai para o formulário, não volta ao botão ⋯
  const travado = ocupado(p);
  const base = `/projetos/${p.id}`;
  const nomePerfil = (id: string) => perfis.find((x) => x.id === id)?.nome ?? id;
  // Um botão sólido por vez: Enviar só é sólido quando nada mais pede ação.
  const outraAcao = acaoNaFaixa || p.permissoes.length > 0 || p.status === "erro" || contaPendente !== null || editandoCobranca || removendo;

  // Começou a trabalhar com a troca por confirmar: a troca só vale com o projeto parado.
  useEffect(() => {
    if (travado) {
      setContaPendente(null);
      setRemovendo(false);
    }
  }, [travado]);

  useEffect(() => {
    const c = conversaRef.current;
    if (c) c.scrollTop = c.scrollHeight;
  }, [p.log.length, p.permissoes.length, p.status, logCompleto]);

  async function enviar(t: string) {
    if (!t.trim()) return;
    if (destino === "assistente" && paraAssistente) {
      paraAssistente(t.trim());
      return setTexto("");
    }
    if (await post(`${base}/mensagem`, { texto: t.trim() })) setTexto("");
  }

  async function trocarConta() {
    if (contaPendente && (await post(`${base}/perfil`, { perfil: contaPendente }))) setContaPendente(null);
  }

  return (
    <main className="flex min-h-0 min-w-0 flex-1 flex-col">
      <div className="flex flex-wrap items-center gap-x-4 gap-y-2.5 border-b border-line px-5 py-3.5">
        <div className="flex min-w-0 flex-1 flex-col gap-0.5">
          <h1 className="m-0 flex items-center gap-2 truncate text-[22px] leading-tight font-semibold tracking-[-0.02em]">
            <span className="truncate">{p.nome}</span>
            {p.cobranca === "api" && (
              <span className="kbd" title="Cobrado pela chave de API deste projeto">
                API
              </span>
            )}
          </h1>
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
            onChange={(e) => {
              const v = e.target.value;
              if (onEntrar && !perfis.find((x) => x.id === v)?.logado) return onEntrar(v);
              setContaPendente(v === p.perfil ? null : v);
            }}
          >
            {perfis.map((x) => (
              <option key={x.id} value={x.id} className="bg-panel">
                {x.nome}
                {x.logado ? "" : onEntrar ? " (sem login — Entrar)" : " (sem login)"}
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
          <DropdownMenuContent
            align="end"
            onCloseAutoFocus={(e) => {
              if (!focoNaCobranca.current) return;
              focoNaCobranca.current = false;
              e.preventDefault();
              // Depois do menu desmontar; antes disso o foco preso no menu se perde.
              setTimeout(() => document.querySelector<HTMLInputElement>('input[name="cobranca"]:checked')?.focus());
            }}
          >
            <DropdownMenuItem disabled={travado} onSelect={() => post(`${base}/nova-conversa`)}>
              Nova conversa
            </DropdownMenuItem>
            <DropdownMenuItem disabled={travado} onSelect={() => {
                focoNaCobranca.current = true;
                setEditandoCobranca(true);
              }}
            >
              Cobrança
            </DropdownMenuItem>
            {onEditar && (
              <DropdownMenuItem disabled={travado} onSelect={onEditar}>
                Editar
              </DropdownMenuItem>
            )}
            {onRemovido && (
              <DropdownMenuItem disabled={travado} onSelect={() => setRemovendo(true)}>
                Remover do painel
              </DropdownMenuItem>
            )}
          </DropdownMenuContent>
        </DropdownMenu>
        {editandoCobranca && <FormCobranca projeto={p} onFechar={() => setEditandoCobranca(false)} />}
        {removendo && (
          <div className="basis-full rounded-lg border border-line px-3 py-2.5 text-[13px] text-fg-2" role="group" aria-label="Confirmar remoção">
            Remover {p.nome} do painel? A pasta e os arquivos continuam no disco.
            <div className="mt-2 flex gap-2">
              <Button
                variant="solido"
                autoFocus
                onClick={async () => {
                  if (await apagar(base)) onRemovido?.();
                }}
              >
                Remover
              </Button>
              <Button onClick={() => setRemovendo(false)}>Cancelar</Button>
            </div>
          </div>
        )}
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

      {p.externa && (
        <div className="border-b border-line px-5 py-2 text-[13px] text-fg-2" role="status">
          <span className="font-semibold">Sessão aberta no VS Code</span>
          <span className="ml-2 font-mono text-xs text-fg-3">{hora(p.externa.quando)}</span>
          {p.externa.mensagem && <p className="m-0 mt-0.5 line-clamp-2 text-fg-3">{p.externa.mensagem}</p>}
        </div>
      )}

      <div ref={conversaRef} role="log" aria-label={`Conversa de ${p.nome}`} className="flex min-h-0 flex-1 flex-col gap-3.5 overflow-y-auto px-5 py-[18px]">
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
        {p.status === "em_espera" && (
          <div className="flex flex-col items-start gap-2 text-[13px]">
            <p className="dica m-0 text-[13px]">
              A conta {nomePerfil(p.perfil)} passou de 80% de uso. Projetos de prioridade maior seguem primeiro. A fila continua sozinha
              quando o uso cair abaixo de 80% ou a conta renovar, na mesma conta.
            </p>
            <Button onClick={() => post(`${base}/liberar`)}>Rodar mesmo assim</Button>
          </div>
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

      {faixaVoz}
      <form
        className="flex items-center gap-2 border-t border-line px-4 py-3"
        onSubmit={(e) => {
          e.preventDefault();
          void enviar(texto);
        }}
      >
        {paraAssistente && (
          <select
            className="campo shrink-0 py-1.5"
            aria-label="Destino da mensagem"
            value={destino}
            onChange={(e) => setDestino(e.target.value as "projeto" | "assistente")}
          >
            <option value="projeto">Projeto aberto</option>
            <option value="assistente">Assistente</option>
          </select>
        )}
        <input
          className="campo min-w-0 flex-1"
          aria-label={destino === "assistente" ? "Mensagem para o assistente" : `Mensagem para ${p.nome}`}
          placeholder={destino === "assistente" ? "Mensagem para o assistente" : `Mensagem para ${p.nome}`}
          autoComplete="off"
          value={texto}
          onChange={(e) => setTexto(e.target.value)}
        />
        {botaoMic}
        <Button type="submit" variant={outraAcao ? "contorno" : "solido"} disabled={!texto.trim()}>
          Enviar
        </Button>
      </form>
    </main>
  );
}

/** RF-16: assinatura ou chave de API. A chave vai direto ao servidor, que guarda no Gerenciador de Credenciais. */
function FormCobranca({ projeto: p, onFechar }: { projeto: ProjetoResumo; onFechar: () => void }) {
  const [modo, setModo] = useState(p.cobranca);
  const [chave, setChave] = useState("");
  const base = `/projetos/${p.id}/cobranca`;

  async function salvar() {
    const corpo = modo === "api" && chave.trim() ? { modo, chave: chave.trim() } : { modo };
    if (await post(base, corpo)) onFechar();
  }

  return (
    <form
      className="basis-full rounded-lg border border-line px-3 py-2.5 text-[13px] text-fg-2"
      aria-label="Cobrança do projeto"
      onSubmit={(e) => {
        e.preventDefault();
        void salvar();
      }}
    >
      <div className="flex flex-wrap gap-4">
        <label className="flex items-center gap-1.5">
          <input type="radio" name="cobranca" checked={modo === "assinatura"} onChange={() => setModo("assinatura")} />
          Assinatura da conta
        </label>
        <label className="flex items-center gap-1.5">
          <input type="radio" name="cobranca" checked={modo === "api"} onChange={() => setModo("api")} />
          Chave de API
        </label>
      </div>
      {modo === "api" && (
        <input
          type="password"
          className="campo mt-2 w-full"
          aria-label="Chave de API"
          placeholder={p.temChave ? "Chave salva. Deixe vazio para manter." : "sk-ant-..."}
          autoComplete="off"
          value={chave}
          onChange={(e) => setChave(e.target.value)}
        />
      )}
      <p className="dica m-0 mt-2">A chave fica no Gerenciador de Credenciais do Windows.</p>
      <div className="mt-2 flex flex-wrap gap-2">
        <Button type="submit" variant="solido" disabled={modo === "api" && !p.temChave && !chave.trim()}>
          Salvar
        </Button>
        <Button onClick={onFechar}>Cancelar</Button>
        {p.temChave && (
          <Button
            className="ml-auto"
            onClick={async () => {
              if (await post(base, { modo: "assinatura", esquecer: true })) onFechar();
            }}
          >
            {p.cobranca === "api" ? "Esquecer chave e usar assinatura" : "Esquecer chave"}
          </Button>
        )}
      </div>
    </form>
  );
}
