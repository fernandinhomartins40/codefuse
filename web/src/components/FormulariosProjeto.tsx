// Formulários do projeto, dentro da gaveta: incluir IA, cópia isolada, IA de mídia e cobrança.
import { useState } from "react";
import { Image, Video } from "lucide-react";
import type { AgenteResumo, PerfilResumo, ProjetoResumo, Provedor } from "../../../src/tipos";
import { Button } from "@/components/ui/button";
import { api, post } from "@/lib/socket";
import { agenteOcupado, CHAVE_API, NOME_PROVEDOR, PROVEDORES, rotaAgente } from "@/lib/projetos";

export const CONFIRMA = "basis-full rounded-2xl bg-white/5 px-4 py-3.5 text-[13.5px] text-fg-2";

/** Adiciona uma IA ao projeto: a IA e a conta são sempre as que o usuário escolheu. */
export function FormAgente({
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
export function CopiaIsolada({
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
    <div className="flex flex-wrap items-center gap-x-3 gap-y-2 text-[13px]" role="group" aria-label="Cópia isolada">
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
        <div className={`${CONFIRMA}`} role="group" aria-label="Confirmar descarte">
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
export function FormMidia({ projeto: p, onFechar }: { projeto: ProjetoResumo; onFechar: () => void }) {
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
export function FormCobranca({ rota, agente: a, onFechar }: { rota: string; agente: AgenteResumo; onFechar: () => void }) {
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
