import express from "express";
import { createServer } from "node:http";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { WebSocketServer, WebSocket } from "ws";
import {
  RAIZ,
  carregarPerfis,
  carregarProjetos,
  lerEstadoSalvo,
  salvarEstado,
  salvarNoProjeto,
  type Perfil,
  type Projeto,
} from "./config.js";
import { perfilLogado } from "./perfis.js";
import { Sessao } from "./sessoes.js";
import { apagarChave, chaveValida, gravarChave, lerChave } from "./chaves.js";
import { lerHook, sessaoDoHook } from "./hooks.js";
import { reavaliarEspera } from "./prioridade.js";
import { rotasDeVoz } from "./voz/rotas.js";
import { montarJarvis } from "./jarvis/montagem.js";
import { ErroGestao, criarGestao, registrarGestao } from "./gestao.js";
import { hostLocal, origemLocal, pedidoLocal } from "./origem.js";
import type { EstadoCompleto, EventoWs, MotivoAtencao, PerfilResumo } from "./tipos.js";

const PORTA = Number(process.env.PORTA ?? 4777);
const DEV = process.argv.includes("--dev");

// Um erro numa sessão nunca derruba o processo.
process.on("unhandledRejection", (erro) => console.error("Erro não tratado:", erro));
process.on("uncaughtException", (erro) => console.error("Exceção não tratada:", erro));

const perfis = carregarPerfis(); // pode estar vazio no primeiro uso: as contas são criadas pela tela
const estadoSalvo = lerEstadoSalvo();
const sessoes = new Map<string, Sessao>();
const usoPorPerfil = new Map<string, number>();
const cancelarRenovacao = new Map<string, () => void>();
const liberados = new Set<string>(); // RF-17: "Rodar mesmo assim"

const reavaliar = () => reavaliarEspera([...sessoes.values()], usoPorPerfil, liberados);

function persistir(s: Sessao): void {
  estadoSalvo[s.projeto.id] = s.estadoSalvo();
  salvarEstado(estadoSalvo);
}

function abrirSessao(projeto: Projeto, perfil: Perfil): Sessao {
  const sessao = new Sessao(projeto, perfil, estadoSalvo[projeto.id]);
  sessao.temChave = lerChave(projeto.id) !== undefined;
  // Uma ação dispara vários "mudou" no mesmo ciclo (log + status): manda um resumo só, com o estado final.
  let agendado = false;
  sessao.on("mudou", () => {
    if (agendado) return;
    agendado = true;
    setImmediate(() => {
      agendado = false;
      transmitir({ tipo: "projeto", projeto: sessao.resumo() });
    });
  });
  sessao.on("persistir", () => persistir(sessao));
  sessao.on("atencao", (motivo: MotivoAtencao, texto: string) =>
    transmitir({ tipo: "atencao", projetoId: projeto.id, motivo, texto }),
  );
  // O uso nunca decide a conta de um projeto: só exibe e segura a fila na mesma conta (RF-17).
  sessao.on("uso", (perfilId: string, percentual: number, renovaEm?: number) => {
    usoPorPerfil.set(perfilId, percentual);
    cancelarRenovacao.get(perfilId)?.();
    cancelarRenovacao.delete(perfilId);
    if (renovaEm && renovaEm > Date.now()) {
      // Sem turnos rodando ninguém traz um evento novo; na renovação o uso volta a "sem dado" e a espera acaba.
      const t = setTimeout(() => {
        cancelarRenovacao.delete(perfilId);
        usoPorPerfil.delete(perfilId);
        transmitir({ tipo: "perfis", perfis: resumoPerfis() });
        reavaliar();
      }, Math.min(renovaEm - Date.now() + 5_000, 2 ** 31 - 1));
      cancelarRenovacao.set(perfilId, () => clearTimeout(t));
    }
    transmitir({ tipo: "perfis", perfis: resumoPerfis() });
    reavaliar();
  });
  sessoes.set(projeto.id, sessao);
  return sessao;
}

