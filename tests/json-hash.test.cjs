"use strict";
const test = require("node:test"), assert = require("node:assert/strict"), crypto = require("node:crypto");
const { hashJSON, writeJSON, hashJSONAsync } = require("../json-hash.cjs");
const native = value => crypto.createHash("sha256").update(JSON.stringify(value)).digest("hex");
test("bounded JSON hashing matches native key order, omissions, numeric edge cases, arrays and Unicode", () => {
  const sparse = [undefined, , NaN, Infinity, -Infinity, -0, true, null, () => {}, Symbol("omitted")];
  const ordered = {}; ordered.z = 1; ordered["10"] = 10; ordered["2"] = 2; ordered.a = undefined;
  ordered.y = sparse; ordered.text = '"\\\b\f\n\r\t\u0000\u001f\ud800\udfff\ud83d\ude80\u2028';
  ordered.shared = { a: 3 }; ordered.again = ordered.shared;
  for (const value of [null, true, false, -0, NaN, Infinity, -Infinity, 1e-7, 1e21, Number.MIN_VALUE,
    sparse, ordered, Object.assign(Object.create(null), { z: 4, a: undefined }), [[], {}, ""],
    "\ud800".repeat(1000), ("x".repeat(13) + "\ud83d\ude80" + "\udfff").repeat(1000)]) {
    for (const chunkCharacters of [16, 31, 65536]) {
      const chunks = [], stats = writeJSON(value, text => chunks.push(text), { chunkCharacters });
      assert.equal(chunks.join(""), JSON.stringify(value));
      assert.equal(hashJSON(value, { chunkCharacters }), native(value));
      assert.equal(stats.characters, JSON.stringify(value).length);
      assert.equal(stats.bytes, Buffer.byteLength(JSON.stringify(value)));
      assert.ok(stats.maxChunkCharacters <= chunkCharacters * 4);
    }
  }
});
test("cycles and BigInt reject rather than silently changing JSON; top-level omissions retain native hash errors", () => {
  const cyclic = { nested: {} }; cyclic.nested.parent = cyclic;
  const array = []; array.push(array);
  for (const value of [cyclic, array, { a: 1n }, [1n]]) {
    assert.throws(() => native(value), TypeError);
    assert.throws(() => hashJSON(value, { chunkCharacters: 16 }), TypeError);
  }
  for (const value of [undefined, Symbol("root"), () => {}]) {
    assert.throws(() => native(value), { code: "ERR_INVALID_ARG_TYPE" });
    assert.throws(() => hashJSON(value), { code: "ERR_INVALID_ARG_TYPE" });
  }
});
test("internal exports read owned properties without prototype or descriptor certification", () => {
  let accessed = 0;
  const getter = Object.defineProperty({}, "value", { enumerable: true, get() { accessed++; return 1; } });
  assert.equal(hashJSON(getter), native({ value: 1 }));
  assert.equal(accessed, 1);
  assert.equal(hashJSON(Object.assign(Object.create({ inherited: 2 }), { own: 1 })), native({ own: 1 }));
  assert.equal(hashJSON(new Proxy({ value: 1 }, {})), native({ value: 1 }));
});
test("cooperative hashing acknowledges cancellation before resuming a live traversal", async () => {
  const controller = new AbortController(), reason = new Error("next mutation");
  const value = Array.from({ length: 40000 }, (_, i) => ({ i, text: "signal".repeat(10) }));
  const work = hashJSONAsync(value, { signal: controller.signal, chunkCharacters: 128 });
  controller.abort(reason);
  await assert.rejects(work, error => error === reason);
  assert.equal(await hashJSONAsync(value), native(value));
});
test("generated JSON larger than the native string ceiling hashes with bounded chunks and no aggregate allocation", {
  skip: process.env.JSON_HASH_LARGE !== "1",
}, () => {
  const limit = require("node:buffer").constants.MAX_STRING_LENGTH;
  const unit = "x".repeat(1024 * 1024), count = Math.floor(limit / (unit.length + 3)) + 1;
  const value = Array(count).fill(unit), actual = crypto.createHash("sha256"), expected = crypto.createHash("sha256");
  const stats = writeJSON(value, text => actual.update(text));
  expected.update("[");
  for (let i = 0; i < count; i++) {
    if (i) expected.update(",");
    expected.update('"'); for (let j = 0; j < 16; j++) expected.update(unit.slice(j * 65536, (j + 1) * 65536));
    expected.update('"');
  }
  expected.update("]");
  assert.equal(stats.characters, count * (unit.length + 3) + 1);
  assert.ok(stats.characters > limit);
  assert.ok(stats.maxChunkCharacters <= 262144);
  assert.equal(actual.digest("hex"), expected.digest("hex"));
});
