"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { computationProfile } = require("./helpers/computation-profile.cjs");

const NON_COMPUTATION_EXCLUSIONS = new Map([
  ["system-navigation.js:bodyLayerRecovery", "Builds a suggested correction for a rejected cross-layer body order."],
  ["system-battle.js:exportRuntimeIdle", "Deferred serialization of the paused runner."],
  ["system-battle.js:fail", "Creates a restore error for invalid checkpoint input."],
  ["system-battle.js:onOperatorAlarm", "Forwards a capacity alarm to the operator sink; does not decide admission."],
  ["system-battle.js:onTruthEvent", "Formats and forwards opt-in truth telemetry."],
  ["combat-model.js:isImmutablePublication", "Developer-only publication certification."],
]);

// Start the opt-in inventory before any workload loads the engine's factories.
test("current navigation, sensing and combat workloads cover each named computation", {
  skip: process.env.CBEAMS_FULL_COMPUTATION_COVERAGE !== "1" && "opt in with CBEAMS_FULL_COMPUTATION_COVERAGE=1",
  timeout: 300000,
}, assertComputationCoverage);

test("aged 28-hull Relic Run bounds strategic sensing and private planning payloads", { timeout: 45000 }, async t => {
  const Combat = require("../combat-model.js"), Obs = require("../system-observation.cjs");
  const { AGED_RELIC_RUN, agedRelicRun, agedLightConeProbe } = require("./fixtures/computation-workloads.cjs");
  const { System, world, elapsed, work } = await agedRelicRun();
  const total = elapsed.reduce((sum, ms) => sum + ms, 0);
  t.diagnostic(`${AGED_RELIC_RUN.turns} accepted windows: ${elapsed.map(ms => ms.toFixed(0)).join(", ")} ms; ${JSON.stringify(work)}`);
  assert.equal(world.ships.length, AGED_RELIC_RUN.hulls);
  assert.ok(world.ships.every(ship => ship.alive), "the age workload must retain all 28 hulls");
  assert.ok(total < 35000, `aged resolution took ${total.toFixed(0)} ms (budget 35000 ms)`);
  assert.ok(work.rulesQueries > 0 && work.rulesQueries <= 14000, `rulesFor calls: ${work.rulesQueries} (budget 14000)`);
  assert.ok(work.ruleBuilds <= 1, `unchanged rules rebuilt ${work.ruleBuilds} times`);
  assert.ok(work.cones <= 1800000 && work.sharedCones >= 500000 && work.sharedCones > work.cones / 2,
    `strategic cone work exceeded its budget or stopped sharing hull solves: ${JSON.stringify(work)}`);
  const { queries, maxReads } = agedLightConeProbe(world, Combat, System.rulesFor(world).lightSpeed);
  assert.ok(queries >= 12 && maxReads > 0 && maxReads <= 40, `${queries} indexed light cones; max ${maxReads} warm row reads (budget 40)`);
  t.diagnostic(`aged cross-layer light cones: ${queries} queries, max ${maxReads} warm row reads`);

  function budget(label, build, encode, maxMs, maxBytes) {
    const times = [];
    let bytes = 0, projection;
    for (let i = 0; i < 7; i++) {
      const start = performance.now();
      projection = build();
      bytes = Math.max(bytes, Buffer.byteLength(encode(projection)));
      times.push(performance.now() - start);
    }
    const ms = times.sort((a, b) => a - b)[3];
    t.diagnostic(`${label}: ${bytes} bytes, ${ms.toFixed(2)} ms median`);
    assert.ok(bytes > 0 && bytes <= maxBytes, `${label} encoded ${bytes} bytes (budget ${maxBytes})`);
    assert.ok(ms <= maxMs, `${label} took ${ms.toFixed(2)} ms (median budget ${maxMs} ms)`);
    return projection;
  }
  for (const side of ["a", "b"]) {
    const observation = budget(`${side} compact observation`, () => Obs.compact(System.observe(world, side)),
      Obs.serialize, 18, 330 * 1024);
    assert.equal(observation.own.length, AGED_RELIC_RUN.hulls / 2);
    assert.ok(observation.own.every(ship => ship.trail.length > 1), "the wire budget must include retained own trajectories");
    const projection = budget(`${side} browser planning projection`, () => System.planningProjection(world, side, undefined, { browser: true }),
      JSON.stringify, 9, 225 * 1024);
    assert.equal(projection.world.ships.length, observation.own.length);
    assert.ok(projection.world.ships.every(ship => ship.side === side));
  }
});

