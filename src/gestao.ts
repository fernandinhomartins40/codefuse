// Gestão pela interface: criar, editar e remover projetos e contas, navegador de pastas e login da conta.
// Nada aqui escolhe conta: a conta de um projeto é sempre a que o usuário informou.
import { existsSync, mkdirSync, readdirSync, statSync } from "node:fs";
import { dirname, isAbsolute, resolve } from "node:path";
import { expandirCaminho, gravarConfig, lerConfig, type Perfil, type Projeto } from "./config.js";
import { abrirLogin, acharClaude, comandoLogin, type ComandoLogin } from "./gestao-login.js";
import type { Sessao } from "./sessoes.js";
import type { EventoWs, ListaPastas, NovoPerfil, NovoProjeto, PerfilResumo, ProjetoResumo } from "./tipos.js";

/** Erro com o status HTTP da resposta; a mensagem vai para a tela como está. */
export class ErroGestao extends Error {
  constructor(public status: number, mensagem: string) {
    super(mensagem);
  }
}

export type SessaoGestao = Pick<Sessao, "projeto" | "perfil" | "ocupado" | "resumo" | "parar" | "removeAllListeners" | "emit">;

export interface DepsGestao {
  perfis: Perfil[]; // a mesma lista do servidor, alterada no lugar
  sessoes: Map<string, SessaoGestao>;
  abrirSessao(projeto: Projeto, perfil: Perfil): SessaoGestao; // cria, liga os eventos e põe no mapa
  resumoPerfis(): PerfilResumo[];
  transmitir(e: EventoWs): void;
  reavaliar(): void;
  abrirLogin?: typeof abrirLogin; // injeção para testes
}

const ID_VALIDO = /^[a-z0-9][a-z0-9-]{0,39}$/;

/** "Loja Virtual" -> "loja-virtual". */
export function gerarId(nome: string): string {
  return (
    nome
      .normalize("NFD")
      .replace(/[\u0300-\u036f]/g, "")
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 40) || "item"
  );
}

function escolherId(pedido: unknown, nome: string, existe: (id: string) => boolean, oQue: string): string {
  if (pedido !== undefined) {
    if (typeof pedido !== "string" || !ID_VALIDO.test(pedido)) throw new ErroGestao(400, "Id inválido. Use letras minúsculas, números e hífen.");
    if (existe(pedido)) throw new ErroGestao(409, `Já existe ${oQue} com o id ${pedido}.`);
    return pedido;
  }
  const base = gerarId(nome);
  let id = base;
  for (let n = 2; existe(id); n++) id = `${base}-${n}`;
  return id;
}

function exigirNome(nome: unknown, oQue: string): string {
  if (typeof nome !== "string" || !nome.trim()) throw new ErroGestao(400, `Informe o nome ${oQue}.`);
  if (nome.trim().length > 60) throw new ErroGestao(400, "Nome longo demais. Use até 60 letras.");
  return nome.trim();
}

const mesmoCaminho = (a: string, b: string) => resolve(a).toLowerCase() === resolve(b).toLowerCase();

function exigirPasta(pasta: unknown): string {
  if (typeof pasta !== "string" || !pasta.trim()) throw new ErroGestao(400, "Informe a pasta do projeto.");
  const caminho = expandirCaminho(pasta.trim());
  if (!isAbsolute(caminho)) throw new ErroGestao(400, "Use o caminho completo da pasta, como C:\\dev\\loja.");
  if (!existsSync(caminho) || !statSync(caminho).isDirectory()) throw new ErroGestao(400, `A pasta não existe: ${caminho}.`);
  return resolve(caminho);
}

function exigirPrioridade(p: unknown): number {
  if (typeof p !== "number" || !Number.isInteger(p) || p < 1) throw new ErroGestao(400, "A prioridade deve ser um número inteiro a partir de 1.");
  return p;
}

// shortcut: o Node não expõe o atributo oculto/sistema do Windows; filtramos por nome e pulamos junções. Trocar por atributos se aparecer pasta estranha.
const PASTAS_DE_SISTEMA = new Set(["system volume information", "recovery", "config.msi", "perflogs", "msocache", "node_modules"]);

