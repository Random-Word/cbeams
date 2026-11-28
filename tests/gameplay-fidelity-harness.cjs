"use strict";

/*
 * Bounded gameplay-fidelity harness (not a benchmark or a match runner).
 * From the repository root:
 *   FIDELITY_SOURCE_ROOT=/absolute/integration node --test --test-concurrency=1 tests/gameplay-fidelity.test.cjs
 *   node tests/gameplay-fidelity-harness.cjs --source-root /absolute/integration
 *   node tests/gameplay-fidelity-harness.cjs --baseline-root /base --candidate-root /candidate
 *   node tests/gameplay-fidelity-harness.cjs --baseline-artifact base.json --candidate-artifact candidate.json
 * Optional --out .test-work/fidelity/run.json preserves full bounded results; no
 * files are written by default. --tolerances '{"receivedPower":1e-8}' sets an
 * ABSOLUTE report-only metric tolerance; it never relaxes hard decision checks.
 * CLI exit: 0 hard checks pass, 1 hard failure/incomplete comparison, 2 invalid
 * config/unsupported capability. Metric differences alone never rank performance.
 *
 * Runtime defaults to this file's repository, not cwd. All runtime imports use
 * explicit sourceRoot. Profile ordinary-default only; other profiles are
 * explicitly unsupported. No fallback or unpublished ordinary-query v2/v3 path is enabled.
 * The CLI's 55 s watchdog bounds synchronous work as well as test execution.
 * Source pins include every loaded runtime module and reject in-process edits.
 * Git HEAD is captured once at the first pinned load; source digests are rechecked per case.
 * Details contain PRIVATE FIXTURE evidence; do not publish them to live players.
 * Eight paired cases: transverse coasting motion versus a real sensor aperture;
 * near-edge moving-body occlusion; broad one-second flash/listening overlap
 * versus a brief duty-edge overlap; coincident versus just-resolved emissions.
 * TEST-ONLY controls freeze motion, freeze public geometry, shift duty by .25 s,
 * or quantize source separation to 5 km. These are sensitivity probes, NOT an
 * implemented approximation. Safe cases preserve explicit opportunity/count/
 * withholding predicates; numerical evidence may change. Processing availability
 * is not actual delivery: motion fixtures read out once at 3 s after .05 s
 * prepared trajectory frames; other sensing fixtures use two static poses and
 * one 30 s readout. Neither exercises normal motion/sensing scheduling.
 * At 5 km/s the entire finite flash remains inside a fixed .1 rad aperture
 * without crossing the production angular-pooling resolution during exposure;
 * at 600 km/s it is outside before its first photons arrive. Freezing receiver
 * motion preserves detection only in the safe case; the boundary control
 * invents a delivered bearing. Tests require angular clearance beyond two
 * .05 s clock steps plus 3 measured sigma, and admitted SNR above 10x its floor.
 * Actual firing, capture and continuous flybys are deferred.
 * Cross-profile intentional rule changes require a future versioned adapter;
 * the current strict actual-profile compatibility guard remains in force.
 */
const fs = require("node:fs"), path = require("node:path"), crypto = require("node:crypto");
const { execFileSync } = require("node:child_process");
const { performance } = require("node:perf_hooks");
const fixtures = require("./gameplay-fidelity-cases.cjs");
const DEFAULT_ROOT = path.resolve(__dirname, ".."), ARTIFACT_VERSION = 2, MAX_BYTES = 4 * 1024 * 1024;
const digest = value => crypto.createHash("sha256").update(value).digest("hex");
const stable = value => JSON.stringify(value, (_key, item) =>
  item && typeof item === "object" && !Array.isArray(item) ?
    Object.fromEntries(Object.keys(item).sort().map(key => [key, item[key]])) : item);
const fixtureHash = digest(fs.readFileSync(path.join(__dirname, "gameplay-fidelity-cases.cjs")));
const evaluatorHash = digest(fs.readFileSync(__filename));
const loadedPins = new Map();
const loadedHeads = new Map();
const metricUnknown = reason => ({ status: "unknown", reason });

