// Contrato entre servidor (src/) e painel (web/). Só tipos: o painel importa com `import type`.
import type { Voz } from "./jarvis/contratos.js";
import type { Provedor } from "./motores/contrato.js";
export type { Provedor };

export type Status =
  | "parado" // nunca rodou ou foi interrompido
  | "trabalhando"
  | "aguardando_permissao"
  | "pronto"
  | "pausado_limite"
  | "em_espera" // RF-17: conta acima de 80% e projeto de prioridade menor; a fila espera
  | "erro";

export type Cobranca = "assinatura" | "api"; // RF-16

/** Quem fala numa entrada: a IA (pelo provedor), você, o coordenador (orquestrador do projeto) ou o sistema. */
export type Autor = Provedor | "voce" | "coordenador" | "sistema";

/**
 * Uma entrada do log de um agente. O texto passa por ocultarSegredos antes de entrar: chave, token ou senha
 * nunca chegam ao log, ao data/ nem ao painel.
 * estado.json antigo não tinha autor: migrarEstado (config.ts) preenche pelo tipo e pelo provedor do agente.
 */
export interface EntradaLog {
  tipo: "voce" | "claude" | "ferramenta" | "sistema"; // "claude" = resposta do agente, de qualquer provedor
  autor: Autor; // "claude" e "ferramenta": o provedor do agente; "voce": você ou o coordenador; "sistema": o codefuse
  texto: string;
  quando: number; // epoch ms
  arquivo?: string; // só em "ferramenta": o arquivo que a ferramenta tocou, como o motor mandou
  para?: "coordenador"; // só em "voce": a mensagem foi ao coordenador, não à IA do agente
  passo?: PassoTrabalho; // só em "ferramenta": o que ela fez e no que deu
}

export type AcaoPasso = "ler" | "editar" | "criar" | "rodar" | "procurar" | "web" | "midia" | "tarefas" | "ajudante" | "pensar" | "outra";

/** Um passo de trabalho, igual para as três IAs (passos.ts). Começa "fazendo" e muda quando a ferramenta responde. */
export interface PassoTrabalho {
  id: string;
  acao: AcaoPasso;
  alvo?: string; // arquivo, comando, busca
  outros?: number; // quantos arquivos além do alvo
  estado: "fazendo" | "ok" | "erro";
  fim?: number; // epoch ms
  mais?: number; // linhas
  menos?: number;
  ajudante?: { passos: number; acao: AcaoPasso; alvo?: string }; // só em "ajudante": quantos passos ele já deu e o último
  trecho?: string; // linhas "+" e "-" da mudança, ou o fim da saída do comando
}

/**
 * Linha do tempo do projeto: as entradas de todos os agentes juntas, em ordem de chegada (quando crescente).
 * Uma entrada pode voltar com o mesmo n: é o passo que terminou, e a nova vale no lugar da antiga.
 * Guardada em data/linha-do-tempo.json (projeto -> lista), só as últimas MAX_LINHA (300) por projeto.
 * Sem o arquivo (estado antigo), começa com os logs salvos dos agentes juntados por quando.
 */
export interface EntradaLinha extends EntradaLog {
  n: number; // sequência do projeto, crescente: junta a rota e o socket sem repetir (descarte n <= o último visto)
  agente: Provedor; // conversa onde a entrada aconteceu; em "voce", o agente que recebeu a mensagem
  detalhe: boolean; // true nas ferramentas: o painel mostra recolhido
}

export type EstadoTarefa = "falta" | "fazendo" | "feito" | "bloqueado";

/** Uma etapa do portão (lint, tipos, testes, build). saida: o fim do que o comando escreveu, para mostrar o erro. */
export interface EtapaPortao {
  nome: string;
  ok: boolean;
  ms: number;
  erro?: string;
  saida?: string;
}

/** O que o portão deu numa pasta; quando: epoch ms do fim. */
export interface ResultadoPortao {
  etapas: EtapaPortao[];
  quando: number;
}

/** Estado do trabalho de uma tarefa no ramo do plano: enviada = já foi por push para a main. */
export interface EstadoJuncao {
  estado: "pendente" | "juntada" | "conflito" | "enviada";
  commit?: string;
  ramo?: string;
}

