import { useEffect, useRef, useState, type ReactNode } from "react";
import type { AgenteResumo, PerfilResumo, ProjetoResumo, Provedor } from "../../../src/tipos";
import { Button } from "@/components/ui/button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { ArrowLeft, Image, ListTodo, MessagesSquare, MoreHorizontal, Video } from "lucide-react";
import { Conversa } from "./Conversa";
import { Plano } from "./Plano";
import { usePlano } from "@/lib/plano";
import { EquipeAgora } from "./Equipe";
import { AvisoLimite } from "./AvisoLimite";
import { api, mostrarErro, post, useLinha } from "@/lib/socket";
import { agenteOcupado, CHAVE_API, hora, naMesmaPasta, NOME_PROVEDOR, ocupado, PROVEDORES, rotaAgente } from "@/lib/projetos";

const CONFIRMA = "basis-full rounded-lg border border-line px-3 py-2.5 text-[13px] text-fg-2";

async function apagar(rota: string) {
  const r = await api("DELETE", rota);
  if (!r.ok) mostrarErro(r.erro);
  return r.ok;
}

export function responder(projetoId: string, provedor: Provedor, pid: string, permitir: boolean, sempre = false) {
  return post(`${rotaAgente(projetoId, provedor)}/permissao/${pid}`, { permitir, sempre });
}

/** @claude, @codex ou @antigravity em qualquer ponto; no começo, a menção sai do texto. */
const MENCAO = /(^|\s)@(claude|codex|antigravity)\b/i;
const MENCAO_PARCIAL = /(^|\s)@(\w*)$/;

const sufixoLogin = (x: PerfilResumo) => (x.logado === false ? " (sem login — Entrar)" : x.logado === null ? " (login desconhecido)" : "");

/** Mensagem para outra IA continuar ou revisar. O outro agente não vê a conversa deste: vai o resumo e onde está o trabalho. */
function textoPassagem(de: AgenteResumo) {
  const onde = de.isolado ? `\n\nO trabalho está na cópia isolada ${de.pasta}.` : "";
  return `O ${NOME_PROVEDOR[de.provedor]} trabalhou neste projeto. Último resumo dele:\n\n${de.ultimoResumo}${onde}\n\nContinue esse trabalho ou revise o que foi feito.`;
}

