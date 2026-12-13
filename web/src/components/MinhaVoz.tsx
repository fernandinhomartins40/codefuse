import { useRef, useState } from "react";
import { Mic, Square } from "lucide-react";
import type { EstadoAssistente } from "../../../src/tipos";
import { Button } from "@/components/ui/button";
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
    <div className="flex basis-full flex-wrap items-center gap-x-4 gap-y-2">
      <span className="font-medium">Minha voz</span>
      {passo === null ? (
        <>
          <Button onClick={comecar}>{locutor.ensinado ? "Ensinar de novo" : "Ensinar minha voz"}</Button>
          {locutor.ensinado && (
            <>
              <label className="flex items-center gap-2">
                <input type="checkbox" checked={locutor.ativo} onChange={(ev) => void ajustar({ ativo: ev.target.checked })} />
                Atender só a minha voz
              </label>
              <label className="flex items-center gap-2">
                Rigor
                <input
                  type="range"
                  min={0.3}
                  max={0.8}
                  step={0.05}
                  value={locutor.limiar}
                  onChange={(ev) => void ajustar({ limiar: Number(ev.target.value) })}
                />
                <span className="w-8 font-mono text-xs">{locutor.limiar.toFixed(2)}</span>
              </label>
              <button type="button" className="border-0 bg-transparent text-xs underline" onClick={() => void fetch("api/voz/locutor", { method: "DELETE" })}>
                Esquecer
              </button>
            </>
          )}
        </>
      ) : (
        <>
          <span className="flex-1">
            Frase {passo + 1} de {FRASES.length}: "{FRASES[passo]}"
          </span>
          {gravando ? (
            <Button variant="solido" onClick={() => void concluir()}>
              <Square size={14} aria-hidden="true" /> Parar
            </Button>
          ) : (
            <Button variant="solido" onClick={() => void gravar()}>
              <Mic size={14} aria-hidden="true" /> Gravar
            </Button>
          )}
          <Button onClick={() => setPasso(null)} disabled={gravando}>
            Cancelar
          </Button>
        </>
      )}
      {!locutor.ensinado && passo === null && <span className="dica text-xs">Grave 3 frases para ignorar a TV e outras pessoas. Só um resumo da voz fica salvo no PC.</span>}
      {erro && (
        <p role="alert" className="m-0 basis-full text-err">
          {erro}
        </p>
      )}
    </div>
  );
}
