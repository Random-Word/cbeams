"use strict";
const test = require("node:test"), assert = require("node:assert/strict");
const { devFlags, setDevFlags } = require("../dev-flags.cjs");
const Combat = require("../combat-model.js");
test.afterEach(() => setDevFlags({ checks: false, proof: false, replay: false, metrics: false, experiment: false }));
test("checks off avoids recursive inspection and freezing; checks on certifies recursively", () => {
  let reads = 0;
  const value = { nested: { n: 1 } };
  Object.defineProperty(value, "x", { enumerable: true, get() { reads++; return 2; } });
  assert.equal(Combat.freezeJSON(value), value);
  assert.equal(Combat.isImmutablePublication(value), false);
  assert.equal(reads, 0);
  assert.equal(Object.isFrozen(value.nested), false);
  setDevFlags({ checks: true });
  const checked = { nested: { n: 1 } };
  assert.equal(Combat.freezeJSON(checked), checked);
  assert.ok(Object.isFrozen(checked.nested));
  assert.ok(Combat.isImmutablePublication(checked));
});
test("disabled checks still copy escaping publications", () => {
  const source = Object.freeze({ nested: Object.freeze({ n: 1 }) });
  const copy = Combat.copyPublication(source);
  assert.notEqual(copy, source);
  assert.notEqual(copy.nested, source.nested);
  copy.nested.n = 2;
  assert.equal(source.nested.n, 1);
});