export function ProjetoAberto({
  projeto: p,
  agente: a,
  perfis,
  faixaVoz,
  botaoMic,
  paraAssistente,
  acaoNaFaixa = false,
  onAba,
  onEditar,
  onRemovido,
  onEntrar,
  onContas,
  onVoltar,
}: {
  projeto: ProjetoResumo;
  agente: AgenteResumo; // o do cartão escolhido no quadro Equipe agora: conta, cobrança e ações valem para ele
  perfis: PerfilResumo[];
  faixaVoz?: ReactNode; // RF-18: faixa acima do campo
  botaoMic?: ReactNode; // RF-18: microfone do campo (não é o liga/desliga dos avisos no topo)
  paraAssistente?: (texto: string) => void; // o mesmo campo pode escrever para o assistente de voz
  acaoNaFaixa?: boolean; // a faixa do assistente já mostra um botão sólido
  onAba: (provedor: Provedor) => void;
  onEditar?: () => void;
  onRemovido?: () => void;
  onEntrar?: (perfilId: string) => void; // conta sem login no seletor leva ao login
  onContas: () => void;
  onVoltar?: () => void; // celular: volta para a lista de projetos
}) {
  const [removendo, setRemovendo] = useState<"projeto" | "agente" | null>(null);
  const [contaPendente, setContaPendente] = useState<string | null>(null);
  const [editandoCobranca, setEditandoCobranca] = useState(false);
  const [vendoMidia, setVendoMidia] = useState(false);
  const [adicionando, setAdicionando] = useState(false);
  const [confirmaCopia, setConfirmaCopia] = useState<"juntar" | "descartar" | null>(null);
  const [logCompleto, setLogCompleto] = useState(false);
  const [texto, setTexto] = useState("");
  const [destino, setDestino] = useState<"projeto" | "assistente">("projeto");
  const [vendoPlano, setVendoPlano] = useState(false);
  const { plano, recarregar } = usePlano(p.id);
  const linha = useLinha(p.id);
  const conversaRef = useRef<HTMLDivElement>(null);
  const campoRef = useRef<HTMLInputElement>(null); // Ajustar leva ao campo de mensagem
  const focoNaCobranca = useRef(false); // o foco vai para o formulário, não volta ao botão ⋯
  const travado = agenteOcupado(a);
  const projetoTravado = ocupado(p);
  const base = rotaAgente(p.id, a.provedor);
  const nomeIa = NOME_PROVEDOR[a.provedor];
  const nomeAgente = p.agentes.length > 1 ? `${p.nome} (${nomeIa})` : p.nome;
  const nomePerfil = (id: string) => perfis.find((x) => x.id === id)?.nome ?? id;
  const contas = perfis.filter((x) => x.provedor === a.provedor);
  const contaExiste = contas.some((x) => x.id === a.perfil);
  const contaSemLogin = contas.find((x) => x.id === a.perfil)?.logado === false;
  // Os motores avisam "Conta ... sem login. Clique em Entrar na conta." no fim do turno com erro.
  const erroSemLogin = a.status === "erro" && (contaSemLogin || a.log.slice(-3).some((x) => x.texto.includes("sem login")));
  const outros = p.agentes.filter((x) => x !== a);
  const juntos = naMesmaPasta(p);
  // Um botão sólido por vez: Enviar só é sólido quando nada mais pede ação.
  const outraAcao =
    acaoNaFaixa ||
    p.permissoes.length > 0 ||
    a.status === "erro" ||
    contaPendente !== null ||
    editandoCobranca ||
    removendo !== null ||
    adicionando ||
    confirmaCopia !== null;

  const principal = p.agentes[0];
  const varios = p.agentes.length > 1;
  // Sugestão ao digitar @: as IAs do projeto que começam com o que já foi digitado.
  const parcial = texto.match(MENCAO_PARCIAL);
  const sugestoes = parcial ? p.agentes.filter((x) => x.provedor.startsWith(parcial[2].toLowerCase())) : [];
  const completar = (provedor: Provedor) => setTexto(texto.replace(MENCAO_PARCIAL, `$1@${provedor} `));

  // Outro cartão escolhido: confirmações e formulários eram do agente anterior.
  useEffect(() => {
    setContaPendente(null);
    setEditandoCobranca(false);
    setRemovendo(null);
    setConfirmaCopia(null);
  }, [a.provedor]);

  // Começou a trabalhar com a troca por confirmar: a troca só vale com o agente parado.
  useEffect(() => {
    if (travado) {
      setContaPendente(null);
      setConfirmaCopia(null);
    }
    if (projetoTravado) setRemovendo(null);
  }, [travado, projetoTravado]);

  useEffect(() => {
    const c = conversaRef.current;
    if (c) c.scrollTop = c.scrollHeight;
  }, [linha.length, a.status, logCompleto]);

  async function enviar(t: string) {
    if (!t.trim()) return;
    if (destino === "assistente" && paraAssistente) {
      paraAssistente(t.trim());
      return setTexto("");
    }
    // Sem menção vai ao coordenador (sem chave dele, à IA principal); com @, direto para aquela IA.
    const m = t.match(MENCAO);
    const alvo = m && (m[2].toLowerCase() as Provedor);
    if (alvo && !p.agentes.some((x) => x.provedor === alvo)) return mostrarErro(`O ${NOME_PROVEDOR[alvo]} não está neste projeto.`);
    const corpo = m && m.index === 0 ? t.replace(MENCAO, "").trim() : t.trim();
    if (!corpo) return;
    if (await post(alvo ? `${rotaAgente(p.id, alvo)}/mensagem` : `/projetos/${p.id}/mensagem`, { texto: corpo })) setTexto("");
  }

  async function trocarConta() {
    if (contaPendente && (await post(`${base}/perfil`, { perfil: contaPendente }))) setContaPendente(null);
  }

  async function passarPara(outro: AgenteResumo) {
    if (await post(`${rotaAgente(p.id, outro.provedor)}/mensagem`, { texto: textoPassagem(a) })) onAba(outro.provedor);
  }

  return (
    <main className="flex min-h-0 min-w-0 flex-1 flex-col">
      <div className="flex flex-wrap items-center gap-x-4 gap-y-2.5 border-b border-line px-5 pt-3.5 pb-3 max-md:gap-x-2 max-md:px-4 max-md:py-2">
        {onVoltar && (
          <button type="button" className="iconbtn -ml-2 border-0 md:hidden" aria-label="Voltar para os projetos" title="Voltar" onClick={onVoltar}>
            <ArrowLeft size={18} aria-hidden="true" />
          </button>
        )}
        <div className="flex min-w-0 flex-1 basis-48 flex-col gap-0.5 max-md:basis-0">
          <h1 className="m-0 flex items-center gap-2 truncate text-[22px] leading-tight max-md:text-lg font-semibold tracking-[-0.02em]">
            <span className="truncate">{p.nome}</span>
            {a.cobranca === "api" && (
              <span className="kbd" title={`${nomeIa} cobrado pela chave de API deste projeto`}>
                API
              </span>
            )}
          </h1>
          <span className="truncate font-mono text-xs text-fg-3 max-md:hidden" title={p.pasta}>
            {p.pasta}
          </span>
        </div>
        {contas.length ? (
          <label
            className="flex min-w-0 items-center gap-1.5 rounded-lg border border-line bg-bg px-2.5 py-1.5 text-[13px] max-md:order-last max-md:min-h-11 max-md:basis-full"
            title={travado ? "Pare o agente para trocar a conta" : `Conta do ${nomeIa} neste projeto`}
          >
            <span className="dica">Conta {nomeIa}</span>
            <select
              className="min-w-0 border-0 bg-transparent text-fg max-md:flex-1"
              disabled={travado}
              value={contaPendente ?? (contaExiste ? a.perfil : "")}
              onChange={(e) => {
                const v = e.target.value;
                if (onEntrar && contas.find((x) => x.id === v)?.logado === false) return onEntrar(v);
                setContaPendente(v === a.perfil ? null : v);
              }}
            >
              {!contaExiste && (
                <option value="" disabled className="bg-panel">
                  Escolha a conta
                </option>
              )}
              {contas.map((x) => (
                <option key={x.id} value={x.id} className="bg-panel">
                  {x.nome}
                  {sufixoLogin(x)}
                </option>
              ))}
            </select>
          </label>
        ) : (
          <button type="button" className="border-0 bg-transparent p-0 text-[13px] text-accent underline" onClick={onContas}>
            Conectar conta {nomeIa}
          </button>
        )}
        {/* Escolher de novo a conta já marcada não dispara onChange: o login dela fica neste botão. */}
        {contaSemLogin && !travado && !erroSemLogin && onEntrar && (
          <Button className="px-2.5 py-1 text-xs" onClick={() => onEntrar(a.perfil)}>
            Entrar na conta
          </Button>
        )}
        {travado && (
          <Button onClick={() => post(`${base}/parar`)} title="Ctrl .">
            Parar
          </Button>
        )}
        <DropdownMenu>
          <DropdownMenuTrigger className="iconbtn" aria-label="Mais ações">
            <MoreHorizontal size={16} aria-hidden="true" />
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
            <DropdownMenuItem
              disabled={travado}
              onSelect={() => {
                focoNaCobranca.current = true;
                setEditandoCobranca(true);
              }}
            >
              Cobrança
            </DropdownMenuItem>
            <DropdownMenuItem onSelect={() => setVendoMidia(true)}>IA de imagem e vídeo</DropdownMenuItem>
            {/* O outro agente não vê esta conversa: vai o último resumo e onde está o trabalho. */}
            {outros.map((o) => (
              <DropdownMenuItem key={o.provedor} disabled={!a.ultimoResumo} onSelect={() => passarPara(o)}>
                Passar para {NOME_PROVEDOR[o.provedor]}
              </DropdownMenuItem>
            ))}
            {outros.length > 0 && (
              <DropdownMenuItem disabled={travado} onSelect={() => setRemovendo("agente")}>
                Remover {nomeIa} do projeto
              </DropdownMenuItem>
            )}
            {onEditar && (
              <DropdownMenuItem disabled={projetoTravado} onSelect={onEditar}>
                Editar
              </DropdownMenuItem>
            )}
            {onRemovido && (
              <DropdownMenuItem disabled={projetoTravado} onSelect={() => setRemovendo("projeto")}>
                Remover do painel
              </DropdownMenuItem>
            )}
          </DropdownMenuContent>
        </DropdownMenu>
        {vendoMidia && <FormMidia projeto={p} onFechar={() => setVendoMidia(false)} />}
        {editandoCobranca && <FormCobranca key={a.provedor} rota={`${base}/cobranca`} agente={a} onFechar={() => setEditandoCobranca(false)} />}
        {removendo === "projeto" && (
          <div className={CONFIRMA} role="group" aria-label="Confirmar remoção">
            Remover {p.nome} do painel? A pasta e os arquivos continuam no disco.
            <div className="mt-2 flex gap-2">
              <Button
                variant="solido"
                autoFocus
                onClick={async () => {
                  if (await apagar(`/projetos/${p.id}`)) onRemovido?.();
                }}
              >
                Remover
              </Button>
              <Button onClick={() => setRemovendo(null)}>Cancelar</Button>
            </div>
          </div>
        )}
        {removendo === "agente" && (
          <div className={CONFIRMA} role="group" aria-label="Confirmar remoção do agente">
            Remover o {nomeIa} de {p.nome}? A pasta do projeto fica como está{a.isolado ? " e a cópia isolada continua no disco" : ""}.
            <div className="mt-2 flex gap-2">
              <Button
                variant="solido"
                autoFocus
                onClick={async () => {
                  if (await apagar(rotaAgente(p.id, a.provedor))) setRemovendo(null);
                }}
              >
                Remover {nomeIa}
              </Button>
              <Button onClick={() => setRemovendo(null)}>Cancelar</Button>
            </div>
          </div>
        )}
        {contaPendente && (
          <div className={CONFIRMA} role="group" aria-label="Confirmar troca de conta">
            Trocar {nomeAgente} para a conta {nomePerfil(contaPendente)}?{" "}
            {a.provedor === "antigravity" ? "A conversa recomeça: o Antigravity não copia conversa." : "A conversa continua de onde parou."}
            <div className="mt-2 flex gap-2">
              <Button variant="solido" onClick={trocarConta}>
                Trocar
              </Button>
              <Button onClick={() => setContaPendente(null)}>Cancelar</Button>
            </div>
          </div>
        )}
        {adicionando && (
          <FormAgente
            projeto={p}
            perfis={perfis}
            onContas={onContas}
            onFechar={() => setAdicionando(false)}
            onAdicionado={(provedor) => onAba(provedor)}
          />
        )}
      </div>

      <EquipeAgora
        projeto={p}
        escolhido={a.provedor}
        perfis={perfis}
        onEscolher={(provedor) => {
          setVendoPlano(false);
          onAba(provedor);
        }}
        onResponder={(provedor, pid, ok, sempre) => void responder(p.id, provedor, pid, ok, sempre)}
        onAdicionar={() => setAdicionando(!adicionando)}
        adicionando={adicionando}
      />

      <div role="group" aria-label="Vista do projeto" className="flex border-b border-line px-5 max-md:px-4">
        {[
          { nome: "Conversa", plano: false, icone: <MessagesSquare size={14} aria-hidden="true" /> },
          { nome: "Plano", plano: true, icone: <ListTodo size={14} aria-hidden="true" /> },
        ].map((v) => (
          <button
            key={v.nome}
            type="button"
            aria-current={vendoPlano === v.plano ? "true" : undefined}
            onClick={() => setVendoPlano(v.plano)}
            className={`-mb-px flex items-center gap-1.5 border-0 border-b-2 bg-transparent px-2.5 py-1.5 text-[13px] max-md:min-h-11 ${
              vendoPlano === v.plano ? "border-fg font-semibold text-fg" : "border-transparent text-fg-2 hover:text-fg"
            }`}
          >
            {v.icone}
            {v.nome}
          </button>
        ))}
      </div>

      {a.isolado && <CopiaIsolada key={a.provedor} projetoId={p.id} agente={a} confirma={confirmaCopia} setConfirma={setConfirmaCopia} />}

      {juntos.length > 1 && (
        <p className="dica m-0 border-b border-line px-5 py-1.5" role="status">
          {juntos.map((x) => NOME_PROVEDOR[x.provedor]).join(" e ")} estão na mesma pasta ao mesmo tempo, sem cópia isolada.
        </p>
      )}

      {p.externa && (
        <div className="border-b border-line px-5 py-2 text-[13px] text-fg-2" role="status">
          <span className="font-semibold">Sessão aberta no VS Code</span>
          <span className="ml-2 font-mono text-xs text-fg-3">{hora(p.externa.quando)}</span>
          {p.externa.mensagem && <p className="m-0 mt-0.5 line-clamp-2 text-fg-3">{p.externa.mensagem}</p>}
        </div>
      )}

      {/* Onde parei: o resumo do plano ao abrir o projeto. */}
      {!vendoPlano && plano && plano.tarefas.length > 0 && (
        <div className="flex items-start gap-2 border-b border-line px-5 py-2 text-[13px] text-fg-2" role="status">
          <p className="m-0 min-w-0 flex-1">
            <span className="font-semibold text-fg">Onde parei.</span> {plano.resumo}
          </p>
          <button type="button" className="shrink-0 border-0 bg-transparent p-0 text-accent underline" onClick={() => setVendoPlano(true)}>
            Ver plano
          </button>
        </div>
      )}

      {/* Aviso de limite fora da rolagem: aparece também com o Plano aberto. */}
      {a.status === "pausado_limite" && (
        <div className="border-b border-line px-5 py-3 max-md:px-4">
          <AvisoLimite projeto={p} agente={a} perfis={perfis} plano={plano} outros={outros} onPassar={passarPara} />
        </div>
      )}
      {vendoPlano && <Plano projetoId={p.id} provedores={p.agentes.map((x) => x.provedor)} plano={plano} recarregar={() => void recarregar()} />}
      <div ref={conversaRef} hidden={vendoPlano} role="log" aria-label={`Conversa de ${p.nome}`} className="flex min-h-0 flex-1 flex-col gap-3.5 overflow-y-auto px-5 py-[18px] *:shrink-0 max-md:px-4">
        {linha.length === 0 && <p className="dica">Nenhuma mensagem ainda. Escreva abaixo para começar.</p>}
        <Conversa linha={linha} logCompleto={logCompleto} varios={varios} projetoId={p.id} />
        {/* O coordenador propôs um plano: nada vai às IAs antes do ok do dono. */}
        {plano?.aguardando && (
          <div className="flex flex-wrap gap-2">
            <Button variant="solido" onClick={() => post(`/projetos/${p.id}/coordenador/comecar`)}>
              Começar
            </Button>
            <Button onClick={() => campoRef.current?.focus()}>Ajustar</Button>
          </div>
        )}
        {a.status === "em_espera" && (
          <div className="flex flex-col items-start gap-2 text-[13px]">
            <p className="dica m-0 text-[13px]">
              A conta {nomePerfil(a.perfil)} passou de 80% de uso. Projetos de prioridade maior seguem primeiro. A fila continua sozinha
              quando o uso cair abaixo de 80% ou a conta renovar, na mesma conta.
            </p>
            <Button onClick={() => post(`${base}/liberar`)}>Rodar mesmo assim</Button>
          </div>
        )}
        {a.status === "erro" && (
          <div className="flex flex-wrap gap-2">
            {erroSemLogin && onEntrar ? (
              <Button variant="solido" onClick={() => onEntrar(a.perfil)}>
                Entrar na conta {nomePerfil(a.perfil)}
              </Button>
            ) : (
              <Button variant="solido" onClick={() => post(`${base}/mensagem`, { texto: "Corrija o erro e continue." })}>
                Pedir para corrigir
              </Button>
            )}
            {!logCompleto && <Button onClick={() => setLogCompleto(true)}>Ver log completo</Button>}
          </div>
        )}
        {a.filaPendente > 0 && (
          <p className="dica">{varios && `${nomeIa}: `}
            {a.filaPendente === 1 ? "1 mensagem na fila" : `${a.filaPendente} mensagens na fila`}</p>
        )}
      </div>

      {faixaVoz}
      {!vendoPlano && sugestoes.length > 0 && (
        <div role="listbox" aria-label="Falar direto com" className="flex flex-wrap gap-1.5 border-t border-line px-4 pt-2">
          {sugestoes.map((x, i) => (
            <button
              key={x.provedor}
              type="button"
              role="option"
              aria-selected={i === 0}
              className={`flex items-center gap-1.5 rounded-lg border border-line px-2.5 py-1 text-[13px] hover:bg-raised max-md:min-h-11 ${i === 0 ? "bg-raised" : "bg-transparent"}`}
              onClick={() => completar(x.provedor)}
            >
              <span className={`dot s-${x.status} mt-0`} aria-hidden="true" />@{x.provedor}
              <span className="dica">{NOME_PROVEDOR[x.provedor]}</span>
            </button>
          ))}
          <span className="dica self-center">Tab completa</span>
        </div>
      )}
      <form
        hidden={vendoPlano}
        className="flex items-center gap-2 border-t border-line px-4 py-3 max-md:px-3"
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
            <option value="projeto">Equipe</option>
            <option value="assistente">Assistente</option>
          </select>
        )}
        <input
          ref={campoRef}
          className="campo min-w-0 flex-1"
          aria-label={destino === "assistente" ? "Mensagem para o assistente" : `Mensagem para ${p.nome}`}
          placeholder={destino === "assistente" ? "Mensagem para o assistente" : plano?.aguardando ? "Escreva o ajuste ou ok para começar" : varios ? "Para o coordenador. Use @ para uma IA só" : `Mensagem para ${p.nome}`}
          autoComplete="off"
          value={texto}
          onChange={(e) => setTexto(e.target.value)}
          onKeyDown={(e) => {
            if (destino === "projeto" && sugestoes.length && (e.key === "Tab" || e.key === "Enter")) {
              e.preventDefault();
              completar(sugestoes[0].provedor);
            }
          }}
        />
        {botaoMic}
        <Button type="submit" variant={outraAcao ? "contorno" : "solido"} disabled={!texto.trim()}>
          Enviar
        </Button>
      </form>
    </main>
  );
}

