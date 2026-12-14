import { test } from "node:test";
import assert from "node:assert/strict";
// Os fluxos do mapa são da tela, mas é só conta: testados aqui, com os outros testes.
const { lerFluxo, arrumar } = (await import(new URL("../web/src/lib/fluxo-mapa.ts", import.meta.url).href)) as any;

test("lê nós, formas, rótulos e correntes do flowchart", () => {
  const f = lerFluxo(`flowchart LR
  %% comentário
  A([Pedido do dono]) --> B["coordenador-novo.ts<br/>planejar()"]
  B -->|tarefas| C{Portão verde?} -- sim --> D[(main)]
  C -. não .-> B
  subgraph x
  E & F --- D;G:::cor
  end`);
  assert.deepEqual(
    f.nos.map((n: any) => [n.id, n.texto, n.forma]),
    [["A", "Pedido do dono", "redondo"], ["B", "coordenador-novo.ts planejar()", "caixa"], ["C", "Portão verde?", "decisao"], ["D", "main", "caixa"], ["E", "E", "caixa"], ["F", "F", "caixa"], ["G", "G", "caixa"]],
  );
  assert.deepEqual(f.ligacoes, [
    { de: "A", para: "B" },
    { de: "B", para: "C", rotulo: "tarefas" },
    { de: "C", para: "D", rotulo: "sim" },
    { de: "C", para: "B", rotulo: "não" },
    { de: "E", para: "D" },
    { de: "F", para: "D" },
  ]);
});

test("outro diagrama não é lido; o desenho põe cada etapa numa coluna", () => {
  assert.equal(lerFluxo("sequenceDiagram\nA->>B: oi"), undefined);
  const f = lerFluxo("graph TD\nA --> B\nA --> C\nB --> D\nC --> D");
  const largo = arrumar(f, 1000, 40, 20);
  assert.equal(largo.deitado, true);
  assert.equal(largo.larg, 172);
  assert.deepEqual(Object.fromEntries(largo.lugares.map((l: any) => [l.id, l.x])), { A: 0, B: 192, C: 192, D: 384 });
  // Estreito: em pé, e os dois do meio dividem a largura.
  const estreito = arrumar(f, 300, 40, 20);
  assert.equal(estreito.deitado, false);
  assert.equal(estreito.larg, 145);
  assert.ok(estreito.largura <= 300);
});
