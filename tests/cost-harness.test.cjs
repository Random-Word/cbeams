"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { randomUUID } = require("node:crypto");
const { fork, execFileSync } = require("node:child_process");
const vm = require("node:vm");
const Fixture = require("../tools/cost-fixture.cjs");
const Harness = require("../tools/cost-harness.cjs");
const S = require("../system-model.js");
const ROOT = path.resolve(__dirname, "..");
const scratch = path.join(ROOT, ".test-work/cost-harness", `tests-${randomUUID()}`);
fs.mkdirSync(scratch, { recursive: true });
test.after(() => fs.rmSync(scratch, { recursive: true, force: true }));

test("relic-late missing fixture stays INCOMPLETE and refuses a cross-rules replay", () => {
  const Relic = require("../tools/cost-relic-worker.cjs");
  assert.equal(Relic.descriptor(path.join(scratch, "missing")), null);
  assert.equal(Harness.parseArgs(["--suite", "relic-late"]).rulesVersion, 21);
  assert.throws(() => Harness.parseArgs(["--suite", "relic-late", "--rules", "19"]), /rulesVersion must be 21/);
  execFileSync(process.execPath, ["tools/cost-harness.cjs", "--suite", "relic-late", "--bare",
    "--fixture", path.join(scratch, "missing"), "--out", path.join(scratch, "incomplete")], { cwd: ROOT });
  const report = JSON.parse(fs.readFileSync(path.join(scratch, "incomplete/report.json")));
  assert.equal(report.jobs[0].status, "INCOMPLETE");
  assert.equal(report.jobs[0].code, "RELIC_FIXTURE_MISSING");
  assert.equal(report.summaries[0].seconds, null);
  assert.equal(report.summaries[0].profile, null);
  const Combat = require("../tools/cost-combat-worker.cjs");
  assert.equal(Combat.descriptor(path.join(scratch, "missing"), 11), null);
  assert.throws(() => Harness.parseArgs(["--suite", "relic-combat", "--rules", "19"]), /rulesVersion must be 21/);
});

test("marshalling profile counts self residence rather than caller-inclusive time", () => {
  const Profile = require("../tools/cost-profile.cjs");
  const frame = name => ({ functionName: name, url: "", lineNumber: 0 });
  const summary = Profile.summarize({ nodes: [
    { id: 1, callFrame: frame("snapshot"), children: [2] },
    { id: 2, callFrame: frame("copy") }, { id: 3, callFrame: frame("(idle)") },
    { id: 4, callFrame: frame("cloneJSONWork") }],
    samples: [1, 2, 3, 4], timeDeltas: [1000, 2000, 1000, 1000] });
  assert.equal(summary.marshallingSelfMs, 3);
  assert.equal(summary.totalSampledResidenceMs, 5);
  assert.equal(summary.marshallingShare, .6);
});

test("combat replay accounting distinguishes initial obligations from fresh captain decisions", () => {
  const Combat=require("../tools/cost-combat-worker.cjs");
  const original={key:"old",requestHash:"old-input"},fresh={key:"new",requestHash:"new-input"},entries=[original];
  const audit=Combat.journalInput(entries);
  entries.push(fresh);
  const complete=audit(new Set([original,fresh]));
  assert.equal(complete.recordedDecisions,1);
  assert.equal(complete.consumedRecordedDecisions,1);
  assert.equal(audit(new Set([fresh])).consumedRecordedDecisions,0);
  assert.equal(audit(new Set()).recordedRequestHash,complete.recordedRequestHash);
  assert.equal(audit(undefined).consumedRecordedDecisions,null);
});

