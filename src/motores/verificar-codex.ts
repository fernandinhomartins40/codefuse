// Verificação com o codex.exe real, sem login e sem abrir navegador: npx tsx src/motores/verificar-codex.ts
// Usa CODEX_HOME temporários vazios e apaga tudo no fim.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { motorCodex, executavelCodex, ambienteCodex, SEM_LOGIN, CHAVE_RECUSADA } from "./codex.js";
import type { EventosTurno, OpcoesTurno } from "./contrato.js";

const exe = executavelCodex();
const raiz = fs.mkdtempSync(path.join(os.tmpdir(), "verificar-codex-"));
const contaA = { id: "a", pasta: path.join(raiz, "home-a") };
const contaB = { id: "b", pasta: path.join(raiz, "home-b") };
const projeto = path.join(raiz, "projeto");
fs.mkdirSync(projeto);
fs.mkdirSync(contaA.pasta);

const processosCodex = () =>
  execFileSync("tasklist", ["/FI", "IMAGENAME eq codex.exe", "/NH"], { encoding: "utf8" }).split("\n").filter((l) => /codex\.exe/i.test(l)).length;

function turno(conta: typeof contaA, extra: Partial<OpcoesTurno> = {}) {
  const sessoes: string[] = [];
  const eventos: EventosTurno = {
    sessao: (id) => sessoes.push(id),
    texto: (t) => console.log("  texto:", t),
    ferramenta: (n) => console.log("  ferramenta:", n),
    pedirPermissao: async () => ({ permitir: false }),
    limite: (i) => console.log("  limite:", i),
  };
  const inicio = Date.now();
  return motorCodex
    .executarTurno({ texto: "Responda só: oi", pasta: projeto, conta, sinal: new AbortController().signal, eventos, ...extra })
    .then((r) => ({ r, sessoes, segundos: Math.round((Date.now() - inicio) / 1000) }));
}

try {
  console.log("executável:", exe);
  console.log("versão:", execFileSync(exe, ["--version"], { encoding: "utf8" }).trim());

  let status = "";
  try {
    status = execFileSync(exe, ["login", "status", "-c", "cli_auth_credentials_store=file"], { encoding: "utf8", env: ambienteCodex(contaA), stdio: "pipe" });
  } catch (e) {
    status = `${(e as { stdout?: string }).stdout ?? ""}${(e as { stderr?: string }).stderr ?? ""}`;
  }
  console.log("login status:", status.trim());
  assert.match(status, /not logged in/i);

  const antes = processosCodex();
  const semLogin = await turno(contaA);
  console.log("turno sem login:", semLogin);
  assert.deepEqual(semLogin.r, { ok: false, erro: SEM_LOGIN });
  assert.equal(fs.existsSync(motorCodex.arquivoLogin(contaA)!), false);

  // modo api com chave falsa: passa por thread/start e turn/start e a OpenAI recusa (401)
  const chaveFalsa = await turno(contaA, { chaveApi: "sk-falsa-codefuse" });
  console.log("turno com chave falsa:", chaveFalsa);
  assert.deepEqual(chaveFalsa.r, { ok: false, erro: CHAVE_RECUSADA });
  assert.equal(fs.existsSync(motorCodex.arquivoLogin(contaA)!), false, "a chave não pode ir para o auth.json");
  const id = chaveFalsa.sessoes[0];
  assert.ok(id);

  // troca manual de conta: copia a conversa e retoma pelo mesmo id na outra conta
  assert.equal(motorCodex.copiarConversa!(id, contaA, contaB), true);
  const retomada = await turno(contaB, { chaveApi: "sk-falsa-codefuse", sessaoId: id });
  console.log("retomada na conta B:", retomada);
  assert.deepEqual(retomada.sessoes, [id]);

  await new Promise((r) => setTimeout(r, 3000));
  const depois = processosCodex();
  console.log(`processos codex.exe antes ${antes}, depois ${depois}`);
  assert.ok(depois <= antes, "sobrou codex.exe rodando");
  console.log("OK");
} finally {
  fs.rmSync(raiz, { recursive: true, force: true });
}