/** Uma tarefa do plano do projeto, em data/plano.json (projeto -> lista). Editada à mão pela aba Plano. */
export interface Tarefa {
  id: string;
  titulo: string;
  provedor?: Provedor; // IA responsável; sem ela, ninguém foi escolhido
  estado: EstadoTarefa;
  motivo?: string; // só em "bloqueado"
  resultado?: string; // o que a IA disse que fez, numa linha (relato do fim da tarefa)
  plano?: string; // tarefas do mesmo pedido têm o mesmo plano; sem ele (antigas), a tela junta as criadas no mesmo instante
  pedido?: string; // o que o dono pediu, para o título do plano
  depende?: string[]; // ids das tarefas que terminam antes
  instrucao?: string; // o que o coordenador pediu à IA: Resolver manda de novo, mesmo depois de o plano fechar
  // Campos do orquestrador novo (src/orquestra/). Todos opcionais: planos já salvos continuam valendo.
  objetivo?: string; // para que serve a tarefa, numa frase
  area?: string[]; // pastas e arquivos que a tarefa pode mexer
  criterio?: string; // critério de pronto
  naoTocar?: string[]; // pastas e arquivos que a tarefa não pode mexer
  verificacao?: string; // como conferir que ficou pronto
  portao?: ResultadoPortao; // última passada de lint/tipos/testes/build na cópia da tarefa
  juncao?: EstadoJuncao; // onde o trabalho está no ramo do plano
  custo?: { tokens?: number; usd?: number }; // gasto da tarefa somado pelas IAs
  decisao?: string; // o que o supervisor decidiu quando a tarefa travou
  criadaEm: number; // epoch ms
  atualizadaEm: number;
}

export interface PermissaoResumo {
  id: string;
  ferramenta: string; // ex.: "Bash"
  resumo: string; // comando ou caminho, para ler antes de aprovar
  podeSempre: boolean; // o motor sabe lembrar: dá para "Sempre neste projeto"
}

/** Uma IA do projeto (Claude, Codex ou Antigravity), com conta, conversa, fila e permissões próprias. */
export interface AgenteResumo {
  provedor: Provedor;
  perfil: string; // id da conta, do mesmo provedor
  status: Status;
  atividade: string;
  ultimoResumo: string;
  atualizadoEm: number;
  permissoes: PermissaoResumo[];
  log: EntradaLog[]; // últimas 30
  filaPendente: number;
  pausadoAte?: number;
  sessionId?: string;
  cobranca: Cobranca;
  temChave: boolean;
  pasta: string; // onde o agente trabalha: a cópia isolada ou a pasta do projeto
  isolado: boolean; // trabalha numa cópia isolada (git worktree, branch codefuse/<projeto>-<provedor>)
  desde?: number; // começo do turno em andamento, epoch ms
  arquivo?: string; // arquivo em que mexe agora: o da última ferramenta do turno em andamento (quadro Equipe agora)
}

/**
 * Campos antigos (perfil, sessionId, log, filaPendente, pausadoAte, cobranca, temChave, ultimoResumo) vêm do
 * agente principal (o primeiro). status é o mais urgente entre os agentes; atividade e permissoes juntam todos.
 */
export interface ProjetoResumo {
  id: string;
  nome: string;
  pasta: string;
  prioridade: number;
  perfil: string; // id do perfil
  status: Status;
  sessionId?: string;
  atividade: string; // uma linha para a lista: "Editando checkout.ts", última linha do erro, etc.
  ultimoResumo: string;
  atualizadoEm: number; // epoch ms da última mudança de status
  pausadoAte?: number; // epoch ms
  filaPendente: number;
  permissoes: PermissaoResumo[];
  log: EntradaLog[]; // últimas 30 entradas
  cobranca: Cobranca;
  temChave: boolean; // há chave de API no Gerenciador de Credenciais; a chave nunca sai do servidor
  agentes: AgenteResumo[];
  midia?: { imagem: Provedor; video: Provedor }; // IA que faz imagem e vídeo para as outras (gerar_imagem, gerar_video)
  orquestradorNovo?: boolean; // chaves do orquestrador novo (POST /api/projetos/:id/orquestrador)
  pushAutomatico?: boolean;
}

