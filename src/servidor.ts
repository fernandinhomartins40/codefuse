import express from "express";
import { createServer } from "node:http";
import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { WebSocketServer, WebSocket } from "ws";
import {
  RAIZ,
  carregarPerfis,
  carregarProjetos,
  lerEstadoSalvo,
  lerLinhas,
  salvarEstado,
  salvarLinhas,
  type Perfil,
  type Projeto,
} from "./config.js";
import { ProjetoSessoes, type Sessao, definirComoTrabalha } from "./sessoes.js";
import { lerChave } from "./chaves.js";
import { reavaliarEspera } from "./prioridade.js";
import { rotasDeVoz } from "./voz/rotas.js";
import { montarJarvis } from "./jarvis/montagem.js";
import { criarGestao, registrarGestao } from "./gestao.js";
import { registrarRotas } from "./rotas.js";
import { contaLogada, motorDe } from "./motores/index.js";
import { PROVEDORES, type Provedor } from "./motores/contrato.js";
import { contaPadrao } from "./jarvis/fluxos.js";
import { hostLocal, origemLocal, pedidoLocal } from "./origem.js";
import { registrarPonte } from "./ponte.js";
import { registrarMcp } from "./mcp.js";
import { gerarMidia } from "./midia.js";
import { criarCoordenador, pensarDoCofre, pensarSemCodigo } from "./coordenador.js";
import { criarCoordenadorNovo } from "./orquestra/coordenador-novo.js";
import { criarMemoria } from "./memoria.js";
import { criarListaDeModelos, lerIas, salvarIas } from "./ias.js";
import { criarIdentidades } from "./identidade.js";
import { nomeSugerido, procurarContas } from "./contas-locais.js";
import type { ContaEncontrada } from "./contas-locais.js";
import type { EntradaLinha, EstadoCompleto, EventoWs, MotivoAtencao, PerfilResumo } from "./tipos.js";

const PORTA = Number(process.env.PORTA ?? 4777);
const DEV = process.argv.includes("--dev");

// Um erro numa sessão nunca derruba o processo.
process.on("unhandledRejection", (erro) => console.error("Erro não tratado:", erro));
process.on("uncaughtException", (erro) => console.error("Exceção não tratada:", erro));

const perfis = carregarPerfis(); // pode estar vazio no primeiro uso: as contas são criadas pela tela
const estadoSalvo = lerEstadoSalvo();
const linhas = lerLinhas(); // data/linha-do-tempo.json, projeto -> linha do tempo
const sessoes = new Map<string, ProjetoSessoes>(); // um por projeto, com os agentes dentro
const usoPorPerfil = new Map<string, number>();
const cancelarRenovacao = new Map<string, () => void>();
const liberados = new Set<string>(); // RF-17: "Rodar mesmo assim", por agente ("<projeto>:<provedor>")

let ias = lerIas();
definirComoTrabalha((p) => ({ ...ias.ias[p], semPedir: ias.semPedir }));

const reavaliar = () => reavaliarEspera([...sessoes.values()].flatMap((p) => p.agentes), usoPorPerfil, liberados);

/** estado.json por (projeto, provedor). */
function persistir(s: Sessao): void {
  estadoSalvo[s.projeto.id] = { ...estadoSalvo[s.projeto.id], [s.provedor]: s.estadoSalvo() };
  salvarEstado(estadoSalvo);
}

const logado = (p: Perfil) => contaLogada(p.provedor, p);
// E-mail e plano de cada conta, em memória: ao abrir, ao terminar um login e a cada 5 min.
const identidades = criarIdentidades({
  buscar: async (p) => motorDe(p.provedor)?.identidade?.(p),
  logado,
  aoMudar: () => transmitir({ tipo: "perfis", perfis: resumoPerfis() }),
});

