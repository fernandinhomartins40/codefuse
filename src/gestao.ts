// Gestão pela interface: criar, editar e remover projetos e contas, navegador de pastas e login da conta.
// Nada aqui escolhe conta: a conta de um projeto é sempre a que o usuário informou.
import { existsSync, mkdirSync, readdirSync, statSync } from "node:fs";
import { dirname, isAbsolute, resolve } from "node:path";
import { chavesOrquestrador, expandirCaminho, gravarConfig, lerConfig, salvarNoAgente, type AgenteProjeto, type Perfil, type Projeto } from "./config.js";
import { abrirLogin, comandoLogin, type ComandoLogin } from "./gestao-login.js";
import { MENSAGEM_RETOMADA, type ProjetoSessoes, type Sessao } from "./sessoes.js";
import { ErroCopia, descartarCopia as descartarNoGit, juntarCopia } from "./worktree.js";
import { apagarChave } from "./chaves.js";
import { NOME_PROVEDOR, PROVEDORES, type Motor, type Provedor } from "./motores/contrato.js";
import type { EventoWs, ListaPastas, NovoAgente, NovoPerfil, NovoProjeto, PerfilResumo, ProjetoResumo } from "./tipos.js";

/** Erro com o status HTTP da resposta; a mensagem vai para a tela como está. arquivos: conflito ao juntar. */
export class ErroGestao extends Error {
  constructor(public status: number, mensagem: string, public arquivos?: string[]) {
    super(mensagem);
  }
}

export type SessaoGestao = Pick<
  ProjetoSessoes,
  "projeto" | "agentes" | "agente" | "adicionar" | "remover" | "ocupado" | "resumo" | "parar" | "removeAllListeners" | "emit"
>;

export interface DepsGestao {
  perfis: Perfil[]; // a mesma lista do servidor, alterada no lugar
  sessoes: Map<string, SessaoGestao>;
  abrirSessao(projeto: Projeto): SessaoGestao; // cria, liga os eventos e põe no mapa
  motor(provedor: Provedor): Motor | undefined;
  logado(perfil: Perfil): boolean | null; // pelo arquivo de login do motor
  resumoPerfis(): PerfilResumo[];
  transmitir(e: EventoWs): void;
  reavaliar(): void;
  persistir?(s: Sessao): void; // estado.json depois de trocar a conta ou descartar a cópia
  abrirLogin?: typeof abrirLogin; // injeção para testes
  apagarChave?: typeof apagarChave; // injeção para testes: sem tocar no cofre real
}

