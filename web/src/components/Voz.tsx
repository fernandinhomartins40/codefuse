import { useRef } from "react";
import { Button } from "@/components/ui/button";
import type { useVoz } from "@/lib/voz";
import { Mic } from "lucide-react";

type Voz = ReturnType<typeof useVoz>;

const Onda = () => (
  <span className="wave" aria-hidden="true">
    <i />
    <i />
    <i />
    <i />
  </span>
);

/** RF-18: faixa acima do campo com o estado da fala e o resultado. */
export function FaixaVoz({ voz }: { voz: Voz }) {
  if (voz.fase === "parado") return null;
  let conteudo: React.ReactNode;
  if (voz.fase === "ouvindo") {
    conteudo = (
      <>
        <Onda />
        <span className="flex-1">Ouvindo…</span>
        <span className="kbd">Solte para enviar</span>
      </>
    );
  } else if (voz.fase === "transcrevendo") {
    conteudo = (
      <>
        <Onda />
        <span className="flex-1">Transcrevendo…</span>
      </>
    );
  } else if (voz.fase === "modelo") {
    const m = voz.modelo;
    conteudo =
      m?.estado === "baixando" ? (
        <>
          <span className="flex-1">Baixando modelo de voz</span>
          <span className="meter" aria-hidden="true">
            <i style={{ width: `${m.progresso}%` }} />
          </span>
          <span className="font-mono text-xs">{m.progresso}%</span>
        </>
      ) : (
        <>
          <span className="flex-1">{m?.estado === "erro" ? (m.erro ?? "Falha ao baixar o modelo.") : "A voz usa um modelo local de transcrição."}</span>
          <Button onClick={voz.baixar}>{m?.estado === "erro" ? "Tentar de novo" : "Baixar modelo de voz (~490 MB)"}</Button>
          <Button onClick={voz.fechar}>Agora não</Button>
        </>
      );
  } else {
    const r = voz.resposta;
    conteudo = (
      <>
        <span className="min-w-0 flex-1">
          {voz.fase === "erro" ? (
            voz.erro
          ) : (
            <>
              {r?.texto && <span className="text-fg-2">“{r.texto}” </span>}
              <span className="font-medium">{r?.fala}</span>
            </>
          )}
        </span>
        <button type="button" className="border-0 bg-transparent text-xs underline" onClick={voz.fechar}>
          Fechar
        </button>
      </>
    );
  }
  return (
    <div className={`listening${voz.fase === "erro" ? " erro" : ""}`} role="status" aria-live="polite">
      {conteudo}
    </div>
  );
}

const IconeMic = () => <Mic size={20} aria-hidden="true" />;

/** Microfone do campo: segurar grava até soltar; clique rápido liga e o próximo clique desliga. */
export function BotaoMicCampo({ voz }: { voz: Voz }) {
  const inicio = useRef(0);
  const ignorarSoltar = useRef(false);
  return (
    <button
      type="button"
      className={`redondo claro${voz.gravando ? " gravando" : ""}`}
      aria-pressed={voz.gravando}
      aria-label="Falar"
      title="Falar (segure Ctrl Espaço)"
      onPointerDown={(e) => {
        if (e.button !== 0) return;
        if (voz.gravando) {
          ignorarSoltar.current = true;
          voz.parar();
        } else {
          inicio.current = Date.now();
          voz.iniciar();
        }
      }}
      onPointerUp={() => {
        if (ignorarSoltar.current) ignorarSoltar.current = false;
        else if (Date.now() - inicio.current > 350) voz.parar();
      }}
      onClick={(e) => {
        if (e.detail === 0) (voz.gravando ? voz.parar : voz.iniciar)(); // teclado: Enter ou Espaço
      }}
    >
      <IconeMic />
    </button>
  );
}
