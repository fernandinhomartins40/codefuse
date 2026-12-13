// Túnel para o super painel (painel.fuseagencia.com.br, menu Projetos): o PC abre um WebSocket para fora e
// atende os pedidos de lá chamando o próprio servidor em 127.0.0.1, como um cliente local sem Origin.
// O painel só repassa pedidos do dono logado; o servidor continua escutando só em 127.0.0.1.
import type { Express } from "express";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { WebSocket } from "ws";
import { DADOS, gravarAtomico } from "./config.js";
import { apagarChavePonte, gravarChavePonte, lerChavePonte } from "./chaves.js";

export const URL_PAINEL = "https://painel.fuseagencia.com.br";
const LIMITE = 25 * 1024 * 1024; // o painel não aceita resposta maior
const PING = 20_000;
const SILENCIO = 60_000;
const ESPERA_MAX = 60_000;
// Cabeçalhos que não passam do painel para o servidor local (o Host e a ausência de Origin vêm do próprio fetch).
const FORA = new Set(["host", "origin", "referer", "cookie", "authorization", "connection", "content-length", "transfer-encoding", "keep-alive", "upgrade", "expect"]);
const FORA_RESPOSTA = new Set(["content-encoding", "content-length", "transfer-encoding", "connection", "keep-alive"]);

export interface EstadoPonte {
  ligado: boolean;
  conectado: boolean;
  url: string;
  temChave: boolean; // a chave fica no Gerenciador de Credenciais e nunca sai do servidor
}

/** wss://<host>/api/ponte. https em qualquer host; http só local (testes). undefined se a URL não serve. */
export function enderecoPonte(url: string): string | undefined {
  try {
    const u = new URL(url);
    const local = u.hostname === "127.0.0.1" || u.hostname === "localhost";
    if (u.username || u.password || !(u.protocol === "https:" || (u.protocol === "http:" && local))) return undefined;
    return `${u.protocol === "https:" ? "wss" : "ws"}://${u.host}/api/ponte`;
  } catch {
    return undefined;
  }
}

/** O túnel não liga, desliga nem troca a chave ou o endereço dele mesmo: isso só no próprio computador. */
function protegido(metodo: string, caminho: string): boolean {
  if (metodo === "GET" || metodo === "HEAD") return false;
  try {
    return decodeURIComponent(new URL(caminho, "http://x").pathname).toLowerCase().startsWith("/api/ponte");
  } catch {
    return true;
  }
}

type Pedido = { id: unknown; metodo: unknown; caminho: unknown; cabecalhos?: Record<string, unknown>; corpo?: unknown };

/** Um pedido http do painel vira uma chamada ao próprio servidor. */
export async function atenderPedido(m: Pedido, porta: number) {
  const texto = (status: number, t: string) => ({
    id: m.id,
    tipo: "resposta",
    status,
    cabecalhos: { "content-type": "application/json; charset=utf-8" },
    corpo: Buffer.from(JSON.stringify({ erro: t })).toString("base64"), // { erro } como as rotas, para a tela mostrar
  });
  const metodo = String(m.metodo ?? "GET").toUpperCase();
  // Começar em "/" impede trocar o host (ex.: "@outro.site/").
  if (typeof m.caminho !== "string" || !m.caminho.startsWith("/")) return texto(400, "Caminho inválido.");
  if (protegido(metodo, m.caminho)) return texto(403, "O túnel só muda no próprio computador.");
  const cabecalhos: Record<string, string> = {};
  for (const [k, v] of Object.entries(m.cabecalhos ?? {})) if (typeof v === "string" && !FORA.has(k.toLowerCase())) cabecalhos[k] = v;
  const corpo = metodo === "GET" || metodo === "HEAD" ? undefined : new Uint8Array(Buffer.from(String(m.corpo ?? ""), "base64"));
  try {
    const r = await fetch(`http://127.0.0.1:${porta}${m.caminho}`, { method: metodo, headers: cabecalhos, body: corpo, redirect: "manual" });
    const dados = Buffer.from(await r.arrayBuffer());
    if (dados.length > LIMITE) return texto(502, "Resposta grande demais para o túnel.");
    const cab: Record<string, string> = {};
    r.headers.forEach((v, k) => {
      if (!FORA_RESPOSTA.has(k)) cab[k] = v;
    });
    return { id: m.id, tipo: "resposta", status: r.status, cabecalhos: cab, corpo: dados.toString("base64") };
  } catch {
    return texto(502, "O codefuse não respondeu.");
  }
}

