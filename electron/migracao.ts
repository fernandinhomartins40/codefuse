// O produto se chamava Painel Claude: leva os dados da pasta antiga para a nova, sem apagar a antiga.
import { existsSync } from "node:fs";
import { cp, rename } from "node:fs/promises";
import { join } from "node:path";

/** Pasta de dados: fixa em codefuse, o nome antigo do app, porque o Electron a derivaria do nome novo e nasceria vazia. */
export const pastaDeDados = (appData: string, definida = process.env.PAINEL_DADOS) => definida || join(appData, "codefuse");

/**
 * Copia modelos/, data/ e config/ se o destino ainda não tem config/. Olha config/ e não a pasta porque o Electron
 * cria a pasta de dados ao abrir. config/ entra por último e de uma vez: uma cópia interrompida recomeça na próxima abertura.
 */
export async function migrarDados(origem: string, destino: string): Promise<boolean> {
  if (existsSync(join(destino, "config")) || !existsSync(join(origem, "config"))) return false;
  for (const pasta of ["modelos", "data"]) {
    if (existsSync(join(origem, pasta))) await cp(join(origem, pasta), join(destino, pasta), { recursive: true });
  }
  const temporaria = join(destino, "config.migrando");
  await cp(join(origem, "config"), temporaria, { recursive: true });
  await rename(temporaria, join(destino, "config"));
  return true;
}
