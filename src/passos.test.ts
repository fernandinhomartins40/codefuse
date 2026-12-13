import { test } from "node:test";
import assert from "node:assert/strict";
import { fimDaSaida, lerPasso, mudanca } from "./passos.js";
import { frasear } from "./frases-passos.js";

test("as três IAs viram os mesmos passos", () => {
  const casos: [string, object, object][] = [
    ["Read", { file_path: "C:\\x\\a.ts" }, { acao: "ler", alvo: "C:\\x\\a.ts" }],
    ["Edit", { file_path: "a.ts", old_string: "um\ndois\ntrês", new_string: "um\nDOIS\nmeio\ntrês" }, { acao: "editar", alvo: "a.ts", mais: 2, menos: 1, trecho: "-dois\n+DOIS\n+meio" }],
    ["Write", { file_path: "b.ts", content: "a\nb\n" }, { acao: "criar", alvo: "b.ts", mais: 2, menos: 0, trecho: "+a\n+b" }],
    ["Bash", { command: "npm test" }, { acao: "rodar", alvo: "npm test" }],
    ["shell", { comando: `"C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe" -Command 'npm test'` }, { acao: "rodar", alvo: "npm test" }],
    ["apply_patch", { arquivos: ["a.ts", "b.ts"], mudancas: [{ path: "a.ts", diff: "@@ -1 +1 @@\n-x\n+y" }, { path: "b.ts", diff: "novo\n", novo: true }] }, { acao: "editar", alvo: "a.ts", outros: 1, mais: 2, menos: 1, trecho: "-x\n+y\n+novo" }],
    ["Editing a.ts", { kind: "edit", diffs: [{ path: "a.ts", oldText: "x", newText: "y" }] }, { acao: "editar", alvo: "a.ts", mais: 1, menos: 1, trecho: "-x\n+y" }],
    ["Running tests", { kind: "execute", CommandLine: "npm test" }, { acao: "rodar", alvo: "npm test" }],
    ["mcp__codefuse__gerar_imagem", { descricao: "um gato" }, { acao: "midia", alvo: "um gato" }],
    ["codefuse.gerar_video", { descricao: "x" }, { acao: "midia", alvo: "x" }],
    ["Agent", { description: "Revisar o login" }, { acao: "ajudante", alvo: "Revisar o login" }],
    ["mcp__github__list_issues", {}, { acao: "outra", alvo: "github list issues" }],
    ["Coisa", null as never, { acao: "outra", alvo: "Coisa" }],
  ];
  for (const [nome, entrada, certo] of casos) assert.deepEqual(JSON.parse(JSON.stringify(lerPasso(nome, entrada))), certo, nome);
});

test("trecho grande é cortado, com a contagem certa; da saída fica o fim, sem cores", () => {
  const m = mudanca("", "x\n".repeat(5000));
  assert.equal(m.mais, 5000);
  assert.ok(m.trecho!.length < 1700 && m.trecho!.endsWith("…"));
  assert.deepEqual(mudanca("a\nb", "a\nb"), { mais: 0, menos: 0, trecho: "" });
  const s = fimDaSaida("\x1b[32m" + Array.from({ length: 40 }, (_, i) => `linha ${i}`).join("\r\n") + "\x1b[0m\n\n");
  assert.ok(s.startsWith("…\nlinha 26") && s.endsWith("linha 39"));
});

test("comando vira frase simples; o desconhecido mostra o comando sem o cd", () => {
  const f = (alvo: string, fim = true) => frasear({ acao: "rodar", alvo }, fim);
  const casos: [string, string][] = [
    ["cd C:/x/y && npm test 2>&1 | tail -12", "Rodou os testes"],
    ['cd "C:/com espaço" && cat src/a.js; ls', "Olhou os arquivos"],
    ["Get-Content package.json; rg --files -g AGENTS.md", "Procurou no código"],
    ["sed -i 's/a/b/' x.js && npm test", "Rodou os testes"],
    ["git commit -m 'x' && git push", "Publicou no GitHub"],
    ["pnpm install", "Instalou o que o projeto precisa"],
  ];
  for (const [c, certo] of casos) assert.deepEqual(f(c), { texto: certo }, c);
  assert.deepEqual(f("cd /x && node gerar.js", false), { texto: "Rodando", alvo: "node gerar.js", codigo: true });
  assert.deepEqual(frasear({ acao: "editar", alvo: "C:\\x\\a.ts", outros: 2 }, true), { texto: "Editou", alvo: "a.ts e mais 2", codigo: true });
});