test("doctrine matched-physics hashes ignore named control bookkeeping, not changed physics", () => {
  const {physicalHash}=require("../tools/doctrine-recorded-cost.cjs");
  const base={time:1,ships:[{id:"a",x:2,captain:{active:"cover"},captainReview:{lastAt:0}}],events:[],turnReport:{},
    captainLog:[{requestHash:"before",decision:{kind:"continue"}}]};
  const control={...base,unused:undefined,callback(){},ships:[{id:"a",x:2,captain:{active:"hold"},captainReview:{lastAt:1}}],
    events:[{type:"captain-note"}],turnReport:{doctrine:"evaluated"},
    captainLog:[{requestHash:"after",decision:{kind:"continue"}}]};
  assert.deepEqual(physicalHash(control),physicalHash(base));
  control.captainLog[0].decision.kind="select";
  assert.notEqual(physicalHash(control).hash,physicalHash(base).hash);
  control.captainLog[0].decision.kind="continue";
  control.ships[0].x++;
  assert.notEqual(physicalHash(control).hash,physicalHash(base).hash);
});

test("portable log roundtrips explicit fleet geometry and rejects discontinuous commands", () => {
  const log = Fixture.makeLog(S, { totalHulls: 7, shape: "clustered" });
  const copy = JSON.parse(JSON.stringify(log));
  assert.deepEqual(Fixture.validateLog(copy), copy);
  const world = Fixture.deployLog(S, copy);
  assert.equal(world.ships.length, 7);
  for (const ship of world.ships) assert.equal(ship.x, copy.deploymentPoses[ship.id].x);
  copy.boundaries.push({ time: 0, turn: 0, commands: {
    a: { duration: 60, groups: [] }, b: { duration: 60, groups: [] },
  }, acceptedTime: 60, acceptedTurn: 1, captainResults: [] });
  assert.equal(Fixture.validateLog(copy).boundaries.length, 1);
  copy.boundaries.push({ ...copy.boundaries[0], time: 61, turn: 1 });
  assert.throws(() => Fixture.validateLog(copy), /INVALID_PORTABLE_BOUNDARY/);
  copy.boundaries.pop(); copy.boundaries[0].captainResults.push({});
  assert.throws(() => Fixture.validateLog(copy), /INVALID_PORTABLE_BOUNDARY/);
  copy.boundaries[0].captainResults = [];
  copy.pendingBoundary = { time: 60, turn: 1, commands: copy.boundaries[0].commands, captainResults: [] };
  assert.equal(Fixture.validateLog(copy).pendingBoundary.time, 60);
  copy.pendingBoundary.acceptedTime = 120;
  assert.throws(() => Fixture.validateLog(copy), /INVALID_PORTABLE_PENDING_BOUNDARY/);
});

async function worker(name, counters, log, extra = {}) {
  const directory = path.join(scratch, name);
  fs.mkdirSync(directory);
  const config = { fixture: { totalHulls: 2, shape: "clustered" }, until: 60, allocation: false, log,
    commandsFile: path.join(directory, "commands.json"), resultFile: path.join(directory, "result.json"),
    progressFile: path.join(directory, "progress.json"), ...extra };
  const file = path.join(directory, "config.json");
  fs.writeFileSync(file, JSON.stringify(config));
  let stderr = "";
  const child = fork(path.join(ROOT, "tools/cost-worker.cjs"), [file], {
    env: { ...process.env, CBEAMS_COST_COUNTERS: counters ? "1" : "0" },
    stdio: ["ignore", "ignore", "pipe", "ipc"], execArgv: [],
  });
  child.stderr.on("data", bytes => { stderr += bytes; });
  const timer = setTimeout(() => child.kill("SIGKILL"), 30000);
  const code = await new Promise(resolve => child.on("exit", resolve));
  clearTimeout(timer);
  assert.equal(code, 0, stderr + (fs.existsSync(config.resultFile) ? fs.readFileSync(config.resultFile) : ""));
  return JSON.parse(fs.readFileSync(config.resultFile));
}
test("opt-in counters preserve complete private observations when replaying a tiny command log", async () => {
  const off = await worker("off", false);
  const on = await worker("on", true, off.commandsFile);
  assert.equal(off.status, "complete"); assert.equal(on.status, "complete");
  assert.deepEqual(on.observationHashes, off.observationHashes);
  assert.equal(off.windows[0].counters, null);
  assert.ok(on.windows[0].counters.counts.jsonStringify > 0);
  assert.ok(on.windows[0].counters.counts.cloneHelper > 0);
  assert.equal(off.windows[0].metrics.allocatedBytesEstimate, null);
  const summary = Harness.summarize({ ...off, id: "tiny" });
  assert.equal(summary.perSimSecondAndPeaks.allocatedBytesEstimate, null);
  const original = fs.readFileSync(off.commandsFile, "utf8");
  const extended = await worker("extended", false, off.commandsFile, { until: 120, extendLog: true });
  assert.equal(extended.replayedBoundaries, 1);
  assert.equal(extended.generatedBoundaries, 1);
  assert.equal(extended.windows[1].from, 60);
  assert.equal(extended.time, 120);
  assert.equal(fs.readFileSync(off.commandsFile, "utf8"), original);
  assert.equal(JSON.parse(fs.readFileSync(extended.commandsFile)).pendingBoundary, undefined);
});

