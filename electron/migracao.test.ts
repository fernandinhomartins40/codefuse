// Fora do glob do npm test (src/**): npx tsx --test electron/migracao.test.ts
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, test } from "node:test";
import { migrarDados, pastaDeDados } from "./migracao.js";

let raiz: string, antiga: string, nova: string;

function gravar(pasta: string, arquivo: string, texto: string) {
  mkdirSync(dirname(join(pasta, arquivo)), { recursive: true });
  writeFileSync(join(pasta, arquivo), texto);
}

beforeEach(() => {
  raiz = mkdtempSync(join(tmpdir(), "codefuse-migracao-"));
  antiga = join(raiz, "Painel Claude");
  nova = join(raiz, "codefuse");
  gravar(antiga, "config/perfis.json", "antigo");
  gravar(antiga, "data/estado.json", "estado");
  gravar(antiga, "modelos/m/a.onnx", "modelo");
  gravar(antiga, "Cache/lixo", "cache");
});
afterEach(() => rmSync(raiz, { recursive: true, force: true }));

test("copia config, data e modelos, sem cache e sem apagar a origem", async () => {
  mkdirSync(nova); // o Electron já criou a pasta (lockfile, Cache) antes da migração
  assert.equal(await migrarDados(antiga, nova), true);
  assert.equal(readFileSync(join(nova, "config/perfis.json"), "utf8"), "antigo");
  assert.equal(readFileSync(join(nova, "data/estado.json"), "utf8"), "estado");
  assert.equal(readFileSync(join(nova, "modelos/m/a.onnx"), "utf8"), "modelo");
  assert.equal(existsSync(join(nova, "Cache")), false);
  assert.equal(existsSync(join(nova, "config.migrando")), false);
  assert.equal(existsSync(join(antiga, "config/perfis.json")), true);
});

test("destino com config não é tocado", async () => {
  gravar(nova, "config/perfis.json", "novo");
  assert.equal(await migrarDados(antiga, nova), false);
  assert.equal(readFileSync(join(nova, "config/perfis.json"), "utf8"), "novo");
  assert.equal(existsSync(join(nova, "data")), false);
});

test("sem pasta antiga não faz nada", async () => {
  assert.equal(await migrarDados(join(raiz, "nao-existe"), nova), false);
  assert.equal(existsSync(nova), false);
});

test("cópia interrompida recomeça e completa", async () => {
  gravar(nova, "data/estado.json", "pela metade");
  gravar(nova, "config.migrando/perfis.json", "pela metade");
  assert.equal(await migrarDados(antiga, nova), true);
  assert.equal(readFileSync(join(nova, "data/estado.json"), "utf8"), "estado");
  assert.equal(readFileSync(join(nova, "config/perfis.json"), "utf8"), "antigo");
});

test("o nome novo do app não muda a pasta de dados", () => {
  assert.equal(pastaDeDados("C:\\Users\\x\\AppData\\Roaming", undefined), join("C:\\Users\\x\\AppData\\Roaming", "codefuse"));
  assert.equal(pastaDeDados("C:\\y", "D:\\teste"), "D:\\teste");
});
