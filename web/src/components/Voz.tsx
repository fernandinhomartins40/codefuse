import { useRef } from "react";
import { Button } from "@/components/ui/button";
import type { useVoz } from "@/lib/voz";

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

const IconeMic = () => (
  <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true">
    <rect x="9" y="3" width="6" height="11" rx="3" />
    <path d="M5 11a7 7 0 0 0 14 0M12 18v3" />
  </svg>
);

/** Microfone do campo: segurar grava até soltar; clique rápido liga e o próximo clique desliga. */
export function BotaoMicCampo({ voz }: { voz: Voz }) {
  const inicio = useRef(0);
  const ignorarSoltar = useRef(false);
  return (
    <button
      type="button"
      className="iconbtn shrink-0"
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
