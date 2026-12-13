// RF-18: rotas /api/voz. Transcrição local, roteamento para o projeto e execução da intenção.
import express from "express";
import { query } from "@anthropic-ai/claude-agent-sdk";
import { perfilDoRoteador, type Perfil } from "../config.js";
import { ambienteDoPerfil, perfilLogado } from "../perfis.js";
import type { ProjetoSessoes } from "../sessoes.js";
import type { EventoWs, IntencaoVoz, RespostaVoz } from "../tipos.js";
import { criarTranscritor } from "./transcricao.js";
import { criarRoteador, pedidoDaVoz } from "./roteador.js";
import { consumoIa } from "./consumo.js";

const TAXA = 16000;
const MAX_SEGUNDOS = 60;
const MAX_BYTES = MAX_SEGUNDOS * TAXA * 4; // Float32 mono

export function rotasDeVoz(
  app: express.Express,
  d: { sessoes: Map<string, ProjetoSessoes>; perfis: Perfil[]; transmitir: (e: EventoWs) => void },
): { transcritor: ReturnType<typeof criarTranscritor> } {
  // Carrega sob demanda (1ª transcrição) ou pelo assistente quando a escuta contínua está ligada (montagem.ts, R5-03).
  const transcritor = criarTranscritor();
  const roteador = criarRoteador({
    // Cada pergunta ao Haiku conta no consumo de IA do dia.
    query: (...args: Parameters<typeof query>) => {
      consumoIa().registrar();
      return query(...args);
    },
    ambiente: () => {
      // O roteador usa o Haiku: só contas do Claude.
      const p = perfilDoRoteador(d.perfis.filter((x) => x.provedor === "claude"), perfilLogado);
      return p && perfilLogado(p) ? ambienteDoPerfil(p) : undefined;
    },
  });

  const nome = (id: string) => d.sessoes.get(id)?.projeto.nome ?? id;
  const lista = () => [...d.sessoes.values()].map((s) => s.resumo()); // já em ordem de prioridade

  function status(): string {
    const ps = lista();
    const nomes = (f: (s: string) => boolean) => ps.filter((p) => f(p.status)).map((p) => p.nome).join(", ");
    const precisa = nomes((s) => s === "aguardando_permissao" || s === "erro");
    const trabalhando = nomes((s) => s === "trabalhando");
    const frases = [precisa ? `Precisa de você: ${precisa}.` : "Nada pede sua atenção.", trabalhando ? `Trabalhando: ${trabalhando}.` : ""];
    return frases.filter(Boolean).join(" ");
  }

  /** Executa a intenção e devolve a frase curta do resultado. */
  function executar(i: IntencaoVoz, aberto?: string): { fala: string; projetoId?: string } {
    switch (i.tipo) {
      case "mensagem": {
        void d.sessoes.get(i.projetoId)?.enviar(i.texto);
        return { fala: `Enviado para ${nome(i.projetoId)}`, projetoId: i.projetoId };
      }
      case "permitir":
      case "negar": {
        const alvo = pedidoDaVoz(lista(), i.projetoId);
        if (alvo === "nenhum") return { fala: i.projetoId ? `${nome(i.projetoId)} não tem pedido pendente.` : "Nenhum pedido pendente." };
        if (alvo === "varios") return { fala: "Há mais de um pedido pendente. Diga o projeto." };
        d.sessoes.get(alvo.projeto.id)?.responderPermissao(alvo.pedidoId, i.tipo === "permitir");
        return { fala: `${i.tipo === "permitir" ? "Permitido" : "Negado"} em ${alvo.projeto.nome}`, projetoId: alvo.projeto.id };
      }
      case "parar": {
        const id = i.projetoId ?? aberto;
        const s = id ? d.sessoes.get(id) : undefined;
        if (!s) return { fala: "Diga qual projeto parar." };
        if (!s.ocupado) return { fala: `${s.projeto.nome} já está parado.`, projetoId: s.projeto.id };
        s.parar();
        return { fala: `${s.projeto.nome} parado.`, projetoId: s.projeto.id };
      }
      case "status":
        return { fala: status() };
      case "proximo":
        return { fala: "Próximo." }; // a fila de atenção fica no painel
      case "pergunta":
        return { fala: i.pergunta };
      case "nada":
        return { fala: "Não entendi. Tente de novo." };
    }
  }

  async function responder(texto: string, aberto: unknown, transcricao?: number): Promise<RespostaVoz> {
    const t0 = performance.now();
    const projetos = lista().map((p) => ({ id: p.id, nome: p.nome, status: p.status }));
    const abertoValido = typeof aberto === "string" && d.sessoes.has(aberto) ? aberto : undefined;
    const { intencao, origem } = await roteador.rotear(texto, { projetos, aberto: abertoValido });
    const roteamento = Math.round(performance.now() - t0);
    const { fala, projetoId } = executar(intencao, abertoValido);
    // Log de desenvolvimento do RF-18: tempos, sem o texto falado.
    console.log(`[voz] transcrição ${transcricao ?? "-"} ms, roteamento ${roteamento} ms (${origem}), ${intencao.tipo}${projetoId ? ` -> ${projetoId}` : ""}`);
    return { texto, intencao, fala, projetoId, ms: { transcricao, roteamento, origem } };
  }

  app.get("/api/voz/estado", (_req, res) => {
    res.json(transcritor.estadoModelo());
  });

  app.post("/api/voz/baixar", (_req, res) => {
    const avisar = () => d.transmitir({ tipo: "voz", modelo: transcritor.estadoModelo() });
    if (transcritor.estadoModelo().estado !== "pronto") {
      transcritor
        .baixarModelo(avisar)
        .then(() => transcritor.carregar())
        .catch((e: Error) => console.error(`[voz] ${e.message}`))
        .finally(avisar);
    }
    res.status(202).json(transcritor.estadoModelo());
  });

  app.post("/api/voz/transcrever", express.raw({ type: "application/octet-stream", limit: MAX_BYTES }), async (req, res) => {
    const corpo = req.body;
    if (!Buffer.isBuffer(corpo)) return void res.status(415).json({ erro: "Envie o áudio como application/octet-stream." });
    if (corpo.length === 0 || corpo.length % 4 !== 0) return void res.status(400).json({ erro: "Áudio inválido. Use Float32 mono 16 kHz." });
    const modelo = transcritor.estadoModelo();
    if (modelo.estado !== "pronto") {
      const erro = modelo.estado === "baixando" ? "O modelo de voz ainda está baixando." : "Modelo de voz ausente. Baixe o modelo.";
      return void res.status(409).json({ erro });
    }
    // Copia para um buffer alinhado: o Buffer do Node pode começar em offset ímpar.
    const amostras = new Float32Array(corpo.buffer.slice(corpo.byteOffset, corpo.byteOffset + corpo.length));
    for (const a of amostras) {
      if (!Number.isFinite(a) || Math.abs(a) > 8) return void res.status(400).json({ erro: "Áudio inválido. Use Float32 mono 16 kHz." });
    }
    try {
      const t = await transcritor.transcrever(amostras, TAXA);
      res.json(await responder(t.texto, req.query.aberto, t.ms));
    } catch (e) {
      console.error(`[voz] ${(e as Error).message}`);
      res.status(500).json({ erro: "Falha na transcrição. Tente de novo." });
    }
  });

  app.post("/api/voz/comando", async (req, res) => {
    const texto = req.body?.texto;
    if (typeof texto !== "string" || texto.length > 2000) return void res.status(400).json({ erro: "Texto inválido." });
    res.json(await responder(texto, req.body?.aberto));
  });

  app.use("/api/voz", (erro: { type?: string }, _req: express.Request, res: express.Response, next: express.NextFunction) => {
    if (erro?.type === "entity.too.large") return void res.status(413).json({ erro: `Áudio longo demais. O limite é ${MAX_SEGUNDOS} segundos.` });
    next(erro);
  });
  return { transcritor }; // o assistente de voz usa o mesmo motor
}
