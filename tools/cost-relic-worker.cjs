"use strict";
const fs = require("node:fs"), path = require("node:path"), crypto = require("node:crypto");
const inspector = require("node:inspector");
const { performance } = require("node:perf_hooks");
const ROOT = path.resolve(__dirname, "..");
const VERSION = "relic-late@2";
const sha = value => crypto.createHash("sha256").update(JSON.stringify(value)).digest("hex");
const save = (file, value) => {
  fs.writeFileSync(file + ".candidate", JSON.stringify(value, null, 2) + "\n", { mode: 0o600 });
  fs.renameSync(file + ".candidate", file);
};
// tools/cost-fixtures.cjs writes fixture.json with the save pin, the sealed turn commands
// and the generation host's accepted end of that window.
function descriptor(directory) {
  const manifest = path.join(directory, "fixture.json");
  if (!fs.existsSync(manifest)) return null;
  const bytes = fs.readFileSync(manifest), fixture = JSON.parse(bytes);
  if (fixture.version !== VERSION || fixture.rulesVersion !== 20 || typeof fixture.matchId !== "string" ||
      !Number.isSafeInteger(fixture.turn) || fixture.expectedTurn !== fixture.turn + 1 || !Number.isFinite(fixture.expectedTime) ||
      fixture.captainStrategy?.id !== "standing-orders" || fixture.captainStrategy.version !== "1" ||
      fixture.captainStrategy.builtin !== true || !fixture.commands?.a || !fixture.commands?.b)
    throw new Error("RELIC_FIXTURE_IDENTITY");
  const file = path.join(directory, "saves", fixture.matchId, fixture.save.file);
  if (!fs.existsSync(file)) return null;
  const save = fs.readFileSync(file);
  if (crypto.createHash("sha256").update(save).digest("hex") !== fixture.save.sha256 || save.length !== fixture.save.bytes)
    throw new Error("RELIC_FIXTURE_IDENTITY");
  return { ...fixture, descriptorSha256: crypto.createHash("sha256").update(bytes).digest("hex"), fixtureHash: sha(fixture) };
}
async function run(config) {
  const fixture = descriptor(config.fixtureDirectory);
  if (!fixture) return { status: "INCOMPLETE", code: "RELIC_FIXTURE_MISSING", windows: [],
    fixture: { version: VERSION, rulesVersion: 20, saveSha256: null, fixtureHash: null } };
  const Instrumentation = require("./cost-instrumentation.cjs");
  const instrumented = Instrumentation.install();
  // Match the ordinary host's yielding bootstrap without capture/persistence.
  const S = require("../replay-live-hooks.cjs").loadScheduling(ROOT);
  const boundary = await require("../boundary-store.cjs").restoreSave(
    path.join(config.fixtureDirectory, "saves", fixture.matchId), fixture.save);
  const world = boundary.world;
  await require("../boundary-state.cjs").restore(world, boundary.modules);
  const Fleet = require("../fleet-intelligence.js");
  Fleet.settleBubbles(world);
  if (boundary.native) await S.restoreRuntime(world, boundary.native);
  if (world.turn !== fixture.turn || world.rules.version !== 20) throw new Error("RELIC_FIXTURE_BOUNDARY");
  const doctrineResult=config.doctrineMode?require("./doctrine-recorded-cost.cjs").install(config.doctrineMode,S,world):null;
  save(config.commandsFile, { ...fixture, fixtureHash: undefined, descriptorSha256: undefined });
  const initial = Object.fromEntries(["a", "b"].map(side => [side, sha(S.observe(world, side))]));
  process.send?.({ type: "ready", fixture: { version: fixture.version, rulesVersion: 20,
    fixtureHash: fixture.fixtureHash, saveSha256: fixture.save.sha256 }, initialObservationHash: sha(initial) });
  const session = new inspector.Session();
  const post = (method, params = {}) => new Promise((resolve, reject) =>
    session.post(method, params, (error, value) => error ? reject(error) : resolve(value)));
  if (config.allocation || config.profile) session.connect();
  let peakRSS = 0, peakHeap = 0, samples = 0;
  const sample = () => { const m = process.memoryUsage(); peakRSS = Math.max(peakRSS, m.rss);
    peakHeap = Math.max(peakHeap, m.heapUsed); samples++; };
  sample();
  const timer = setInterval(sample, 100), decisions = [];
  try {
    if (config.allocation) await post("HeapProfiler.startSampling", {
      samplingInterval: config.allocationInterval, includeObjectsCollectedByMajorGC: true,
      includeObjectsCollectedByMinorGC: true });
    if (config.profile) { await post("Profiler.enable"); await post("Profiler.start"); }
    if (instrumented) Instrumentation.begin();
    const from = world.time, start = performance.now(), cpuStart = process.cpuUsage();
    for (const side of ["a", "b"]) await S.applyCommandsAsync(world, side, fixture.commands[side]);
    const appliedAt = performance.now();
    await S.advance(world, 600, { strategy: S.Captains.algorithms, entries: [],
      record: async records => { decisions.push(...records); } });
    const advancedAt = performance.now();
    const views = Object.fromEntries(["a", "b"].map(side => [side, S.observe(world, side)]));
    const end = performance.now(), cpu = process.cpuUsage(cpuStart);
    sample(); clearInterval(timer);
    const counters = instrumented ? Instrumentation.snapshot() : null;
    let profile = null, allocation = null;
    if (config.profile) {
      const raw = (await post("Profiler.stop")).profile;
      save(path.join(config.directory, "window.cpuprofile"), raw);
      profile = require("./cost-profile.cjs").summarize(raw);
    }
    if (config.allocation) allocation = require("./cost-worker.cjs").allocationSummary(
      (await post("HeapProfiler.stopSampling")).profile);
    const perSideObservationHashes = Object.fromEntries(["a", "b"].map(side => [side, sha(views[side])]));
    const receiverHashes = Object.fromEntries(world.ships.map(ship => [ship.id, sha(Fleet.snapshot(ship))]));
    const owned = world.ships.map(ship => ({ id: ship.id, alive: ship.alive, layer: ship.layer,
      x: ship.x, y: ship.y, vx: ship.vx, vy: ship.vy, carryingRelic: ship.carryingRelic,
      modules: ship.inventory.map(m => ({ id: m.id, hp: m.hp })) }));
    const parity = { initial, perSideObservationHashes, receiverHashes, ownedHash: sha(owned),
      cargoHash: sha(world.relics), decisionsHash: sha(decisions),
      captainRequestsHash: sha(decisions.map(d => [d.shipId, d.time, d.requestHash])),
      ordersHash: sha(world.ships.map(s => [s.id, s.flight, s.systems, s.inventory.map(m => [m.id, m.mission])])) };
    save(path.join(config.directory, "parity.json"), { ...parity, owned, decisions });
    const duration = world.time - from;
    // A source whose rules end the recorded turn elsewhere is no longer the pinned workload. Only an
    // explicit --allow-divergence run measures that actual window, labelled and not comparable to it.
    const divergence = world.turn !== fixture.expectedTurn || world.time !== fixture.expectedTime ?
      { expectedTurn: fixture.expectedTurn, expectedTime: fixture.expectedTime, turn: world.turn, time: world.time } : null;
    if (divergence && !config.allowDivergence) throw new Error("RELIC_ACCEPTANCE_DIVERGED");
    const metrics = { wallMs: end - start, cpuMs: (cpu.user + cpu.system) / 1000,
      cpuUserMs: cpu.user / 1000, cpuSystemMs: cpu.system / 1000,
      allocatedBytesEstimate: allocation?.estimatedBytes ?? null, sampledPeakRSSBytes: peakRSS,
      sampledPeakHeapBytes: peakHeap, lifetimePeakRSSBytes: process.resourceUsage().maxRSS * 1024 };
    const row = { from, to: world.time, turn: fixture.turn, duration, metrics, counters, allocation, profile,
      memorySamples: samples, perSimSecond: { wallMs: metrics.wallMs / duration, cpuMs: metrics.cpuMs / duration },
      phasesMs: { commands: appliedAt - start, advance: advancedAt - appliedAt, observe: end - advancedAt },
      observationHash: sha(views), parity, ...(divergence ? { divergence } : {}) };
    save(config.progressFile, { status: "complete", windows: [row] });
    process.send?.({ type: "window", row });
    return { status: "complete", fixture: { version: fixture.version, rulesVersion: 20,
      fixtureHash: fixture.fixtureHash, descriptorSha256: fixture.descriptorSha256, saveSha256: fixture.save.sha256 }, windows: [row],
      observationHashes: [row.observationHash], portableLogHash: fixture.fixtureHash, parity, profile,
      ...(doctrineResult?{doctrine:doctrineResult()}:{}),
      time: world.time, turn: world.turn };
  } finally {
    clearInterval(timer);
    if (config.allocation || config.profile) session.disconnect();
  }
}
if (require.main === module) {
  const config = JSON.parse(fs.readFileSync(process.argv[2]));
  run(config).then(result => {
    save(config.resultFile, result); process.send?.({ type: "done", result }); process.disconnect?.();
  }).catch(error => {
    const result = { status: "failed", code: error.code ?? error.message, name: error.name };
    save(config.resultFile, result); process.send?.({ type: "failed", result }); process.disconnect?.();
    process.exitCode = 1;
  });
}
module.exports = { descriptor, VERSION };
