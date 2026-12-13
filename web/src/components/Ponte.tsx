import { useEffect, useState } from "react";
import * as DialogPrimitive from "@radix-ui/react-dialog";
import { Cable, Unplug } from "lucide-react";
import type { EstadoPonte } from "../../../src/ponte";
import { api, mostrarErro } from "@/lib/socket";
import { Button } from "@/components/ui/button";

/** Indicador do túnel para o super painel na barra superior; o clique abre as preferências do túnel. */
export function IndicadorPonte() {
  const [e, setE] = useState<EstadoPonte | null>(null);
  const [aberto, setAberto] = useState(false);
  const [chave, setChave] = useState("");
  const [url, setUrl] = useState("");

  useEffect(() => {
    const ler = async () => {
      const r = await api<EstadoPonte>("GET", "/ponte");
      if (r.ok) setE(r.dados);
    };
    void ler();
    const t = setInterval(ler, 5000);
    return () => clearInterval(t);
  }, []);

  const salvar = async (corpo: Record<string, unknown>) => {
    const r = await api<EstadoPonte>("POST", "/ponte", corpo);
    if (!r.ok) return mostrarErro(r.erro), false;
    setE(r.dados);
    return true;
  };

  if (!e) return null;
  const rotulo = e.conectado ? "Conectado ao painel" : "Desconectado";
  return (
    <DialogPrimitive.Root
      open={aberto}
      onOpenChange={(a) => {
        setAberto(a);
        if (a) setUrl(e.url);
        setChave("");
      }}
    >
      <DialogPrimitive.Trigger
        className="flex items-center gap-1.5 rounded-lg border-0 bg-transparent px-2 py-1 text-xs text-fg-2 hover:bg-raised"
        title={`${rotulo}. Preferências do túnel.`}
        aria-label={`${rotulo}. Preferências do túnel`}
      >
        {e.conectado ? <Cable size={14} className="text-done" aria-hidden="true" /> : <Unplug size={14} className="text-fg-3" aria-hidden="true" />}
        <span>{rotulo}</span>
      </DialogPrimitive.Trigger>
      <DialogPrimitive.Portal>
        <DialogPrimitive.Overlay className="fixed inset-0 z-50 bg-black/50" />
        <DialogPrimitive.Content
          aria-describedby={undefined}
          className="fixed top-[12vh] left-1/2 z-50 flex w-[min(480px,92vw)] -translate-x-1/2 flex-col gap-3 rounded-xl border border-line bg-panel p-5 text-[13px] text-fg"
        >
          <DialogPrimitive.Title className="m-0 text-base font-semibold">Preferências do túnel</DialogPrimitive.Title>
          <p className="m-0 text-fg-2">Abre estas telas no super painel, no menu Projetos. No celular, use esse menu.</p>
          <p className="m-0" role="status">
            {!e.ligado ? "Túnel desligado." : !e.temChave ? "Falta a chave do túnel." : e.conectado ? "Conectado ao painel." : "Desconectado. Tentando de novo."}
          </p>
          <label className="flex items-center gap-2">
            <input type="checkbox" checked={e.ligado} onChange={(ev) => void salvar({ ligado: ev.target.checked })} />
            Ligar o túnel
          </label>
          <form
            className="flex flex-col gap-2"
            onSubmit={async (ev) => {
              ev.preventDefault();
              const corpo: Record<string, unknown> = {};
              if (url.trim() !== e.url) corpo.url = url.trim();
              if (chave.trim()) corpo.chave = chave.trim();
              if (Object.keys(corpo).length && (await salvar(corpo))) setChave("");
            }}
          >
            <label className="flex flex-col gap-1">
              Endereço do painel
              <input className="campo" value={url} onChange={(ev) => setUrl(ev.target.value)} autoComplete="off" spellCheck={false} />
            </label>
            <label className="flex flex-col gap-1">
              Chave do túnel
              <input
                type="password"
                className="campo"
                value={chave}
                onChange={(ev) => setChave(ev.target.value)}
                placeholder={e.temChave ? "Chave salva. Digite outra para trocar." : "PONTE_TOKEN do painel"}
                autoComplete="off"
              />
            </label>
            <span className="flex flex-wrap gap-2">
              <Button type="submit" variant="solido" disabled={!chave.trim() && url.trim() === e.url}>
                Salvar
              </Button>
              {e.temChave && <Button onClick={() => void salvar({ esquecer: true })}>Esquecer chave</Button>}
              <DialogPrimitive.Close asChild>
                <Button>Fechar</Button>
              </DialogPrimitive.Close>
            </span>
          </form>
        </DialogPrimitive.Content>
      </DialogPrimitive.Portal>
    </DialogPrimitive.Root>
  );
}
