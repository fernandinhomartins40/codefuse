import { useEffect, useRef, useState, type ReactNode } from "react";
import type { EstadoModeloVoz } from "../../../src/tipos";
import type { VozPiper } from "../../../src/jarvis/contratos";
import { Button } from "@/components/ui/button";
import type { Assistente } from "@/lib/assistente";

const NOMES_VOZ: Record<VozPiper, string> = {
  "miro-high": "Miro (masculina, padrão)",
  "faber-medium": "Faber (masculina)",
  "cadu-medium": "Cadu (masculina grave)",
  "jeff-medium": "Jeff (masculina)",
  "dii-high": "Dii (feminina)",
  "edresson-low": "Edresson (masculina, baixa qualidade)",
};

const ROTULO_FASE = { parado: "Modo conversa desligado", ouvindo: "Ouvindo", pensando: "Pensando", falando: "Falando" };

const IconeConversa = () => (
  <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true">
    <path d="M21 12a8 8 0 0 1-11.6 7.1L4 20l1-4.6A8 8 0 1 1 21 12z" />
    <path d="M9 10v4M12 8.5v7M15 10v4" />
  </svg>
);

/** Botão da barra superior: liga e desliga o microfone contínuo do assistente. */
export function BotaoConversa({ ligado, onClick }: { ligado: boolean; onClick: () => void }) {
  return (
    <button
      type="button"
      className="iconbtn"
      aria-pressed={ligado}
      aria-label="Modo conversa"
      title={`${ligado ? "Desligar" : "Ligar"} o modo conversa (Ctrl Shift Espaço)`}
      onClick={onClick}
    >
      <IconeConversa />
    </button>
  );
}

function Progresso({ nome, m }: { nome: string; m: EstadoModeloVoz }) {
  if (m.estado === "pronto") return null;
  return (
    <span className="flex items-center gap-2 text-xs">
      {nome}
      {m.estado === "baixando" ? (
        <>
          <span className="meter" aria-hidden="true">
            <i style={{ width: `${m.progresso}%` }} />
          </span>
          <span className="font-mono">{m.progresso}%</span>
        </>
      ) : (
        <span className="text-fg-3">{m.estado === "erro" ? (m.erro ?? "falhou") : "falta baixar"}</span>
      )}
    </span>
  );
}

/** O que o assistente ainda pede antes de funcionar; cada pendência tem um botão sólido na faixa. */
export function pendencias(a: Assistente, transcricao: EstadoModeloVoz | null) {
  const semChave = !!a.estado?.cerebro && !a.estado.temChaveDeepSeek;
  const faltaModelo = !a.modelosProntos || transcricao?.estado !== "pronto";
  return { semChave, faltaModelo, alguma: semChave || faltaModelo };
}

/**
 * Faixa expansível acima do campo: estado, conversa com o assistente e preferências.
 * `cheio`: sem projeto aberto, ocupa a coluna direita inteira e fica sempre visível.
 */