test("a sealed but unaccepted attempt replays without inventing its outcome", async () => {
  const log = Fixture.makeLog(S, { totalHulls: 2, shape: "clustered" });
  const world = Fixture.deployLog(S, log);
  log.pendingBoundary = { time: 0, turn: 0, captainResults: [],
    commands: Object.fromEntries(["a", "b"].map(side => [side, Fixture.commandFor(S.observe(world, side))])) };
  const file = path.join(scratch, "pending.json");
  fs.writeFileSync(file, JSON.stringify(Fixture.validateLog(log)));
  const result = await worker("pending", false, file);
  assert.equal(result.replayedBoundaries, 1);
  assert.equal(result.generatedBoundaries, 0);
  assert.equal(result.time, 60);
  assert.equal(JSON.parse(fs.readFileSync(result.commandsFile)).boundaries[0].acceptedTime, 60);
  assert.equal(JSON.parse(fs.readFileSync(file)).boundaries.length, 0);
});

test("compare CLI emits B/A ratios and preserves unknown or unmatched coverage", () => {
  const make = (cost, counter) => ({ summaries: [{ id: "tiny", from: 0, to: 60,
    fixture: { totalHulls: 2 }, portableLogHash: "same",
    perSimSecondAndPeaks: { wallMs: cost, cpuMs: null, gcMs: 0 }, counterRates: { jsonParse: counter } }] });
  const first = make(8, null), second = make(12, 4);
  const a = path.join(scratch, "a.json"), b = path.join(scratch, "b.json");
  fs.writeFileSync(a, JSON.stringify(first)); fs.writeFileSync(b, JSON.stringify(second));
  const result = JSON.parse(execFileSync(process.execPath, ["tools/cost-harness.cjs", "--compare", a, b],
    { cwd: ROOT, encoding: "utf8" }));
  assert.equal(result.rows[0].ratios.wallMs, 1.5);
  assert.equal(result.rows[0].ratios.cpuMs, null);
  assert.equal(result.rows[0].ratios.gcMs, null);
  assert.equal(result.rows[0].counterRatios.jsonParse, null);
  assert.equal(result.rows[0].commandsMatch, true);
  second.summaries[0].to = 120;
  assert.equal(Harness.compare(first, second)[0].coverageMatches, false);
});

test("durable worker completion and accepted progress survive a missed IPC completion", () => {
  const config = { resultFile: path.join(scratch, "worker-result.json"),
    progressFile: path.join(scratch, "worker-progress.json") };
  fs.writeFileSync(config.resultFile, JSON.stringify({
    status: "complete", replayedBoundaries: 3, windows: [{ from: 120, to: 180 }],
  }));
  const missed = { status: "process-failed", exitCode: 0, signal: null, stop: null, windows: [] };
  const completed = Harness.reconcileResult(config, missed);
  assert.equal(completed.status, "complete");
  assert.equal(completed.replayedBoundaries, 3);
  assert.equal(completed.windows[0].to, 180);
  assert.equal(Harness.reconcileResult(config, { ...missed, stop: "wall-budget" }).status, "budget-stopped");
  fs.rmSync(config.resultFile);
  fs.writeFileSync(config.progressFile, JSON.stringify({ windows: [{ from: 60, to: 120 }] }));
  const failed = Harness.reconcileResult(config, { ...missed, exitCode: null, signal: "SIGABRT" });
  assert.equal(failed.status, "process-failed");
  assert.equal(failed.windows[0].to, 120);
  assert.equal(Harness.reconcileResult(config, { ...missed, status: "complete" }).status, "process-failed");
});

