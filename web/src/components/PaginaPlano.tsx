import { useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties } from "react";
import { Check, ChevronLeft, ChevronRight, CircleAlert, CircleCheck, CircleDashed, CloudUpload, Coins, GitMerge, LoaderCircle, Pause, Play, Plus, RotateCcw, Trash2, TriangleAlert, Wrench, X, type LucideIcon } from "lucide-react";
import type { EstadoTarefa, ProjetoResumo, Provedor, Tarefa } from "../../../src/tipos";
import { PontoIa } from "./Gaveta";
import { COR_IA } from "@/lib/nucleo";
import { criarExplosao, type Origem } from "@/lib/explosao";
import { desenhar, ESPERA_CONFLITO, grupoAtual, grupos, type EstadoVisual } from "@/lib/fluxograma";
import type { Plano } from "@/lib/plano";
import { agenteOcupado, gastoEmTexto, NOME_PROVEDOR } from "@/lib/projetos";
import { duracao } from "@/lib/conversa";
import { api, mostrarErro, post } from "@/lib/socket";

const ESTADO: Record<EstadoVisual, { nome: string; Icone: LucideIcon }> = {
  feito: { nome: "Pronta", Icone: Check },
  fazendo: { nome: "Fazendo agora", Icone: LoaderCircle },
  falta: { nome: "Falta", Icone: CircleDashed },
  bloqueado: { nome: "Travou", Icone: TriangleAlert },
  parou: { nome: "Parou no meio", Icone: Pause },
  ressalva: { nome: "Pronta com ressalva", Icone: CircleAlert },
  espera: { nome: "Esperando o conflito", Icone: GitMerge },
};
type Gasto = { tokens?: number; usd?: number };
/** Commit curto, como o git mostra. */
const curtoCommit = (c: string) => c.slice(0, 7);
const portaoOk = (t: Tarefa) => t.portao?.etapas.every((e) => e.ok);
/** "web/src/components/Ficha.tsx" -> ".../components/Ficha.tsx": o fim do caminho é o que diz onde. */
const caminhoCurto = (c: string) => {
  const partes = c.replace(/\\/g, "/").split("/").filter(Boolean);
  return partes.length > 2 ? `…/${partes.slice(-2).join("/")}${c.endsWith("/") ? "/" : ""}` : c;
};
const quando = (ms: number) => new Date(ms).toLocaleString("pt-BR", { day: "numeric", month: "long", hour: "2-digit", minute: "2-digit" });

/**
 * O plano em tela cheia: a esfera do projeto explode e cada pedaço vira uma tarefa, ligada às que dependem dela.
 * O nó se mexe conforme o estado; tocar nele abre a ficha, com o que a IA fez e o que dá para mudar à mão.
 */
