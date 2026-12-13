import { useState } from "react";
import { ImageOff } from "lucide-react";

const IMAGEM = /\.(png|jpe?g|webp|gif)$/i;
const VIDEO = /\.(mp4|webm|mov)$/i;

export const ehMidia = (arquivo?: string) => !!arquivo && (IMAGEM.test(arquivo) || VIDEO.test(arquivo));

/** Miniatura ou player de um arquivo de mídia do projeto (rota /api/projetos/:id/midia). Clique abre o arquivo. */
export function Midia({ projetoId, arquivo }: { projetoId: string; arquivo: string }) {
  const [falhou, setFalhou] = useState(false);
  const url = `api/projetos/${encodeURIComponent(projetoId)}/midia?caminho=${encodeURIComponent(arquivo)}`;
  const nome = arquivo.split(/[\\/]/).pop() ?? arquivo;
  if (falhou)
    return (
      <span className="dica flex items-center gap-1.5">
        <ImageOff size={14} aria-hidden="true" />
        {nome} não está mais na pasta
      </span>
    );
  if (VIDEO.test(arquivo))
    return <video src={url} controls preload="metadata" className="max-h-72 w-full max-w-md rounded-lg border border-line" onError={() => setFalhou(true)} />;
  return (
    <a href={url} target="_blank" rel="noreferrer" className="block w-fit" title={`Abrir ${nome}`}>
      <img src={url} alt={nome} loading="lazy" className="max-h-72 w-auto max-w-full rounded-lg border border-line sm:max-w-md" onError={() => setFalhou(true)} />
    </a>
  );
}
