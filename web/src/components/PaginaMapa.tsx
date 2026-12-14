import { useEffect, useLayoutEffect, useRef, useState, type CSSProperties } from "react";
import { LoaderCircle, RefreshCw, Sparkles } from "lucide-react";
import type { EventoWs, ProjetoResumo } from "../../../src/tipos";
import { arrumar, lerFluxo, type Fluxo } from "@/lib/fluxo-mapa";
import { gastoEmTexto } from "@/lib/projetos";
import { api, enderecoWs, mostrarErro } from "@/lib/socket";
import { Texto } from "./Texto";

/** O MapaProjeto de src/orquestra/contratos.ts (importar de lá traria os tipos do servidor para a tela). */
type MapaProjeto = { texto: string; commit?: string; geradoEm: number; custo?: { tokens: number; usd: number } };
const quando = (ms: number) => new Date(ms).toLocaleString("pt-BR", { day: "numeric", month: "long", hour: "2-digit", minute: "2-digit" });
const MERMAID = /```mermaid\s*\n([\s\S]*?)```/g;

/** Seções "## Título" do mapa; o que vem antes (o "# Mapa de ...") fica de fora. */
const secoes = (texto: string) =>
  texto
    .split(/^## /m)
    .slice(1)
    .map((s, i) => {
      const quebra = s.indexOf("\n");
      return { id: `secao-mapa-${i}`, titulo: (quebra < 0 ? s : s.slice(0, quebra)).replace(/\s+[—-]\s.*$/, "").trim(), corpo: quebra < 0 ? "" : s.slice(quebra + 1).trim() };
    });

/**
 * O mapa do projeto (.fuseco/mapa.md) em tela cheia: o que o Fuseco sabe da estrutura do projeto e lê antes de planejar.
 * Texto legível por seção e os fluxos desenhados pela própria tela.
 */
export function PaginaMapa({ projeto: p }: { projeto: ProjetoResumo }) {
  const [mapa, setMapa] = useState<MapaProjeto | null>();
  const [fazendo, setFazendo] = useState(false);
  const [custo, setCusto] = useState<string>();
  const ler = () => api<{ mapa: MapaProjeto | null }>("GET", `/projetos/${p.id}/mapa`).then((r) => (r.ok ? setMapa(r.dados.mapa) : (mostrarErro(r.erro), setMapa(null))));
  useEffect(() => {
    void ler();
    // O coordenador atualiza o mapa no fim de cada plano: a página acompanha.
    const ws = new WebSocket(enderecoWs("ws"));
    ws.onmessage = (m) => {
      try {
        const ev = JSON.parse(String(m.data)) as EventoWs;
        if (ev.tipo === "mapa" && ev.projetoId === p.id) void ler();
      } catch {
        /* evento que não é JSON */
      }
    };
    return () => ws.close();
  }, [p.id]); // eslint-disable-line react-hooks/exhaustive-deps

  async function fazer() {
    setFazendo(true);
    setCusto(undefined);
    const r = await api<{ mapa: MapaProjeto }>("POST", `/projetos/${p.id}/mapa`);
    setFazendo(false);
    if (!r.ok) return mostrarErro(r.erro);
    setMapa(r.dados.mapa);
    setCusto(r.dados.mapa.custo ? `Custou ${gastoEmTexto(r.dados.mapa.custo)}.` : "Nada mudou no projeto desde o último mapa.");
  }

  const lista = mapa ? secoes(mapa.texto) : [];
  return (
    <section className="pagina-plano pagina-mapa" aria-label={`Mapa de ${p.nome}`}>
      <header>
        <div className="titulo-plano">
          <div>
            <h2>Mapa do projeto</h2>
            {mapa && (
              <p className="sobre-mapa">
                Feito em {quando(mapa.geradoEm)}
                {mapa.commit && (
                  <>
                    {" "}
                    no commit <code>{mapa.commit.slice(0, 7)}</code>
                  </>
                )}
              </p>
            )}
          </div>
          {mapa && (
            <button type="button" className="botao vidro" disabled={fazendo} onClick={() => void fazer()}>
              {fazendo ? <LoaderCircle size={15} className="gira" aria-hidden="true" /> : <RefreshCw size={15} aria-hidden="true" />}
              {fazendo ? "Atualizando" : "Atualizar mapa"}
            </button>
          )}
        </div>
        {(fazendo || custo) && (
          <p className="gasto-plano" role="status">
            {fazendo ? "A IA está lendo o projeto. Pode levar uns 2 minutos." : custo}
          </p>
        )}
        {lista.length > 0 && (
          <nav className="secoes-mapa" aria-label="Seções do mapa">
            {lista.map((s) => (
              <a key={s.id} href={`#${s.id}`} onClick={(e) => (e.preventDefault(), document.getElementById(s.id)?.scrollIntoView({ behavior: matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth" }))}>
                {s.titulo}
              </a>
            ))}
          </nav>
        )}
      </header>

      <div className="rolo-mapa">
        {mapa === undefined ? (
          <p className="plano-vazio">Carregando o mapa</p>
        ) : !mapa ? (
          <div className="mapa-vazio">
            <p>Ainda não há mapa. Com ele, o Fuseco planeja sem reler o projeto inteiro a cada pedido, e gasta menos.</p>
            <button type="button" className="botao claro" disabled={fazendo} onClick={() => void fazer()}>
              {fazendo ? <LoaderCircle size={15} className="gira" aria-hidden="true" /> : <Sparkles size={15} aria-hidden="true" />}
              {fazendo ? "Gerando o mapa" : "Gerar mapa"}
            </button>
          </div>
        ) : (
          <div className="mapa-texto">
            {(lista.length ? lista : [{ id: "secao-mapa-0", titulo: "", corpo: mapa.texto }]).map((s) => (
              <section key={s.id} id={s.id} aria-label={s.titulo || undefined}>
                {s.titulo && <h3>{s.titulo}</h3>}
                {s.corpo.split(MERMAID).map((parte, i) => (i % 2 ? <Desenho key={i} codigo={parte} /> : parte.trim() && <Texto key={i}>{parte}</Texto>))}
              </section>
            ))}
          </div>
        )}
      </div>
    </section>
  );
}

const ALT = 58;
const VAO = 40;

/** Um bloco mermaid: flowchart vira desenho; outro tipo de diagrama fica como código. */
function Desenho({ codigo }: { codigo: string }) {
  const caixa = useRef<HTMLDivElement>(null);
  const [w, setW] = useState(0);
  useLayoutEffect(() => {
    // Sem o recuo da caixa: o desenho cabe no espaço de dentro.
    const ro = new ResizeObserver(() => caixa.current && setW(caixa.current.clientWidth - parseFloat(getComputedStyle(caixa.current).paddingLeft) * 2));
    if (caixa.current) ro.observe(caixa.current);
    return () => ro.disconnect();
  }, []);
  const f = lerFluxo(codigo);
  if (!f) return <Texto>{"```\n" + codigo + "```"}</Texto>;
  return (
    <div className="fluxo-mapa" ref={caixa}>
      {w > 0 && <Fluxograma f={f} w={w} />}
    </div>
  );
}

const COR_FORMA = { caixa: undefined, redondo: "232, 134, 95", decisao: "125, 179, 255" };

function Fluxograma({ f, w }: { f: Fluxo; w: number }) {
  const { lugares, largura, altura, larg: LARG, deitado } = arrumar(f, w, ALT, VAO);
  const em = new Map(lugares.map((l) => [l.id, l]));
  const pontas = (de: string, para: string) => {
    const a = em.get(de)!;
    const b = em.get(para)!;
    if (deitado) {
      const [x0, y0, x1, y1] = [a.x + LARG, a.y + ALT / 2, b.x, b.y + ALT / 2];
      const d = Math.max(30, Math.abs(x1 - x0) / 2);
      return { d: `M${x0},${y0} C${x0 + d},${y0} ${x1 - d},${y1} ${x1},${y1}`, meio: { x: (x0 + x1) / 2, y: (y0 + y1) / 2 } };
    }
    const [x0, y0, x1, y1] = [a.x + LARG / 2, a.y + ALT, b.x + LARG / 2, b.y];
    const d = Math.max(24, Math.abs(y1 - y0) / 2);
    return { d: `M${x0},${y0} C${x0},${y0 + d} ${x1},${y1 - d} ${x1},${y1}`, meio: { x: (x0 + x1) / 2, y: (y0 + y1) / 2 } };
  };
  const linhas = f.ligacoes.filter((l) => em.has(l.de) && em.has(l.para) && l.de !== l.para).map((l) => ({ ...l, ...pontas(l.de, l.para) }));
  return (
    <div className="fluxo-desenho" role="img" aria-label={f.ligacoes.map((l) => `${f.nos.find((n) => n.id === l.de)?.texto} para ${f.nos.find((n) => n.id === l.para)?.texto}`).join("; ")} style={{ width: largura, height: altura }}>
      <svg width={largura} height={altura} aria-hidden="true">
        <defs>
          <marker id="ponta-fluxo" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse">
            <path d="M0,0 L10,5 L0,10 z" />
          </marker>
        </defs>
        {linhas.map((l, i) => (
          <path key={i} d={l.d} markerEnd="url(#ponta-fluxo)" />
        ))}
      </svg>
      {f.nos.map((n) => {
        const l = em.get(n.id)!;
        return (
          <span key={n.id} className={`no-fluxo ${n.forma}`} title={n.texto} style={{ left: l.x, top: l.y, width: LARG, height: ALT, ...(COR_FORMA[n.forma] && ({ "--cor": COR_FORMA[n.forma] } as CSSProperties)) }}>
            {n.texto}
          </span>
        );
      })}
      {linhas.map(
        (l, i) =>
          l.rotulo && (
            <small key={i} className="rotulo-fluxo" style={{ left: l.meio.x, top: l.meio.y }}>
              {l.rotulo}
            </small>
          ),
      )}
    </div>
  );
}