/** Adiciona uma IA ao projeto: a IA e a conta são sempre as que o usuário escolheu. */
function FormAgente({
  projeto: p,
  perfis,
  onContas,
  onFechar,
  onAdicionado,
}: {
  projeto: ProjetoResumo;
  perfis: PerfilResumo[];
  onContas: () => void;
  onFechar: () => void;
  onAdicionado: (provedor: Provedor) => void;
}) {
  const livres = PROVEDORES.filter((x) => !p.agentes.some((a) => a.provedor === x));
  const [provedor, setProvedor] = useState<Provedor>(livres[0]);
  const contas = perfis.filter((x) => x.provedor === provedor);
  const [perfil, setPerfil] = useState("");
  const [isolar, setIsolar] = useState(true);
  // A conta logada vem primeiro; a escolha do usuário manda enquanto for desta IA.
  const conta = contas.some((x) => x.id === perfil) ? perfil : (contas.find((x) => x.logado !== false) ?? contas[0])?.id ?? "";

  return (
    <form
      className={`${CONFIRMA} flex flex-col gap-2.5`}
      aria-label="Adicionar agente"
      onSubmit={async (e) => {
        e.preventDefault();
        if (!conta) return;
        if (await post(`/projetos/${p.id}/agentes`, { provedor, perfil: conta, isolar })) {
          onAdicionado(provedor);
          onFechar();
        }
      }}
    >
      <div className="flex flex-wrap gap-3">
        <label className="flex flex-col gap-1">
          <span className="rotulo">IA</span>
          <select className="campo py-1.5" autoFocus value={provedor} onChange={(e) => setProvedor(e.target.value as Provedor)}>
            {livres.map((x) => (
              <option key={x} value={x} className="bg-panel">
                {NOME_PROVEDOR[x]}
              </option>
            ))}
          </select>
        </label>
        {contas.length > 0 && (
          <label className="flex flex-col gap-1">
            <span className="rotulo">Conta</span>
            <select className="campo py-1.5" value={conta} onChange={(e) => setPerfil(e.target.value)}>
              {contas.map((x) => (
                <option key={x.id} value={x.id} className="bg-panel">
                  {x.nome}
                  {x.logado === false ? " (sem login)" : x.logado === null ? " (login desconhecido)" : ""}
                </option>
              ))}
            </select>
          </label>
        )}
      </div>
      {contas.length === 0 && (
        <button type="button" className="self-start border-0 bg-transparent p-0 text-accent underline" onClick={onContas}>
          Conectar conta {NOME_PROVEDOR[provedor]}
        </button>
      )}
      <label className="flex items-center gap-1.5">
        <input type="checkbox" checked={isolar} onChange={(e) => setIsolar(e.target.checked)} />
        Isolar quando rodarem juntos
      </label>
      <div className="flex gap-2">
        <Button type="submit" variant="solido" disabled={!conta}>
          Adicionar
        </Button>
        <Button onClick={onFechar}>Cancelar</Button>
      </div>
    </form>
  );
}