/** Subpastas de um caminho absoluto, sem arquivos e sem pastas ocultas ou de sistema. Vazio: unidades do Windows. */
export function listarPastas(caminho = ""): ListaPastas {
  if (!caminho.trim()) {
    const unidades = process.platform === "win32" ? [..."CDEFGHIJKLMNOPQRSTUVWXYZ"].map((l) => `${l}:\\`).filter((u) => existsSync(u)) : ["/"];
    return { caminho: "", pastas: [], unidades };
  }
  let bruto = expandirCaminho(caminho.trim());
  if (/^[a-z]:$/i.test(bruto)) bruto += "\\"; // "C:" sozinho é relativo à pasta atual da unidade
  if (!isAbsolute(bruto)) throw new ErroGestao(400, "Use um caminho completo, como C:\\dev.");
  const atual = resolve(bruto);
  let itens;
  try {
    itens = readdirSync(atual, { withFileTypes: true });
  } catch (e) {
    const codigo = (e as NodeJS.ErrnoException).code;
    if (codigo === "ENOENT" || codigo === "ENOTDIR") throw new ErroGestao(404, `A pasta não existe: ${atual}.`);
    throw new ErroGestao(403, `Sem acesso à pasta ${atual}.`);
  }
  const pastas = itens
    .filter((d) => d.isDirectory() && !/^[.$~]/.test(d.name) && !PASTAS_DE_SISTEMA.has(d.name.toLowerCase()))
    .map((d) => d.name)
    .sort((a, b) => a.localeCompare(b, "pt-BR", { sensitivity: "base" }));
  const acima = dirname(atual);
  return { caminho: atual, pai: acima === atual ? (process.platform === "win32" ? "" : undefined) : acima, pastas };
}

