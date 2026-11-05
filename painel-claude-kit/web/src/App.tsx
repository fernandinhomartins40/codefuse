import { useEffect, useMemo, useRef, useState } from "react";
import { BarraSuperior } from "@/components/BarraSuperior";
import { ListaProjetos } from "@/components/ListaProjetos";
import { ProjetoAberto, responder } from "@/components/ProjetoAberto";
import { CommandDialog, CommandEmpty, CommandInput, CommandItem, CommandList } from "@/components/ui/command";
import { aoErro, post, useEstado } from "@/lib/socket";
import { falar, notificar, pedirNotificacaoNoPrimeiroClique } from "@/lib/avisos";
import { ocupado, ordenar } from "@/lib/projetos";

const campoDeTexto = (el: Element | null) =>
  el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement || el instanceof HTMLSelectElement || (el as HTMLElement | null)?.isContentEditable;

export default function App() {
  const [voz, setVoz] = useState(() => localStorage.getItem("voz") !== "off");
  const [temaClaro, setTemaClaro] = useState(() => localStorage.getItem("tema") === "light");
  const [selecionado, setSelecionado] = useState<string>();
  const [busca, setBusca] = useState(false);
  const [erro, setErro] = useState<string | null>(null);
  const [agora, setAgora] = useState(Date.now());
  const carregou = useRef(false);

  const { estado, conectado } = useEstado((ev) => {
    if (voz) falar(ev.texto);
    if (document.hidden) notificar(ev.texto);
  });
  if (estado) carregou.current = true;

  const projetos = useMemo(() => ordenar(estado?.projetos ?? []), [estado]);
  const aberto = projetos.find((p) => p.id === selecionado) ?? projetos[0];

  useEffect(() => {
    localStorage.setItem("voz", voz ? "on" : "off");
    if (!voz && "speechSynthesis" in window) speechSynthesis.cancel();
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
  const atual = useRef({ projetos, aberto, busca });
  atual.current = { projetos, aberto, busca };
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const { projetos, aberto, busca } = atual.current;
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
          setSelecionado(p.id);
        }
        return;
      }
      if (e.ctrlKey && e.key === ".") {
        e.preventDefault();
        if (aberto && ocupado(aberto)) void post(`/projetos/${aberto.id}/parar`);
        return;
      }
      if (e.ctrlKey || e.altKey || e.metaKey) return;
      const foco = document.activeElement;
      // Enter em botão ou dentro de menu já tem ação própria.
      if (campoDeTexto(foco) || foco?.closest("[role=menu]")) return;
      if (e.key === "Enter" && !(foco instanceof HTMLButtonElement)) {
        const alvo = aberto?.permissoes.length ? aberto : projetos.find((p) => p.permissoes.length);
        if (alvo) {
          e.preventDefault();
          void responder(alvo.id, alvo.permissoes[0].id, true);
        }
      }
      if (e.key === "Escape" && aberto?.permissoes.length) {
        const pid = foco?.closest<HTMLElement>("[data-pid]")?.dataset.pid ?? aberto.permissoes[0].id;
        e.preventDefault();
        void responder(aberto.id, pid, false);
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
      />
      {erro && (
        <div role="alert" className="flex items-center gap-3 border-b border-err bg-err-bg px-4 py-2 text-[13px] text-err">
          <span className="flex-1">{erro}</span>
          <button type="button" className="border-0 bg-transparent text-xs underline" onClick={() => setErro(null)}>
            Fechar
          </button>
        </div>
      )}
      <div className="flex min-h-0 flex-1 flex-col md:flex-row">
        <ListaProjetos projetos={projetos} selecionado={aberto?.id} agora={agora} onAbrir={setSelecionado} />
        {aberto ? (
          <ProjetoAberto key={aberto.id} projeto={aberto} perfis={estado?.perfis ?? []} />
        ) : (
          <main className="flex flex-1 items-center justify-center text-[13px] text-fg-3">
            {estado ? "Escolha um projeto na lista." : "Carregando projetos."}
          </main>
        )}
      </div>

      <CommandDialog open={busca} onOpenChange={setBusca}>
        <CommandInput placeholder="Buscar projeto" />
        <CommandList>
          <CommandEmpty>Nenhum projeto encontrado.</CommandEmpty>
          {projetos.map((p, i) => (
            <CommandItem
              key={p.id}
              value={`${p.nome} ${p.id}`}
              onSelect={() => {
                setSelecionado(p.id);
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
