// O que o assistente de voz vê e faz no painel, ligado às sessões reais. Nada aqui troca ou escolhe conta.
import type { ProjetoSessoes } from "../sessoes.js";
import type { PerfilResumo } from "../tipos.js";
import type { FerramentasPainel } from "./contratos.js";
import type { Coordenador } from "../coordenador.js";
import { ErroGestao, gestaoDoServidor, type Gestao } from "../gestao.js";
import { NOME_PROVEDOR, type Provedor } from "../motores/contrato.js";

export type SessaoFerramentas = Pick<ProjetoSessoes, "projeto" | "ocupado" | "resumo" | "enviar" | "responderPermissao" | "parar" | "agente">;

export function criarFerramentas(d: {
  sessoes: Map<string, SessaoFerramentas>;
  perfis: () => PerfilResumo[];
  liberar: (projetoId: string, provedor?: Provedor) => void; // "Rodar mesmo assim"; lança se o projeto não está em espera
  coordenador?: Pick<Coordenador, "receber" | "estadoPlano">;
  gestao?: () => Pick<Gestao, "criarProjeto" | "adicionarAgente"> | undefined; // padrão: a mesma gestão das rotas do servidor
}): FerramentasPainel {
  // Os erros voltam ao cérebro como resultado da ferramenta, para ele explicar em vez de inventar.
  const sessao = (id: string) => {
    const s = d.sessoes.get(id);
    if (!s) throw new Error(`Projeto desconhecido: ${id}.`);
    return s;
  };
  const nomes = (s: SessaoFerramentas) => s.projeto.agentes.map((a) => NOME_PROVEDOR[a.provedor]).join(", ");
  /** Agente pedido tem de estar no projeto. Sem agente: o principal, ou erro quando há mais de um (o assistente pergunta). */
  const agenteDe = (s: SessaoFerramentas, agente: Provedor | undefined, exigir: boolean): Provedor | undefined => {
    if (agente) {
      if (!s.projeto.agentes.some((a) => a.provedor === agente)) {
        throw new Error(`${s.projeto.nome} não tem o ${NOME_PROVEDOR[agente] ?? agente}. Agentes: ${nomes(s)}.`);
      }
      return agente;
    }
    if (exigir && s.projeto.agentes.length > 1) throw new Error(`${s.projeto.nome} tem mais de um agente (${nomes(s)}). Pergunte qual.`);
    return undefined;
  };
  const comGestao = <T>(acao: (g: Pick<Gestao, "criarProjeto" | "adicionarAgente">) => T): T | { erro: string } => {
    const g = (d.gestao ?? gestaoDoServidor)();
    if (!g) return { erro: "A gestão de projetos não está disponível agora." };
    try {
      return acao(g);
    } catch (e) {
      if (e instanceof ErroGestao) return { erro: e.message };
      throw e;
    }
  };
  return {
    projetos: () => [...d.sessoes.values()].map((s) => s.resumo()),
    perfis: d.perfis,
    enviarMensagem(projetoId, texto, agente) {
      if (!texto.trim()) throw new Error("Mensagem vazia.");
      const s = sessao(projetoId);
      void s.enviar(texto.trim(), agenteDe(s, agente, true));
    },
    responderPermissao(projetoId, permissaoId, permitir) {
      if (!sessao(projetoId).responderPermissao(permissaoId, permitir)) throw new Error("Pedido de permissão não encontrado.");
    },
    ...(d.coordenador && {
      pedirAoCoordenador(projetoId: string, texto: string) {
        sessao(projetoId);
        d.coordenador!.receber(projetoId, texto.trim()).catch((e: Error) => console.error(`[fuseco] coordenador: ${e.message}`));
      },
      plano: (projetoId: string) => d.coordenador!.estadoPlano(projetoId),
    }),
    parar(projetoId, agente) {
      const s = sessao(projetoId);
      const a = agenteDe(s, agente, false);
      if (a ? s.agente(a)?.ocupado : s.ocupado) s.parar(a);
    },
    liberar(projetoId, agente) {
      d.liberar(projetoId, agenteDe(sessao(projetoId), agente, false));
    },
    criarProjeto: (novo) => comGestao((g) => g.criarProjeto(novo)),
    adicionarAgente: (projetoId, agente, conta) => comGestao((g) => g.adicionarAgente(projetoId, { provedor: agente, perfil: conta })),
  };
}