test("Skirmish v3 heuristic guidance accepts and resolves turn zero within budget", { timeout: 20000 }, async t => {
  const { skirmishHeuristicTurn } = require("./fixtures/computation-workloads.cjs");
  const System = require("../system-model.js"), start = performance.now();
  const { world, duration } = await skirmishHeuristicTurn(System);
  const ms = performance.now() - start;
  assert.equal(world.skirmish.id, "skirmish-v3");
  assert.equal(world.turn, 1);
  assert.equal(world.phase, "planning");
  assert.equal(duration, 60);
  assert.ok(Math.abs(world.time - duration) < 1e-8, `turn zero advanced only ${world.time} seconds`);
  assert.ok(ms < 14000, `heuristic skirmish took ${ms.toFixed(0)} ms (budget 14000 ms)`);
  t.diagnostic(`Skirmish v3 heuristic turn zero: ${ms.toFixed(0)} ms`);
});

test("Ember Watch clearance work is bounded across preview, submission and resolution", { timeout: 90000 }, async t => {
  const { emberEngine, emberRoute, emberPreviewWorld, emberTurnZero } = require("./fixtures/ember-watch-perf.cjs");
  const engine = emberEngine();
  const world = await emberPreviewWorld(engine);
  const forecast = engine.preview(world, "a", emberRoute(engine.observe(world, "a")), { horizon: 21600 });
  const { spans, arrivals, clearance } = engine;
  assert.equal(forecast.paths.length, 6);
  assert.equal(forecast.end, 21600);
  assert.deepEqual(clearance, ["a"]);
  assert.deepEqual(arrivals, ["a"]);
  assert.deepEqual(spans.map(span => span.start), [0, 21600, 0]);
  assert.ok(spans[0].steps > 0 && spans[0].steps <= 6500);
  assert.ok(spans[1].steps > 0 && spans[1].steps <= 10200);
  assert.ok(spans[2].steps > 0 && spans[2].steps <= 3600 && spans[2].through < 10800);
  for (const route of forecast.paths) {
    assert.deepEqual(route.transitions.map(leg => leg.mode), ["formation", "translate", "translate", "orbit"]);
    assert.equal(route.arrival.emergency.emergencyPower, true);
    assert.ok(route.arrival.emergency.at < route.arrival.rated.at);
  }
  const model = emberEngine({ applications: [], scans: new Map() });
  const actual = await emberTurnZero({ model });
  assert.equal(actual.time, 600);
  assert.deepEqual(model.clearance, ["b", "a"]);
  assert.deepEqual(model.applications, [{ side: "a", assess: false }, { side: "b", assess: false }]);
  assert.ok(model.scans.size > 0, "Turn 0 must execute strategic light-cone queries");
  assert.ok([...model.scans].every(([key, calls]) => calls > 0 && calls <= (key.startsWith("a-") ? 3 : 6)),
    `early strategic one-way scans may solve once per opposing hull: ${JSON.stringify([...model.scans])}`);
  t.diagnostic(`Ember Watch Turn 0: ${actual.ms.toFixed(1)} ms, ${model.clearance.length} clearance assessments`);
});

test("restored pending orders and direct application reassess clearance", { timeout: 90000 }, async () => {
  const { emberEngine, emberRoute, emberPreviewWorld, emberTurnZero } = require("./fixtures/ember-watch-perf.cjs");
  const model = emberEngine({ applications: [] });
  const actual = await emberTurnZero({ model, restore: true });
  assert.equal(actual.time, 600);
  assert.deepEqual(model.applications, [{ side: "a", assess: false }, { side: "b", assess: true }]);
  assert.deepEqual(model.clearance, ["b", "a", "b"]);
  const world = await emberPreviewWorld(model);
  model.clearance.length = 0;
  const command = emberRoute(model.observe(world, "a"));
  model.applyCommands(world, "a", command);
  assert.deepEqual(model.clearance, ["a"]);
});