function rootFiles(root) {
  return Object.fromEntries(fs.readdirSync(root).filter(f => /\.(?:js|cjs)$/.test(f))
    .sort().map(f => [f, digest(fs.readFileSync(path.join(root, f)))]));
}
function runtime(root) {
  root = fs.realpathSync(root);
  if (!loadedHeads.has(root)) loadedHeads.set(root,
    execFileSync("git", ["rev-parse", "HEAD"], { cwd: root, encoding: "utf8", timeout: 2000 }).trim());
  const before = rootFiles(root);
  for (const filename of Object.keys(require.cache).filter(f => f.startsWith(root + path.sep) &&
      !path.relative(root, f).startsWith("tests" + path.sep)))
    if (!loadedPins.has(filename)) throw new Error(`Runtime already loaded without harness source pins: ${filename}; use a fresh process.`);
  for (const [filename, hash] of loadedPins) if (filename.startsWith(root + path.sep) &&
      digest(fs.readFileSync(filename)) !== hash)
    throw new Error(`Loaded source changed in-process: ${filename}; use a fresh process, never stale require cache.`);
  const load = filename => {
    if (!fs.realpathSync(path.join(root, filename)).startsWith(root + path.sep))
      throw Object.assign(new Error(`Runtime capability resolves outside explicit source root: ${filename}`),
        { code: "FIDELITY_UNSUPPORTED" });
    return require(path.join(root, filename));
  };
  const api = { S: load("system-model.js"), C: load("combat-model.js"), P: load("module-physics.js") };
  fixtures.requireAPIs(api);
  return { root, before, api };
}
function finishPins(context) {
  const hashes = {};
  for (const filename of Object.keys(require.cache).filter(f => f.startsWith(context.root + path.sep)).sort()) {
    const relative = path.relative(context.root, filename);
    // Harness files are versioned separately, not mislabeled as physics sources.
    if (relative.startsWith("tests" + path.sep)) continue;
    const hash = digest(fs.readFileSync(filename));
    if (context.before[relative] !== hash)
      throw new Error(`Runtime source was added/changed during execution or lies outside the pinned module set: ${relative}`);
    hashes[relative] = hash;
    loadedPins.set(filename, hash);
  }
  return hashes;
}
function runCase({ sourceRoot = DEFAULT_ROOT, id, seed = fixtures.CONFIG.seeds[0], fault = null,
  profile = fixtures.CONFIG.profile } = {}) {
  if (profile !== fixtures.CONFIG.profile)
    throw Object.assign(new Error(`Profile ${profile} not applicable: this slice covers ordinary kernels/delivery only.`),
      { code: "FIDELITY_UNSUPPORTED" });
  if (!fixtures.CONFIG.seeds.includes(seed)) throw new Error("Use one of the versioned fixed fixture seeds.");
  const def = fixtures.CASES.find(c => c.id === id);
  if (!def) throw new Error(`Unknown fidelity case ${id}`);
  const context = runtime(sourceRoot), cpu = process.cpuUsage(), wall = performance.now(), rss = process.memoryUsage().rss;
  const record = fixtures.execute(context.api, def, seed, fault);
  record.hardChecks = fixtures.assess(record);
  const used = process.cpuUsage(cpu);
  record.cost = {
    scope: "case preparation + genuine kernels + private delivery + predicate evaluation; excludes module load, source hashing and JSON I/O",
    cpuScope: "process CPU delta, including watchdog activity; not engine-only CPU",
    cpuUserMicros: used.user, cpuSystemMicros: used.system, wallMilliseconds: performance.now() - wall,
    processRSSBeforeBytes: rss, processRSSAfterBytes: process.memoryUsage().rss,
    rssSampling: "two boundary samples, not a sampled per-case peak",
    processLifetimeMaxRSSBytes: process.resourceUsage().maxRSS * 1024,
    heapUsedAfter: process.memoryUsage().heapUsed,
    peakScope: "process lifetime high-water, NOT per-case peak or heap; no child processes",
    wireBytes: metricUnknown("No transport used; provider wire accounting unavailable"),
    allocations: metricUnknown("Not instrumented"),
  };
  record.source = { root: context.root, hashes: finishPins(context),
    gitHead: loadedHeads.get(context.root), gitHeadBasis: "first pinned runtime load",
    rootSourceHash: digest(stable(context.before)), node: process.version,
    runtimeProfile: { engineProfile: "omitted (ordinary legacy)", enginePolicy: null,
      rulesVersion: context.api.S.RULES.version, motionCadenceSeconds: context.api.C.DEFAULTS.dt,
      lightSpeedKmPerSecond: context.api.S.RULES.lightSpeed },
  };
  return record;
}
function runSuite({ sourceRoot = DEFAULT_ROOT, profile = fixtures.CONFIG.profile } = {}) {
  return {
    artifactVersion: ARTIFACT_VERSION, fixtureVersion: fixtures.FIXTURE_VERSION, fixtureHash, evaluatorHash,
    config: fixtures.CONFIG,
    cases: fixtures.CASES.flatMap(def => fixtures.CONFIG.seeds.map(seed => runCase({ sourceRoot, profile, id: def.id, seed }))),
    notApplicable: [
      { capability: "capture/actual shots/hits/full matches", reason: "Not executed; no shortened dwell or inferred firing from bearings" },
    ],
  };
}
function validateArtifact(artifact) {
  if (artifact?.artifactVersion !== ARTIFACT_VERSION || artifact.fixtureVersion !== fixtures.FIXTURE_VERSION ||
      artifact.fixtureHash !== fixtureHash || artifact.evaluatorHash !== evaluatorHash ||
      stable(artifact.config) !== stable(fixtures.CONFIG) || !Array.isArray(artifact.cases))
    throw new Error("Incompatible fixture/config/evaluator version; explicit migration required, never automatic rebaseline.");
  const keys = new Set();
  for (const c of artifact.cases) {
    const key = `${c.id}:${c.seed}:${c.profile}`;
    if (keys.has(key)) throw new Error(`Duplicate case ${key}`);
    keys.add(key);
    if (c.profile !== fixtures.CONFIG.profile || !fixtures.CASES.some(d => d.id === c.id) ||
        !fixtures.CONFIG.seeds.includes(c.seed)) throw new Error(`Incompatible fixture key ${key}`);
    if (!c.source?.hashes || !Object.keys(c.source.hashes).length) throw new Error(`Missing source pins: ${key}`);
    for (const filename of ["system-model.js", "combat-model.js", "module-physics.js"])
      if (!/^[0-9a-f]{64}$/.test(c.source.hashes[filename] || "")) throw new Error(`Missing/invalid loaded source pin: ${filename}`);
    if (!c.source.runtimeProfile || c.source.runtimeProfile.engineProfile !== "omitted (ordinary legacy)" ||
        c.source.runtimeProfile.enginePolicy !== null) throw new Error(`Unsupported actual runtime profile: ${key}`);
  }
}
function fixtureInputs(c) {
  const i = JSON.parse(JSON.stringify(c.inputs));
  // Normalize only the two documented input-changing sensitivity controls.
  // Merely attaching intervention metadata never disables fixture guards.
  if (c.intervention?.testOnly && c.intervention.fault === fixtures.faults.exposure) {
    if (i.receiver.systems.sensor.schedule.phase !== fixtures.CASES.find(d => d.id === c.id).schedule.phase - .25)
      throw new Error("Duty perturbation does not match its declared control");
    i.receiver.systems.sensor.schedule.phase += .25;
  }
  if (c.intervention?.testOnly && c.intervention.fault === fixtures.faults.returns) {
    if (i.emissions[1].y !== 5) throw new Error("Separation perturbation does not match its declared control");
    i.emissions[1].y = fixtures.CASES.find(d => d.id === c.id).separation;
  }
  if (c.family === "occlusion") return { observer: i.observer, target: i.target, intercept: i.intercept,
    body: i.body, horizon: i.horizon, dt: i.dt };
  return { seed: i.seed, deployment: i.deployment, source: i.source, receiver: i.receiver,
    readout: i.readout, historyEpochs: i.historyEpochs, lightSpeed: i.lightSpeed, publicBodies: i.publicBodies,
    ...(c.family === "motion" ? { motion: i.motion } : {}),
    emissionGeometry: i.emissions.map(e => ({ kind: e.kind, time: e.time, end: e.end, layer: e.layer,
      x: e.x, y: e.y, vx: e.vx, vy: e.vy, moduleIds: e.moduleIds })) };
}
function compare(baseline, candidate, { tolerances = {} } = {}) {
  validateArtifact(baseline); validateArtifact(candidate);
  for (const [metric, tolerance] of Object.entries(tolerances)) {
    if (!Number.isFinite(tolerance) || tolerance < 0 ||
        !baseline.cases.some(c => c.metrics?.[metric]?.status === "known" && typeof c.metrics[metric].value === "number"))
      throw new Error(`Tolerance must name an available scalar metric and be finite/nonnegative: ${metric}`);
  }
  const key = c => `${c.id}:${c.seed}:${c.profile}`;
  const a = new Map(baseline.cases.map(c => [key(c), c])), b = new Map(candidate.cases.map(c => [key(c), c]));
  const required = fixtures.CASES.flatMap(c => fixtures.CONFIG.seeds.map(seed => `${c.id}:${seed}:${fixtures.CONFIG.profile}`));
  const cases = [...new Set([...required, ...a.keys(), ...b.keys()])].map(id => {
    const left = a.get(id), right = b.get(id);
    if (!left || !right) return { key: id, status: "incomplete", baseline: left ? "present" : "missing",
      candidate: right ? "present" : "missing", metrics: null };
    let hard, outcomes;
    try {
      hard = { baseline: fixtures.assess(left), candidate: fixtures.assess(right) };
      outcomes = { baseline: fixtures.extractOutcome(left), candidate: fixtures.extractOutcome(right) };
      if (stable(fixtureInputs(left)) !== stable(fixtureInputs(right)))
        return { key: id, status: "incomplete", reason: "Different fixture inputs; not a like-for-like runtime comparison" };
      if (stable(left.source.runtimeProfile) !== stable(right.source.runtimeProfile))
        return { key: id, status: "incomplete", reason: "Different actual runtime profiles/constants" };
    }
    catch (error) { return { key: id, status: "incomplete", reason: `Missing/malformed detailed evidence: ${error.message}` }; }
    const metrics = [...new Set([...Object.keys(outcomes.baseline.metrics), ...Object.keys(outcomes.candidate.metrics)])].sort().map(name => {
      const av = left.metrics?.[name] ? outcomes.baseline.metrics[name] : metricUnknown("Missing baseline metric");
      const bv = right.metrics?.[name] ? outcomes.candidate.metrics[name] : metricUnknown("Missing candidate metric");
      const scalar = av.status === "known" && bv.status === "known" &&
        typeof av.value === "number" && typeof bv.value === "number";
      const delta = scalar ? bv.value - av.value : null;
      return { name, baseline: av, candidate: bv, delta,
        reportOnlyTolerance: tolerances[name] ?? null,
        withinTolerance: scalar && name in tolerances ? Math.abs(delta) <= tolerances[name] : null,
        missing: !left.metrics?.[name] || !right.metrics?.[name],
        consistentWithEvidence: (!left.metrics?.[name] || stable(left.metrics[name]) === stable(av)) &&
          (!right.metrics?.[name] || stable(right.metrics[name]) === stable(bv)),
        equal: av.status === "known" && bv.status === "known" ? stable(av.value) === stable(bv.value) : null };
    });
    const missingMetrics = metrics.some(m => m.missing || !m.consistentWithEvidence ||
      (m.baseline.status === "known") !== (m.candidate.status === "known"));
    const decisionsEqual = stable(outcomes.baseline.decisions) === stable(outcomes.candidate.decisions);
    return { key: id, status: [...hard.baseline, ...hard.candidate].some(c => !c.pass) || !decisionsEqual ? "hard-failure" :
      missingMetrics ? "incomplete" : "pass", hard, metrics, decisionsEqual,
    decisions: { baseline: outcomes.baseline.decisions, candidate: outcomes.candidate.decisions },
    interventions: { baseline: left.intervention, candidate: right.intervention },
    sameSource: stable(left.source.hashes) === stable(right.source.hashes) };
  });
  return { artifactVersion: ARTIFACT_VERSION, fixtureVersion: fixtures.FIXTURE_VERSION,
    policy: "Hard operational predicates gate; numerical differences and configured tolerances are report-only; costs are excluded.",
    status: cases.some(c => c.status === "hard-failure") ? "hard-failure" : cases.some(c => c.status === "incomplete") ? "incomplete" : "pass",
    cases };
}
function summary(artifact) {
  if (!artifact.config) return { status: artifact.status,
    cases: artifact.cases.map(c => ({ key: c.key, status: c.status,
      changedMetrics: c.metrics?.filter(m => m.equal === false).map(m => m.name) ?? [],
      missingMetrics: c.metrics?.filter(m => m.missing || !m.consistentWithEvidence).map(m => m.name) ?? [],
      reason: c.reason ?? null,
      failedChecks: c.hard ? [...c.hard.baseline, ...c.hard.candidate].filter(x => !x.pass).map(x => x.id) : [] })) };
  return { status: artifact.cases.every(c => c.hardChecks.every(h => h.pass)) ? "pass" : "hard-failure",
    fixtureVersion: artifact.fixtureVersion, sourceRoots: [...new Set(artifact.cases.map(c => c.source.root))],
    cases: artifact.cases.map(c => ({ id: c.id, seed: c.seed, profile: c.profile,
      passed: c.hardChecks.every(h => h.pass), metrics: c.metrics, cost: c.cost })), notApplicable: artifact.notApplicable };
}
function writeArtifact(filename, artifact) {
  const bytes = Buffer.from(JSON.stringify(artifact, null, 2) + "\n");
  if (bytes.length > MAX_BYTES) throw new Error(`Artifact exceeds explicit ${MAX_BYTES} byte cap; refusing to discard evidence.`);
  const absolute = path.resolve(filename), parent = path.dirname(absolute);
  if (!absolute.startsWith(process.cwd() + path.sep) || !absolute.includes(`${path.sep}.test-work${path.sep}`))
    throw new Error("Artifact output must be inside cwd/.test-work (local ignored files only).");
  const disk = fs.statfsSync(process.cwd());
  if (disk.bavail * disk.bsize < 10 * 1024 ** 3 && bytes.length > 64 * 1024)
    throw new Error("Below 10 GiB free: disk-heavy output paused; run without --out for a tiny stdout summary.");
  fs.mkdirSync(parent, { recursive: true });
  if (!fs.realpathSync(parent).startsWith(fs.realpathSync(path.join(process.cwd(), ".test-work")) + path.sep))
    throw new Error("Artifact directory resolves outside cwd/.test-work or lacks a named subdirectory.");
  fs.writeFileSync(absolute, bytes, { flag: "wx", mode: 0o600 });
}
function readArtifact(filename) {
  if (fs.statSync(filename).size > MAX_BYTES) throw new Error("Input artifact exceeds bounded result size.");
  return JSON.parse(fs.readFileSync(filename, "utf8"));
}
function cli(args) {
  const options = {};
  const allowed = new Set(["source-root", "baseline-root", "candidate-root", "baseline-artifact", "candidate-artifact", "out", "tolerances", "profile"]);
  while (args.length) {
    const flag = args.shift();
    if (!flag?.startsWith("--") || !allowed.has(flag.slice(2)) || !args.length || flag in options) throw new Error(`Invalid argument ${flag}`);
    options[flag] = args.shift();
  }
  const paired = ["--baseline-root", "--candidate-root", "--baseline-artifact", "--candidate-artifact"].some(k => options[k]);
  let artifact;
  if (paired) {
    if (options["--source-root"] || options["--profile"]) throw new Error("Use source-root/profile only for a single run.");
    const side = name => {
      const root = options[`--${name}-root`], file = options[`--${name}-artifact`];
      if (!!root === !!file) throw new Error(`Provide exactly one ${name} root or artifact.`);
      return file ? readArtifact(file) : runSuite({ sourceRoot: root });
    };
    const baseline = side("baseline"), candidate = side("candidate");
    const comparison = compare(baseline, candidate, { tolerances: JSON.parse(options["--tolerances"] || "{}") });
    artifact = { ...comparison, baseline, candidate };
  } else {
    if (options["--tolerances"]) throw new Error("Tolerances apply only to comparison.");
    artifact = runSuite({ sourceRoot: options["--source-root"] || process.env.FIDELITY_SOURCE_ROOT || DEFAULT_ROOT,
      profile: options["--profile"] || fixtures.CONFIG.profile });
  }
  const compact = summary(artifact);
  if (options["--out"]) writeArtifact(options["--out"], artifact);
  console.log(JSON.stringify(compact));
  process.exitCode = compact.status === "pass" ? 0 : 1;
}
function startWatchdog(milliseconds = 55000) {
  // A single watchdog worker can interrupt a stuck synchronous kernel. It does
  // not import the engine, run physics, or spawn any child game host.
  const { Worker } = require("node:worker_threads");
  const watchdog = new Worker(`setTimeout(() => {
    console.error("FIDELITY_TIMEOUT: bounded verification exceeded ${milliseconds} ms");
    process.kill(${process.pid}, "SIGTERM");
  }, ${milliseconds});`, { eval: true });
  watchdog.unref();
  return () => watchdog.terminate();
}
module.exports = { runCase, runSuite, compare, summary, writeArtifact, readArtifact, startWatchdog, fixtures, DEFAULT_ROOT };
if (require.main === module) {
  const stop = startWatchdog();
  try { cli(process.argv.slice(2)); }
  catch (error) { console.error(JSON.stringify({ status: "error", code: error.code || "FIDELITY_INPUT", message: error.message })); process.exitCode = 2; }
  finally { stop(); }
}
