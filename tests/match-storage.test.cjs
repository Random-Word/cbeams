"use strict";
const test = require("node:test"), assert = require("node:assert/strict");
const fs = require("node:fs/promises"), path = require("node:path"), crypto = require("node:crypto");
const { readMatch, writeMatch, storageReference } = require("../match-storage.cjs");
const { atomicJSON } = require("../durable-store.cjs");
const hash = value => crypto.createHash("sha256").update(JSON.stringify(value)).digest("hex");
async function fixture(t) {
  const root = path.resolve(".test-work"); await fs.mkdir(root, { recursive: true });
  const dir = await fs.mkdtemp(path.join(root, "match-storage-")), filename = path.join(dir, "matches", "own.json");
  await fs.mkdir(path.dirname(filename), { mode: 0o700 });
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const initialState = { time: 600, turn: 2, evidence: [{ id: "retained", payload: "same".repeat(32768) }] };
  const saved = { schemaVersion: 5, kind: "system-match", id: "own", initialState,
    continuation: { stateHash: hash(initialState) }, history: [], captainDecisions: [], stateHash: hash(initialState) };
  return { dir, filename, saved };
}
test("immutable base is published once and compact manifests hydrate losslessly; byte counters measure successful writes", async t => {
  const f = await fixture(t), first = await writeMatch(f.filename, f.saved);
  const manifest = JSON.parse(await fs.readFile(f.filename)), ref = storageReference(manifest);
  assert.equal(manifest.initialState, null);
  assert.equal(first.baseWriteBytes, Buffer.byteLength(JSON.stringify(f.saved.initialState)));
  assert.equal(first.manifestWriteBytes, (await fs.stat(f.filename)).size);
  assert.equal(first.logicalWriteBytes, first.baseWriteBytes + first.manifestWriteBytes);
  assert.deepEqual(await readMatch(f.filename), f.saved);
  const baseFile = path.join(f.dir, "match-bases", ref.hash + ".json"), before = await fs.readFile(baseFile);
  const updated = { ...f.saved, history: [{ side: "a", turn: 2 }], captainDecisions: [{ key: "600:own", decision: { kind: "continue" } }] };
  const next = await writeMatch(f.filename, updated);
  assert.equal(next.baseWriteBytes, 0);
  assert.equal(next.logicalWriteBytes, (await fs.stat(f.filename)).size);
  assert.ok(next.logicalWriteBytes < first.logicalWriteBytes / 100);
  assert.deepEqual(await fs.readFile(baseFile), before);
  assert.deepEqual(await readMatch(f.filename), updated);
  assert.equal((await fs.readdir(path.join(f.dir, "match-bases"))).length, 1);
  const cold = await readMatch(f.filename);
  assert.equal((await writeMatch(f.filename, cold)).baseWriteBytes, 0, "verified cold hydration reuses the immutable base");
});
test("legacy schema1-5 monolithic archives remain losslessly readable", async t => {
  const f = await fixture(t);
  for (const schemaVersion of [1, 2, 3, 4, 5]) {
    const saved = { ...f.saved, schemaVersion };
    await atomicJSON(f.filename, saved);
    assert.deepEqual(await readMatch(f.filename), saved);
  }
});
test("interruption before manifest publication never exposes partial decisions; restart retains the last accepted manifest", async t => {
  const f = await fixture(t), updated = { ...f.saved, history: [{ side: "a", turn: 2 }] };
  let fail = true;
  const writeJSON = async (filename, value, options) => {
    if (fail) {
      await fs.writeFile(filename + ".interrupted", '{"history":', { mode: 0o600 });
      throw Object.assign(new Error("simulated interrupted atomic candidate"), { code: "EIO" });
    }
    return atomicJSON(filename, value, options);
  };
  await assert.rejects(writeMatch(f.filename, updated, { writeJSON }), { code: "EIO" });
  await assert.rejects(readMatch(f.filename), { code: "ENOENT" });
  assert.equal((await fs.readdir(path.join(f.dir, "match-bases"))).filter(n => n.endsWith(".json")).length, 1);
  fail = false; await writeMatch(f.filename, f.saved, { writeJSON });
  const before = await fs.readFile(f.filename);
  fail = true;
  await assert.rejects(writeMatch(f.filename, updated, { writeJSON }), { code: "EIO" });
  assert.deepEqual(await fs.readFile(f.filename), before);
  assert.deepEqual(await readMatch(f.filename), f.saved);
  fail = false; await writeMatch(f.filename, updated, { writeJSON });
  assert.deepEqual(await readMatch(f.filename), updated);
});
test("missing, corrupt, substituted and conflicting bases fail explicitly without publishing changed inputs", async t => {
  const f = await fixture(t); await writeMatch(f.filename, f.saved);
  const before = await fs.readFile(f.filename), manifest = JSON.parse(before), ref = storageReference(manifest);
  const baseFile = path.join(f.dir, "match-bases", ref.hash + ".json"), bytes = await fs.readFile(baseFile);
  await fs.unlink(baseFile);
  await assert.rejects(readMatch(f.filename), { code: "MATCH_BASE_MISSING" });
  await assert.rejects(writeMatch(f.filename, f.saved), { code: "MATCH_BASE_MISSING" });
  await fs.writeFile(baseFile, bytes, { mode: 0o600 });
  const corrupted = Buffer.from(bytes); corrupted[corrupted.length - 3] ^= 1;
  await fs.writeFile(baseFile, corrupted);
  await assert.rejects(readMatch(f.filename), { code: "MATCH_BASE_CORRUPT" });
  await assert.rejects(writeMatch(f.filename, f.saved), { code: "MATCH_BASE_CORRUPT" });
  assert.deepEqual(await fs.readFile(f.filename), before);
  await fs.writeFile(baseFile, bytes);
  const decoded = await readMatch(f.filename);
  decoded.continuation.stateHash = "0".repeat(64);
  await assert.rejects(writeMatch(f.filename, decoded), { code: "MATCH_BASE_CONFLICT" });
  await fs.unlink(baseFile);
  const substitute = path.join(f.dir, "substitute.json"); await fs.writeFile(substitute, bytes);
  await fs.symlink(substitute, baseFile);
  await assert.rejects(readMatch(f.filename), { code: "MATCH_BASE_CORRUPT" });
});
test("unknown storage versions and malformed references never fall back to legacy interpretation", async t => {
  const f = await fixture(t); await writeMatch(f.filename, f.saved);
  const original = JSON.parse(await fs.readFile(f.filename));
  for (const storage of [{ ...original.storage, version: 99 }, { ...original.storage, format: "unknown" },
    { ...original.storage, base: { ...original.storage.base, path: "../../other.json" } },
    { ...original.storage, base: { ...original.storage.base, bytes: -1 } }]) {
    await atomicJSON(f.filename, { ...original, storage });
    await assert.rejects(readMatch(f.filename), { code: "MATCH_STORAGE_FORMAT" });
  }
  for (const value of [null, [], { storage: null }, { ...original, initialState: {} }])
    assert.throws(() => storageReference(value), { code: "MATCH_STORAGE_FORMAT" });
  await assert.rejects(writeMatch(f.filename, original), { code: "MATCH_STORAGE_FORMAT" });
});
test("concurrent publication cannot replace an existing immutable base", async t => {
  const f = await fixture(t), second = path.join(path.dirname(f.filename), "second.json");
  const measured = await Promise.all([writeMatch(f.filename, f.saved), writeMatch(second, f.saved)]);
  assert.deepEqual(await readMatch(f.filename), f.saved);
  assert.deepEqual(await readMatch(second), f.saved);
  assert.equal((await fs.readdir(path.join(f.dir, "match-bases"))).length, 1);
  assert.equal(measured.reduce((n, row) => n + row.archiveGrowthBytes, 0),
    Buffer.byteLength(JSON.stringify(f.saved.initialState)) + measured.reduce((n, row) => n + row.manifestWriteBytes, 0));
});
test("replay metadata rejects unknown disk formats explicitly before dispatching a worker", async t => {
  const f = await fixture(t), id = crypto.randomUUID(), filename = path.join(f.dir, "matches", id + ".json");
  await writeMatch(filename, { ...f.saved, id });
  const raw = JSON.parse(await fs.readFile(filename));
  raw.storage.version++;
  await atomicJSON(filename, raw);
  const service = require("../replay-service.cjs").createReplayService({ logDir: f.dir });
  t.after(() => service.close());
  await assert.rejects(service.generate(id), { code: "MATCH_STORAGE_FORMAT", status: 422 });
  await assert.rejects(service.status(id), { code: "MATCH_STORAGE_FORMAT", status: 422 });
});
