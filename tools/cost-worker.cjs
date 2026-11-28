"use strict";
const fs = require("node:fs");
const path = require("node:path");
const crypto = require("node:crypto");
const inspector = require("node:inspector");
const { performance, PerformanceObserver } = require("node:perf_hooks");
const Instrumentation = require("./cost-instrumentation.cjs");
const instrumented = Instrumentation.install();
const S = require("../system-model.js");
const Fixture = require("./cost-fixture.cjs");
const SIDES = ["a", "b"];
const sha = value => crypto.createHash("sha256").update(JSON.stringify(value)).digest("hex");
const yieldTurn = () => new Promise(resolve => setImmediate(resolve));
function save(file, value) {
  fs.writeFileSync(file + ".candidate", JSON.stringify(value, null, 2) + "\n", { mode: 0o600 });
  fs.renameSync(file + ".candidate", file);
}
function allocationSummary(profile) {
  const pending = [{ node: profile.head, parent: "" }], sites = [];
  let bytes = 0, nodes = 0;
  while (pending.length) {
    const { node, parent } = pending.pop(), frame = node.callFrame || {};
    const file = String(frame.url || "").replace("file://", "");
    const site = `${file.startsWith(path.resolve(__dirname, "..")) ?
      path.relative(path.resolve(__dirname, ".."), file) : path.basename(file)}:${frame.lineNumber + 1}:${frame.functionName}`;
    bytes += node.selfSize; nodes++;
    if (node.selfSize) sites.push({ site, parent, estimatedBytes: node.selfSize });
    for (const child of node.children || []) pending.push({ node: child, parent: site });
  }
  sites.sort((a, b) => b.estimatedBytes - a.estimatedBytes);
  return { estimatedBytes: bytes, sampleCount: profile.samples.length, nodes, sites: sites.slice(0, 24) };
}
// Simulated time accumulates float step sums (240 can land at 239.99999999999997);
// treat anything within a microsecond of the horizon as reached rather than running another window.
const HORIZON_EPSILON = 1e-6;
const reachedHorizon = (time, until) => time >= until - HORIZON_EPSILON;

