"use strict";
const fs = require("node:fs"), path = require("node:path"), Module = require("node:module");
const crypto = require("node:crypto"), assert = require("node:assert/strict"), inspector = require("node:inspector");
const filename = path.resolve(__dirname, "../system-model.js");
const frozen = fs.readFileSync(process.env.ROW_PROBE_SOURCE || filename, "utf8");
const root = process.argv[2] || ".test-work/triangulation-row-buffer-probe";
const sha = bytes => crypto.createHash("sha256").update(bytes).digest("hex");
const cpuStart = process.cpuUsage(), wallStart = performance.now();
function guard() {
  const used = process.cpuUsage(cpuStart);
  assert.ok((used.user + used.system) / 1000 < 28000, "Bounded probe reached28 CPU seconds; stopping.");
}
function replace(source, before, after) {
  assert.equal(source.split(before).length, 2, "Frozen private function changed: " + before);
  return source.replace(before, after);
}
function compile(candidate, trace = false) {
  let source = frozen;
  if (candidate) {
    source = replace(source, "let estimate = null, normal = null;",
      "let estimate = null, normal = null;\n  const row = [0, 0, 0, 0];");
    source = replace(source, "const row = [nx, ny, nx * dt, ny * dt], rhs = nx * e.x + ny * e.y;",
      "row[0] = nx; row[1] = ny; row[2] = nx * dt; row[3] = ny * dt;\n      const rhs = nx * e.x + ny * e.y;");
  }
  const semanticSourceSHA256 = sha(source);
  source = replace(source, "function triangulateEvidence(w, side, intel, anchored, announce = true, reconsiderLocalSearch = false) {",
    "module.__triangulateEvidence = triangulateEvidence;\n" +
    "function triangulateEvidence(w, side, intel, anchored, announce = true, reconsiderLocalSearch = false) {");
  if (trace) source = replace(source, "function solve(matrix, vector) {",
    "function solve(matrix, vector) {\n  module.__solverInputs.push({ matrix: matrix.map(row => row.slice()), vector: vector.slice() });");
  const mod = new Module(filename); mod.filename = filename; mod.paths = module.paths;
  mod.__solverInputs = []; mod._compile(source, filename);
  return { mod, api: mod.exports, evaluate: mod.__triangulateEvidence, semanticSourceSHA256 };
}
function mobile(count = 64, { noise = 0, duplicate = false, singular = false, offset = 0 } = {}) {
  const epoch = offset + 300 + 4 * (count - 1), rays = [];
  for (let index = 0; index < count; index++) {
    const receivedAt = offset + 300 + 4 * (duplicate ? Math.floor(index / 2) * 2 : index);
    const angle = singular ? 0 : index * 2.399963229728653;
    const radius = singular ? 120000 : 100000 + index % 7 * 2000;
    const x = 1e6 + radius * Math.cos(angle), y = 3e5 + radius * Math.sin(angle);
    let emittedAt = receivedAt;
    for (let iteration = 0; iteration < 8; iteration++) {
      const tx = 1e6 + (singular ? 0 : 1.25) * (emittedAt - epoch);
      const ty = 3e5 + (singular ? 0 : -.8) * (emittedAt - epoch);
      emittedAt = receivedAt - Math.hypot(tx - x, ty - y) / 299792.458;
    }
    rays.push({ x, y, receivedAt, anchored: false, sigma: .0001,
      observerId: "observer-" + index % 3, apertureId: "mobile",
      bearing: singular ? Math.PI : Math.atan2(3e5 - .8 * (emittedAt - epoch) - y,
        1e6 + 1.25 * (emittedAt - epoch) - x) + noise * Math.sin(index * 17) });
  }
  return { name: `mobile-${count}-${noise}-${duplicate}-${singular}-${offset}`,
    time: epoch + 1, rays, anchored: false };
}
function state(api, fixture) {
  const intel = { bearings: fixture.rays, contacts: [], candidates: [], fix: null, nextId: 1 };
  const world = { time: fixture.time, bodies: catalog, events: [], ships: [], intel: { a: intel, b: {} } };
  return { world, intel };
}
const baseline = compile(false), candidate = compile(true), catalog = baseline.api.create(1573, 12).bodies;
function anchored() {
  const bodyId = "planet-1", rays = [];
  for (let index = 0; index < 32; index++) {
    const receivedAt = 300 + index * 5, p = baseline.api.bodyPose(catalog, bodyId, receivedAt);
    const x = p.x + 100000, y = p.y + index % 2 * 10000;
    let emittedAt = receivedAt;
    for (let iteration = 0; iteration < 6; iteration++) {
      const q = baseline.api.bodyPose(catalog, bodyId, emittedAt);
      emittedAt = receivedAt - Math.hypot(q.x - x, q.y - y) / baseline.api.RULES.lightSpeed;
    }
    const q = baseline.api.bodyPose(catalog, bodyId, emittedAt);
    rays.push({ x, y, receivedAt, anchored: true, sigma: .001, observerId: "anchor-" + index % 2,
      apertureId: "survey", bearing: Math.atan2(q.y - y, q.x - x), spectrum: 0, spectrumSigma: 1 });
  }
  return { name: "anchored", time: 460, rays, anchored: true };
}
function differential() {
  const a = compile(false, true), b = compile(true, true), fixtures = [];
  for (const count of [0, 1, 5, 6, 16, 64]) for (const noise of [0, .00002, .002])
    for (const offset of [0, 1e6]) fixtures.push(mobile(count, { noise, offset }));
  fixtures.push(mobile(64, { singular: true }), mobile(64, { duplicate: true }), anchored());
  const original = mobile(); fixtures.push({ ...original, name: "expired", time: original.time + 1801 });
  const proofs = [], solves = [];
  for (const fixture of fixtures) {
    guard(); const left = state(a.api, fixture), right = state(b.api, fixture);
    const originalRays = JSON.stringify(fixture.rays);
    a.mod.__solverInputs = []; b.mod.__solverInputs = [];
    a.evaluate(left.world, "a", left.intel, fixture.anchored, false);
    b.evaluate(right.world, "a", right.intel, fixture.anchored, false);
    assert.deepEqual(right, left, fixture.name + " exact outputs");
    assert.deepEqual(b.mod.__solverInputs, a.mod.__solverInputs, fixture.name + " exact solver inputs");
    assert.equal(JSON.stringify(fixture.rays), originalRays, fixture.name + " evidence ownership");
    proofs.push({ fixture: fixture.name, status: left.intel.identification.status,
      solveCalls: a.mod.__solverInputs.length, outputSHA256: sha(JSON.stringify(left)),
      solverInputsSHA256: sha(JSON.stringify(a.mod.__solverInputs)) });
    solves.push(a.mod.__solverInputs.length);
  }
  assert.ok(solves.includes(10), "Fixture must execute all six fits and four covariance solves.");
  assert.ok(proofs.some(proof => proof.status === "mobile-fix"), "Fixture must produce a valid mobile fix.");
  assert.ok(proofs.some(proof => proof.status === "poor-mobile-geometry"), "Fixture must exercise singular geometry.");
  return proofs;
}
async function main() {
  assert.ok(!fs.existsSync(root), "Refusing to overwrite an existing diagnostic.");
  const proofs = differential(), fixture = mobile(), session = new inspector.Session();
  session.connect();
  const post = (name, args = {}) => new Promise((resolve, reject) =>
    session.post(name, args, (error, result) => error ? reject(error) : resolve(result)));
  const rows = [], calls = Number(process.env.ROW_PROBE_CALLS || 600);
  const warmup = Number(process.env.ROW_PROBE_WARMUP || 100);
  assert.ok(Number.isInteger(calls) && calls > 0 && calls <= 5000);
  assert.ok(Number.isInteger(warmup) && warmup > 0 && warmup <= 1000);
  async function measure(variant, pair, order) {
    const engine = variant === "baseline" ? baseline : candidate;
    const run = count => {
      let checksum = 0;
      for (let index = 0; index < count; index++) {
        if (index % 50 === 0) guard();
        const { world, intel } = state(engine.api, fixture);
        engine.evaluate(world, "a", intel, false, false);
        checksum += intel.fix?.x || 0;
      }
      return checksum;
    };
    global.gc?.(); run(warmup);
    await post("HeapProfiler.startSampling", { samplingInterval: 8192,
      includeObjectsCollectedByMajorGC: true, includeObjectsCollectedByMinorGC: true });
    const start = performance.now(), cpu = process.cpuUsage(), checksum = run(calls);
    const wallMs = performance.now() - start, used = process.cpuUsage(cpu);
    const profile = (await post("HeapProfiler.stopSampling")).profile, allocations = {};
    function visit(node) {
      const frame = node.callFrame, key = (frame.functionName || "<anonymous>") + ":" + (frame.lineNumber + 1);
      allocations[key] = (allocations[key] || 0) + node.selfSize;
      for (const child of node.children || []) visit(child);
    }
    visit(profile.head); guard();
    rows.push({ variant, pair, order, calls, wallMs, cpuMs: (used.user + used.system) / 1000,
      checksum, estimatedAllocatedBytes: Object.values(allocations).reduce((sum, bytes) => sum + bytes, 0), allocations });
  }
  try {
    for (const [pair, order] of [[1, "AB"], [2, "BA"], [3, "AB"]])
      for (const variant of order === "AB" ? ["baseline", "candidate"] : ["candidate", "baseline"])
        await measure(variant, pair, order);
  } finally { session.disconnect(); }
  const pairs = [1, 2, 3].map(pair => {
    const a = rows.find(row => row.pair === pair && row.variant === "baseline");
    const b = rows.find(row => row.pair === pair && row.variant === "candidate");
    assert.equal(a.checksum, b.checksum);
    return { pair, wallMsSaved: a.wallMs - b.wallMs, cpuMsSaved: a.cpuMs - b.cpuMs,
      estimatedAllocatedBytesSaved: a.estimatedAllocatedBytes - b.estimatedAllocatedBytes,
      estimatedBytesSavedPerCall: (a.estimatedAllocatedBytes - b.estimatedAllocatedBytes) / calls };
  });
  const used = process.cpuUsage(cpuStart);
  const result = { type: "Bounded private-function prototype, not whole-world speedup evidence",
    node: process.version, v8: process.versions.v8, exactOutputsAndSolverInputs: true,
    baselineSourceSHA256: sha(frozen), candidateSourceSHA256: candidate.semanticSourceSHA256, warmup,
    productionSourceSHA256After: sha(fs.readFileSync(filename)), fixtureRays: fixture.rays.length,
    proofs, rows, pairs, elapsedWallMs: performance.now() - wallStart, cpuMs: (used.user + used.system) / 1000,
    notes: ["No production edit or new public API. Solver tracing is used only in differential cases, not measurements.",
      "Identical inspector allocation sampling includes objects collected by minor/major GC.",
      "All expressions, six fit iterations and exact solver matrices/vectors are retained.",
      "No measurement attributes the previously observed8GB self allocation to the row array."] };
  fs.mkdirSync(root, { recursive: true });
  fs.writeFileSync(path.join(root, "system-model.frozen.js"), frozen, { mode: 0o600, flag: "wx" });
  fs.writeFileSync(path.join(root, "diagnostic.json"), JSON.stringify(result, null, 2), { mode: 0o600, flag: "wx" });
  const outputBytes = fs.readdirSync(root).reduce((sum, name) => sum + fs.statSync(path.join(root, name)).size, 0);
  assert.ok(outputBytes <= 5 * 1024 ** 2);
  console.log(JSON.stringify({ exact: true, cases: proofs.length, pairs, cpuMs: result.cpuMs,
    elapsedWallMs: result.elapsedWallMs, outputBytes, root }, null, 2));
}
if (require.main === module) main().catch(error => { console.error(error); process.exitCode = 1; });
