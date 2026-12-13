import { useEffect, useState } from "react";
import { Brain, Plus, X } from "lucide-react";
import type { MemoriaProjeto, ProjetoResumo } from "../../../src/tipos";
import { api, mostrarErro } from "@/lib/socket";

/** O que o Fuseco sabe do projeto: ele aprende sozinho, e o dono corrige aqui. */
export function Memoria({ projeto: p }: { projeto: ProjetoResumo }) {
  const [m, setM] = useState<MemoriaProjeto | null>(null);
  const [novo, setNovo] = useState("");
  const [aprendendo, setAprendendo] = useState(false);
  const rota = `/projetos/${p.id}/memoria`;
  useEffect(() => {
    void api<MemoriaProjeto>("GET", rota).then((r) => r.ok && setM(r.dados));
  }, [rota]);
  async function mandar(corpo: object) {
    const r = await api<MemoriaProjeto>("POST", rota, corpo);
    if (r.ok) setM(r.dados);
    else mostrarErro(r.erro);
    return r.ok;
  }
  if (!m) return <p className="nota">Carregando.</p>;
  return (
    <div className="faixas">
      <p className="nota m-0 mb-4">Ele aprende sozinho, um pouco a cada trabalho, e usa isto para planejar sem reler o projeto. Diga “lembra que…” para guardar algo.</p>
      {m.sobre && <p className="sobre">{m.sobre}</p>}
      <ul className="fatos">
        {m.fatos.map((f) => (
          <li key={f}>
            <span>
              {f.replace(/^\[dono\] /, "")}
              {f.startsWith("[dono] ") && <small>Você pediu para lembrar</small>}
            </span>
            <button type="button" aria-label={`Esquecer: ${f}`} onClick={() => void mandar({ fatos: m.fatos.filter((x) => x !== f) })}>
              <X size={15} aria-hidden="true" />
            </button>
          </li>
        ))}
      </ul>
      {!m.fatos.length && <p className="nota">Ainda não conhece este projeto.</p>}
      <form
        className="ajuste-chave my-4"
        onSubmit={async (e) => {
          e.preventDefault();
          if (novo.trim() && (await mandar({ fatos: [`[dono] ${novo.trim()}`, ...m.fatos] }))) setNovo("");
        }}
      >
        <input className="campo" aria-label="Algo para lembrar" placeholder="Algo para ele lembrar" maxLength={200} value={novo} onChange={(e) => setNovo(e.target.value)} />
        <button type="submit" className="botao" disabled={!novo.trim()} aria-label="Guardar">
          <Plus size={16} aria-hidden="true" />
        </button>
      </form>
      <button
        type="button"
        className="botao"
        disabled={aprendendo}
        onClick={async () => {
          setAprendendo(true);
          await mandar({ aprender: true });
          setAprendendo(false);
        }}
      >
        <Brain size={15} aria-hidden="true" /> {aprendendo ? "Lendo o projeto" : m.em ? "Ler o projeto de novo" : "Conhecer o projeto"}
      </button>
    </div>
  );
}

/** Nome, pasta e prioridade. */
export function EditarProjeto({ projeto: p, onFechar }: { projeto: ProjetoResumo; onFechar: () => void }) {
  const [nome, setNome] = useState(p.nome);
  const [pasta, setPasta] = useState(p.pasta);
  const [prioridade, setPrioridade] = useState(String(p.prioridade));
  const janela = window.painelApp?.escolherPasta;
  return (
    <form
      className="flex flex-col gap-4"
      onSubmit={async (e) => {
        e.preventDefault();
        const r = await api("PATCH", `/projetos/${p.id}`, {
          ...(nome.trim() !== p.nome && { nome: nome.trim() }),
          ...(pasta.trim() !== p.pasta && { pasta: pasta.trim() }),
          ...(Number(prioridade) !== p.prioridade && { prioridade: Number(prioridade) }),
        });
        if (r.ok) onFechar();
        else mostrarErro(r.erro);
      }}
    >
      <label className="flex flex-col gap-1.5">
        <span className="rotulo">Nome</span>
        <input className="campo" maxLength={60} value={nome} onChange={(e) => setNome(e.target.value)} />
      </label>
      <label className="flex flex-col gap-1.5">
        <span className="rotulo">Pasta</span>
        <span className="flex gap-2">
          <input className="campo min-w-0 flex-1" value={pasta} onChange={(e) => setPasta(e.target.value)} />
          {janela && (
            <button type="button" className="botao" onClick={() => void janela().then((c) => c && setPasta(c))}>
              Escolher
            </button>
          )}
        </span>
      </label>
      <label className="flex flex-col gap-1.5">
        <span className="rotulo">Prioridade. O 1 vem primeiro quando uma conta passa de 80% de uso</span>
        <input className="campo w-24" type="number" min={1} value={prioridade} onChange={(e) => setPrioridade(e.target.value)} />
      </label>
      <button type="submit" className="botao claro self-start" disabled={!nome.trim() || !pasta.trim() || !(Number(prioridade) >= 1)}>
        Salvar
      </button>
    </form>
  );
}
