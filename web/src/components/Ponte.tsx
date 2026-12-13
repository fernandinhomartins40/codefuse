import { useEffect, useState } from "react";
import type { EstadoPonte } from "../../../src/ponte";
import { api, mostrarErro } from "@/lib/socket";
import { Ajuste, Chave, Chaveta } from "@/components/Ajuste";

/** Ajustes > Celular: o túnel que mostra estas telas no super painel, no menu Projetos. */
export function AjustePonte() {
  const [e, setE] = useState<EstadoPonte | null>(null);
  const [url, setUrl] = useState<string>();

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
  const situacao = !e.ligado ? "Desligado" : !e.temChave ? "Falta a chave" : e.conectado ? "Conectado ao painel" : "Sem conexão. Tentando de novo";
  return (
    <>
      <Ajuste titulo="Usar pelo celular" texto="Abre estas telas no super painel, no menu Projetos. Este computador precisa estar ligado.">
        <Chaveta ligada={e.ligado} nome="Usar pelo celular" onMudar={(ligado) => void salvar({ ligado })} />
      </Ajuste>
      <Ajuste titulo="Situação">
        <span className={`situacao${e.conectado ? " boa" : ""}`} role="status">
          {situacao}
        </span>
      </Ajuste>
      <Ajuste titulo="Endereço do painel">
        <input
          className="campo w-72 max-w-full"
          aria-label="Endereço do painel"
          autoComplete="off"
          spellCheck={false}
          value={url ?? e.url}
          onChange={(ev) => setUrl(ev.target.value)}
          onKeyDown={(ev) => ev.key === "Enter" && ev.currentTarget.blur()}
          onBlur={async () => {
            if (url !== undefined && url.trim() !== e.url) await salvar({ url: url.trim() });
            setUrl(undefined);
          }}
        />
      </Ajuste>
      <Chave titulo="Chave do painel" texto="A mesma chave configurada no super painel." salva={e.temChave} exemplo="Chave do painel" onSalvar={(chave) => salvar({ chave })} onEsquecer={() => salvar({ esquecer: true })} />
    </>
  );
}
