// Verificação real do motor Antigravity com o agy instalado: conta numa pasta temporária (sem login),
// projeto temporário, prompt curto. Esperado: mensagem de "sem login" e nenhum agy.exe sobrando.
// Uso: npx tsx src/motores/verificar-antigravity.ts
import { mkdtempSync, rmSync, readdirSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { acharAgy, motorAntigravity, MSG_SEM_LOGIN } from "./antigravity.js";

const contarAgy = () =>
  process.platform === "win32"
    ? execFileSync("tasklist", ["/FI", "IMAGENAME eq agy.exe", "/NH"], { encoding: "utf8" }).split("\n").filter((l) => /agy\.exe/i.test(l)).length
    : 0;

const raiz = mkdtempSync(join(tmpdir(), "verificar-agy-"));
const conta = { id: "verificacao", pasta: join(raiz, "conta") };
const pasta = mkdtempSync(join(raiz, "projeto-"));
let falhou = false;
try {
  console.log("agy:", acharAgy());
  const antes = contarAgy();
  const r = await motorAntigravity.executarTurno({
    texto: "Diga oi.",
    pasta,
    conta,
    sinal: new AbortController().signal,
    eventos: {
      sessao: (id) => console.log("sessão:", id),
      texto: (t) => console.log("texto:", t),
      ferramenta: (n) => console.log("ferramenta:", n),
      pedirPermissao: async () => ({ permitir: false }),
      limite: (i) => console.log("limite:", i),
    },
  });
  console.log("resultado:", r);
  const depois = contarAgy();
  console.log("pasta da conta criada pelo agy:", readdirSync(conta.pasta));
  console.log(`agy.exe rodando antes: ${antes}, depois: ${depois}`);
  if (r.ok || r.erro !== MSG_SEM_LOGIN) (falhou = true), console.log("FALHA: esperava", MSG_SEM_LOGIN);
  if (depois > antes) (falhou = true), console.log("FALHA: processo do agy ficou aberto");
} finally {
  rmSync(raiz, { recursive: true, force: true, maxRetries: 5, retryDelay: 500 });
}
console.log(falhou ? "Verificação falhou." : "Verificação ok.");
process.exitCode = falhou ? 1 : 0;
