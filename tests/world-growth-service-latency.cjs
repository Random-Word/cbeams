"use strict";
// node tests/world-growth-service-latency.cjs UNUSED_OUTPUT HOST_SOURCE
// Uses the same 14-hull fixture as world-growth-benchmark through a real host.
const fs = require("node:fs/promises"), path = require("node:path"), crypto = require("node:crypto");
const assert = require("node:assert/strict");
async function run() {
  const root = path.resolve(process.argv[2]), source = path.resolve(process.argv[3] || ".");
  await fs.mkdir(root, { mode: 0o700 });
  const host = name => require(path.join(source, name)), { ASSETS, digest } = host("game-server.cjs");
  const { hashJSON } = host("json-hash.cjs"), { atomicJSON } = host("durable-store.cjs");
  const files = Object.fromEntries(await Promise.all(ASSETS.map(async name => [name, await fs.readFile(path.join(source, name), "utf8")])));
  const buildId = digest(files, ASSETS), build = path.join(root, "builds", buildId);
  await fs.mkdir(build, { recursive: true, mode: 0o700 });
  await fs.mkdir(path.join(root, "matches"), { mode: 0o700 });
  for (const [name, content] of Object.entries(files)) await fs.writeFile(path.join(build, name), content, { mode: 0o600 });
  await atomicJSON(path.join(build, "manifest.json"), { id: buildId, files: ASSETS });
  const S = require(path.join(build, "system-model.js")), B = require(path.join(build, "system-battle.js"));
  const rulesVersion = Number(process.env.RULES_VERSION || 17);
  if (![17, 18, 19].includes(rulesVersion)) throw new Error("RULES_VERSION must be 17, 18 or 19.");
  const world = await require("./helpers/world-growth-fixture.cjs")(S, B, { rulesVersion });
  world.engagement.runnerCheckpoint = await S.exportRuntime(world);
  const id = crypto.randomUUID(), pending = { a: null, b: null }, stateHash = hashJSON(world);
  const saved = { id, kind: "system-match", schemaVersion: 5, buildId, initialState: world,
    initialPending: pending, continuation: { stateHash, pendingHash: hashJSON(pending) }, history: [], captainDecisions: [],
    captainStrategy: { id: S.Captains.algorithms.id, version: S.Captains.algorithms.version },
    stateHash, turn: world.turn, phase: world.phase, mode: world.mode, resolutionPolicy: "background-v1",
    controllers: { a: "external", b: "external" },
    auth: Object.fromEntries(["a", "b"].map(side => [side, crypto.createHash("sha256").update(side).digest("hex")])) };
  const Storage = host("match-storage.cjs");
  await Storage.writeMatch(path.join(root, "matches", id + ".json"), saved, { version: 2, expectedHead: null });
  let liveWorld, committedAt;
  const advance = S.advance, events = [], writes = [];
  S.advance = async (...args) => { const result = await advance(...args); liveWorld = args[0]; return result; };
  const service = host("system-service.cjs").createSystemService({ logDir: root, atomicJSON,
    backgroundResolution: true, runtimeCache: { acceptedBoundaryInterval: 1 },
    onRuntimeCache: event => events.push(event),
    onStorageWrite: row => { writes.push(row); if (row.completedExecution?.status === "accepted") committedAt = performance.now(); } });
  try {
    const a = await service.request(id, "a"), b = await service.request(id, "b");
    const command = observation => require("./helpers/ship-orders.cjs").continueUnchanged(observation, { duration: 30, groups: [] });
    await service.request(id, "a", "orders", { turn: a.turn, command: command(a) });
    const started = performance.now();
    await service.request(id, "b", "orders", { turn: b.turn, command: command(b) });
    let accepted;
    do {
      await new Promise(resolve => setTimeout(resolve, 10));
      accepted = await service.request(id, "a");
      assert.ok(performance.now() - started < 180000, "Accepted-boundary latency fixture exceeded three minutes.");
    } while (accepted.resolving);
    const acceptanceMs = performance.now() - started;
    assert.equal(accepted.turn, a.turn + 1);
    if (service.waitForRuntimeCache) await service.waitForRuntimeCache(id);
    const physical = await S.exportRuntime(liveWorld);
    const durable = await Storage.readMatch(path.join(root, "matches", id + ".json"));
    const report = { workload: "orbit-guided-skirmish-growth-v1", source, buildId, startTime: a.time, time: accepted.time,
      acceptanceMs, authoritativeCommitMs: committedAt - started,
      nativeExecutionMs: durable.executionTiming.at(-1).elapsedMs, cache: events,
      stateHash: durable.stateHash, observationHashes: ["a", "b"].map(side => hashJSON(S.observe(liveWorld, side))),
      physicalHash: hashJSON(physical.runner), frameHash: physical.frameHash,
      memory: process.memoryUsage(), writes };
    await fs.writeFile(path.join(root, "latency.json"), JSON.stringify(report, null, 2), { mode: 0o600 });
    console.log(JSON.stringify({ acceptanceMs, authoritativeCommitMs: report.authoritativeCommitMs,
      nativeExecutionMs: report.nativeExecutionMs, cache: events.filter(e => e.status === "published"), memory: report.memory }));
  } finally { S.advance = advance; await service.close(); }
}
run().catch(error => { console.error(error); process.exitCode = 1; });
