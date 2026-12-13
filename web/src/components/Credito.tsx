import { useState } from "react";
import { ExternalLink } from "lucide-react";
import type { CreditoIa } from "../../../src/tipos";

export const dinheiro = (v: number, moeda = "USD") => {
  const casas = v > 0 && v < 0.01 ? 4 : 2; // um dia de conversa custa frações de centavo
  return `${moeda === "CNY" ? "¥" : "US$"} ${v.toLocaleString("pt-BR", { minimumFractionDigits: casas, maximumFractionDigits: casas })}`;
};

/** Crédito do DeepSeek no topo: o saldo à vista; ao tocar, quanto o Fuseco gastou e onde pôr mais. */
export function Credito({ credito: c, conectado, onAtualizar }: { credito?: CreditoIa; conectado: boolean; onAtualizar: () => void }) {
  const [aberto, setAberto] = useState(false);
  const temSaldo = c?.saldo !== undefined;
  return (
    <div className="credito">
      <button
        type="button"
        className={`gasto vidro${c?.pouco ? " pouco" : ""}`}
        aria-expanded={aberto}
        title="Crédito do DeepSeek, a IA do Fuseco"
        onClick={() => {
          if (!aberto) onAtualizar();
          setAberto(!aberto);
        }}
      >
        <span className={`ponto${conectado ? "" : " fora"}`} aria-hidden="true" />
        {!conectado ? (
          "Sem conexão"
        ) : temSaldo ? (
          <>
            <span className="so-pc">{c.pouco ? "Crédito acabando" : "Crédito"}</span> <b>{dinheiro(c.saldo!, c.moeda)}</b>
          </>
        ) : (
          <>
            IA hoje <b>{c?.chamadasHoje ?? 0}</b>
          </>
        )}
      </button>
      {aberto && <div className="fixed inset-0 z-30" aria-hidden="true" onClick={() => setAberto(false)} />}
      {aberto && c && (
        <div className="menu-topo painel-credito" role="dialog" aria-label="Crédito do DeepSeek" onKeyDown={(e) => e.key === "Escape" && (e.stopPropagation(), setAberto(false))}>
          <span>Crédito no DeepSeek</span>
          <strong>{temSaldo ? dinheiro(c.saldo!, c.moeda) : "Sem dado"}</strong>
          {c.pouco && <p className="alerta">Está acabando. Sem crédito, o Fuseco só entende os comandos prontos.</p>}
          <dl>
            <dt>Gasto hoje</dt>
            <dd>{dinheiro(c.hoje)}</dd>
            <dt>Últimos 30 dias</dt>
            <dd>{dinheiro(c.mes)}</dd>
            <dt>Pedidos à IA hoje</dt>
            <dd>{c.chamadasHoje}</dd>
          </dl>
          <a className="botao claro" href="https://platform.deepseek.com/top_up" target="_blank" rel="noreferrer" autoFocus>
            Colocar crédito <ExternalLink size={15} aria-hidden="true" />
          </a>
          <p>O gasto é calculado pelos tokens e conta a partir desta versão. Claude, Codex e Antigravity usam as suas assinaturas, fora daqui.</p>
        </div>
      )}
    </div>
  );
}
