"use strict";
// Explicit offline benchmark; inputs are read-only and the output directory must be new.
const fs = require("node:fs/promises"), path = require("node:path"), crypto = require("node:crypto");
const assert = require("node:assert/strict"), { performance } = require("node:perf_hooks");
const { fork } = require("node:child_process");
const { readMatch, writeMatch } = require("../match-storage.cjs");
const { atomicJSON } = require("../durable-store.cjs");
const { hash, createSystemService, replayRecord } = require("../system-service.cjs");
const digest = value => crypto.createHash("sha256").update(value).digest("hex");
async function room(dir) {
  const stat = await fs.statfs(dir);
  assert.ok(stat.bavail * stat.bsize >= 10 * 1024 ** 3, "Keep at least 10 GiB free throughout this benchmark.");
}
async function input(options) {
  const original = await fs.readFile(options.input);
  const saved = JSON.parse(original);
  return { saved, originalHash: digest(original) };
}
async function io(options) {
  const { saved, originalHash } = await input(options), { dir, format } = options;
  const filename = path.join(dir, "matches", format + ".json");
  const batches = [...new Set(saved.captainDecisions.map(e => e.time))].map(time => saved.captainDecisions.filter(e => e.time === time));
  const initial = { ...saved, turn: saved.initialState.turn, stateHash: saved.continuation.stateHash,
    captainDecisions: [], resolutionPending: true }; delete initial.executionTiming;
  const rows = [], cpu = process.cpuUsage(), started = performance.now();
  for (const records of batches) {
    initial.captainDecisions.push(...records);
    const start = performance.now();
    if (format === "legacy") {
      await atomicJSON(filename, initial, { compact: true });
      rows.push({ ms: performance.now() - start, logicalWriteBytes: (await fs.stat(filename)).size });
    } else {
      const measured = await writeMatch(filename, initial);
      assert.equal((await fs.stat(filename)).size, measured.manifestWriteBytes);
      rows.push({ ...measured, ms: performance.now() - start });
    }
    if (rows.length % 10 === 0) { await room(dir); process.send?.({ progress: { phase: format, batches: rows.length } }); }
  }
  const elapsedMs = performance.now() - started, used = process.cpuUsage(cpu);
  await fs.unlink(filename);
  return { format, originalHash, batches: rows.length, elapsedMs, userMs: used.user / 1000, systemMs: used.system / 1000,
    logicalWriteBytes: rows.reduce((sum, r) => sum + r.logicalWriteBytes, 0),
    baseWriteBytes: rows.reduce((sum, r) => sum + (r.baseWriteBytes || 0), 0), rows, resources: process.resourceUsage() };
}
async function setup(options) {
  const { saved, originalHash } = await input(options), source = path.dirname(path.dirname(options.input));
  await fs.symlink(path.join(source, "builds"), path.join(options.dir, "builds"), "dir");
  if (saved.continuation?.matchId) await fs.symlink(path.join(source, "matches", saved.continuation.matchId + ".json"),
    path.join(options.dir, "matches", saved.continuation.matchId + ".json"));
  const initial = { ...saved, history: [], captainDecisions: [], turn: saved.initialState.turn,
    stateHash: saved.continuation.stateHash }; delete initial.executionTiming;
  const filename = path.join(options.dir, "matches", saved.id + ".json");
  const written = await writeMatch(filename, initial);
  return { id: saved.id, filename, initialHash: initial.stateHash, expectedHash: saved.stateHash,
    initialTurn: initial.turn, initialTime: initial.initialState.time, strategy: initial.captainStrategy,
    originalHash, written };
}
async function exercise({ dir, fixture }) {
  const writes = [], metrics = [];
  let failSeal = true, failRecord = true, capturedPrefix = false, capturedBoth = false;
  const writeJSON = async (filename, value, opts) => {
    if (filename === fixture.filename && (failSeal || failRecord && value.resolutionPending && value.captainDecisions.length)) {
      if (failSeal) failSeal = false; else failRecord = false;
      const candidate = filename + ".fault-candidate";
      await fs.writeFile(candidate, '{"partial":', { mode: 0o600 }); await fs.unlink(candidate);
      throw Object.assign(new Error("offline diagnostic interrupted candidate"), { code: "EIO" });
    }
    const started = performance.now(); await atomicJSON(filename, value, opts);
    writes.push({ bytes: (await fs.stat(filename)).size, ms: performance.now() - started });
    if (value.resolutionPending && !value.captainDecisions.length && !capturedBoth) {
      capturedBoth = true; await fs.copyFile(filename, path.join(dir, "matches", "both-sealed.json"));
    }
    if (value.resolutionPending && value.captainDecisions.length && !capturedPrefix) {
      capturedPrefix = true; await fs.copyFile(filename, path.join(dir, "matches", "record-prefix.json"));
    }
  };
  const strategy = { ...fixture.strategy, async decide() { return { kind: "continue" }; } };
  const service = createSystemService({ logDir: dir, atomicJSON: writeJSON, captainStrategy: strategy, onStorageWrite: row => metrics.push(row) });
  const call = (side, action, body) => service.request(fixture.id, "diagnostic-" + side, action, body);
  const body = { turn: fixture.initialTurn, command: require("./helpers/ship-orders.cjs")
    .continueUnchanged(await call("a"), { duration: 600, groups: [] }) };
  const bodyB = { turn: fixture.initialTurn, command: require("./helpers/ship-orders.cjs")
    .continueUnchanged(await call("b"), { duration: 600, groups: [] }) };
  await assert.rejects(call("a", "orders", body), { status: 500 });
  assert.equal((await call("a", "receipt", { action: "orders", turn: body.turn })).accepted, false);
  assert.equal((await call("a")).submitted, false);
  const first = await call("a", "orders", body); assert.equal(first.submitted, true);
  await fs.copyFile(fixture.filename, path.join(dir, "matches", "first-sealed.json"));
  assert.equal((await call("a", "orders", body)).submitted, true);
  await assert.rejects(call("a", "orders", { ...body, command: { duration: 600, groups: [], continueWindows: 1 } }), { status: 409 });
  assert.equal((await call("a", "receipt", { action: "orders", turn: body.turn })).hash, hash(body));
  async function finish(expectFailure) {
    assert.equal((await call("b", "orders", bodyB)).resolving, true);
    const deadline = Date.now() + 10 * 60 * 1000;
    let view;
    do {
      await new Promise(resolve => setTimeout(resolve, 1000)); await room(dir); view = await call("a");
      assert.ok(Date.now() < deadline, "Finite offline execution budget exceeded.");
    } while (view.resolving);
    if (expectFailure) {
      assert.equal(view.turn, fixture.initialTurn); assert.equal(view.transitionFailure.code, "TRANSITION_FAILED");
      assert.equal((await call("b", "receipt", { action: "orders", turn: body.turn })).accepted, false);
      assert.equal((await call("a", "receipt", { action: "orders", turn: body.turn })).accepted, true);
    } else {
      assert.equal(view.turn, fixture.initialTurn + 1); assert.equal(view.time, fixture.initialTime + 600);
      assert.equal(view.transitionFailure, null);
    }
  }
  await finish(true); await finish(false);
  assert.equal((await call("b", "receipt", { action: "orders", turn: body.turn })).hash, hash(bodyB));
  const saved = await readMatch(fixture.filename);
  assert.equal(saved.stateHash, fixture.expectedHash);
  assert.equal(hash(saved.initialState), fixture.initialHash);
  assert.equal(capturedPrefix, true);
  return { acceptedHash: saved.stateHash, firstSeal: true, bothSeals: true, conflictingReceiptRejected: true,
    partialSealRolledBack: true, partialRecordRolledBack: true, triggeringSideOnlyUnsealed: true,
    captainDecisions: saved.captainDecisions.length, writes, metrics,
    successfulLogicalWriteBytes: metrics.reduce((sum, row) => sum + row.logicalWriteBytes, 0), resources: process.resourceUsage() };
}
async function cold({ dir, fixture }) {
  const saved = await readMatch(fixture.filename);
  await require("../system-migration.cjs").verifyMigrationLineage(saved, dir);
  const game = require(path.join(dir, "builds", saved.buildId, "system-model.js"));
  const snapshots = {};
  for (const name of ["first-sealed", "both-sealed", "record-prefix"]) {
    const raw = JSON.parse(await fs.readFile(path.join(dir, "matches", name + ".json")));
    const { storage, ...logical } = raw; logical.initialState = saved.initialState;
    const replay = await replayRecord(logical, game);
    assert.equal(hash(replay.world), fixture.initialHash);
    assert.equal(!!replay.pending.a, true); assert.equal(!!replay.pending.b, name !== "first-sealed");
    snapshots[name] = { acceptedBoundaryExact: true, captainDecisions: logical.captainDecisions.length };
  }
  const start = performance.now(), restored = await replayRecord(saved, game);
  assert.equal(hash(restored.world), fixture.expectedHash);
  assert.equal(hash(saved.initialState), fixture.initialHash);
  return { exact: true, hash: hash(restored.world), elapsedMs: performance.now() - start, snapshots, resources: process.resourceUsage() };
}
async function worker(options) {
  return new Promise((resolve, reject) => {
    let result;
    const child = fork(__filename, [], { execArgv: process.execArgv,
      env: { ...process.env, CBEAMS_STORAGE_DIAGNOSTIC_WORKER: "1" }, stdio: ["ignore", "inherit", "inherit", "ipc"] });
    const timer = setTimeout(() => { child.kill("SIGTERM"); reject(new Error("Finite storage benchmark budget exceeded.")); },
      Math.max(1, options.deadline - Date.now()));
    child.on("message", message => {
      if (message.error) reject(new Error(message.error));
      else if (message.progress) console.log(JSON.stringify(message.progress));
      else result = message.result;
    });
    child.once("error", reject);
    child.once("exit", code => {
      clearTimeout(timer);
      code || !result ? reject(new Error(`Storage diagnostic process exited ${code}`)) : resolve(result);
    });
    child.send(options);
  });
}
const operations = { io, setup, exercise, cold };
if (process.env.CBEAMS_STORAGE_DIAGNOSTIC_WORKER === "1") process.once("message", options => operations[options.phase](options).then(
  result => process.send({ result }, () => process.disconnect()),
  error => { process.exitCode = 1; process.send({ error: error.stack || error.message }, () => process.disconnect()); }));
