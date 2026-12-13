// Como cada IA trabalha: o modelo, o esforço e se ela pede permissão. Escolha do dono, em config/ias.json; vale para
// todos os projetos. Nada aqui escolhe conta.
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { DADOS, gravarAtomico } from "./config.js";
import type { ContaMotor, Motor, Provedor } from "./motores/contrato.js";
import { PROVEDORES } from "./motores/contrato.js";
import type { AjusteIa, AjustesIas, ModeloIa } from "./tipos.js";

const ARQUIVO = () => join(DADOS, "config", "ias.json");
const VALIDO = /^[\w.:[\]/-]{1,80}$/;

/** Sem pedir permissão é o padrão, a pedido do dono (13/12/2026): as IAs editam e rodam comandos sozinhas. */
export function lerIas(): AjustesIas {
  let salvo: Partial<AjustesIas> = {};
  try {
    if (existsSync(ARQUIVO())) salvo = JSON.parse(readFileSync(ARQUIVO(), "utf8").replace(/^\ufeff/, "")) ?? {};
  } catch {
    // arquivo estragado: volta ao padrão
  }
  const ias = {} as AjustesIas["ias"];
  for (const p of PROVEDORES) ias[p] = limpar(salvo.ias?.[p]);
  return { semPedir: salvo.semPedir !== false, ias };
}

function limpar(a: AjusteIa | undefined): AjusteIa {
  const texto = (v: unknown) => (typeof v === "string" && VALIDO.test(v) ? v : undefined);
  return { ...(texto(a?.modelo) && { modelo: texto(a?.modelo) }), ...(texto(a?.esforco) && { esforco: texto(a?.esforco) }) };
}

export function salvarIas(mudanca: { semPedir?: unknown; ias?: Partial<Record<Provedor, AjusteIa>> }): AjustesIas {
  const atual = lerIas();
  if (typeof mudanca?.semPedir === "boolean") atual.semPedir = mudanca.semPedir;
  for (const p of PROVEDORES) if (mudanca?.ias?.[p]) atual.ias[p] = limpar(mudanca.ias[p]);
  gravarAtomico(ARQUIVO(), JSON.stringify(atual, null, 2));
  return atual;
}

/** Modelos que a própria IA diz oferecer nesta conta. Perguntar abre o programa dela, então guarda por uma hora. */
export function criarListaDeModelos(d: { motor: (p: Provedor) => Motor | undefined; conta: (p: Provedor) => ContaMotor | undefined }) {
  const guardados = new Map<Provedor, { em: number; lista: Promise<ModeloIa[]> }>();
  return (p: Provedor): Promise<ModeloIa[]> => {
    const g = guardados.get(p);
    if (g && Date.now() - g.em < 60 * 60_000) return g.lista;
    const conta = d.conta(p);
    const lista = conta ? (d.motor(p)?.modelos?.(conta) ?? Promise.resolve([])) : Promise.resolve([]);
    guardados.set(p, { em: Date.now(), lista });
    lista.catch(() => guardados.delete(p));
    return lista;
  };
}
