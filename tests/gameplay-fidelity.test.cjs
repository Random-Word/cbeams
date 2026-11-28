"use strict";
const test = require("node:test"), assert = require("node:assert/strict");
const H = require("./gameplay-fidelity-harness.cjs"), F = H.fixtures;
const path = require("node:path"), fs = require("node:fs");
const sourceRoot = path.resolve(process.env.FIDELITY_SOURCE_ROOT || H.DEFAULT_ROOT);
const clone = value => JSON.parse(JSON.stringify(value));
const stopWatchdog = H.startWatchdog();
test.after(stopWatchdog);
const stat = fs.statfsSync(sourceRoot);
console.log(`# fidelity capacity: ${(stat.bavail * stat.bsize / 1024 ** 3).toFixed(2)} GiB free; no artifacts written by tests`);
let baseline;
function suite() { return baseline ||= H.runSuite({ sourceRoot }); }

for (const definition of F.CASES) test(`${definition.id}: actual ordinary path, fixed seeds and perturbation`, { timeout: 10000 }, () => {
  for (const seed of F.CONFIG.seeds) {
    const result = suite().cases.find(c => c.id === definition.id && c.seed === seed);
    assert.ok(result.hardChecks.every(c => c.pass), JSON.stringify({ id: result.id, checks: result.hardChecks, details: result.details }));
    const altered = H.runCase({ sourceRoot, id: definition.id, seed, fault: F.faults[definition.family] });
    const failures = F.assess(altered).filter(c => !c.pass);
    if (definition.critical) assert.ok(failures.length, `Fault not detected: ${definition.id}`);
    else assert.equal(failures.length, 0, JSON.stringify(failures));
    const changed = clone(suite());
    changed.cases[changed.cases.findIndex(c => c.id === definition.id && c.seed === seed)] = altered;
    assert.equal(H.compare(suite(), changed).status, definition.critical ? "hard-failure" : "pass",
      "The actual comparator, not just a test-side assertion, must distinguish each safe/sensitive pair");
  }
});

test("hard boundary: no prearrival/on-duty invention or preavailability delivery", { timeout: 10000 }, () => {
  const S = require(path.join(sourceRoot, "system-model.js")), C = require(path.join(sourceRoot, "combat-model.js"));
  const P = require(path.join(sourceRoot, "module-physics.js")), runtime = { S, C, P };
  const definition = F.CASES.find(c => c.id === "exposure-broad");
  const { w } = F.makeWorld(runtime, definition, F.CONFIG.seeds[0]);
  for (const time of [0, 1]) { w.time = time; S.remember(w); }
  S.sense(w); S.deliver(w);
  assert.equal(w.intel.b.contacts.length, 0);
  assert.equal(w.pendingReports.filter(r => r.side === "b").length, 0);
  w.time = 2.1; S.remember(w); S.sense(w);
  const report = w.pendingReports.find(r => r.side === "b" && r.type === "contact");
  assert.ok(report, "The completed finite flash is retained before processing availability");
  assert.ok(report.availableAt > w.time);
  S.deliver(w); assert.equal(w.intel.b.contacts.length, 0);
  w.time = report.availableAt; S.deliver(w);
  assert.equal(w.intel.b.contacts.length, 1);
  assert.equal(w.intel.b.contacts[0].deliveredAt, report.availableAt);
  const off = { ...definition, schedule: { period: 10, duty: .025, phase: 4 } };
  const result = F.exposure(runtime, off, F.CONFIG.seeds[0], null);
  assert.equal(result.details.reports.length, 0, "Fully off-duty reception must not be invented");
  assert.equal(result.details.contacts.length, 0);
  const erased = F.makeWorld(runtime, definition, F.CONFIG.seeds[0]).w;
  for (const time of [0, 30]) { erased.time = time; S.remember(erased); }
  erased.emissionEvents = []; // TEST-ONLY loss of historical finite light.
  S.sense(erased); S.deliver(erased);
  assert.equal(erased.intel.b.contacts.length, 0);
  assert.equal(suite().cases.find(c => c.id === "exposure-broad").details.contacts.length, 1,
    "Late readout must retain a completed finite flash; erasure is NOT a safe approximation");
});

