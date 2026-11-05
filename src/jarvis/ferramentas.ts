// O que o assistente de voz vê e faz no painel, ligado às sessões reais. Nada aqui troca ou escolhe conta.
import type { Sessao } from "../sessoes.js";
import type { PerfilResumo } from "../tipos.js";
import type { FerramentasPainel } from "./contratos.js";
import { ErroGestao, gestaoDoServidor, type Gestao } from "../gestao.js";

export type SessaoFerramentas = Pick<Sessao, "projeto" | "ocupado" | "resumo" | "enviar" | "responderPermissao" | "parar">;

export function criarFerramentas(d: {
  sessoes: Map<string, SessaoFerramentas>;
  perfis: () => PerfilResumo[];
  liberar: (projetoId: string) => void; // "Rodar mesmo assim"; lança se o projeto não está em espera
  gestao?: () => Pick<Gestao, "criarProjeto"> | undefined; // padrão: a mesma gestão das rotas do servidor
}): FerramentasPainel {
  // Os erros voltam ao cérebro como resultado da ferramenta, para ele explicar em vez de inventar.
  const sessao = (id: string) => {
    const s = d.sessoes.get(id);
    if (!s) throw new Error(`Projeto desconhecido: ${id}.`);
    return s;
  };
  return {
    projetos: () => [...d.sessoes.values()].map((s) => s.resumo()),
    perfis: d.perfis,
    enviarMensagem(projetoId, texto) {
      if (!texto.trim()) throw new Error("Mensagem vazia.");
      void sessao(projetoId).enviar(texto.trim());
    },
    responderPermissao(projetoId, permissaoId, permitir) {
      if (!sessao(projetoId).responderPermissao(permissaoId, permitir)) throw new Error("Pedido de permissão não encontrado.");
    },
    parar(projetoId) {
      const s = sessao(projetoId);
      if (s.ocupado) s.parar();
    },
    liberar(projetoId) {
      sessao(projetoId);
      d.liberar(projetoId);
    },
    criarProjeto(novo) {
      const g = (d.gestao ?? gestaoDoServidor)();
      if (!g) return { erro: "A gestão de projetos não está disponível agora." };
      try {
        return g.criarProjeto(novo);
      } catch (e) {
        if (e instanceof ErroGestao) return { erro: e.message };
        throw e;
      }
    },
  };
}
