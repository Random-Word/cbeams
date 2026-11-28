"use strict";
const test = require("node:test"), assert = require("node:assert/strict");
const fs = require("node:fs"), Module = require("node:module");
const S = require("../system-model.js");
const fixture = require("./fixtures/preview-perf.cjs");
const { loadIsolatedSystem } = require("./helpers/load-system.cjs");
test("narrow system edits validate current gates without reforecasting unchanged standing flights", () => {
  const instrumented = loadIsolatedSystem({
    patch: {
      "system-validation.js": source => source.replace(
        "function* legacyPlanningWorld(w, side, captureKnowledge = false) {",
        "$& __hooks.validationCounts.copies++;",
      ),
      "system-forecast.js": source => source.replace(
        /function\* projectFlight\([^\n]*\) \{/,
        "$& __hooks.validationCounts.forecasts++;",
      ),
    },
  });
  const { w } = fixture(S, { contacts: 3, aliases: 4 });
  const own = w.ships.filter(s => s.side === "a");
  own[0].inventory.push({ id: "own-sensor", type: "sensor", hp: 35 });
  const command = { duration: 60, continue: own.slice(1).map(s => s.id), groups: [
    { shipIds: [own[0].id], systems: { sensor: { mode: "fixed", active: false, heading: 0, width: Math.PI } } },
  ] };
  const before = JSON.stringify(w);
  instrumented.validationCounts = { copies: 0, forecasts: 0 };
  for (const active of [false, true]) {
    command.groups[0].systems.sensor.active = active;
    assert.deepEqual(instrumented.validateSubmission(w, "a", command), S.validateSubmission(w, "a", command));
  }
  assert.deepEqual(instrumented.validationCounts, { copies: 0, forecasts: 0 },
    "Unchanged standing strikes must not trigger whole-world flight propagation for a sensor-only edit.");
  assert.equal(JSON.stringify(w), before, "Validation retains standing flight clocks and receiver evidence.");
});
test("cold-sequence admission does not integrate the unchecked tail of a standing capture route", async () => {
  const instrumented = loadIsolatedSystem({
    patch: {
      "system-forecast.js": source => source.replace(
        "  for (const path of paths) path.surfaceAssessment = {",
        "  if (trace.clearanceOnly) __hooks.clearanceEnd = copy.time;\n$&",
      ),
    },
  });
  const w = S.create(1573, 12, { rulesVersion: 21 }), side = "a";
  for (const team of ["a", "b"]) {
    const p = S.observe(w, team).plan;
    p.ships = p.ships.slice(0, 3);
    for (const [i, ship] of p.ships.entries())
      ship.modules = i < 2 ? { drive: 2, warhead: 1 } : { drive: 2, capture: 1 };
    S.deploy(w, team, p);
  }
  w.time = 180; w.turn = 3; w.mode = "tactical";
  const own = w.ships.filter(s => s.side === side), [missile, wing, worker] = own, star = w.bodies.find(b => b.kind === "star");
  for (const [i, ship] of own.entries())
    Object.assign(ship, { layer: 0, x: star.radius + 8000, y: i * 400, vx: 5, vy: 0 });
  const F = require("../fleet-intelligence.js"), target = "planet-4-moon-1";
  F.settleBubbles(w);
  F.ensure(worker).survey = { fix: { kind: "body", bodyId: target, epoch: w.time },
    bodyEvidence: { [target]: { bodyId: target, status: "surveyed", epoch: w.time } } };
  const standing = { mode: "sequence", legs: [
    { mode: "coast", duration: 120 }, { mode: "capture", bodyId: target, timeout: 240 },
  ] };
  S.applyCommands(w, side, { groups: [{ shipIds: [worker.id], flight: standing }] }, { assess: false });
  const command = { duration: 60, continue: [worker.id], groups: [missile, wing].map(ship => {
    const id = `contact-${ship.id}-0`, evidence = { id, kind: "track", ownerId: ship.id, layer: 0,
      x: ship.x + 400, y: ship.y, vx: ship.vx, vy: 0, epoch: w.time, measurementEpoch: w.time,
      deliveredAt: w.time, positionSigma: 1, velocitySigma: .05 };
    F.receive(w, ship, { id, kind: "contact", receiverLocal: true, originId: ship.id,
      observedAt: w.time, sentAt: w.time, data: evidence }, { at: w.time });
    return { shipIds: [ship.id], flight: { mode: "sequence", legs: [
      { mode: "burn", heading: 0, power: .4, duration: 10 },
      { mode: "coast", duration: 55 },
      { mode: "strike", contactId: id, terminalThrust: "if-needed", horizon: 30, timeout: 30 },
    ] } };
  }) };
  const before = JSON.stringify(w), nominal = await instrumented.validateSubmissionAsync(w, side, command);
  assert.equal(nominal.valid, true);
  assert.ok(instrumented.clearanceEnd >= 275 && instrumented.clearanceEnd < 281,
    `validation needs the 95 s edited route, not the 360 s standing route: ${instrumented.clearanceEnd}`);
  assert.equal(JSON.stringify(w), before);

  Object.assign(missile, { x: star.radius + 3500, vx: -45 });
  const preview = instrumented.preview(w, side, command, { horizon: 60, mandatorySafety: false });
  const { time: impact } = preview.paths.find(path => path.id === missile.id).surfaceAssessment.hazard;
  assert.ok(impact > 240 && impact < 275, "preview retains the exact later swept impact beyond this rollout");
  assert.ok(instrumented.clearanceEnd > 500, "preview still evaluates the standing route");
  await assert.rejects(instrumented.validateSubmissionAsync(w, side, command), error =>
    error.issues?.some(i => i.code === "PREDICTED_SURFACE_IMPACT" && i.shipId === missile.id && i.predictedTime === impact));

  Object.assign(missile, { x: star.radius + 8000, vx: 5 });
  Object.assign(worker, { x: star.radius + 4650, y: 0, vx: -42 });
  standing.legs[0].impactBodyId = star.id;
  S.applyCommands(w, side, { groups: [{ shipIds: [worker.id], flight: standing }] }, { assess: false });
  const consented = await instrumented.validateSubmissionAsync(w, side, command);
  assert.ok(consented.warnings.some(row => row.code === "EXPECTED_SURFACE_LOSS" &&
    row.shipId === worker.id && row.time > 275 && row.mustSee),
  "omitting unchecked paths must not hide a later standing loss the commander consented to");
});
test("frozen preview guidance joins and alias resolution are bounded by receivers, not integration steps", () => {
  const instrumented = loadIsolatedSystem({
    patch: {
      "system-core.js": source => source.replace(/function receiverCombatContacts\([^{}]*\) \{/, `$&
      if (__hooks.previewCounts) {
        const counts = __hooks.previewCounts.joins;
        counts[ship.id] = (counts[ship.id] || 0) + 1;
      }`),
      "system-validation.js": source => source.replace("function guidanceContactAliases(ship, contacts) {", `$&
      if (__hooks.previewCounts) __hooks.previewCounts.aliasConstructions++;`),
    },
  });
  const { w, command } = fixture(S), counts = [];
  for (const horizon of [.1, 8]) {
    instrumented.previewCounts = { joins: {}, aliasConstructions: 0 };
    instrumented.preview(w, "a", command, { horizon });
    counts.push(instrumented.previewCounts);
  }
  assert.deepEqual(counts[0], counts[1], "80 times as many integration steps must not rebuild frozen evidence");
  // One initial standing-force sample in applyCommands/remember, then one preview set.
  assert.deepEqual(counts[1].joins, { "a-4": 2, "a-5": 2, "a-6": 2, "a-7": 2 });
  assert.equal(counts[1].aliasConstructions, 15);
  w.ships.find(s => s.id === "a-4").receivedIntel.contacts["contact-a-4-0"].deliveredAt = w.time + .2;
  instrumented.previewCounts = { joins: {}, aliasConstructions: 0 };
  instrumented.preview(w, "a", command, { horizon: 8 });
  assert.deepEqual(instrumented.previewCounts.joins, { "a-4": 3, "a-5": 2, "a-6": 2, "a-7": 2 });
  assert.equal(instrumented.previewCounts.aliasConstructions, 17);
});
test("preview cache preserves exact paths across future delivery, evidence expiry, sequences and receiver scopes", () => {
  const reference = loadIsolatedSystem({
    patch: {
      "system-forecast.js": source => source.replace(
        "if (previous?.flight === ship.flight && copy.time < previous.until) return previous;",
        "if (false) return previous;",
      ),
    },
  });
  const { w, command } = fixture(S, { contacts: 3, aliases: 4 });
  const strike = w.ships.find(s => s.id === "a-4"), id = `contact-${strike.id}-0`;
  strike.receivedIntel.contacts[id].deliveredAt = w.time + .2;
  strike.receivedIntel.contacts[id].measurementEpoch = w.time - 179.5;
  strike.flight = { mode: "sequence", startedAt: w.time, legs: [
    { mode: "coast", duration: .1, startedAt: w.time },
    { mode: "strike", contactId: "retired-0", horizon: 30, timeout: 30 },
  ] };
  const before = JSON.stringify(w);
  const preview = S.preview(w, "a", command, { horizon: 2 });
  assert.deepEqual(preview, reference.preview(w, "a", command, { horizon: 2 }));
  assert.equal(JSON.stringify(w), before, "the preview cannot mutate delivered evidence or authoritative state");
  assert.equal(preview.paths.find(p => p.id === strike.id).intercept.execution.trackWarning, "track-too-old");
  assert.equal(preview.paths.find(p => p.id === "a-5").intercept.execution.trackWarning, undefined);
});
test("cooperative validation and preview return exactly the synchronous result and yield to I/O", async () => {
  const { w, command } = fixture(S, { contacts: 3, aliases: 4 }), before = JSON.stringify(w);
  let ticked = false;
  const timer = setTimeout(() => { ticked = true; }, 0);
  try {
    assert.deepEqual(await S.previewAsync(w, "a", command, { horizon: 10 }), S.preview(w, "a", command, { horizon: 10 }));
    assert.equal(ticked, true);
    assert.deepEqual(await S.validateSubmissionAsync(w, "a", command), S.validateSubmission(w, "a", command));
    const invalid = { groups: [{ shipIds: ["a-1"], flight: { mode: "unknown" } }] };
    let expected;
    try { S.validateCommands(w, "a", invalid); } catch (error) { expected = error; }
    await assert.rejects(S.validateCommandsAsync(w, "a", invalid), error =>
      error.code === expected.code && JSON.stringify(error.issues) === JSON.stringify(expected.issues));
    assert.equal(JSON.stringify(w), before);
  } finally { clearTimeout(timer); }
});
test("aborting an in-progress submission review leaves the accepted state unchanged", async () => {
  const instrumented = loadIsolatedSystem({
    patch: {
      "system-forecast.js": source => source.replace("if (++forecastSteps % 64 === 0) yield;", `if (++forecastSteps % 64 === 0) {
    __hooks.interrupt();
    yield;
  }`),
    },
  });
  const { w, command } = fixture(S, { contacts: 3, aliases: 4 }), before = JSON.stringify(w);
  const abort = new AbortController(), reason = new Error("read disconnected");
  instrumented.interrupt = () => abort.abort(reason);
  await assert.rejects(instrumented.validateSubmissionAsync(w, "a", command, { signal: abort.signal }),
    error => error === reason);
  assert.equal(JSON.stringify(w), before);
});
test("planning copies omit the live runner's engagement module histories without changing forecasts", () => {
  const omission = "...(w.engagement.config?.moduleHistories ? { config: { ...w.engagement.config, moduleHistories: {} } } : {})";
  const capture = source => source.replace("legacyPlanningSides.set(copy, side);",
    "$& (__hooks.planningCopies ||= []).push(copy);");
  const instrumented = loadIsolatedSystem({ patch: { "system-validation.js": capture } });
  const reference = loadIsolatedSystem({
    patch: {
      "system-validation.js": source => {
        assert.ok(source.includes(omission));
        return capture(source.replace(omission, ""));
      },
    },
  });
  const { w, command } = fixture(S, { contacts: 3, aliases: 4 });
  const histories = { "a-1:sensor": [{ time: w.time, x: 1, y: 2, side: "a", emissions: [{ band: 1, power: 3 }] }] };
  w.engagement = { startTime: w.time, journal: [{ time: w.time }], config: { blastRadius: 7, moduleHistories: histories } };
  const before = JSON.stringify(w);
  for (const model of [instrumented, reference]) model.planningCopies = [];
  assert.deepEqual(instrumented.preview(w, "a", command, { horizon: 10 }), reference.preview(w, "a", command, { horizon: 10 }));
  assert.deepEqual(instrumented.validateSubmission(w, "a", command), reference.validateSubmission(w, "a", command));
  assert.ok(instrumented.planningCopies.length > 0);
  for (const copy of instrumented.planningCopies) {
    assert.deepEqual(copy.engagement.config, { blastRadius: 7, moduleHistories: {} });
    assert.deepEqual(copy.engagement.journal, []);
  }
  assert.deepEqual(reference.planningCopies[0].engagement.config.moduleHistories, histories);
  assert.equal(JSON.stringify(w), before, "the authoritative engagement histories are untouched");
});