/** A cópia isolada do agente: onde ele trabalha, Juntar ao projeto e Descartar cópia. */
function CopiaIsolada({
  projetoId,
  agente: a,
  confirma,
  setConfirma,
}: {
  projetoId: string;
  agente: AgenteResumo;
  confirma: "juntar" | "descartar" | null;
  setConfirma: (c: "juntar" | "descartar" | null) => void;
}) {
  const [resultado, setResultado] = useState<{ erro?: string; texto?: string; arquivos: string[] } | null>(null);
  const base = rotaAgente(projetoId, a.provedor);
  const nomeIa = NOME_PROVEDOR[a.provedor];
  const parado = !agenteOcupado(a);

  async function juntar() {
    setConfirma(null);
    const r = await api<{ arquivos: string[] }>("POST", `${base}/juntar`, {});
    if (r.ok) {
      const n = r.dados.arquivos.length;
      setResultado({ texto: n === 0 ? "Nada novo para juntar." : n === 1 ? "1 arquivo juntado ao projeto." : `${n} arquivos juntados ao projeto.`, arquivos: r.dados.arquivos });
    } else setResultado({ erro: r.erro, arquivos: r.arquivos ?? [] });
  }

  async function descartar() {
    setConfirma(null);
    const r = await api("POST", `${base}/descartar-copia`, {});
    if (!r.ok) setResultado({ erro: r.erro, arquivos: [] });
  }

  return (
    <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5 border-b border-line px-5 py-2 text-[13px]" role="group" aria-label="Cópia isolada">
      <span className="font-semibold">Cópia isolada</span>
      <span className="min-w-0 flex-1 basis-40 truncate font-mono text-xs text-fg-3" title={a.pasta}>
        {a.pasta}
      </span>
      <span className="flex gap-2">
        <Button
          className="px-2.5 py-1 text-xs"
          disabled={!parado}
          title={parado ? undefined : "Pare o agente antes"}
          onClick={() => {
            setResultado(null);
            setConfirma("juntar");
          }}
        >
          Juntar ao projeto
        </Button>
        <Button
          className="px-2.5 py-1 text-xs"
          disabled={!parado}
          title={parado ? undefined : "Pare o agente antes"}
          onClick={() => {
            setResultado(null);
            setConfirma("descartar");
          }}
        >
          Descartar cópia
        </Button>
      </span>
      {confirma === "juntar" && (
        <div className={CONFIRMA} role="group" aria-label="Confirmar juntar">
          Juntar o trabalho do {nomeIa} na pasta do projeto?
          <div className="mt-2 flex gap-2">
            <Button variant="solido" autoFocus onClick={juntar}>
              Juntar
            </Button>
            <Button onClick={() => setConfirma(null)}>Cancelar</Button>
          </div>
        </div>
      )}
      {confirma === "descartar" && (
        <div className={`${CONFIRMA} border-err`} role="group" aria-label="Confirmar descarte">
          <span className="font-semibold text-err">Isso apaga as mudanças que não foram juntadas.</span> Descartar a cópia do {nomeIa}?
          <div className="mt-2 flex gap-2">
            <Button variant="solido" onClick={descartar}>
              Descartar
            </Button>
            <Button autoFocus onClick={() => setConfirma(null)}>
              Cancelar
            </Button>
          </div>
        </div>
      )}
      {resultado && (
        <div className="basis-full" role={resultado.erro ? "alert" : "status"}>
          <p className={`m-0 ${resultado.erro ? "text-err" : "text-fg-2"}`}>{resultado.erro ?? resultado.texto}</p>
          {resultado.arquivos.length > 0 && (
            <ul className="m-0 mt-1 list-none p-0 font-mono text-xs text-fg-2">
              {resultado.arquivos.map((f) => (
                <li key={f} className="break-all">
                  {f}
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
    </div>
  );
}

/** Qual IA gera imagem e qual gera vídeo para as outras (gerar_imagem e gerar_video). Cada escolha salva na hora. */
function FormMidia({ projeto: p, onFechar }: { projeto: ProjetoResumo; onFechar: () => void }) {
  const atual = p.midia ?? { imagem: "codex", video: "claude" };
  const campos = [
    { chave: "imagem", nome: "Imagem", icone: <Image size={14} aria-hidden="true" /> },
    { chave: "video", nome: "Vídeo", icone: <Video size={14} aria-hidden="true" /> },
  ] as const;
  return (
    <div className={`${CONFIRMA} flex flex-col gap-2.5`} role="group" aria-label="IA de imagem e vídeo">
      <div className="flex flex-wrap gap-3">
        {campos.map((c) => (
          <label key={c.chave} className="flex flex-col gap-1">
            <span className="rotulo flex items-center gap-1.5">
              {c.icone}
              {c.nome}
            </span>
            <select
              className="campo py-1.5"
              value={atual[c.chave]}
              onChange={(e) => void post(`/projetos/${p.id}/midia`, { [c.chave]: e.target.value })}
            >
              {PROVEDORES.map((x) => (
                <option key={x} value={x} className="bg-panel">
                  {NOME_PROVEDOR[x]}
                </option>
              ))}
            </select>
          </label>
        ))}
      </div>
      <div>
        <Button onClick={onFechar}>Fechar</Button>
      </div>
    </div>
  );
}

/** RF-16: assinatura ou chave de API. A chave vai direto ao servidor, que guarda no Gerenciador de Credenciais. */
function FormCobranca({ rota, agente: a, onFechar }: { rota: string; agente: AgenteResumo; onFechar: () => void }) {
  const [modo, setModo] = useState(a.cobranca);
  const [chave, setChave] = useState("");
  const formato = CHAVE_API[a.provedor];

  async function salvar() {
    const corpo = modo === "api" && chave.trim() ? { modo, chave: chave.trim() } : { modo };
    if (await post(rota, corpo)) onFechar();
  }

  return (
    <form
      className={CONFIRMA}
      aria-label={`Cobrança do ${NOME_PROVEDOR[a.provedor]}`}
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
          placeholder={a.temChave ? "Chave salva. Deixe vazio para manter." : formato.exemplo}
          autoComplete="off"
          value={chave}
          onChange={(e) => setChave(e.target.value)}
        />
      )}
      <p className="dica m-0 mt-2">
        {modo === "api" && `Chave da ${formato.dono}: começa com ${formato.exemplo.replace("...", "")}. `}A chave fica no Gerenciador de Credenciais do Windows.
      </p>
      <div className="mt-2 flex flex-wrap gap-2">
        <Button type="submit" variant="solido" disabled={modo === "api" && !a.temChave && !chave.trim()}>
          Salvar
        </Button>
        <Button onClick={onFechar}>Cancelar</Button>
        {a.temChave && (
          <Button
            className="ml-auto"
            onClick={async () => {
              if (await post(rota, { modo: "assinatura", esquecer: true })) onFechar();
            }}
          >
            {a.cobranca === "api" ? "Esquecer chave e usar assinatura" : "Esquecer chave"}
          </Button>
        )}
      </div>
    </form>
  );
}
