import { useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { FolderPlus, ListTree, Mic, MicOff, RotateCcw, Square, X } from "lucide-react";
import type { EntradaLinha, PerfilResumo, ProjetoResumo } from "../../../src/tipos";
import type { Assistente } from "@/lib/assistente";
import { agenteOcupado, hora, NOME_PROVEDOR } from "@/lib/projetos";
import { useLinha } from "@/lib/socket";
import { COR_IA, criarNucleo, type EstadoNucleo } from "@/lib/nucleo";
import { nivelMicrofone, nivelVoz } from "@/lib/nivel";
import { responder } from "@/components/ProjetoAberto";

const CELULAR = 760; // largura da área; igual ao corte do CSS
const ROTULO: Record<EstadoNucleo, string> = { espera: "Em espera", ouvindo: "Ouvindo", pensando: "Pensando", falando: "Falando" };
const NUMEROS = ["Nenhum", "Um", "Dois", "Três", "Quatro", "Cinco", "Seis", "Sete", "Oito", "Nove", "Dez"];
const lista = (nomes: string[]) => (nomes.length < 2 ? (nomes[0] ?? "") : `${nomes.slice(0, -1).join(", ")} e ${nomes.at(-1)}`);

const precisa = (p: ProjetoResumo) => p.permissoes.length > 0 || p.status === "erro";
const iasDo = (p: ProjetoResumo) => p.agentes.map((a) => a.provedor);
const trabalhando = (p: ProjetoResumo) => p.agentes.filter(agenteOcupado).map((a) => a.provedor);

/** Frase da espera, montada aqui sem IA: quem trabalha e quem precisa de você. */
export function resumoLocal(projetos: ProjetoResumo[]): string {
  if (!projetos.length) return "Nenhum projeto ainda.";
  const ativos = projetos.filter((p) => p.agentes.some((a) => a.status === "trabalhando")).length;
  const pedem = projetos.filter(precisa).map((p) => p.nome);
  const n = NUMEROS[ativos] ?? String(ativos);
  const quem = pedem.length === 0 ? "" : pedem.length === 1 ? ` ${pedem[0]} precisa de você.` : ` ${lista(pedem.slice(0, 3))} precisam de você.`;
  if (!ativos) return quem.trim() || "Tudo parado. O que vamos fazer?";
  return `${n} ${ativos === 1 ? "projeto trabalhando" : "projetos trabalhando"}.${quem}`;
}

/** Linha pequena da órbita: quem trabalha, ou por que está parado. */
function situacao(p: ProjetoResumo): string {
  const ias = trabalhando(p);
  if (ias.length === 1) {
    const a = p.agentes.find((x) => x.provedor === ias[0])!;
    const fazendo = a.status === "trabalhando" && a.atividade ? a.atividade : "";
    return fazendo ? `${NOME_PROVEDOR[ias[0]]}: ${fazendo.charAt(0).toLowerCase()}${fazendo.slice(1)}` : NOME_PROVEDOR[ias[0]];
  }
  if (ias.length) return lista(ias.map((i) => NOME_PROVEDOR[i]));
  if (p.pausadoAte && p.pausadoAte > Date.now()) return `Pausado até ${hora(p.pausadoAte)}`;
  return { parado: "Parado", pronto: "Pronto", erro: "Com erro", em_espera: "Na fila", pausado_limite: "Pausado", trabalhando: "Trabalhando", aguardando_permissao: "Esperando você" }[p.status];
}

/**
 * Lugar do núcleo e de cada projeto. Computador: elipse em volta do anel, da esquerda embaixo à direita embaixo
 * passando por cima (a legenda fica livre). Celular: duas colunas embaixo do núcleo, o último no meio se sobrar.
 */
// Até quatro projetos: os lugares do desenho aprovado, em cima primeiro, para os dois lados ficarem em equilíbrio.
const POUCOS: Record<number, number[]> = { 1: [-1.57], 2: [-2.55, -0.6], 3: [-2.55, -1.57, -0.6], 4: [-3.53, -2.55, -0.6, 0.39] };
function posicoes(W: number, H: number, n: number) {
  const celular = W < CELULAR;
  const cx = W / 2;
  const cy = celular ? H * 0.2 : H * 0.43;
  const r = celular ? Math.min(W * 0.2, H * 0.1) : Math.min(W * 0.12, H * 0.17);
  const ox = Math.min(W * 0.37, r * 3.6);
  const oy = Math.min(H * 0.36, r * 2.2);
  const base = cy + r * 1.75;
  const pontos = Array.from({ length: n }, (_, i) => {
    if (celular) return { x: i === n - 1 && n % 2 ? cx : cx + (i % 2 ? 1 : -1) * W * 0.24, y: base + 34 + Math.floor(i / 2) * 58 };
    const a = POUCOS[n]?.[i] ?? -3.53 + (i * 3.92) / (n - 1);
    return { x: cx + Math.cos(a) * ox, y: Math.max(34, cy + Math.sin(a) * oy) };
  });
  const legenda = celular ? base + 34 + (Math.ceil(n / 2) - 1) * 58 + 42 : base + 18;
  return { celular, cx, cy, r, pontos, legenda };
}

/** Onde o dono soltou cada cartão, em fração da área (vale em qualquer tamanho de janela); computador e celular têm cada um o seu. */
type Soltos = Record<string, { x: number; y: number }>;
function useSoltos(celular: boolean) {
  const chave = celular ? "orbita-celular" : "orbita";
  const [soltos, setSoltos] = useState<Soltos>({});
  useEffect(() => {
    try {
      setSoltos(JSON.parse(localStorage.getItem(chave) ?? "{}") ?? {});
    } catch {
      setSoltos({});
    }
  }, [chave]);
  const guardar = (s: Soltos) => localStorage.setItem(chave, JSON.stringify(s));
  return { soltos, setSoltos, guardar };
}

const VERBO: Record<string, string> = { Read: "Leu", Edit: "Editou", MultiEdit: "Editou", Write: "Escreveu", Bash: "Rodou", PowerShell: "Rodou", shell: "Rodou", Grep: "Procurou", Glob: "Procurou", WebFetch: "Abriu", WebSearch: "Pesquisou", apply_patch: "Alterou arquivos", TodoWrite: "Atualizou a lista de tarefas" };
/** "Edit C:\...\Inicio.tsx" -> "Editou" + "Inicio.tsx". */
function passo(e: EntradaLinha): { texto: string; codigo?: string } {
  const [nome, ...resto] = e.texto.split(" ");
  const entrada = resto.join(" ").split("\n")[0];
  const curto = e.arquivo?.split(/[\\/]/).pop() ?? (/[\\/]/.test(entrada) && !/[ *]/.test(entrada) ? entrada.split(/[\\/]/).pop()! : entrada);
  const verbo = VERBO[nome] ?? (/gerar_(imagem|video)/.test(nome) ? "Gerou mídia" : `Usou ${nome}`);
  return { texto: verbo, codigo: ["TodoWrite", "apply_patch"].includes(nome) ? undefined : curto || undefined };
}

export function Central({
  projetos,
  perfis,
  assistente: a,
  conectado,
  escolhido,
  onEscolher,
  onMic,
  onAbrir,
  onNovo,
  onProjetos,
  pendencia,
  aviso,
}: {
  projetos: ProjetoResumo[];
  perfis: PerfilResumo[];
  assistente: Assistente;
  conectado: boolean;
  escolhido?: string; // projeto em uso: fica em amarelo
  onEscolher: (id: string) => void;
  onMic: () => void;
  onAbrir: (id: string) => void;
  onNovo: () => void;
  onProjetos: () => void;
  pendencia?: ReactNode; // o que falta para a voz (chave, modelos), com os botões de sempre
  aviso?: string; // no lugar do rótulo da espera: falta baixar a voz, por exemplo
}) {
  const palco = useRef<HTMLElement>(null);
  const tela = useRef<HTMLCanvasElement>(null);
  const legenda = useRef<HTMLDivElement>(null);
  const [tamanho, setTamanho] = useState({ w: 0, h: 0, leg: 0 });
  const [gaveta, setGaveta] = useState<string | null>(null); // projeto com os passos abertos
  const [texto, setTexto] = useState("");

  const estado: EstadoNucleo = a.fase === "ouvindo" || a.fase === "pensando" || a.fase === "falando" ? a.fase : "espera";
  const celular = tamanho.w > 0 && tamanho.w < CELULAR;
  const max = celular ? 6 : 7;
  // Quem precisa de você e quem trabalha entram primeiro; na tela a ordem é a da prioridade, para ninguém pular de lugar.
  const orbita = useMemo(() => {
    const peso = (p: ProjetoResumo) => (precisa(p) ? 0 : trabalhando(p).length ? 1 : 2);
    return [...projetos]
      .sort((x, y) => peso(x) - peso(y) || x.prioridade - y.prioridade)
      .slice(0, max)
      .sort((x, y) => x.prioridade - y.prioridade);
  }, [projetos, max]);
  const lugar = posicoes(tamanho.w, tamanho.h, orbita.length);

  // ---------- Cartões que o dono arrasta ----------
  const { soltos, setSoltos, guardar } = useSoltos(celular);
  const arrasto = useRef<{ id: string; dx: number; dy: number; x0: number; y0: number; moveu: boolean } | null>(null);
  const [arrastando, setArrastando] = useState<string>();
  orbita.forEach((p, i) => {
    const s = soltos[p.id];
    if (s) lugar.pontos[i] = { x: s.x * tamanho.w, y: s.y * tamanho.h };
  });
  /** Move o cartão sem deixar sair da área. */
  function mover(el: HTMLElement, id: string, x: number, y: number): Soltos {
    const mx = el.offsetWidth / 2 + 6;
    const my = el.offsetHeight / 2 + 6;
    const novo = { ...soltos, [id]: { x: Math.min(tamanho.w - mx, Math.max(mx, x)) / tamanho.w, y: Math.min(tamanho.h - my, Math.max(my, y)) / tamanho.h } };
    setSoltos(novo);
    return novo;
  }
  const SETAS: Record<string, [number, number]> = { ArrowLeft: [-16, 0], ArrowRight: [16, 0], ArrowUp: [0, -16], ArrowDown: [0, 16] };

  // ---------- Núcleo ----------
  const nucleo = useRef<ReturnType<typeof criarNucleo> | null>(null);
  useEffect(() => {
    nucleo.current = criarNucleo(tela.current!, (s, t) => {
      if (s === "ouvindo") return nivelMicrofone();
      // Sem amostras (voz do navegador, ou a frase ainda sintetizando) respira de leve.
      return nivelVoz() ?? 0.12 + 0.06 * Math.sin(t * 5);
    });
    const ro = new ResizeObserver(() => setTamanho({ w: palco.current!.clientWidth, h: palco.current!.clientHeight, leg: legenda.current!.offsetHeight }));
    ro.observe(palco.current!);
    ro.observe(legenda.current!);
    return () => {
      ro.disconnect();
      nucleo.current?.parar();
    };
  }, []);
  useLayoutEffect(() => {
    nucleo.current?.atualizar({
      estado,
      cx: lugar.cx,
      cy: lugar.cy,
      r: lugar.r,
      linhas: orbita.map((p, i) => ({ ...lugar.pontos[i], ias: iasDo(p), ativas: trabalhando(p) })).filter((_, i) => !lugar.celular || soltos[orbita[i].id]),
    });
  });

  // ---------- Legenda ----------
  const resposta: string[] = [];
  for (let i = a.falas.length - 1; i >= 0 && a.falas[i].de === "assistente"; i--) resposta.unshift(a.falas[i].texto);
  const pergunta = a.falas.at(-1 - resposta.length);
  const ultima = resposta.join(" ");
  const [ditaEm, setDitaEm] = useState(0);
  useEffect(() => {
    if (!ultima) return;
    setDitaEm(Date.now());
    const t = setTimeout(() => setDitaEm(0), 45_000); // depois a legenda volta ao resumo dos projetos
    return () => clearTimeout(t);
  }, [ultima, a.fase === "falando"]);
  const fala =
    estado === "ouvindo"
      ? "Pode falar."
      : estado === "pensando"
        ? pergunta
          ? `“${pergunta.texto}”`
          : "Um instante."
        : ultima && (estado === "falando" || ditaEm)
          ? ultima
          : resumoLocal(projetos);
  const palavra = a.estado?.preferencias.palavraAtivacao ?? "Fuseco";
  const rotulo = !conectado
    ? "Sem conexão. Tentando de novo."
    : estado !== "espera"
      ? ROTULO[estado]
      : a.escuta
        ? `Em espera. Diga “${palavra}”.`
        : (aviso ?? "Microfone desligado. Toque no microfone ou escreva.");

  const pede = projetos.flatMap((p) => p.agentes.flatMap((ag) => ag.permissoes.map((pedido) => ({ p, ag, pedido }))))[0];
  const roda = pede && ["Bash", "PowerShell", "shell"].includes(pede.pedido.ferramenta);
  const alvoGaveta = gaveta ? projetos.find((p) => p.id === gaveta) : undefined;
  const padraoGaveta = orbita.find(precisa) ?? orbita.find((p) => trabalhando(p).length) ?? orbita[0];
  const topoLegenda = Math.max(0, Math.min(lugar.legenda, tamanho.h - tamanho.leg - 10));

  return (
    <main className="central" data-estado={estado}>
      <section className="palco" ref={palco} aria-label="Fuseco e os projetos">
        <canvas ref={tela} className="nucleo" role="img" aria-label={`Fuseco: ${ROTULO[estado].toLowerCase()}`} />
        {tamanho.w > 0 &&
          orbita.map((p, i) => {
            const ativas = trabalhando(p);
            return (
              <button
                key={p.id}
                type="button"
                className={`orbita vidro${precisa(p) ? " pede" : ""}${p.id === escolhido ? " escolhido" : ""}${p.id === arrastando ? " solto" : ""}`}
                aria-current={p.id === escolhido || undefined}
                style={{ left: lugar.pontos[i].x, top: lugar.pontos[i].y }}
                aria-label={`${p.nome}: ${situacao(p)}${p.permissoes.length ? `. ${p.permissoes.length} pedido${p.permissoes.length > 1 ? "s" : ""}` : ""}. Ver os passos`}
                title="Arraste para mudar de lugar"
                onPointerDown={(e) => {
                  if (e.button) return;
                  const { x, y } = lugar.pontos[i];
                  arrasto.current = { id: p.id, dx: x - e.clientX, dy: y - e.clientY, x0: e.clientX, y0: e.clientY, moveu: false };
                }}
                onPointerMove={(e) => {
                  const a = arrasto.current;
                  if (a?.id !== p.id) return;
                  if (!a.moveu && Math.hypot(e.clientX - a.x0, e.clientY - a.y0) < 6) return; // mão tremendo num toque não arrasta
                  if (!a.moveu) e.currentTarget.setPointerCapture(e.pointerId);
                  a.moveu = true;
                  setArrastando(p.id);
                  mover(e.currentTarget, p.id, e.clientX + a.dx, e.clientY + a.dy);
                }}
                onPointerUp={() => {
                  if (arrasto.current?.moveu) guardar(soltos);
                  else arrasto.current = null;
                  setArrastando(undefined);
                }}
                onPointerCancel={() => ((arrasto.current = null), setArrastando(undefined))}
                onKeyDown={(e) => {
                  const s = e.ctrlKey || e.altKey ? undefined : SETAS[e.key];
                  if (!s) return;
                  e.preventDefault();
                  guardar(mover(e.currentTarget, p.id, lugar.pontos[i].x + s[0], lugar.pontos[i].y + s[1]));
                }}
                onClick={() => {
                  const arrastou = arrasto.current?.moveu;
                  arrasto.current = null;
                  if (arrastou) return; // soltar o cartão não abre a gaveta
                  onEscolher(p.id);
                  setGaveta(p.id);
                }}
              >
                <span className="ias" aria-hidden="true">
                  {iasDo(p).map((ia) => (
                    <i key={ia} className={ativas.includes(ia) ? "ativa" : undefined} style={{ background: `rgb(${COR_IA[ia]})`, color: `rgb(${COR_IA[ia]})` }} />
                  ))}
                </span>
                <span className="nome">
                  <b>{p.nome}</b>
                  <small>{situacao(p)}</small>
                </span>
                {p.permissoes.length > 0 && <span className="selo">{p.permissoes.length}</span>}
              </button>
            );
          })}
        {orbita.some((p) => soltos[p.id]) && (
          <button
            type="button"
            className="arrumar"
            onClick={() => {
              setSoltos({});
              guardar({});
            }}
          >
            <RotateCcw size={14} aria-hidden="true" /> Voltar os cartões ao lugar
          </button>
        )}
        <div className="legenda" ref={legenda} style={{ top: topoLegenda }}>
          <div className="estado" role="status">
            {rotulo}
          </div>
          <p className="fala" aria-live="polite">
            {fala}
          </p>
          {projetos.length === 0 && (
            <button type="button" className="botao claro" onClick={onNovo}>
              <FolderPlus size={16} aria-hidden="true" /> Novo projeto
            </button>
          )}
          {projetos.length > orbita.length && (
            <button type="button" className="mais" onClick={onProjetos}>
              Mais {projetos.length - orbita.length} em Projetos
            </button>
          )}
          {pede && (
            <div className="precisa vidro" role="group" aria-label={`Pedido de ${NOME_PROVEDOR[pede.ag.provedor]} em ${pede.p.nome}`}>
              <span>
                {NOME_PROVEDOR[pede.ag.provedor]} em {pede.p.nome} {roda ? "quer rodar" : `quer usar ${pede.pedido.ferramenta}`}
              </span>
              <code title={pede.pedido.resumo}>{pede.pedido.resumo.split("\n")[0]}</code>
              <span className="acoes">
                <button type="button" className="botao claro" onClick={() => void responder(pede.p.id, pede.ag.provedor, pede.pedido.id, true)}>
                  Permitir
                </button>
                <button type="button" className="botao" onClick={() => void responder(pede.p.id, pede.ag.provedor, pede.pedido.id, false)}>
                  Negar
                </button>
              </span>
            </div>
          )}
        </div>
      </section>

      {pendencia && <div className="pendencia">{pendencia}</div>}
      <form
        className="barra vidro"
        onSubmit={(e) => {
          e.preventDefault();
          const t = texto.trim();
          if (!t) return;
          a.enviarTexto(t);
          setTexto("");
        }}
      >
        {a.fase === "falando" || a.fase === "pensando" ? (
          <button type="button" className="redondo claro" aria-label="Parar de falar" onClick={a.pararDeFalar}>
            <Square size={17} aria-hidden="true" />
          </button>
        ) : (
          <button type="button" className="redondo claro" aria-pressed={a.escuta} aria-label={a.escuta ? "Falar com o Fuseco" : "Ligar o microfone"} onClick={onMic}>
            {a.escuta ? <Mic size={20} aria-hidden="true" /> : <MicOff size={20} aria-hidden="true" />}
          </button>
        )}
        <input value={texto} onChange={(e) => setTexto(e.target.value)} placeholder={`Diga “${palavra}” ou escreva`} aria-label="Mensagem para o Fuseco" autoComplete="off" enterKeyHint="send" />
        <button type="button" className="redondo" aria-label="Ver os passos das IAs" aria-expanded={!!alvoGaveta} disabled={!padraoGaveta} onClick={() => setGaveta(gaveta ? null : padraoGaveta!.id)}>
          <ListTree size={18} aria-hidden="true" />
        </button>
      </form>

      <Gaveta projeto={alvoGaveta} perfis={perfis} onFechar={() => setGaveta(null)} onAbrir={onAbrir} />
    </main>
  );
}

/** Passos de cada IA do projeto tocado, da linha do tempo. O detalhe só existe aqui, quando o dono abre. */
function Gaveta({ projeto, perfis, onFechar, onAbrir }: { projeto?: ProjetoResumo; perfis: PerfilResumo[]; onFechar: () => void; onAbrir: (id: string) => void }) {
  const ultimo = useRef<ProjetoResumo | undefined>(undefined); // o conteúdo fica enquanto a gaveta desliza para fora
  if (projeto) ultimo.current = projeto;
  const p = projeto ?? ultimo.current;
  const fechar = useRef<HTMLButtonElement>(null);
  const volta = useRef<Element | null>(null);
  useEffect(() => {
    if (!projeto) return;
    volta.current = document.activeElement;
    fechar.current?.focus();
    const tecla = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      e.stopImmediatePropagation(); // Esc fecha a gaveta antes de negar um pedido
      onFechar();
    };
    window.addEventListener("keydown", tecla, true);
    return () => {
      window.removeEventListener("keydown", tecla, true);
      (volta.current as HTMLElement | null)?.focus?.();
    };
  }, [projeto?.id]); // eslint-disable-line react-hooks/exhaustive-deps
  return (
    <>
      <div className="veu" data-aberta={!!projeto} onClick={onFechar} aria-hidden="true" />
      <aside className="gaveta" data-aberta={!!projeto} aria-hidden={!projeto} aria-label={p ? `Passos das IAs em ${p.nome}` : undefined}>
        {p && (
          <>
            <div className="cabeca">
              <h2>{p.nome}</h2>
              <button type="button" className="botao" onClick={() => onAbrir(p.id)}>
                Abrir
              </button>
              <button type="button" className="redondo" ref={fechar} aria-label="Fechar" onClick={onFechar}>
                <X size={18} aria-hidden="true" />
              </button>
            </div>
            <Passos key={p.id} projeto={p} perfis={perfis} />
          </>
        )}
      </aside>
    </>
  );
}

