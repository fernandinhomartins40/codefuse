import express from "express";
import { createServer } from "node:http";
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

const PORTA = Number(process.env.PORTA ?? 4777);

const perfis = carregarPerfis();
const estadoSalvo = lerEstadoSalvo();
const sessoes = new Map<string, Sessao>();

for (const projeto of carregarProjetos()) {
  const perfil = perfis.find((p) => p.id === projeto.perfil) ?? perfis[0];
  if (!perfil) throw new Error("Nenhum perfil em config/perfis.json");
  const sessao = new Sessao(projeto, perfil, estadoSalvo[projeto.id]?.sessionId);
  sessao.on("mudou", () => transmitir({ tipo: "projeto", projeto: sessao.resumo() }));
  sessao.on("sessao", (id: string, sessionId: string) => {
    estadoSalvo[id] = { sessionId };
    salvarEstado(estadoSalvo);
  });
  sessao.on("atencao", (id: string, texto: string) => transmitir({ tipo: "atencao", projetoId: id, texto }));
  sessoes.set(projeto.id, sessao);
}

function estadoCompleto() {
  return {
    perfis: perfis.map((p) => ({ id: p.id, nome: p.nome, logado: perfilLogado(p) })),
    projetos: [...sessoes.values()].map((s) => s.resumo()),
  };
}

const app = express();
app.use(express.json());
app.use(express.static(join(RAIZ, "public")));

app.get("/api/estado", (_req, res) => {
  res.json(estadoCompleto());
});

function obterSessao(id: string, res: express.Response): Sessao | undefined {
  const s = sessoes.get(id);
  if (!s) res.status(404).json({ erro: "Projeto nao encontrado" });
  return s;
}

app.post("/api/projetos/:id/mensagem", (req, res) => {
  const s = obterSessao(req.params.id, res);
  if (!s) return;
  const texto = String(req.body?.texto ?? "").trim();
  if (!texto) return void res.status(400).json({ erro: "Mensagem vazia" });
  s.enviar(texto);
  res.json({ ok: true });
});

app.post("/api/projetos/:id/permissao/:permissaoId", (req, res) => {
  const s = obterSessao(req.params.id, res);
  if (!s) return;
  s.responderPermissao(req.params.permissaoId, Boolean(req.body?.permitir));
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
  if (!perfil) return void res.status(400).json({ erro: "Perfil desconhecido" });
  try {
    s.trocarPerfil(perfil);
    salvarPerfilDoProjeto(s.projeto.id, perfil.id);
    if (s.sessionId) estadoSalvo[s.projeto.id] = { sessionId: s.sessionId };
    else delete estadoSalvo[s.projeto.id];
    salvarEstado(estadoSalvo);
    res.json({ ok: true });
  } catch (erro) {
    res.status(409).json({ erro: (erro as Error).message });
  }
});

app.post("/api/projetos/:id/nova-conversa", (req, res) => {
  const s = obterSessao(req.params.id, res);
  if (!s) return;
  if (s.status === "trabalhando" || s.status === "aguardando_permissao") {
    return void res.status(409).json({ erro: "Pare o projeto antes." });
  }
  s.sessionId = undefined;
  delete estadoSalvo[s.projeto.id];
  salvarEstado(estadoSalvo);
  transmitir({ tipo: "projeto", projeto: s.resumo() });
  res.json({ ok: true });
});

const servidor = createServer(app);
const wss = new WebSocketServer({ server: servidor, path: "/ws" });

function transmitir(evento: unknown): void {
  const dados = JSON.stringify(evento);
  for (const cliente of wss.clients) {
    if (cliente.readyState === WebSocket.OPEN) cliente.send(dados);
  }
}

wss.on("connection", (ws) => {
  ws.send(JSON.stringify({ tipo: "estado", ...estadoCompleto() }));
});

servidor.listen(PORTA, "127.0.0.1", () => {
  console.log(`Painel em http://localhost:${PORTA}`);
  for (const p of perfis) console.log(`  perfil ${p.nome}: ${perfilLogado(p) ? "logado" : "SEM LOGIN"} (${p.pasta})`);
});
