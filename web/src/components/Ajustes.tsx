import { useEffect, useState } from "react";
import { ChevronRight, ExternalLink, Plus, Search, Volume2 } from "lucide-react";
import type { ContaEncontrada } from "../../../src/contas-locais";
import type { AjusteIa, AjustesIas, EstadoModeloVoz, ModeloIa, PerfilResumo, ProjetoResumo, Provedor } from "../../../src/tipos";
import type { Voz } from "../../../src/jarvis/contratos";
import { Ajuste, Chave, Chaveta } from "@/components/Ajuste";
import { pendencias, PainelAssistente } from "@/components/Assistente";
import { dinheiro } from "@/components/Credito";
import { Gaveta, PontoIa } from "@/components/Gaveta";
import { EstadoLogin, FormNovaConta, type Login } from "@/components/Gestao";
import { MinhaVoz } from "@/components/MinhaVoz";
import { AjustePonte } from "@/components/Ponte";
import type { Assistente } from "@/lib/assistente";
import { api, mostrarErro } from "@/lib/socket";
import { NOME_PROVEDOR, PROVEDORES, quemEhConta } from "@/lib/projetos";

export type Secao = "contas" | "ias" | "voz" | "fuseco" | "celular";
export const SECOES: [Secao, string][] = [
  ["contas", "Contas"],
  ["ias", "IAs"],
  ["voz", "Voz"],
  ["fuseco", "Fuseco"],
  ["celular", "Celular"],
];

// Só vozes masculinas, a pedido do dono; as femininas seguem no motor, fora da lista.
const NOMES_VOZ: Partial<Record<Voz, string>> = {
  "super-3": "Voz 3",
  "super-1": "Voz 1, mais clara",
  "super-2": "Voz 2, grave",
  "super-4": "Voz 4",
  "super-5": "Voz 5, a mais grave",
  "canora-rafael": "Rafael, mais lenta",
  "kokoro-alex": "Alex (Kokoro)",
  "kokoro-santa": "Santa (Kokoro)",
  "miro-high": "Miro",
  "faber-medium": "Faber",
  "cadu-medium": "Cadu",
  "jeff-medium": "Jeff",
  "gemini-charon": "Charon (Gemini)",
  "gemini-algieba": "Algieba (Gemini)",
  "gemini-achird": "Achird (Gemini)",
};

interface Tudo {
  secao: Secao;
  onSecao: (s: Secao) => void;
  perfis: PerfilResumo[];
  projetos: ProjetoResumo[];
  login: Login;
  recarregar: () => Promise<void>;
  assistente: Assistente;
  transcricao: EstadoModeloVoz | null;
  baixarTranscricao: () => void;
  avisos: boolean; // avisos falados
  onAvisos: () => void;
}

/** Todos os ajustes numa tela só, em partes. */
export function Ajustes(p: Tudo) {
  return (
    <main className="lista-projetos">
      <div className="lista-dentro">
        <header>
          <h1>Ajustes</h1>
        </header>
        <nav className="secoes vidro" aria-label="Partes dos ajustes">
          {SECOES.map(([id, nome]) => (
            <button key={id} type="button" aria-current={p.secao === id ? "true" : undefined} onClick={() => p.onSecao(id)}>
              {nome}
            </button>
          ))}
        </nav>
        {p.secao === "contas" && <Contas {...p} />}
        {p.secao === "ias" && <AjustesDasIas />}
        {p.secao === "voz" && <AjustesVoz {...p} />}
        {p.secao === "fuseco" && <AjustesFuseco a={p.assistente} />}
        {p.secao === "celular" && (
          <section className="ajustes">
            <AjustePonte />
          </section>
        )}
      </div>
    </main>
  );
}

// ---------- Contas ----------

const Uso = ({ porcento }: { porcento: number }) => (
  <span className="uso" role="img" aria-label={`${Math.round(porcento)}% do limite usado`}>
    <i className={porcento >= 80 ? "alto" : undefined} style={{ width: `${Math.min(100, porcento)}%` }} />
  </span>
);