export function criarGestao(d: DepsGestao) {
  const logins = new Map<string, () => void>(); // perfilId -> cancelar
  const avisarPerfis = () => d.transmitir({ tipo: "perfis", perfis: d.resumoPerfis() });
  const avisarTudo = () => d.transmitir({ tipo: "estado", perfis: d.resumoPerfis(), projetos: [...d.sessoes.values()].map((s) => s.resumo()) });

  function sessao(id: string): SessaoGestao {
    const s = d.sessoes.get(id);
    if (!s) throw new ErroGestao(404, "Projeto não encontrado.");
    return s;
  }
  function perfil(id: string): Perfil {
    const p = d.perfis.find((x) => x.id === id);
    if (!p) throw new ErroGestao(404, "Conta não encontrada.");
    return p;
  }
  function pastaLivre(pasta: string, exceto?: string): void {
    const outro = [...d.sessoes.values()].find((s) => s.projeto.id !== exceto && mesmoCaminho(s.projeto.pasta, pasta));
    if (outro) throw new ErroGestao(409, `Essa pasta já é o projeto ${outro.projeto.nome}.`);
  }

  function criarProjeto(novo: NovoProjeto): ProjetoResumo {
    const nome = exigirNome(novo?.nome, "do projeto");
    const pasta = exigirPasta(novo.pasta);
    if (d.perfis.length === 0) throw new ErroGestao(400, "Cadastre uma conta antes de criar o projeto.");
    const conta = d.perfis.find((p) => p.id === novo.perfil);
    if (!conta) throw new ErroGestao(400, `Conta desconhecida: ${String(novo.perfil ?? "")}. Contas: ${d.perfis.map((p) => p.id).join(", ")}.`);
    const lista = lerConfig<Projeto>("projetos.json");
    const id = escolherId(novo.id, nome, (x) => d.sessoes.has(x) || lista.some((p) => p.id === x), "um projeto");
    pastaLivre(pasta);
    const prioridade =
      novo.prioridade === undefined ? Math.max(0, ...[...d.sessoes.values()].map((s) => s.projeto.prioridade)) + 1 : exigirPrioridade(novo.prioridade);
    const projeto: Projeto = { id, nome, pasta, perfil: conta.id, prioridade };
    gravarConfig("projetos.json", [...lista, projeto]);
    const s = d.abrirSessao({ ...projeto }, conta);
    d.transmitir({ tipo: "projeto", projeto: s.resumo() });
    d.reavaliar();
    return s.resumo();
  }

  /** Nome, pasta e prioridade. A conta só muda pelo seletor do projeto (POST /perfil). */
  function editarProjeto(id: string, mudanca: Partial<NovoProjeto>): ProjetoResumo {
    const s = sessao(id);
    if (mudanca?.perfil !== undefined) throw new ErroGestao(400, "Troque a conta pelo seletor do projeto.");
    if (mudanca.id !== undefined) throw new ErroGestao(400, "O id do projeto não muda.");
    if (s.ocupado) throw new ErroGestao(409, "Pare o projeto antes de editar.");
    const novo: Partial<Projeto> = {};
    if (mudanca.nome !== undefined) novo.nome = exigirNome(mudanca.nome, "do projeto");
    if (mudanca.pasta !== undefined) {
      novo.pasta = exigirPasta(mudanca.pasta);
      pastaLivre(novo.pasta, id);
    }
    if (mudanca.prioridade !== undefined) novo.prioridade = exigirPrioridade(mudanca.prioridade);
    const lista = lerConfig<Projeto>("projetos.json");
    const salvo = lista.find((p) => p.id === id);
    if (salvo) Object.assign(salvo, novo);
    else lista.push({ ...s.projeto, ...novo });
    gravarConfig("projetos.json", lista);
    Object.assign(s.projeto, novo);
    s.emit("mudou");
    d.reavaliar();
    return s.resumo();
  }

  /** Tira do painel. A pasta, a conversa salva e a chave de API ficam: recriar com o mesmo id retoma. */
  function removerProjeto(id: string): void {
    const s = sessao(id);
    if (s.ocupado) throw new ErroGestao(409, "Pare o projeto antes de remover.");
    s.removeAllListeners(); // o "mudou" do parar() não pode reenviar o projeto removido
    s.parar(); // cancela a retomada agendada de uma pausa
    d.sessoes.delete(id);
    gravarConfig("projetos.json", lerConfig<Projeto>("projetos.json").filter((p) => p.id !== id));
    avisarTudo();
    d.reavaliar();
  }

  function criarPerfil(novo: NovoPerfil): PerfilResumo {
    const nome = exigirNome(novo?.nome, "da conta");
    const lista = lerConfig<Perfil>("perfis.json");
    const id = escolherId(novo.id, nome, (x) => d.perfis.some((p) => p.id === x) || lista.some((p) => p.id === x), "uma conta");
    let guardada = `%USERPROFILE%\\.claude-${id}`;
    if (novo.pasta !== undefined) {
      if (typeof novo.pasta !== "string" || !isAbsolute(expandirCaminho(novo.pasta.trim()))) throw new ErroGestao(400, "Use o caminho completo da pasta da conta.");
      guardada = novo.pasta.trim();
    }
    const pasta = resolve(expandirCaminho(guardada));
    const outra = d.perfis.find((p) => mesmoCaminho(p.pasta, pasta));
    if (outra) throw new ErroGestao(409, `Essa pasta já é da conta ${outra.nome}.`);
    try {
      mkdirSync(pasta, { recursive: true });
    } catch {
      throw new ErroGestao(400, `Não deu para criar a pasta ${pasta}.`);
    }
    gravarConfig("perfis.json", [...lista, { id, nome, pasta: guardada }]);
    d.perfis.push({ id, nome, pasta });
    avisarPerfis();
    return d.resumoPerfis().find((p) => p.id === id)!;
  }

  function editarPerfil(id: string, mudanca: { nome?: unknown }): PerfilResumo {
    const p = perfil(id);
    const nome = exigirNome(mudanca?.nome, "da conta");
    const lista = lerConfig<Perfil>("perfis.json");
    for (const x of lista) if (x.id === id) x.nome = nome;
    gravarConfig("perfis.json", lista);
    p.nome = nome; // as sessões guardam o mesmo objeto
    avisarPerfis();
    return d.resumoPerfis().find((x) => x.id === id)!;
  }

  function removerPerfil(id: string): void {
    perfil(id);
    const usando = [...d.sessoes.values()].filter((s) => s.perfil.id === id || s.projeto.perfil === id);
    if (usando.length) throw new ErroGestao(409, `A conta está em uso por ${usando.map((s) => s.projeto.nome).join(", ")}. Troque a conta desses projetos antes.`);
    cancelarLogin(id);
    gravarConfig("perfis.json", lerConfig<Perfil>("perfis.json").filter((p) => p.id !== id));
    d.perfis.splice(d.perfis.findIndex((p) => p.id === id), 1);
    avisarPerfis();
  }

  /** Abre a janela de login da conta. Com simular, só devolve o comando (testes e diagnóstico). */
  function login(id: string, simular = false): { exe: string; comando: Omit<ComandoLogin, "env"> } {
    const p = perfil(id);
    const exe = acharClaude();
    if (!exe) throw new ErroGestao(500, "Claude Code não encontrado. Reinstale o codefuse.");
    const c = comandoLogin(p, exe);
    if (!simular) {
      cancelarLogin(id);
      const cancelar = (d.abrirLogin ?? abrirLogin)(p, c, avisarPerfis, () => {
        if (logins.get(id) === cancelar) logins.delete(id);
      });
      logins.set(id, cancelar);
    }
    return { exe, comando: { arquivo: c.arquivo, linha: c.linha, script: c.script } };
  }

  function cancelarLogin(id: string): boolean {
    const cancelar = logins.get(id);
    logins.delete(id);
    cancelar?.();
    return cancelar !== undefined;
  }

  return { criarProjeto, editarProjeto, removerProjeto, criarPerfil, editarPerfil, removerPerfil, login, cancelarLogin, listarPastas };
}

export type Gestao = ReturnType<typeof criarGestao>;

let doServidor: Gestao | undefined;
/** O servidor registra a sua gestão; o assistente, montado sem saber dela, usa a mesma. */
export function registrarGestao(g: Gestao): void {
  doServidor = g;
}
export function gestaoDoServidor(): Gestao | undefined {
  return doServidor;
}
