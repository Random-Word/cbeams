"use strict";
const fs = require("node:fs"), path = require("node:path"), crypto = require("node:crypto");
const assert = require("node:assert/strict"), { spawn, execFileSync } = require("node:child_process");
const { performance } = require("node:perf_hooks");
const MAX_STRING_LENGTH = require("node:buffer").constants.MAX_STRING_LENGTH;
const GiB = 1024 ** 3, repository = process.cwd();
const sha = value => crypto.createHash("sha256").update(value).digest("hex");
const read = filename => JSON.parse(fs.readFileSync(filename, "utf8"));
const expected = {
  accepted: "a15b7959aa215d7404cda2db4b46fe1a5aa8aaac2045f13ec7e4a7bd5c3c3eb0",
  final: "b30724c73b723e155b01116489370b2d4ac4894aa70e7e21de3e257f9fa08dfa",
};
function write(filename, value) {
  const candidate = filename + ".candidate";
  fs.writeFileSync(candidate, JSON.stringify(value, null, 2) + "\n", { mode: 0o600 });
  fs.renameSync(candidate, filename);
}
function stage(root, value) { write(path.join(root, "progress.json"), { stage: value, time: new Date().toISOString() }); }
function usage(root) {
  let bytes = 0;
  for (const item of fs.readdirSync(root, { withFileTypes: true })) {
    const filename = path.join(root, item.name);
    if (item.isDirectory()) bytes += usage(filename);
    else if (item.isFile()) bytes += fs.statSync(filename).size;
  }
  return bytes;
}
function guard(root, deadline) {
  assert.ok(Date.now() < deadline, "The complete proof exceeded its absolute ten-minute deadline.");
  const info = fs.statfsSync(root);
  assert.ok(info.bavail * info.bsize >= 10 * GiB, "Fewer than10 GiB are free.");
  const planFile = path.join(root, "plan.json");
  const relatedBytes = fs.existsSync(planFile) ? read(planFile).relatedScratchBytes || 0 : 0;
  assert.ok(usage(root) + relatedBytes <= 2 * GiB, "The proof exceeded its2 GiB total output allowance.");
}
function prepare(input, output) {
  input = path.resolve(input); output = path.resolve(output);
  assert.ok(output.startsWith(repository + path.sep), "Output must be inside the repository.");
  assert.ok(!fs.existsSync(output), "Refusing to overwrite an existing proof.");
  const cache = read(path.join(input, "accepted-cache.json"));
  assert.equal(cache.worldHash, expected.accepted);
  assert.ok(cache.runtime?.file, "A complete latest physical runtime is required.");
  const envelopeFile = path.join(input, cache.matchFilename);
  assert.ok(fs.statSync(envelopeFile).size < 16 * 1024 ** 2, "Unexpected aggregate archive input.");
  const envelope = read(envelopeFile), server = require("../game-server.cjs");
  const referenceProof = read(path.join(input, "..", "warm-opt-1", "phase-3-summary.json"));
  assert.equal(referenceProof.exact, true);
  const previousProof = referenceProof.exactProof;
  assert.equal(previousProof.worldHash, expected.final);
  const proofKeys = ["worldHash", "frameHash", "pausedRuntimeHash", "observationHashes", "captainRequestsHash",
    "captainRecordsHash", "receiptHashes", "afterStepCount", "afterStepHash", "physicalAdvanceCalls"];
  assert.ok(proofKeys.every(key => Object.hasOwn(previousProof, key)), "The existing exact reference proof is incomplete.");
  const names = [...fs.readdirSync(repository).filter(name => /\.(cjs|js)$/.test(name)), "resource-budgets.json"];
  const source = Object.fromEntries([...new Set([...names, ...server.ASSETS])]
    .map(name => [name, fs.readFileSync(path.join(repository, name), "utf8")]));
  assert.ok(Object.values(source).reduce((n, text) => n + Buffer.byteLength(text), 0) < 16 * 1024 ** 2);
  const buildId = server.digest(source, server.ASSETS), build = path.join(output, "builds", buildId);
  fs.mkdirSync(build, { recursive: true, mode: 0o700 });
  fs.mkdirSync(path.join(output, "host"), { mode: 0o700 });
  for (const name of names) fs.writeFileSync(path.join(output, "host", name), source[name], { mode: 0o600 });
  for (const name of server.ASSETS) fs.writeFileSync(path.join(build, name), source[name], { mode: 0o600 });
  write(path.join(build, "manifest.json"), { id: buildId, files: server.ASSETS });
  fs.copyFileSync(envelopeFile, path.join(output, "source-envelope.json"));
  fs.chmodSync(path.join(output, "source-envelope.json"), 0o600);
  const physicalNames = ["combat-model.js", "module-physics.js", "module-topology.js", "fair-combat.js", "fair-plans.js"];
  const physicalSources = physicalNames.map(name => ({
    name, candidate: sha(source[name]),
    archived: sha(fs.readFileSync(path.join(input, "builds", cache.source.buildId, name))),
  }));
  assert.ok(physicalSources.every(row => row.candidate === row.archived),
    "Physical source differs; request a separate compatibility decision rather than relabelling the fixture.");
  const hostHashes = Object.fromEntries(names.map(name => [name, sha(source[name])]));
  write(path.join(output, "host", "manifest.json"), { version: 1, files: hostHashes });
  write(path.join(output, "plan.json"), {
    version: 1, input, buildId, sourceBuildId: cache.source.buildId, cache,
    expectedProof: Object.fromEntries(proofKeys.map(key => [key, previousProof[key]])),
    id: crypto.randomUUID(), parent: envelope.continuation, physicalSources,
    harnessHash: sha(fs.readFileSync(__filename)),
    hostHashes, hostManifestHash: sha(fs.readFileSync(path.join(output, "host", "manifest.json"))),
    limits: { heapGiB: 8, sampledRssGiB: 10, outputGiB: 2, minimumFreeGiB: 10, wallSeconds: 600 },
    method: "New private source-pinned counterfactual fixture, not a migration or live cutover. Original B input, standing-order A input and deterministic captain continue. No providers or historical integration.",
  });
  console.log(JSON.stringify({ prepared: output, buildId, bytes: usage(output), heavyStarted: false }));
}
function component(input, descriptor) {
  const filename = path.join(input, descriptor.file), bytes = fs.readFileSync(filename);
  assert.equal(bytes.length, descriptor.bytes); assert.equal(sha(bytes), descriptor.sha256);
  assert.ok(bytes.length < MAX_STRING_LENGTH, "Existing benchmark input requires a different reader.");
  return JSON.parse(bytes);
}
function host(root, name) { return require(path.join(root, "host", name)); }
function engine(root, plan) { return require(path.join(root, "builds", plan.buildId, "system-model.js")); }
function preflight(root) {
  for (const name of ["system-service.cjs", "system-migration.cjs", "runtime-cache.cjs", "snapshot-codec.cjs",
    "match-storage.cjs", "json-hash.cjs", "durable-store.cjs"]) host(root, name);
}
function codecAudit(root) {
  const filename = path.join(root, "host", "snapshot-codec.cjs"), api = require(filename), spans = [];
  const wrapped = { ...api };
  for (const name of ["readSnapshot", "writeSnapshot"]) wrapped[name] = async (...args) => {
    const previous = read(path.join(root, "progress.json")).stage, start = performance.now(), before = process.memoryUsage();
    stage(root, "cache." + name + "." + path.basename(args[0]));
    try { return await api[name](...args); }
    finally {
      spans.push({ operation: name, component: path.basename(args[0]), elapsedMs: performance.now() - start,
        before, after: process.memoryUsage() });
      write(path.join(root, "component-spans-" + (process.argv[4] || "unit") + ".json"), spans); stage(root, previous);
    }
  };
  require.cache[require.resolve(filename)].exports = wrapped;
}
function audit(root, plan) {
  const filename = path.join(root, "builds", plan.buildId, "combat-model.js"), combat = require(filename);
  const metrics = { advances: [], advanceSpans: [], nativeSpans: [], steps: 0, runnerCreations: 0 }, boundaryHash = crypto.createHash("sha256");
  require.cache[require.resolve(filename)].exports = { ...combat, createInteractiveRun(...args) {
    metrics.runnerCreations++;
    const runner = combat.createInteractiveRun(...args);
    return Object.freeze({ ...runner, advance(...values) {
      metrics.advances.push(values[1]); return runner.advance(...values);
    } });
  } };
  const originalGame = engine(root, plan), game = { ...originalGame },
    after = originalGame.afterStep, advance = originalGame.advance;
  require.cache[require.resolve(path.join(root, "builds", plan.buildId, "system-model.js"))].exports = game;
  game.afterStep = (...args) => {
    metrics.steps++; boundaryHash.update(JSON.stringify([args[0].time, args[1]]) + "\0");
    return after(...args);
  };
  game.advance = async (...args) => {
    assert.ok(args[0].turn >= 50, "Warm restore attempted historical integration.");
    const previous = read(path.join(root, "progress.json")).stage, start = performance.now(), before = process.memoryUsage();
    stage(root, "engine.advance");
    try { const answer = await advance(...args); metrics.world = args[0]; return answer; }
    finally {
      metrics.advanceSpans.push({ elapsedMs: performance.now() - start, before, after: process.memoryUsage() });
      stage(root, previous);
    }
  };
  for (const name of ["exportRuntime", "restoreRuntime"]) game[name] = async (...args) => {
    const previous = read(path.join(root, "progress.json")).stage, start = performance.now(), before = process.memoryUsage();
    stage(root, "engine." + name);
    try { return await originalGame[name](...args); }
    finally {
      metrics.nativeSpans.push({ operation: name, elapsedMs: performance.now() - start, before, after: process.memoryUsage() });
      stage(root, previous);
    }
  };
  return { game, metrics, boundaryHash };
}
async function servicePreflight(root, plan) {
  stage(root, "preflight.small-frozen-host-create-cache-stage-restore");
  const dir = path.join(root, "small-preflight"), { game, metrics, boundaryHash } = audit(root, plan);
  const Storage = host(root, "match-storage.cjs"), { hashJSON } = host(root, "json-hash.cjs");
  fs.mkdirSync(path.join(dir, "builds"), { recursive: true, mode: 0o700 });
  fs.mkdirSync(path.join(dir, "matches"), { mode: 0o700 });
  fs.symlinkSync(path.join(root, "builds", plan.buildId), path.join(dir, "builds", plan.buildId));
  const events = [], services = [], factory = () => {
    const service = host(root, "system-service.cjs").createSystemService({
    logDir: dir, captureBuild: async () => ({ id: plan.buildId }),
    atomicJSON: host(root, "durable-store.cjs").atomicJSON, matchStorageVersion: 2,
    runtimeCache: { acceptedBoundaryInterval: 1 }, onRuntimeCache(event) { events.push(event); },
    });
    services.push(service);
    return service;
  };
  try {
  const created = await factory().create({ seed: 1573, controllers: { a: "external", b: "external" } });
  assert.ok(created.matchId, "Exercise actual frozen-host creation before reading the large fixture.");
  const world = game.create(1573, 12, { relicCount: 1, victoryTarget: 1 });
  for (const side of ["a", "b"]) {
    const deployment = game.initialPlan(side, world.entryBearings[side], world.arrival);
    deployment.ships = deployment.ships.slice(0, 1); game.deploy(world, side, deployment);
  }
  for (const [index, ship] of world.ships.entries()) {
    Object.assign(ship, { x: 4000000 + index * 300, y: 0, vx: 0, vy: 0 });
    ship.flight = { mode: "coast" }; ship.systems.sensor.mode = "fixed"; ship.systems.sensor.width = Math.PI * 2;
    ship.systems.laser.enabled = false;
    for (const module of ship.inventory) if (module.type === "laser" && module.mission) module.mission.enabled = false;
  }
  world.turn = 50; game.remember(world);
  await require(path.join(root, "builds", plan.buildId, "system-battle.js")).enter(world, game,
    [world.ships.map(ship => ship.id)]);
  await game.advance(world, 60);
  world.engagement.runnerCheckpoint = await game.exportRuntime(world);
  const id = crypto.randomUUID(), filename = path.join(dir, "matches", id + ".json"), stateHash = hashJSON(world);
  const saved = { id, kind: "system-match", schemaVersion: 5, buildId: plan.buildId, initialState: world,
    initialPending: { a: null, b: null }, continuation: { stateHash, pendingHash: hashJSON({ a: null, b: null }) },
    history: [], captainDecisions: [], stateHash, turn: world.turn, phase: world.phase, mode: world.mode,
    controllers: { a: "external", b: "external" },
    captainStrategy: { id: game.Captains.algorithms.id, version: game.Captains.algorithms.version },
    auth: Object.fromEntries(["a", "b"].map(side => [side, sha("small-preflight-" + side)])) };
  await Storage.writeMatch(filename, saved, { version: 2, expectedHead: null });
  const live = factory();
  for (const side of ["a", "b"]) await live.request(id, "small-preflight-" + side, "orders",
    { turn: world.turn, command: require("./helpers/ship-orders.cjs").continueUnchanged(
      await live.request(id, "small-preflight-" + side), { duration: 60, groups: [] }) });
  const before = await live.request(id, "small-preflight-a");
  await live.waitForRuntimeCache?.(id);
  assert.equal(before.turn, world.turn + 1); assert.ok(events.some(event => event.status === "published"));
  const liveWorld = metrics.world, advanceCount = metrics.advances.length, nativeRestore = game.restoreRuntime;
  assert.ok(advanceCount > 0, "The tiny physical runner must exercise passive advance instrumentation.");
  let restoredWorld;
  game.restoreRuntime = async (value, checkpoint) => {
    const answer = await nativeRestore(value, checkpoint); restoredWorld = value; return answer;
  };
  const head = sha(fs.readFileSync(filename)), after = await factory().request(id, "small-preflight-a");
  assert.deepEqual(after, before); assert.equal(sha(fs.readFileSync(filename)), head);
  assert.equal(metrics.advances.length, advanceCount); assert.ok(restoredWorld);
  assert.ok(events.some(event => event.status === "restored"));
  assert.equal(boundaryHash.copy().digest("hex").length, 64,
    "Taking the accepted-boundary proof must not finalize the live optional-probe audit.");
  const first = await probe(root, plan, game, liveWorld, metrics), second = await probe(root, plan, game, restoredWorld, metrics);
  for (const key of ["worldHash", "frameHash", "runtimeHash", "elapsedSeconds", "physicalSteps", "afterStepCount"])
    assert.deepEqual(first[key], second[key], "Small frozen-host continuation differs: " + key);
  write(path.join(root, "small-host-preflight-proof.json"), { buildId: plan.buildId, created: true,
    sourcePinned: true, publishedAndRestored: true, zeroHistoricalAdvances: true, authoritativeHeadUnchanged: true,
    continuationExact: true, events, resources: process.resourceUsage() });
  } finally {
    await Promise.all(services.map(service => service.close()));
  }
}
async function probe(root, plan, game, world, metrics) {
  const { hashJSON } = host(root, "json-hash.cjs"), start = performance.now();
  const calls = metrics.advances.length, steps = metrics.steps, time = world.time;
  await require(path.join(root, "builds", plan.buildId, "system-battle.js")).advance(world, game, .5);
  return { worldHash: hashJSON(world), frameHash: hashJSON(world.tacticalFrame),
    runtimeHash: world.mode === "tactical" ? hashJSON(await game.exportRuntime(world)) : null,
    observationHashes: Object.fromEntries(["a", "b"].map(side => [side, hashJSON(game.observe(world, side))])),
    elapsedSeconds: world.time - time, physicalSteps: metrics.advances.slice(calls),
    afterStepCount: metrics.steps - steps, elapsedMs: performance.now() - start };
}
async function prime(root, plan, game) {
  const Storage = host(root, "match-storage.cjs"), { hashJSON } = host(root, "json-hash.cjs");
  const cache = plan.cache, envelope = read(path.join(root, "source-envelope.json"));
  fs.mkdirSync(path.join(root, "matches"), { mode: 0o700 });
  fs.mkdirSync(path.join(root, "match-bases"), { mode: 0o700 });
  const reference = Storage.storageReference(envelope);
  fs.linkSync(path.join(plan.input, "match-bases", reference.hash + ".json"),
    path.join(root, "match-bases", reference.hash + ".json"));
  for (const id of new Set([cache.source.buildId, envelope.continuation.sourceHash]))
    fs.symlinkSync(path.join(plan.input, "builds", id), path.join(root, "builds", id));
  const parent = envelope.continuation.matchId;
  fs.copyFileSync(path.join(plan.input, "matches", parent + ".json"), path.join(root, "matches", parent + ".json"));
  fs.chmodSync(path.join(root, "matches", parent + ".json"), 0o600);
  const filename = path.join(root, "matches", plan.id + ".json");
  stage(root, "prime.decode-verified-immutable-base");
  const logical = await Storage.decodeMatch(envelope, filename);
  stage(root, "prime.verify-lineage");
  await host(root, "system-migration.cjs").verifyMigrationLineage(logical, root);
  stage(root, "prime.read-verified-mutable-and-latest-runtime");
  const world = component(plan.input, cache.mutable), runtime = component(plan.input, cache.runtime);
  world.engagement.runnerCheckpoint = logical.initialState.engagement.runnerCheckpoint;
  assert.equal(hashJSON(world), expected.accepted);
  stage(root, "prime.native-restore-and-roundtrip");
  const before = performance.now(), restored = await game.restoreRuntime(world, runtime);
  const runtimeHash = hashJSON(await game.exportRuntime(world));
  assert.equal(runtimeHash, hashJSON(runtime), "Native export changed the verified paused physical runtime.");
  assert.equal(hashJSON(world), expected.accepted);
  const native = { restored, runtimeHash, elapsedMs: performance.now() - before, worldHash: hashJSON(world) };
  write(path.join(root, "native-proof.json"), native);
  const pendingB = logical.history.findLast(row => row.phase === "orders" && row.turn === 50 && row.side === "b")?.command;
  assert.ok(pendingB, "The retained authentic B submission is required.");
  const saved = { ...logical, id: plan.id, buildId: plan.buildId, stateHash: expected.accepted,
    turn: world.turn, phase: world.phase, mode: world.mode,
    auth: Object.fromEntries(["a", "b"].map(side => [side, sha("snapshot-proof-" + side)])),
    history: logical.history.filter(row => row.phase !== "orders" || row.turn < 50),
    captainDecisions: (logical.captainDecisions || []).filter(row => row.turn < 50),
    executionTiming: (logical.executionTiming || []).filter(row => row.turn < 50),
  };
  delete saved.resolutionPending;
  for (const key of ["history", "captainDecisions", "executionTiming"]) saved[key] = Storage.immutableRecords(saved[key]);
  await Storage.writeMatch(filename, saved, { version: 2, expectedHead: null });
  const events = [], cacheAPI = host(root, "runtime-cache.cjs").createRuntimeCache({
    logDir: root, config: { acceptedBoundaryInterval: 1 }, onEvent: event => events.push(event),
  });
  stage(root, "prime.publish-production-cache");
  const staged = await cacheAPI.stage({ saved, world, game }); assert.ok(staged);
  await staged.publish(); assert.ok(events.some(event => event.status === "published"));
  write(path.join(root, "prime-cache-proof.json"), { native, events });
  return { pendingB, captainStrategy: saved.captainStrategy,
    prefixes: Object.fromEntries(["history", "captainDecisions", "executionTiming"]
      .map(key => [key, { count: saved[key].length, hash: hashJSON(saved[key]) }])) };
}
async function serviceProof(root, plan) {
  const { game, metrics, boundaryHash } = audit(root, plan), prepared = await prime(root, plan, game);
  global.gc?.();
  const Storage = host(root, "match-storage.cjs"), { hashJSON } = host(root, "json-hash.cjs");
  const rows = [], events = [], writeSpans = [];
  let measuring = false, finish, authoritativeCommitMs, authoritativeCommitMemory, submitStarted;
  const actualWrite = Storage.writeMatch;
  Storage.writeMatch = async (...args) => {
    const start = performance.now(), cpu = process.cpuUsage(), result = await actualWrite(...args);
    if (measuring) {
      const used = process.cpuUsage(cpu);
      writeSpans.push({ elapsedMs: performance.now() - start, cpuMs: (used.user + used.system) / 1000 });
    }
    return result;
  };
  const service = host(root, "system-service.cjs").createSystemService({
    logDir: root, atomicJSON: host(root, "durable-store.cjs").atomicJSON,
    matchStorageVersion: 2, runtimeCache: { acceptedBoundaryInterval: 1 },
    captainStrategy: { ...prepared.captainStrategy, async decide() { return { kind: "continue" }; } },
    onRuntimeCache(event) { events.push(event); },
    onStorageWrite(row) { if (measuring) { rows.push(row); if (row.completedExecution) {
      authoritativeCommitMs = performance.now() - submitStarted; authoritativeCommitMemory = process.memoryUsage();
      finish(row.completedExecution);
    } } },
  });
  const request = (side, action, body) => service.request(plan.id, "snapshot-proof-" + side, action, body);
  stage(root, "service.production-warm-load");
  await request("a"); assert.equal(metrics.advances.length, 0, "Warm load replayed physical history.");
  await request("b", "orders", { turn: 50, command: prepared.pendingB });
  global.gc?.();
  const completed = new Promise(resolve => { finish = resolve; }), start = performance.now(), cpu = process.cpuUsage();
  submitStarted = start;
  measuring = true;
  stage(root, "service.full-600s-and-66-writes");
  assert.equal((await request("a", "orders", { turn: 50, command: { duration: 600, groups: [] } })).resolving, true);
  const timing = await completed; assert.equal(timing.status, "accepted");
  while ((await request("a")).resolving) await new Promise(resolve => setTimeout(resolve, 5));
  measuring = false;
  const used = process.cpuUsage(cpu), saved = await Storage.readMatch(path.join(root, "matches", plan.id + ".json"));
  delete saved.initialState;
  const result = { buildId: plan.buildId, sourceBuildId: plan.sourceBuildId,
    wallMs: performance.now() - start, submitThroughAuthoritativeCommitMs: authoritativeCommitMs,
    authoritativeCommitMemory, advance: metrics.advanceSpans.at(-1), nativeSpans: metrics.nativeSpans,
    cacheDisabledOrdinaryPath: "unmeasured for this bounded-clone build; no extra heavy comparison run",
    cpuMs: (used.user + used.system) / 1000, timing,
    worldHash: saved.stateHash, frameHash: hashJSON(metrics.world.tacticalFrame),
    physicalAdvanceCalls: metrics.advances.length, afterStepCount: metrics.steps,
    afterStepHash: boundaryHash.copy().digest("hex"), storage: rows, writeSpans, cache: events,
    captainRequestsHash: hashJSON(saved.captainDecisions.filter(row => row.turn === 50)
      .map(row => ({ time: row.time, shipId: row.shipId, requestHash: row.requestHash }))),
    captainRecordsHash: hashJSON(saved.captainDecisions.filter(row => row.turn === 50)),
    observationHashes: {}, receiptHashes: {}, resources: process.resourceUsage(),
  };
  for (const side of ["a", "b"]) {
    result.observationHashes[side] = hashJSON(game.observe(metrics.world, side));
    result.receiptHashes[side] = hashJSON(await request(side, "receipt", { action: "orders", turn: 50 }));
  }
  await service.waitForRuntimeCache?.(plan.id);
  result.pausedRuntimeHash = read(path.join(root, "runtime-cache", plan.id, "current.json")).runtimeHash;
  result.prefixesUnchanged = {};
  for (const [key, prefix] of Object.entries(prepared.prefixes))
    result.prefixesUnchanged[key] = hashJSON(saved[key].slice(0, prefix.count)) === prefix.hash;
  result.prefixValidation = rows.reduce((sum, row) => {
    for (const key of Object.keys(sum)) sum[key] += row.prefixValidation[key];
    return sum;
  }, { retainedReferenceChecks: 0, retainedValueChecks: 0, hydratedRecords: 0 });
  write(path.join(root, "service-proof.json"), result);
  for (const [key, value] of Object.entries(plan.expectedProof)) assert.deepEqual(result[key], value, key);
  assert.ok(Object.values(result.prefixesUnchanged).every(Boolean));
  assert.equal(saved.stateHash, expected.final); assert.equal(metrics.steps, 1201);
  assert.equal(rows.length, 66, "Measure the actual66-write service path.");
  assert.equal(writeSpans.length, rows.length);
  assert.ok(result.prefixValidation.retainedReferenceChecks > 0);
  assert.equal(result.prefixValidation.retainedValueChecks, 0); assert.equal(result.prefixValidation.hydratedRecords, 0);
  assert.ok(events.some(event => event.status === "published"));
  global.gc?.();
  stage(root, "service.uninterrupted-0.5s-probe");
  write(path.join(root, "uninterrupted-probe.json"), await probe(root, plan, game, metrics.world, metrics));
}
async function cloneProof(root, plan) {
  stage(root, "clone.decode-canonical-cache");
  const Storage = host(root, "match-storage.cjs"), codec = host(root, "snapshot-codec.cjs");
  const { hashJSON, writeJSON } = host(root, "json-hash.cjs"), game = engine(root, plan);
  const saved = await Storage.readMatch(path.join(root, "matches", plan.id + ".json"));
  const current = read(path.join(root, "runtime-cache", plan.id, "current.json"));
  const world = await codec.readSnapshot(path.join(root, "runtime-cache", plan.id, current.generation, "world.tokens"), current.world);
  world.engagement.runnerCheckpoint = saved.initialState.engagement.runnerCheckpoint;
  delete saved.initialState;
  assert.equal(hashJSON(world), expected.final);
  const normalization = writeJSON(world, () => {});
  assert.ok(normalization.characters > MAX_STRING_LENGTH, "This must be the real beyond-V8-limit world, not synthetic padding.");
  const spans = {};
  async function span(name, callback) {
    stage(root, "clone." + name);
    global.gc?.(); const start = performance.now(); await callback(); spans[name] = performance.now() - start; global.gc?.();
    assert.equal(hashJSON(world), expected.final, name + " mutated the authoritative source.");
  }
  await span("cloneMs", async () => {
    const copy = host(root, "json-snapshot.js").cloneJSON(world);
    assert.notEqual(copy, world); assert.equal(hashJSON(copy), expected.final);
  });
  await span("reconfigurationValidationMs", () => game.validateCommands(world, "a",
    { duration: 600, groups: [], reconfigure: [] }));
  await span("previewMs", () => game.preview(world, "a", { duration: 600, groups: [] }, { horizon: 1 }));
  write(path.join(root, "clone-proof.json"), { worldHash: hashJSON(world), normalization, MAX_STRING_LENGTH,
    spans, resources: process.resourceUsage() });
}
async function restartProof(root, plan, { missingUninterruptedBaseline = false } = {}) {
  stage(root, "restart.production-warm-load");
  const { game, metrics } = audit(root, plan), events = [], restore = game.restoreRuntime;
  let restoredWorld;
  game.restoreRuntime = async (world, checkpoint) => {
    const answer = await restore(world, checkpoint); restoredWorld = world; return answer;
  };
  const saved = read(path.join(root, "matches", plan.id + ".json"));
  const service = host(root, "system-service.cjs").createSystemService({
    logDir: root, atomicJSON: host(root, "durable-store.cjs").atomicJSON,
    runtimeCache: { acceptedBoundaryInterval: 1 },
    captainStrategy: { ...saved.captainStrategy, async decide() { return { kind: "continue" }; } },
    onRuntimeCache(event) { events.push(event); },
  });
  const before = sha(fs.readFileSync(path.join(root, "matches", plan.id + ".json"))), start = performance.now();
  const observation = await service.request(plan.id, "snapshot-proof-a");
  assert.equal(observation.turn, 51); assert.ok(restoredWorld);
  assert.equal(metrics.advances.length, 0); assert.equal(metrics.steps, 0);
  assert.equal(sha(fs.readFileSync(path.join(root, "matches", plan.id + ".json"))), before);
  assert.ok(events.some(event => event.status === "restored"));
  const result = { zeroHistoricalAdvances: true, elapsedMs: performance.now() - start, events,
    nativeSpans: metrics.nativeSpans,
    worldHash: host(root, "json-hash.cjs").hashJSON(restoredWorld), resources: process.resourceUsage() };
  assert.equal(result.worldHash, expected.final);
  write(path.join(root, "restart-proof.json"), result);
  global.gc?.();
  stage(root, "restart.restored-0.5s-probe");
  const continued = await probe(root, plan, game, restoredWorld, metrics), baselineFile = path.join(root, "uninterrupted-probe.json");
  if (fs.existsSync(baselineFile)) {
    const uninterrupted = read(baselineFile);
    for (const key of ["worldHash", "frameHash", "runtimeHash", "elapsedSeconds", "physicalSteps", "afterStepCount"])
      assert.deepEqual(continued[key], uninterrupted[key], "Restored0.5s probe differs: " + key);
    continued.uninterruptedComparison = { status: "exact" };
  } else {
    assert.ok(missingUninterruptedBaseline, "An uninterrupted baseline is required for the full original proof.");
    continued.uninterruptedComparison = { status: "unavailable",
      reason: "Prior optional hot probe failed in instrumentation after the authoritative accepted commit; no hot baseline was persisted." };
  }
  write(path.join(root, "restored-probe.json"), continued);
}
function verifyFrozenHost(root, plan) {
  for (const [name, hash] of Object.entries(plan.hostHashes))
    assert.equal(sha(fs.readFileSync(path.join(root, "host", name))), hash, "Prepared host changed: " + name);
  if (plan.hostManifestHash) assert.equal(sha(fs.readFileSync(path.join(root, "host", "manifest.json"))), plan.hostManifestHash);
  const build = path.join(root, "builds", plan.buildId), manifest = read(path.join(build, "manifest.json"));
  assert.equal(manifest.id, plan.buildId);
  const source = Object.fromEntries(manifest.files.map(name => [name, fs.readFileSync(path.join(build, name), "utf8")]));
  assert.equal(host(root, "game-server.cjs").digest(source, manifest.files), plan.buildId, "Prepared pinned engine changed.");
}
async function runPhases(root, phases, deadline, resumed = false) {
  const resources = {};
  for (const phase of phases) await new Promise((resolve, reject) => {
    const child = spawn(process.execPath, ["--max-old-space-size=8192", "--expose-gc", __filename,
      resumed === "final" ? "final-worker" : resumed ? "resume-worker" : "worker", root, phase],
      { stdio: "inherit" });
    let failure, sampledRssBytes = 0;
    const byStage = {};
    const timer = setInterval(() => {
      try {
        guard(root, deadline);
        let sample;
        try { sample = execFileSync("ps", ["-o", "rss=", "-p", String(child.pid)], { encoding: "utf8" }).trim(); }
        catch (error) { if (error.status === 1) return; throw error; }
        if (sample) {
          const bytes = Number(sample) * 1024;
          assert.ok(Number.isSafeInteger(bytes) && bytes > 0, "Could not verify worker RSS.");
          sampledRssBytes = Math.max(sampledRssBytes, bytes);
          const current = read(path.join(root, "progress.json")).stage;
          byStage[current] = Math.max(byStage[current] || 0, bytes);
          assert.ok(bytes < 10 * GiB, "Worker reached the10 GiB sampled RSS abort threshold.");
        }
      }
      catch (error) { failure ||= error; child.kill("SIGTERM"); }
    }, 1000);
    child.once("error", error => { clearInterval(timer); reject(error); });
    child.once("exit", code => { clearInterval(timer); resources[phase] = { sampledRssBytes, byStage };
      write(path.join(root, resumed === "final" ? "final-sampled-resources.json" :
        resumed ? "resume-sampled-resources.json" : "sampled-resources.json"), resources); code === 0 && !failure ? resolve() :
      reject(failure || new Error(phase + " failed; no automatic retry.")); });
  });
  guard(root, deadline);
  return resources;
}
async function run(root) {
  root = path.resolve(root); const plan = read(path.join(root, "plan.json"));
  assert.equal(sha(fs.readFileSync(__filename)), plan.harnessHash, "Harness changed after preparation.");
  verifyFrozenHost(root, plan);
  const deadline = Math.min(Date.now() + 600000, plan.absoluteDeadline ?? Infinity);
  guard(root, deadline);
  fs.writeFileSync(path.join(root, "run-intent.json"), JSON.stringify({ startedAt: Date.now(), deadline }), { flag: "wx", mode: 0o600 });
  const resources = await runPhases(root, ["preflight", "service", "clone", "restart"], deadline);
  write(path.join(root, "summary.json"), { exact: true, buildId: plan.buildId,
    bytes: usage(root), completedAt: new Date().toISOString(), resources,
    proofs: ["small-host-preflight-proof.json", "native-proof.json", "prime-cache-proof.json", "service-proof.json", "clone-proof.json", "restart-proof.json",
      "uninterrupted-probe.json", "restored-probe.json"] });
  console.log(JSON.stringify(read(path.join(root, "summary.json"))));
}
function prepareAcceptedResume(root, authorization) {
  root = path.resolve(root); const plan = read(path.join(root, "plan.json"));
  assert.ok(typeof authorization === "string" && authorization.trim() && authorization.length <= 256,
    "A fresh explicit operator authorization is required; old timers are never extended.");
  verifyFrozenHost(root, plan);
  const previousIntent = read(path.join(root, "run-intent.json")), proof = read(path.join(root, "service-proof.json"));
  assert.ok(Number.isFinite(previousIntent.deadline));
  for (const [key, value] of Object.entries(plan.expectedProof)) assert.deepEqual(proof[key], value, key);
  const published = read(path.join(root, "runtime-cache", plan.id, "current.json"));
  assert.equal(published.stateHash, expected.final); assert.equal(published.turn, 51); assert.equal(published.buildId, plan.buildId);
  assert.equal(published.runtimeHash, proof.pausedRuntimeHash); assert.equal(published.frameHash, proof.frameHash);
  for (const name of ["clone-proof.json", "restart-proof.json", "restored-probe.json", "resume-summary.json"])
    assert.ok(!fs.existsSync(path.join(root, name)), "Refusing to overwrite a completed phase: " + name);
  const intent = { startedAt: Date.now(), deadline: Date.now() + 600000, authorization, previousIntent,
    originalHarnessHash: plan.harnessHash, harnessHash: sha(fs.readFileSync(__filename)), buildId: plan.buildId,
    phases: ["clone", "restart"], missingUninterruptedBaseline: !fs.existsSync(path.join(root, "uninterrupted-probe.json")),
    method: "Read the already accepted published generation only; no new600s rollout, historical reconstruction or provider invocation." };
  guard(root, intent.deadline);
  fs.writeFileSync(path.join(root, "resume-intent.json"), JSON.stringify(intent), { flag: "wx", mode: 0o600 });
  return intent;
}
async function resumeAccepted(root, authorization) {
  root = path.resolve(root); const intent = prepareAcceptedResume(root, authorization);
  const resources = await runPhases(root, intent.phases, intent.deadline, true);
  write(path.join(root, "resume-summary.json"), { acceptedWorldExact: true, buildId: intent.buildId,
    completedAt: new Date().toISOString(), bytes: usage(root), resources,
    uninterruptedFutureComparison: intent.missingUninterruptedBaseline ? "unavailable-prior-audit-failure" : "exact",
    proofs: ["service-proof.json", "clone-proof.json", "restart-proof.json", "restored-probe.json"] });
  console.log(JSON.stringify(read(path.join(root, "resume-summary.json"))));
}
function compareProbe(actual, reference) {
  for (const key of ["worldHash", "frameHash", "runtimeHash", "elapsedSeconds", "physicalSteps", "afterStepCount"])
    assert.deepEqual(actual[key], reference[key], "Bounded continuation differs: " + key);
  if (reference.observationHashes) assert.deepEqual(actual.observationHashes, reference.observationHashes);
}
async function finalBoundary(root, sourceRoot, sourcePlan, game, world) {
  const { hashJSON } = host(sourceRoot, "json-hash.cjs"), published = read(path.join(root, "runtime-cache", read(path.join(root, "plan.json")).id, "current.json"));
  const value = { worldHash: hashJSON(world), frameHash: hashJSON(world.tacticalFrame),
    pausedRuntimeHash: hashJSON(await game.exportRuntime(world)),
    observationHashes: Object.fromEntries(["a", "b"].map(side => [side, hashJSON(game.observe(world, side))])) };
  assert.equal(value.worldHash, published.stateHash); assert.equal(value.frameHash, published.frameHash);
  assert.equal(value.pausedRuntimeHash, published.runtimeHash);
  return { ...value, engineBuildId: sourcePlan.buildId };
}
async function finalCurrentHost(root, plan, intent) {
  stage(root, "final.current-host-source-pinned-warm-load");
  const { game, metrics } = audit(root, plan), sourceRoot = intent.currentRoot, events = [], restore = game.restoreRuntime;
  let world;
  game.restoreRuntime = async (value, checkpoint) => { const result = await restore(value, checkpoint); world = value; return result; };
  const filename = path.join(root, "matches", plan.id + ".json"), saved = read(filename), before = sha(fs.readFileSync(filename));
  const officerDirectoryExisted = fs.existsSync(path.join(root, "officer-work"));
  const service = host(sourceRoot, "system-service.cjs").createSystemService({
    logDir: root, atomicJSON: host(sourceRoot, "durable-store.cjs").atomicJSON,
    runtimeCache: { acceptedBoundaryInterval: 1 },
    captainStrategy: { ...saved.captainStrategy, async decide() { throw new Error("Read-only compatibility must not dispatch a provider."); } },
    onRuntimeCache: event => events.push(event),
  });
  const started = performance.now(), observation = await service.request(plan.id, "snapshot-proof-a");
  assert.equal(observation.turn, 51); assert.ok(world); assert.equal(metrics.advances.length, 0); assert.equal(metrics.steps, 0);
  assert.equal(fs.existsSync(path.join(root, "officer-work")), officerDirectoryExisted);
  const boundary = await finalBoundary(root, sourceRoot, plan, game, world);
  write(path.join(root, "final-current-host-proof.json"), { ...boundary, hostBuildId: intent.currentBuildId,
    zeroHistoricalAdvances: true, elapsedMs: performance.now() - started, events, nativeSpans: metrics.nativeSpans });
  global.gc?.(); stage(root, "final.current-host-restored-0.5s");
  const continued = await probe(root, plan, game, world, metrics);
  compareProbe(continued, read(path.join(root, "restored-probe.json")));
  assert.equal(sha(fs.readFileSync(filename)), before);
  write(path.join(root, "final-current-host-probe.json"), { ...continued, comparison: "restored-baseline-not-hot" });
}
async function finalCurrentRoot(root, plan, intent) {
  stage(root, "final.current-root-decode-verified-accepted51");
  const sourceRoot = intent.currentRoot, sourcePlan = read(path.join(sourceRoot, "plan.json")), { game, metrics } = audit(sourceRoot, sourcePlan);
  const Storage = host(sourceRoot, "match-storage.cjs"), codec = host(sourceRoot, "snapshot-codec.cjs");
  const saved = await Storage.readMatch(path.join(root, "matches", plan.id + ".json"));
  const published = read(path.join(root, "runtime-cache", plan.id, "current.json")), dir = path.join(root, "runtime-cache", plan.id, published.generation);
  const world = await codec.readSnapshot(path.join(dir, "world.tokens"), published.world);
  world.engagement.runnerCheckpoint = saved.initialState.engagement.runnerCheckpoint;
  delete saved.initialState; global.gc?.();
  let physical = await codec.readSnapshot(path.join(dir, "physical.tokens"), published.physical);
  stage(root, "final.current-root-native-restore");
  await game.restoreRuntime(world, physical); physical = null; global.gc?.();
  assert.equal(metrics.advances.length, 0); assert.equal(metrics.steps, 0);
  const boundary = await finalBoundary(root, sourceRoot, sourcePlan, game, world);
  write(path.join(root, "final-current-root-proof.json"), { ...boundary, zeroHistoricalAdvances: true,
    method: "Explicit current-source counterfactual; original cache identity and pinned source remain unchanged.", nativeSpans: metrics.nativeSpans });
  global.gc?.(); stage(root, "final.current-root-0.5s");
  const continued = await probe(sourceRoot, sourcePlan, game, world, metrics);
  compareProbe(continued, read(path.join(root, "final-current-host-probe.json")));
  write(path.join(root, "final-current-root-probe.json"), { ...continued, comparison: "current-vs-frozen-source-not-hot" });
}
async function finishHot(root, plan, game, world, metrics, boundaryHash, { seconds, pendingB, entries, strategy, reference }) {
  const Storage = host(root, "match-storage.cjs"), { hashJSON } = host(root, "json-hash.cjs"), records = [];
  const calls = metrics.advances.length, steps = metrics.steps, restores = metrics.nativeSpans.filter(row => row.operation === "restoreRuntime").length;
  assert.equal(calls, 0); assert.equal(steps, 0);
  for (const [side, command] of [["a", { duration: seconds, groups: [] }], ["b", pendingB]]) game.applyCommands(world, side, command);
  await game.advance(world, seconds, { entries: game.clone(entries), strategy: { ...strategy, async decide() { return { kind: "continue" }; } },
    async record(rows) { records.push(...Storage.immutableRecords(rows)); } });
  const boundary = { worldHash: hashJSON(world), frameHash: hashJSON(world.tacticalFrame),
    pausedRuntimeHash: hashJSON(await game.exportRuntime(world)), afterStepCount: metrics.steps,
    physicalAdvanceCalls: metrics.advances.length, afterStepHash: boundaryHash.copy().digest("hex"),
    captainRequestsHash: hashJSON(records.map(row => ({ time: row.time, shipId: row.shipId, requestHash: row.requestHash }))),
    captainRecordsHash: hashJSON(records),
    observationHashes: Object.fromEntries(["a", "b"].map(side => [side, hashJSON(game.observe(world, side))])) };
  write(path.join(root, "final-hot-boundary-proof.json"), boundary);
  for (const [key, value] of Object.entries(plan.expectedProof)) if (Object.hasOwn(boundary, key)) assert.deepEqual(boundary[key], value, key);
  const runnersAtAccepted51 = metrics.runnerCreations;
  global.gc?.(); stage(root, "final.hot-uninterrupted-0.5s");
  const continued = await probe(root, plan, game, world, metrics);
  assert.equal(metrics.nativeSpans.filter(row => row.operation === "restoreRuntime").length, restores,
    "The hot runner must never restore at accepted51.");
  assert.equal(metrics.runnerCreations, runnersAtAccepted51, "The accepted51 hot runner must continue without replacement.");
  compareProbe(continued, reference);
  write(path.join(root, "final-hot-probe.json"), { ...continued, comparison: "uninterrupted-hot-vs-restored",
    restoreCallsAfterAccepted50: 0, runnerReplacementsAfterAccepted51: 0, historicalAdvanceCalls: 0 });
  return { boundary, continued };
}
async function finalHot(root, plan, { seconds = 600 } = {}) {
  stage(root, "final.hot-read-verified-accepted50");
  const { game, metrics, boundaryHash } = audit(root, plan), Storage = host(root, "match-storage.cjs");
  const logical = await Storage.decodeMatch(read(path.join(root, "source-envelope.json")), path.join(root, "matches", plan.id + ".json"));
  const original = logical.initialState.engagement.runnerCheckpoint; delete logical.initialState; global.gc?.();
  const world = component(plan.input, plan.cache.mutable); world.engagement.runnerCheckpoint = original;
  assert.equal(host(root, "json-hash.cjs").hashJSON(world), plan.cache.worldHash);
  let physical = component(plan.input, plan.cache.runtime);
  stage(root, "final.hot-native-restore-accepted50"); await game.restoreRuntime(world, physical);
  physical = null; global.gc?.(); assert.equal(metrics.advances.length, 0);
  const pendingB = logical.history.findLast(row => row.phase === "orders" && row.turn === 50 && row.side === "b")?.command;
  assert.ok(pendingB);
  await finishHot(root, plan, game, world, metrics, boundaryHash, { seconds, pendingB,
    entries: (logical.captainDecisions || []).filter(row => row.turn < 50),
    strategy: read(path.join(root, "matches", plan.id + ".json")).captainStrategy,
    reference: read(path.join(root, "final-current-host-probe.json")) });
}
async function runFinal(root, authorization, includeHot) {
  root = path.resolve(root); const plan = read(path.join(root, "plan.json")), startedAt = Date.now(), deadline = startedAt + 600000;
  assert.ok(typeof authorization === "string" && authorization.trim() && authorization.length <= 256, "Fresh explicit authorization is required.");
  verifyFrozenHost(root, plan); guard(root, deadline);
  assert.equal(read(path.join(root, "resume-summary.json")).acceptedWorldExact, true);
  assert.equal(read(path.join(root, "clone-proof.json")).worldHash, expected.final);
  assert.equal(read(path.join(root, "restart-proof.json")).zeroHistoricalAdvances, true);
  const currentRoot = path.join(root, "final-current"); prepare(plan.input, currentRoot);
  const currentPlan = read(path.join(currentRoot, "plan.json")); verifyFrozenHost(currentRoot, currentPlan);
  const intent = { startedAt, deadline, authorization, currentRoot, currentBuildId: currentPlan.buildId,
    currentHostManifestHash: currentPlan.hostManifestHash, includeHot,
    harnessHash: sha(fs.readFileSync(__filename)), phases: ["final-preflight", "current-host", "current-root", ...(includeHot ? ["hot-baseline"] : [])] };
  fs.writeFileSync(path.join(root, "final-intent.json"), JSON.stringify(intent), { flag: "wx", mode: 0o600 });
  const resources = await runPhases(root, intent.phases, deadline, "final");
  write(path.join(root, "final-summary.json"), { currentHostAndRootExact: true, currentBuildId: currentPlan.buildId,
    frozenBuildId: plan.buildId, hotVsRestored: includeHot ? "exact" : "not-run", resources, bytes: usage(root) });
  console.log(JSON.stringify(read(path.join(root, "final-summary.json"))));
}
async function main() {
  const [mode, first, second] = process.argv.slice(2);
  if (mode === "prepare") return prepare(first, second);
  if (mode === "run") return run(first);
  if (mode === "resume-accepted") return resumeAccepted(first, second);
  if (mode === "verify-current" || mode === "verify-final") return runFinal(first, second, mode === "verify-final");
  if (mode === "final-worker") {
    const root = path.resolve(first), plan = read(path.join(root, "plan.json")), intent = read(path.join(root, "final-intent.json"));
    guard(root, intent.deadline);
    assert.equal(sha(fs.readFileSync(__filename)), intent.harnessHash, "Final-proof harness changed after authorization.");
    verifyFrozenHost(root, plan);
    const currentPlan = read(path.join(intent.currentRoot, "plan.json")); verifyFrozenHost(intent.currentRoot, currentPlan);
    const operation = { "final-preflight": () => servicePreflight(intent.currentRoot, currentPlan),
      "current-host": () => finalCurrentHost(root, plan, intent), "current-root": () => finalCurrentRoot(root, plan, intent),
      "hot-baseline": () => { assert.equal(intent.includeHot, true); return finalHot(root, plan); } }[second];
    assert.ok(operation, "Unknown final verification phase."); stage(root, second); await operation(); return;
  }
  if (mode === "worker" || mode === "resume-worker") {
    const root = path.resolve(first), plan = read(path.join(root, "plan.json")),
      intent = read(path.join(root, mode === "resume-worker" ? "resume-intent.json" : "run-intent.json"));
    guard(root, intent.deadline);
    if (mode === "resume-worker") assert.ok(["clone", "restart"].includes(second), "Only accepted-generation checks may resume.");
    const operation = { preflight: servicePreflight, service: serviceProof, clone: cloneProof, restart: restartProof }[second];
    assert.ok(operation, "Unknown proof phase."); stage(root, second + ".dependency-preflight");
    codecAudit(root); preflight(root); await operation(root, plan, intent); return;
  }
  console.log("Prepare only: node tests/large-snapshot-cache-proof.cjs prepare <existing-cache-directory> <new-output-directory>\nHeavy, requires explicit approval: node --max-old-space-size=8192 --expose-gc tests/large-snapshot-cache-proof.cjs run <prepared-output-directory>");
}
if (require.main === module) main().catch(error => {
  const root = process.argv[3];
  if (root && fs.existsSync(root)) {
    try { write(path.join(root, "failure-" + (process.argv[4] || process.argv[2]) + ".json"),
      { code: error.code, message: error.message, stack: error.stack?.slice(0, 8192),
        stage: fs.existsSync(path.join(root, "progress.json")) ? read(path.join(root, "progress.json")) : null,
        resources: process.resourceUsage() }); } catch {}
  }
  console.error(error.stack); process.exitCode = 1;
});
module.exports = { prepare, run, guard, audit, preflight, servicePreflight, prepareAcceptedResume, resumeAccepted,
  compareProbe, finishHot, probe, finalCurrentHost, finalCurrentRoot, finalHot };