export interface PerfilResumo {
  id: string;
  nome: string;
  provedor: Provedor;
  pasta: string;
  logado: boolean | null; // null: o provedor não tem arquivo de login para conferir
  usoPercentual?: number; // 0-100; só exibição, nunca usado para escolher conta
  email?: string; // quem está logado, dito pelo programa da IA; só na tela, nunca em log
  plano?: string; // "pro", "max", "plus"...
  padrao?: boolean; // conta que o dono marcou para projetos novos desta IA
}

// ---------- Cartões do Fuseco ----------

export interface OpcaoCartao {
  id: string;
  rotulo: string;
  detalhe?: string;
  ia?: Provedor; // mostra a cor da IA
  marcada?: boolean; // em "varias", já vem escolhida
  desligada?: boolean;
}

/** Uma escolha que o Fuseco põe na tela. Responde-se com um toque ou falando o nome da opção. */
export interface Cartao {
  id: string;
  titulo: string;
  detalhe?: string;
  linhas?: string[]; // só leitura: as tarefas de um plano
  opcoes: OpcaoCartao[];
  varias?: boolean; // marca várias e confirma
  confirmar?: string; // texto do botão de confirmar ("varias" e "campo")
  pasta?: string; // texto do botão que abre a escolha de pasta do computador
  inicio?: string; // onde o navegador de pastas começa (no celular; no app é a janela do Windows)
  campo?: string; // rótulo do campo de texto
}

export interface EstadoCompleto {
  perfis: PerfilResumo[];
  projetos: ProjetoResumo[];
}

export type MotivoAtencao = "permissao" | "pronto" | "erro" | "espera" | "limite" | "plano"; // plano: o coordenador fala, o texto já vem pronto

/** Mensagens do servidor no WebSocket /ws. */
export type EventoWs =
  | ({ tipo: "estado" } & EstadoCompleto) // enviado ao conectar
  | { tipo: "projeto"; projeto: ProjetoResumo }
  | { tipo: "linha"; projetoId: string; novas: EntradaLinha[] } // entradas novas da linha do tempo; ao conectar, use a rota
  | { tipo: "parcial"; projetoId: string; agente: Provedor; texto: string } // o que a IA está escrevendo agora, desde o começo do bloco; "" quando acabou
  | { tipo: "perfis"; perfis: PerfilResumo[] }
  | { tipo: "plano"; projetoId: string; tarefas: Tarefa[]; resumo: string; aguardando?: boolean } // o plano inteiro depois de cada mudança; aguardando: o coordenador espera o ok
  | { tipo: "login"; perfil: string; fim: true } // a janela de login da conta fechou ou o login foi detectado; não vem ao cancelar
  | { tipo: "atencao"; projetoId: string; motivo: MotivoAtencao; texto: string; provedor?: Provedor } // provedor: agente que pediu
  | { tipo: "voz"; modelo: EstadoModeloVoz } // RF-18: progresso do download do modelo
  | { tipo: "assistente"; estado: EstadoAssistente } // assistente de voz: downloads e preferências
  | { tipo: "mapa"; projetoId: string; commit?: string; geradoEm: number }; // .fuseco/mapa.md novo ou atualizado; o texto vem de GET /api/projetos/:id/mapa

/** RF-18: modelo local de transcrição. */
export interface EstadoModeloVoz {
  estado: "ausente" | "baixando" | "pronto" | "erro";
  progresso: number; // 0-100
  erro?: string;
}

/** RF-18: o que o roteador entendeu da fala. "pergunta": ambíguo, a próxima fala responde. */
export type IntencaoVoz =
  | { tipo: "mensagem"; projetoId: string; texto: string }
  | { tipo: "permitir" | "negar" | "parar"; projetoId?: string }
  | { tipo: "status" | "proximo" }
  | { tipo: "pergunta"; pergunta: string }
  | { tipo: "nada" }; // fala vazia ou não entendida

export interface RespostaVoz {
  texto: string; // transcrição (ou o texto recebido)
  intencao: IntencaoVoz;
  fala: string; // frase curta para mostrar e, se for o caso, falar: "Enviado para Financeiro"
  projetoId?: string; // projeto afetado, quando houver
  ms: { transcricao?: number; roteamento: number; origem: "regra" | "ia" };
}

// ---------- Assistente de voz ----------