export function PaginaPlano({
  projeto: p,
  plano,
  origem,
  saindo,
  recarregar,
  onFechar,
  onSaiu,
  onAjustar,
}: {
  projeto: ProjetoResumo;
  plano: Plano | null;
  origem: Origem; // a esfera que explode, e para onde tudo volta
  saindo: boolean;
  recarregar: () => void;
  onFechar: () => void;
  onSaiu: () => void;
  onAjustar: () => void; // voltar à conversa para escrever o ajuste
}) {
  const tela = useRef<HTMLCanvasElement>(null);
  const rolo = useRef<HTMLDivElement>(null);
  const motor = useRef<ReturnType<typeof criarExplosao> | null>(null);
  const [tamanho, setTamanho] = useState({ w: 0, h: 0 });
  const [escolhido, setEscolhido] = useState<string>(); // plano
  const [trocou, setTrocou] = useState(false); // trocou de plano pelas setas: os nós entram já, sem esperar a explosão
  const [aberta, setAberta] = useState<string>(); // tarefa
  const [foco, setFoco] = useState<Provedor>();
  const [nova, setNova] = useState(false);
  const lista = useMemo(() => grupos(plano?.tarefas ?? []), [plano]);
  const g = lista.find((x) => x.id === escolhido) ?? grupoAtual(lista);
  const tarefas = g?.tarefas ?? [];
  const i = g ? lista.indexOf(g) : -1;
  const tarefa = tarefas.find((t) => t.id === aberta);
  const rota = `/projetos/${p.id}/plano`;
  // Gasto do plano e de cada tarefa (data/economia.json); relido a cada mudança do plano.
  const [gasto, setGasto] = useState<{ total: Gasto; tarefas: ({ tarefaId: string } & Gasto)[] }>();
  useEffect(() => {
    if (!g) return;
    let vivo = true;
    void api<NonNullable<typeof gasto>>("GET", `/projetos/${p.id}/gasto?plano=${encodeURIComponent(g.id)}`).then((r) => vivo && r.ok && setGasto(r.dados));
    return () => void (vivo = false);
  }, [p.id, g?.id, plano]); // eslint-disable-line react-hooks/exhaustive-deps
  const gastoPlano = gastoEmTexto(gasto?.total);
  const enviada = tarefas.find((t) => t.juncao?.estado === "enviada" && t.juncao.commit)?.juncao?.commit;

  // Só a última tarefa "fazendo" de uma IA que está trabalhando anda de verdade.
  const andando = new Set(
    p.agentes.filter(agenteOcupado).flatMap((a) => {
      const t = (plano?.tarefas ?? []).filter((x) => x.estado === "fazendo" && x.provedor === a.provedor).sort((x, y) => y.atualizadaEm - x.atualizadaEm)[0];
      return t ? [t.id] : [];
    }),
  );
  const visual = (t: Tarefa): EstadoVisual =>
    t.estado === "fazendo" && !andando.has(t.id) ? "parou" : t.estado === "feito" && t.decisao ? "ressalva" : t.estado === "bloqueado" && t.motivo === ESPERA_CONFLITO ? "espera" : t.estado;
  const agente = (ia?: Provedor) => p.agentes.find((a) => a.provedor === ia);

  const base = useMemo(() => desenhar(tarefas, tamanho.w, tamanho.h), [g, tamanho]); // eslint-disable-line react-hooks/exhaustive-deps
  // Esferas que o dono arrastou: fração do mapa, por projeto e por plano. Em pé (celular), o dedo rola a lista: não arrasta.
  const chaveSoltos = `plano-nos:${p.id}:${g?.id}`;
  const [soltos, setSoltos] = useState<Record<string, { x: number; y: number }>>({});
  useEffect(() => {
    try {
      setSoltos(JSON.parse(localStorage.getItem(chaveSoltos) ?? "{}") ?? {});
    } catch {
      setSoltos({});
    }
  }, [chaveSoltos]);
  const desenho = useMemo(() => {
    if (base.vertical) return base;
    const em = <T extends { x: number; y: number }>(id: string, l: T): T => (soltos[id] ? { ...l, x: soltos[id].x * base.largura, y: soltos[id].y * base.altura } : l);
    return { ...base, centro: em("", base.centro), nos: base.nos.map((n) => em(n.id, n)) };
  }, [base, soltos]);
  const mapa = useRef<HTMLDivElement>(null);
  const arrasto = useRef<{ id: string; dx: number; dy: number; x0: number; y0: number; moveu: boolean } | null>(null);
  const [arrastando, setArrastando] = useState<string>();
  /** Pegar e soltar uma esfera; um toque sem arrastar segue sendo um toque. */
  const arrastavel = (id: string, l: { x: number; y: number }) =>
    desenho.vertical
      ? {}
      : {
          onPointerDown: (e: React.PointerEvent<HTMLElement>) => {
            if (e.button) return;
            e.currentTarget.setPointerCapture(e.pointerId);
            const m = mapa.current!.getBoundingClientRect();
            arrasto.current = { id, dx: l.x - (e.clientX - m.left), dy: l.y - (e.clientY - m.top), x0: e.clientX, y0: e.clientY, moveu: false };
          },
          onPointerMove: (e: React.PointerEvent<HTMLElement>) => {
            const a = arrasto.current;
            if (a?.id !== id || !e.buttons) return;
            if (!a.moveu && Math.hypot(e.clientX - a.x0, e.clientY - a.y0) < 6) return; // mão tremendo num toque não arrasta
            a.moveu = true;
            setArrastando(id);
            const m = mapa.current!.getBoundingClientRect();
            const x = Math.min(base.largura - 70, Math.max(70, e.clientX - m.left + a.dx));
            const y = Math.min(base.altura - 80, Math.max(56, e.clientY - m.top + a.dy));
            setSoltos((s) => ({ ...s, [id]: { x: x / base.largura, y: y / base.altura } }));
          },
          onPointerUp: () => {
            if (arrasto.current?.moveu) setSoltos((s) => (localStorage.setItem(chaveSoltos, JSON.stringify(s)), s));
            else arrasto.current = null;
            setArrastando(undefined);
          },
          onPointerCancel: () => ((arrasto.current = null), setArrastando(undefined)),
        };
  /** Soltar depois de arrastar não abre a ficha. */
  const foiArrasto = () => {
    const sim = !!arrasto.current?.moveu;
    arrasto.current = null;
    return sim;
  };
  // Em foco: a tarefa aberta com as vizinhas, ou tudo da IA escolhida.
  const aceso = tarefa
    ? new Set([tarefa.id, ...(tarefa.depende ?? []), ...tarefas.filter((t) => t.depende?.includes(tarefa.id)).map((t) => t.id), ...(tarefa.depende?.length ? [] : [""])])
    : foco
      ? new Set(["", ...tarefas.filter((t) => t.provedor === foco).map((t) => t.id)])
      : undefined;

  useEffect(() => {
    const area = rolo.current!;
    motor.current = criarExplosao(
      tela.current!,
      origem,
      () => ({ x: area.scrollLeft, y: area.scrollTop - area.offsetTop }),
      () => ({ topo: area.offsetTop, pe: area.offsetTop + area.clientHeight, rola: area.scrollHeight > area.clientHeight + 1 }),
    );
    const ro = new ResizeObserver(() => setTamanho({ w: area.clientWidth, h: area.clientHeight }));
    ro.observe(area);
    return () => {
      ro.disconnect();
      motor.current?.parar();
    };
  }, []); // eslint-disable-line react-hooks/exhaustive-deps
  useLayoutEffect(() => {
    if (tamanho.w) motor.current?.mostrar({ desenho, aceso, tarefas: new Map(tarefas.map((t) => [t.id, { estado: visual(t), ia: t.provedor }])) });
  });
  useEffect(() => {
    if (saindo) motor.current?.implodir(onSaiu);
  }, [saindo]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    const tecla = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      if (aberta) setAberta(undefined);
      else if (nova) setNova(false);
      else onFechar();
    };
    addEventListener("keydown", tecla);
    return () => removeEventListener("keydown", tecla);
  });

  async function mudar(metodo: string, caminho: string, corpo?: unknown) {
    const r = await api(metodo, caminho, corpo);
    if (!r.ok) mostrarErro(r.erro);
    recarregar();
    return r.ok;
  }
  const ir = (n: number) => {
    setEscolhido(lista[n].id);
    setTrocou(true);
    setAberta(undefined);
    setFoco(undefined);
    rolo.current?.scrollTo({ left: 0, top: 0 });
  };

  const feitas = tarefas.filter((t) => t.estado === "feito").length;
  const comRessalva = tarefas.filter((t) => visual(t) === "ressalva").length;
  const prontas =
    feitas === tarefas.length
      ? feitas === 1
        ? comRessalva
          ? "Tarefa pronta com ressalva"
          : "Tarefa pronta"
        : `As ${feitas} tarefas prontas${comRessalva ? `, ${comRessalva} com ressalva` : ""}`
      : `${feitas} de ${tarefas.length} ${tarefas.length === 1 ? "pronta" : "prontas"}${comRessalva ? `, ${comRessalva} com ressalva` : ""}`;
  // Pendência: travou ou parou no meio; o que falta só conta se nada do plano anda (senão ele chega lá sozinho).
  const parado = !tarefas.some((t) => andando.has(t.id));
  const pendente = (t: Tarefa) => ["bloqueado", "parou"].includes(visual(t)) || (t.estado === "falta" && parado);
  const pendentes = tarefas.filter(pendente);
  async function resolver(ids: string[]) {
    const ok = await post(`${rota}/resolver`, { tarefas: ids });
    recarregar();
    return ok;
  }
  const esperaOk = plano?.aguardando && g === lista.at(-1);
  const ias = [...new Set(tarefas.flatMap((t) => (t.provedor ? [t.provedor] : [])))];

  return (
    <section className="pagina-plano" data-saindo={saindo} aria-label={`Plano de ${p.nome}`}>
      <canvas ref={tela} aria-hidden="true" />
      <header>
        <div className="titulo-plano">
          <h2 title={g?.pedido}>{!plano ? "Carregando o plano" : !g ? "Nenhum plano ainda" : (g.pedido ?? `Plano de ${quando(g.criadaEm)}`)}</h2>
          {lista.length > 1 && (
            <nav aria-label="Outros planos">
              <button type="button" className="redondo menor" aria-label="Plano anterior" disabled={i <= 0} onClick={() => ir(i - 1)}>
                <ChevronLeft size={18} aria-hidden="true" />
              </button>
              <span>
                {i + 1} de {lista.length}
              </span>
              <button type="button" className="redondo menor" aria-label="Próximo plano" disabled={i >= lista.length - 1} onClick={() => ir(i + 1)}>
                <ChevronRight size={18} aria-hidden="true" />
              </button>
            </nav>
          )}
        </div>
        {g && (
          <div className="ias-plano">
            <span role="status" data-ressalva={comRessalva > 0}>
              {comRessalva > 0 && <CircleAlert size={14} aria-hidden="true" />}
              {prontas}
            </span>
            {ias.map((ia) => {
              const dela = tarefas.filter((t) => t.provedor === ia);
              return (
                <button key={ia} type="button" aria-pressed={foco === ia} title={`Destacar as tarefas do ${NOME_PROVEDOR[ia]}`} onClick={() => (setAberta(undefined), setFoco(foco === ia ? undefined : ia))}>
                  <PontoIa ia={ia} ativa={dela.some((t) => andando.has(t.id))} />
                  {NOME_PROVEDOR[ia]}
                  <small>
                    {dela.filter((t) => t.estado === "feito").length}/{dela.length}
                  </small>
                </button>
              );
            })}
          </div>
        )}
        {g && (gastoPlano || enviada) && (
          <p className="gasto-plano">
            {gastoPlano && (
              <span>
                <Coins size={14} aria-hidden="true" /> {gastoPlano}
              </span>
            )}
            {enviada && (
              <span className="enviado">
                <CloudUpload size={14} aria-hidden="true" /> Enviado para a main · <code>{curtoCommit(enviada)}</code>
              </span>
            )}
          </p>
        )}
      </header>

      <div className="rolo" ref={rolo} data-rola={desenho.altura > tamanho.h + 1} onScroll={() => motor.current?.rolou()} onClick={(e) => !(e.target as HTMLElement).closest(".no") && (setAberta(undefined), setFoco(undefined))}>
        <div className="mapa" ref={mapa} key={g?.id} data-vertical={desenho.vertical} data-trocou={trocou} style={{ width: desenho.largura, height: desenho.altura }}>
          {g && tamanho.w > 0 && (
            <>
              <div className={`no fuseco${arrastando === "" ? " solto" : ""}`} style={lugar(desenho.centro, desenho.texto, desenho.vertical, 0)} {...arrastavel("", desenho.centro)} onClick={foiArrasto}>
                <span className="rotulo">
                  <b>Fuseco</b>
                  <small>{tarefas.length === 1 ? "Pediu 1 tarefa" : `Dividiu em ${tarefas.length} tarefas`}</small>
                </span>
              </div>
              {desenho.nos.map((n) => {
                const t = tarefas.find((x) => x.id === n.id)!;
                const v = visual(t);
                const { nome, Icone } = ESTADO[v];
                return (
                  <button
                    key={n.id}
                    type="button"
                    className={`no ${v}${arrastando === n.id ? " solto" : ""}`}
                    {...arrastavel(n.id, n)}
                    data-apagado={!!aceso && !aceso.has(n.id)}
                    aria-expanded={aberta === n.id}
                    style={{ ...lugar(n, desenho.texto, desenho.vertical, n.etapa + 1), ...(t.provedor && ({ "--ia": COR_IA[t.provedor] } as CSSProperties)) }}
                    onClick={() => !foiArrasto() && (setFoco(undefined), setNova(false), setAberta(aberta === n.id ? undefined : n.id))}
                  >
                    <span className="rotulo">
                      <b>{t.titulo}</b>
                      <small>
                        <Icone size={14} aria-hidden="true" className={v === "fazendo" ? "gira" : ""} />
                        {t.provedor ? `${NOME_PROVEDOR[t.provedor]}: ${nome.toLowerCase()}` : nome}
                        {t.portao && <i className="sinal-portao" data-ok={portaoOk(t)} role="img" aria-label={portaoOk(t) ? "Portão verde" : "Portão vermelho"} title={portaoOk(t) ? "Passou no portão" : "Não passou no portão"} />}
                      </small>
                      {v === "fazendo" && agente(t.provedor)?.atividade && <em>{agente(t.provedor)!.atividade}</em>}
                    </span>
                  </button>
                );
              })}
            </>
          )}
        </div>
        {plano && !g && <p className="plano-vazio">Peça algo na conversa. O Fuseco divide o trabalho entre as IAs e o plano aparece aqui.</p>}
      </div>

      {tarefa ? (
        <Ficha
          key={tarefa.id}
          tarefa={tarefa}
          estado={visual(tarefa)}
          gasto={tarefa.custo ?? gasto?.tarefas.find((x) => x.tarefaId === tarefa.id)}
          conflito={tarefas.find((x) => x.instrucao === `Resolver o conflito de "${tarefa.titulo}" com o ramo do plano.`)?.titulo.match(/^Resolver conflito em (.+)/)?.[1]}
          podeResolver={pendente(tarefa) && !esperaOk}
          provedores={p.agentes.map((a) => a.provedor)}
          rota={`${rota}/${tarefa.id}`}
          mudar={mudar}
          onResolver={() => void resolver([tarefa.id]).then((ok) => ok && setAberta(undefined))}
          onFechar={() => setAberta(undefined)}
        />
      ) : nova ? (
        <NovaTarefa
          provedores={p.agentes.map((a) => a.provedor)}
          onFechar={() => setNova(false)}
          onCriar={async (titulo, provedor) => {
            if (await mudar("POST", rota, { titulo, ...(provedor && { provedor }), ...(g && { plano: g.id }) })) setNova(false);
          }}
        />
      ) : (
        plano && (
          <div className="acoes-plano">
            {esperaOk && (
              <button type="button" className="botao claro" onClick={() => void post(`/projetos/${p.id}/coordenador/comecar`)}>
                <Play size={15} aria-hidden="true" /> {feitas ? "Continuar de onde parou" : "Começar"}
              </button>
            )}
            {esperaOk && (
              <button type="button" className="botao vidro" onClick={onAjustar}>
                Pedir ajuste
              </button>
            )}
            {!esperaOk && pendentes.length > 0 && (
              <button type="button" className="botao claro" onClick={() => void resolver(pendentes.map((t) => t.id))}>
                <Wrench size={15} aria-hidden="true" /> {pendentes.length === 1 ? "Resolver a pendência" : `Resolver as ${pendentes.length} pendências`}
              </button>
            )}
            <button type="button" className="botao vidro" onClick={() => setNova(true)}>
              <Plus size={16} aria-hidden="true" /> Tarefa
            </button>
            {Object.keys(soltos).length > 0 && (
              <button type="button" className="botao vidro" onClick={() => (localStorage.removeItem(chaveSoltos), setSoltos({}))}>
                <RotateCcw size={15} aria-hidden="true" /> Arrumar
              </button>
            )}
          </div>
        )
      )}
    </section>
  );
}

