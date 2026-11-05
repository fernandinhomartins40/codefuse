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
  salvarPerfilDoProjeto,
} from "./config.js";
import { perfilLogado } from "./perfis.js";
import { Sessao } from "./sessoes.js";
import type { EstadoCompleto, EventoWs, PerfilResumo } from "./tipos.js";

const PORTA = Number(process.env.PORTA ?? 4777);
const DEV = process.argv.includes("--dev");

// Um erro numa sessão nunca derruba o processo.
process.on("unhandledRejection", (erro) => console.error("Erro não tratado:", erro));
process.on("uncaughtException", (erro) => console.error("Exceção não tratada:", erro));

const perfis = carregarPerfis();
if (perfis.length === 0) throw new Error("Nenhum perfil em config/perfis.json.");
const estadoSalvo = lerEstadoSalvo();
const sessoes = new Map<string, Sessao>();
const usoPorPerfil = new Map<string, number>();

function persistir(s: Sessao): void {
  estadoSalvo[s.projeto.id] = { sessionId: s.sessionId, log: s.log.slice(-30) };
  salvarEstado(estadoSalvo);
}

for (const projeto of carregarProjetos()) {
  const perfil = perfis.find((p) => p.id === projeto.perfil) ?? perfis[0];
  const sessao = new Sessao(projeto, perfil, estadoSalvo[projeto.id]);
  sessao.on("mudou", () => transmitir({ tipo: "projeto", projeto: sessao.resumo() }));
  sessao.on("persistir", () => persistir(sessao));
  sessao.on("atencao", (motivo: "permissao" | "pronto" | "erro", texto: string) =>
    transmitir({ tipo: "atencao", projetoId: projeto.id, motivo, texto }),
  );
  // Só exibição: o uso nunca decide a conta de um projeto.
  sessao.on("uso", (perfilId: string, percentual: number) => {
    usoPorPerfil.set(perfilId, percentual);
    transmitir({ tipo: "perfis", perfis: resumoPerfis() });
  });
  sessoes.set(projeto.id, sessao);
}

function resumoPerfis(): PerfilResumo[] {
  return perfis.map((p) => ({ id: p.id, nome: p.nome, logado: perfilLogado(p), usoPercentual: usoPorPerfil.get(p.id) }));
}

function estadoCompleto(): EstadoCompleto {
  return { perfis: resumoPerfis(), projetos: [...sessoes.values()].map((s) => s.resumo()) };
}

const app = express();
app.use("/api", express.json());

app.get("/api/estado", (_req, res) => {
  res.json(estadoCompleto());
});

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
  salvarPerfilDoProjeto(s.projeto.id, perfil.id);
  persistir(s);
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
servidorHttp.on("upgrade", (req, socket, cabeca) => {
  if (new URL(req.url ?? "/", "http://localhost").pathname !== "/ws") return;
  wss.handleUpgrade(req, socket, cabeca, (ws) => wss.emit("connection", ws, req));
});

function transmitir(evento: EventoWs): void {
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