function Contas({ perfis, projetos, login, recarregar }: Tudo) {
  const [aberta, setAberta] = useState<string>(); // id da conta, "nova:<ia>" ou "achadas"
  const [achadas, setAchadas] = useState<ContaEncontrada[]>([]);
  const [procurando, setProcurando] = useState(false);
  const conta = perfis.find((c) => c.id === aberta);
  const nova = aberta?.startsWith("nova:") ? (aberta.slice(5) as Provedor) : undefined;

  async function procurar() {
    setProcurando(true);
    const r = await api<{ contas: ContaEncontrada[] }>("GET", "/contas/encontrar");
    setProcurando(false);
    if (!r.ok) return mostrarErro(r.erro);
    setAchadas(r.dados.contas);
    setAberta("achadas");
  }
  async function chamar(metodo: string, rota: string, corpo?: unknown) {
    const r = await api(metodo, rota, corpo);
    if (!r.ok) return mostrarErro(r.erro), false;
    await recarregar();
    return true;
  }

  return (
    <>
      <div className="mt-4 empty:hidden">
        <EstadoLogin login={login} perfis={perfis} />
      </div>
      {PROVEDORES.map((ia) => (
        <section key={ia} aria-label={`Contas do ${NOME_PROVEDOR[ia]}`}>
          <h2 className="com-ia">
            <PontoIa ia={ia} /> {NOME_PROVEDOR[ia]}
            <button type="button" aria-label={`Conta nova do ${NOME_PROVEDOR[ia]}`} onClick={() => setAberta(`nova:${ia}`)}>
              <Plus size={14} aria-hidden="true" /> Conta
            </button>
          </h2>
          {perfis
            .filter((c) => c.provedor === ia)
            .map((c) => (
              <button key={c.id} type="button" className="linha-projeto" onClick={() => setAberta(c.id)}>
                <span className="min-w-0 flex-1">
                  <b>{c.nome}</b>
                  <small>{c.logado === false ? "Sem login" : quemEhConta(c) || "Login confirmado na primeira mensagem"}</small>
                </span>
                {c.padrao && <span className="situacao boa">Nos projetos novos</span>}
                {c.logado === false ? (
                  <span className="situacao">Entrar</span>
                ) : (
                  c.usoPercentual !== undefined && (
                    <span className="uso-linha" title="Uso do limite da conta">
                      <Uso porcento={c.usoPercentual} /> {Math.round(c.usoPercentual)}%
                    </span>
                  )
                )}
                <ChevronRight size={17} aria-hidden="true" className="seta" />
              </button>
            ))}
          {!perfis.some((c) => c.provedor === ia) && <p className="nota">Nenhuma conta.</p>}
        </section>
      ))}
      <button type="button" className="botao mt-7" onClick={() => void procurar()} disabled={procurando}>
        <Search size={15} aria-hidden="true" /> {procurando ? "Procurando" : "Procurar contas já logadas neste computador"}
      </button>

      <Gaveta
        aberta={conta || nova || aberta === "achadas" ? aberta : undefined}
        titulo={conta?.nome ?? (nova ? `Conta nova do ${NOME_PROVEDOR[nova]}` : "Contas encontradas")}
        marca={(conta || nova) && <PontoIa ia={conta?.provedor ?? nova!} />}
        onFechar={() => setAberta(undefined)}
      >
        {conta ? (
          <Conta key={conta.id} conta={conta} projetos={projetos.filter((x) => x.agentes.some((g) => g.perfil === conta.id))} login={login} chamar={chamar} onFechar={() => setAberta(undefined)} />
        ) : nova ? (
          <FormNovaConta login={login} provedor={nova} onFechar={() => setAberta(undefined)} />
        ) : achadas.length === 0 ? (
          <p className="nota">Nenhuma conta nova encontrada.</p>
        ) : (
          <div className="opcoes">
            {achadas.map((c) => (
              <button
                key={c.pasta}
                type="button"
                className="opcao"
                onClick={async () => {
                  if (await chamar("POST", "/perfis", { nome: c.nome, provedor: c.provedor, pasta: c.pasta })) setAchadas((l) => l.filter((x) => x !== c));
                }}
              >
                <PontoIa ia={c.provedor} />
                <span>
                  <b>{c.email ?? c.nome}</b>
                  <small>{c.pasta}</small>
                </span>
                <Plus size={16} aria-hidden="true" />
              </button>
            ))}
          </div>
        )}
      </Gaveta>
    </>
  );
}

