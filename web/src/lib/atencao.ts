// RF-19: fila de atenção falada e "Resumo ao voltar".
import { useCallback, useEffect, useRef, useState } from "react";
import type { ProjetoResumo } from "../../../src/tipos";
import { escolherNaFila, filaAtencao, resumoAoVoltar, textoAtencao } from "../../../src/voz/atencao";
import { avisoFalado, falar } from "./avisos";
import { NOME_PROVEDOR } from "./projetos";

const OCIOSO_MS = 20 * 60_000;

/** Com mais de um agente, diz qual: "Financeiro, Codex pede permissão para rodar npm test". */
function textoDoAgente(p: ProjetoResumo) {
  const a = p.agentes.find((x) => x.permissoes.length) ?? p.agentes.find((x) => x.status === "erro");
  if (!a) return textoAtencao(p);
  const nome = p.agentes.length > 1 ? `${p.nome}, ${NOME_PROVEDOR[a.provedor]}` : p.nome;
  // O Antigravity manda um título pronto ("Rodar pnpm lint"), não o nome de uma ferramenta.
  if (!a.permissoes.length) return avisoFalado("erro", p, a.provedor);
  if (a.provedor === "antigravity" && a.permissoes[0]) return `${nome} pede permissão: ${a.permissoes[0].ferramenta}`;
  const permissoes = a.permissoes.map((x) => (x.ferramenta === "shell" ? { ...x, ferramenta: "Bash" } : x)); // "shell" é o comando do Codex
  return textoAtencao({ ...p, nome, permissoes });
}

/** Fala um projeto pendente por vez, por prioridade. O próximo só quando o atual resolver ou com "próximo". */
export function useFilaAtencao(projetos: ProjetoResumo[], voz: boolean) {
  const [atual, setAtual] = useState<string>();
  const pulados = useRef(new Set<string>());
  const inicio = useRef(Date.now());
  const vozRef = useRef(voz);
  vozRef.current = voz;
  const fila = filaAtencao(projetos);
  const chave = fila.map((p) => p.id).join(",");
  const filaRef = useRef(fila);
  filaRef.current = fila;

  const anunciar = useCallback((p: ProjetoResumo | undefined) => {
    setAtual(p?.id);
    // Sem fala no carregamento da página.
    if (p && vozRef.current && Date.now() - inicio.current > 1500) falar(textoDoAgente(p));
  }, []);

  useEffect(() => {
    const ids = new Set(filaRef.current.map((p) => p.id));
    for (const id of pulados.current) if (!ids.has(id)) pulados.current.delete(id);
    if (atual && ids.has(atual)) return;
    anunciar(escolherNaFila(filaRef.current, pulados.current));
  }, [chave, atual, anunciar]);

  const proximo = useCallback(() => {
    const f = filaRef.current;
    if (atual) pulados.current.add(atual);
    let p = escolherNaFila(f, pulados.current);
    if (!p) {
      // Todos pulados: recomeça a volta.
      pulados.current.clear();
      p = f.find((x) => x.id !== atual) ?? f[0];
    }
    anunciar(p);
  }, [atual, anunciar]);

  const posicao = fila.findIndex((p) => p.id === atual) + 1;
  return { atual, posicao, total: fila.length, proximo };
}

/** Após 20 minutos sem mouse, teclado ou foco, ao voltar mostra duas frases do que mudou. */
export function useResumoAoVoltar(projetos: ProjetoResumo[], voz: boolean) {
  const [aviso, setAviso] = useState<ReturnType<typeof resumoAoVoltar>>(null);
  const ref = useRef({ projetos, voz });
  ref.current = { projetos, voz };

  useEffect(() => {
    let ultima = Date.now();
    const marcar = () => {
      if (document.hidden) return;
      const agora = Date.now();
      if (agora - ultima >= OCIOSO_MS) {
        const r = resumoAoVoltar(ref.current.projetos, ultima);
        if (r) {
          setAviso(r);
          if (ref.current.voz) falar(r.texto);
        }
      }
      ultima = agora;
    };
    const eventos = ["pointerdown", "pointermove", "keydown", "wheel"] as const;
    for (const ev of eventos) window.addEventListener(ev, marcar, { passive: true });
    window.addEventListener("focus", marcar);
    document.addEventListener("visibilitychange", marcar);
    return () => {
      for (const ev of eventos) window.removeEventListener(ev, marcar);
      window.removeEventListener("focus", marcar);
      document.removeEventListener("visibilitychange", marcar);
    };
  }, []);

  return { aviso, dispensar: () => setAviso(null) };
}
