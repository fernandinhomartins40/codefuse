// Liga o assistente de voz ao servidor: Fala, Vad e Cérebro (singletons), rotas /api/jarvis e o WebSocket /ws-voz.
import express from "express";
import type { WebSocket } from "ws";
import { lerConfigVoz, lerHistoricoJarvis, salvarConfigVoz, salvarHistoricoJarvis } from "../config.js";
import { apagarChaveDeepSeek, chaveDeepSeekValida, gravarChaveDeepSeek, lerChaveDeepSeek } from "../chaves.js";
import type { Transcritor } from "../voz/transcricao.js";
import type { EstadoAssistente, EstadoModeloVoz, EventoWs, PerfilResumo, PreferenciasAssistente } from "../tipos.js";
import { VOZES_PIPER, type Cerebro, type Fala, type MensagemSalva, type OpcoesCerebro, type OpcoesFala, type Vad, type VozPiper } from "./contratos.js";
import { criarFerramentas, type SessaoFerramentas } from "./ferramentas.js";
import { atenderVoz, quadroDeAudio } from "./conversa.js";

// shortcut: import dinâmico protegido enquanto algum dos módulos não existe; trocar por import normal quando existirem.
async function modulo<T>(nome: string): Promise<T | undefined> {
  try {
    return (await import(nome)) as T;
  } catch (e) {
    console.warn(`[jarvis] ${nome} indisponível: ${(e as Error).message}`);
    return undefined;
  }
}

const SEM_CHAVE = "Falta a chave do DeepSeek. Cadastre a chave nas preferências do assistente.";
const SEM_MODULO: EstadoModeloVoz = { estado: "erro", progresso: 0, erro: "Módulo indisponível neste painel." };
const MAX_FALAR = 1000;

export interface DepsJarvis {
  sessoes: Map<string, SessaoFerramentas>;
  resumoPerfis: () => PerfilResumo[];
  liberar: (projetoId: string) => void;
  transmitir: (e: EventoWs) => void;
  transcritor: Transcritor;
}

/** Preferências válidas do voz.json; valores estranhos voltam ao padrão. */
function preferencias(): PreferenciasAssistente {
  const c = lerConfigVoz();
  const voz = VOZES_PIPER.includes(c.voz as VozPiper) ? (c.voz as VozPiper) : "faber-medium";
  const velocidade = typeof c.velocidade === "number" && c.velocidade >= 0.5 && c.velocidade <= 2 ? c.velocidade : 1;
  const modeloAssistente = typeof c.modeloAssistente === "string" && c.modeloAssistente ? c.modeloAssistente : undefined;
  return { voz, velocidade, modeloAssistente };
}