function Conta({
  conta: c,
  projetos,
  login,
  chamar,
  onFechar,
}: {
  conta: PerfilResumo;
  projetos: ProjetoResumo[];
  login: Login;
  chamar: (metodo: string, rota: string, corpo?: unknown) => Promise<boolean>;
  onFechar: () => void;
}) {
  const [nome, setNome] = useState(c.nome);
  const [removendo, setRemovendo] = useState(false);
  return (
    <div className="faixas">
      <p className="nota">{c.logado === false ? "Sem login" : quemEhConta(c) || "Logada"}</p>
      <p className="nota mb-3">{projetos.length ? `Em uso: ${projetos.map((x) => x.nome).join(", ")}` : "Nenhum projeto usa esta conta."}</p>
      {c.usoPercentual !== undefined && <Uso porcento={c.usoPercentual} />}
      <form
        className="ajuste-chave my-4"
        onSubmit={(e) => {
          e.preventDefault();
          if (nome.trim() && nome.trim() !== c.nome) void chamar("PATCH", `/perfis/${c.id}`, { nome: nome.trim() });
        }}
      >
        <input className="campo" aria-label="Nome da conta" maxLength={60} value={nome} onChange={(e) => setNome(e.target.value)} />
        <button type="submit" className="botao" disabled={!nome.trim() || nome.trim() === c.nome}>
          Renomear
        </button>
      </form>
      <section className="faixa acoes-ia">
        {c.logado !== false && !c.padrao && (
          <button type="button" onClick={() => void chamar("PATCH", `/perfis/${c.id}`, { padrao: true })}>
            Usar nos projetos novos <ChevronRight size={16} aria-hidden="true" />
          </button>
        )}
        <button
          type="button"
          onClick={() => {
            void login.entrar(c.id);
            onFechar(); // a espera do login aparece no topo da lista
          }}
        >
          {c.logado === false ? "Entrar nesta conta" : "Entrar de novo"} <ChevronRight size={16} aria-hidden="true" />
        </button>
        <button type="button" disabled={projetos.length > 0} title={projetos.length ? "Troque a conta desses projetos antes" : undefined} onClick={() => setRemovendo(true)}>
          Tirar do Fuseco <ChevronRight size={16} aria-hidden="true" />
        </button>
        {removendo && (
          <div className="rounded-2xl bg-white/5 px-4 py-3.5 text-[13.5px] text-fg-2">
            O login continua guardado na pasta da conta.
            <div className="mt-3 flex gap-2">
              <button type="button" className="botao claro" onClick={async () => (await chamar("DELETE", `/perfis/${c.id}`)) && onFechar()}>
                Tirar
              </button>
              <button type="button" className="botao" onClick={() => setRemovendo(false)}>
                Cancelar
              </button>
            </div>
          </div>
        )}
      </section>
      <p className="nota break-all">{c.pasta}</p>
    </div>
  );
}

// ---------- IAs ----------

const ESFORCO: Record<string, string> = { low: "Baixo, gasta menos", medium: "Médio", high: "Alto", xhigh: "Muito alto", max: "Máximo", ultra: "Ultra, gasta muito" };

