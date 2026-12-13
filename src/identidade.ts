// Qual conta está em cada pasta: e-mail e plano, para o dono saber quem está logado.
// Vem do próprio programa da IA (claude auth status, codex account/read); nunca do arquivo de credencial.
// O e-mail fica só em memória e vai para a tela; nunca para log nem para arquivo.
import type { Perfil } from "./config.js";

export interface Identidade {
  email?: string;
  plano?: string; // como a IA diz ("pro", "max", "plus"); a tela põe a inicial em maiúscula
  semLogin?: true; // o arquivo de login existe, mas a própria IA diz que não há login (sessão vencida ou revogada)
}

export type BuscarIdentidade = (perfil: Perfil) => Promise<Identidade | null | undefined>;

const chave = (p: Perfil) => `${p.id}|${p.pasta}`; // pasta nova = conta possivelmente outra

/**
 * Cache em memória por conta. atualizar(perfil) busca de novo (ao entrar na conta); atualizarTodos a cada poucos minutos.
 * Conta sem login (logado false) sai do cache sem rodar nada. aoMudar só quando algo mudou.
 */
export function criarIdentidades(d: { buscar: BuscarIdentidade; logado: (p: Perfil) => boolean | null; aoMudar: () => void }) {
  const cache = new Map<string, Identidade>();
  const rodando = new Map<string, Promise<void>>();

  function guardar(p: Perfil, i: Identidade | null | undefined): void {
    const k = chave(p);
    const novo: Identidade | undefined = i?.semLogin ? { semLogin: true } : i && (i.email || i.plano) ? { email: i.email || undefined, plano: i.plano || undefined } : undefined;
    const antes = cache.get(k);
    if (antes?.email === novo?.email && antes?.plano === novo?.plano && antes?.semLogin === novo?.semLogin) return;
    if (novo) cache.set(k, novo);
    else cache.delete(k);
    d.aoMudar();
  }

  function atualizar(p: Perfil): Promise<void> {
    if (d.logado(p) === false) return Promise.resolve(guardar(p, undefined));
    const k = chave(p);
    const ja = rodando.get(k);
    if (ja) return ja;
    const r = d
      .buscar(p)
      .then((i) => guardar(p, i), () => {}) // falha passageira (timeout, rede): mantém o que já sabia
      .finally(() => rodando.delete(k));
    rodando.set(k, r);
    return r;
  }

  return {
    de: (p: Perfil): Identidade | undefined => cache.get(chave(p)),
    atualizar,
    atualizarTodos: (perfis: Perfil[]) => Promise.all(perfis.map(atualizar)).then(() => {}),
  };
}
