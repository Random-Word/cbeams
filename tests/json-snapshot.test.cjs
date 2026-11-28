"use strict";
const test = require("node:test"), assert = require("node:assert/strict");
const { cloneJSON } = require("../json-snapshot.js");
const native = value => JSON.parse(JSON.stringify(value));
test("snapshot copying normalizes JSON and isolates repeated aliases", () => {
  const shared = { n: NaN, infinity: Infinity, zero: -0, missing: undefined, text: "𐀀\ud800\u0000" };
  const value = { shared, alias: shared, fn() {}, array: [undefined, , shared] };
  Object.defineProperty(value, "__proto__", { value: shared, enumerable: true });
  const copy = cloneJSON(value);
  assert.deepEqual(copy, native(value));
  assert.notEqual(copy.shared, copy.alias);
  copy.shared.text = "changed";
  assert.equal(value.shared.text, "𐀀\ud800\u0000");
  assert.notEqual(copy.array[2], copy.shared);
  for (const scalar of [undefined, () => {}, Symbol("root")]) assert.throws(() => cloneJSON(scalar), SyntaxError);
});
test("snapshot export rejects cycles and unsupported BigInt", () => {
  const value = {}; value.self = value;
  assert.throws(() => cloneJSON(value), /circular/);
  assert.throws(() => cloneJSON({ n: 1n }), /BigInt/);
});
test("internal copying reads owned properties without accessor or prototype defenses", () => {
  let reads = 0;
  const value = Object.create({ inherited: 2 });
  Object.defineProperty(value, "x", { enumerable: true, get() { reads++; return 1; } });
  assert.deepEqual(cloneJSON(new Proxy(value, {})), { x: 1 });
  assert.equal(reads, 1);
});
test("snapshot traversal uses no recursion or aggregate serialization", () => {
  let value = { leaf: true };
  for (let i = 0; i < 12000; i++) value = { child: value };
  const original = JSON.stringify;
  JSON.stringify = () => { throw new Error("aggregate serialization"); };
  let copy;
  try { copy = cloneJSON(value); } finally { JSON.stringify = original; }
  for (let i = 0; i < 12000; i++) copy = copy.child;
  assert.equal(copy.leaf, true);
});