test("quadratic diagnostic recovers known cost law but refuses missing counts", () => {
  const points = [7, 14, 28, 56].map(n => ({ n, y: 3 * n + 2 * n * n }));
  const fit = Harness.fit(points, 1);
  assert.ok(Math.abs(fit.linearCoefficient - 3) < 1e-8);
  assert.ok(Math.abs(fit.quadraticCoefficient - 2) < 1e-8);
  assert.equal(fit.flag, "above-law-diagnostic");
  assert.equal(Harness.fit([{ n: 7, y: null }, ...points], 2), null);
});

test("source instrumentation preserves UMD strict scopes and literal call-looking text", () => {
  const instrumentation = require("../tools/cost-instrumentation.cjs");
  const source = `(function (factory) {
    "use strict";
    module.exports = factory();
  })(function () {
    "use strict";
    const literal = "const clone = x => JSON.parse(JSON.stringify(x));";
    const frozen = Object.freeze({ value: 7 });
    const cloned = JSON.parse(JSON.stringify(frozen));
    function contactMatchesId(contact, id) { return contact.id === id; }
    function predictOrbitalIntercept() { return null; }
    function fireEvaluation() { predictOrbitalIntercept(); return contactMatchesId({ id: "t" }, "t"); }
    function fitPassiveRays(value = Math.sin(0)) { return value; }
    function coalesceTracks() { fitPassiveRays(); }
    fireEvaluation();
    coalesceTracks();
    return { literal, value: cloned.value, frozen: Object.isFrozen(frozen) };
  });`;
  const context = { module: { exports: null }, require };
  vm.runInNewContext(instrumentation.transform(source, path.join(ROOT, "literal-fixture.js")), context);
  assert.equal(context.module.exports.literal, "const clone = x => JSON.parse(JSON.stringify(x));");
  assert.equal(context.module.exports.value, 7);
  assert.equal(context.module.exports.frozen, true);
  const counts = instrumentation.snapshot().counts;
  assert.equal(counts.fireEvaluationCalls, 1);
  assert.equal(counts.contactMatchesIdCalls, 1);
  assert.equal(counts.orbitalInterceptCalls, 1);
  assert.equal(counts.fitPassiveRaysCalls, 1);
  assert.equal(counts.coalesceTracksCalls, 1);
});
test("light-cone counters distinguish rejected entries and completed bracketed or quadratic roots", () => {
  const instrumentation = require("../tools/cost-instrumentation.cjs");
  const source = `"use strict";
    function sampleAt(time) { return { time }; }
    function retardedSample(valid, quadratic) {
      if (!valid) return null;
      if (quadratic) { const time = 2; const sample = sampleAt(time); return sample; }
      const lo = 1, hi = 3;
      const time = (lo + hi) / 2, sample = sampleAt(time);
      return sample;
    }
    module.exports = retardedSample;`;
  const context = { module: { exports: null }, require };
  vm.runInNewContext(instrumentation.transform(source, path.join(ROOT, "ordinary-history.js")), context);
  instrumentation.begin();
  assert.equal(context.module.exports(false, false), null);
  assert.equal(instrumentation.snapshot().counts.uniqueRootsSolved, 0);
  assert.equal(context.module.exports(true, false).time, 2);
  assert.equal(context.module.exports(true, true).time, 2);
  const counts = instrumentation.snapshot().counts;
  assert.equal(counts.lightConeQueries, 3);
  assert.equal(counts.uniqueRootsSolved, 2);
  assert.equal(counts.quadraticRootsSolved, 1);
});
test("light-cone counters distinguish rejected entries and completed bracketed or quadratic roots", () => {
  const instrumentation = require("../tools/cost-instrumentation.cjs");
  const source = `"use strict";
    function sampleAt(time) { return { time }; }
    function retardedSample(valid, quadratic) {
      if (!valid) return null;
      if (quadratic) { const time = 2; const sample = sampleAt(time); return sample; }
      const lo = 1, hi = 3;
      const time = (lo + hi) / 2, sample = sampleAt(time);
      return sample;
    }
    module.exports = retardedSample;`;
  const context = { module: { exports: null }, require };
  vm.runInNewContext(instrumentation.transform(source, path.join(ROOT, "ordinary-history.js")), context);
  instrumentation.begin();
  assert.equal(context.module.exports(false, false), null);
  assert.equal(instrumentation.snapshot().counts.uniqueRootsSolved, 0);
  assert.equal(context.module.exports(true, false).time, 2);
  assert.equal(context.module.exports(true, true).time, 2);
  const counts = instrumentation.snapshot().counts;
  assert.equal(counts.lightConeQueries, 3);
  assert.equal(counts.uniqueRootsSolved, 2);
  assert.equal(counts.quadraticRootsSolved, 1);
});

