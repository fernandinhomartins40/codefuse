import { test } from "node:test";
import assert from "node:assert/strict";
import { pedidoLocal } from "./origem.js";

test("pedidoLocal aceita o painel e clientes sem Origin, recusa outros sites e DNS rebinding", () => {
  const p = 4777;
  assert.equal(pedidoLocal({ host: "127.0.0.1:4777" }, p), true); // curl, hooks
  assert.equal(pedidoLocal({ host: "localhost:4777", origin: "http://localhost:4777" }, p), true);
  assert.equal(pedidoLocal({ host: "127.0.0.1:4777", origin: "http://127.0.0.1:4777" }, p), true);
  assert.equal(pedidoLocal({ host: "127.0.0.1:4777", origin: "https://exemplo.com" }, p), false);
  assert.equal(pedidoLocal({ host: "127.0.0.1:4777", origin: "null" }, p), false);
  assert.equal(pedidoLocal({ host: "127.0.0.1:4777", origin: "http://127.0.0.1:5173" }, p), false);
  assert.equal(pedidoLocal({ host: "exemplo.com:4777", origin: "http://exemplo.com:4777" }, p), false);
  assert.equal(pedidoLocal({ host: "exemplo.com:4777" }, p), false);
  assert.equal(pedidoLocal({}, p), false);
  assert.equal(pedidoLocal({ host: "127.0.0.1:4795", origin: "http://127.0.0.1:4795" }, 4795), true);
});