function AjustesDasIas() {
  const [ajustes, setAjustes] = useState<AjustesIas | null>(null);
  useEffect(() => {
    void api<AjustesIas>("GET", "/ias").then((r) => (r.ok ? setAjustes(r.dados) : mostrarErro(r.erro)));
  }, []);
  async function salvar(corpo: object) {
    const r = await api<AjustesIas>("POST", "/ias", corpo);
    if (r.ok) setAjustes(r.dados);
    else mostrarErro(r.erro);
  }
  if (!ajustes) return <p className="nota mt-6">Carregando.</p>;
  return (
    <section className="ajustes">
      <Ajuste titulo="Trabalhar sem pedir permissão" texto="As três IAs editam arquivos e rodam qualquer comando sozinhas, inclusive apagar e publicar. Tudo o que fazem fica nos passos. Desligue para aprovar um por um.">
        <Chaveta ligada={ajustes.semPedir} nome="Trabalhar sem pedir permissão" onMudar={(semPedir) => void salvar({ semPedir })} />
      </Ajuste>
      {PROVEDORES.map((ia) => (
        <ModeloDaIa key={ia} ia={ia} ajuste={ajustes.ias[ia]} onMudar={(a) => void salvar({ ias: { [ia]: a } })} />
      ))}
      <p className="nota mt-4">Vale para todos os projetos, a partir da próxima mensagem. Modelo menor e esforço baixo fazem o limite da conta durar mais.</p>
    </section>
  );
}

function ModeloDaIa({ ia, ajuste, onMudar }: { ia: Provedor; ajuste: AjusteIa; onMudar: (a: AjusteIa) => void }) {
  const [modelos, setModelos] = useState<ModeloIa[] | null>(null);
  const [erro, setErro] = useState<string>();
  useEffect(() => {
    void api<{ modelos: ModeloIa[] }>("GET", `/ias/${ia}/modelos`).then((r) => (r.ok ? setModelos(r.dados.modelos) : setErro(r.erro)));
  }, [ia]);
  const padrao = modelos?.find((m) => m.padrao);
  const usado = modelos?.find((m) => m.id === ajuste.modelo) ?? padrao;
  const esforcos = usado?.esforcos ?? [];
  return (
    <Ajuste
      titulo={
        <span className="flex items-center gap-2.5">
          <PontoIa ia={ia} /> {NOME_PROVEDOR[ia]}
        </span>
      }
      texto={erro ?? (modelos ? (modelos.length ? undefined : "Entre numa conta para ver os modelos.") : "Perguntando os modelos da sua conta.")}
    >
      {modelos && modelos.length > 0 && (
        <span className="modelo-ia">
          <select className="campo" aria-label={`Modelo do ${NOME_PROVEDOR[ia]}`} value={ajuste.modelo ?? ""} onChange={(e) => onMudar({ modelo: e.target.value || undefined })}>
            <option value="">{padrao ? `${padrao.nome} (padrão)` : "Padrão"}</option>
            {modelos
              .filter((m) => !m.padrao || m.id === ajuste.modelo)
              .map((m) => (
                <option key={m.id} value={m.id}>
                  {m.nome}
                </option>
              ))}
            {ajuste.modelo && !modelos.some((m) => m.id === ajuste.modelo) && <option value={ajuste.modelo}>{ajuste.modelo}, fora da lista</option>}
          </select>
          {esforcos.length > 0 && (
            <select className="campo" aria-label={`Esforço do ${NOME_PROVEDOR[ia]}`} value={ajuste.esforco ?? ""} onChange={(e) => onMudar({ ...ajuste, esforco: e.target.value || undefined })}>
              <option value="">Esforço padrão</option>
              {esforcos.map((e) => (
                <option key={e} value={e}>
                  {ESFORCO[e] ?? e}
                </option>
              ))}
            </select>
          )}
        </span>
      )}
    </Ajuste>
  );
}

// ---------- Voz ----------

