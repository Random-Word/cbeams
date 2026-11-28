"use strict";
const test = require("node:test"), assert = require("node:assert/strict"), fs = require("node:fs/promises");
const path = require("node:path"), crypto = require("node:crypto");
const { writeSnapshot, readSnapshot, FORMAT, VERSION, RECORD_LIMIT } = require("../snapshot-codec.cjs");
async function directory(t) {
  const root = path.resolve(".test-work/snapshot-codec-" + crypto.randomUUID());
  await fs.mkdir(root, { recursive: true });
  t.after(() => fs.rm(root, { recursive: true, force: true })); return root;
}
test("bounded token codec roundtrips normalized trees, fragmented strings, keys, arrays and prototype-safe fields", async t => {
  const root = await directory(t), shared = { nan: NaN, zero: -0, omitted: undefined };
  const value = { shared, alias: shared, array: Array.from({ length: 12000 }, (_, i) => [i, { x: i / 3 }]),
    huge: "x".repeat(8191) + "𐀀\ud800" + "a".repeat(120000), missing: undefined,
    holes: [, undefined, () => {}, Symbol("x")] };
  Object.defineProperty(value, "__proto__", { enumerable: true, value: { safe: true } });
  Object.defineProperty(value, "k".repeat(100000), { enumerable: true, value: "long key" });
  const filename = path.join(root, "world.tokens"), stats = await writeSnapshot(filename, value);
  const restored = await readSnapshot(filename, stats);
  assert.deepEqual(restored, JSON.parse(JSON.stringify(value)));
  assert.notEqual(restored.shared, restored.alias);
  assert.ok(stats.maximumRecordBytes <= RECORD_LIMIT);
  assert.equal((await fs.stat(filename)).mode & 0o777, 0o600);
  t.diagnostic(JSON.stringify({ rawJSONBytes: Buffer.byteLength(JSON.stringify(value)), ...stats }));
});
test("snapshot encoding rejects unsupported data without invoking hooks", async t => {
  const root = await directory(t); let invoked = 0;
  const values = [1n, new Map(), { get x() { invoked++; return 1; } }, { toJSON() { invoked++; return {}; } }];
  const cycle = {}; cycle.self = cycle; values.push(cycle);
  for (const [i, value] of values.entries())
    await assert.rejects(writeSnapshot(path.join(root, i + ".tokens"), value), { code: "SNAPSHOT_CORRUPT" });
  assert.equal(invoked, 0);
});
test("uncompressed idle token traversal cancels before its read-complete release", async t => {
  const root = await directory(t), controller = new AbortController(), reason = new Error("next mutation");
  let completed = false;
  const pending = writeSnapshot(path.join(root, "cancelled.tokens"), Array.from({ length: 40000 }, (_, i) => ({ i })),
    { signal: controller.signal, onReadComplete() { completed = true; } });
  controller.abort(reason);
  await assert.rejects(pending, error => error === reason);
  assert.equal(completed, false);
});
test("snapshot decoder rejects corrupted bytes, truncated records, malformed structure and unknown versions", async t => {
  const root = await directory(t), filename = path.join(root, "world.tokens"), stats = await writeSnapshot(filename, { x: 1 });
  await fs.appendFile(filename, " ");
  await assert.rejects(readSnapshot(filename, stats), { code: "SNAPSHOT_CORRUPT" });
  const header = JSON.stringify({ format: FORMAT, version: VERSION }) + "\n";
  const cases = [header + '["o"]\n["k","x",true]\n["e"]\n', header + '["v",1]\n["v",2]\n',
    header + '["s","partial",false]\n', header + '["k","x",true]\n',
    header + '["o"]\n["k","x",true]\n["v",1]\n["k","x",true]\n["v",2]\n["e"]\n',
    header + '["v",1]', JSON.stringify({ format: FORMAT, version: 99 }) + '\n["v",1]\n'];
  for (const text of cases) {
    await fs.writeFile(filename, text);
    await assert.rejects(readSnapshot(filename, { bytes: Buffer.byteLength(text),
      sha256: crypto.createHash("sha256").update(text).digest("hex") }), { code: "SNAPSHOT_CORRUPT" });
  }
});