async function run(config) {
  let log = config.log ? Fixture.validateLog(JSON.parse(fs.readFileSync(config.log))) :
    Fixture.makeLog(S, config.fixture);
  if (config.log && path.resolve(config.log) === path.resolve(config.commandsFile))
    throw new Error("PORTABLE_INPUT_IS_OUTPUT");
  const originalCount = log.boundaries.length, recordedOnly = !!config.log;
  const pendingInput = log.pendingBoundary;
  const world = Fixture.deployLog(S, log);
  save(config.commandsFile, log);
  const gc = [];
  const observer = new PerformanceObserver(list => {
    for (const entry of list.getEntries()) gc.push({ start: entry.startTime, duration: entry.duration });
  });
  observer.observe({ entryTypes: ["gc"] });
  const session = new inspector.Session();
  const post = (method, params = {}) => new Promise((resolve, reject) =>
    session.post(method, params, (error, value) => error ? reject(error) : resolve(value)));
  if (config.allocation) session.connect();
  const capacity = () => ({
    hulls: world.ships.filter(s => s.alive).length,
    systemHistoryPoints: Object.values(world.history).reduce((sum, rows) => sum + rows.length, 0),
    journalEntries: world.engagement?.journal?.length ?? 0,
    contacts: Object.values(world.intel).reduce((sum, intel) => sum + intel.contacts.length, 0),
    pendingReports: world.pendingReports.length,
  });
  const windows = [], observationHashes = [];
  let view = Object.fromEntries(SIDES.map(side => [side, S.observe(world, side)])), replayed = 0, generated = 0;
  process.send?.({ type: "ready", fixture: { ...log.fixture, rulesVersion: log.options.rulesVersion },
    initialObservationHash: sha(view) });
  try {
    while (!reachedHorizon(world.time, config.until) && world.phase !== "complete") {
      const index = windows.length, entry = log.boundaries[index] ?? (index === originalCount ? pendingInput : undefined);
      if (recordedOnly && !entry && !config.extendLog)
        throw Object.assign(new Error("PORTABLE_LOG_EXHAUSTED"), { code: "PORTABLE_LOG_EXHAUSTED" });
      if (entry && (entry.time !== world.time || entry.turn !== world.turn))
        throw Object.assign(new Error("PORTABLE_BOUNDARY_DIVERGED"), { code: "PORTABLE_BOUNDARY_DIVERGED" });
      const commands = entry?.commands ?? Object.fromEntries(SIDES.map(side => [side, Fixture.commandFor(view[side])]));
      const before = { time: world.time, turn: world.turn };
      if (!entry || entry.acceptedTime === undefined) {
        log.pendingBoundary = { ...before, commands, captainResults: [] };
        save(config.commandsFile, log);
      }
      save(path.join(path.dirname(config.commandsFile), "attempt.json"), {
        ...before, commands, requestedDuration: commands.a.duration,
        status: "sealed-input-before-advance", providers: "none",
      });
      const memory = process.memoryUsage();
      let peakHeap = memory.heapUsed, peakRSS = memory.rss, samples = 1;
      const sample = () => {
        const m = process.memoryUsage();
        peakHeap = Math.max(peakHeap, m.heapUsed); peakRSS = Math.max(peakRSS, m.rss); samples++;
      };
      const timer = setInterval(sample, 100);
      if (config.allocation) await post("HeapProfiler.startSampling", {
        samplingInterval: config.allocationInterval, includeObjectsCollectedByMajorGC: true,
        includeObjectsCollectedByMinorGC: true,
      });
      if (instrumented) Instrumentation.begin();
      const captainRecords = [];
      const start = performance.now(), cpuStart = process.cpuUsage();
      for (const side of SIDES) S.applyCommands(world, side, commands[side]);
      const appliedAt = performance.now();
      await S.advance(world, Math.min(...SIDES.map(side => commands[side].duration)),
        config.receiverParity ? { record: async records => { captainRecords.push(...records); } } : undefined);
      const advancedAt = performance.now();
      view = Object.fromEntries(SIDES.map(side => [side, S.observe(world, side)]));
      const end = performance.now(), cpu = process.cpuUsage(cpuStart);
      sample(); clearInterval(timer);
      const counters = instrumented ? Instrumentation.snapshot() : null;
      let allocation = null;
      if (config.allocation) allocation = allocationSummary((await post("HeapProfiler.stopSampling")).profile);
      await yieldTurn(); await yieldTurn();
      const gcMs = gc.filter(event => event.start >= start && event.start < end)
        .reduce((sum, event) => sum + event.duration, 0);
      gc.length = 0;
      const duration = world.time - before.time;
      if (!(duration > 0)) throw new Error("NO_SIMULATED_PROGRESS");
      const metrics = {
        wallMs: end - start, cpuUserMs: cpu.user / 1000, cpuSystemMs: cpu.system / 1000,
        cpuMs: (cpu.user + cpu.system) / 1000, gcMs, sampledPeakRSSBytes: peakRSS,
        sampledPeakHeapBytes: peakHeap, lifetimePeakRSSBytes: process.resourceUsage().maxRSS * 1024,
        allocatedBytesEstimate: allocation?.estimatedBytes ?? null,
      };
      const parity = config.receiverParity ? {
        perSideObservationHashes: Object.fromEntries(SIDES.map(side => [side, sha(view[side])])),
        receiverHashes: Object.fromEntries(world.ships.map(ship =>
          [ship.id, sha(require("../fleet-intelligence.js").snapshot(ship))])),
        captainDecisionsHash: sha(captainRecords),
        ordersHash: sha(world.ships.map(ship => [ship.id, ship.flight, ship.systems,
          ship.inventory.map(m => [m.id, m.mission])])),
      } : null;
      const row = { from: before.time, to: world.time, turn: before.turn, mode: world.mode,
        duration, restartMode: "continuous", requestedDuration: commands.a.duration,
        metrics, perSimSecond: Object.fromEntries(Object.entries(metrics)
          .filter(([key]) => !/Peak/.test(key)).map(([key, value]) => [key, value === null ? null : value / duration])),
        phasesMs: { commands: appliedAt - start, advance: advancedAt - appliedAt, observe: end - advancedAt },
        counters, allocation, memorySamples: samples, capacity: capacity(), observationHash: sha(view), parity };
      if (entry?.acceptedTime !== undefined &&
          (entry.acceptedTime !== world.time || entry.acceptedTurn !== world.turn))
        throw Object.assign(new Error("PORTABLE_ACCEPTANCE_DIVERGED"), { code: "PORTABLE_ACCEPTANCE_DIVERGED" });
      if (!entry || entry.acceptedTime === undefined) {
        log.boundaries.push({ ...before, commands, captainResults: [], acceptedTime: world.time, acceptedTurn: world.turn });
        delete log.pendingBoundary;
        save(config.commandsFile, log);
      }
      if (entry) replayed++; else generated++;
      windows.push(row); observationHashes.push(row.observationHash);
      save(config.progressFile, { status: "running", time: world.time, turn: world.turn, windows });
      process.send?.({ type: "window", row });
      if (reachedHorizon(world.time, config.until)) break;
    }
    return { status: reachedHorizon(world.time, config.until) ? "complete" : "terminal-before-horizon",
      time: world.time, turn: world.turn, phase: world.phase, windows, observationHashes,
      portableLogHash: sha(log), replayedBoundaries: replayed, inputRecordedBoundaries: originalCount,
      generatedBoundaries: generated, commandsFile: config.commandsFile,
      stop: world.phase === "complete" ? world.result ?? world.outcome ?? "terminal" : null };
  } finally {
    observer.disconnect();
    if (config.allocation) session.disconnect();
  }
}
if (require.main === module) {
  const config = JSON.parse(fs.readFileSync(process.argv[2]));
  run(config).then(result => {
    save(config.resultFile, result);
    process.send?.({ type: "done", result });
    process.disconnect?.();
  }).catch(error => {
    const result = { status: "failed", code: error.code ?? error.message, name: error.name };
    save(config.resultFile, result); process.send?.({ type: "failed", result });
    process.disconnect?.(); process.exitCode = 1;
  });
}
module.exports = { run, allocationSummary, reachedHorizon };