test("hard boundary: foreign/future tracks cannot occlude a receiver's shot gate", () => {
  const C = require(path.join(sourceRoot, "combat-model.js"));
  const ref = suite().cases.find(c => c.id === "occlusion-clear");
  const { observer, target, intercept, rules } = ref.inputs;
  for (const extra of [{ ownerId: "other-receiver" }, { epoch: 1 }, { deliveredAt: 1 }, { kind: "bearing" }]) {
    const contact = { ...target, id: "private-foreign-object", x: 200, observedExtent: 1, ...extra };
    const result = C.laserSolutionOcclusion(observer, target, intercept, 0, rules, { contacts: [contact] });
    assert.equal(result.status, "clear");
    assert.ok(!JSON.stringify(result).includes(contact.id));
  }
  const known = { ...target, id: "local-interposer", x: 200, observedExtent: 1 };
  assert.equal(C.laserSolutionOcclusion(observer, target, intercept, 0, rules, { contacts: [known] }).reason, "target-occluded");
});

test("deterministic source comparison; tolerances do not mask decision failures", { timeout: 10000 }, () => {
  const a = suite(), b = H.runSuite({ sourceRoot }), comparison = H.compare(a, b);
  assert.equal(comparison.status, "pass");
  for (const c of comparison.cases) {
    assert.equal(c.sameSource, true);
    for (const m of c.metrics) if (m.equal !== null) assert.equal(m.equal, true, `${c.key}:${m.name}`);
  }
  const relevant = c => ({ inputs: c.inputs, details: c.details, receipts: c.receipts, metrics: c.metrics, hardChecks: c.hardChecks });
  assert.deepEqual(a.cases.map(relevant), b.cases.map(relevant), "Same-source determinism is checked, not required for approximate candidates");
  const altered = clone(b), index = altered.cases.findIndex(c => c.id === "occlusion-crossing");
  altered.cases[index] = H.runCase({ sourceRoot, id: "occlusion-crossing", seed: altered.cases[index].seed,
    fault: F.faults.occlusion });
  const failed = H.compare(a, altered, { tolerances: { receivedPower: 1e6 } });
  assert.equal(failed.status, "hard-failure");
  const noisy = clone(b), observed = noisy.cases.find(c => c.id === "exposure-broad");
  observed.details.reports[0].data.measuredPower *= 1.01;
  observed.metrics = F.extractOutcome(observed).metrics;
  observed.intervention = { testOnly: true, fault: "report-only-power-change", scope: "Comparator sensitivity only, not a simulated approximation" };
  assert.equal(H.compare(a, noisy).status, "pass", "No bitwise noisy metric gate or unexplained product tolerance");
  assert.equal(H.compare(a, noisy, { tolerances: { receivedPower: 0 } }).status, "pass");
});

test("comparison rejects incompatible versions; absent cases/metrics stay unknown", () => {
  const a = suite(), incompatible = clone(a);
  incompatible.fixtureVersion++;
  assert.throws(() => H.compare(a, incompatible), /Incompatible/);
  const config = clone(a); config.config.motionStep = .1;
  assert.throws(() => H.compare(a, config), /Incompatible/);
  const input = clone(a); input.cases[0].inputs.motion.initial.vy = 51;
  assert.equal(H.compare(a, input).status, "incomplete", "Changed runtime fixtures are not comparable");
  input.cases[0].intervention = { testOnly: true, fault: "unrecognized-input-change" };
  assert.equal(H.compare(a, input).status, "incomplete", "Intervention labels cannot bypass fixture guards");
  const reordered = clone(a); reordered.config = Object.fromEntries(Object.entries(reordered.config).reverse());
  assert.equal(H.compare(a, reordered).status, "pass", "JSON object key order is not a physics/config difference");
  const seed = clone(a); seed.cases[0].seed = 999;
  assert.throws(() => H.compare(a, seed), /Incompatible fixture key/);
  const profile = clone(a); profile.cases[0].source.runtimeProfile.engineProfile = "unknown-engine";
  assert.throws(() => H.compare(a, profile), /Unsupported actual runtime profile/);
  const forged = clone(a); forged.cases[0].metrics.firstPhysicalArrival.value = 0;
  assert.equal(H.compare(a, forged).status, "incomplete", "Cached metrics cannot override returned kernel evidence");
  const lostPower = clone(a), reportRow = lostPower.cases.find(c => c.id === "exposure-broad");
  delete reportRow.details.reports[0].data.measuredPower;
  reportRow.metrics = F.extractOutcome(reportRow).metrics;
  assert.equal(reportRow.metrics.receivedPower.status, "unknown");
  assert.equal(H.compare(a, lostPower).status, "incomplete", "Missing raw measurement is not numerical zero");
  const tooSoon = clone(a), early = tooSoon.cases.find(c => c.id === "exposure-broad");
  early.details.reports[0].availableAt = 31;
  early.metrics = F.extractOutcome(early).metrics;
  assert.equal(H.compare(a, tooSoon).status, "hard-failure", "Contact cannot be delivered before its report is available");
  const missing = clone(a); missing.cases.pop();
  delete missing.cases[0].metrics.firstPhysicalArrival;
  const comparison = H.compare(a, missing);
  assert.equal(comparison.status, "incomplete");
  assert.equal(comparison.cases.at(-1).candidate, "missing");
  const metric = comparison.cases[0].metrics.find(m => m.name === "firstPhysicalArrival");
  assert.equal(metric.candidate.status, "unknown"); assert.equal(metric.delta, null);
  assert.throws(() => H.runCase({ sourceRoot, id: "motion-aperture-safe", profile: "unknown-profile" }), /not applicable/);
  assert.throws(() => H.compare(a, a, { tolerances: { receivedPower: -1 } }), /finite\/nonnegative/);
});

