import { memo, useEffect, useMemo, useState, type CSSProperties } from "react";
import { Ban, Bot, Check, ChevronRight, Circle, FilePen, FilePlus2, FileText, Globe, Image, ListTodo, LoaderCircle, Search, Terminal, Wrench, X, type LucideIcon } from "lucide-react";
import type { AgenteResumo, EntradaLinha, PassoTrabalho, Provedor, Tarefa } from "../../../src/tipos";
import { contar, duracao, frase, montarConversa, separarPlano, type Bloco, type Parte } from "@/lib/conversa";
import { COR_IA } from "@/lib/nucleo";
import { agenteOcupado, hora, NOME_PROVEDOR } from "@/lib/projetos";
import { comandoLimpo } from "../../../src/frases-passos";
import type { Plano } from "@/lib/plano";
import { ehMidia, Midia } from "./Midia";
import { PontoIa } from "./Gaveta";
import { Copiar, Texto } from "./Texto";

const ICONE: Record<PassoTrabalho["acao"], LucideIcon> = {
  ler: FileText,
  editar: FilePen,
  criar: FilePlus2,
  rodar: Terminal,
  procurar: Search,
  web: Globe,
  midia: Image,
  tarefas: ListTodo,
  ajudante: Bot,
  pensar: LoaderCircle,
  outra: Wrench,
};
const A_VISTA = 4; // passos mostrados enquanto a IA trabalha; os anteriores ficam recolhidos

/** Relógio que só anda enquanto alguém trabalha. */
function useAgora(ligado: boolean) {
  const [agora, setAgora] = useState(Date.now());
  useEffect(() => {
    if (!ligado) return;
    setAgora(Date.now());
    const t = setInterval(() => setAgora(Date.now()), 1000);
    return () => clearInterval(t);
  }, [ligado]);
  return agora;
}

const primeira = (partes: Parte[]) => (partes[0]?.tipo === "passos" ? partes[0].itens[0] : partes[0]?.e);

/** Conversa única do projeto: você, o Fuseco e um cartão por trabalho de cada IA, ao vivo. */
export function Conversa({
  linha,
  parciais,
  agentes,
  plano,
  logCompleto,
  projetoId,
  onComecar,
  onAjustar,
}: {
  linha: EntradaLinha[];
  parciais: Partial<Record<Provedor, string>>; // o que cada IA está escrevendo agora
  agentes: AgenteResumo[];
  plano: Plano | null;
  logCompleto: boolean;
  projetoId: string;
  onComecar: () => void;
  onAjustar: () => void;
}) {
  const blocos = useMemo(() => montarConversa(linha), [linha]);
  const ultimoPlano = blocos.reduce((u, b, i) => (b.tipo === "fuseco" && b.plano ? i : u), -1);
  const ultimoDaIa = new Map<Provedor, number>();
  blocos.forEach((b, i) => b.tipo === "trabalho" && ultimoDaIa.set(b.ia, i));
  // Começou agora e ainda não fez nada (a mensagem foi direto para ela): o cartão já aparece, pensando.
  const comecando = agentes.filter((a) => {
    if (!agenteOcupado(a)) return false;
    const b = blocos[ultimoDaIa.get(a.provedor) ?? -1];
    if (b?.tipo !== "trabalho") return true;
    return blocos.some((x) => x.tipo === "voce" && x.para === a.provedor && x.e.quando >= b.fim);
  });

  return (
    <>
      {blocos.map((b, i) => {
        if (b.tipo === "voce") return <Voce key={b.e.n} e={b.e} para={agentes.length > 1 ? b.para : undefined} />;
        if (b.tipo === "aviso") return <Aviso key={b.e.n} e={b.e} inteiro={logCompleto} />;
        if (b.tipo === "fuseco") return <Fuseco key={b.e.n} e={b.e} titulos={b.plano} plano={i === ultimoPlano ? plano : null} onComecar={onComecar} onAjustar={onAjustar} />;
        const atual = ultimoDaIa.get(b.ia) === i && !comecando.some((x) => x.provedor === b.ia);
        return (
          <Trabalho
            key={`${b.ia}-${(b.tarefa ?? primeira(b.partes))?.n}`}
            bloco={b}
            agente={atual ? agentes.find((x) => x.provedor === b.ia) : undefined}
            parcial={atual ? parciais[b.ia] : undefined}
            inteiro={logCompleto}
            projetoId={projetoId}
          />
        );
      })}
      {comecando.map((a) => (
        <Trabalho
          key={`${a.provedor}-novo`}
          bloco={{ tipo: "trabalho", ia: a.provedor, partes: [], inicio: a.desde ?? Date.now(), fim: 0 }}
          agente={a}
          parcial={parciais[a.provedor]}
          inteiro={logCompleto}
          projetoId={projetoId}
        />
      ))}
    </>
  );
}