for (const projeto of carregarProjetos()) {
  const perfil = perfis.find((p) => p.id === projeto.perfil) ?? perfis[0];
  if (!perfil) console.error(`Projeto ${projeto.nome} ignorado: não há conta cadastrada.`);
  else abrirSessao(projeto, perfil);
}

function resumoPerfis(): PerfilResumo[] {
  return perfis.map((p) => ({ id: p.id, nome: p.nome, logado: perfilLogado(p), usoPercentual: usoPorPerfil.get(p.id) }));
}

function estadoCompleto(): EstadoCompleto {
  return { perfis: resumoPerfis(), projetos: [...sessoes.values()].map((s) => s.resumo()) };
}

const app = express();
// Host local em tudo (DNS rebinding); Origin do painel em tudo que age (CSRF). curl e hooks não mandam Origin.
app.use((req, res, next) => {
  const leitura = req.method === "GET" || req.method === "HEAD";
  if (hostLocal(req.headers.host, PORTA) && (leitura || origemLocal(req.headers.origin, PORTA))) return next();
  res.status(403).json({ erro: "Pedido recusado: só o próprio painel pode agir aqui." });
});
app.use("/api", express.json());

app.get("/api/estado", (_req, res) => {
  res.json(estadoCompleto());
});

const gestao = criarGestao({ perfis, sessoes, abrirSessao, resumoPerfis, transmitir: (e) => transmitir(e), reavaliar });
registrarGestao(gestao);

/** Rota da gestão: ErroGestao vira { erro } com o status dele. */
function gerir(acao: (req: express.Request) => unknown) {
  return (req: express.Request, res: express.Response) => {
    try {
      res.json(acao(req) ?? { ok: true });
    } catch (e) {
      if (e instanceof ErroGestao) return void res.status(e.status).json({ erro: e.message });
      throw e;
    }
  };
}
const texto = (v: unknown) => (typeof v === "string" ? v : "");

app.post("/api/projetos", gerir((req) => gestao.criarProjeto(req.body ?? {})));
app.patch("/api/projetos/:id", gerir((req) => gestao.editarProjeto(texto(req.params.id), req.body ?? {})));
app.delete("/api/projetos/:id", gerir((req) => gestao.removerProjeto(texto(req.params.id))));
app.get("/api/pastas", gerir((req) => gestao.listarPastas(texto(req.query.caminho))));
app.post("/api/perfis", gerir((req) => gestao.criarPerfil(req.body ?? {})));
app.patch("/api/perfis/:id", gerir((req) => gestao.editarPerfil(texto(req.params.id), req.body ?? {})));
app.delete("/api/perfis/:id", gerir((req) => gestao.removerPerfil(texto(req.params.id))));
// ?simular=1 devolve o comando sem abrir a janela (teste e diagnóstico).
app.post("/api/perfis/:id/login", gerir((req) => gestao.login(texto(req.params.id), req.query.simular === "1")));
app.post("/api/perfis/:id/login/cancelar", gerir((req) => ({ ok: true, cancelado: gestao.cancelarLogin(texto(req.params.id)) })));

function obterSessao(id: string, res: express.Response): Sessao | undefined {
  const s = sessoes.get(id);
  if (!s) res.status(404).json({ erro: "Projeto não encontrado." });
  return s;
}

app.post("/api/projetos/:id/mensagem", (req, res) => {
  const s = obterSessao(req.params.id, res);
  if (!s) return;
  const texto = req.body?.texto;
  if (typeof texto !== "string" || !texto.trim()) return void res.status(400).json({ erro: "Mensagem vazia." });
  void s.enviar(texto.trim());
  res.json({ ok: true });
});

app.post("/api/projetos/:id/permissao/:pid", (req, res) => {
  const s = obterSessao(req.params.id, res);
  if (!s) return;
  const { permitir, sempre } = req.body ?? {};
  if (typeof permitir !== "boolean" || (sempre !== undefined && typeof sempre !== "boolean")) {
    return void res.status(400).json({ erro: "Informe permitir como verdadeiro ou falso." });
  }
  if (!s.responderPermissao(req.params.pid, permitir, sempre === true)) {
    return void res.status(404).json({ erro: "Pedido não encontrado." });
  }
  res.json({ ok: true });
});

