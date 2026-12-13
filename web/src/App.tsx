import { useEffect, useMemo, useRef, useState } from "react";
import { BarraSuperior } from "@/components/BarraSuperior";
import { ListaProjetos } from "@/components/ListaProjetos";
import { ProjetoAberto, responder } from "@/components/ProjetoAberto";
import { CommandDialog, CommandEmpty, CommandInput, CommandItem, CommandList } from "@/components/ui/command";
import { aoErro, post, useEstado } from "@/lib/socket";
import { falar, notificar, pedirNotificacaoNoPrimeiroClique, textoFalado } from "@/lib/avisos";
import { agenteAberto, agenteOcupado, ordenar, primeiroPedido, rotaAgente } from "@/lib/projetos";
import { Button } from "@/components/ui/button";
import { BotaoMicCampo, FaixaVoz } from "@/components/Voz";
import { useVoz } from "@/lib/voz";
import { useFilaAtencao, useResumoAoVoltar } from "@/lib/atencao";
import { useAssistente } from "@/lib/assistente";
import { pararAudio } from "@/lib/reprodutor";
import { BotaoConversa, CampoAssistente, IndicadorEscuta, PainelAssistente, pendencias } from "@/components/Assistente";
import { BoasVindas, Contas, FormProjeto, useLogin } from "@/components/Gestao";
import type { Provedor } from "../../src/tipos";