const Voce = memo(function Voce({ e, para }: { e: EntradaLinha; para?: Provedor }) {
  return (
    <div className="fala-voce">
      {para && (
        <span>
          <PontoIa ia={para} /> Para o {NOME_PROVEDOR[para]}
        </span>
      )}
      <p>{e.texto}</p>
    </div>
  );
});

const Aviso = ({ e, inteiro }: { e: EntradaLinha; inteiro: boolean }) => (
  <p className={`aviso-linha${inteiro ? "" : " line-clamp-3"}`} title={inteiro ? undefined : e.texto}>
    {e.texto}
  </p>
);

// ---------- Fuseco e o plano ----------

const ESTADO_TAREFA: Record<Tarefa["estado"], { nome: string; Icone: LucideIcon }> = {
  falta: { nome: "Na vez", Icone: Circle },
  fazendo: { nome: "Fazendo", Icone: LoaderCircle },
  feito: { nome: "Feita", Icone: Check },
  bloqueado: { nome: "Parada", Icone: Ban },
};

function Fuseco({ e, titulos, plano, onComecar, onAjustar }: { e: EntradaLinha; titulos?: string[]; plano: Plano | null; onComecar: () => void; onAjustar: () => void }) {
  const { texto } = separarPlano(e.texto);
  // Relatório do fim do plano (coordenador novo): a primeira linha é o resultado e fica em destaque.
  const relatorio = /^Plano (?:pronto|fechado):/.test(texto);
  const quebra = texto.indexOf("\n");
  // As tarefas do plano pelo título; a mais nova vale, se o dono repetiu um pedido.
  const tarefas = titulos?.map((t): Partial<Tarefa> & { titulo: string } => plano?.tarefas.filter((x) => x.titulo === t).at(-1) ?? { titulo: t });
  const feitas = tarefas?.filter((t) => t.estado === "feito").length ?? 0;
  const andando = !!plano && !plano.aguardando;
  return (
    <div className="fala-fuseco">
      <header>
        <i aria-hidden="true" />
        <b>Fuseco</b>
        <time>{hora(e.quando)}</time>
      </header>
      {relatorio ? (
        <>
          <p className="manchete">{quebra < 0 ? texto : texto.slice(0, quebra)}</p>
          {quebra >= 0 && <Texto>{texto.slice(quebra + 1).trim()}</Texto>}
        </>
      ) : (
        texto && <Texto>{texto}</Texto>
      )}
      {tarefas && (
        <section className="cartao-plano" aria-label="Plano">
          <div className="cabeca-plano">
            <b>Plano</b>
            {andando && (
              <span>
                {feitas} de {tarefas.length}
              </span>
            )}
          </div>
          {andando && (
            <div className="progresso" role="progressbar" aria-valuenow={feitas} aria-valuemax={tarefas.length} aria-label="Tarefas feitas">
              <i style={{ width: `${(feitas / tarefas.length) * 100}%` }} />
            </div>
          )}
          <ol>
            {tarefas.map((t, i) => {
              const s = t.estado && t.estado !== "falta" ? ESTADO_TAREFA[t.estado] : undefined;
              return (
                <li key={`${i}-${t.titulo}`} className={t.estado}>
                  <span className="sinal" title={t.estado && ESTADO_TAREFA[t.estado].nome}>
                    {s ? <s.Icone size={14} aria-label={s.nome} /> : i + 1}
                  </span>
                  <span className="min-w-0 flex-1">
                    {t.titulo}
                    {t.motivo && <small>{t.motivo}</small>}
                    {t.estado === "feito" && t.resultado && <small className="feito-por">{t.resultado.replace(/^[^:]+: /, "")}</small>}
                  </span>
                  {t.provedor && (
                    <span className="de-quem">
                      <PontoIa ia={t.provedor} ativa={t.estado === "fazendo"} /> {NOME_PROVEDOR[t.provedor]}
                    </span>
                  )}
                </li>
              );
            })}
          </ol>
          {plano?.aguardando && (
            <footer>
              <button type="button" className="botao claro" onClick={onComecar}>
                Começar
              </button>
              <button type="button" className="botao" onClick={onAjustar}>
                Ajustar
              </button>
            </footer>
          )}
        </section>
      )}
    </div>
  );
}