export function montarJarvis(app: express.Express, d: DepsJarvis) {
  let fala: Fala | undefined;
  let vad: Vad | undefined;
  let cerebro: Cerebro | undefined;
  let criarCerebro: ((o: OpcoesCerebro) => Cerebro) | undefined;

  const ferramentas = criarFerramentas({ sessoes: d.sessoes, perfis: d.resumoPerfis, liberar: d.liberar });

  function estado(): EstadoAssistente {
    return {
      cerebro: criarCerebro !== undefined,
      temChaveDeepSeek: lerChaveDeepSeek() !== undefined,
      modelos: { fala: fala?.estado() ?? SEM_MODULO, vad: vad?.estado() ?? SEM_MODULO },
      preferencias: preferencias(),
    };
  }
  const avisar = () => d.transmitir({ tipo: "assistente", estado: estado() });
  const registrar = (onde: string) => (e: Error) => console.error(`[jarvis] ${onde}: ${e.message}`);

  function novoCerebro(): void {
    void cerebro?.encerrar().catch(registrar("encerrar"));
    cerebro = criarCerebro?.({
      ferramentas,
      chave: lerChaveDeepSeek, // lida a cada chamada; nunca logada
      modelo: preferencias().modeloAssistente,
      historicoSalvo: lerHistoricoJarvis<MensagemSalva>(),
      aoSalvarHistorico: salvarHistoricoJarvis,
    });
  }

  const pronto = (async () => {
    const [mf, mv, mc] = await Promise.all([
      modulo<{ criarFala(o?: OpcoesFala): Fala }>("../voz/fala.js"),
      modulo<{ criarVad(o?: { pastaModelos?: string }): Vad }>("../voz/vad.js"),
      modulo<{ criarCerebro(o: OpcoesCerebro): Cerebro }>("./cerebro.js"),
    ]);
    fala = mf?.criarFala({ voz: preferencias().voz });
    vad = mv?.criarVad();
    criarCerebro = mc?.criarCerebro;
    novoCerebro();
    // Pré-aquece sem travar a subida: a primeira frase não paga o carregamento.
    if (fala?.estado().estado === "pronto") fala.carregar().catch(registrar("fala"));
    if (vad?.estado().estado === "pronto") vad.carregar().catch(registrar("vad"));
    avisar();
  })();

  app.get("/api/jarvis/estado", async (_req, res) => {
    await pronto;
    res.json(estado());
  });

  app.post("/api/jarvis/preferencias", async (req, res) => {
    await pronto;
    const { voz, velocidade, modeloAssistente } = req.body ?? {};
    if (voz !== undefined && !VOZES_PIPER.includes(voz)) return void res.status(400).json({ erro: "Voz desconhecida." });
    if (velocidade !== undefined && !(typeof velocidade === "number" && velocidade >= 0.5 && velocidade <= 2)) {
      return void res.status(400).json({ erro: "Velocidade deve ficar entre 0,5 e 2." });
    }
    if (modeloAssistente !== undefined && !(typeof modeloAssistente === "string" && /^[\w.:-]{0,60}$/.test(modeloAssistente))) {
      return void res.status(400).json({ erro: "Modelo inválido." });
    }
    const antes = preferencias();
    salvarConfigVoz({
      ...(voz !== undefined && { voz }),
      ...(velocidade !== undefined && { velocidade }),
      ...(modeloAssistente !== undefined && { modeloAssistente: modeloAssistente || undefined }),
    });
    const depois = preferencias();
    if (depois.modeloAssistente !== antes.modeloAssistente) novoCerebro();
    if (fala && depois.voz !== fala.vozAtual()) {
      // trocarVoz baixa a voz se faltar; o estado novo vai pelo /ws quando terminar.
      fala.trocarVoz(depois.voz).catch(registrar("trocar voz")).finally(avisar);
    }
    avisar();
    res.json(estado());
  });

  // A chave vai direto para o Gerenciador de Credenciais; nunca é logada nem devolvida.
  app.post("/api/jarvis/chave", (req, res) => {
    const { chave, esquecer } = req.body ?? {};
    if (esquecer !== true && !chaveDeepSeekValida(chave)) return void res.status(400).json({ erro: "Chave em formato inválido. Ela começa com sk-." });
    try {
      if (esquecer === true) apagarChaveDeepSeek();
      else gravarChaveDeepSeek(chave);
    } catch {
      return void res.status(500).json({ erro: "Falha no Gerenciador de Credenciais do Windows." });
    }
    avisar();
    res.json({ ok: true });
  });

  app.post("/api/jarvis/baixar", async (_req, res) => {
    await pronto;
    for (const m of [fala, vad]) {
      if (m && m.estado().estado !== "pronto" && m.estado().estado !== "baixando") {
        m.baixar(avisar)
          .then(() => m.carregar())
          .catch(registrar("baixar"))
          .finally(avisar);
      }
    }
    avisar();
    res.status(202).json(estado());
  });

  // Avisos falados com a voz Piper: o servidor sintetiza, o painel toca.
  app.post("/api/jarvis/falar", async (req, res) => {
    await pronto;
    const texto = req.body?.texto;
    if (typeof texto !== "string" || !texto.trim() || texto.length > MAX_FALAR) return void res.status(400).json({ erro: "Texto inválido." });
    if (fala?.estado().estado !== "pronto") return void res.status(409).json({ erro: "A voz do assistente não está pronta." });
    try {
      const audio = await fala.sintetizar(texto, preferencias().velocidade);
      res.type("application/octet-stream").send(Buffer.from(quadroDeAudio(0, 0, audio)));
    } catch (e) {
      registrar("falar")(e as Error);
      res.status(500).json({ erro: "Falha na síntese de fala." });
    }
  });

  function conectar(ws: WebSocket): void {
    const c = atenderVoz({
      enviar: (dados) => {
        if (ws.readyState === ws.OPEN) ws.send(dados);
      },
      vad: () => vad,
      fala: () => fala,
      cerebro: () => cerebro,
      transcrever: async (a) => (await d.transcritor.transcrever(a, 16000)).texto,
      velocidade: () => preferencias().velocidade,
      impedimento: () => (!criarCerebro ? undefined : lerChaveDeepSeek() === undefined ? SEM_CHAVE : undefined),
    });
    ws.on("message", (dados, binario) => c.receber(dados as Buffer, binario));
    ws.on("close", c.fechar);
  }

  async function encerrar(): Promise<void> {
    await Promise.allSettled([cerebro?.encerrar(), fala?.descarregar()]);
  }

  return { pronto, conectar, encerrar };
}
