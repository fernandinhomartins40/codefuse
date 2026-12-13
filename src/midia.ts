// Imagem e vídeo para qualquer IA do projeto (ferramentas gerar_imagem e gerar_video do MCP local).
// Roda um turno separado no motor da IA de mídia do projeto (padrão: imagem Codex, vídeo Claude), com a conta que o
// projeto já usa para essa IA. Nunca troca nem escolhe conta. Ideia do Estúdio do Fuse Control: o Codex gera com
// $imagegen e a imagem cai em <CODEX_HOME>\generated_images\<conversa>; o arquivo novo é o que não estava lá antes.
import { comoTrabalhaA } from "./sessoes.js";
import { createHash } from "node:crypto";
import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, realpathSync, renameSync, statSync } from "node:fs";
import { basename, dirname, extname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { NOME_PROVEDOR, type Motor, type Provedor } from "./motores/contrato.js";
import type { ProjetoSessoes, Sessao } from "./sessoes.js";

export type TipoMidia = "imagem" | "video";
export const PADRAO_MIDIA: Record<TipoMidia, Provedor> = { imagem: "codex", video: "claude" };

const EXTENSOES: Record<TipoMidia, string[]> = {
  imagem: [".png", ".jpg", ".jpeg", ".webp", ".gif"],
  video: [".mp4", ".webm", ".mov"],
};
const NOME: Record<TipoMidia, { o: string; gerado: string }> = {
  imagem: { o: "A imagem", gerado: "gerada" },
  video: { o: "O vídeo", gerado: "gerado" },
};

export class ErroMidia extends Error {}

export function tipoDoArquivo(nome: string): TipoMidia | undefined {
  const ext = extname(nome).toLowerCase();
  return (Object.keys(EXTENSOES) as TipoMidia[]).find((t) => EXTENSOES[t].includes(ext));
}

/** IA que faz o tipo neste projeto: a da configuração, senão o padrão. */
export function iaDeMidia(projeto: { midia?: Partial<Record<TipoMidia, Provedor>> }, tipo: TipoMidia): Provedor {
  return projeto.midia?.[tipo] ?? PADRAO_MIDIA[tipo];
}

const fora = (raiz: string, alvo: string) => {
  const r = relative(raiz, alvo);
  return r === ".." || r.startsWith(`..${sep}`) || isAbsolute(r);
};

/** Caminho absoluto dentro da raiz. Lança ErroMidia para fuga de pasta (.., caminho absoluto fora, link para fora). */
export function dentroDaPasta(raiz: string, caminho: string): string {
  if (/[\0<>"|?*]/.test(caminho) || /:/.test(caminho.replace(/^[A-Za-z]:/, ""))) throw new ErroMidia("Caminho inválido.");
  const base = resolve(raiz);
  const alvo = resolve(base, caminho);
  if (fora(base, alvo)) throw new ErroMidia("O destino precisa ficar dentro da pasta do projeto.");
  let existente = alvo;
  while (!existsSync(existente) && dirname(existente) !== existente) existente = dirname(existente);
  if (existsSync(base) && fora(realpathSync(base), realpathSync(existente)))
    throw new ErroMidia("O destino precisa ficar dentro da pasta do projeto.");
  return alvo;
}

const slug = (texto: string) =>
  texto
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "")
    .slice(0, 40) || "midia";

const carimbo = () => new Date().toISOString().replace(/\D/g, "").slice(0, 14);

/** Pasta e nome-base dos arquivos. destino: pasta (padrão assets) ou arquivo com extensão do tipo. */
export function planejarDestino(raiz: string, tipo: TipoMidia, descricao: string, destino?: string): { pasta: string; base: string } {
  const alvo = dentroDaPasta(raiz, destino?.trim() || "assets");
  const t = tipoDoArquivo(alvo);
  if (t && t !== tipo) throw new ErroMidia(`O destino ${basename(alvo)} não é de ${tipo === "imagem" ? "imagem" : "vídeo"}.`);
  if (t) return { pasta: dirname(alvo), base: basename(alvo, extname(alvo)) };
  return { pasta: alvo, base: `${slug(descricao)}-${carimbo()}` };
}

/** Arquivos do tipo numa pasta (com subpastas): caminho@data@tamanho -> caminho. */
function arquivosDoTipo(pasta: string, tipo: TipoMidia, subpastas: boolean): Map<string, string> {
  const saida = new Map<string, string>();
  const andar = (d: string) => {
    let itens;
    try {
      itens = readdirSync(d, { withFileTypes: true });
    } catch {
      return;
    }
    for (const e of itens) {
      const p = join(d, e.name);
      if (e.isDirectory()) {
        if (subpastas) andar(p);
      } else if (tipoDoArquivo(e.name) === tipo) {
        try {
          const st = statSync(p);
          saida.set(`${p}@${st.mtimeMs}@${st.size}`, p);
        } catch {
          // apagado no meio
        }
      }
    }
  };
  andar(pasta);
  return saida;
}

function livre(pasta: string, base: string, ext: string): string {
  for (let i = 1; ; i++) {
    const p = join(pasta, `${base}${i > 1 ? `-${i}` : ""}${ext}`);
    if (!existsSync(p)) return p;
  }
}

export interface PedidoMidia {
  tipo: TipoMidia;
  descricao: string;
  destino?: string;
  variacoes?: number; // imagem: 1 a 4
  duracao?: number; // vídeo: segundos, 1 a 60
}

export interface ContextoMidia {
  projeto: ProjetoSessoes;
  pedinte?: Provedor; // agente que chamou a ferramenta: a mídia cai na pasta dele (a cópia isolada, se houver)
  motor: (p: Provedor) => Motor | undefined;
  logado: (provedor: Provedor, conta: { id: string; pasta: string }) => boolean | null;
  lerChave: (projetoId: string, provedor: Provedor) => string | undefined;
  sinal?: AbortSignal;
}

function prompt(provedor: Provedor, p: PedidoMidia, caminhos: string[]): string {
  const n = caminhos.length;
  if (p.tipo === "imagem" && provedor === "codex")
    return `$imagegen ${p.descricao}\n\nGere ${n === 1 ? "uma imagem" : `${n} imagens diferentes`} com a ferramenta de gerar imagem. Não crie, copie nem altere arquivos: o Fuseco pega a imagem gerada sozinho. No fim, responda só ok.`;
  if (p.tipo === "imagem")
    return `Gere ${n === 1 ? "uma imagem" : `${n} imagens diferentes`} com a sua ferramenta de gerar imagem: ${p.descricao}\n\nSalve ${n === 1 ? "a imagem" : "as imagens"} exatamente em:\n${caminhos.join("\n")}\nNão altere outros arquivos do projeto. No fim, responda só com o caminho.`;
  return `Faça um vídeo MP4 de cerca de ${p.duracao ?? 10} segundos: ${p.descricao}\n\nUse o que houver na máquina (ffmpeg, Python, Node, Remotion). Trabalhe numa pasta temporária fora do projeto e salve só o MP4 final exatamente em:\n${caminhos[0]}\nNão altere outros arquivos do projeto. No fim, responda só com o caminho.`;
}

/** Gera a mídia e devolve os caminhos absolutos. Lança ErroMidia com a mensagem em português para a IA que pediu. */
export async function gerarMidia(p: PedidoMidia, ctx: ContextoMidia): Promise<string[]> {
  const descricao = typeof p.descricao === "string" ? p.descricao.trim() : "";
  if (!descricao) throw new ErroMidia("Descreva o que gerar.");
  if (descricao.length > 4000) throw new ErroMidia("Descrição longa demais (até 4000 caracteres).");
  const n = p.tipo === "imagem" ? Math.trunc(Number(p.variacoes ?? 1)) : 1;
  if (!(n >= 1 && n <= 4)) throw new ErroMidia("variacoes vai de 1 a 4.");
  const duracao = p.tipo === "video" ? Number(p.duracao ?? 10) : undefined;
  if (duracao !== undefined && !(duracao >= 1 && duracao <= 60)) throw new ErroMidia("duracao vai de 1 a 60 segundos.");

  const { o, gerado } = NOME[p.tipo];
  const naoGerou = `${o} não foi ${gerado}.`;
  const provedor = iaDeMidia(ctx.projeto.projeto, p.tipo);
  const nome = NOME_PROVEDOR[provedor];
  const agente: Sessao | undefined = ctx.projeto.agente(provedor);
  if (!agente) throw new ErroMidia(`O projeto não tem o ${nome}, que faz ${p.tipo === "imagem" ? "as imagens" : "os vídeos"} aqui. Adicione o ${nome} ao projeto ou escolha outra IA. ${naoGerou}`);
  const conta = agente.perfil;
  if (!conta.pasta) throw new ErroMidia(`A conta do ${nome} neste projeto não existe mais. Escolha a conta do ${nome}. ${naoGerou}`);
  let chaveApi: string | undefined;
  if (agente.cobranca === "api") {
    chaveApi = ctx.lerChave(ctx.projeto.projeto.id, provedor);
    if (!chaveApi) throw new ErroMidia(`O ${nome} está no modo API sem chave. Cadastre a chave em Cobrança. ${naoGerou}`);
  } else if (ctx.logado(provedor, conta) === false) {
    throw new ErroMidia(`A conta ${conta.nome} do ${nome} está sem login. Entre na conta pelo painel. ${naoGerou}`);
  }
  if (agente.status === "pausado_limite") throw new ErroMidia(`A conta ${conta.nome} do ${nome} está sem limite agora. ${naoGerou} Tente quando a conta renovar.`);
  const motor = ctx.motor(provedor);
  if (!motor) throw new ErroMidia(`O ${nome} não está disponível nesta versão do Fuseco. ${naoGerou}`);

  const pedinte = ctx.pedinte ? ctx.projeto.agente(ctx.pedinte) : undefined;
  const raiz = pedinte?.pastaEfetiva ?? ctx.projeto.projeto.pasta;
  const { pasta, base } = planejarDestino(raiz, p.tipo, descricao, p.destino);
  mkdirSync(pasta, { recursive: true });
  const extPadrao = p.tipo === "imagem" ? ".png" : ".mp4";
  const pedidos = Array.from({ length: n }, (_, i) => join(pasta, `${base}${i ? `-${i + 1}` : ""}${extPadrao}`));
  const antes = new Set(arquivosDoTipo(pasta, p.tipo, false).keys());

  let conversa: string | undefined;
  let semLimite = false;
  const abort = new AbortController();
  const aoParar = () => abort.abort();
  ctx.sinal?.addEventListener("abort", aoParar, { once: true });
  const limite = setTimeout(aoParar, p.tipo === "imagem" ? 10 * 60_000 : 30 * 60_000);
  let r;
  try {
    r = await motor.executarTurno({
      texto: prompt(provedor, { ...p, descricao, duracao }, pedidos),
      pasta: raiz,
      conta,
      chaveApi,
      sinal: abort.signal,
      semPedir: comoTrabalhaA(provedor).semPedir,
      eventos: {
        sessao: (id) => (conversa = id),
        texto: () => {},
        ferramenta: () => {},
        pedirPermissao: (q, sinal) => agente.permissaoDeMidia({ ...q, resumo: `${o} pedida: ${q.resumo}` }, sinal),
        limite: (info) => {
          if (info.recusado) semLimite = true;
        },
      },
    });
  } finally {
    clearTimeout(limite);
    ctx.sinal?.removeEventListener("abort", aoParar);
  }
  if (abort.signal.aborted) throw new ErroMidia(`Interrompido. ${naoGerou}`);
  if (semLimite || r.limiteAtingido) throw new ErroMidia(`A conta ${conta.nome} do ${nome} atingiu o limite. ${naoGerou} Tente quando a conta renovar.`);
  if (!r.ok) throw new ErroMidia(`${nome}: ${r.erro ?? "o turno falhou."} ${naoGerou}`);

  // Novos na pasta de destino e, no Codex, os da conversa em generated_images. O mesmo conteúdo entra uma vez.
  const candidatos = [...arquivosDoTipo(pasta, p.tipo, false)].filter(([k]) => !antes.has(k)).map(([, f]) => f);
  if (provedor === "codex" && conversa) candidatos.push(...arquivosDoTipo(join(conta.pasta, "generated_images", conversa), p.tipo, true).values());
  const vistos = new Set<string>();
  const finais: string[] = [];
  for (const f of candidatos) {
    if (finais.length >= n) break;
    let hash;
    try {
      hash = createHash("sha1").update(readFileSync(f)).digest("hex");
    } catch {
      continue;
    }
    if (vistos.has(hash)) continue;
    vistos.add(hash);
    const nomeDele = `${base}${finais.length ? `-${finais.length + 1}` : ""}`;
    const pedido = join(pasta, `${nomeDele}${extname(f).toLowerCase()}`);
    if (resolve(f).toLowerCase() === pedido.toLowerCase()) finais.push(f);
    else {
      const destino = livre(pasta, nomeDele, extname(f).toLowerCase());
      if (dirname(resolve(f)).toLowerCase() === pasta.toLowerCase()) renameSync(f, destino);
      else copyFileSync(f, destino);
      finais.push(destino);
    }
  }
  if (!finais.length) throw new ErroMidia(`O ${nome} terminou sem gerar o arquivo. ${naoGerou}${r.resumo ? ` Resposta: ${r.resumo.slice(0, 300)}` : ""}`);

  for (const f of finais) agente.registrar("claude", `${o} ${gerado}: ${relative(raiz, f)}`, { autor: provedor, arquivo: f });
  return finais;
}