function AjustesVoz({ assistente: a, transcricao, baixarTranscricao, avisos, onAvisos, onSecao }: Tudo) {
  const e = a.estado;
  if (!e) return <p className="nota mt-6">Carregando.</p>;
  const f = e.preferencias;
  return (
    <section className="ajustes">
      {pendencias(a, transcricao).faltaModelo && <PainelAssistente a={a} transcricao={transcricao} baixarTranscricao={baixarTranscricao} onAjustes={() => onSecao("fuseco")} />}
      <Ajuste
        titulo="Voz do Fuseco"
        texto="Toque para usar e ouvir."
        embaixo={
          <div className="vozes" role="radiogroup" aria-label="Voz do Fuseco">
            {(Object.keys(NOMES_VOZ) as Voz[]).map((v) => (
              <button key={v} type="button" role="radio" aria-checked={f.voz === v} onClick={() => void a.salvarPreferencias({ voz: v }).then(() => setTimeout(a.amostra, 300))}>
                <Volume2 size={14} aria-hidden="true" /> {NOMES_VOZ[v]}
              </button>
            ))}
          </div>
        }
      />
      <Chave
        titulo="Vozes do Gemini"
        texto={
          <>
            Usa a internet e manda o texto da fala ao Google. A camada grátis tem limite; sem ela, fala a voz deste computador.{" "}
            {!e.temChaveGoogle && (
              <a href="https://aistudio.google.com/apikey" target="_blank" rel="noreferrer">
                Criar a chave
              </a>
            )}
          </>
        }
        salva={e.temChaveGoogle}
        exemplo="AIza... do Google AI Studio"
        onSalvar={a.salvarChaveGoogle}
        onEsquecer={a.esquecerChaveGoogle}
      />
      <Ajuste titulo="Velocidade da fala">
        <input
          type="range"
          className="deslize"
          aria-label="Velocidade da fala"
          min={0.7}
          max={1.6}
          step={0.1}
          value={f.velocidade}
          onChange={(ev) => void a.salvarPreferencias({ velocidade: Number(ev.target.value) })}
          onPointerUp={a.amostra}
        />
        <span className="valor">{f.velocidade.toLocaleString("pt-BR", { minimumFractionDigits: 1 })}x</span>
      </Ajuste>
      <Ajuste titulo="Falar os avisos" texto="Quando uma IA termina, para com erro ou precisa de você.">
        <Chaveta ligada={avisos} nome="Falar os avisos" onMudar={onAvisos} />
      </Ajuste>
      <Ajuste titulo="Ligar o microfone ao abrir" texto={`Ele espera a palavra “${f.palavraAtivacao}”. Na espera, nada sai do computador nem gasta IA.`}>
        <Chaveta ligada={f.sempreOuvindo} nome="Ligar o microfone ao abrir" onMudar={(sempreOuvindo) => void a.salvarPreferencias({ sempreOuvindo })} />
      </Ajuste>
      <Ajuste titulo="Palavra para chamar" texto="De 2 a 30 letras.">
        <input
          key={f.palavraAtivacao}
          className="campo w-36"
          aria-label="Palavra para chamar"
          defaultValue={f.palavraAtivacao}
          maxLength={30}
          onKeyDown={(ev) => ev.key === "Enter" && ev.currentTarget.blur()}
          onBlur={(ev) => {
            const w = ev.target.value.trim();
            if (w === f.palavraAtivacao) return;
            if (/^[\p{L}' -]{2,30}$/u.test(w)) void a.salvarPreferencias({ palavraAtivacao: w });
            else (ev.target.value = f.palavraAtivacao), mostrarErro("A palavra deve ter de 2 a 30 letras.");
          }}
        />
      </Ajuste>
      <Ajuste titulo="Continuar ouvindo depois de responder" texto="Nesse tempo você fala sem repetir a palavra.">
        <select className="campo" aria-label="Continuar ouvindo por" value={f.janelaConversaS} onChange={(ev) => void a.salvarPreferencias({ janelaConversaS: Number(ev.target.value) })}>
          {[...new Set([5, 10, 20, 30, 60, f.janelaConversaS])]
            .sort((x, y) => x - y)
            .map((s) => (
              <option key={s} value={s}>
                {s} segundos
              </option>
            ))}
        </select>
      </Ajuste>
      <MinhaVoz locutor={e.locutor} />
    </section>
  );
}

// ---------- Fuseco ----------

const GRATIS = [
  { id: "nvidia", nome: "da NVIDIA", exemplo: "nvapi-...", site: "https://build.nvidia.com/settings/api-keys" },
  { id: "groq", nome: "da Groq", exemplo: "gsk_...", site: "https://console.groq.com/keys" },
  { id: "openrouter", nome: "do OpenRouter", exemplo: "sk-or-...", site: "https://openrouter.ai/settings/keys" },
] as const;

function AjustesFuseco({ a }: { a: Assistente }) {
  const e = a.estado;
  if (!e) return <p className="nota mt-6">Carregando.</p>;
  const c = e.credito;
  return (
    <section className="ajustes">
      <Ajuste titulo="Crédito no DeepSeek" texto={`Gasto hoje: ${dinheiro(c.hoje)}. Últimos 30 dias: ${dinheiro(c.mes)}.`}>
        <strong className={`saldo${c.pouco ? " pouco" : ""}`}>{c.saldo === undefined ? "Sem dado" : dinheiro(c.saldo, c.moeda)}</strong>
        <a className="botao" href="https://platform.deepseek.com/top_up" target="_blank" rel="noreferrer">
          Colocar crédito <ExternalLink size={14} aria-hidden="true" />
        </a>
      </Ajuste>
      <Chave
        titulo="Chave do DeepSeek"
        texto="A IA do Fuseco e do coordenador. É cobrada à parte e não gasta as suas contas."
        salva={e.temChaveDeepSeek}
        exemplo="sk-..."
        onSalvar={a.salvarChave}
        onEsquecer={a.esquecerChave}
      />
      <Chave
        titulo="Escuta pela internet"
        texto={
          <>
            Entende a sua fala melhor que a escuta deste computador. O plano gratuito da Groq costuma bastar para uso pessoal. Só vai o que você diz ao Fuseco.{" "}
            {!e.temChaveTranscricao && (
              <a href="https://console.groq.com/keys" target="_blank" rel="noreferrer">
                Criar a chave
              </a>
            )}
          </>
        }
        salva={e.temChaveTranscricao}
        exemplo="gsk_... da Groq, ou sk-... da OpenAI"
        onSalvar={a.salvarChaveTranscricao}
        onEsquecer={a.esquecerChaveTranscricao}
      />
      <details className="avancado">
        <summary>Avançado</summary>
        <Chave titulo="Chave reserva da Fusai" texto="Usada quando falta a chave do DeepSeek ou ele falha." salva={e.temChaveFusai} exemplo="fai_live_..." onSalvar={a.salvarChaveFusai} onEsquecer={a.esquecerChaveFusai} />
        <p className="nota mt-6">IAs grátis: usadas só como reserva da conversa por voz e da correção da fala. Nunca recebem código dos projetos.</p>
        {GRATIS.map((g) => (
          <Chave
            key={g.id}
            titulo={`Chave grátis ${g.nome}`}
            texto={
              !e.chavesGratis?.[g.id] && (
                <a href={g.site} target="_blank" rel="noreferrer">
                  Criar a chave
                </a>
              )
            }
            salva={!!e.chavesGratis?.[g.id]}
            exemplo={g.exemplo}
            onSalvar={(chave) => a.salvarChaveGratis(g.id, chave)}
            onEsquecer={() => a.esquecerChaveGratis(g.id)}
          />
        ))}
      </details>
    </section>
  );
}