function abrirSessao(projeto: Projeto): ProjetoSessoes {
  const sessao = new ProjetoSessoes(projeto, {
    perfil: (id) => perfis.find((p) => p.id === id),
    motor: motorDe,
    salvo: (provedor) => estadoSalvo[projeto.id]?.[provedor],
    linha: linhas[projeto.id],
  });
  for (const a of sessao.agentes) a.temChave = lerChave(projeto.id, a.provedor) !== undefined;
  sessao.on("agente", (a: Sessao) => (a.temChave = lerChave(projeto.id, a.provedor) !== undefined));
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
  sessao.on("persistir", (a: Sessao) => persistir(a));
  // Linha do tempo: como o "mudou", junta as entradas do mesmo ciclo num evento e numa gravação.
  let novas: EntradaLinha[] = [];
  sessao.on("linha", (e: EntradaLinha) => {
    if (novas.push(e) > 1) return;
    setImmediate(() => {
      transmitir({ tipo: "linha", projetoId: projeto.id, novas });
      novas = [];
      linhas[projeto.id] = sessao.linha;
      salvarLinhas(linhas);
    });
  });
  sessao.on("parcial", (agente: Provedor, texto: string) => transmitir({ tipo: "parcial", projetoId: projeto.id, agente, texto }));
  sessao.on("atencao", (motivo: MotivoAtencao, texto: string, provedor?: Provedor) => {
    if (motivo === "pronto") memoria.aoTerminar(projeto.id);
    transmitir({ tipo: "atencao", projetoId: projeto.id, motivo, texto, ...(provedor && { provedor }) });
  });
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

// Conta ausente não vira outra conta: o agente fica parado com o aviso até o usuário escolher.
for (const projeto of carregarProjetos()) abrirSessao(projeto);

function resumoPerfis(): PerfilResumo[] {
  const lista = perfis.map((p): PerfilResumo => ({
    id: p.id,
    nome: p.nome,
    provedor: p.provedor,
    pasta: p.pasta,
    // A IA dizer que não há login vale mais que o arquivo existir.
    logado: identidades.de(p)?.semLogin ? false : logado(p),
    usoPercentual: usoPorPerfil.get(p.id),
    email: identidades.de(p)?.email,
    plano: identidades.de(p)?.plano,
    padrao: p.padrao,
  }));
  // A tela mostra a conta que o Fuseco vai mesmo usar, marcada pelo dono ou não.
  const usadas = PROVEDORES.map((x) => contaPadrao(lista, x)?.id);
  return lista.map((p) => ({ ...p, padrao: usadas.includes(p.id) }));
}

function estadoCompleto(): EstadoCompleto {
  return { perfis: resumoPerfis(), projetos: [...sessoes.values()].map((s) => s.resumo()) };
}

const app = express();
// Host local em tudo (DNS rebinding); Origin do painel em tudo que age (CSRF). curl não manda Origin.
app.use((req, res, next) => {
  const leitura = req.method === "GET" || req.method === "HEAD";
  if (hostLocal(req.headers.host, PORTA) && (leitura || origemLocal(req.headers.origin, PORTA))) return next();
  res.status(403).json({ erro: "Pedido recusado: só o próprio painel pode agir aqui." });
});
app.use("/api", express.json());

app.get("/api/estado", (_req, res) => {
  res.json(estadoCompleto());
});

const gestao = criarGestao({
  perfis,
  sessoes,
  abrirSessao,
  motor: motorDe,
  logado,
  resumoPerfis,
  transmitir: (e) => {
    transmitir(e);
    const p = e.tipo === "login" && e.fim ? perfis.find((x) => x.id === e.perfil) : undefined;
    if (p) void identidades.atualizar(p);
    // Conta nova (ex.: encontrada neste PC): busca o e-mail já, sem esperar os 5 min.
    if (e.tipo === "perfis") for (const x of perfis) if (!identidades.de(x) && logado(x)) void identidades.atualizar(x);
  },
  reavaliar,
  persistir,
});
registrarGestao(gestao);
// Coordenador de cada projeto: mensagem sem menção vira plano; pensa com o DeepSeek (a Fusai é reserva), nunca com as contas Claude.
// pensarDoCofre leva mapa e código: só pagas. As grátis só entram pelo pensarSemCodigo, que vai só para a correção da fala.
const pensar = () => pensarDoCofre(() => jarvis.avisar()); // cada chamada atualiza "IA hoje" na tela
// O que o Fuseco sabe de cada projeto: aprende sozinho, com pouco texto, e serve ao coordenador, ao assistente e à correção da fala.
const memoria = criarMemoria({ sessoes, pensar });
const transmitirPlano = (e: EventoWs) => {
  transmitir(e);
  if (e.tipo === "plano") jarvis.aoPlano(e.projetoId, e.tarefas, !!e.aguardando);
};
const coordenador = criarCoordenador({
  sessoes,
  transmitir: transmitirPlano,
  pensar,
  memoria,
  // Projetos com o orquestrador novo ligado: o Claude planeja lendo o mapa (DeepSeek forte é a reserva).
  novo: criarCoordenadorNovo({ sessoes, transmitir: transmitirPlano, pensar }),
  gerarMidia: (pedido, projeto) => gerarMidia(pedido, { projeto, motor: motorDe, logado: contaLogada, lerChave }),
});
registrarRotas(app, { gestao, sessoes, persistir, reavaliar, liberar, coordenador, memoria });
const modelosDe = criarListaDeModelos({ motor: motorDe, conta: (p) => perfis.find((x) => x.id === contaPadrao(resumoPerfis(), p)?.id) });
app.get("/api/ias", (_req, res) => void res.json(ias));
app.post("/api/ias", (req, res) => {
  ias = salvarIas(req.body ?? {});
  res.json(ias);
});
app.get("/api/ias/:provedor/modelos", async (req, res) => {
  const p = PROVEDORES.find((x) => x === req.params.provedor);
  if (!p) return void res.status(404).json({ erro: "IA desconhecida." });
  try {
    res.json({ modelos: await modelosDe(p) });
  } catch (e) {
    console.error(`[ias] modelos do ${p}: ${(e as Error).message}`);
    res.status(502).json({ erro: "A IA não disse quais modelos tem. Confira o login da conta." });
  }
});
registrarMcp(app, { sessoes, porta: PORTA, contexto: { motor: motorDe, logado: contaLogada, lerChave } }); // gerar_imagem e gerar_video

// Contas já logadas em pastas conhecidas deste PC, que o codefuse ainda não usa; o e-mail vem do programa da IA.
app.get("/api/contas/encontrar", async (_req, res) => {
  const achadas = procurarContas(homedir(), perfis.map((p) => p.pasta), (provedor, pasta) => contaLogada(provedor, { id: "", pasta }));
  const contas: ContaEncontrada[] = [];
  for (const c of achadas) {
    const i = await motorDe(c.provedor)?.identidade?.({ id: "encontrar", pasta: c.pasta }).catch(() => null);
    if (i?.semLogin) continue;
    const nome = nomeSugerido(c.pasta, i?.email, [...perfis.filter((p) => p.provedor === c.provedor).map((p) => p.nome), ...contas.filter((x) => x.provedor === c.provedor).map((x) => x.nome)]);
    contas.push({ ...c, nome, email: i?.email, plano: i?.plano });
  }
  res.json({ contas });
});

/** "Rodar mesmo assim". Sem provedor: todos os agentes em espera do projeto. Lança se nenhum está em espera. */
function liberar(projetoId: string, provedor?: Provedor): void {
  const alvos = (sessoes.get(projetoId)?.agentes ?? []).filter((a) => (!provedor || a.provedor === provedor) && a.status === "em_espera");
  if (!alvos.length) throw new Error("O projeto não está em espera.");
  for (const a of alvos) liberados.add(a.id);
  reavaliar();
}

// RF-18: transcrição local e roteamento da fala para o projeto.
const { transcritor } = rotasDeVoz(app, {
  sessoes,
  transmitir: (e) => transmitir(e),
  pensar,
  melhor: (a) => jarvis.transcreverMelhor(a),
  corrigir: (t) => jarvis.corrigir(t),
});

// Assistente de voz: rotas /api/jarvis e conversa contínua pelo /ws-voz.
const jarvis = montarJarvis(app, { sessoes, resumoPerfis, liberar, coordenador, transmitir: (e) => transmitir(e), transcritor, pensarSemCodigo: () => pensarSemCodigo(() => jarvis.avisar()), memoria });

// Túnel para o super painel (menu Projetos): atende de lá chamando este servidor em 127.0.0.1.
const ponte = registrarPonte(app, PORTA);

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
  for (const p of perfis) {
    const l = logado(p);
    console.log(`  perfil ${p.nome} (${p.provedor}): ${l === null ? "login desconhecido" : l ? "logado" : "sem login"} (${p.pasta})`);
  }
  void identidades.atualizarTodos(perfis);
  setInterval(() => void identidades.atualizarTodos(perfis), 5 * 60_000).unref();
});

/** "Sair" do app do Windows (RF-20): interrompe os turnos em andamento e fecha o servidor. */
export async function encerrar(): Promise<void> {
  for (const s of sessoes.values()) if (s.ocupado) s.parar();
  for (const cliente of wss.clients) cliente.terminate();
  for (const cliente of wssVoz.clients) cliente.terminate();
  ponte.encerrar();
  await jarvis.encerrar();
  const fechado = new Promise((resolve) => servidorHttp.close(resolve));
  servidorHttp.closeAllConnections();
  await fechado;
}
