import { useRef, useState } from "react";
import { Mic, Square } from "lucide-react";
import type { EstadoAssistente } from "../../../src/tipos";
import { Ajuste, Chaveta } from "@/components/Ajuste";
import { iniciarGravacao } from "@/lib/gravador";

const FRASES = [
  "Fuseco, como estão os meus projetos hoje?",
  "Fuseco, abre o projeto financeiro e roda os testes.",
  "Fuseco, me avisa quando a tela ficar pronta.",
];

/** Preferências: ensina a voz do dono (3 frases) para o assistente ignorar a TV e as outras pessoas. */
export function MinhaVoz({ locutor }: { locutor: EstadoAssistente["locutor"] }) {
  const [passo, setPasso] = useState<number | null>(null); // frase atual; null = fechado
  const [gravando, setGravando] = useState(false);
  const [erro, setErro] = useState<string | null>(null);
  const parar = useRef<(() => Promise<Float32Array>) | null>(null);
  const frases = useRef<Float32Array[]>([]);

  const comecar = () => {
    frases.current = [];
    setErro(null);
    setPasso(0);
  };

  async function gravar() {
    setErro(null);
    try {
      parar.current = await iniciarGravacao();
      setGravando(true);
    } catch {
      setErro("Não consegui usar o microfone.");
    }
  }

  async function concluir() {
    const audio = await parar.current?.();
    parar.current = null;
    setGravando(false);
    if (!audio || audio.length < 16000) return setErro("Frase curta demais. Grave de novo.");
    frases.current.push(audio);
    if (passo !== null && passo < FRASES.length - 1) return setPasso(passo + 1);
    const corpo = new Float32Array(frases.current.reduce((n, f) => n + f.length, 0));
    let o = 0;
    for (const f of frases.current) {
      corpo.set(f, o);
      o += f.length;
    }
    const partes = frases.current.map((f) => f.length).join(",");
    const r = await fetch(`api/voz/locutor/ensinar?partes=${partes}`, {
      method: "POST",
      headers: { "Content-Type": "application/octet-stream" },
      body: corpo.buffer,
    }).catch(() => null);
    if (r?.ok) return setPasso(null);
    setErro((await r?.json().catch(() => null))?.erro ?? "Falha ao guardar a voz. Tente de novo.");
    frases.current = [];
    setPasso(0);
  }

  const ajustar = (corpo: object) =>
    fetch("api/voz/locutor", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(corpo) });

  return (
    <Ajuste
      titulo="Atender só a minha voz"
      texto={`${locutor.ensinado ? "Ele ignora a TV e outras pessoas." : "Grave três frases para ele ignorar a TV e outras pessoas."} Só um resumo da voz fica guardado, neste computador.`}
      embaixo={
        (passo !== null || locutor.ensinado || erro) && (
          <>
            {passo !== null && (
              <div className="ensinar">
                <span>
                  Frase {passo + 1} de {FRASES.length}. Leia em voz alta:
                </span>
                <p>“{FRASES[passo]}”</p>
                <div className="flex gap-2">
                  <button type="button" className="botao claro" onClick={() => void (gravando ? concluir() : gravar())}>
                    {gravando ? <Square size={14} aria-hidden="true" /> : <Mic size={14} aria-hidden="true" />} {gravando ? "Terminei" : "Gravar"}
                  </button>
                  <button type="button" className="botao" onClick={() => setPasso(null)} disabled={gravando}>
                    Cancelar
                  </button>
                </div>
              </div>
            )}
            {locutor.ensinado && passo === null && (
              <div className="flex flex-wrap items-center gap-3 text-[13.5px] text-fg-2">
                Rigor
                <input type="range" className="deslize" aria-label="Rigor" min={0.3} max={0.8} step={0.05} value={locutor.limiar} onChange={(ev) => void ajustar({ limiar: Number(ev.target.value) })} />
                {locutor.limiarEfetivo < locutor.limiar && <span>Ajustado para a sua voz: {Math.round(locutor.limiarEfetivo * 100)}%</span>}
                <button type="button" className="botao" onClick={comecar}>
                  Ensinar de novo
                </button>
                <button type="button" className="botao" onClick={() => void fetch("api/voz/locutor", { method: "DELETE" })}>
                  Esquecer
                </button>
              </div>
            )}
            {locutor.ensinado && passo === null && locutor.ultimas.length > 0 && (
              <p className="m-0 text-[13px] text-fg-3">
                Últimas falas ouvidas na espera do “Fuseco”:{" "}
                {locutor.ultimas
                  .slice(-6)
                  .map((u) => `${Math.round(u.s * 100)}% ${u.ok ? "aceita" : "recusada"}`)
                  .join(", ")}
                . Se as suas aparecem recusadas, baixe o rigor.
              </p>
            )}
            {erro && (
              <p role="alert" className="m-0 text-err">
                {erro}
              </p>
            )}
          </>
        )
      }
    >
      {locutor.ensinado ? (
        <Chaveta ligada={locutor.ativo} nome="Atender só a minha voz" onMudar={(ativo) => void ajustar({ ativo })} />
      ) : (
        passo === null && (
          <button type="button" className="botao" onClick={comecar}>
            Ensinar
          </button>
        )
      )}
    </Ajuste>
  );
}
