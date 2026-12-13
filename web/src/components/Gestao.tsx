import { useEffect, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import type { ListaPastas, NovoPerfil, PerfilResumo, Provedor } from "../../../src/tipos";
import { Button } from "@/components/ui/button";
import { api } from "@/lib/socket";
import { CONTA_PADRAO, ENTRAR_COM, GRUPO_CONTA, PASTA_PADRAO, PROVEDORES } from "@/lib/projetos";

declare global {
  interface Window {
    painelApp?: { escolherPasta?: () => Promise<string | null | undefined> }; // preload do Electron
  }
}

const Erro = ({ texto }: { texto: string | null }) =>
  texto ? (
    <p role="alert" className="m-0 text-[13px] text-err">
      {texto}
    </p>
  ) : null;

// ---------- Login das contas ----------

/** Login OAuth de uma conta: abre a janela pelo servidor e espera o evento "perfis" dizer logado. */
export function useLogin(perfis: PerfilResumo[], recarregar: () => Promise<void>) {
  const [aguardando, setAguardando] = useState<string | null>(null);
  const [conectada, setConectada] = useState<string | null>(null);
  const [erro, setErro] = useState<string | null>(null);
  const [fim, setFim] = useState<string | null>(null); // conta cuja janela de login terminou (evento "login")

  useEffect(() => {
    if (!aguardando) return;
    const conta = perfis.find((p) => p.id === aguardando);
    if (conta?.logado) {
      setConectada(aguardando);
      setAguardando(null);
    } else if (fim === aguardando) {
      // Sem arquivo de login (Antigravity) o fim da janela é tudo o que se sabe.
      if (conta?.logado === null) setConectada(aguardando);
      else setErro(`O login de ${conta?.nome ?? aguardando} não terminou. Tente de novo.`);
      setAguardando(null);
    }
  }, [aguardando, fim, perfis]);

  // O recado de sucesso não fica na tela para sempre.
  useEffect(() => {
    if (!conectada) return;
    const t = setTimeout(() => setConectada(null), 10_000);
    return () => clearTimeout(t);
  }, [conectada]);

  async function entrar(id: string) {
    setErro(null);
    setConectada(null);
    setFim(null);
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

  /** Entrar de um grupo: a conta sem login daquela IA; se não houver, cria uma. */
  function entrarNaIa(provedor: Provedor) {
    const sem = perfis.find((p) => p.provedor === provedor && p.logado !== true);
    void (sem ? entrar(sem.id) : criarEEntrar({ nome: CONTA_PADRAO[provedor], provedor }));
  }

  function cancelar() {
    if (aguardando) void api("POST", `/perfis/${aguardando}/login/cancelar`, {}); // fecha a janela de login, se ainda aberta
    setAguardando(null);
  }

  return { aguardando, conectada, erro, entrar, entrarNaIa, criarEEntrar, cancelar, aoFim: setFim };
}
export type Login = ReturnType<typeof useLogin>;

/** Espera do login, sucesso ou erro. Nada quando não há login em andamento. */
export function EstadoLogin({ login, perfis }: { login: Login; perfis: PerfilResumo[] }) {
  const nome = (id: string) => perfis.find((p) => p.id === id)?.nome ?? id;
  if (login.aguardando)
    return (
      <>
        <div role="status" className="flex flex-col gap-2 rounded-3xl bg-accent-bg px-4 py-3 text-[13px]">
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
        {/* Erro de outra ação (ex.: criar outra conta) não some atrás da espera. */}
        <Erro texto={login.erro} />
      </>
    );
  if (login.conectada && perfis.find((p) => p.id === login.conectada)?.logado === null)
    return (
      <p role="status" className="m-0 text-[13px] text-fg-2">
        A janela de login de {nome(login.conectada)} fechou. O login é confirmado na primeira mensagem.
      </p>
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

// ---------- Conta nova ----------

export function FormNovaConta({ login, provedor, onFechar }: { login: Login; provedor: Provedor; onFechar: () => void }) {
  const [nome, setNome] = useState("");
  const [pasta, setPasta] = useState("");
  return (
    <form
      className="flex max-w-[480px] flex-col gap-2.5"
      aria-label={`Nova conta ${GRUPO_CONTA[provedor]}`}
      onSubmit={async (e) => {
        e.preventDefault();
        if (await login.criarEEntrar({ nome: nome.trim(), provedor, ...(pasta.trim() ? { pasta: pasta.trim() } : {}) })) onFechar();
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
          <input className="campo font-mono text-[13px]" placeholder={`Padrão: ${PASTA_PADRAO[provedor]}`} value={pasta} onChange={(e) => setPasta(e.target.value)} />
        </label>
      </details>
      <span className="flex gap-2">
        <Button type="submit" variant={login.aguardando ? "contorno" : "solido"} disabled={!nome.trim()}>
          Criar e entrar
        </Button>
        <Button onClick={onFechar}>Cancelar</Button>
      </span>
    </form>
  );
}

// ---------- Pastas ----------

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
  // Basta uma conta. Login desconhecido (Antigravity) não é sem login.
  const logada = perfis.find((p) => p.logado) ?? perfis.find((p) => p.logado === null);

  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-y-auto px-5 py-6">
      <div className="mx-auto flex w-full max-w-[560px] flex-col">
        <h1 className="m-0 text-[22px] leading-tight font-semibold tracking-[-0.02em]">Bem-vindo ao Fuseco</h1>
        <p className="m-0 mt-1 text-[13px] text-fg-2">Três passos para começar.</p>
        <ol className="m-0 mt-3 list-none border-t border-line p-0">
          <Passo n={1} titulo={logada ? `Conta ${logada.nome} ${logada.logado ? "conectada" : "adicionada"}` : "Conecte uma conta"} feito={!!logada}>
            {!logada && !login.aguardando && (
              <>
                <span className="flex flex-wrap gap-2">
                  {PROVEDORES.map((x, i) => (
                    <Button key={x} variant={i === 0 ? "solido" : "contorno"} className="px-4 py-2 text-sm" onClick={() => login.entrarNaIa(x)}>
                      {ENTRAR_COM[x]}
                    </Button>
                  ))}
                </span>
                <p className="m-0 text-[13px] text-fg-2">
                  Uma janela de login abre. Entre na conta pelo navegador.
                  <br />O Fuseco atualiza sozinho quando terminar.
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
          <Passo n={3} titulo="Opcional: Fuseco por voz" feito={vozPronta}>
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
        <h2 className="m-0 mt-5 text-[15px] font-semibold">Como funciona</h2>
        <ul className="m-0 mt-2 flex list-disc flex-col gap-1.5 pl-5 text-[13px] text-fg-2">
          <li>Um projeto pode ter uma equipe: Claude, Codex e Antigravity, em Incluir uma IA. Use @claude, @codex ou @antigravity para falar com uma só.</li>
          <li>Mensagem sem @ vai ao coordenador, que monta um plano e espera o seu ok. Ele usa a chave do DeepSeek, em Ajustes, Fuseco. Sem ela, vai direto à IA principal.</li>
          <li>Imagem e vídeo: qualquer IA pede à IA de mídia do projeto, escolhida no menu do projeto.</li>
          <li>Limite da conta: um aviso mostra as saídas, como passar para outra IA ou conta com um toque. Nada troca sozinho.</li>
          <li>Celular: ligue Usar pelo celular, em Ajustes, e abra o menu Projetos do super painel.</li>
        </ul>
      </div>
    </div>
  );
}
