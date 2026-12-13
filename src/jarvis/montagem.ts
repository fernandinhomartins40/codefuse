// Liga o assistente de voz ao servidor: Fala, Vad e Cérebro (singletons), rotas /api/jarvis e o WebSocket /ws-voz.
import express from "express";
import type { WebSocket } from "ws";
import { type ConfigVoz, lerConfigVoz, lerHistoricoJarvis, migrarVoz, salvarConfigVoz, salvarHistoricoJarvis } from "../config.js";
import {
  apagarChaveDeepSeek,
  apagarChaveFusai,
  chaveDeepSeekValida,
  chaveFusaiValida,
  gravarChaveDeepSeek,
  gravarChaveFusai,
  lerChaveDeepSeek,
  lerChaveFusai,
} from "../chaves.js";
import type { Transcritor } from "../voz/transcricao.js";
import type { EstadoAssistente, EventoWs, PerfilResumo, PreferenciasAssistente } from "../tipos.js";
import { VOZ_PADRAO, VOZES, type Cerebro, type MensagemSalva, type Voz } from "./contratos.js";
import { criarFala } from "../voz/fala.js";
import { criarVad } from "../voz/vad.js";
import { criarLocutor, rotasDoLocutor } from "../voz/locutor.js";
import { consumoIa } from "../voz/consumo.js";
import { FUSAI } from "../ia.js";
import type { Coordenador } from "../coordenador.js";
import { criarCerebro, retrato } from "./cerebro.js";
import { criarComandos, criarFuseco } from "./comandos.js";
import { criarFerramentas, type SessaoFerramentas } from "./ferramentas.js";
import { atenderVoz, quadroDeAudio } from "./conversa.js";

const MAX_FALAR = 1000;
export const MAX_CONEXOES_VOZ = 4;

export interface DepsJarvis {
  sessoes: Map<string, SessaoFerramentas>;
  resumoPerfis: () => PerfilResumo[];
  liberar: (projetoId: string) => void;
  transmitir: (e: EventoWs) => void;
  transcritor: Transcritor;
  coordenador: Coordenador;
}

/** Preferências válidas do voz.json; valores estranhos voltam ao padrão. */
function preferencias(): PreferenciasAssistente {
  const c = lerConfigVoz() as ConfigVoz & { sempreOuvindo?: unknown; palavraAtivacao?: unknown; janelaConversaS?: unknown };
  const voz = VOZES.includes(c.voz as Voz) ? (c.voz as Voz) : VOZ_PADRAO;
  const velocidade = typeof c.velocidade === "number" && c.velocidade >= 0.5 && c.velocidade <= 2 ? c.velocidade : 1;
  const modeloAssistente = typeof c.modeloAssistente === "string" && c.modeloAssistente ? c.modeloAssistente : undefined;
  const sempreOuvindo = c.sempreOuvindo !== false;
  const palavraAtivacao = palavraValida(c.palavraAtivacao) ? c.palavraAtivacao.trim() : "Fuseco";
  const janelaConversaS = janelaValida(c.janelaConversaS) ? c.janelaConversaS : 10;
  return { voz, velocidade, modeloAssistente, sempreOuvindo, palavraAtivacao, janelaConversaS };
}

