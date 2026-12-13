// MCP local do codefuse (Streamable HTTP, só respostas JSON, sem SSE): POST /mcp com Authorization: Bearer <chave do agente>.
// Os três clientes (Claude Agent SDK, codex app-server, agy) aceitam esse transporte. Ferramentas: gerar_imagem e gerar_video.
// Também: GET /api/projetos/:id/midia?caminho=<arquivo> (miniatura e player) e POST /api/projetos/:id/midia (IA de cada tipo).
import express, { type Express } from "express";
import { existsSync, statSync } from "node:fs";
import { agenteDaChave, ligarMcp } from "./mcp-acesso.js";
import { ErroMidia, dentroDaPasta, gerarMidia, tipoDoArquivo, type ContextoMidia, type PedidoMidia } from "./midia.js";
import { gravarConfig, lerConfig, type Projeto } from "./config.js";
import { PROVEDORES, type Provedor } from "./motores/contrato.js";
import type { ProjetoSessoes } from "./sessoes.js";

export interface DepsMcp {
  sessoes: Map<string, ProjetoSessoes>;
  porta: number;
  contexto: Omit<ContextoMidia, "projeto" | "pedinte" | "sinal">; // motor, logado, lerChave
  gerar?: typeof gerarMidia; // testes
}

const FERRAMENTAS = [
  {
    name: "gerar_imagem",
    description:
      "Gera imagem com a IA de imagens do projeto e salva na pasta do projeto (padrão assets/). Devolve o caminho do arquivo. Pode levar alguns minutos.",
    inputSchema: {
      type: "object",
      properties: {
        descricao: { type: "string", description: "O que a imagem mostra, com estilo, cores e formato. Sem texto dentro, se não precisar." },
        destino: { type: "string", description: "Pasta ou arquivo .png/.jpg/.webp dentro do projeto, relativo à raiz. Padrão: assets" },
        variacoes: { type: "integer", minimum: 1, maximum: 4, description: "Quantas versões diferentes. Padrão: 1" },
      },
      required: ["descricao"],
    },
  },
  {
    name: "gerar_video",
    description:
      "Gera vídeo MP4 com a IA de vídeos do projeto e salva na pasta do projeto (padrão assets/). Devolve o caminho do arquivo. Pode levar muitos minutos.",
    inputSchema: {
      type: "object",
      properties: {
        descricao: { type: "string", description: "Roteiro curto do vídeo: cenas, textos na tela, estilo e formato (ex.: 1080x1920)." },
        destino: { type: "string", description: "Pasta ou arquivo .mp4 dentro do projeto, relativo à raiz. Padrão: assets" },
        duracao: { type: "number", minimum: 1, maximum: 60, description: "Segundos. Padrão: 10" },
      },
      required: ["descricao"],
    },
  },
];

type Rpc = { jsonrpc?: string; id?: string | number | null; method?: string; params?: any };