/** Modelo que uma IA oferece na conta do dono. */
export interface ModeloIa {
  id: string;
  nome: string;
  esforcos: string[]; // níveis de raciocínio, do menor para o maior; vazio: não tem
  padrao?: boolean; // o que ela usa quando nada foi escolhido
}
export interface AjusteIa {
  modelo?: string; // sem ele: o padrão da própria IA
  esforco?: string;
}
/** config/ias.json */
export interface AjustesIas {
  semPedir: boolean; // as IAs editam e rodam comandos sem pedir permissão
  ias: Record<Provedor, AjusteIa>;
}

/** O que o Fuseco aprendeu de um projeto (data/memoria.json). Cabe em uns 150 tokens. */
export interface MemoriaProjeto {
  sobre: string; // o que é, numa linha
  fatos: string[]; // "[dono] ..." quando foi o dono que mandou lembrar: nunca some sozinho
  termos: string[]; // nomes próprios, para a fala sair escrita certo
  visto: number; // até onde da linha do tempo ele já aprendeu
  em: number; // última vez que aprendeu; 0: ainda não conhece
}

/** Crédito do DeepSeek, a IA do Fuseco e do coordenador. Valores de gasto em US$. */
export interface CreditoIa {
  saldo?: number; // sem ele: sem chave ou ainda não lido
  moeda?: string; // "USD" ou "CNY"
  pouco: boolean; // hora de pôr crédito
  hoje: number;
  mes: number; // últimos 30 dias
  chamadasHoje: number;
}

/** Preferências do assistente em config/voz.json. */
export interface PreferenciasAssistente {
  voz: Voz;
  velocidade: number; // 0.5 a 2; 1 = normal
  modeloAssistente?: string; // vazio: o padrão do cérebro
  sempreOuvindo: boolean; // microfone ligado ao abrir o painel, esperando a palavra de ativação; padrão true
  palavraAtivacao: string; // padrão "Fuseco"
  janelaConversaS: number; // segundos aceitando a próxima fala sem a palavra; padrão 10
}

export interface EstadoAssistente {
  cerebro: boolean; // módulo do cérebro carregado
  temChaveDeepSeek: boolean; // a chave fica no Gerenciador de Credenciais e nunca sai do servidor
  temChaveFusai: boolean; // reserva paga: sem a chave do DeepSeek ou quando ele falha
  chavesGratis: Record<"nvidia" | "groq" | "openrouter", boolean>; // reserva grátis da voz; nunca recebe código
  temChaveTranscricao: boolean; // Groq ou OpenAI; sem ela a transcrição é a local
  temChaveGoogle: boolean; // Google AI Studio, para as vozes Gemini; sem ela fala a voz local
  modelos: { fala: EstadoModeloVoz; vad: EstadoModeloVoz }; // ~21 MB a voz, ~2 MB a detecção de fala
  preferencias: PreferenciasAssistente;
  /** Verificação de locutor ("Ensinar minha voz"): só a impressão da voz fica em data/locutor.json. */
  locutor: import("./voz/locutor.js").EstadoLocutor;
  /** Pedidos à IA paga feitos pela voz hoje (cérebro e roteador). Em espera, zero. */
  chamadasIaHoje: number;
  credito: CreditoIa;
}

/** parado = microfone desligado; em_espera = escuta só local esperando a palavra; ouvindo = esperando o pedido. */
export type FaseAssistente = "parado" | "em_espera" | "ouvindo" | "pensando" | "falando";

/** Mensagens JSON do painel no WebSocket /ws-voz. O microfone vai em quadros binários Float32 16 kHz mono. */
export type MensagemVozPainel =
  | { tipo: "conversa"; ligada: boolean } // liga ou desliga o microfone contínuo; começa esperando a palavra de ativação
  | { tipo: "ativar" } // entra no modo conversa sem dizer a palavra
  | { tipo: "fimFala" } // segundo toque no microfone: entrega já o que a pessoa falou
  | { tipo: "texto"; texto: string } // mensagem digitada, ou fala do push-to-talk que o roteador não resolveu
  | { tipo: "parar" } // parar de falar
  | { tipo: "esquecer" } // nova conversa
  | { tipo: "escolha"; cartao: string; opcoes: string[]; texto?: string } // toque no cartão; texto: o campo, ou a pasta com opcoes ["pasta"]
  | { tipo: "fecharCartao" }
  | { tipo: "projetoNaTela"; projetoId?: string }; // "arruma o login" sem dizer o projeto vale para ele