const palavraValida = (p: unknown): p is string => typeof p === "string" && /^[\p{L}' -]{2,30}$/u.test(p.trim());
const janelaValida = (s: unknown): s is number => typeof s === "number" && s >= 5 && s <= 120;

export function montarJarvis(app: express.Express, d: DepsJarvis) {
  const atualizou = migrarVoz();
  const fala = criarFala({ voz: preferencias().voz });
  const locutor = criarLocutor();
  // Trechos de outra voz (TV, gente ao redor) param aqui, antes da transcrição, se o dono ensinou a voz dele.
  const vad = criarVad({ aceitarTrecho: locutor.aceitar });

  const ferramentas = criarFerramentas({ sessoes: d.sessoes, perfis: d.resumoPerfis, liberar: d.liberar, coordenador: d.coordenador });

  function estado(): EstadoAssistente {
    return {
      cerebro: true,
      temChaveDeepSeek: lerChaveDeepSeek() !== undefined,
      temChaveFusai: lerChaveFusai() !== undefined,
      modelos: { fala: fala.estado(), vad: vad.estado() },
      preferencias: preferencias(),
      locutor: locutor.estado(),
      chamadasIaHoje: consumoIa().hoje(),
    };
  }
  const avisar = () => d.transmitir({ tipo: "assistente", estado: estado() });
  const registrar = (onde: string) => (e: Error) => console.error(`[jarvis] ${onde}: ${e.message}`);

  const novoCerebro = () =>
    criarCerebro({
      ferramentas,
      chave: lerChaveDeepSeek, // lida a cada chamada; nunca logada
      reserva: { ...FUSAI, chave: lerChaveFusai }, // só sem a chave do DeepSeek
      contexto: () => [retrato(ferramentas), ultimasLocais().length ? `Últimas falas resolvidas no painel:\n${ultimasLocais().join("\n")}` : ""].filter(Boolean).join("\n"),
      aoChamar: () => {
        consumoIa().registrar();
        avisar();
      },
      modelo: preferencias().modeloAssistente,
      historicoSalvo: lerHistoricoJarvis<MensagemSalva>(),
      aoSalvarHistorico: salvarHistoricoJarvis,
    });
  let cerebro = novoCerebro();
  // Comandos conhecidos se resolvem aqui, sem IA; só o resto chega ao cérebro.
  const { fuseco, ultimasLocais } = criarFuseco(
    () => cerebro,
    criarComandos({
      projetos: ferramentas.projetos,
      plano: (id) => d.coordenador.estadoPlano(id),
      pedir: ferramentas.pedirAoCoordenador!,
      responderPermissao: ferramentas.responderPermissao,
      parar: ferramentas.parar,
    }),
  );
  rotasDoLocutor(app, locutor, () => avisar());
  // Quem veio da versão anterior já usava voz: baixa a Rafael sozinho (~330 MB); até lá fala a voz do navegador.
  if (atualizou && fala.estado().estado !== "pronto") fala.baixar(avisar).catch(registrar("baixar a voz")).finally(avisar);

  // Carrega sem travar: a primeira fala não paga o carregamento. São ~0,8 GB, então só quando a voz vai ser usada.
  const aquecer = () => {
    if (fala.estado().estado === "pronto") fala.carregar().catch(registrar("fala"));
    if (d.transcritor.estadoModelo().estado === "pronto") d.transcritor.carregar().catch(registrar("transcrição"));
  };
  // R5-03: na subida, só com a escuta contínua ligada; senão, quando o microfone liga (aquecer em conversa.ts).
  if (preferencias().sempreOuvindo) {
    aquecer();
    if (vad.estado().estado === "pronto") vad.carregar().catch(registrar("vad"));
  }

  app.get("/api/jarvis/estado", (_req, res) => {
    res.json(estado());
  });

  app.post("/api/jarvis/preferencias", async (req, res) => {
    const { voz, velocidade, modeloAssistente, sempreOuvindo, palavraAtivacao, janelaConversaS } = req.body ?? {};
    if (voz !== undefined && !VOZES.includes(voz)) return void res.status(400).json({ erro: "Voz desconhecida." });
    if (velocidade !== undefined && !(typeof velocidade === "number" && velocidade >= 0.5 && velocidade <= 2)) {
      return void res.status(400).json({ erro: "Velocidade deve ficar entre 0,5 e 2." });
    }
    if (modeloAssistente !== undefined && !(typeof modeloAssistente === "string" && /^[\w.:-]{0,60}$/.test(modeloAssistente))) {
      return void res.status(400).json({ erro: "Modelo inválido." });
    }
    if (sempreOuvindo !== undefined && typeof sempreOuvindo !== "boolean") return void res.status(400).json({ erro: "Valor inválido." });
    if (palavraAtivacao !== undefined && !palavraValida(palavraAtivacao)) {
      return void res.status(400).json({ erro: "A palavra de ativação deve ter de 2 a 30 letras." });
    }
    if (janelaConversaS !== undefined && !janelaValida(janelaConversaS)) {
      return void res.status(400).json({ erro: "O tempo de conversa deve ficar entre 5 e 120 segundos." });
    }
    const antes = preferencias();
    // ConfigVoz (config.ts) não lista os campos da ativação; o voz.json guarda o que vier.
    salvarConfigVoz({
      ...(sempreOuvindo !== undefined && { sempreOuvindo }),
      ...(palavraAtivacao !== undefined && { palavraAtivacao: palavraAtivacao.trim() }),
      ...(janelaConversaS !== undefined && { janelaConversaS }),
      ...(voz !== undefined && { voz }),
      ...(velocidade !== undefined && { velocidade }),
      ...(modeloAssistente !== undefined && { modeloAssistente: modeloAssistente || undefined }),
    });
    const depois = preferencias();
    if (depois.modeloAssistente !== antes.modeloAssistente) {
      void cerebro.encerrar().catch(registrar("encerrar"));
      cerebro = novoCerebro();
    }
    if (depois.voz !== fala.vozAtual()) {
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

  // Chave da Fusai (reserva, só sem a do DeepSeek): as mesmas regras, direto para o cofre.
  app.post("/api/jarvis/chave-fusai", (req, res) => {
    const { chave, esquecer } = req.body ?? {};
    if (esquecer !== true && !chaveFusaiValida(chave)) return void res.status(400).json({ erro: "Chave em formato inválido. Ela começa com fai_." });
    try {
      if (esquecer === true) apagarChaveFusai();
      else gravarChaveFusai(chave);
    } catch {
      return void res.status(500).json({ erro: "Falha no Gerenciador de Credenciais do Windows." });
    }
    avisar();
    res.json({ ok: true });
  });

  app.post("/api/jarvis/baixar", (_req, res) => {
    for (const m of [fala, vad]) {
      if (m.estado().estado !== "pronto" && m.estado().estado !== "baixando") {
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
    const texto = req.body?.texto;
    if (typeof texto !== "string" || !texto.trim() || texto.length > MAX_FALAR) return void res.status(400).json({ erro: "Texto inválido." });
    if (fala.estado().estado !== "pronto") return void res.status(409).json({ erro: "A voz do Fuseco não está pronta." });
    try {
      const audio = await fala.sintetizar(texto, preferencias().velocidade);
      res.type("application/octet-stream").send(Buffer.from(quadroDeAudio(0, 0, audio)));
    } catch (e) {
      registrar("falar")(e as Error);
      res.status(500).json({ erro: "Falha na síntese de fala." });
    }
  });

  // R5-02: cada conexão com microfone custa memória e CPU no laço principal; o uso real é 1 ou 2 (app e navegador).
  let conexoes = 0;
  function conectar(ws: WebSocket): void {
    if (conexoes >= MAX_CONEXOES_VOZ) return void ws.close(1013, "Conexões de voz demais.");
    conexoes++;
    ws.once("close", () => conexoes--);
    const c = atenderVoz({
      enviar: (dados) => {
        if (ws.readyState === ws.OPEN) ws.send(dados);
      },
      vad: () => vad,
      fala: () => fala,
      cerebro: () => fuseco,
      transcrever: async (a) => (await d.transcritor.transcrever(a, 16000)).texto,
      velocidade: () => preferencias().velocidade,
      impedimento: () => undefined, // sem chave os comandos locais funcionam; o cérebro avisa quando precisa dela
      ativacao: () => {
        const p = preferencias();
        return { palavra: p.palavraAtivacao, janelaMs: p.janelaConversaS * 1000 };
      },
      aquecer,
    });
    ws.on("message", (dados, binario) => c.receber(dados as Buffer, binario));
    ws.on("close", c.fechar);
  }

  async function encerrar(): Promise<void> {
    await Promise.allSettled([cerebro.encerrar(), fala.descarregar()]);
  }

  return { conectar, encerrar, avisar };
}