async function assertComputationCoverage(t) {
  const budgets = [];
  function bounded(counts, key, max) {
    const calls = counts.get(key) ?? 0;
    if (calls === 0 || calls > max) budgets.push(`${key}: ${calls} calls, expected 1–${max}`);
  }
  const functions = await computationProfile(async snapshot => {
    const System = require("../system-model.js");
    const { gameplayCases, flightWorkload, ballisticWorkload, associationWorkload,
      unionWorkload, equalFitWorkload, covarianceWorkload, bodyFormationWorkload, topologyWorkload,
      nativeOverdriveWorkload, captainHashWorkload } = require("./fixtures/computation-workloads.cjs");
    const { emberRoute, emberPreviewWorld } = require("./fixtures/ember-watch-perf.cjs");
    const { sensingFleet, sensingEngine } = require("./fixtures/strategic-sensing-perf.cjs");
    const flight = flightWorkload(System);
    const world = await emberPreviewWorld(System);
    const command = emberRoute(System.observe(world, "a"));
    const route = System.preview(world, "a", command, { horizon: 21600, arriveBy: 4000 });
    assert.ok(route.paths.every(path => path.points.some(p => p.mode === "formation") &&
      [2, 1, 0].every(layer => path.points.some(p => p.layer === layer))));
    flight.add("formation");
    assert.deepEqual([...flight].sort(), Object.keys(System.flightFields).sort());
    assert.equal(System.validateSubmission(world, "a", command).valid, true);
    await System.applyCommandsAsync(world, "a", command, { assess: false });
    await gameplayCases("planning-projection", [/rollout clearance/, /evasiv.*schedule/, /transfer rehearsal/,
      /a stale strike/, /first step of a strike/, /unrelated active strike/]);
    await gameplayCases("formation-approach", [/./]);
    await gameplayCases("tutorial-drills", [/Fold Space & Layer Transit crosses two gateways/]);
    await gameplayCases("intercept-profiles", [/./]);
    await gameplayCases("flight-plans", [/^(?!captain (withdrawal|payload evasion))./]);
    await gameplayCases("tactical-capture-clock", [/appending escape to a live capture/]);
    await gameplayCases("pattern-flight", [/./]);
    await gameplayCases("planet-navigation", [/./]);
    await gameplayCases("body-tracking-planning", [/./]);
    await gameplayCases("local-fleet", [/sealed transfer/, /coupling records/]);
    await gameplayCases("friendly-preview-progress", [/cross-limb friendly rendezvous/]);
    await gameplayCases("module-topology", [/canonical and aliased/]);
    await gameplayCases("tactic-expressibility", [/public-moon ballistic aim/, /contact-free gates wait for fresh/]);
    await gameplayCases("ballistic-salvo", [/^ballistic aim extrapolates/, /^ballistic loft clears/,
      /^coordinate salvo (installs|spools)/, /^ballistic recovery verifies/, /^squadron salvo/, /^squadron capture/]);
    await gameplayCases("strike-plan", [/private strike preview solves/, /native quick and direct strikes/]);
    await gameplayCases("missile-strike-workflow", [/^authored exit must clear terrain/]);
    await ballisticWorkload(System);
    bodyFormationWorkload(System);
    topologyWorkload(System);
    const nav = await snapshot();
    bounded(nav, "system-forecast.js:preview", 256);
    bounded(nav, "system-forecast.js:assessClearanceWork", 3000);
    bounded(nav, "system-forecast.js:arrivalComparison", 3000);
    bounded(nav, "system-forecast.js:ballisticAimWork", 3000);
    bounded(nav, "system-forecast.js:solveStrikeAsync", 16);
    bounded(nav, "system-validation.js:applyCommandsWork", 5000);
    bounded(nav, "system-navigation.js:reconfigure", 2048);
    bounded(nav, "system-navigation.js:onCueClear", 128);
    bounded(nav, "system-forecast.js:routeIssue", 16);

    const calls = [], reader = sensingEngine({ calls }), fleet = sensingFleet(reader);
    reader.sense(fleet, { survey: false });
    const hardware = new Set(fleet.ships.flatMap(ship => ship.inventory
      .filter(module => fleet.moduleHistory[module.id]?.at(-1)?.signature > 0).map(module => module.type)));
    // The live cost table includes zero-cost hull geometry; jamming is a
    // mission of a deceiver, not a separately purchasable module.
    const hulls = Object.values(fleet.history);
    assert.ok(calls.some(({ history }) => hulls.includes(history)));
    hardware.add("hull");
    assert.deepEqual([...hardware].sort(), Object.keys(System.COSTS).sort());
    assert.ok(fleet.pendingReports.some(r => r.type === "contact"));
    assert.equal(calls.length, 3 * 4);
    const { devFlags, setDevFlags } = require("../dev-flags.cjs");
    const { spectralDuel } = require("./helpers/spectral-duel-fixture.cjs");
    const { spectralReadoutContract, evaluateContract } = require("../performance-contracts.cjs");
    const metrics = devFlags.metrics;
    try {
      setDevFlags({ metrics: true });
      const report = await spectralDuel();
      assert.equal(System.Spectral.BAND_COUNT, 8);
      assert.equal(evaluateContract(spectralReadoutContract(), report).status, "PASS");
      assert.ok(report.counters.bandReadouts > 0 && report.counters.spectralPools > 0);
    } finally { setDevFlags({ metrics }); }
    await snapshot();
    await gameplayCases("passive-resolution", [/the recovery cap survives/]);
    const cadence = await snapshot();
    bounded(cadence, "combat-passive.js:globalSearch", 8);
    await gameplayCases("module-sensing", [/./]);
    await gameplayCases("module-tactical-resolution", [/./]);
    await gameplayCases("sensing-laws", [/./]);
    await gameplayCases("sensing-statistics", [/./]);
    await gameplayCases("tactical-survey-only", [/./]);
    await gameplayCases("relic-survey", [/./]);
    await gameplayCases("system-sensing-owner", [/./]);
    await gameplayCases("v21-spectrum", [/reproduces the isolated/, /SYSTEM source history/, /native checkpoint retains/, /isolated default-fire games/]);
    await gameplayCases("ew-deception-upgrade", [/ally automatic/, /focused signed/, /a phantom is cone-gated/]);
    await gameplayCases("allied-deception", [/./]);
    await gameplayCases("spectral-deception-occlusion", [/./]);
    await gameplayCases("passive-resolution", [/./]);
    await gameplayCases("passive-cross-fix", [/./]);
    await gameplayCases("sensor-trust-quarantine", [/./]);
    await gameplayCases("fleet-contact-bubbles", [/./]);
    associationWorkload(System);
    unionWorkload();
    equalFitWorkload();
    covarianceWorkload();
    const sensing = await snapshot();
    bounded(sensing, "system-sensing.js:senseFiniteExposure", 20000);
    bounded(sensing, "system-sensing.js:activeTransmitter", 20000);
    bounded(sensing, "combat-passive.js:passiveCrossFixes", 30000);
    bounded(sensing, "combat-passive.js:globalSearch", 15000);

    await gameplayCases("laser-occlusion", [/./]);
    await gameplayCases("laser-engagement", [/./]);
    await gameplayCases("module-pulse-missions", [/./]);
    await gameplayCases("module-runtime", [/./]);
    await gameplayCases("simulation-cleanup", [/agree at the spool endpoint/, /ablat.*damage epoch/, /receipt adapter/]);
    await gameplayCases("breach-intercept", [/finite-light sensing paths/, /steers to the moving delivered projection/]);
    await gameplayCases("fire-control-feedback", [/./]);
    await gameplayCases("combat-association-safety", [/./]);
    await gameplayCases("combat-track-coalescence", [/./]);
    await gameplayCases("combat-checkpoint", [/./]);
    await gameplayCases("combat-continuous", [/receipt-only/, /delayed evidence/]);
    await gameplayCases("combat-model", [/^(?!all agreed presets)./]);
    await gameplayCases("captain-elision", [/./]);
    await gameplayCases("captain-work-budget", [/./]);
    await captainHashWorkload(System);
    await gameplayCases("emergency-power", [/heat accrues/, /burnout is deterministic/, /heat and exposure follow/]);
    await gameplayCases("system-model", [/shield recharge waits 30/]);
    await nativeOverdriveWorkload(System);
    const combat = await snapshot();
    bounded(combat, "combat-model.js:fireEvaluation", 300000);
    bounded(combat, "combat-model.js:damage", 30000);
    bounded(combat, "combat-model.js:blast", 1000);
    bounded(combat, "system-intercept.js:guide", 10000);
    bounded(combat, "combat-model.js:driveSerial", 200);
    bounded(combat, "system-battle.js:control.captureEmission", 128);
  });
  const missing = functions.filter(row => row.count === 0 && !NON_COMPUTATION_EXCLUSIONS.has(row.key));
  const stale = [...NON_COMPUTATION_EXCLUSIONS.keys()].filter(key => {
    const matches = functions.filter(row => row.key === key);
    return matches.length !== 1 || matches[0].count > 0;
  });
  const covered = functions.filter(row => row.count > 0).length;
  t.diagnostic(`Named functions: ${covered}/${functions.length} covered; ${NON_COMPUTATION_EXCLUSIONS.size} exclusions`);
  assert.deepEqual({ missing: missing.map(row => `${row.key}@${row.start}`), stale, budgets },
    { missing: [], stale: [], budgets: [] });
}