/**
 * Mensagens JSON do servidor no /ws-voz. O áudio de cada frase vai em quadro binário:
 * cabeçalho de 12 bytes (Uint32 little-endian: id da resposta, índice da frase, taxa em Hz) e PCM Float32 mono.
 */
export type MensagemVozServidor =
  | { tipo: "estado"; fase: FaseAssistente }
  | { tipo: "interromper" } // pare de tocar já
  | { tipo: "voce"; texto: string; corrige?: boolean } // corrige: a mesma fala, já consertada
  | { tipo: "assistente"; id: number; texto: string; audio: boolean; erro?: boolean } // audio false: o painel fala com speechSynthesis
  | { tipo: "abrir"; projetoId: string } // o dono pediu para ver o projeto
  | { tipo: "cartao"; cartao: Cartao | null } // escolha na tela; null: saiu
  | { tipo: "erro"; texto: string }; // o modo conversa não pôde seguir

/**
 * API HTTP (corpo JSON; erro responde { erro: string } com 4xx):
 * GET  /api/estado                          -> EstadoCompleto
 * POST /api/projetos/:id/mensagem           { texto }   sem agente: vai ao coordenador (propõe o plano e espera o ok)
 * POST /api/projetos/:id/coordenador/comecar             o dono aprovou o plano proposto (409 se nenhum espera)
 * POST /api/projetos/:id/permissao/:pid     { permitir: boolean, sempre?: boolean }
 * POST /api/projetos/:id/parar
 * POST /api/projetos/:id/perfil             { perfil }   (409 se trabalhando)
 * POST /api/projetos/:id/nova-conversa                   (409 se trabalhando)
 * POST /api/projetos/:id/cobranca           { modo: Cobranca, chave?: string, esquecer?: boolean }  (409 se trabalhando)
 * POST /api/projetos/:id/liberar                         "Rodar mesmo assim" (409 se não está em espera)
 *   As rotas acima agem no agente principal. Por agente: /api/projetos/:id/agentes/:provedor/<mensagem|permissao/:pid|
 *   parar|perfil|nova-conversa|cobranca|liberar>. A troca de conta só aceita conta do mesmo provedor (400).
 * POST   /api/projetos/:id/agentes          NovoAgente -> ProjetoResumo  (409 se o provedor já está no projeto)
 * DELETE /api/projetos/:id/agentes/:provedor                (409 se trabalhando; 400 se for o único agente)
 * POST   /api/projetos/:id/agentes/:provedor/juntar         git merge do branch da cópia isolada na pasta principal
 *                                           -> { ok, arquivos }  (409 { erro, arquivos } se a pasta principal tem
 *                                           mudanças ou há conflito; o merge é desfeito, nada fica pela metade)
 * POST   /api/projetos/:id/agentes/:provedor/descartar-copia   remove a cópia isolada e o branch (409 se trabalhando)
 * GET  /api/projetos/:id/midia?caminho=<arquivo>  imagem ou vídeo do projeto (ou da cópia isolada); 400 outro tipo, 404 fora
 * POST /api/projetos/:id/midia              { imagem?: Provedor, video?: Provedor } -> ProjetoResumo  IA de mídia do projeto
 * POST /mcp                                 MCP local (gerar_imagem, gerar_video), Authorization: Bearer <chave do agente>
 * GET  /api/projetos/:id/linha              -> { entradas: EntradaLinha[] }  linha do tempo do projeto (404 sem projeto)
 * GET  /api/projetos/:id/memoria            -> MemoriaProjeto  o que o Fuseco sabe do projeto
 * POST /api/projetos/:id/memoria            { sobre?, fatos? } -> MemoriaProjeto; { aprender: true } lê a apresentação de novo
 * GET  /api/ias                             -> AjustesIas   POST: muda semPedir ou o modelo e o esforço de uma IA
 * GET  /api/ias/:provedor/modelos           -> { modelos: ModeloIa[] }  perguntados à própria IA
 * GET  /api/voz/estado                      -> EstadoModeloVoz
 * POST /api/voz/baixar                      baixa o modelo (~490 MB); progresso no evento WebSocket "voz"
 * POST /api/voz/transcrever?aberto=<id>     corpo application/octet-stream: Float32 16 kHz mono, até 60 s -> RespostaVoz
 * POST /api/voz/comando                     { texto, aberto? } -> RespostaVoz
 * GET  /api/jarvis/estado                   -> EstadoAssistente
 * POST /api/jarvis/preferencias             Partial<PreferenciasAssistente> -> EstadoAssistente (a voz troca na hora)
 * POST /api/jarvis/chave                    { chave } ou { esquecer: true }   chave do DeepSeek, direto para o cofre
 * POST /api/jarvis/chave-fusai              { chave } ou { esquecer: true }   chave da Fusai (reserva), direto para o cofre
 * POST /api/jarvis/chave-transcricao        { chave } ou { esquecer: true }   Groq (gsk_) ou OpenAI (sk-); testa antes de guardar no cofre
 * POST /api/jarvis/baixar                   baixa a voz e a detecção de fala que faltarem; progresso no evento "assistente"
 * POST /api/jarvis/falar                    { texto } -> quadro de áudio (application/octet-stream); 409 se a voz não está pronta
 * WS   /ws-voz                              conversa por voz (MensagemVozPainel e MensagemVozServidor)
 *
 * Gestão pela interface (nada de editar JSON na mão):
 * POST   /api/projetos                      NovoProjeto -> ProjetoResumo   (400 pasta inexistente, 409 id repetido)
 * PATCH  /api/projetos/:id                  Partial<NovoProjeto> sem perfil (troca de conta segue em /perfil) (409 se trabalhando)
 * POST   /api/projetos/:id/orquestrador     { orquestradorNovo?, pushAutomatico? } -> { orquestradorNovo, pushAutomatico }
 * GET    /api/projetos/:id/mapa             -> { mapa: MapaProjeto | null }; 409 com o orquestrador novo desligado
 * POST   /api/projetos/:id/mapa             gera (ou atualiza, se já existe) -> { mapa: MapaProjeto } com custo se usou IA; 409 desligado
 *                                           chaves do orquestrador novo (padrão desligado; push ligado com ele); vazio só lê
 * DELETE /api/projetos/:id                  remove do painel; não apaga a pasta nem a conversa (409 se trabalhando)
 * GET    /api/pastas?caminho=<abs>          -> ListaPastas   navegador de pastas para quem usa o painel no navegador
 * POST   /api/perfis                        NovoPerfil -> PerfilResumo      cria a pasta da conta (provedor padrão "claude")
 * PATCH  /api/perfis/:id                    { nome } ou { padrao: true } (a conta de projetos novos desta IA)
 * DELETE /api/perfis/:id                    remove do painel (409 se algum agente usa); não apaga a pasta
 * POST   /api/perfis/:id/login              abre o login da conta com o comando do motor do provedor (ex.: claude auth
 *                                           login com CLAUDE_CONFIG_DIR); o status muda sozinho no evento "perfis" quando o
 *                                           arquivo de login do motor aparecer (sem arquivo: quando a janela fechar).
 *                                           ?simular=1 só devolve { exe, comando } sem abrir a janela
 * POST   /api/perfis/:id/login/cancelar     fecha a janela de login aberta e para de observar -> { ok, cancelado }
 */

export interface NovoProjeto {
  nome: string;
  pasta: string; // caminho absoluto existente
  perfil: string; // id de um perfil existente; escolhido pelo usuário. O provedor do primeiro agente é o da conta
  provedor?: Provedor; // opcional; se vier, tem de ser o da conta
  prioridade?: number; // padrão: última + 1
  id?: string; // padrão: gerado do nome
}

export interface NovoAgente {
  provedor: Provedor;
  perfil: string; // conta do mesmo provedor
  isolar?: boolean; // padrão true: cópia isolada quando outro agente trabalha na mesma pasta
}

export interface NovoPerfil {
  nome: string; // ex.: "Pessoal"
  provedor?: Provedor; // padrão "claude"
  id?: string; // padrão: gerado do nome
  pasta?: string; // padrão: a do motor, ex.: %USERPROFILE%\.claude-<id>, %USERPROFILE%\.codex-<id>
}

export interface ListaPastas {
  caminho: string; // absoluto, normalizado
  pai?: string;
  pastas: string[]; // só nomes das subpastas
  unidades?: string[]; // no Windows, quando caminho vazio: C:\, D:\ ...
}