export function PainelAssistente({
  a,
  transcricao,
  baixarTranscricao,
  cheio = false,
}: {
  a: Assistente;
  transcricao: EstadoModeloVoz | null;
  baixarTranscricao: () => void;
  cheio?: boolean;
}) {
  const [prefs, setPrefs] = useState(false);
  const [chave, setChave] = useState("");
  const lista = useRef<HTMLOListElement>(null);
  useEffect(() => {
    const l = lista.current;
    if (l) l.scrollTop = l.scrollHeight;
  }, [a.falas.length]);

  if (!cheio && !a.aberto && !a.conversa && a.fase === "parado") return null;
  const e = a.estado;
  const { semChave, faltaModelo } = pendencias(a, transcricao);
  const baixando = e?.modelos.fala.estado === "baixando" || e?.modelos.vad.estado === "baixando" || transcricao?.estado === "baixando";

  return (
    <section className={`assistente${cheio ? " min-h-0 flex-1 border-t-0 bg-transparent px-5 py-4" : ""}`} aria-label="Assistente de voz">
      <div className="flex flex-wrap items-center gap-2.5">
        {a.fase !== "parado" && a.fase !== "pensando" ? (
          <span className="wave" aria-hidden="true">
            <i />
            <i />
            <i />
            <i />
          </span>
        ) : null}
        <span className="flex-1 font-medium text-accent" role="status">
          {ROTULO_FASE[a.fase]}
        </span>
        <Button onClick={a.pararDeFalar} disabled={a.fase !== "falando" && a.fase !== "pensando"}>
          Parar de falar
        </Button>
        <Button onClick={a.novaConversa}>Nova conversa</Button>
        <Button aria-expanded={prefs} onClick={() => setPrefs(!prefs)}>
          Preferências
        </Button>
        {a.conversa ? (
          <button type="button" className="border-0 bg-transparent text-xs underline" onClick={a.desligarConversa}>
            Desligar
          </button>
        ) : (
          !cheio && (
            <button type="button" className="border-0 bg-transparent text-xs underline" onClick={() => a.setAberto(false)}>
              Fechar
            </button>
          )
        )}
      </div>

      {a.erro && (
        <p className="m-0 text-[13px] text-err" role="alert">
          {a.erro}
        </p>
      )}

      {faltaModelo && (
        <div className="flex flex-wrap items-center gap-3 text-[13px]">
          <span className="flex-1">O modo conversa usa modelos locais: voz (~21 MB), detecção de fala (~2 MB) e transcrição (~490 MB).</span>
          {e && <Progresso nome="Voz" m={e.modelos.fala} />}
          {e && <Progresso nome="Detecção de fala" m={e.modelos.vad} />}
          {transcricao && <Progresso nome="Transcrição" m={transcricao} />}
          {!baixando && (
            <Button
              variant={semChave ? "contorno" : "solido"}
              onClick={() => {
                void a.baixar();
                if (transcricao?.estado !== "pronto") baixarTranscricao();
              }}
            >
              Baixar modelos
            </Button>
          )}
        </div>
      )}

      {(semChave || prefs) && (
        <form
          className="flex flex-wrap items-center gap-2 text-[13px]"
          aria-label="Chave do DeepSeek"
          onSubmit={async (ev) => {
            ev.preventDefault();
            if (chave.trim() && (await a.salvarChave(chave.trim()))) setChave("");
          }}
        >
          {semChave && (
            <p className="m-0 basis-full text-fg-2">O assistente usa a API do DeepSeek, cobrada à parte, e não gasta o limite das contas Claude.</p>
          )}
          <input
            type="password"
            className="campo min-w-0 flex-1"
            aria-label="Chave do DeepSeek"
            placeholder={e?.temChaveDeepSeek ? "Chave salva. Digite outra para trocar." : "Chave do DeepSeek (sk-...)"}
            autoComplete="off"
            value={chave}
            onChange={(ev) => setChave(ev.target.value)}
          />
          <Button type="submit" variant={semChave ? "solido" : "contorno"} disabled={!chave.trim()}>
            Salvar
          </Button>
          {e?.temChaveDeepSeek && <Button onClick={() => void a.esquecerChave()}>Esquecer</Button>}
        </form>
      )}

      {prefs && e && (
        <div className="flex flex-wrap items-center gap-x-4 gap-y-2 text-[13px]">
          <label className="flex items-center gap-2">
            Voz
            <select
              className="campo py-1"
              value={e.preferencias.voz}
              onChange={(ev) => void a.salvarPreferencias({ voz: ev.target.value as VozPiper })}
            >
              {(Object.keys(NOMES_VOZ) as VozPiper[]).map((v) => (
                <option key={v} value={v}>
                  {NOMES_VOZ[v]}
                </option>
              ))}
            </select>
          </label>
          <Button onClick={a.amostra} disabled={e.modelos.fala.estado !== "pronto"}>
            Ouvir amostra
          </Button>
          <label className="flex items-center gap-2">
            Velocidade
            <input
              type="range"
              min={0.5}
              max={2}
              step={0.1}
              value={e.preferencias.velocidade}
              onChange={(ev) => void a.salvarPreferencias({ velocidade: Number(ev.target.value) })}
            />
            <span className="w-8 font-mono text-xs">{e.preferencias.velocidade.toFixed(1)}</span>
          </label>
        </div>
      )}

      {cheio && a.falas.length === 0 && (
        <p className="dica m-0 text-[13px]">Nenhum projeto aberto. Ligue o modo conversa com Ctrl Shift Espaço ou escreva para o assistente abaixo.</p>
      )}
      {a.falas.length > 0 && (
        <ol
          ref={lista}
          aria-label="Conversa com o assistente"
          aria-live="polite"
          className={`m-0 flex list-none flex-col gap-1 overflow-y-auto p-0 text-[13px] ${cheio ? "min-h-0 flex-1 text-[14.5px]" : "max-h-48"}`}
        >
          {a.falas.map((f, i) => (
            <li key={i} className={f.erro ? "text-err" : f.de === "voce" ? "text-fg-2" : "text-fg"}>
              <span className="font-medium">{f.de === "voce" ? "Você: " : "Assistente: "}</span>
              {f.texto}
            </li>
          ))}
        </ol>
      )}
    </section>
  );
}

/** Campo da coluna direita quando nenhum projeto está aberto: escreve só para o assistente. */
export function CampoAssistente({
  onEnviar,
  botaoMic,
  outraAcao,
}: {
  onEnviar: (texto: string) => void;
  botaoMic?: ReactNode;
  outraAcao: boolean; // um botão sólido por vez
}) {
  const [texto, setTexto] = useState("");
  return (
    <form
      className="flex items-center gap-2 border-t border-line px-4 py-3"
      onSubmit={(e) => {
        e.preventDefault();
        if (!texto.trim()) return;
        onEnviar(texto.trim());
        setTexto("");
      }}
    >
      <input
        className="campo min-w-0 flex-1"
        aria-label="Mensagem para o assistente"
        placeholder="Mensagem para o assistente"
        autoComplete="off"
        value={texto}
        onChange={(e) => setTexto(e.target.value)}
      />
      {botaoMic}
      <Button type="submit" variant={outraAcao ? "contorno" : "solido"} disabled={!texto.trim()}>
        Enviar
      </Button>
    </form>
  );
}