export function registrarMcp(app: Express, d: DepsMcp): void {
  ligarMcp(d.porta);
  const gerar = d.gerar ?? gerarMidia;

  async function responder(m: Rpc, projeto: ProjetoSessoes, pedinte: Provedor, sinal: AbortSignal): Promise<object | undefined> {
    if (m?.id === undefined || m.id === null) return undefined; // notificação
    const ok = (result: object) => ({ jsonrpc: "2.0", id: m.id, result });
    switch (m.method) {
      case "initialize":
        return ok({
          protocolVersion: typeof m.params?.protocolVersion === "string" ? m.params.protocolVersion : "2025-06-18",
          capabilities: { tools: {} },
          serverInfo: { name: "codefuse", version: "1.0.0" },
        });
      case "ping":
        return ok({});
      case "tools/list":
        return ok({ tools: FERRAMENTAS });
      case "tools/call": {
        const nome = m.params?.name;
        const a = m.params?.arguments ?? {};
        if (nome !== "gerar_imagem" && nome !== "gerar_video") return { jsonrpc: "2.0", id: m.id, error: { code: -32602, message: `Ferramenta desconhecida: ${nome}` } };
        const pedido: PedidoMidia =
          nome === "gerar_imagem"
            ? { tipo: "imagem", descricao: a.descricao, destino: a.destino, variacoes: a.variacoes }
            : { tipo: "video", descricao: a.descricao, destino: a.destino, duracao: a.duracao };
        try {
          const arquivos = await gerar(pedido, { ...d.contexto, projeto, pedinte, sinal });
          const lista = arquivos.join("\n");
          return ok({ content: [{ type: "text", text: `${arquivos.length === 1 ? "Arquivo salvo em" : "Arquivos salvos em"}:\n${lista}` }] });
        } catch (e) {
          const texto = e instanceof ErroMidia ? e.message : `Erro ao gerar: ${(e as Error)?.message ?? e}`;
          return ok({ content: [{ type: "text", text: texto }], isError: true });
        }
      }
      default:
        return { jsonrpc: "2.0", id: m.id, error: { code: -32601, message: `Método não suportado: ${m.method}` } };
    }
  }

  app.post("/mcp", express.json({ limit: "1mb" }), async (req, res) => {
    const auth = req.headers.authorization;
    const agente = agenteDaChave(auth?.startsWith("Bearer ") ? auth.slice(7).trim() : undefined);
    const i = agente?.lastIndexOf(":") ?? -1;
    const projeto = agente ? d.sessoes.get(agente.slice(0, i)) : undefined;
    if (!agente || !projeto) return void res.status(401).json({ jsonrpc: "2.0", id: null, error: { code: -32001, message: "Chave do codefuse inválida." } });
    const abort = new AbortController();
    res.on("close", () => !res.writableFinished && abort.abort()); // a IA desistiu da chamada: para o turno de mídia
    const pedinte = agente.slice(i + 1) as Provedor;
    const lote = Array.isArray(req.body) ? req.body : [req.body];
    const respostas = (await Promise.all(lote.map((m: Rpc) => responder(m, projeto, pedinte, abort.signal)))).filter(Boolean);
    if (!respostas.length) return void res.status(202).end();
    res.json(Array.isArray(req.body) ? respostas : respostas[0]);
  });
  // Sem fluxo SSE (GET) nem fim de sessão (DELETE): o protocolo aceita 405.
  app.all("/mcp", (_req, res) => void res.status(405).set("Allow", "POST").end());

  // Arquivo de imagem ou vídeo de um projeto: só dentro da pasta dele ou da cópia isolada de um agente.
  app.get("/api/projetos/:id/midia", (req, res) => {
    const projeto = d.sessoes.get(req.params.id);
    if (!projeto) return void res.status(404).json({ erro: "Projeto não encontrado." });
    const caminho = typeof req.query.caminho === "string" ? req.query.caminho : "";
    if (!caminho || !tipoDoArquivo(caminho)) return void res.status(400).json({ erro: "Só arquivos de imagem ou vídeo." });
    const raizes = [projeto.projeto.pasta, ...projeto.agentes.map((a) => a.pastaEfetiva)];
    const arquivo = raizes
      .map((r) => {
        try {
          return dentroDaPasta(r, caminho);
        } catch {
          return undefined;
        }
      })
      .find((f) => f && existsSync(f) && statSync(f).isFile());
    if (!arquivo) return void res.status(404).json({ erro: "Arquivo não encontrado no projeto." });
    res.sendFile(arquivo, { dotfiles: "allow" });
  });

  // IA de imagem e de vídeo do projeto, salva no projetos.json.
  app.post("/api/projetos/:id/midia", (req, res) => {
    const s = d.sessoes.get(req.params.id);
    if (!s) return void res.status(404).json({ erro: "Projeto não encontrado." });
    const midia = { ...s.projeto.midia };
    for (const tipo of ["imagem", "video"] as const) {
      const v = req.body?.[tipo];
      if (v === undefined) continue;
      if (!PROVEDORES.includes(v)) return void res.status(400).json({ erro: `IA inválida para ${tipo === "imagem" ? "imagem" : "vídeo"}.` });
      midia[tipo] = v;
    }
    const lista = lerConfig<Projeto>("projetos.json");
    const salvo = lista.find((p) => p.id === s.projeto.id);
    if (salvo) {
      salvo.midia = midia;
      gravarConfig("projetos.json", lista);
    }
    s.projeto.midia = midia;
    s.emit("mudou");
    res.json(s.resumo());
  });
}