// ---------- Cartão de trabalho de uma IA ----------

/** `agente`: só no trabalho mais novo da IA, o que pode estar em andamento. */
function Trabalho({ bloco: b, agente: a, parcial, inteiro, projetoId }: { bloco: Extract<Bloco, { tipo: "trabalho" }>; agente?: AgenteResumo; parcial?: string; inteiro: boolean; projetoId: string }) {
  const c = contar(b.partes);
  const vivo = (!!a && agenteOcupado(a)) || !!c.atual; // mídia roda fora do turno da IA: o passo em andamento também conta
  const agora = useAgora(vivo);
  const [aberta, setAberta] = useState(false); // a tarefa inteira
  const esperando = a?.status === "aguardando_permissao";
  const erro = !vivo && a?.status === "erro";
  const f = c.atual && frase(c.atual);
  const fazendo = esperando ? "Esperando você" : parcial ? "Escrevendo" : f ? [f.texto, f.alvo].filter(Boolean).join(" ") : "Pensando";
  const respostas = b.partes.flatMap((p) => (p.tipo === "texto" ? [p.e.texto] : []));

  return (
    <article
      className={`trabalho${vivo ? " vivo" : ""}${esperando ? " espera" : ""}${erro ? " com-erro" : ""}`}
      style={{ "--ia": COR_IA[b.ia] } as CSSProperties}
      aria-label={`Trabalho do ${NOME_PROVEDOR[b.ia]}`}
    >
      <header>
        <span className="rosto" aria-hidden="true">
          <i />
        </span>
        <div className="min-w-0 flex-1">
          <b>{NOME_PROVEDOR[b.ia]}</b>
          <span className="agora" role={vivo ? "status" : undefined}>
            {vivo ? fazendo : erro ? a!.atividade || "Parou com erro" : c.passos ? "Terminou" : hora(b.inicio)}
          </span>
        </div>
        <div className="numeros">
          {c.arquivos > 0 && (
            <span>
              {c.arquivos} {c.arquivos === 1 ? "arquivo" : "arquivos"} <em className="mais">+{c.mais}</em> <em className="menos">−{c.menos}</em>
            </span>
          )}
          {(vivo || c.passos > 0) && <time>{duracao((vivo ? agora : b.fim) - b.inicio)}</time>}
          {!vivo && respostas.length > 0 && <Copiar nome="Copiar resposta" texto={() => respostas.join("\n\n")} />}
        </div>
      </header>

      {b.tarefa && (
        <button type="button" className="tarefa" aria-expanded={aberta} onClick={() => setAberta(!aberta)}>
          <small>O Fuseco pediu</small>
          <span className={aberta ? undefined : "line-clamp-2"}>{b.tarefa.texto.replace(/^Tarefa \d+ de \d+ do plano do Fuseco\.[^\n]*\n+/, "").replace(/\n+Quando terminar, feche a resposta[\s\S]*$/, "")}</span>
        </button>
      )}

      {b.partes.map((p, i) => {
        if (p.tipo === "passos") return <Passos key={p.itens[0].n} itens={p.itens} vivo={vivo && i === b.partes.length - 1} inteiro={inteiro} />;
        if (p.tipo === "aviso") return <Aviso key={p.e.n} e={p.e} inteiro={inteiro} />;
        return (
          <div key={p.e.n}>
            <Texto>{p.e.texto}</Texto>
            {ehMidia(p.e.arquivo) && <Midia projetoId={projetoId} arquivo={p.e.arquivo!} />}
          </div>
        );
      })}
      {parcial ? <Texto escrevendo>{parcial}</Texto> : vivo && !c.atual && !esperando && <p className="pensando">Pensando</p>}
    </article>
  );
}