else if (require.main === module) (async () => {
  const [input, output] = process.argv.slice(2), dir = path.resolve(output || "");
  assert.ok(input && output && dir.startsWith(path.resolve(".test-work") + path.sep), "Pass immutable existing archive and NEW .test-work output directory.");
  await fs.mkdir(dir, { mode: 0o700 }); await fs.mkdir(path.join(dir, "matches"), { mode: 0o700 }); await room(dir);
  const options = { input: path.resolve(input), dir, deadline: Date.now() + 15 * 60 * 1000 };
  const legacy = await worker({ ...options, phase: "io", format: "legacy" });
  const split = await worker({ ...options, phase: "io", format: "split" });
  const fixture = await worker({ ...options, phase: "setup" });
  const accepted = await worker({ ...options, fixture, phase: "exercise" });
  const replay = await worker({ ...options, fixture, phase: "cold" });
  assert.equal(legacy.originalHash, fixture.originalHash);
  assert.equal(split.originalHash, fixture.originalHash);
  assert.equal(digest(await fs.readFile(options.input)), fixture.originalHash, "Original fixture bytes never changed.");
  const result = { fixture, legacy, split, accepted, replay,
    logicalWriteReduction: 1 - split.logicalWriteBytes / legacy.logicalWriteBytes,
    ioWallReduction: 1 - split.elapsedMs / legacy.elapsedMs };
  await atomicJSON(path.join(dir, "proof.json"), result);
  console.log(JSON.stringify({ exact: replay.exact, logicalWriteReduction: result.logicalWriteReduction,
    ioWallReduction: result.ioWallReduction, proof: path.join(dir, "proof.json") }));
})().catch(error => { console.error(error.stack); process.exitCode = 1; });
