// Rotas da gestão e dos projetos. Cada rota de projeto vale para o agente principal (/api/projetos/:id/...) e para
// um agente específico (/api/projetos/:id/agentes/:provedor/...). Nada aqui troca ou escolhe conta sozinho.
import type { Memoria } from "./memoria.js";
import type express from "express";
import { chavesOrquestrador, salvarNoAgente } from "./config.js";
import { apagarChave, chaveValida, FORMATO_CHAVE, gravarChave } from "./chaves.js";
import { ErroGestao, type Gestao } from "./gestao.js";
import { apagarPlano, apagarTarefa, criarTarefa, editarTarefa, ErroPlano, listarTarefas, ondeParei } from "./plano.js";
import type { ProjetoSessoes, Sessao } from "./sessoes.js";
import type { Coordenador } from "./coordenador.js";
import { economia, gastoDoProjeto } from "./orquestra/economia.js";
import { PROVEDORES, type Provedor } from "./motores/contrato.js";
import { criarMapa } from "./orquestra/mapa.js";
import type { Mapa } from "./orquestra/contratos.js";

export interface DepsRotas {
  gestao: Gestao;
  sessoes: Map<string, ProjetoSessoes>;
  persistir(s: Sessao): void;
  reavaliar(): void;
  liberar(projetoId: string, provedor?: Provedor): void; // lança se não está em espera
  cofre?: { gravar: typeof gravarChave; apagar: typeof apagarChave }; // injeção para testes
  memoria?: Memoria;
  coordenador?: Coordenador; // sem ele, mensagem sem menção vai direto para a IA principal
  mapa?: Mapa; // injeção para testes; padrão: Claude do projeto, só leitura
}

const texto = (v: unknown) => (typeof v === "string" ? v : "");
/** A mesma rota nas duas formas: agente principal e agente pelo provedor. */
const nasDuas = (fim: string) => [`/api/projetos/:id/${fim}`, `/api/projetos/:id/agentes/:provedor/${fim}`];

/** Rota da gestão: ErroGestao vira { erro, arquivos? } com o status dele. Aceita ação assíncrona. */
function gerir(acao: (req: express.Request) => unknown) {
  return async (req: express.Request, res: express.Response) => {
    try {
      res.json((await acao(req)) ?? { ok: true });
    } catch (e) {
      if (e instanceof ErroGestao) return void res.status(e.status).json({ erro: e.message, ...(e.arquivos && { arquivos: e.arquivos }) });
      if (e instanceof ErroPlano) return void res.status(e.status).json({ erro: e.message });
      throw e;
    }
  };
}