test("coincident modules pool power, while fixed noise draws do not identify hidden hardware", () => {
  const rows = suite().cases.filter(c => c.id === "returns-coincident");
  const singles = suite().cases.filter(c => c.id === "exposure-broad");
  for (const row of rows) {
    const single = singles.find(c => c.seed === row.seed);
    assert.equal(row.details.reports.length, 1);
    assert.ok(Math.abs(row.metrics.receivedPower.value / single.metrics.receivedPower.value - 2) < 1e-10,
      "Actual sensor reports, not duplicated inverse-square equations, preserve combined unresolved physical power");
  }
  assert.notEqual(rows[0].details.contacts[0].bearing, rows[1].details.contacts[0].bearing,
    "The two fixed seeds exercise real noise; noise is not disabled to force equivalence");
});

test("motion changes actual delivered evidence with cadence/noise/SNR margin, not a numerical deadline", { timeout: 10000 }, () => {
  const S = require(path.join(sourceRoot, "system-model.js")), C = require(path.join(sourceRoot, "combat-model.js"));
  const P = require(path.join(sourceRoot, "module-physics.js"));
  const { receiver } = F.makeWorld({ S, C, P }, F.CASES[0], F.CONFIG.seeds[0]);
  receiver.systems.sensor.width = F.CONFIG.motionWidth;
  assert.doesNotThrow(() => C.validateOrders(S.modelBody(receiver).orders),
    "The fixed passive aperture is an existing valid task, not a fabricated numerical acceptance interval");
  for (const def of F.CASES.filter(c => c.family === "motion")) for (const seed of F.CONFIG.seeds) {
    const real = suite().cases.find(c => c.id === def.id && c.seed === seed);
    const frozen = H.runCase({ sourceRoot, id: def.id, seed, fault: F.faults.motion });
    assert.equal(real.details.contacts.length, def.critical ? 0 : 1);
    assert.equal(frozen.details.contacts.length, 1);
    const measured = def.critical ? frozen : real;
    const sigma = Math.max(...measured.details.reports.map(r => r.data.bearingSigma));
    const audit = real.details.motionAudit;
    assert.equal(audit.paddingSeconds, 2 * F.CONFIG.motionStep);
    const clearance = def.critical ? -audit.maximumSignedInsetRadians : audit.minimumSignedInsetRadians;
    assert.ok(clearance > 3 * sigma, JSON.stringify({ id: def.id, clearance, sigma, audit }));
    for (const row of [frozen, ...(def.critical ? [] : [real])])
      assert.ok(row.details.reports.every(r => r.data.measuredSNR > 10 * row.inputs.minSNR),
        "Neither the safe detection nor the invented boundary detection is balanced on a noise/SNR threshold");
    const windows = real.details.arrivalWindows.flatMap(a => a.windows);
    assert.ok(Math.max(...windows.map(w => w.end)) - Math.min(...windows.map(w => w.start)) > .9,
      "The aperture classification persists across the real one-second flash, not a microsecond deadline");
    assert.equal(real.work.integrationSteps, 60);
    assert.equal(real.inputs.receiver.systems.sensor.width, .1);
    assert.equal(real.inputs.readout, 3);
  }
});

test("missing capabilities/cadence are rejected, never substituted", () => {
  suite();
  const S = require(path.join(sourceRoot, "system-model.js")), C = require(path.join(sourceRoot, "combat-model.js"));
  const P = require(path.join(sourceRoot, "module-physics.js"));
  assert.throws(() => F.requireAPIs({ S: { ...S, sense: undefined }, C, P }), /capability unavailable: sense/);
  assert.throws(() => F.requireAPIs({ S, C: { ...C, DEFAULTS: { ...C.DEFAULTS, dt: 1 } }, P }),
    /no profile substitution/);
  assert.equal(H.DEFAULT_ROOT, path.resolve(__dirname, ".."));
});
