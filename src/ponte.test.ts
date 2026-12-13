import { test } from "node:test";
import assert from "node:assert/strict";
import { once } from "node:events";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import express from "express";
import { WebSocketServer, WebSocket } from "ws";
import { abrirPonte, enderecoPonte } from "./ponte.js";
import { pedidoLocal } from "./origem.js";

const esperar = async (cond: () => boolean) => {
  for (let i = 0; i < 300 && !cond(); i++) await new Promise((ok) => setTimeout(ok, 10));
  assert.ok(cond(), "condição não chegou");
};

test("enderecoPonte: https em qualquer host, http só local", () => {
  assert.equal(enderecoPonte("https://painel.fuseagencia.com.br"), "wss://painel.fuseagencia.com.br/api/ponte");
  assert.equal(enderecoPonte("http://127.0.0.1:3000/x"), "ws://127.0.0.1:3000/api/ponte");
  assert.equal(enderecoPonte("http://painel.fuseagencia.com.br"), undefined); // a chave não vai em texto aberto
  assert.equal(enderecoPonte("https://a:b@painel.fuseagencia.com.br"), undefined);
  assert.equal(enderecoPonte("lixo"), undefined);
});

test("ponte: atende http e ws do painel falso como pedido local, com ping e reconexão", async (t) => {
  // codefuse falso: mesma regra do servidor (Host local; Origin, se vier, do próprio painel).
  const app = express();
  const vistos: { host?: string; origin?: string; cookie?: string }[] = [];
  let porta = 0;
  app.use((req, res, next) => {
    vistos.push({ host: req.headers.host, origin: req.headers.origin, cookie: req.headers.cookie });
    if (pedidoLocal(req.headers, porta)) return next();
    res.status(403).json({ erro: "recusado" });
  });
  app.use(express.json());
  app.post("/api/eco", (req, res) => void res.json({ recebido: req.body, q: req.query.x }));
  app.post("/api/ponte", (_req, res) => void res.json({ mudou: true }));
  const local = createServer(app).listen(0, "127.0.0.1");
  await once(local, "listening");
  porta = (local.address() as AddressInfo).port;
  const wssLocal = new WebSocketServer({ server: local });
  wssLocal.on("connection", (ws, req) => {
    if (!pedidoLocal(req.headers, porta)) return ws.close();
    ws.send("estado");
    ws.on("message", (d) => ws.send(`eco ${d}`));
  });

  // Painel falso.
  const CHAVE = "k".repeat(40);
  const painel = new WebSocketServer({ port: 0, host: "127.0.0.1" });
  await once(painel, "listening");
  const recebidas: Record<string, unknown>[] = [];
  const conexoes: WebSocket[] = [];
  let autorizacao = "";
  painel.on("connection", (ws, req) => {
    autorizacao = String(req.headers.authorization);
    conexoes.push(ws);
    ws.on("message", (d) => recebidas.push(JSON.parse(String(d))));
  });

  const estados: boolean[] = [];
  const ponte = abrirPonte({
    endereco: `ws://127.0.0.1:${(painel.address() as AddressInfo).port}/api/ponte`,
    chave: CHAVE,
    porta,
    aoMudar: (c) => estados.push(c),
  });
  t.after(() => {
    ponte.fechar();
    painel.close();
    wssLocal.close();
    local.close();
  });

  await esperar(() => recebidas.some((m) => m.tipo === "ping"));
  assert.equal(autorizacao, `Bearer ${CHAVE}`);
  assert.equal(estados.at(-1), true);
  const pc = conexoes[0];

  // http: Origin e Host do painel não chegam; o pedido passa como local.
  pc.send(
    JSON.stringify({
      id: 7,
      tipo: "http",
      metodo: "POST",
      caminho: "/api/eco?x=1",
      cabecalhos: { "content-type": "application/json", origin: "https://painel.fuseagencia.com.br", host: "painel.fuseagencia.com.br", cookie: "s=1" },
      corpo: Buffer.from('{"a":1}').toString("base64"),
    }),
  );
  await esperar(() => recebidas.some((m) => m.id === 7));
  const r = recebidas.find((m) => m.id === 7)!;
  assert.equal(r.status, 200);
  assert.deepEqual(JSON.parse(Buffer.from(String(r.corpo), "base64").toString()), { recebido: { a: 1 }, q: "1" });
  assert.deepEqual(vistos.at(-1), { host: `127.0.0.1:${porta}`, origin: undefined, cookie: undefined });

  // O túnel não muda a si mesmo; caminho que troca o host é recusado.
  pc.send(JSON.stringify({ id: 8, tipo: "http", metodo: "POST", caminho: "/API/%70onte", cabecalhos: {}, corpo: "" }));
  pc.send(JSON.stringify({ id: 9, tipo: "http", metodo: "GET", caminho: "@exemplo.com/", cabecalhos: {}, corpo: "" }));
  await esperar(() => recebidas.some((m) => m.id === 8) && recebidas.some((m) => m.id === 9));
  assert.equal(recebidas.find((m) => m.id === 8)!.status, 403);
  assert.equal(recebidas.find((m) => m.id === 9)!.status, 400);

  // Socket ao vivo: mensagem mandada antes de o socket local abrir não se perde.
  pc.send(JSON.stringify({ tipo: "ws-abrir", canal: "c1", caminho: "/ws" }));
  pc.send(JSON.stringify({ tipo: "ws-msg", canal: "c1", dados: "oi" }));
  const msgs = () => recebidas.filter((m) => m.tipo === "ws-msg" && m.canal === "c1").map((m) => m.dados);
  await esperar(() => msgs().length >= 2);
  assert.deepEqual(msgs(), ["estado", "eco oi"]);
  pc.send(JSON.stringify({ tipo: "ws-fechar", canal: "c1" }));
  await esperar(() => wssLocal.clients.size === 0);

  // Painel cai: reconecta sozinho.
  pc.terminate();
  await esperar(() => conexoes.length === 2 && estados.filter((c) => c).length === 2);
  assert.deepEqual(estados.slice(0, 3), [true, false, true]);
});