export function registrarRotas(app: express.Express, d: DepsRotas): void {
  const { gestao } = d;
  const cofre = d.cofre ?? { gravar: gravarChave, apagar: apagarChave };

  app.post("/api/projetos", gerir((req) => gestao.criarProjeto(req.body ?? {})));
  app.patch("/api/projetos/:id", gerir((req) => gestao.editarProjeto(texto(req.params.id), req.body ?? {})));
  app.delete(
    "/api/projetos/:id",
    gerir(async (req) => {
      const r = await gestao.removerProjeto(texto(req.params.id));
      apagarPlano(texto(req.params.id));
      d.coordenador?.esquecer(texto(req.params.id));
      return r;
    }),
  );
  app.post("/api/projetos/:id/orquestrador", gerir((req) => gestao.ajustarOrquestrador(texto(req.params.id), req.body ?? {})));
  app.post("/api/projetos/:id/agentes", gerir((req) => gestao.adicionarAgente(texto(req.params.id), req.body ?? {})));
  app.delete("/api/projetos/:id/agentes/:provedor", gerir((req) => gestao.removerAgente(texto(req.params.id), texto(req.params.provedor))));
  app.post("/api/projetos/:id/agentes/:provedor/juntar", gerir((req) => gestao.juntar(texto(req.params.id), texto(req.params.provedor))));
  app.post(
    "/api/projetos/:id/agentes/:provedor/descartar-copia",
    gerir((req) => gestao.descartarCopia(texto(req.params.id), texto(req.params.provedor))),
  );
  app.get("/api/pastas", gerir((req) => gestao.listarPastas(texto(req.query.caminho))));
  app.post("/api/perfis", gerir((req) => gestao.criarPerfil(req.body ?? {})));
  app.patch("/api/perfis/:id", gerir((req) => gestao.editarPerfil(texto(req.params.id), req.body ?? {})));
  app.delete("/api/perfis/:id", gerir((req) => gestao.removerPerfil(texto(req.params.id))));
  // ?simular=1 devolve o comando sem abrir a janela (teste e diagnóstico).
  app.post("/api/perfis/:id/login", gerir((req) => gestao.login(texto(req.params.id), req.query.simular === "1")));
  app.post("/api/perfis/:id/login/cancelar", gerir((req) => ({ ok: true, cancelado: gestao.cancelarLogin(texto(req.params.id)) })));

  /** Agente da rota: o do :provedor ou o principal. Responde 404 e devolve undefined se não existe. */
  function obterAgente(req: express.Request, res: express.Response): Sessao | undefined {
    const p = d.sessoes.get(texto(req.params.id));
    if (!p) return void res.status(404).json({ erro: "Projeto não encontrado." });
    const provedor = req.params.provedor as Provedor | undefined;
    if (provedor !== undefined && !PROVEDORES.includes(provedor)) return void res.status(404).json({ erro: "Agente não encontrado neste projeto." });
    const s = p.agente(provedor);
    if (!s) res.status(404).json({ erro: "Agente não encontrado neste projeto." });
    return s;
  }

  // Só leitura: o Host local já é conferido no servidor (DNS rebinding); outro site não lê a resposta sem CORS.
  app.get("/api/projetos/:id/linha", (req, res) => {
    const p = d.sessoes.get(texto(req.params.id));
    if (!p) return void res.status(404).json({ erro: "Projeto não encontrado." });
    res.json({ entradas: p.linha });
  });

  // Plano do projeto. Escrita passa pela conferência de Origin do servidor, como as outras rotas que agem.
  // aguardando: o coordenador propôs e espera o ok do dono. O resumo é o do coordenador (IA, em cache) ou o montado.
  const estadoPlano = (id: string) => d.coordenador?.estadoPlano(id) ?? { tarefas: listarTarefas(id), resumo: ondeParei(listarTarefas(id)) };
  /** Confere o projeto, faz a mudança e avisa o plano inteiro pelo /ws. */
  const noPlano = (acao: (id: string, req: express.Request) => unknown) =>
    gerir((req) => {
      const id = texto(req.params.id);
      if (!d.sessoes.has(id)) throw new ErroPlano(404, "Projeto não encontrado.");
      const r = acao(id, req);
      gestao.transmitir({ tipo: "plano", projetoId: id, ...estadoPlano(id) });
      return r;
    });
  app.get("/api/projetos/:id/plano", (req, res) => {
    const id = texto(req.params.id);
    if (!d.sessoes.has(id)) return void res.status(404).json({ erro: "Projeto não encontrado." });
    res.json(estadoPlano(id));
    void d.memoria?.conhecer(id); // projeto visto pela primeira vez: lê a apresentação dele, uma vez só
    d.coordenador?.abrir(id); // resumo com IA só se algo mudou desde o último; chega pelo evento "plano"
  });
  // Gasto de IA do projeto (ou só do plano ?plano=), total e por tarefa. Só leitura.
  app.get("/api/projetos/:id/gasto", (req, res) => {
    const id = texto(req.params.id);
    if (!d.sessoes.has(id)) return void res.status(404).json({ erro: "Projeto não encontrado." });
    res.json(gastoDoProjeto(id, texto(req.query.plano) || undefined));
  });
  app.get("/api/projetos/:id/memoria", (req, res) => {
    const id = texto(req.params.id);
    if (!d.memoria || !d.sessoes.has(id)) return void res.status(404).json({ erro: "Projeto não encontrado." });
    res.json(d.memoria.de(id));
  });
  app.post("/api/projetos/:id/memoria", async (req, res) => {
    const id = texto(req.params.id);
    if (!d.memoria || !d.sessoes.has(id)) return void res.status(404).json({ erro: "Projeto não encontrado." });
    if (req.body?.aprender === true) await d.memoria.conhecer(id, true);
    else d.memoria.editar(id, { sobre: req.body?.sobre, fatos: req.body?.fatos });
    res.json(d.memoria.de(id));
  });
  app.post("/api/projetos/:id/plano", noPlano((id, req) => criarTarefa(id, req.body ?? {})));
  app.patch("/api/projetos/:id/plano/:tarefa", noPlano((id, req) => editarTarefa(id, texto(req.params.tarefa), req.body ?? {})));
  app.delete("/api/projetos/:id/plano/:tarefa", noPlano((id, req) => apagarTarefa(id, texto(req.params.tarefa))));

  // Mapa do projeto (.fuseco/mapa.md): só com o orquestrador novo ligado. POST gera ou atualiza só o que mudou.
  const mapa = d.mapa ?? criarMapa({ contaDe: (id) => d.sessoes.get(id)?.agente("claude")?.perfil });
  const projetoDoMapa = (req: express.Request, res: express.Response) => {
    const p = d.sessoes.get(texto(req.params.id));
    if (!p) return void res.status(404).json({ erro: "Projeto não encontrado." });
    if (!chavesOrquestrador(p.projeto).orquestradorNovo) return void res.status(409).json({ erro: "O mapa é do orquestrador novo. Ligue o orquestrador novo no projeto." });
    return { id: p.projeto.id, pasta: p.projeto.pasta };
  };
  app.get("/api/projetos/:id/mapa", (req, res) => {
    const alvo = projetoDoMapa(req, res);
    if (alvo) res.json({ mapa: mapa.ler(alvo) ?? null });
  });
  app.post("/api/projetos/:id/mapa", async (req, res) => {
    const alvo = projetoDoMapa(req, res);
    if (!alvo) return;
    const m = await (mapa.ler(alvo) ? mapa.atualizar(alvo) : mapa.gerar(alvo));
    if (!m) return void res.status(422).json({ erro: "Não deu para fazer o mapa: pasta sem git, projeto sem conta Claude ou a IA não respondeu o mapa." });
    if (m.custo) economia.registrar({ projetoId: alvo.id, provedor: "claude", tokens: m.custo.tokens, usd: m.custo.usd }); // o mapa feito pela tela entra no gasto do projeto
    gestao.transmitir({ tipo: "mapa", projetoId: alvo.id, commit: m.commit, geradoEm: m.geradoEm });
    res.json({ mapa: m });
  });

  app.post(nasDuas("mensagem"), (req, res) => {
    const s = obterAgente(req, res);
    if (!s) return;
    const t = req.body?.texto;
    if (typeof t !== "string" || !t.trim()) return void res.status(400).json({ erro: "Mensagem vazia." });
    // Sem agente na rota (mensagem sem menção): vai ao coordenador, que responde pela linha do tempo.
    if (!req.params.provedor && d.coordenador) d.coordenador.receber(s.projeto.id, t.trim()).catch((e: Error) => console.error(`[coordenador] ${e.message}`));
    else void s.enviar(t.trim());
    res.json({ ok: true });
  });

  // O dono aprovou o plano do coordenador (botão Começar).
  app.post("/api/projetos/:id/coordenador/comecar", (req, res) => {
    if (!d.coordenador) return void res.status(404).json({ erro: "Coordenador desligado." });
    if (!d.sessoes.has(texto(req.params.id))) return void res.status(404).json({ erro: "Projeto não encontrado." });
    try {
      d.coordenador.comecar(texto(req.params.id));
    } catch (e) {
      return void res.status(409).json({ erro: (e as Error).message });
    }
    res.json({ ok: true });
  });

  // O dono pediu para resolver tarefas do plano (botão Resolver na ficha ou Resolver pendências).
  app.post("/api/projetos/:id/plano/resolver", (req, res) => {
    if (!d.coordenador) return void res.status(404).json({ erro: "Coordenador desligado." });
    const id = texto(req.params.id);
    if (!d.sessoes.has(id)) return void res.status(404).json({ erro: "Projeto não encontrado." });
    const ids = req.body?.tarefas;
    if (!Array.isArray(ids) || !ids.length || ids.length > 50 || !ids.every((x) => typeof x === "string")) return void res.status(400).json({ erro: "Diga quais tarefas resolver." });
    try {
      res.json({ ok: true, saiu: d.coordenador.resolver(id, ids) });
    } catch (e) {
      res.status(409).json({ erro: (e as Error).message });
    }
  });

  app.post(nasDuas("permissao/:pid"), (req, res) => {
    const s = obterAgente(req, res);
    if (!s) return;
    const { permitir, sempre } = req.body ?? {};
    if (typeof permitir !== "boolean" || (sempre !== undefined && typeof sempre !== "boolean")) {
      return void res.status(400).json({ erro: "Informe permitir como verdadeiro ou falso." });
    }
    const pid = texto(req.params.pid);
    // Rota antiga: o painel atual mostra os pedidos de todos os agentes; o id do pedido acha o dono.
    const ok = req.params.provedor
      ? s.responderPermissao(pid, permitir, sempre === true)
      : d.sessoes.get(texto(req.params.id))!.responderPermissao(pid, permitir, sempre === true);
    if (!ok) return void res.status(404).json({ erro: "Pedido não encontrado." });
    res.json({ ok: true });
  });

  app.post(nasDuas("parar"), (req, res) => {
    const s = obterAgente(req, res);
    if (!s) return;
    s.parar();
    res.json({ ok: true });
  });

  app.post(nasDuas("perfil"), gerir((req) => gestao.trocarConta(texto(req.params.id), texto(req.params.provedor) || undefined, req.body?.perfil)));

  app.post(nasDuas("continuar-em"), gerir((req) => gestao.continuarEm(texto(req.params.id), texto(req.params.provedor) || undefined, req.body?.perfil)));

  app.post(nasDuas("nova-conversa"), (req, res) => {
    const s = obterAgente(req, res);
    if (!s) return;
    if (s.ocupado) return void res.status(409).json({ erro: "Pare o projeto antes." });
    s.novaConversa();
    d.persistir(s);
    res.json({ ok: true });
  });

  // RF-16. A chave vai direto para o Gerenciador de Credenciais; nunca é logada nem devolvida.
  // O motor decide o uso: Claude põe ANTHROPIC_API_KEY; Codex e Antigravity, a variável do seu provedor.
  app.post(nasDuas("cobranca"), (req, res) => {
    const s = obterAgente(req, res);
    if (!s) return;
    const { modo, chave, esquecer } = req.body ?? {};
    if (modo !== "assinatura" && modo !== "api") return void res.status(400).json({ erro: "Modo inválido. Use assinatura ou api." });
    if (esquecer !== undefined && typeof esquecer !== "boolean") return void res.status(400).json({ erro: "esquecer deve ser verdadeiro ou falso." });
    if (chave !== undefined && !chaveValida(chave, s.provedor)) {
      return void res.status(400).json({ erro: `Chave em formato inválido. ${FORMATO_CHAVE[s.provedor].dica}` });
    }
    if (esquecer && (modo === "api" || chave !== undefined)) return void res.status(400).json({ erro: "Para esquecer a chave, use o modo assinatura." });
    if (modo === "api" && chave === undefined && !s.temChave) return void res.status(400).json({ erro: "Informe a chave de API." });
    if (s.ocupado) return void res.status(409).json({ erro: "Pare o projeto antes de mudar a cobrança." });
    try {
      if (chave !== undefined) cofre.gravar(s.projeto.id, chave, s.provedor);
      if (esquecer) cofre.apagar(s.projeto.id, s.provedor);
    } catch {
      return void res.status(500).json({ erro: "Falha no Gerenciador de Credenciais do Windows." });
    }
    if (chave !== undefined) s.temChave = true;
    if (esquecer) s.temChave = false;
    s.agente.cobranca = modo;
    salvarNoAgente(s.projeto.id, s.provedor, { cobranca: modo });
    d.reavaliar();
    s.emit("mudou");
    res.json({ ok: true });
  });

  // RF-12: sai da pausa por limite e segue a fila na MESMA conta (a pausa sem horário só sai por aqui).
  app.post(nasDuas("retomar"), (req, res) => {
    const s = obterAgente(req, res);
    if (!s) return;
    if (s.status !== "pausado_limite") return void res.status(409).json({ erro: "O projeto não está pausado por limite." });
    s.retomar();
    res.json({ ok: true });
  });

  // RF-17: "Rodar mesmo assim". Vale até o uso da conta cair abaixo de 80%.
  app.post(nasDuas("liberar"), (req, res) => {
    const s = obterAgente(req, res);
    if (!s) return;
    if (s.status !== "em_espera") return void res.status(409).json({ erro: "O projeto não está em espera." });
    d.liberar(s.projeto.id, s.provedor);
    res.json({ ok: true });
  });
}
