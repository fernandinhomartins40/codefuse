import { useState, type ReactNode } from "react";

/** Uma linha de ajuste: o que é, em palavras simples, e o controle à direita. */
export const Ajuste = ({ titulo, texto, children, embaixo }: { titulo: ReactNode; texto?: ReactNode; children?: ReactNode; embaixo?: ReactNode }) => (
  <div className="ajuste">
    <div className="ajuste-linha">
      <div>
        <b>{titulo}</b>
        {texto && <p>{texto}</p>}
      </div>
      {children}
    </div>
    {embaixo}
  </div>
);

export const Chaveta = ({ ligada, nome, onMudar }: { ligada: boolean; nome: string; onMudar: (ligada: boolean) => void }) => (
  <button type="button" role="switch" aria-checked={ligada} aria-label={nome} className="chaveta" onClick={() => onMudar(!ligada)}>
    <i />
  </button>
);

/** Chave de um serviço: nunca aparece depois de salva. O campo só abre quando o dono quer pôr ou trocar. */
export function Chave({
  titulo,
  texto,
  salva,
  exemplo,
  onSalvar,
  onEsquecer,
}: {
  titulo: string;
  texto: ReactNode;
  salva: boolean;
  exemplo: string;
  onSalvar: (chave: string) => Promise<boolean>;
  onEsquecer: () => Promise<unknown>;
}) {
  const [abrindo, setAbrindo] = useState(false);
  const [valor, setValor] = useState("");
  const [salvando, setSalvando] = useState(false);
  return (
    <Ajuste
      titulo={titulo}
      texto={texto}
      embaixo={
        abrindo && (
          <form
            className="ajuste-chave"
            onSubmit={async (e) => {
              e.preventDefault();
              if (!valor.trim() || salvando) return;
              setSalvando(true);
              if (await onSalvar(valor.trim())) setValor(""), setAbrindo(false);
              setSalvando(false);
            }}
          >
            <input type="password" className="campo" aria-label={titulo} placeholder={exemplo} autoComplete="off" autoFocus value={valor} onChange={(e) => setValor(e.target.value)} />
            <button type="submit" className="botao claro" disabled={!valor.trim() || salvando}>
              {salvando ? "Conferindo" : "Salvar"}
            </button>
            {salva && (
              <button type="button" className="botao" onClick={() => void onEsquecer().then(() => setAbrindo(false))}>
                Esquecer
              </button>
            )}
          </form>
        )
      }
    >
      <span className={`situacao${salva ? " boa" : ""}`}>{salva ? "Salva" : "Falta"}</span>
      <button type="button" className={`botao${salva || abrindo ? "" : " claro"}`} aria-expanded={abrindo} onClick={() => setAbrindo(!abrindo)}>
        {abrindo ? "Cancelar" : salva ? "Trocar" : "Pôr a chave"}
      </button>
    </Ajuste>
  );
}