function Passos({ projeto: p, perfis }: { projeto: ProjetoResumo; perfis: PerfilResumo[] }) {
  const linha = useLinha(p.id);
  return (
    <div className="faixas">
      {p.agentes.map((a) => {
        const conta = perfis.find((x) => x.id === a.perfil);
        const uso = conta?.usoPercentual;
        const feitos = linha
          .filter((e) => e.agente === a.provedor && (e.detalhe || (e.tipo === "claude" && e.texto.trim())))
          .slice(-9)
          .map((e) => (e.detalhe ? passo(e) : { texto: e.texto.split("\n")[0].slice(0, 160) }));
        const pedido = a.permissoes[0];
        const agora = pedido
          ? { texto: "Esperando você para rodar", codigo: pedido.resumo.split("\n")[0] }
          : a.status === "trabalhando"
            ? { texto: a.atividade || "Trabalhando", codigo: undefined }
            : undefined;
        return (
          <section key={a.provedor} className="faixa" aria-label={NOME_PROVEDOR[a.provedor]}>
            <header>
              <span className="ponto" style={{ background: `rgb(${COR_IA[a.provedor]})`, boxShadow: `0 0 8px rgb(${COR_IA[a.provedor]})` }} aria-hidden="true" />
              <b>{NOME_PROVEDOR[a.provedor]}</b>
              <span>{[conta?.nome, uso === undefined ? "" : `${Math.round(uso)}% usado`].filter(Boolean).join(", ")}</span>
            </header>
            {feitos.map((f, i) => (
              <div key={i} className="passo">
                {f.texto} {"codigo" in f && f.codigo && <code>{f.codigo}</code>}
              </div>
            ))}
            {agora ? (
              <div className="passo agora">
                {agora.texto} {agora.codigo && <code>{agora.codigo}</code>}
              </div>
            ) : (
              <div className="passo">{feitos.length ? "Sem tarefa agora" : "Nenhum passo ainda"}</div>
            )}
          </section>
        );
      })}
    </div>
  );
}
