import { useEffect, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import type { ListaPastas, NovoPerfil, NovoProjeto, PerfilResumo, ProjetoResumo } from "../../../src/tipos";
import { Button } from "@/components/ui/button";
import { api } from "@/lib/socket";
import { ocupado } from "@/lib/projetos";

declare global {
  interface Window {
    painelApp?: { escolherPasta?: () => Promise<string | null | undefined> }; // preload do Electron
  }
}

// O servidor pode mandar a pasta da conta; o contrato mínimo não exige.
type Perfil = PerfilResumo & { pasta?: string };

const Erro = ({ texto }: { texto: string | null }) =>
  texto ? (
    <p role="alert" className="m-0 text-[13px] text-err">
      {texto}
    </p>
  ) : null;

const Titulo = ({ children, sub }: { children: ReactNode; sub?: ReactNode }) => (
  <div className="flex flex-col gap-0.5 border-b border-line px-5 py-3.5">
    <h1 className="m-0 text-[22px] leading-tight font-semibold tracking-[-0.02em]">{children}</h1>
    {sub && <p className="m-0 text-[13px] text-fg-2">{sub}</p>}
  </div>
);

// ---------- Login das contas ----------

/** Login OAuth de uma conta: abre a janela pelo servidor e espera o evento "perfis" dizer logado. */
export function useLogin(perfis: PerfilResumo[], recarregar: () => Promise<void>) {
  const [aguardando, setAguardando] = useState<string | null>(null);
  const [conectada, setConectada] = useState<string | null>(null);
  const [erro, setErro] = useState<string | null>(null);

  useEffect(() => {
    if (aguardando && perfis.find((p) => p.id === aguardando)?.logado) {
      setConectada(aguardando);
      setAguardando(null);
    }
  }, [aguardando, perfis]);

  async function entrar(id: string) {
    setErro(null);
    setConectada(null);
    const r = await api("POST", `/perfis/${id}/login`, {});
    if (r.ok) setAguardando(id);
    else setErro(r.erro);
  }

  /** Cria a conta e já abre o login: uma conta sem login não serve para nada. */
  async function criarEEntrar(novo: NovoPerfil) {
    setErro(null);
    const r = await api<PerfilResumo>("POST", "/perfis", novo);
    if (!r.ok) return setErro(r.erro), false;
    await recarregar();
    await entrar(r.dados.id);
    return true;
  }

  function cancelar() {
    if (aguardando) void api("POST", `/perfis/${aguardando}/login/cancelar`, {}); // fecha a janela de login, se ainda aberta
    setAguardando(null);
  }

  return { aguardando, conectada, erro, entrar, criarEEntrar, cancelar };
}
export type Login = ReturnType<typeof useLogin>;

/** Espera do login, sucesso ou erro. Nada quando não há login em andamento. */
export function EstadoLogin({ login, perfis }: { login: Login; perfis: PerfilResumo[] }) {
  const nome = (id: string) => perfis.find((p) => p.id === id)?.nome ?? id;
  if (login.aguardando)
    return (
      <div role="status" className="flex flex-col gap-2 rounded-xl border border-accent bg-accent-bg px-4 py-3 text-[13px]">
        <span className="flex items-center gap-2 font-semibold text-accent">
          <span className="dot s-trabalhando mt-0" aria-hidden="true" />
          Aguardando o login de {nome(login.aguardando)}…
        </span>
        <span className="text-fg-2">
          Uma janela de login abriu. Entre com a conta que deve ficar em {nome(login.aguardando)}. Use uma janela anônima se o navegador já
          estiver logado em outra conta.
        </span>
        <span className="flex gap-2">
          <Button onClick={() => login.entrar(login.aguardando!)}>Abrir de novo</Button>
          <Button onClick={login.cancelar}>Cancelar</Button>
        </span>
      </div>
    );
  if (login.conectada)
    return (
      <p role="status" className="m-0 flex items-center gap-2 text-[13px] font-semibold text-done">
        <span className="dot s-pronto mt-0" aria-hidden="true" />
        Conta {nome(login.conectada)} conectada.
      </p>
    );
  return <Erro texto={login.erro} />;
}

// ---------- Contas ----------

export function Contas({
  perfis,
  projetos,
  login,
  recarregar,
  onFechar,
}: {
  perfis: Perfil[];
  projetos: ProjetoResumo[];
  login: Login;
  recarregar: () => Promise<void>;
  onFechar: () => void;
}) {
  const [nova, setNova] = useState(perfis.length === 0);
  const [renomeando, setRenomeando] = useState<string | null>(null);
  const [erro, setErro] = useState<string | null>(null);

  async function chamar(metodo: string, rota: string, corpo?: unknown) {
    setErro(null);
    const r = await api(metodo, rota, corpo);
    if (!r.ok) return setErro(r.erro), false;
    await recarregar();
    return true;
  }

  return (
    <main className="flex min-h-0 min-w-0 flex-1 flex-col overflow-y-auto">
      <div className="flex items-start gap-3 border-b border-line px-5 py-3.5">
        <div className="flex flex-1 flex-col gap-0.5">
          <h1 className="m-0 text-[22px] leading-tight font-semibold tracking-[-0.02em]">Contas</h1>
          <p className="m-0 text-[13px] text-fg-2">Cada conta fica logada ao mesmo tempo. A troca de conta de um projeto é manual.</p>
        </div>
        <Button onClick={onFechar}>Fechar</Button>
      </div>

      <div className="flex flex-col gap-3 px-5 py-4 empty:hidden">
        <EstadoLogin login={login} perfis={perfis} />
        <Erro texto={erro} />
      </div>

      <ul className="m-0 list-none border-t border-line p-0" aria-label="Contas">
        {perfis.map((p) => {
          const usam = projetos.filter((x) => x.perfil === p.id);
          const uso = p.usoPercentual;
          return (
            <li key={p.id} className="flex flex-wrap items-center gap-x-4 gap-y-2 border-b border-line px-5 py-3">
              <span className={`dot ${p.logado ? "s-pronto" : "s-parado"} mt-0`} aria-hidden="true" />
              <div className="flex min-w-0 flex-1 flex-col">
                {renomeando === p.id ? (
                  <FormNome
                    inicial={p.nome}
                    onSalvar={async (nome) => (await chamar("PATCH", `/perfis/${p.id}`, { nome })) && setRenomeando(null)}
                    onCancelar={() => setRenomeando(null)}
                  />
                ) : (
                  <span className="text-sm font-semibold">{p.nome}</span>
                )}
                <span className="text-xs text-fg-2">
                  {p.logado ? "Logada" : "Sem login"}
                  {" · "}
                  {usam.length === 0 ? "nenhum projeto" : usam.length === 1 ? "1 projeto" : `${usam.length} projetos`}
                </span>
                {p.pasta && (
                  <span className="truncate font-mono text-xs text-fg-3" title={p.pasta}>
                    {p.pasta}
                  </span>
                )}
              </div>
              <span className="flex items-center gap-2 text-xs text-fg-2" aria-label={uso === undefined ? "uso sem dado" : `uso ${Math.round(uso)}%`}>
                <span className={`meter${uso !== undefined && uso > 80 ? " hot" : ""}`} aria-hidden="true">
                  <i style={{ width: `${Math.min(100, uso ?? 0)}%` }} />
                </span>
                <span className="font-mono">{uso === undefined ? "—" : `${Math.round(uso)}%`}</span>
              </span>
              <span className="flex gap-2">
                {!p.logado && (
                  <Button variant={login.aguardando ? "contorno" : "solido"} onClick={() => login.entrar(p.id)}>
                    Entrar
                  </Button>
                )}
                <Button onClick={() => setRenomeando(p.id)}>Renomear</Button>
                <Button
                  disabled={usam.length > 0}
                  title={usam.length ? `Usada por ${usam.map((x) => x.nome).join(", ")}` : undefined}
                  onClick={() => chamar("DELETE", `/perfis/${p.id}`)}
                >
                  Remover
                </Button>
              </span>
            </li>
          );
        })}
      </ul>

      <div className="px-5 py-4">
        {nova ? (
          <FormNovaConta login={login} onFechar={() => setNova(false)} />
        ) : (
          <Button onClick={() => setNova(true)}>+ Nova conta</Button>
        )}
      </div>
    </main>
  );
}

function FormNome({ inicial, onSalvar, onCancelar }: { inicial: string; onSalvar: (nome: string) => void; onCancelar: () => void }) {
  const [nome, setNome] = useState(inicial);
  return (
    <form
      className="flex flex-wrap gap-2"
      onSubmit={(e) => {
        e.preventDefault();
        if (nome.trim()) onSalvar(nome.trim());
      }}
    >
      <input className="campo py-1 text-[13px]" aria-label="Nome da conta" autoFocus value={nome} onChange={(e) => setNome(e.target.value)} />
      <Button type="submit" disabled={!nome.trim()}>
        Salvar
      </Button>
      <Button onClick={onCancelar}>Cancelar</Button>
    </form>
  );
}

function FormNovaConta({ login, onFechar }: { login: Login; onFechar?: () => void }) {
  const [nome, setNome] = useState("");
  const [pasta, setPasta] = useState("");
  return (
    <form
      className="flex max-w-[480px] flex-col gap-2.5"
      aria-label="Nova conta"
      onSubmit={async (e) => {
        e.preventDefault();
        if (await login.criarEEntrar({ nome: nome.trim(), ...(pasta.trim() ? { pasta: pasta.trim() } : {}) })) onFechar?.();
      }}
    >
      <label className="flex flex-col gap-1 text-[13px]">
        <span className="rotulo">Nome da conta</span>
        <input className="campo" placeholder="Pessoal, Empresa, Cliente" autoFocus value={nome} onChange={(e) => setNome(e.target.value)} />
      </label>
      <details className="text-[13px] text-fg-2">
        <summary className="cursor-pointer">Avançado</summary>
        <label className="mt-2 flex flex-col gap-1">
          <span className="rotulo">Pasta da conta</span>
          <input className="campo font-mono text-[13px]" placeholder="Padrão: %USERPROFILE%\.claude-<nome>" value={pasta} onChange={(e) => setPasta(e.target.value)} />
        </label>
      </details>
      <span className="flex gap-2">
        <Button type="submit" variant={login.aguardando ? "contorno" : "solido"} disabled={!nome.trim()}>
          Criar e entrar
        </Button>
        {onFechar && <Button onClick={onFechar}>Cancelar</Button>}
      </span>
    </form>
  );
}

// ---------- Projetos ----------

/** Novo projeto (sem `projeto`) ou edição de nome, pasta e prioridade. */
export function FormProjeto({
  projeto,
  perfis,
  onPronto,
  onCancelar,
  onContas,
}: {
  projeto?: ProjetoResumo;
  perfis: PerfilResumo[];
  onPronto: (id: string) => void;
  onCancelar: () => void;
  onContas: () => void;
}) {
  const [nome, setNome] = useState(projeto?.nome ?? "");
  const [pasta, setPasta] = useState(projeto?.pasta ?? "");
  const [perfil, setPerfil] = useState(perfis.find((p) => p.logado)?.id ?? perfis[0]?.id ?? "");
  const [prioridade, setPrioridade] = useState(projeto ? String(projeto.prioridade) : "");
  const [navegando, setNavegando] = useState(false);
  const [erro, setErro] = useState<string | null>(null);
  const travado = !!projeto && ocupado(projeto);

  function usarPasta(c: string) {
    setPasta(c);
    setNavegando(false);
    if (!nome.trim()) setNome(c.split(/[\\/]/).filter(Boolean).pop() ?? "");
  }

  async function escolher() {
    const escolher = window.painelApp?.escolherPasta;
    if (!escolher) return setNavegando(true);
    const c = await escolher();
    if (c) usarPasta(c);
  }

  async function salvar() {
    setErro(null);
    const corpo: Partial<NovoProjeto> = { nome: nome.trim(), pasta: pasta.trim() };
    if (prioridade.trim()) corpo.prioridade = Number(prioridade);
    const r = projeto
      ? await api<ProjetoResumo>("PATCH", `/projetos/${projeto.id}`, corpo)
      : await api<ProjetoResumo>("POST", "/projetos", { ...corpo, perfil });
    if (r.ok) onPronto(r.dados?.id ?? projeto!.id);
    else setErro(r.erro);
  }

  const podeSalvar = nome.trim() && pasta.trim() && (projeto || perfil) && !travado;
  return (
    <main className="flex min-h-0 min-w-0 flex-1 flex-col overflow-y-auto">
      <Titulo sub={projeto ? "Nome, pasta e prioridade. A conta troca no cabeçalho do projeto." : undefined}>
        {projeto ? `Editar ${projeto.nome}` : "Novo projeto"}
      </Titulo>
      <form
        className="flex max-w-[560px] flex-col gap-3.5 px-5 py-4"
        aria-label={projeto ? "Editar projeto" : "Novo projeto"}
        onSubmit={(e) => {
          e.preventDefault();
          if (podeSalvar) void salvar();
        }}
      >
        <label className="flex flex-col gap-1 text-[13px]">
          <span className="rotulo">Nome</span>
          <input className="campo" autoFocus value={nome} onChange={(e) => setNome(e.target.value)} placeholder="Financeiro" />
        </label>
        <div className="flex flex-col gap-1 text-[13px]">
          <label htmlFor="pasta-projeto" className="rotulo">
            Pasta
          </label>
          <span className="flex gap-2">
            <input
              id="pasta-projeto"
              className="campo min-w-0 flex-1 font-mono text-[13px]"
              value={pasta}
              onChange={(e) => setPasta(e.target.value)}
              placeholder="C:\Projetos\financeiro"
            />
            <Button onClick={escolher} aria-expanded={navegando}>
              Escolher pasta
            </Button>
          </span>
          {navegando && <NavegadorPastas inicial={pasta} onUsar={usarPasta} onFechar={() => setNavegando(false)} />}
        </div>
        {!projeto && (
          <div className="flex flex-col gap-1 text-[13px]">
            <label htmlFor="conta-projeto" className="rotulo">
              Conta
            </label>
            {perfis.length ? (
              <select id="conta-projeto" className="campo" value={perfil} onChange={(e) => setPerfil(e.target.value)}>
                {perfis.map((p) => (
                  <option key={p.id} value={p.id} className="bg-panel">
                    {p.nome}
                    {p.logado ? "" : " (sem login)"}
                  </option>
                ))}
              </select>
            ) : (
              <span className="text-fg-2">
                Nenhuma conta.{" "}
                <button type="button" className="border-0 bg-transparent p-0 text-accent underline" onClick={onContas}>
                  Criar uma conta
                </button>
              </span>
            )}
          </div>
        )}
        <label className="flex flex-col gap-1 text-[13px]">
          <span className="rotulo">Prioridade (opcional)</span>
          <input
            className="campo w-28 font-mono"
            type="number"
            min={1}
            value={prioridade}
            onChange={(e) => setPrioridade(e.target.value)}
            placeholder="última"
          />
          <span className="dica">1 vem primeiro quando a conta passa de 80%.</span>
        </label>
        <Erro texto={erro ?? (travado ? "Pare o projeto para editar." : null)} />
        <span className="flex gap-2">
          <Button type="submit" variant={navegando ? "contorno" : "solido"} disabled={!podeSalvar}>
            {projeto ? "Salvar" : "Adicionar"}
          </Button>
          <Button onClick={onCancelar}>Cancelar</Button>
        </span>
      </form>
    </main>
  );
}

/** Navegador de pastas pelo servidor (GET /api/pastas). Setas movem, Enter entra, Backspace sobe. */
export function NavegadorPastas({ inicial, onUsar, onFechar }: { inicial: string; onUsar: (c: string) => void; onFechar: () => void }) {
  const [lista, setLista] = useState<ListaPastas | null>(null);
  const [erro, setErro] = useState<string | null>(null);
  const caixa = useRef<HTMLDivElement>(null);
  const grupo = useRef<HTMLDivElement>(null);

  async function abrir(caminho: string, focar = true) {
    const r = await api<ListaPastas>("GET", `/pastas?caminho=${encodeURIComponent(caminho)}`);
    if (!r.ok) {
      if (caminho && !lista) return abrir("", focar); // pasta digitada não existe: começa pelas unidades
      return setErro(r.erro);
    }
    setErro(null);
    setLista(r.dados);
    if (focar) setTimeout(() => (grupo.current?.querySelector<HTMLButtonElement>("[data-item]") ?? grupo.current?.querySelector<HTMLButtonElement>("[data-usar]"))?.focus());
  }

  useEffect(() => {
    void abrir(inicial.trim());
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const juntar = (base: string, nome: string) => (/[\\/]$/.test(base) ? base + nome : `${base}\\${nome}`);
  const subir = () => lista?.caminho && abrir(lista.pai ?? "");
  const itens = lista ? (lista.caminho ? lista.pastas.map((n) => ({ nome: n, caminho: juntar(lista.caminho, n) })) : (lista.unidades ?? []).map((u) => ({ nome: u, caminho: u }))) : [];

  function onKeyDown(e: KeyboardEvent) {
    const botoes = [...(caixa.current?.querySelectorAll<HTMLButtonElement>("[data-item]") ?? [])];
    const i = botoes.indexOf(document.activeElement as HTMLButtonElement);
    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      e.preventDefault();
      botoes[Math.max(0, Math.min(botoes.length - 1, i + (e.key === "ArrowDown" ? 1 : -1)))]?.focus();
    } else if (e.key === "Backspace") {
      e.preventDefault();
      void subir();
    } else if (e.key === "Escape") {
      e.preventDefault();
      e.stopPropagation();
      onFechar();
    }
  }

  return (
    <div ref={grupo} role="group" aria-label="Escolher pasta" className="mt-1.5 rounded-xl border border-line" onKeyDown={onKeyDown}>
      <div className="flex items-center gap-2 border-b border-line px-3 py-2">
        <Button className="px-2 py-1 text-xs" disabled={!lista?.caminho} onClick={subir} title="Subir um nível (Backspace)">
          ↑ Subir
        </Button>
        {/* rtl: o fim do caminho é o que importa; o corte vai para o começo */}
        <span dir="rtl" className="min-w-0 flex-1 truncate text-left font-mono text-xs text-fg-2" title={lista?.caminho}>
          <bdi>{lista?.caminho || "Unidades"}</bdi>
        </span>
      </div>
      <div ref={caixa} className="max-h-64 overflow-y-auto py-1" aria-label="Pastas">
        {!lista && !erro && <p className="dica m-0 px-3 py-2">Carregando.</p>}
        {lista && itens.length === 0 && <p className="dica m-0 px-3 py-2">Nenhuma subpasta.</p>}
        {itens.map((it) => (
          <button
            key={it.caminho}
            type="button"
            data-item
            className="flex w-full items-center gap-2 border-0 bg-transparent px-3 py-1.5 text-left text-[13px] hover:bg-raised focus-visible:bg-raised"
            onClick={() => abrir(it.caminho)}
          >
            <span aria-hidden="true" className="text-fg-3">
              ▸
            </span>
            <span className="truncate">{it.nome}</span>
          </button>
        ))}
      </div>
      <div className="flex flex-wrap items-center gap-2 border-t border-line px-3 py-2">
        <Erro texto={erro} />
        <span className="flex-1" />
        <Button onClick={onFechar}>Cancelar</Button>
        <Button data-usar variant="solido" disabled={!lista?.caminho} onClick={() => lista && onUsar(lista.caminho)}>
          Usar esta pasta
        </Button>
      </div>
    </div>
  );
}

// ---------- Primeiro uso ----------

function Passo({ n, titulo, feito, children }: { n: number; titulo: string; feito: boolean; children?: ReactNode }) {
  return (
    <li className="flex gap-3.5 border-b border-line py-4">
      <span
        className={`grid size-6 shrink-0 place-items-center rounded-full border font-mono text-xs ${feito ? "border-done bg-done text-bg" : "border-line-strong text-fg-2"}`}
        aria-hidden="true"
      >
        {feito ? "✓" : n}
      </span>
      <div className="flex min-w-0 flex-1 flex-col gap-2">
        <h2 className={`m-0 text-[15px] font-semibold ${feito ? "text-fg-2" : ""}`}>
          {titulo}
          {feito && <span className="sr-only"> (feito)</span>}
        </h2>
        {children}
      </div>
    </li>
  );
}

export function BoasVindas({
  perfis,
  temProjeto,
  vozPronta,
  login,
  onNovoProjeto,
  onContas,
  onVoz,
}: {
  perfis: PerfilResumo[];
  temProjeto: boolean;
  vozPronta: boolean;
  login: Login;
  onNovoProjeto: () => void;
  onContas: () => void;
  onVoz: () => void;
}) {
  const logada = perfis.find((p) => p.logado);
  const primeira = () => {
    const sem = perfis.find((p) => !p.logado);
    void (sem ? login.entrar(sem.id) : login.criarEEntrar({ nome: "Pessoal" }));
  };

  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-y-auto px-5 py-6">
      <div className="mx-auto flex w-full max-w-[560px] flex-col">
        <h1 className="m-0 text-[22px] leading-tight font-semibold tracking-[-0.02em]">Bem-vindo ao codefuse</h1>
        <p className="m-0 mt-1 text-[13px] text-fg-2">Três passos para começar.</p>
        <ol className="m-0 mt-3 list-none border-t border-line p-0">
          <Passo n={1} titulo={logada ? `Conta ${logada.nome} conectada` : "Conecte sua conta Claude"} feito={!!logada}>
            {!logada && !login.aguardando && (
              <>
                <Button variant="solido" className="self-start px-4 py-2 text-sm" onClick={primeira}>
                  Entrar com a conta Claude
                </Button>
                <p className="m-0 text-[13px] text-fg-2">
                  Uma janela de login abre. Entre em claude.ai no navegador.
                  <br />O codefuse atualiza sozinho quando terminar.
                </p>
              </>
            )}
            {(!logada || login.aguardando) && <EstadoLogin login={login} perfis={perfis} />}
            <button type="button" className="self-start border-0 bg-transparent p-0 text-[13px] text-accent underline" onClick={onContas}>
              Conectar outra conta (empresa, cliente)
            </button>
          </Passo>
          <Passo n={2} titulo="Adicione um projeto" feito={temProjeto}>
            {!temProjeto && (
              <>
                <p className="m-0 text-[13px] text-fg-2">Escolha a pasta do código e a conta que ele usa.</p>
                <Button variant={logada && !login.aguardando ? "solido" : "contorno"} className="self-start" onClick={onNovoProjeto}>
                  + Novo projeto
                </Button>
              </>
            )}
          </Passo>
          <Passo n={3} titulo="Opcional: assistente de voz" feito={vozPronta}>
            {!vozPronta && (
              <>
                <p className="m-0 text-[13px] text-fg-2">Chave do DeepSeek e modelos de voz.</p>
                <Button className="self-start" onClick={onVoz}>
                  Configurar
                </Button>
              </>
            )}
          </Passo>
        </ol>
      </div>
    </div>
  );
}