app.post("/api/projetos/:id/parar", (req, res) => {
  const s = obterSessao(req.params.id, res);
  if (!s) return;
  s.parar();
  res.json({ ok: true });
});

app.post("/api/projetos/:id/perfil", (req, res) => {
  const s = obterSessao(req.params.id, res);
  if (!s) return;
  const perfil = perfis.find((p) => p.id === req.body?.perfil);
  if (!perfil) return void res.status(400).json({ erro: "Perfil desconhecido." });
  if (s.ocupado) return void res.status(409).json({ erro: "Pare o projeto antes de trocar a conta." });
  s.trocarPerfil(perfil);
  salvarNoProjeto(s.projeto.id, { perfil: perfil.id });
  persistir(s);
  reavaliar();
  res.json({ ok: true });
});

app.post("/api/projetos/:id/nova-conversa", (req, res) => {
  const s = obterSessao(req.params.id, res);
  if (!s) return;
  if (s.ocupado) return void res.status(409).json({ erro: "Pare o projeto antes." });
  s.novaConversa();
  persistir(s);
  res.json({ ok: true });
});

// RF-16. A chave vai direto para o Gerenciador de Credenciais; nunca é logada nem devolvida.
app.post("/api/projetos/:id/cobranca", (req, res) => {
  const s = obterSessao(req.params.id, res);
  if (!s) return;
  const { modo, chave, esquecer } = req.body ?? {};
  if (modo !== "assinatura" && modo !== "api") return void res.status(400).json({ erro: "Modo inválido. Use assinatura ou api." });
  if (esquecer !== undefined && typeof esquecer !== "boolean") return void res.status(400).json({ erro: "esquecer deve ser verdadeiro ou falso." });
  if (chave !== undefined && !chaveValida(chave)) return void res.status(400).json({ erro: "Chave em formato inválido. Ela começa com sk-ant-." });
  if (esquecer && (modo === "api" || chave !== undefined)) return void res.status(400).json({ erro: "Para esquecer a chave, use o modo assinatura." });
  if (modo === "api" && chave === undefined && !s.temChave) return void res.status(400).json({ erro: "Informe a chave de API." });
  if (s.ocupado) return void res.status(409).json({ erro: "Pare o projeto antes de mudar a cobrança." });
  try {
    if (chave !== undefined) gravarChave(s.projeto.id, chave);
    if (esquecer) apagarChave(s.projeto.id);
  } catch {
    return void res.status(500).json({ erro: "Falha no Gerenciador de Credenciais do Windows." });
  }
  if (chave !== undefined) s.temChave = true;
  if (esquecer) s.temChave = false;
  s.projeto.cobranca = modo;
  salvarNoProjeto(s.projeto.id, { cobranca: modo });
  reavaliar();
  s.emit("mudou");
  res.json({ ok: true });
});

// RF-17: "Rodar mesmo assim". Vale até o uso da conta cair abaixo de 80%.
app.post("/api/projetos/:id/liberar", (req, res) => {
  const s = obterSessao(req.params.id, res);
  if (!s) return;
  if (s.status !== "em_espera") return void res.status(409).json({ erro: "O projeto não está em espera." });
  liberar(s.projeto.id);
  res.json({ ok: true });
});

function liberar(projetoId: string): void {
  if (sessoes.get(projetoId)?.status !== "em_espera") throw new Error("O projeto não está em espera.");
  liberados.add(projetoId);
  reavaliar();
}

// RF-15: hooks Stop e Notification de sessões abertas fora do painel. cwd sem projeto é ignorado.
app.post("/api/hooks", (req, res) => {
  const hook = lerHook(req.body);
  if (typeof hook === "string") return void res.status(400).json({ erro: hook });
  const s = sessaoDoHook(hook, sessoes.values());
  if (s) s.marcarExterna(hook.hook_event_name, hook.mensagem);
  res.json({ ok: true, projeto: s?.projeto.id ?? null });
});

