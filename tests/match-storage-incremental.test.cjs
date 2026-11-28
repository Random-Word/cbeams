"use strict";
const test = require("node:test"), assert = require("node:assert/strict");
const fs = require("node:fs/promises"), path = require("node:path"), crypto = require("node:crypto");
const { spawn } = require("node:child_process");
const Storage = require("../match-storage.cjs"), Records = require("../match-records.cjs");
const { atomicJSON } = require("../durable-store.cjs");
const hash = value => crypto.createHash("sha256").update(JSON.stringify(value)).digest("hex");
async function fixture(t, schemaVersion = 5) {
  await fs.mkdir(".test-work", { recursive: true });
  const dir = await fs.mkdtemp(path.resolve(".test-work", "incremental-storage-")), filename = path.join(dir, "matches", "own.json");
  await fs.mkdir(path.dirname(filename), { mode: 0o700 });
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const base = { turn: 2, time: 600, evidence: [{ id: "original", text: "retained".repeat(1024) }] };
  const saved = { kind: "system-match", schemaVersion, id: "own", buildId: "pinned-source",
    ...(schemaVersion === 5 ? { initialState: base, continuation: { stateHash: hash(base), parent: { id: "unchanged" } } } : {}),
    history: [{ side: "a", command: { original: true }, receiptHash: "exact" }],
    captainDecisions: [], executionTiming: [], stateHash: "accepted-boundary", unknown: { nested: [null, { exact: "keep" }] } };
  return { dir, filename, saved };
}
function hints(saved, updates = {}) {
  return Object.fromEntries(Records.COLLECTIONS.filter(key => Array.isArray(saved[key])).map(key =>
    [key, updates[key] ?? { retain: saved[key].length, append: [] }]));
}
test("v2 preserves logical schemas, property presence/order, unknown fields and exact record contents", async t => {
  for (const schema of [3, 4, 5]) {
    const f = await fixture(t, schema), expected = structuredClone(f.saved);
    const first = await Storage.writeMatch(f.filename, f.saved, { version: 2, expectedHead: null });
    const disk = JSON.parse(await fs.readFile(f.filename));
    assert.equal(disk.storage.version, 2);
    assert.equal(disk.history, null);
    assert.equal(Storage.storageReference(disk)?.hash ?? null, schema === 5 ? hash(expected.initialState) : null);
    const cold = await Storage.readMatch(f.filename);
    assert.deepEqual(cold, expected);
    assert.deepEqual(Object.keys(cold), Object.keys(expected));
    assert.equal(Storage.matchHead(cold), first.head);
    assert.equal(first.logicalWriteBytes, first.baseWriteBytes + first.segmentWriteBytes + first.manifestWriteBytes);
    const references = await Storage.storageReferences(disk, f.filename);
    assert.equal(references.filter(r => r.kind === "records").length, 1);
    assert.equal(references.filter(r => r.kind === "base").length, schema === 5 ? 1 : 0);
  }
  const f = await fixture(t);
  delete f.saved.history; f.saved.captainDecisions = null; f.saved.executionTiming = { futureShape: true };
  await Storage.writeMatch(f.filename, f.saved, { version: 2 });
  const cold = await Storage.readMatch(f.filename);
  assert.deepEqual(cold, f.saved);
  assert.equal(Object.hasOwn(cold, "history"), false);
  const explicit = await fixture(t);
  await Storage.writeMatch(explicit.filename, explicit.saved, { version: 2, expectedHead: null, changes: hints(explicit.saved,
    { history: { retain: 0, append: explicit.saved.history } }) });
  assert.deepEqual(await Storage.readMatch(explicit.filename), explicit.saved);
});
test("v1 remains the default; existing archives need explicit conversion and cannot downgrade", async t => {
  const f = await fixture(t);
  await Storage.writeMatch(f.filename, f.saved);
  assert.equal(JSON.parse(await fs.readFile(f.filename)).storage.version, 1);
  await assert.rejects(Storage.writeMatch(f.filename, f.saved, { version: 2 }), { code: "MATCH_UPGRADE_REQUIRED" });
  const legacy = await Storage.readMatch(f.filename);
  await Storage.writeMatch(f.filename, legacy, { version: 2, upgrade: true });
  const v2 = await Storage.readMatch(f.filename);
  await Storage.writeMatch(f.filename, v2);
  assert.equal(JSON.parse(await fs.readFile(f.filename)).storage.version, 2);
  await assert.rejects(Storage.writeMatch(f.filename, v2, { version: 1 }), { code: "MATCH_STORAGE_FORMAT" });
  assert.deepEqual(await Storage.readMatch(f.filename), f.saved);
  const other = await fixture(t, 4);
  await atomicJSON(other.filename, other.saved);
  const mono = await Storage.readMatch(other.filename);
  await Storage.writeMatch(other.filename, mono, { version: 2, upgrade: true });
  assert.deepEqual(await Storage.readMatch(other.filename), other.saved);
});
test("explicit appends, rollback within a segment, truncation and replacement never replay aborted records", async t => {
  const f = await fixture(t);
  f.saved.captainDecisions = Array.from({ length: 4 }, (_, i) => ({ id: i, payload: { order: i } }));
  await Storage.writeMatch(f.filename, f.saved, { version: 2 });
  let saved = await Storage.readMatch(f.filename);
  const prefix = saved.captainDecisions.slice(0, 2), newRecords = [{ id: "replacement", decision: "new" }];
  saved.captainDecisions = [...prefix, ...newRecords];
  saved.resolutionPending = true;
  await Storage.writeMatch(f.filename, saved, { changes: hints(saved, { captainDecisions: { retain: 2, append: newRecords } }) });
  assert.deepEqual((await Storage.readMatch(f.filename)).captainDecisions, [...prefix, ...newRecords]);
  saved = await Storage.readMatch(f.filename); saved.captainDecisions = prefix.slice(0, 1);
  delete saved.resolutionPending;
  await Storage.writeMatch(f.filename, saved, { changes: hints(saved, { captainDecisions: { retain: 1, append: [] } }) });
  assert.deepEqual((await Storage.readMatch(f.filename)).captainDecisions, prefix.slice(0, 1));
  saved.captainDecisions = [];
  await Storage.writeMatch(f.filename, saved, { changes: hints(saved, { captainDecisions: { retain: 0, append: [] } }) });
  assert.deepEqual((await Storage.readMatch(f.filename)).captainDecisions, []);
  saved.captainDecisions = [{ id: "after-zero" }];
  await Storage.writeMatch(f.filename, saved, { changes: hints(saved, { captainDecisions: { retain: 0, append: saved.captainDecisions } }) });
  assert.deepEqual(await Storage.readMatch(f.filename), saved);
});
test("checked fallback detects same-object nested edits and restores older arrays exactly", async t => {
  const f = await fixture(t);
  await Storage.writeMatch(f.filename, f.saved, { version: 2 });
  f.saved.history[0].command.original = false;
  await Storage.writeMatch(f.filename, f.saved);
  assert.deepEqual(await Storage.readMatch(f.filename), f.saved);
  const previous = structuredClone(f.saved.history);
  f.saved.history.push({ extra: "temporary" }); await Storage.writeMatch(f.filename, f.saved);
  f.saved.history = previous; await Storage.writeMatch(f.filename, f.saved);
  assert.deepEqual(await Storage.readMatch(f.filename), f.saved);
});
test("immutableRecords detaches nested records without freezing a live timing accumulator", async t => {
  const live = { logicalWriteBytes: 10, nested: { values: [1] } }, records = Storage.immutableRecords([live]);
  assert.equal(Object.isFrozen(records[0].nested.values), true);
  live.logicalWriteBytes += 20; live.nested.values.push(2);
  assert.deepEqual(records, [{ logicalWriteBytes: 10, nested: { values: [1] } }]);
  const f = await fixture(t); f.saved.executionTiming = [live];
  await Storage.writeMatch(f.filename, f.saved, { version: 2 });
  live.logicalWriteBytes += 5;
  assert.equal((await Storage.readMatch(f.filename)).executionTiming[0].logicalWriteBytes, 30);
});
test("stale heads and malformed changes reject before publishing a different manifest", async t => {
  const f = await fixture(t);
  await Storage.writeMatch(f.filename, f.saved, { version: 2 });
  const one = await Storage.readMatch(f.filename), stale = await Storage.readMatch(f.filename);
  one.unknown = { changed: true }; await Storage.writeMatch(f.filename, one, { changes: hints(one) });
  const before = await fs.readFile(f.filename);
  await assert.rejects(Storage.writeMatch(f.filename, stale), { code: "MATCH_HEAD_CONFLICT" });
  await assert.rejects(Storage.writeMatch(f.filename, structuredClone(one)), { code: "MATCH_HEAD_REQUIRED" });
  for (const changes of [{ invalid: { retain: 0, append: [] } }, { history: null }, { history: false }, { history: { retain: 20, append: [] } },
    { history: { retain: 0, append: [{ wrong: true }] } }])
    await assert.rejects(Storage.writeMatch(f.filename, one, { changes }), { code: "MATCH_RECORD_CHANGE" });
  assert.deepEqual(await fs.readFile(f.filename), before);
});
test("valid heads and retain hints cannot hide changed or mutable retained records", async t => {
  const f = await fixture(t);
  f.saved.captainDecisions = [{ id: "original", nested: { decision: "continue" } }];
  await Storage.writeMatch(f.filename, f.saved, { version: 2 });
  const before = await fs.readFile(f.filename), head = Storage.matchHead(f.saved);
  const replaced = { ...f.saved, history: [{ ...f.saved.history[0], receiptHash: "changed" }] };
  await assert.rejects(Storage.writeMatch(f.filename, replaced, { expectedHead: head, changes: hints(replaced) }),
    { code: "MATCH_RECORD_PREFIX", collection: "history", index: 0 });
  f.saved.captainDecisions[0].nested.decision = "different";
  await assert.rejects(Storage.writeMatch(f.filename, f.saved, { expectedHead: head, changes: hints(f.saved) }),
    { code: "MATCH_RECORD_PREFIX", collection: "captainDecisions", index: 0 });
  const fakeFrozen = Object.freeze({ id: "original", nested: { decision: "continue" } });
  fakeFrozen.nested.decision = "mutated below a frozen root";
  const fake = { ...f.saved, captainDecisions: [fakeFrozen] };
  await assert.rejects(Storage.writeMatch(f.filename, fake, { expectedHead: head, changes: hints(fake) }),
    { code: "MATCH_RECORD_PREFIX", collection: "captainDecisions", index: 0 });
  assert.deepEqual(await fs.readFile(f.filename), before);
  const cold = await Storage.readMatch(f.filename);
  assert.equal(Object.isFrozen(cold.captainDecisions[0].nested), true);
  assert.equal(Object.isFrozen(cold.history), false, "outer collection remains editable");
  const cloned = structuredClone(cold);
  const checked = await Storage.writeMatch(f.filename, cloned, { expectedHead: Storage.matchHead(cold), changes: hints(cloned) });
  assert.ok(checked.prefixValidation.retainedValueChecks > 0, "equal rollback clones receive value checks");
  cloned.history[0].command.original = "changed rollback";
  await assert.rejects(Storage.writeMatch(f.filename, cloned, { changes: hints(cloned) }),
    { code: "MATCH_RECORD_PREFIX", collection: "history", index: 0 });
  const valid = await Storage.readMatch(f.filename), ownedClone = structuredClone(valid);
  for (const key of Records.COLLECTIONS) ownedClone[key] = [...Storage.immutableRecords(ownedClone[key])];
  const adopted = await Storage.writeMatch(f.filename, ownedClone, { expectedHead: Storage.matchHead(valid), changes: hints(ownedClone) });
  assert.ok(adopted.prefixValidation.retainedValueChecks > 0);
  const reused = await Storage.writeMatch(f.filename, ownedClone, { changes: hints(ownedClone) });
  assert.equal(reused.prefixValidation.retainedValueChecks, 0);
});
test("owned immutable prefixes use reference scans without retained-record serialization", async t => {
  const f = await fixture(t);
  f.saved.captainDecisions = [...Storage.immutableRecords(Array.from({ length: 2048 }, (_, id) =>
    ({ id, retainedMarker: true, nested: { payload: "x".repeat(100) } })))];
  f.saved.history = [...Storage.immutableRecords(f.saved.history)];
  await Storage.writeMatch(f.filename, f.saved, { version: 2 });
  const records = Storage.immutableRecords([{ id: "new" }]), retain = f.saved.captainDecisions.length;
  f.saved.captainDecisions = [...f.saved.captainDecisions, ...records];
  const stringify = JSON.stringify;
  let serializations = 0;
  JSON.stringify = function(value, ...args) {
    if (value?.retainedMarker) serializations++;
    return stringify.call(this, value, ...args);
  };
  let measured;
  try {
    measured = await Storage.writeMatch(f.filename, f.saved,
      { changes: hints(f.saved, { captainDecisions: { retain, append: records } }) });
  } finally { JSON.stringify = stringify; }
  assert.equal(serializations, 0);
  assert.equal(measured.prefixValidation.retainedReferenceChecks, retain + f.saved.history.length);
  assert.equal(measured.prefixValidation.retainedValueChecks, 0);
  assert.equal(measured.prefixValidation.hydratedRecords, 0);
});
test("failure before publication preserves old receipts; postpublication failure reconciles the committed head", async t => {
  const f = await fixture(t);
  await Storage.writeMatch(f.filename, f.saved, { version: 2 });
  const before = await fs.readFile(f.filename), head = Storage.matchHead(f.saved), next = { ...f.saved,
    history: [...f.saved.history, { side: "b", receiptHash: "new-durable-receipt" }], resolutionPending: true };
  const changes = hints(next, { history: { retain: 1, append: next.history.slice(1) } });
  await assert.rejects(Storage.writeMatch(f.filename, next, { expectedHead: head, changes,
    writeJSON: async () => { throw Object.assign(new Error("before rename"), { code: "EIO" }); } }), { code: "EIO" });
  assert.deepEqual(await fs.readFile(f.filename), before);
  assert.equal((await Storage.readMatch(f.filename)).history.length, 1);
  const committed = await Storage.writeMatch(f.filename, next, { expectedHead: head, changes,
    writeJSON: async (...args) => { await atomicJSON(...args); throw Object.assign(new Error("after rename"), { code: "EIO" }); } });
  assert.equal(committed.publicationWarning, "EIO");
  assert.equal(committed.head, Storage.matchHead(await Storage.readMatch(f.filename)));
  assert.equal((await Storage.readMatch(f.filename)).history[1].receiptHash, "new-durable-receipt");
  assert.equal((await Storage.readMatch(f.filename)).resolutionPending, true);
});
test("same-file ownership excludes independent writer instances, while shared immutable publication is safe", async t => {
  const f = await fixture(t), other = path.join(path.dirname(f.filename), "other.json");
  await Promise.all([Storage.writeMatch(f.filename, f.saved, { version: 2 }), Storage.writeMatch(other, structuredClone(f.saved), { version: 2 })]);
  assert.deepEqual(await Storage.readMatch(f.filename), await Storage.readMatch(other));
  const saved = await Storage.readMatch(f.filename);
  let release, entered;
  const waiting = new Promise(resolve => { entered = resolve; });
  const blocked = new Promise(resolve => { release = resolve; });
  const writing = Storage.writeMatch(f.filename, saved, { writeJSON: async (...args) => { entered(); await blocked; await atomicJSON(...args); } });
  await waiting;
  const result = await new Promise((resolve, reject) => {
    const child = spawn(process.execPath, ["-e", `
      const s=require('./match-storage.cjs');
      s.readMatch(process.argv[1]).then(v=>s.writeMatch(process.argv[1],v)).then(()=>process.exit(2),e=>{console.log(e.code);process.exit(e.code==='MATCH_STORAGE_LOCKED'?0:3)});
    `, f.filename], { cwd: path.resolve("."), stdio: ["ignore", "pipe", "pipe"] });
    let output = ""; child.stdout.on("data", b => { output += b; }); child.on("error", reject);
    child.on("close", code => resolve({ code, output }));
  });
  release(); await writing;
  assert.equal(result.code, 0); assert.match(result.output, /MATCH_STORAGE_LOCKED/);
  await fs.writeFile(f.filename + ".storage-lock", '{"pid":0}');
  await assert.rejects(Storage.writeMatch(f.filename, saved), { code: "MATCH_STORAGE_LOCKED" });
  await fs.unlink(f.filename + ".storage-lock");
});
test("real process crashes before/after head publication reclaim dead ownership and retain the correct prefix", async t => {
  const f = await fixture(t);
  await Storage.writeMatch(f.filename, f.saved, { version: 2 });
  for (const stage of ["before", "after"]) {
    const expected = await Storage.readMatch(f.filename), count = expected.history.length;
    const outcome = await new Promise((resolve, reject) => {
      const child = spawn(process.execPath, ["-e", `
        const s=require('./match-storage.cjs'), {atomicJSON}=require('./durable-store.cjs');
        (async()=>{
          const file=process.argv[1], saved=await s.readMatch(file);
          saved.history.push({receiptHash:'crash-${stage}'});
          await s.writeMatch(file,saved,{writeJSON:async(...args)=>{
            if('${stage}'==='after') await atomicJSON(...args);
            process.exit(0);
          }});
        })().catch(e=>{console.error(e);process.exit(2)});
      `, f.filename], { cwd: path.resolve("."), stdio: ["ignore", "ignore", "pipe"] });
      let stderr = ""; child.stderr.on("data", bytes => { stderr += bytes; }); child.on("error", reject);
      child.on("close", code => resolve({ code, stderr }));
    });
    assert.equal(outcome.code, 0, outcome.stderr);
    const cold = await Storage.readMatch(f.filename);
    assert.equal(cold.history.length, count + (stage === "after" ? 1 : 0));
    if (stage === "after") assert.equal(cold.history.at(-1).receiptHash, "crash-after");
    await Storage.writeMatch(f.filename, cold, { changes: hints(cold) });
    assert.deepEqual(await Storage.readMatch(f.filename), cold);
    await assert.rejects(fs.stat(f.filename + ".storage-lock"), { code: "ENOENT" });
  }
});
test("missing/corrupt segments and unknown envelopes/segment versions fail explicitly", async t => {
  const f = await fixture(t);
  await Storage.writeMatch(f.filename, f.saved, { version: 2 });
  const original = JSON.parse(await fs.readFile(f.filename)), ref = original.storage.collections.history;
  const target = path.join(Records.directory(f.filename), ref.hash + ".json"), bytes = await fs.readFile(target);
  await fs.unlink(target);
  await assert.rejects(Storage.readMatch(f.filename), { code: "MATCH_RECORD_MISSING" });
  await assert.rejects(Storage.writeMatch(f.filename, f.saved, { changes: hints(f.saved) }), { code: "MATCH_RECORD_MISSING" });
  await fs.writeFile(target, Buffer.alloc(bytes.length, 32));
  await assert.rejects(Storage.readMatch(f.filename), { code: "MATCH_RECORD_CORRUPT" });
  await assert.rejects(Storage.writeMatch(f.filename, f.saved, { changes: hints(f.saved) }), { code: "MATCH_RECORD_CORRUPT" });
  await fs.writeFile(target, bytes);
  for (const mutate of [
    s => { s.storage.version = 99; }, s => { s.storage.collections.other = null; },
    s => { s.history = []; }, s => { s.storage.collections.history.count = -1; },
    s => { s.storage.collections.history.filename = "../escape"; }
  ]) {
    const changed = structuredClone(original); mutate(changed); await atomicJSON(f.filename, changed);
    await assert.rejects(Storage.readMatch(f.filename), { code: "MATCH_STORAGE_FORMAT" });
  }
  const segment = JSON.parse(bytes); segment.version = 99;
  const text = JSON.stringify(segment), changed = structuredClone(original), newHash = hash(segment);
  changed.storage.collections.history = { ...ref, hash: newHash, bytes: Buffer.byteLength(text) };
  await fs.writeFile(path.join(Records.directory(f.filename), newHash + ".json"), text);
  await atomicJSON(f.filename, changed);
  await assert.rejects(Storage.readMatch(f.filename), { code: "MATCH_RECORD_CORRUPT" });
});
test("deep chains hydrate iteratively and truncation crosses chunks without rewriting prefixes", async t => {
  const f = await fixture(t), records = Array.from({ length: 15 }, (_, id) => ({ id, text: "x".repeat(100000) }));
  f.saved.captainDecisions = records;
  await Storage.writeMatch(f.filename, f.saved, { version: 2 });
  let head = JSON.parse(await fs.readFile(f.filename)).storage.collections.captainDecisions;
  for (let i = 0; i < 120; i++) head = (await Records.append(f.filename, head, [{ id: "small-" + i }])).ref;
  const all = await Records.hydrate(f.filename, head);
  assert.equal(all.length, 135); assert.equal(all.at(-1).id, "small-119");
  const truncated = await Records.prefix(f.filename, head, 3);
  assert.deepEqual(await Records.hydrate(f.filename, truncated), records.slice(0, 3));
});
test("real engine cold replay preserves accepted hashes, pending inputs and exact input receipts", async t => {
  const game = require("../system-model.js"), { replayRecord, hash: worldHash } = require("../system-service.cjs");
  const f = await fixture(t, 4);
  f.saved.seed = 1573; f.saved.relicSeed = 73129; f.saved.objectiveOptions = { decisionCadence: "fixed-planning" };
  const setup = game.create(f.saved.seed, f.saved.relicSeed, f.saved.objectiveOptions);
  f.saved.history = ["a", "b"].map(side => {
    const plan = game.observe(setup, side).plan;
    plan.speed = 0; plan.ships = plan.ships.slice(0, 1); plan.ships[0].modules = { drive: 1, capture: 1 };
    return { side, phase: "deployment", plan };
  });
  const baseline = await replayRecord(f.saved, game);
  f.saved.stateHash = worldHash(baseline.world);
  await Storage.writeMatch(f.filename, f.saved, { version: 2 });
  const acceptedHash = f.saved.stateHash;
  const inputs = ["a", "b"].map(side => ({ phase: "orders", side, turn: 0, command: { duration: 600, groups: [] } }));
  const retain = f.saved.history.length;
  f.saved.history = [...f.saved.history, ...Storage.immutableRecords(inputs)]; f.saved.resolutionPending = true;
  await Storage.writeMatch(f.filename, f.saved, { changes: hints(f.saved, { history: { retain, append: inputs } }) });
  const pendingCold = await Storage.readMatch(f.filename), pending = await replayRecord(pendingCold, game);
  assert.equal(worldHash(pending.world), acceptedHash);
  assert.deepEqual(pending.pending, { a: inputs[0].command, b: inputs[1].command });
  assert.equal(hash(pendingCold.history.slice(-2)), hash(inputs));
  const executed = game.clone(pending.world), captainDecisions = [];
  for (const side of ["a", "b"]) game.applyCommands(executed, side, pending.pending[side]);
  await game.advance(executed, 600, { record: async records => { captainDecisions.push(...records); } });
  f.saved.captainDecisions = Storage.immutableRecords(captainDecisions);
  delete f.saved.resolutionPending;
  const completed = await replayRecord(f.saved, game); f.saved.stateHash = worldHash(completed.world);
  assert.equal(worldHash(executed), f.saved.stateHash);
  await Storage.writeMatch(f.filename, f.saved, { changes: hints(f.saved,
    { captainDecisions: { retain: 0, append: captainDecisions } }) });
  const final = await Storage.readMatch(f.filename), replayed = await replayRecord(final, game);
  assert.equal(worldHash(replayed.world), f.saved.stateHash);
  assert.deepEqual(game.observe(replayed.world, "a"), game.observe(completed.world, "a"));
  assert.deepEqual(game.observe(replayed.world, "b"), game.observe(completed.world, "b"));
});
test("bounded late-shaped prototype reports manifest overhead and successful logical write amplification", async t => {
  const f = await fixture(t);
  f.saved.captainDecisions = Array.from({ length: 2424 }, (_, id) => ({ id, payload: "x".repeat(620) }));
  await Storage.writeMatch(f.filename, f.saved, { version: 2 });
  const before = await fs.readFile(f.filename), beforeRefs = await Storage.storageReferences(JSON.parse(before), f.filename);
  const segmentFilesBefore = new Set(beforeRefs.map(r => r.filename));
  let logicalWriteBytes = 0, incrementalBytes = 0, manifestWriteBytes = 0, previousManifestBytes = before.length, archiveGrowthBytes = 0;
  let coordinationWriteBytes = 0;
  for (let i = 0; i < 66; i++) {
    const records = Storage.immutableRecords([{ id: 2424 + i, payload: "y".repeat(700) }]);
    const retain = f.saved.captainDecisions.length;
    f.saved.captainDecisions = [...f.saved.captainDecisions, ...records];
    const measured = await Storage.writeMatch(f.filename, f.saved, {
      changes: hints(f.saved, { captainDecisions: { retain, append: records } }) });
    logicalWriteBytes += measured.logicalWriteBytes; manifestWriteBytes += measured.manifestWriteBytes;
    archiveGrowthBytes += measured.archiveGrowthBytes;
    coordinationWriteBytes += measured.coordinationWriteBytes;
    incrementalBytes += Buffer.byteLength(JSON.stringify(records));
    assert.equal(measured.baseWriteBytes, 0);
    assert.equal(measured.archiveGrowthBytes, measured.logicalWriteBytes - previousManifestBytes);
    previousManifestBytes = measured.manifestWriteBytes;
  }
  const final = await Storage.readMatch(f.filename);
  assert.deepEqual(final, f.saved);
  const afterRefs = await Storage.storageReferences(JSON.parse(await fs.readFile(f.filename)), f.filename);
  assert.ok(afterRefs.some(ref => segmentFilesBefore.has(ref.filename)));
  const amp = logicalWriteBytes / incrementalBytes;
  assert.ok((logicalWriteBytes + coordinationWriteBytes) / incrementalBytes < 4, "small-manifest overhead remains explicit, not a normal-2x guarantee");
  assert.ok(logicalWriteBytes + coordinationWriteBytes < 1024 * 1024);
  t.diagnostic(JSON.stringify({ kind: "synthetic-late-shaped-not-real-benchmark", successfulWrites: 66, logicalWriteBytes,
    incrementalBytes, manifestWriteBytes, archiveGrowthBytes, amplification: amp, physicalWriteBytes: null,
    coordinationWriteBytes, amplificationIncludingCoordination: (logicalWriteBytes + coordinationWriteBytes) / incrementalBytes,
    metricScope: "logicalWriteBytes covers successful base/segment/manifest payloads; coordination separate; failed writes excluded" }));
});
test("recorded-write benchmark preparation rejects incomplete or differently batched traces", () => {
  const { recordingPlan } = require("./match-storage-recording-benchmark.cjs");
  const records = [{ turn: 50, time: 30, id: "original" }, { turn: 50, time: 30, id: "same-batch" }];
  const saved = { history: [{ phase: "orders", turn: 50, side: "b" }, { phase: "orders", turn: 50, side: "a" }],
    captainDecisions: [{ turn: 49, time: 20 }, ...records], executionTiming: [{ turn: 49 }, { turn: 50 }] };
  const proof = { timing: { turn: 50 }, storage: [{ kind: "state", incrementalRecordingBytes: 0 },
    { kind: "captain-record", incrementalRecordingBytes: Buffer.byteLength(JSON.stringify(records)) },
    { kind: "state", incrementalRecordingBytes: 0 }] };
  const plan = recordingPlan(saved, proof, "accepted");
  assert.equal(plan.initial.history.length, 1); assert.equal(plan.first.history.length, 2);
  assert.equal(plan.initial.captainDecisions.length, 1); assert.equal(plan.initial.executionTiming.length, 1);
  assert.equal(plan.initial.stateHash, "accepted"); assert.equal(plan.first.resolutionPending, true);
  assert.deepEqual(plan.batches[0].records, records);
  const changed = structuredClone(proof); changed.storage[1].incrementalRecordingBytes++;
  assert.throws(() => recordingPlan(saved, changed, "accepted"));
});