/** Conecta ao painel, reconecta com espera crescente (1 s a 60 s) e manda ping a cada 20 s. */
export function abrirPonte(o: { endereco: string; chave: string; porta: number; aoMudar: (conectado: boolean) => void }) {
  let fechado = false;
  let atual: WebSocket | undefined;
  let espera = 1000;
  let timer: ReturnType<typeof setTimeout> | undefined;

  const conectar = () => {
    const s = new WebSocket(o.endereco, { headers: { Authorization: `Bearer ${o.chave}` }, maxPayload: 64 * 1024 * 1024 });
    atual = s;
    const canais = new Map<string, WebSocket>(); // sockets do navegador do dono ligados ao /ws local
    const enviar = (m: object) => s.readyState === WebSocket.OPEN && s.send(JSON.stringify(m));
    let ultimo = Date.now();
    let ping: ReturnType<typeof setInterval> | undefined;

    s.on("open", () => {
      espera = 1000;
      ultimo = Date.now();
      o.aoMudar(true);
      enviar({ tipo: "ping" });
      ping = setInterval(() => {
        if (Date.now() - ultimo > SILENCIO) return void s.terminate(); // painel mudo: conexão morta
        enviar({ tipo: "ping" });
      }, PING);
    });
    s.on("unexpected-response", (_req, r) => {
      console.error(`Ponte: o painel recusou a conexão (${r.statusCode}).`);
      s.terminate();
    });
    s.on("error", (e) => {
      if (espera === 1000) console.error(`Ponte: ${e.message}`); // só a primeira falha seguida, para não encher o log
    });
    s.on("message", (bruto) => {
      ultimo = Date.now();
      let m: { tipo?: string; canal?: unknown; caminho?: unknown; dados?: unknown } & Pedido;
      try {
        m = JSON.parse(String(bruto));
      } catch {
        return;
      }
      if (m.tipo === "http") return void atenderPedido(m, o.porta).then(enviar);
      if (typeof m.canal !== "string") return;
      const canal = m.canal;
      if (m.tipo === "ws-abrir") {
        if (typeof m.caminho !== "string" || !m.caminho.startsWith("/") || canais.has(canal)) return;
        const c = new WebSocket(`ws://127.0.0.1:${o.porta}${m.caminho}`); // sem Origin e com Host local, como o app
        canais.set(canal, c);
        c.on("message", (d) => enviar({ tipo: "ws-msg", canal, dados: d.toString() })); // binário vira texto (protocolo do painel)
        c.on("close", () => canais.delete(canal) && enviar({ tipo: "ws-fechar", canal }));
        c.on("error", () => {});
        return;
      }
      const c = canais.get(canal);
      if (!c) return;
      if (m.tipo === "ws-msg") {
        const d = String(m.dados ?? "");
        if (c.readyState === WebSocket.CONNECTING) c.once("open", () => c.send(d));
        else if (c.readyState === WebSocket.OPEN) c.send(d);
      }
      if (m.tipo === "ws-fechar") {
        canais.delete(canal);
        c.close();
      }
    });
    s.on("close", () => {
      clearInterval(ping);
      for (const c of canais.values()) c.terminate();
      canais.clear();
      o.aoMudar(false);
      if (fechado) return;
      timer = setTimeout(conectar, espera);
      espera = Math.min(espera * 2, ESPERA_MAX);
    });
  };
  conectar();

  return {
    fechar() {
      fechado = true;
      clearTimeout(timer);
      atual?.terminate();
    },
  };
}

const ARQUIVO = () => join(DADOS, "config", "ponte.json");

function lerConfigPonte(): { ligado: boolean; url: string } {
  let c: { ligado?: unknown; url?: unknown } = {};
  try {
    if (existsSync(ARQUIVO())) c = JSON.parse(readFileSync(ARQUIVO(), "utf8").replace(/^﻿/, "")) ?? {};
  } catch {
    console.error("config/ponte.json inválido; usando o padrão.");
  }
  return { ligado: c.ligado !== false, url: typeof c.url === "string" ? c.url : URL_PAINEL };
}

/**
 * GET  /api/ponte  -> EstadoPonte
 * POST /api/ponte  { ligado?, url?, chave?, esquecer? } -> EstadoPonte   a chave vai direto para o cofre
 */
export function registrarPonte(app: Express, porta: number) {
  let config = lerConfigPonte();
  let conectado = false;
  let ponte: ReturnType<typeof abrirPonte> | undefined;

  const religar = () => {
    ponte?.fechar();
    ponte = undefined;
    conectado = false;
    const chave = lerChavePonte();
    const endereco = enderecoPonte(config.url);
    if (!config.ligado || !chave || !endereco) return;
    // O "fechou" da conexão antiga chega depois: só a atual muda o indicador.
    const p = abrirPonte({ endereco, chave, porta, aoMudar: (c) => ponte === p && (conectado = c) });
    ponte = p;
  };
  const estado = (): EstadoPonte => ({ ligado: config.ligado, conectado, url: config.url, temChave: lerChavePonte() !== undefined });

  app.get("/api/ponte", (_req, res) => void res.json(estado()));
  app.post("/api/ponte", (req, res) => {
    const { ligado, url, chave, esquecer } = req.body ?? {};
    if (ligado !== undefined && typeof ligado !== "boolean") return void res.status(400).json({ erro: "Valor inválido para ligado." });
    if (url !== undefined && (typeof url !== "string" || !enderecoPonte(url.trim())))
      return void res.status(400).json({ erro: "Endereço inválido. Use https://." });
    if (chave !== undefined && (typeof chave !== "string" || !/^\S{32,512}$/.test(chave.trim())))
      return void res.status(400).json({ erro: "Chave inválida. Ela tem pelo menos 32 caracteres, sem espaços." });
    try {
      if (esquecer === true) apagarChavePonte();
      else if (chave !== undefined) gravarChavePonte(chave.trim());
    } catch {
      return void res.status(500).json({ erro: "Falha no Gerenciador de Credenciais do Windows." });
    }
    config = { ligado: ligado ?? config.ligado, url: url?.trim() ?? config.url };
    gravarAtomico(ARQUIVO(), JSON.stringify(config, null, 2) + "\n");
    religar();
    res.json(estado());
  });

  religar();
  return { encerrar: () => ponte?.fechar() };
}
