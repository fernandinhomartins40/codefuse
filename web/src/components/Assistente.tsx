import { useState, type ReactNode } from "react";
import type { EstadoModeloVoz } from "../../../src/tipos";
import { Button } from "@/components/ui/button";
import type { Assistente } from "@/lib/assistente";
import { MessageCircle } from "lucide-react";

const palavraDe = (a: Assistente) => a.estado?.preferencias.palavraAtivacao ?? "Fuseco";

const IconeConversa = () => <MessageCircle size={16} aria-hidden="true" />;

/**
 * Indicador sempre visível na barra superior: estado do microfone, com um clique para pausar e retomar
 * (Ctrl Shift Espaço faz o mesmo). Quando o navegador pede um gesto, vira o botão "Permitir microfone".
 */
export function IndicadorEscuta({ a, onAlternar, onPermitir }: { a: Assistente; onAlternar: () => void; onPermitir: () => void }) {
  if (!a.escuta && a.aviso === "permitir") {
    return (
      <button type="button" className="rounded-lg border border-line px-2 py-1 text-xs" onClick={onPermitir}>
        Permitir microfone
      </button>
    );
  }
  const rotulo = a.conversa ? "Conversando" : a.escuta ? `Ouvindo "${palavraDe(a)}"` : a.aviso === "bloqueado" ? "Microfone bloqueado" : "Microfone desligado";
  const dica = a.escuta
    ? `O Fuseco só envia o que vem depois de "${palavraDe(a)}". Clique para pausar o microfone (Ctrl Shift Espaço).`
    : a.aviso === "bloqueado"
      ? "Libere o microfone nas permissões do site e clique para tentar de novo."
      : "Clique para ligar o microfone (Ctrl Shift Espaço).";
  return (
    <button
      type="button"
      className={`flex items-center gap-1.5 rounded-lg px-2 py-1 text-xs ${a.escuta ? "text-fg-2" : "text-fg-3"}`}
      aria-pressed={a.escuta}
      aria-label={rotulo}
      title={dica}
      onClick={onAlternar}
    >
      <span className={`size-2 rounded-full ${a.conversa ? "bg-accent" : a.escuta ? "bg-fg-2" : "border border-fg-3"}`} aria-hidden="true" />
      <span className="rotulo-escuta">{rotulo}</span>
    </button>
  );
}

/** Botão da barra superior: entra no modo conversa sem dizer a palavra de ativação. */
export function BotaoConversa({ ligado, onClick }: { ligado: boolean; onClick: () => void }) {
  return (
    <button
      type="button"
      className="iconbtn"
      aria-pressed={ligado}
      aria-label="Modo conversa"
      title="Conversar agora, sem dizer a palavra de ativação"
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
  const semChave = !!a.estado?.cerebro && !a.estado.temChaveDeepSeek && !a.estado.temChaveFusai && !Object.values(a.estado.chavesGratis ?? {}).some(Boolean);
  const faltaModelo = !a.modelosProntos || transcricao?.estado !== "pronto";
  return { semChave, faltaModelo, alguma: semChave || faltaModelo };
}

/** O que falta para o Fuseco funcionar, com o botão que resolve. Sem pendência nem erro, nada. */
export function PainelAssistente({ a, transcricao, baixarTranscricao, onAjustes }: { a: Assistente; transcricao: EstadoModeloVoz | null; baixarTranscricao: () => void; onAjustes: () => void }) {
  const e = a.estado;
  const { semChave, faltaModelo } = pendencias(a, transcricao);
  const baixando = e?.modelos.fala.estado === "baixando" || e?.modelos.vad.estado === "baixando" || transcricao?.estado === "baixando";
  if (!a.erro && !semChave && !faltaModelo) return null;
  return (
    <section className="o-que-falta" aria-label="O que falta para o Fuseco">
      {a.erro && <p role="alert">{a.erro}</p>}
      {faltaModelo && (
        <div>
          <span>{baixando ? "Baixando a voz e a escuta." : "Para conversar por voz, baixe a voz e a escuta (cerca de 620 MB). Elas funcionam neste computador."}</span>
          {e && <Progresso nome="Voz" m={e.modelos.fala} />}
          {transcricao && <Progresso nome="Escuta" m={transcricao} />}
          {!baixando && (
            <button
              type="button"
              className="botao claro"
              onClick={() => {
                void a.baixar();
                if (transcricao?.estado !== "pronto") baixarTranscricao();
              }}
            >
              Baixar
            </button>
          )}
        </div>
      )}
      {semChave && (
        <div>
          <span>Falta a chave do DeepSeek, a IA do Fuseco. Sem ela, só os comandos prontos funcionam.</span>
          <button type="button" className="botao claro" onClick={onAjustes}>
            Pôr a chave
          </button>
        </div>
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
        aria-label="Mensagem para o Fuseco"
        placeholder="Mensagem para o Fuseco"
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
