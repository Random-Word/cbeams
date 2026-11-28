"use strict";
const test = require("node:test"), assert = require("node:assert/strict");
const fs = require("node:fs/promises"), path = require("node:path");
const { SnapshotHistory } = require("../agent-snapshots.cjs");
const { readJSON } = require("../durable-store.cjs");
const scope = { matchId: "own-match", side: "a" }, scopeId = "own-match/a";
const frame = n => ({ snapshotId: `published-${n}`, identity: { ...scope, scopeId }, epoch: n,
  ships: [{ id: "own-ship", state: { cargo: n } }], contacts: [], survey: [], coverage: {}, omitted: {} });
const project = context => ({ baselineId: context.baseline?.snapshotId ?? null, baselineStatus: context.baselineStatus });
async function fixture(t) {
  const root = path.resolve(".test-work");
  await fs.mkdir(root, { recursive: true });
  const dir = await fs.mkdtemp(path.join(root, "snapshots-"));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  let publishedId;
  const filename = path.join(dir, "snapshots.json");
  return { dir, filename, history: () => new SnapshotHistory({ scope, scopeId, filename, publishedId,
    onPublish: async id => { publishedId = id; } }) };
}
test("derived history retains only current/previous published IDs across duplicate reads and reconnect", async t => {
  const f = await fixture(t), h = f.history();
  assert.equal((await h.publish(frame(1), project)).publication.reason, "first-publication");
  assert.equal((await h.publish(frame(1), project)).baselineId, null);
  assert.equal((await h.publish(frame(2), project)).baselineId, "published-1");
  assert.equal((await h.publish(frame(2), project)).baselineId, "published-1");
  const resumed = f.history();
  assert.equal((await resumed.publish(frame(2), project)).baselineId, "published-1");
  assert.equal((await resumed.publish(frame(3), project)).baselineId, "published-2");
  const record = await readJSON(f.filename);
  assert.deepEqual(Object.keys(record).sort(), ["current", "previous", "scope", "version"]);
  assert.equal(record.current.snapshotId, "published-3");
  assert.equal(record.previous.snapshotId, "published-2");
  assert.ok(!JSON.stringify(record).includes("published-1"));
  assert.equal((await fs.stat(f.filename)).mode & 0o777, 0o600);
});
test("unknown/expired/self/future references do not rotate history or load another scope", async t => {
  const f = await fixture(t), h = f.history();
  await h.publish(frame(1), project);
  await h.publish(frame(2), project);
  await h.publish(frame(3), project);
  for (const baselineId of ["published-1", "published-3", "published-4", "opponent-private-id"]) {
    await assert.rejects(h.publish(frame(3), project, { baselineId }), error =>
      error.code === "INVALID_COMMAND" && error.issues[0].path === "baselineId" &&
      error.issues[0].alternatives[0] === "published-2");
  }
  await assert.rejects(h.publish(frame(4), project, { snapshotId: "published-3" }), { code: "INVALID_COMMAND" });
  await assert.rejects(h.publish(frame(4), () => { throw Object.assign(new Error("Invalid inspection"), { code: "INVALID_COMMAND" }); }),
    { code: "INVALID_COMMAND" });
  assert.equal((await readJSON(f.filename)).current.snapshotId, "published-3");
  const foreign = { ...frame(4), identity: { ...frame(4).identity, side: "b" } };
  assert.equal((await h.publish(foreign, project)).publication.reason, "scope-mismatch");
  assert.equal((await readJSON(f.filename)).current.snapshotId, "published-3");
});
test("serialized concurrent publications preserve a distinct predecessor and bound retention", async t => {
  const f = await fixture(t), h = f.history();
  const result = await Promise.all(Array.from({ length: 16 }, (_, n) => h.publish(frame(n), project)));
  assert.equal(result[15].baselineId, "published-14");
  const record = await readJSON(f.filename);
  assert.equal(record.current.snapshotId, "published-15");
  assert.equal(record.previous.snapshotId, "published-14");
  assert.ok((await fs.stat(f.filename)).size < 1500);
});
test("unscoped captain snapshots never retain a comparison baseline", async () => {
  const h = new SnapshotHistory();
  for (const n of [1, 2]) {
    const value = await h.publish(frame(n), project);
    assert.equal(value.baselineId, null);
    assert.equal(value.publication.reason, "scope-unavailable");
  }
  assert.equal(h.record, null);
});
test("a scoped receiver history rejects another hull even when the match and epoch coincide", async () => {
  const h = new SnapshotHistory({ scope: { ...scope, receiverId: "ship-a" }, scopeId });
  const own = { ...frame(1), identity: { ...frame(1).identity, receiverId: "ship-a" } };
  await h.publish(own, project);
  const other = { ...frame(2), identity: { ...frame(2).identity, receiverId: "ship-b" } };
  assert.equal((await h.publish(other, project)).publication.reason, "scope-mismatch");
  assert.equal(h.record.current.snapshotId, own.snapshotId);
  assert.equal(h.record.previous, null);
});
test("failed cache writes are visible; the durable publication pointer prevents a stale fallback after reconnect", async t => {
  const f = await fixture(t), h = f.history();
  await h.publish(frame(1), project);
  const old = await fs.readFile(f.filename);
  await fs.unlink(f.filename);
  await fs.mkdir(f.filename);
  const failure = await h.publish(frame(2), project);
  assert.equal(failure.publication.reason, "storage-error");
  assert.equal(failure.publication.error.stage, "write");
  await fs.rmdir(f.filename);
  await fs.writeFile(f.filename, old, { mode: 0o600 });
  const resumed = f.history();
  const result = await resumed.publish(frame(3), project);
  assert.equal(result.baselineId, null);
  assert.equal(result.publication.reason, "publication-not-retained");
  assert.equal((await readJSON(f.filename)).previous, null);
});
test("corrupt derived JSON reports a bounded storage diagnostic without echoing file contents", async t => {
  const f = await fixture(t);
  await fs.writeFile(f.filename, '{"private":"DO_NOT_ECHO_CORRUPT_CONTENT', { mode: 0o600 });
  const result = await f.history().publish(frame(1), project);
  assert.equal(result.publication.error.code, "SNAPSHOT_FORMAT");
  assert.doesNotMatch(JSON.stringify(result), /DO_NOT_ECHO_CORRUPT_CONTENT/);
});
test("large bounded semantic indexes use compact atomic storage and remain readable after reconnect", async t => {
  const f = await fixture(t), h = f.history();
  const large = n => ({ ...frame(n), contacts: Array.from({ length: 1000 }, (_, i) => ({ id: `track-${i}`,
    state: { kind: "track", x: i, y: i, vx: 0, vy: 0, layer: 2, epoch: 0, positionSigma: 2,
      velocitySigma: .1, covariance: [[1, 0], [0, 1]] } })) });
  await h.publish(large(1), project);
  await h.publish(large(2), project);
  const bytes = (await fs.stat(f.filename)).size;
  assert.ok(bytes < 2 * 256 * 1024);
  assert.equal((await f.history().publish(large(3), project)).baselineId, "published-2");
  t.diagnostic(`Compact on-disk two-snapshot index: ${bytes} bytes for2000 retained contact rows.`);
});