test("worker horizon accepts accumulated float drift without running an extra window", () => {
  const { reachedHorizon } = require("../tools/cost-worker.cjs");
  let time = 0;
  for (let i = 0; i < 2400; i++) time += 0.1;
  assert.ok(time !== 240 && Math.abs(time - 240) < 1e-9);
  assert.equal(reachedHorizon(time, 240), true);
  assert.equal(reachedHorizon(239.99999999999997, 240), true);
  assert.equal(reachedHorizon(240, 240), true);
  assert.equal(reachedHorizon(239.999, 240), false);
  assert.equal(reachedHorizon(180, 240), false);
});

test("engaged soak fixture is a named weapons-free stock fleet with a long contested timeline", () => {
  const stock = Fixture.makeLog(S, { rulesVersion: 21 });
  const log = Fixture.makeLog(S, { shape: "engaged-soak", rulesVersion: 21 });
  assert.equal(log.fixture.version, Fixture.SOAK_VERSION);
  assert.deepEqual([log.options.excavationDone, log.options.timeLimit], [2250, 1650]);
  const cost = { drive: 1, sensor: 2, laser: 3, capture: 3, shield: 2, deceiver: 2 };
  const points = ship => Object.entries(ship.modules).reduce((sum, [type, n]) => sum + cost[type] * n, 0);
  for (const side of ["a", "b"]) {
    assert.deepEqual(log.plans[side].ships.map(points), stock.plans[side].ships.map(points));
    assert.ok(log.plans[side].ships.every(ship => !ship.modules.laser));
    assert.deepEqual(log.plans[side].ships.map(ship => ship.modules.capture ?? 0),
      stock.plans[side].ships.map(ship => ship.modules.capture ?? 0));
  }
  assert.equal(Fixture.deployLog(S, log).ships.length, 28);
  assert.throws(() => Fixture.makeLog(S, { shape: "engaged-soak", totalHulls: 14 }), /SOAK_FIXTURE_HAS_28_HULLS/);
  assert.equal(Harness.parseArgs(["--suite", "soak"]).rulesVersion, 21);
  const row = (from, duration, mode) => ({ from, to: from + duration, duration, mode, capacity: { hulls: 28, contacts: from },
    metrics: { wallMs: duration * 10, cpuMs: duration * 5, gcMs: duration, allocatedBytesEstimate: null,
      sampledPeakHeapBytes: from, sampledPeakRSSBytes: 2 * from } });
  const bins = Harness.soakBins([row(0, 60, "strategic"), row(60, 60, "strategic"), row(120, 40, "tactical"), row(160, 15, "tactical")]);
  assert.deepEqual(bins.map(bin => [bin.binStart, bin.windows, bin.tacticalWindows, bin.simSeconds, bin.to]),
    [[0, 3, 1, 160, 160], [150, 1, 1, 15, 175]]);
  assert.equal(bins[0].perSimSecond.cpuMs, 5);
  assert.equal(bins[0].perSimSecond.allocatedBytesEstimate, null);
  assert.equal(bins[1].sampledPeakRSSBytes, 320);
});
