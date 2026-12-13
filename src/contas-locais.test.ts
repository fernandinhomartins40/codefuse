import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, writeFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { nomeSugerido, procurarContas } from "./contas-locais.js";

test("acha as pastas logadas, sem as já usadas e sem as deslogadas", () => {
  const casa = mkdtempSync(join(tmpdir(), "codefuse-casa-"));
  const criar = (p: string, arquivo?: string) => {
    mkdirSync(join(casa, p), { recursive: true });
    if (arquivo) writeFileSync(join(casa, p, arquivo), "");
  };
  criar(".claude", ".credentials.json");
  criar(".claude-contas/Profile1", ".credentials.json");
  criar(".claude-contas/Profile2"); // sem login
  criar(".claude-contas/outra", ".credentials.json"); // nome fora do padrão
  criar(".codex", "auth.json");
  criar(".codex-empresa", "auth.json");
  const logado = (prov: string, pasta: string) => existsSync(join(pasta, prov === "codex" ? "auth.json" : ".credentials.json"));
  const achadas = procurarContas(casa, [join(casa, ".CODEX")], logado).map((c) => c.pasta.slice(casa.length + 1).replaceAll("\\", "/"));
  assert.deepEqual(achadas, [".claude", ".claude-contas/Profile1", ".codex-empresa"]);
  assert.deepEqual(procurarContas(join(casa, "nao-existe"), [], logado), []);
});

test("nome sugerido: e-mail, pasta e sem repetir", () => {
  assert.equal(nomeSugerido("C:\\x\\.codex", "luiz@empresa.com", []), "luiz");
  assert.equal(nomeSugerido("C:\\x\\.codex-empresa", undefined, ["outra"]), "codex-empresa");
  assert.equal(nomeSugerido("C:\\x\\.claude", "luiz@a.com", ["Luiz", "luiz 2"]), "luiz 3");
});