// RF-18: transcrição local e roteamento da fala para o projeto.
const { transcritor } = rotasDeVoz(app, { sessoes, perfis, transmitir: (e) => transmitir(e) });

// Assistente de voz: rotas /api/jarvis e conversa contínua pelo /ws-voz.
const jarvis = montarJarvis(app, { sessoes, resumoPerfis, liberar, transmitir: (e) => transmitir(e), transcritor });

app.use("/api", (_req, res) => {
  res.status(404).json({ erro: "Rota não encontrada." });
});

// JSON malformado e erros inesperados nas rotas.
app.use((erro: { status?: number; type?: string }, _req: express.Request, res: express.Response, _next: express.NextFunction) => {
  if (erro?.type === "entity.parse.failed") return void res.status(400).json({ erro: "Corpo inválido." });
  console.error(erro);
  res.status(erro?.status && erro.status < 500 ? erro.status : 500).json({ erro: "Erro interno." });
});

const servidorHttp = createServer(app);

if (DEV) {
  // Import dinâmico com nome em variável: o check de tipos não depende do vite instalado.
  const nomeVite = "vite";
  const vite: any = await import(nomeVite);
  const v = await vite.createServer({
    configFile: join(RAIZ, "web", "vite.config.ts"),
    server: { middlewareMode: true, hmr: { server: servidorHttp } },
    appType: "spa",
  });
  app.use(v.middlewares);
} else {
  const dist = join(RAIZ, "web", "dist");
  const indice = join(dist, "index.html");
  app.use(express.static(dist));
  app.use((_req, res) => {
    if (existsSync(indice)) res.sendFile(indice);
    else res.status(503).type("text/plain; charset=utf-8").send("Painel não compilado. Rode npm run build.");
  });
}

// noServer: upgrades fora de /ws ficam para o HMR do vite.
const wss = new WebSocketServer({ noServer: true });
const wssVoz = new WebSocketServer({ noServer: true, maxPayload: 1 << 20 });
servidorHttp.on("upgrade", (req, socket, cabeca) => {
  const caminho = new URL(req.url ?? "/", "http://localhost").pathname;
  if (caminho !== "/ws" && caminho !== "/ws-voz") return;
  // O /ws mostra os projetos e o /ws-voz age neles: só a página do próprio painel conecta (sites abertos no navegador não).
  if (!pedidoLocal(req.headers, PORTA)) return void socket.destroy();
  if (caminho === "/ws") wss.handleUpgrade(req, socket, cabeca, (ws) => wss.emit("connection", ws, req));
  else wssVoz.handleUpgrade(req, socket, cabeca, (ws) => jarvis.conectar(ws));
});

function transmitir(evento: EventoWs): void {
  if (wss.clients.size === 0) return;
  const dados = JSON.stringify(evento);
  for (const cliente of wss.clients) {
    if (cliente.readyState === WebSocket.OPEN) cliente.send(dados);
  }
}

wss.on("connection", (ws) => {
  const evento: EventoWs = { tipo: "estado", ...estadoCompleto() };
  ws.send(JSON.stringify(evento));
});

servidorHttp.listen(PORTA, "127.0.0.1", () => {
  console.log(`Painel em http://localhost:${PORTA}${DEV ? " (dev)" : ""}`);
  for (const p of perfis) console.log(`  perfil ${p.nome}: ${perfilLogado(p) ? "logado" : "sem login"} (${p.pasta})`);
});

/** "Sair" do app do Windows (RF-20): interrompe os turnos em andamento e fecha o servidor. */
export async function encerrar(): Promise<void> {
  for (const s of sessoes.values()) if (s.ocupado) s.parar();
  for (const cliente of wss.clients) cliente.terminate();
  for (const cliente of wssVoz.clients) cliente.terminate();
  await jarvis.encerrar();
  const fechado = new Promise((resolve) => servidorHttp.close(resolve));
  servidorHttp.closeAllConnections();
  await fechado;
}