/** Passos seguidos. Ao vivo, os últimos ficam à vista; terminados, viram uma linha que abre. */
function Passos({ itens, vivo, inteiro }: { itens: EntradaLinha[]; vivo: boolean; inteiro: boolean }) {
  const [aberto, setAberto] = useState(false);
  const erros = itens.filter((e) => e.passo?.estado === "erro").length;
  const visiveis = aberto || inteiro ? itens : vivo ? itens.slice(-A_VISTA) : itens.length <= 2 ? itens : [];
  const escondidos = itens.length - visiveis.length;
  return (
    <div className="passos">
      {!inteiro && (escondidos > 0 || aberto) && (
        <button type="button" className="mais-passos" aria-expanded={aberto} onClick={() => setAberto(!aberto)}>
          <ChevronRight size={14} aria-hidden="true" />
          {aberto ? "Recolher os passos" : vivo ? `Mais ${escondidos} ${escondidos === 1 ? "passo" : "passos"} antes` : resumoDosPassos(itens)}
          {!aberto && !vivo && erros > 0 && <em className="menos">{erros === 1 ? "1 falhou" : `${erros} falharam`}</em>}
        </button>
      )}
      {visiveis.map((e) => (
        <PassoLinha key={e.n} e={e} />
      ))}
    </div>
  );
}

/** "Leu 3 arquivos, fez 2 mudanças, rodou 1 comando". */
function resumoDosPassos(itens: EntradaLinha[]): string {
  const n = (...acoes: PassoTrabalho["acao"][]) => itens.filter((e) => e.passo && acoes.includes(e.passo.acao)).length;
  const s = (q: number, um: string, varios: string) => (q === 0 ? "" : q === 1 ? um : varios.replace("#", String(q)));
  const t = [
    s(n("ler"), "leu 1 arquivo", "leu # arquivos"),
    s(n("procurar"), "fez 1 busca", "fez # buscas"),
    s(n("editar", "criar"), "fez 1 mudança", "fez # mudanças"),
    s(n("rodar"), "rodou 1 comando", "rodou # comandos"),
    s(n("web"), "pesquisou na internet", "pesquisou # vezes na internet"),
    s(n("midia"), "gerou 1 mídia", "gerou # mídias"),
    s(n("ajudante"), "usou 1 ajudante", "usou # ajudantes"),
  ]
    .filter(Boolean)
    .join(", ");
  return t ? t.charAt(0).toUpperCase() + t.slice(1) : `${itens.length} passos`;
}

function PassoLinha({ e }: { e: EntradaLinha }) {
  const p = e.passo;
  const [aberto, setAberto] = useState(false);
  const f = frase(e);
  const Icone = p ? ICONE[p.acao] : Wrench;
  const fazendo = p?.estado === "fazendo";
  const diff = !!p && (p.acao === "editar" || p.acao === "criar") && p.estado !== "erro";
  const a = p?.ajudante;
  const doAjudante = a && frase({ ...e, passo: { id: "", estado: fazendo ? "fazendo" : "ok", acao: a.acao, alvo: a.alvo } });
  const comando = p?.acao === "rodar" ? comandoLimpo(p.alvo ?? "") : ""; // na tela vai a frase; o comando, ao abrir
  const abre = !!p?.trecho || (!!comando && !f.alvo);
  return (
    <div className={`passo-linha ${p?.estado ?? "ok"}`}>
      <button type="button" aria-expanded={abre ? aberto : undefined} disabled={!abre} title={f.completo} onClick={() => setAberto(!aberto)}>
        {fazendo ? <LoaderCircle size={15} className="gira" aria-hidden="true" /> : p?.estado === "erro" ? <X size={15} aria-label="Falhou" /> : <Icone size={15} aria-hidden="true" />}
        <span className="o-que">
          {f.texto} {f.alvo && (f.codigo ? <code>{f.alvo}</code> : f.alvo)}
        </span>
        {diff && (p.mais ?? 0) + (p.menos ?? 0) > 0 && (
          <span className="conta">
            <em className="mais">+{p.mais}</em> <em className="menos">−{p.menos}</em>
          </span>
        )}
        {p?.fim && p.fim - e.quando >= 2000 && <time>{duracao(p.fim - e.quando)}</time>}
        {abre && <ChevronRight size={14} className="abre" aria-hidden="true" />}
      </button>
      {doAjudante && (
        <div className="ajudante">
          <span className="o-que">
            {doAjudante.texto} {doAjudante.alvo && <code>{doAjudante.alvo}</code>}
          </span>
          <span>{a.passos === 1 ? "1 passo" : `${a.passos} passos`}</span>
        </div>
      )}
      {aberto && abre && (
        <pre className={diff ? "diff" : undefined}>
          {comando && <b>{`${comando}\n`}</b>}
          {diff && p?.trecho
            ? p.trecho.split("\n").map((l, i) => (
                <span key={i} className={l[0] === "+" ? "mais" : l[0] === "-" ? "menos" : undefined}>
                  {l}
                  {"\n"}
                </span>
              ))
            : p?.trecho}
        </pre>
      )}
    </div>
  );
}
