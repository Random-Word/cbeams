"use strict";
// Explicit opt-in offline fixture. Never point its output directory at live logs.
const fs = require("node:fs/promises"), path = require("node:path"), crypto = require("node:crypto");
const assert = require("node:assert/strict");
const { Worker, isMainThread, workerData, parentPort } = require("node:worker_threads");
const { readJSON, atomicJSON, privateDirectory } = require("../durable-store.cjs");
const { readMatch } = require("../match-storage.cjs");
const { hash, replayRecord } = require("../system-service.cjs");
const sha = value => crypto.createHash("sha256").update(value).digest("hex");
async function worker(options) {
  return new Promise((resolve, reject) => {
    let result;
    const w = new Worker(__filename, { workerData: options });
    w.on("message", message => { if (message.error) reject(new Error(message.error)); else result = message.result; });
    w.once("error", reject);
    w.once("exit", code => code || !result ? reject(new Error(`Diagnostic worker exited ${code}`)) : resolve(result));
  });
}
async function setup({ preparation, dir }) {
  const proof = await readJSON(preparation), sourceLogs = path.dirname(path.dirname(proof.filename));
  assert.equal(proof.readback.verified, true);
  await privateDirectory(dir);
  const logDir = path.join(dir, "logs");
  for (const name of ["matches", "builds"]) await privateDirectory(path.join(logDir, name));
  for (const build of [proof.sourceBuildId, proof.targetBuildId])
    await fs.cp(path.join(sourceLogs, "builds", build), path.join(logDir, "builds", build), { recursive: true });
  await fs.copyFile(path.join(sourceLogs, "matches", proof.matchId + ".json"),
    path.join(logDir, "matches", proof.matchId + ".json"));
  const saved = await readMatch(proof.readback.filename);
  assert.equal(hash(saved.initialState), proof.importedStateHash);
  const originalStrategy = saved.captainStrategy;
  saved.auth = { a: sha("diagnostic-a"), b: sha("diagnostic-b") };
  saved.captainStrategy = { id: "diagnostic-retain-standing-orders", version: "1" };
  const filename = path.join(logDir, "matches", saved.id + ".json");
  await atomicJSON(filename, saved, { compact: true });
  return { logDir, filename, id: saved.id, initialHash: proof.importedStateHash,
    initialTime: saved.initialState.time, initialTurn: saved.turn, originalStrategy,
    strategy: saved.captainStrategy, aggregateMinimumCharacters: proof.serialization.importedWorld.characters * 2,
    maxStringLength: proof.serialization.importedWorld.maxStringLength };
}
async function exercise({ fixture }) {
  const { createGameServer } = require("../game-server.cjs");
  const strategy = { ...fixture.strategy, async decide() { return { kind: "continue" }; } };
  const server = createGameServer({ logDir: fixture.logDir, captainStrategy: strategy });
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  const url = `http://127.0.0.1:${server.address().port}/api/system/matches/${fixture.id}`;
  const call = async (side, action = "", body) => {
    const response = await fetch(url + (action ? "/" + action : ""), {
      method: body ? "POST" : "GET", headers: { Authorization: `Bearer diagnostic-${side}`, "Content-Type": "application/json" },
      ...(body ? { body: JSON.stringify(body) } : {}) });
    return { status: response.status, data: await response.json() };
  };
  const originalWrite = fs.writeFile;
  let failWrite = false;
  fs.writeFile = async function(filename, ...args) {
    if (failWrite && String(filename).startsWith(fixture.filename + ".")) {
      failWrite = false;
      throw Object.assign(new Error("Isolated diagnostic persistence failure"), { code: "EIO" });
    }
    return originalWrite.call(this, filename, ...args);
  };
  try {
    const first = await call("a"); assert.equal(first.status, 200);
    assert.equal(first.data.turn, fixture.initialTurn); assert.equal(first.data.time, fixture.initialTime);
    const body = { turn: fixture.initialTurn, command: { duration: 600, groups: [] } };
    failWrite = true;
    const rejected = await call("a", "orders", body);
    assert.equal(rejected.status, 500);
    const absent = await call("a", "receipt", { action: "orders", turn: body.turn });
    assert.equal(absent.data.accepted, false, "failed persistence rolls back the real-sized complete transaction");
    const restored = await call("a");
    assert.equal(restored.data.submitted, false); assert.equal(restored.data.time, fixture.initialTime);
    const acceptedA = await call("a", "orders", body);
    assert.equal(acceptedA.status, 200, JSON.stringify(acceptedA.data));
    assert.equal(acceptedA.data.submitted, true); assert.equal(acceptedA.data.resolving, false);
    await fs.copyFile(fixture.filename, path.join(path.dirname(fixture.filename), "first-sealed.json"));
    const receiptA = await call("a", "receipt", { action: "orders", turn: body.turn });
    assert.equal(receiptA.data.accepted, true); assert.equal(receiptA.data.hash, hash(body));
    const repeated = await call("a", "orders", body);
    assert.equal(repeated.status, 200); assert.equal(repeated.data.submitted, true);
    const conflict = await call("a", "orders", { ...body, command: { ...body.command, continueWindows: 1 } });
    assert.equal(conflict.status, 409);
    const acceptedB = await call("b", "orders", body);
    assert.equal(acceptedB.status, 200, JSON.stringify(acceptedB.data));
    assert.equal(acceptedB.data.resolving, true);
    const deadline = Date.now() + 20 * 60 * 1000;
    let current;
    do {
      await new Promise(resolve => setTimeout(resolve, 500));
      current = await call("a");
      assert.equal(current.status, 200);
      assert.equal(current.data.transitionFailure, null, JSON.stringify(current.data.transitionFailure));
      if (current.data.resolving) {
        assert.equal(current.data.turn, fixture.initialTurn);
        assert.equal(current.data.time, fixture.initialTime);
      }
    } while (current.data.resolving && Date.now() < deadline);
    assert.equal(current.data.resolving, false, "finite diagnostic execution must complete");
    assert.equal(current.data.turn, fixture.initialTurn + 1);
    assert.ok(current.data.time > fixture.initialTime && current.data.time <= fixture.initialTime + 600 + 1e-6);
    const receiptB = await call("b", "receipt", { action: "orders", turn: body.turn });
    assert.equal(receiptB.data.accepted, true); assert.equal(receiptB.data.hash, hash(body));
    return { firstMutationAccepted: true, bothPrivateReceiptsAccepted: true, injectedPersistenceFailureRolledBack: true,
      duplicateIdempotent: true, conflictingSealRejected: true, completedTurn: current.data.turn,
      elapsed: current.data.time - fixture.initialTime, providerDispatches: 0, resources: process.resourceUsage() };
  } finally {
    fs.writeFile = originalWrite;
    server.closeAllConnections(); await new Promise(resolve => server.close(resolve));
  }
}
async function cold({ fixture }) {
  const saved = await readMatch(fixture.filename);
  const { verifyMigrationLineage, verifiedBuild } = require("../system-migration.cjs");
  await verifyMigrationLineage(saved, fixture.logDir);
  const { dir } = await verifiedBuild(fixture.logDir, saved.buildId), game = require(path.join(dir, "system-model.js"));
  const replay = await replayRecord(saved, game);
  assert.equal(hash(replay.world), saved.stateHash);
  assert.equal(hash(saved.initialState), fixture.initialHash);
  assert.equal(replay.world.turn, fixture.initialTurn + 1);
  assert.deepEqual(replay.pending, { a: null, b: null });
  assert.equal(saved.resolutionPending, undefined);
  return { exactColdReplay: true, initialBaseUnchanged: true, stateHash: saved.stateHash,
    archiveBytes: (await fs.stat(fixture.filename)).size, captainDecisions: saved.captainDecisions.length,
    resources: process.resourceUsage() };
}
if (!isMainThread) ({ setup, exercise, cold }[workerData.phase])(workerData).then(
  result => parentPort.postMessage({ result }), error => parentPort.postMessage({ error: error.stack || error.message }));
else if (require.main === module) (async () => {
  process.umask(0o077);
  const [preparation, output] = process.argv.slice(2);
  assert.ok(preparation && output, "Pass verified preparation JSON and a NEW project-local diagnostic directory.");
  const dir = path.resolve(output), root = path.resolve(".test-work");
  assert.ok(dir.startsWith(root + path.sep), "Diagnostic output must stay under project .test-work.");
  await fs.mkdir(dir, { mode: 0o700 }); // Never overwrite/reuse a prior diagnostic.
  const fixture = await worker({ phase: "setup", preparation: path.resolve(preparation), dir });
  assert.ok(fixture.aggregateMinimumCharacters > fixture.maxStringLength);
  const accepted = await worker({ phase: "exercise", fixture });
  const replay = await worker({ phase: "cold", fixture });
  const result = { fixture, accepted, replay, note: "Exact accepted world/base; diagnostic-only auth/UUID and explicit no-provider continue strategy. Not a live child or historical audit." };
  await atomicJSON(path.join(dir, "proof.json"), result);
  console.log(JSON.stringify(result, null, 2));
})().catch(error => { console.error(error.stack); process.exitCode = 1; });
