import { useEffect, useRef, useState, type ReactNode } from "react";
import type { EstadoModeloVoz } from "../../../src/tipos";
import type { Voz } from "../../../src/jarvis/contratos";
import { Button } from "@/components/ui/button";
import type { Assistente } from "@/lib/assistente";
import { MinhaVoz } from "@/components/MinhaVoz";
import { MessageCircle } from "lucide-react";

// Só vozes masculinas, a pedido do dono; as femininas seguem no motor, fora da lista.
const NOMES_VOZ: Partial<Record<Voz, string>> = {
  "super-3": "Voz 3 (padrão)",
  "super-1": "Voz 1 (mais clara)",
  "super-2": "Voz 2 (grave)",
  "super-4": "Voz 4",
  "super-5": "Voz 5 (a mais grave)",
  "canora-rafael": "Rafael (mais lenta)",
  "miro-high": "Miro (masculina, leve)",
  "faber-medium": "Faber (masculina)",
  "cadu-medium": "Cadu (masculina grave)",
  "jeff-medium": "Jeff (masculina)",
  "edresson-low": "Edresson (masculina, baixa qualidade)",
};

const ROTULO_FASE = { parado: "Microfone desligado", em_espera: "Em espera", ouvindo: "Ouvindo", pensando: "Pensando", falando: "Falando" };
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
      title={dica}
      onClick={onAlternar}
    >
      <span className={`size-2 rounded-full ${a.conversa ? "bg-accent" : a.escuta ? "bg-fg-2" : "border border-fg-3"}`} aria-hidden="true" />
      {rotulo}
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
  const semChave = !!a.estado?.cerebro && !a.estado.temChaveDeepSeek && !a.estado.temChaveFusai;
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
  comPrefs = false,
}: {
  a: Assistente;
  transcricao: EstadoModeloVoz | null;
  baixarTranscricao: () => void;
  cheio?: boolean;
  comPrefs?: boolean; // na Central: já abre nas preferências
}) {
  const [prefs, setPrefs] = useState(comPrefs);
  const [chave, setChave] = useState("");
  const [chaveFusai, setChaveFusai] = useState("");
  const [chaveOuvido, setChaveOuvido] = useState("");
  const [testando, setTestando] = useState(false);
  const [erroPrefs, setErroPrefs] = useState<string | null>(null);
  const lista = useRef<HTMLOListElement>(null);
  const campoChave = useRef<HTMLInputElement>(null);
  const semChaveAgora = !!a.estado?.cerebro && !a.estado.temChaveDeepSeek && !a.estado.temChaveFusai;
  useEffect(() => {
    const l = lista.current;
    if (l) l.scrollTop = l.scrollHeight;
    // Sem chave, o recado de erro leva ao campo da chave.
    if (semChaveAgora && a.falas.at(-1)?.erro) {
      setPrefs(true);
      setTimeout(() => campoChave.current?.focus());
    }
  }, [a.falas.length]); // eslint-disable-line react-hooks/exhaustive-deps

  // Campos de texto salvam ao sair; valor inválido volta ao salvo com o motivo (as regras são as do servidor).
  function salvarAoSair(campo: HTMLInputElement, salvo: string, valido: boolean, motivo: string, salvar: () => void) {
    if (campo.value.trim() === salvo) return setErroPrefs(null);
    if (!valido) {
      campo.value = salvo;
      return setErroPrefs(motivo);
    }
    setErroPrefs(null);
    salvar();
  }

  if (!cheio && !a.aberto && !a.conversa && (a.fase === "parado" || a.fase === "em_espera")) return null;
  const rotulo = a.fase === "em_espera" && a.escuta ? `Diga "${palavraDe(a)}"` : ROTULO_FASE[a.fase];
  const e = a.estado;
  const { semChave, faltaModelo } = pendencias(a, transcricao);
  const baixando = e?.modelos.fala.estado === "baixando" || e?.modelos.vad.estado === "baixando" || transcricao?.estado === "baixando";

  return (
    <section className={`assistente${cheio ? " min-h-0 flex-1 border-t-0 bg-transparent px-5 py-4" : ""}`} aria-label="Fuseco">
      <div className="flex flex-wrap items-center gap-2.5">
        {a.fase === "ouvindo" || a.fase === "falando" ? (
          <span className="wave" aria-hidden="true">
            <i />
            <i />
            <i />
            <i />
          </span>
        ) : null}
        <span className="flex-1 font-medium text-accent" role="status">
          {rotulo}
        </span>
        <Button onClick={a.pararDeFalar} disabled={a.fase !== "falando" && a.fase !== "pensando"}>
          Parar de falar
        </Button>
        <Button onClick={a.novaConversa}>Nova conversa</Button>
        <Button aria-expanded={prefs} onClick={() => setPrefs(!prefs)}>
          Preferências
        </Button>
        {a.escuta ? (
          <button type="button" className="border-0 bg-transparent text-xs underline" onClick={() => a.alternarEscuta(true)}>
            Pausar microfone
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
          <span className="flex-1">A conversa por voz usa modelos locais: voz (~130 MB), detecção de fala (~1 MB) e transcrição (~490 MB).</span>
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
            <p className="m-0 basis-full text-fg-2">O Fuseco e o coordenador usam a API do DeepSeek, cobrada à parte, e não gastam o limite das contas Claude. Comandos conhecidos funcionam sem chave.</p>
          )}
          <input
            ref={campoChave}
            type="password"
            className="campo min-w-0 flex-1"
            aria-label="Chave do DeepSeek"
            placeholder={e?.temChaveDeepSeek ? "Chave do DeepSeek salva. Digite outra para trocar." : "Chave do DeepSeek (sk-...)"}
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
        <form
          className="flex flex-wrap items-center gap-2 text-[13px]"
          aria-label="Transcrição pela internet"
          onSubmit={async (ev) => {
            ev.preventDefault();
            if (!chaveOuvido.trim() || testando) return;
            setTestando(true);
            if (await a.salvarChaveTranscricao(chaveOuvido.trim())) setChaveOuvido("");
            setTestando(false);
          }}
        >
          <p className="m-0 basis-full text-fg-2">
            {e.temChaveTranscricao
              ? `Transcrição pela internet ligada. Só vai o que você diz depois de "${palavraDe(a)}"; em espera, nada sai do computador.`
              : "Para o Fuseco entender como o Claude Code entende, use uma chave da Groq. O plano gratuito basta para uso pessoal."}{" "}
            {!e.temChaveTranscricao && (
              <a className="text-accent underline" href="https://console.groq.com/keys" target="_blank" rel="noreferrer">
                Criar chave
              </a>
            )}
          </p>
          <input
            type="password"
            className="campo min-w-0 flex-1"
            aria-label="Chave da transcrição"
            placeholder={e.temChaveTranscricao ? "Chave da transcrição salva. Digite outra para trocar." : "Chave da Groq (gsk_...) ou da OpenAI (sk-...)"}
            autoComplete="off"
            value={chaveOuvido}
            onChange={(ev) => setChaveOuvido(ev.target.value)}
          />
          <Button type="submit" disabled={!chaveOuvido.trim() || testando}>
            {testando ? "Testando" : "Salvar"}
          </Button>
          {e.temChaveTranscricao && <Button onClick={() => void a.esquecerChaveTranscricao()}>Esquecer</Button>}
        </form>
      )}

      {prefs && e && (
        <details className="text-[13px] text-fg-2">
        <summary className="cursor-pointer">Avançado: chave reserva da Fusai</summary>
        <form
          className="mt-2 flex flex-wrap items-center gap-2"
          aria-label="Chave da Fusai"
          onSubmit={async (ev) => {
            ev.preventDefault();
            if (chaveFusai.trim() && (await a.salvarChaveFusai(chaveFusai.trim()))) setChaveFusai("");
          }}
        >
          <p className="m-0 basis-full text-fg-2">Opcional. Só é usada quando não há chave do DeepSeek.</p>
          <input
            type="password"
            className="campo min-w-0 flex-1"
            aria-label="Chave da Fusai"
            placeholder={e.temChaveFusai ? "Chave salva. Digite outra para trocar." : "Chave da Fusai (fai_live_...)"}
            autoComplete="off"
            value={chaveFusai}
            onChange={(ev) => setChaveFusai(ev.target.value)}
          />
          <Button type="submit" disabled={!chaveFusai.trim()}>
            Salvar
          </Button>
          {e.temChaveFusai && <Button onClick={() => void a.esquecerChaveFusai()}>Esquecer</Button>}
        </form>
        </details>
      )}

      {prefs && e && (
        <div className="flex flex-wrap items-center gap-x-4 gap-y-2 text-[13px]">
          <label className="flex items-center gap-2">
            Voz
            <select
              className="campo py-1"
              value={e.preferencias.voz}
              onChange={(ev) => void a.salvarPreferencias({ voz: ev.target.value as Voz })}
            >
              {(Object.keys(NOMES_VOZ) as Voz[]).map((v) => (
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
          <label className="flex items-center gap-2">
            <input
              type="checkbox"
              checked={e.preferencias.sempreOuvindo}
              onChange={(ev) => void a.salvarPreferencias({ sempreOuvindo: ev.target.checked })}
            />
            Ligar o microfone ao abrir
          </label>
          <label className="flex items-center gap-2">
            Palavra de ativação
            <input
              key={e.preferencias.palavraAtivacao}
              className="campo w-28 py-1"
              defaultValue={e.preferencias.palavraAtivacao}
              maxLength={30}
              onKeyDown={(ev) => ev.key === "Enter" && ev.currentTarget.blur()}
              onBlur={(ev) => {
                const p = ev.target.value.trim();
                salvarAoSair(ev.target, e.preferencias.palavraAtivacao, /^[\p{L}' -]{2,30}$/u.test(p), "A palavra de ativação deve ter de 2 a 30 letras.", () =>
                  void a.salvarPreferencias({ palavraAtivacao: p }),
                );
              }}
            />
          </label>
          <label className="flex items-center gap-2">
            Conversa sem a palavra por
            <input
              type="number"
              className="campo w-16 py-1"
              min={5}
              max={120}
              key={e.preferencias.janelaConversaS}
              defaultValue={e.preferencias.janelaConversaS}
              onKeyDown={(ev) => ev.key === "Enter" && ev.currentTarget.blur()}
              onBlur={(ev) => {
                const s = Number(ev.target.value);
                salvarAoSair(ev.target, String(e.preferencias.janelaConversaS), ev.target.value.trim() !== "" && s >= 5 && s <= 120, "O tempo de conversa deve ficar entre 5 e 120 segundos.", () =>
                  void a.salvarPreferencias({ janelaConversaS: s }),
                );
              }}
            />
            s
          </label>
          <MinhaVoz locutor={e.locutor} />
          {erroPrefs && (
            <p role="alert" className="m-0 basis-full text-[13px] text-err">
              {erroPrefs}
            </p>
          )}
        </div>
      )}

      {cheio && !comPrefs && a.falas.length === 0 && (
        <p className="dica m-0 text-[13px]">Nenhum projeto aberto. Diga "{palavraDe(a)}" ou escreva para o Fuseco abaixo.</p>
      )}
      {a.falas.length > 0 && (
        <ol
          ref={lista}
          aria-label="Conversa com o Fuseco"
          aria-live="polite"
          className={`m-0 flex list-none flex-col gap-1 overflow-y-auto p-0 text-[13px] ${cheio ? "min-h-0 flex-1 text-[14.5px]" : "max-h-48"}`}
        >
          {a.falas.map((f, i) => (
            <li key={i} className={f.erro ? "text-err" : f.de === "voce" ? "text-fg-2" : "text-fg"}>
              <span className="font-medium">{f.de === "voce" ? "Você: " : "Fuseco: "}</span>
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