/** Deitado, o rótulo fica embaixo da bolinha; em pé, ao lado. O botão cobre os dois. */
function lugar(l: { x: number; y: number; r: number }, texto: number, vertical: boolean, vez: number): CSSProperties {
  const R = l.r * 1.5;
  const base = { "--vez": vez, "--bola": `${R * 2}px` } as CSSProperties;
  return vertical ? { ...base, left: l.x - R, top: l.y - R, width: R * 2 + 12 + texto - (l.x - 58), minHeight: R * 2 } : { ...base, left: l.x - texto / 2, top: l.y - R, width: texto };
}

function SeletorIa({ provedores, valor, onMudar }: { provedores: Provedor[]; valor: Provedor | ""; onMudar: (p: Provedor | "") => void }) {
  // A IA já escolhida continua na lista mesmo se saiu do projeto.
  const opcoes = valor && !provedores.includes(valor) ? [...provedores, valor] : provedores;
  return (
    <select className="campo" aria-label="IA responsável" value={valor} onChange={(e) => onMudar(e.target.value as Provedor | "")}>
      <option value="">Sem IA</option>
      {opcoes.map((p) => (
        <option key={p} value={p}>
          {NOME_PROVEDOR[p]}
        </option>
      ))}
    </select>
  );
}

/** Título e motivo gravam ao sair do campo; estado e IA, na hora. */
function Ficha({
  tarefa: t,
  estado,
  gasto,
  conflito,
  podeResolver,
  provedores,
  rota,
  mudar,
  onResolver,
  onFechar,
}: {
  tarefa: Tarefa;
  estado: EstadoVisual;
  gasto?: Gasto;
  conflito?: string; // arquivos, do título da tarefa que o coordenador criou para resolver
  podeResolver: boolean;
  onResolver: () => void;
  provedores: Provedor[];
  rota: string;
  mudar: (metodo: string, caminho: string, corpo?: unknown) => Promise<boolean>;
  onFechar: () => void;
}) {
  const [titulo, setTitulo] = useState(t.titulo);
  const [motivo, setMotivo] = useState(t.motivo ?? "");
  const salvarTitulo = () => {
    if (titulo.trim() && titulo.trim() !== t.titulo) void mudar("PATCH", rota, { titulo });
    else setTitulo(t.titulo);
  };
  // "Claude: fiz isto" -> o nome da IA já está na ficha.
  const resultado = t.resultado?.replace(/^(?:Claude|Codex|Antigravity):\s*/, "");
  const [saida, setSaida] = useState(false);
  const falhou = t.portao?.etapas.find((e) => !e.ok);
  const j = t.juncao;
  const gastou = gastoEmTexto(gasto);
  return (
    <div className="ficha" role="region" aria-label={`Tarefa ${t.titulo}`}>
      <header>
        <input aria-label="Título da tarefa" maxLength={200} value={titulo} onChange={(e) => setTitulo(e.target.value)} onBlur={salvarTitulo} onKeyDown={(e) => e.key === "Enter" && e.currentTarget.blur()} />
        <button type="button" className="redondo menor" aria-label="Fechar a ficha" onClick={onFechar}>
          <X size={17} aria-hidden="true" />
        </button>
      </header>
      {resultado && <p>{resultado}</p>}
      {estado === "parou" && <p>Nenhuma IA está nesta tarefa agora.</p>}
      {estado === "ressalva" && (
        <p className="aviso-ressalva">
          <CircleAlert size={15} aria-hidden="true" /> Pronta com ressalva: não passou no portão. O supervisor decidiu seguir assim.
        </p>
      )}
      {estado === "espera" && <p>Passou no portão, mas conflitou com o ramo do plano. Fica pronta quando a tarefa que resolve o conflito juntar.</p>}
      {t.objetivo && t.objetivo !== resultado && <p>{t.objetivo}</p>}
      {(t.criterio || t.area?.length || t.naoTocar?.length || t.portao || (j && j.estado !== "pendente") || gastou || t.decisao) && (
        <dl className="ficha-dados">
          {t.criterio && (
            <>
              <dt>Pronto quando</dt>
              <dd>{t.criterio}</dd>
            </>
          )}
          {!!t.area?.length && (
            <>
              <dt>Mexe em</dt>
              <dd className="caminhos">
                {t.area.map((c) => (
                  <code key={c} title={c}>
                    {caminhoCurto(c)}
                  </code>
                ))}
              </dd>
            </>
          )}
          {!!t.naoTocar?.length && (
            <>
              <dt>Não tocar</dt>
              <dd className="caminhos">
                {t.naoTocar.map((c) => (
                  <code key={c} title={c}>
                    {caminhoCurto(c)}
                  </code>
                ))}
              </dd>
            </>
          )}
          {t.portao && (
            <>
              <dt>Portão</dt>
              <dd>
                <ul className="etapas-portao">
                  {t.portao.etapas.map((e) => (
                    <li key={e.nome} data-ok={e.ok}>
                      {e.ok ? <Check size={14} aria-label="Passou" /> : <X size={14} aria-label="Falhou" />}
                      {e.nome}
                      <small>{duracao(e.ms)}</small>
                    </li>
                  ))}
                </ul>
                {falhou && (
                  <div className="erro-portao">
                    <p>{falhou.erro ?? `${falhou.nome} falhou.`}</p>
                    {falhou.saida && (
                      <button type="button" aria-expanded={saida} onClick={() => setSaida(!saida)}>
                        {saida ? "Esconder a saída" : "Ver saída"}
                      </button>
                    )}
                    {saida && falhou.saida && <pre>{falhou.saida.trimEnd().split("\n").slice(-14).join("\n")}</pre>}
                  </div>
                )}
              </dd>
            </>
          )}
          {j && j.estado !== "pendente" && (
            <>
              <dt>Junção</dt>
              <dd className={`juncao ${j.estado}`}>
                {j.estado === "enviada" ? <CloudUpload size={14} aria-hidden="true" /> : j.estado === "conflito" ? <TriangleAlert size={14} aria-hidden="true" /> : <GitMerge size={14} aria-hidden="true" />}
                {j.estado === "juntada" && "Juntada ao ramo do plano"}
                {j.estado === "conflito" && (conflito ? `Conflito em ${conflito}` : "Conflito ao juntar com o ramo do plano")}
                {j.estado === "enviada" && (
                  <>
                    Enviada para a main{j.commit && <code>{curtoCommit(j.commit)}</code>}
                  </>
                )}
              </dd>
            </>
          )}
          {gastou && (
            <>
              <dt>Gasto</dt>
              <dd>{gastou}</dd>
            </>
          )}
          {t.decisao && (
            <>
              <dt>Supervisor</dt>
              <dd>{t.decisao}</dd>
            </>
          )}
        </dl>
      )}
      {t.estado === "bloqueado" && estado !== "espera" && (
        <label>
          Por que travou
          <textarea
            className="campo"
            rows={2}
            maxLength={500}
            value={motivo}
            onChange={(e) => setMotivo(e.target.value)}
            onBlur={() => motivo.trim() !== (t.motivo ?? "") && void mudar("PATCH", rota, { motivo: motivo || null })}
          />
        </label>
      )}
      {podeResolver && (
        <div className="resolver">
          <button
            type="button"
            className="botao claro"
            onClick={async () => {
              if (motivo.trim() !== (t.motivo ?? "")) await mudar("PATCH", rota, { motivo: motivo || null }); // o motivo novo vai junto
              onResolver();
            }}
          >
            <Wrench size={15} aria-hidden="true" /> {t.provedor ? `Mandar o ${NOME_PROVEDOR[t.provedor]} resolver` : "Mandar resolver"}
          </button>
          <button type="button" className="botao vidro" onClick={() => void mudar("PATCH", rota, { estado: "feito", motivo: null }).then((ok) => ok && onFechar())}>
            <CircleCheck size={15} aria-hidden="true" /> Já resolvi
          </button>
        </div>
      )}
      <footer>
        <select className="campo" aria-label="Situação" value={t.estado} onChange={(e) => void mudar("PATCH", rota, { estado: e.target.value })}>
          {(["falta", "fazendo", "feito", "bloqueado"] as EstadoTarefa[]).map((e) => (
            <option key={e} value={e}>
              {e === "fazendo" ? "Fazendo" : ESTADO[e].nome}
            </option>
          ))}
        </select>
        <SeletorIa provedores={provedores} valor={t.provedor ?? ""} onMudar={(x) => void mudar("PATCH", rota, { provedor: x || null })} />
        <button type="button" className="redondo menor" aria-label={`Apagar ${t.titulo}`} title="Apagar tarefa" onClick={() => void mudar("DELETE", rota)}>
          <Trash2 size={16} aria-hidden="true" />
        </button>
      </footer>
    </div>
  );
}

function NovaTarefa({ provedores, onCriar, onFechar }: { provedores: Provedor[]; onCriar: (titulo: string, ia: Provedor | "") => Promise<void>; onFechar: () => void }) {
  const [titulo, setTitulo] = useState("");
  const [ia, setIa] = useState<Provedor | "">("");
  return (
    <form
      className="ficha"
      aria-label="Nova tarefa"
      onSubmit={(e) => {
        e.preventDefault();
        if (titulo.trim()) void onCriar(titulo, ia);
      }}
    >
      <header>
        <input autoFocus aria-label="Nova tarefa" placeholder="O que falta fazer?" maxLength={200} autoComplete="off" value={titulo} onChange={(e) => setTitulo(e.target.value)} />
        <button type="button" className="redondo menor" aria-label="Cancelar" onClick={onFechar}>
          <X size={17} aria-hidden="true" />
        </button>
      </header>
      <footer>
        <SeletorIa provedores={provedores} valor={ia} onMudar={setIa} />
        <button type="submit" className="botao claro" disabled={!titulo.trim()}>
          Adicionar ao plano
        </button>
      </footer>
    </form>
  );
}