const ehProvedor = (p: unknown): p is Provedor => PROVEDORES.includes(p as Provedor);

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
  function exigirMotor(provedor: unknown): Provedor {
    if (!ehProvedor(provedor)) throw new ErroGestao(400, `IA desconhecida: ${String(provedor ?? "")}. Use ${PROVEDORES.join(", ")}.`);
    if (!d.motor(provedor)) throw new ErroGestao(400, `O ${NOME_PROVEDOR[provedor]} não está disponível nesta versão do Fuseco.`);
    return provedor;
  }
  /** Conta escolhida pelo usuário, do provedor do agente. */
  function contaDoProvedor(id: unknown, provedor: Provedor): Perfil {
    const conta = d.perfis.find((p) => p.id === id);
    const doProvedor = d.perfis.filter((p) => p.provedor === provedor).map((p) => p.id);
    if (!conta) throw new ErroGestao(400, `Conta desconhecida: ${String(id ?? "")}. Contas: ${doProvedor.join(", ") || `nenhuma do ${NOME_PROVEDOR[provedor]}`}.`);
    if (conta.provedor !== provedor) throw new ErroGestao(400, `A conta ${conta.nome} é do ${NOME_PROVEDOR[conta.provedor]}, não do ${NOME_PROVEDOR[provedor]}.`);
    return conta;
  }
  function agenteDe(id: string, provedor?: string): Sessao {
    const s = sessao(id).agente(provedor as Provedor | undefined);
    if (!s) throw new ErroGestao(404, "Agente não encontrado neste projeto.");
    return s;
  }
  function gravarAgentes(s: SessaoGestao): void {
    const lista = lerConfig<Projeto>("projetos.json");
    const salvo = lista.find((p) => p.id === s.projeto.id);
    if (salvo) salvo.agentes = s.projeto.agentes;
    else lista.push(s.projeto);
    gravarConfig("projetos.json", lista);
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
    contaDoProvedor(conta.id, novo.provedor === undefined ? conta.provedor : exigirMotor(novo.provedor));
    exigirMotor(conta.provedor);
    const lista = lerConfig<Projeto>("projetos.json");
    const id = escolherId(novo.id, nome, (x) => d.sessoes.has(x) || lista.some((p) => p.id === x), "um projeto");
    pastaLivre(pasta);
    const prioridade =
      novo.prioridade === undefined ? Math.max(0, ...[...d.sessoes.values()].map((s) => s.projeto.prioridade)) + 1 : exigirPrioridade(novo.prioridade);
    const projeto: Projeto = { id, nome, pasta, prioridade, agentes: [{ provedor: conta.provedor, perfil: conta.id }] };
    gravarConfig("projetos.json", [...lista, projeto]);
    const s = d.abrirSessao(structuredClone(projeto));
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

  /** Liga ou desliga o orquestrador novo e o push automático do projeto; corpo vazio só lê. Vale no próximo plano. */
  function ajustarOrquestrador(id: string, corpo: Record<string, unknown>): ReturnType<typeof chavesOrquestrador> {
    const s = sessao(id);
    const novo: Partial<Projeto> = {};
    for (const campo of ["orquestradorNovo", "pushAutomatico"] as const) {
      if (corpo[campo] === undefined) continue;
      if (typeof corpo[campo] !== "boolean") throw new ErroGestao(400, `${campo} deve ser true ou false.`);
      novo[campo] = corpo[campo];
    }
    if (Object.keys(novo).length) {
      const lista = lerConfig<Projeto>("projetos.json");
      const salvo = lista.find((p) => p.id === id);
      if (salvo) Object.assign(salvo, novo);
      else lista.push({ ...s.projeto, ...novo });
      gravarConfig("projetos.json", lista);
      Object.assign(s.projeto, novo);
      s.emit("mudou");
    }
    return chavesOrquestrador(s.projeto);
  }

  /**
   * Tira do painel. A pasta e a conversa salva ficam: recriar com o mesmo id retoma. As chaves de API do projeto saem
   * do cofre, senão um projeto novo com o mesmo id as herdaria sem aviso.
   */
  function removerProjeto(id: string): void {
    const s = sessao(id);
    if (s.ocupado) throw new ErroGestao(409, "Pare o projeto antes de remover.");
    // Todos os provedores: um agente removido antes também pode ter deixado a chave.
    for (const provedor of PROVEDORES) {
      try {
        (d.apagarChave ?? apagarChave)(id, provedor);
      } catch {
        throw new ErroGestao(500, "Falha no Gerenciador de Credenciais do Windows. O projeto não foi removido.");
      }
    }
    s.removeAllListeners(); // o "mudou" do parar() não pode reenviar o projeto removido
    s.parar(); // cancela a retomada agendada de uma pausa
    d.sessoes.delete(id);
    gravarConfig("projetos.json", lerConfig<Projeto>("projetos.json").filter((p) => p.id !== id));
    avisarTudo();
    d.reavaliar();
  }

  /** Agente novo no projeto: a IA e a conta são as que o usuário escolheu. */
  function adicionarAgente(id: string, novo: NovoAgente): ProjetoResumo {
    const s = sessao(id);
    const provedor = exigirMotor(novo?.provedor);
    if (s.agente(provedor)) throw new ErroGestao(409, `O ${NOME_PROVEDOR[provedor]} já está neste projeto.`);
    const conta = contaDoProvedor(novo.perfil, provedor);
    if (novo.isolar !== undefined && typeof novo.isolar !== "boolean") throw new ErroGestao(400, "isolar deve ser verdadeiro ou falso.");
    const agente: AgenteProjeto = { provedor, perfil: conta.id, ...(novo.isolar === false && { isolar: false }) };
    s.adicionar(agente);
    gravarAgentes(s);
    d.reavaliar();
    return s.resumo();
  }

  function removerAgente(id: string, provedor: string): ProjetoResumo {
    const s = sessao(id);
    const a = agenteDe(id, provedor);
    if (s.agentes.length === 1) throw new ErroGestao(400, "O projeto precisa de pelo menos um agente. Remova o projeto.");
    if (a.ocupado) throw new ErroGestao(409, "Pare o agente antes de remover.");
    s.remover(a.provedor);
    gravarAgentes(s);
    d.reavaliar();
    return s.resumo();
  }

  /** Troca manual de conta (RF-10), só entre contas do mesmo provedor. */
  function trocarConta(id: string, provedor: string | undefined, perfilId: unknown): void {
    const a = agenteDe(id, provedor);
    const conta = d.perfis.find((p) => p.id === perfilId);
    if (!conta) throw new ErroGestao(400, "Perfil desconhecido.");
    if (conta.provedor !== a.provedor) {
      throw new ErroGestao(400, `A conta ${conta.nome} é do ${NOME_PROVEDOR[conta.provedor]}; este agente é do ${NOME_PROVEDOR[a.provedor]}.`);
    }
    if (a.ocupado) throw new ErroGestao(409, "Pare o projeto antes de trocar a conta.");
    a.trocarPerfil(conta);
    salvarNoAgente(id, a.provedor, { perfil: conta.id });
    d.persistir?.(a);
    d.reavaliar();
  }

  /** Botão "Continuar em <conta>" do aviso de limite: a troca manual de sempre, depois "Continue de onde parou". */
  function continuarEm(id: string, provedor: string | undefined, perfilId: unknown): void {
    const a = agenteDe(id, provedor);
    if (a.status !== "pausado_limite") throw new ErroGestao(409, "O agente não está pausado por limite.");
    if (perfilId === a.perfil.id) throw new ErroGestao(400, "Esta já é a conta atual. Espere renovar ou escolha outra.");
    trocarConta(id, provedor, perfilId);
    void a.enviar(MENSAGEM_RETOMADA);
  }

  function copiaDe(id: string, provedor: string): Sessao {
    const a = agenteDe(id, provedor);
    if (!a.copia) throw new ErroGestao(400, "Este agente não tem cópia isolada.");
    if (a.ocupado) throw new ErroGestao(409, "Pare o agente antes.");
    return a;
  }
  const doGit = (e: unknown) => (e instanceof ErroCopia ? new ErroGestao(e.status, e.message, e.arquivos) : e);

  /** git merge do branch da cópia na pasta principal. Conflito: 409 com os arquivos e o merge desfeito. */
  async function juntar(id: string, provedor: string): Promise<{ ok: true; arquivos: string[] }> {
    const a = copiaDe(id, provedor);
    try {
      const { arquivos } = await juntarCopia(a.projeto.pasta, a.copia!, a.provedor);
      a.registrar("sistema", arquivos.length ? `Trabalho juntado na pasta principal: ${arquivos.length} arquivo(s).` : "Nada novo para juntar.");
      return { ok: true, arquivos };
    } catch (e) {
      throw doGit(e);
    }
  }

  /** Remove a cópia isolada e o branch; o agente volta para a pasta do projeto. */
  async function descartarCopia(id: string, provedor: string): Promise<void> {
    const a = copiaDe(id, provedor);
    try {
      await descartarNoGit(a.projeto.pasta, a.copia!, a.projeto.id, a.provedor);
    } catch (e) {
      throw doGit(e);
    }
    a.copia = undefined;
    a.registrar("sistema", "Cópia isolada descartada. O agente volta para a pasta do projeto.");
    d.persistir?.(a);
  }

  /** O seletor do projeto (troca manual, regra 1) mostra o nome: dois iguais no mesmo provedor confundem. */
  function nomeLivre(nome: string, provedor: Provedor, exceto?: string): void {
    const igual = (x: string) => x.toLocaleLowerCase("pt-BR") === nome.toLocaleLowerCase("pt-BR");
    const outra = d.perfis.find((p) => p.id !== exceto && p.provedor === provedor && igual(p.nome));
    if (outra) throw new ErroGestao(409, `Já existe a conta ${outra.nome} do ${NOME_PROVEDOR[provedor]}.`);
  }

  function criarPerfil(novo: NovoPerfil): PerfilResumo {
    const nome = exigirNome(novo?.nome, "da conta");
    const provedor = novo.provedor === undefined ? "claude" : exigirMotor(novo.provedor);
    nomeLivre(nome, provedor);
    const lista = lerConfig<Perfil>("perfis.json");
    const id = escolherId(novo.id, nome, (x) => d.perfis.some((p) => p.id === x) || lista.some((p) => p.id === x), "uma conta");
    let guardada = provedor === "claude" ? `%USERPROFILE%\\.claude-${id}` : d.motor(provedor)!.pastaPadrao(id);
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
    gravarConfig("perfis.json", [...lista, { id, nome, pasta: guardada, provedor }]);
    d.perfis.push({ id, nome, pasta, provedor });
    avisarPerfis();
    return d.resumoPerfis().find((p) => p.id === id)!;
  }

  function editarPerfil(id: string, mudanca: { nome?: unknown; padrao?: unknown }): PerfilResumo {
    const p = perfil(id);
    if (mudanca?.padrao === true) {
      // Conta de projetos novos desta IA: escolha do dono, uma por provedor. Não mexe em projeto que já existe.
      const marcar = (l: Perfil[]) => {
        for (const x of l) if (x.provedor === p.provedor) x.padrao = x.id === id || undefined;
        return l;
      };
      gravarConfig("perfis.json", marcar(lerConfig<Perfil>("perfis.json")));
      marcar(d.perfis);
      avisarPerfis();
      return d.resumoPerfis().find((x) => x.id === id)!;
    }
    const nome = exigirNome(mudanca?.nome, "da conta");
    nomeLivre(nome, p.provedor, id);
    const lista = lerConfig<Perfil>("perfis.json");
    for (const x of lista) if (x.id === id) x.nome = nome;
    gravarConfig("perfis.json", lista);
    p.nome = nome; // as sessões guardam o mesmo objeto
    avisarPerfis();
    return d.resumoPerfis().find((x) => x.id === id)!;
  }

  function removerPerfil(id: string): void {
    perfil(id);
    const usando = [...d.sessoes.values()].filter((s) => s.agentes.some((a) => a.perfil.id === id || a.agente.perfil === id));
    if (usando.length) throw new ErroGestao(409, `A conta está em uso por ${usando.map((s) => s.projeto.nome).join(", ")}. Troque a conta desses projetos antes.`);
    cancelarLogin(id);
    gravarConfig("perfis.json", lerConfig<Perfil>("perfis.json").filter((p) => p.id !== id));
    d.perfis.splice(d.perfis.findIndex((p) => p.id === id), 1);
    avisarPerfis();
  }

  /** Abre a janela de login da conta. Com simular, só devolve o comando (testes e diagnóstico). */
  function login(id: string, simular = false): { exe: string; comando: Omit<ComandoLogin, "env"> } {
    const p = perfil(id);
    const motor = d.motor(p.provedor);
    if (!motor) throw new ErroGestao(400, `O ${NOME_PROVEDOR[p.provedor]} não está disponível nesta versão do Fuseco.`);
    let doMotor;
    try {
      doMotor = motor.comandoLogin(p);
    } catch (e) {
      throw new ErroGestao(500, (e as Error).message);
    }
    const c = comandoLogin(p, doMotor);
    if (!simular) {
      cancelarLogin(id);
      const cancelar = (d.abrirLogin ?? abrirLogin)(
        p,
        c,
        avisarPerfis,
        () => {
          if (logins.get(id) !== cancelar) return; // cancelado ou reaberto: não é o fim deste login
          logins.delete(id);
          d.transmitir({ tipo: "login", perfil: id, fim: true });
        },
        () => d.logado(p),
      );
      logins.set(id, cancelar);
    }
    return { exe: doMotor.exe, comando: { arquivo: c.arquivo, linha: c.linha, script: c.script } };
  }

  function cancelarLogin(id: string): boolean {
    const cancelar = logins.get(id);
    logins.delete(id);
    cancelar?.();
    return cancelar !== undefined;
  }

  return {
    criarProjeto,
    editarProjeto,
    ajustarOrquestrador,
    removerProjeto,
    adicionarAgente,
    removerAgente,
    trocarConta,
    continuarEm,
    juntar,
    descartarCopia,
    criarPerfil,
    editarPerfil,
    removerPerfil,
    login,
    cancelarLogin,
    listarPastas,
    transmitir: d.transmitir, // para as rotas que avisam pelo /ws sem passar pela gestão (plano)
  };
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