// Celular: lista e projeto são duas telas; o projeto aberto fica no hash para o Voltar do navegador funcionar.
const projetoDoHash = () => decodeURIComponent(location.hash.match(/^#projeto-(.+)/)?.[1] ?? "") || undefined;
const CELULAR = "(max-width: 767px)";
function useCelular() {
  const [celular, setCelular] = useState(() => matchMedia(CELULAR).matches);
  useEffect(() => {
    const m = matchMedia(CELULAR);
    const f = () => setCelular(m.matches);
    m.addEventListener("change", f);
    return () => m.removeEventListener("change", f);
  }, []);
  return celular;
}

const campoDeTexto = (el: Element | null) =>
  el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement || el instanceof HTMLSelectElement || (el as HTMLElement | null)?.isContentEditable;

export default function App() {
  const [voz, setVoz] = useState(() => localStorage.getItem("voz") !== "off");
  const [temaClaro, setTemaClaro] = useState(() => localStorage.getItem("tema") === "light");
  const [selecionado, setSelecionado] = useState(projetoDoHash);
  const [abas, setAbas] = useState<Record<string, Provedor>>({}); // aba aberta por projeto
  const [busca, setBusca] = useState(false);
  // Gestão na coluna direita: contas, novo projeto ou edição de um projeto.
  const [tela, setTela] = useState<null | "contas" | { projeto?: string }>(null);
  const [erro, setErro] = useState<string | null>(null);
  const [agora, setAgora] = useState(Date.now());
  const carregou = useRef(false);
  const celular = useCelular();

  // RF-18: o microfone do campo e Ctrl Espaço gravam; o botão do topo só liga e desliga os avisos falados.
  const proximoRef = useRef(() => {});
  const assistente = useAssistente();
  const gravador = useVoz({
    aberto: selecionado, // só o projeto escolhido pelo usuário conta como "aberto"
    onResposta: (r) => {
      const t = r.intencao.tipo;
      if (t === "proximo") proximoRef.current();
      // O que o roteador rápido não resolve vai para o assistente, que responde falando.
      else if ((t === "pergunta" || t === "status" || t === "nada") && r.texto.trim()) {
        gravador.fechar();
        assistente.enviarTexto(r.texto.trim());
      } else if (voz && (r.intencao.tipo === "pergunta" || r.intencao.tipo === "status" || r.intencao.tipo === "nada")) falar(r.fala);
    },
  });

  const { estado, conectado, recarregar } = useEstado(
    (ev) => {
      // Permissão e erro são falados pela fila de atenção, um por vez (RF-19).
      const texto = textoFalado(ev.texto, ev.provedor);
      if (voz && ev.motivo !== "permissao" && ev.motivo !== "erro") falar(texto);
      if (document.hidden || ev.motivo === "limite") notificar(texto); // limite: avisa também no celular com a tela aberta
    },
    (ev) => gravador.aoEventoModelo(ev.modelo),
    (ev) => assistente.aoEventoEstado(ev.estado),
    (ev) => login.aoFim(ev.perfil),
  );

  // Microfone sempre ouvindo a palavra de ativação; o indicador do topo, Ctrl Shift Espaço e o atalho global pausam e retomam.
  const transcricaoPronta = gravador.modelo?.estado === "pronto";
  const alternarEscuta = useRef(() => {});
  alternarEscuta.current = () => assistente.alternarEscuta(transcricaoPronta);
  const { ouvirSozinho } = assistente;
  useEffect(() => ouvirSozinho(transcricaoPronta), [ouvirSozinho, transcricaoPronta]);
  const tocandoRef = useRef(false);
  tocandoRef.current = assistente.tocando || assistente.fase === "pensando";
  const pararDeFalar = assistente.pararDeFalar;
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.ctrlKey && e.shiftKey && e.code === "Space") {
        e.preventDefault();
        if (!e.repeat) alternarEscuta.current();
      } else if (e.key === "Escape" && tocandoRef.current) {
        // Esc cala o assistente antes de qualquer outra ação do Esc.
        e.preventDefault();
        e.stopImmediatePropagation();
        pararDeFalar();
      }
    };
    window.addEventListener("keydown", onKey, true);
    window.painelVoz = { ...window.painelVoz, alternarEscuta: () => alternarEscuta.current() };
    return () => window.removeEventListener("keydown", onKey, true);
  }, [pararDeFalar]);
  if (estado) carregou.current = true;

  const faixaAberta = assistente.aberto || assistente.conversa || (assistente.fase !== "parado" && assistente.fase !== "em_espera");
  const projetos = useMemo(() => ordenar(estado?.projetos ?? []), [estado]);
  const aberto = projetos.find((p) => p.id === selecionado) ?? projetos[0];
  const login = useLogin(estado?.perfis ?? [], recarregar);
  const boasVindas = !!estado && !selecionado && (projetos.length === 0 || !estado.perfis.some((p) => p.logado !== false)); // login desconhecido não é sem login
  const abrir = (id?: string) => {
    // Quem chega por um pedido cai na aba do pedido.
    const p = projetos.find((x) => x.id === id);
    const pede = p?.agentes.find((a) => a.permissoes.length);
    if (p && pede) setAbas((x) => ({ ...x, [p.id]: pede.provedor }));
    setSelecionado(id);
    setTela(null);
    if (id !== projetoDoHash()) history.pushState(null, "", id ? `#projeto-${encodeURIComponent(id)}` : location.pathname + location.search);
  };
  useEffect(() => {
    const f = () => {
      setSelecionado(projetoDoHash());
      setTela(null);
    };
    window.addEventListener("popstate", f);
    return () => window.removeEventListener("popstate", f);
  }, []);
  // No celular a lista é uma tela só; Contas, formulários e boas-vindas sem projeto ficam na outra.
  const naLista = celular && !selecionado && tela === null && !(boasVindas && projetos.length === 0);
  const entrar = (perfilId: string) => {
    void login.entrar(perfilId);
    if (!boasVindas) setTela("contas"); // a espera do login aparece em Contas
  };
  const fila = useFilaAtencao(projetos, voz);
  proximoRef.current = fila.proximo;
  const resumo = useResumoAoVoltar(projetos, voz);

  useEffect(() => {
    localStorage.setItem("voz", voz ? "on" : "off");
    if (!voz) pararAudio();
  }, [voz]);

  useEffect(() => {
    localStorage.setItem("tema", temaClaro ? "light" : "dark");
    if (temaClaro) document.documentElement.dataset.theme = "light";
    else delete document.documentElement.dataset.theme;
  }, [temaClaro]);

  useEffect(() => {
    pedirNotificacaoNoPrimeiroClique();
    aoErro(setErro);
    const t = setInterval(() => setAgora(Date.now()), 30000);
    return () => clearInterval(t);
  }, []);

  useEffect(() => {
    if (!erro) return;
    const t = setTimeout(() => setErro(null), 6000);
    return () => clearTimeout(t);
  }, [erro]);

  // Atalhos do PRD. Lidos via ref para não religar o listener a cada evento do servidor.
  const atual = useRef({ projetos, aberto, busca, abas, abrir });
  atual.current = { projetos, aberto, busca, abas, abrir };
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const { projetos, aberto, busca, abas, abrir } = atual.current;
      if (e.ctrlKey && e.key.toLowerCase() === "k") {
        e.preventDefault();
        setBusca((b) => !b);
        return;
      }
      if (busca) return;
      if (e.ctrlKey && /^[1-9]$/.test(e.key)) {
        const p = projetos[Number(e.key) - 1];
        if (p) {
          e.preventDefault();
          abrir(p.id);
        }
        return;
      }
      if (e.ctrlKey && e.key === ".") {
        e.preventDefault();
        if (!aberto) return;
        const naAba = agenteAberto(aberto, abas[aberto.id]);
        const alvo = agenteOcupado(naAba) ? naAba : aberto.agentes.find(agenteOcupado);
        if (alvo) void post(`${rotaAgente(aberto.id, alvo.provedor)}/parar`);
        return;
      }
      if (e.ctrlKey || e.altKey || e.metaKey) return;
      const foco = document.activeElement;
      // Enter em botão ou dentro de menu já tem ação própria.
      // Tecla segurada não aprova nem nega um pedido atrás do outro.
      if (e.repeat || campoDeTexto(foco) || foco?.closest("[role=menu]")) return;
      if (e.key === "Enter" && !(foco instanceof HTMLButtonElement)) {
        const alvo = aberto?.permissoes.length ? aberto : projetos.find((p) => p.permissoes.length);
        const q = alvo && primeiroPedido(alvo, abas[alvo.id]);
        if (alvo && q) {
          e.preventDefault();
          void responder(alvo.id, q.provedor, q.pedido.id, true);
        }
      }
      if (e.key === "Escape" && aberto?.permissoes.length) {
        // Pedido em foco primeiro; ele pode não ser o primeiro da aba.
        const emFoco = foco?.closest<HTMLElement>("[data-pid]")?.dataset.pid;
        const dono = aberto.agentes.find((a) => a.permissoes.some((x) => x.id === emFoco));
        const q = primeiroPedido(aberto, abas[aberto.id]);
        e.preventDefault();
        if (dono && emFoco) void responder(aberto.id, dono.provedor, emFoco, false);
        else if (q) void responder(aberto.id, q.provedor, q.pedido.id, false);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  return (
    <div className="flex h-full flex-col">
      <BarraSuperior
        perfis={estado?.perfis ?? []}
        conectado={conectado}
        carregado={carregou.current}
        voz={voz}
        onVoz={() => setVoz(!voz)}
        temaClaro={temaClaro}
        onTema={() => setTemaClaro(!temaClaro)}
        onBusca={() => setBusca(true)}
        botaoConversa={
          <>
            <IndicadorEscuta a={assistente} onAlternar={() => alternarEscuta.current()} onPermitir={() => assistente.alternarEscuta(transcricaoPronta)} />
            <BotaoConversa ligado={assistente.conversa} onClick={() => void assistente.ativarConversa(transcricaoPronta)} />
          </>
        }
        onContas={() => setTela("contas")}
        onEntrar={entrar}
      />
      {erro && (
        <div role="alert" className="flex items-center gap-3 border-b border-err bg-err-bg px-4 py-2 text-[13px] text-err">
          <span className="flex-1">{erro}</span>
          <button type="button" className="border-0 bg-transparent text-xs underline" onClick={() => setErro(null)}>
            Fechar
          </button>
        </div>
      )}
      {resumo.aviso && (
        <div role="status" className="flex flex-wrap items-center gap-3 border-b border-line bg-raised px-4 py-2 text-[13px]">
          <span className="flex-1">{resumo.aviso.texto}</span>
          <Button
            onClick={() => {
              abrir(resumo.aviso!.projetoId);
              resumo.dispensar();
            }}
          >
            Ver {resumo.aviso.nome}
          </Button>
          <Button onClick={resumo.dispensar}>Dispensar</Button>
        </div>
      )}
      <div className="flex min-h-0 flex-1 flex-col md:flex-row">
        {(!celular || naLista) && (
          <ListaProjetos
            projetos={projetos}
            selecionado={celular ? undefined : aberto?.id}
            agora={agora}
            onAbrir={abrir}
            onNovo={() => setTela({})}
            fila={{ posicao: fila.posicao, total: fila.total, onProximo: fila.proximo }}
          />
        )}
        {naLista ? (
          <>
            <PainelAssistente a={assistente} transcricao={gravador.modelo} baixarTranscricao={gravador.baixar} />
            <FaixaVoz voz={gravador} />
          </>
        ) : tela === "contas" && estado ? (
          <Contas perfis={estado.perfis} projetos={projetos} login={login} recarregar={recarregar} onFechar={() => setTela(null)} />
        ) : typeof tela === "object" && tela && estado ? (
          <FormProjeto
            key={tela.projeto ?? "novo"}
            projeto={projetos.find((p) => p.id === tela.projeto)}
            perfis={estado.perfis}
            onPronto={async (id) => {
              await recarregar();
              abrir(id);
            }}
            onCancelar={() => setTela(null)}
            onContas={() => setTela("contas")}
            login={login}
          />
        ) : boasVindas && estado ? (
          <main className="flex min-h-0 min-w-0 flex-1 flex-col">
            <BoasVindas
              perfis={estado.perfis}
              temProjeto={projetos.length > 0}
              vozPronta={!pendencias(assistente, gravador.modelo).alguma}
              login={login}
              onNovoProjeto={() => setTela({})}
              onContas={() => setTela("contas")}
              onVoz={() => assistente.setAberto(true)}
            />
            <PainelAssistente a={assistente} transcricao={gravador.modelo} baixarTranscricao={gravador.baixar} />
            <FaixaVoz voz={gravador} />
            <CampoAssistente onEnviar={assistente.enviarTexto} botaoMic={<BotaoMicCampo voz={gravador} />} outraAcao />
          </main>
        ) : aberto ? (
          <ProjetoAberto
            key={aberto.id} // trocar de cartão na Equipe não remonta: a conversa e o texto digitado ficam
            projeto={aberto}
            agente={agenteAberto(aberto, abas[aberto.id])}
            onAba={(provedor) => setAbas((x) => ({ ...x, [aberto.id]: provedor }))}
            onContas={() => setTela("contas")}
            onVoltar={() => abrir(undefined)}
            perfis={estado?.perfis ?? []}
            faixaVoz={
              <>
                <PainelAssistente a={assistente} transcricao={gravador.modelo} baixarTranscricao={gravador.baixar} />
                <FaixaVoz voz={gravador} />
              </>
            }
            botaoMic={<BotaoMicCampo voz={gravador} />}
            paraAssistente={assistente.enviarTexto}
            acaoNaFaixa={faixaAberta && pendencias(assistente, gravador.modelo).alguma}
            onEditar={() => setTela({ projeto: aberto.id })}
            onRemovido={async () => {
              await recarregar();
              abrir(undefined);
            }}
            onEntrar={entrar}
          />
        ) : estado ? (
          // Sem projeto, a coluna direita é do assistente: conversa e modo conversa não dependem de projeto.
          <main className="flex min-h-0 min-w-0 flex-1 flex-col">
            <PainelAssistente a={assistente} transcricao={gravador.modelo} baixarTranscricao={gravador.baixar} cheio />
            <FaixaVoz voz={gravador} />
            <CampoAssistente
              onEnviar={assistente.enviarTexto}
              botaoMic={<BotaoMicCampo voz={gravador} />}
              outraAcao={pendencias(assistente, gravador.modelo).alguma}
            />
          </main>
        ) : (
          <main className="flex flex-1 items-center justify-center text-[13px] text-fg-3">Carregando projetos.</main>
        )}
      </div>

      <CommandDialog open={busca} onOpenChange={setBusca}>
        <CommandInput placeholder="Buscar projeto" aria-label="Buscar projeto" />
        <CommandList>
          <CommandEmpty>Nenhum projeto encontrado.</CommandEmpty>
          {[
            { nome: "Novo projeto", acao: () => setTela({}) },
            { nome: "Contas", acao: () => setTela("contas") },
          ].map((c) => (
            <CommandItem
              key={c.nome}
              value={c.nome}
              onSelect={() => {
                c.acao();
                setBusca(false);
              }}
            >
              <span className="flex-1">{c.nome}</span>
            </CommandItem>
          ))}
          {projetos.map((p, i) => (
            <CommandItem
              key={p.id}
              value={`${p.nome} ${p.id}`}
              onSelect={() => {
                abrir(p.id);
                setBusca(false);
              }}
            >
              <span className={`dot s-${p.status} mt-0 shrink-0`} aria-hidden="true" />
              <span className="flex-1 truncate">{p.nome}</span>
              {i < 9 && <span className="kbd">Ctrl {i + 1}</span>}
            </CommandItem>
          ))}
        </CommandList>
      </CommandDialog>
    </div>
  );
}
