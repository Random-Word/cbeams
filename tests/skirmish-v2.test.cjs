"use strict";
const test = require("node:test"), assert = require("node:assert/strict");
const S = require("../system-model.js"), Scenario = require("../skirmish-scenario.js");
const Public = require("../public-relic-rules.js"), Play = require("../play-state.js");
function deployed(options = {}) {
  const world = S.create(1573, 73, { scenario: "skirmish-v2", budget: 25, ...options });
  for (const side of ["a", "b"]) S.deploy(world, side, S.observe(world, side).plan);
  return world;
}
const pick = (o, keys) => Object.fromEntries(keys.map(k => [k, o[k]]));
function extractor(w, side = w.skirmish.defenderSide) {
  return w.ships.find(s => s.side === side && s.inventory.some(m => m.type === "capture" && m.hp > 0));
}
function align(w, ship) {
  const bodyId = w.skirmish.bodyId, body = w.bodies.find(b => b.id === bodyId);
  const pose = S.bodyPose(w.bodies, bodyId, w.time);
  Object.assign(ship, { x: pose.x + body.radius + 80, y: pose.y, vx: pose.vx, vy: pose.vy });
}
function attend(w, ship) {
  ship.layer = 0;
  align(w, ship);
  S.applyCommands(w, ship.side, { groups: [{ shipIds: [ship.id], flight: { mode: "capture", bodyId: w.skirmish.bodyId } }] }, { assess: false });
}
function progress(w, seconds) {
  w.time += seconds;
  for (const ship of w.ships.filter(s => s.flight.mode === "capture")) align(w, ship);
  S.capture(w, seconds);
}
function endedContest(contestedSeconds = 451) {
  const w = deployed(), defender = extractor(w), attacker = extractor(w, w.skirmish.attackerSide);
  attend(w, defender); S.capture(w, 0); progress(w, 569);
  attend(w, attacker); S.capture(w, 0); progress(w, contestedSeconds);
  S.applyCommands(w, attacker.side, { groups: [{ shipIds: [attacker.id], flight: { mode: "coast" } }] }, { assess: false });
  S.capture(w, 0);
  return { w, attacker };
}
for (const scenario of ["skirmish-v2", "skirmish-v3"]) {
  const options = { scenario, ...(scenario === "skirmish-v3" ? { rulesVersion: 21, defenderSide: "b" } : {}) };
  test(`${scenario}: own excavation reading survives a paused, subsequently lost extractor`, () => {
    const w = deployed(options), ship = extractor(w), bodyId = w.skirmish.bodyId;
    attend(w, ship); S.capture(w, 0); progress(w, 200);
    const excavation = w.skirmish.excavationDone + 200;
    assert.equal(ship.extraction.excavation, excavation);
    w.time = 201;
    assert.equal(S.observe(w, ship.side).ownSiteReadings[bodyId].at, 200, "publication cannot freshen the last active sample");
    ship.x += 1000; S.capture(w, 1);
    assert.equal(ship.extraction.active, false);
    assert.equal(ship.extraction.changedAt, 201);
    ship.alive = false;
    const observation = S.observe(w, ship.side), reading = observation.ownSiteReadings[bodyId];
    assert.deepEqual(pick(reading, ["at", "excavation", "shipId"]), { at: 200, excavation, shipId: ship.id });
    const view = Play.commander(observation), securing = Play.decisionSituation(view).securing;
    assert.deepEqual(securing.latestOwnReading, { at: 200, siteExcavation: excavation, shipId: ship.id });
    assert.equal(securing.conditionalEarliestSecureAt, 201 + 3900 - excavation);
    assert.equal(Play.decisionBriefing(view).decisionBrief.objectiveClock.latestResumeAt,
      w.skirmish.timeLimit - (3900 - excavation));
    const restored = S.clone(w);
    restored.time += 60;
    assert.deepEqual(S.observe(restored, ship.side).ownSiteReadings[bodyId], reading, "retained evidence survives world serialization without freshening");
  });
  test(`${scenario}: boundary restore retains an older save's active sample before immediate cancellation`, async t => {
    const fs = require("node:fs/promises"), path = require("node:path");
    const { writeSave, restoreSave } = require("../boundary-store.cjs"), State = require("../boundary-state.cjs");
    const dir = path.join(__dirname, `.skirmish-site-restore-${process.pid}-${crypto.randomUUID()}`);
    t.after(() => fs.rm(dir, { recursive: true, force: true }));
    const w = deployed(options), ship = extractor(w), bodyId = w.skirmish.bodyId, side = ship.side;
    attend(w, ship); S.capture(w, 0);
    const initial = S.clone(w.siteReadings[side][bodyId]);
    progress(w, 200);
    const expected = S.clone(w.siteReadings[side][bodyId]);
    // Older builds retained the state-change reading, not each active sample.
    w.siteReadings[side][bodyId] = initial;
    w.time++;
    const save = async (world, revision) => writeSave(dir, { world, native: null, modules: await State.capture(world) }, revision);
    const restored = (await restoreSave(dir, await save(w, 1))).world;
    assert.deepEqual(S.observe(restored, side).ownSiteReadings[bodyId], expected, "restore admits the active operation's lastAt, not the current boundary time");
    assert.equal(S.observe(restored, w.skirmish.attackerSide).ownSiteReadings[bodyId], undefined);
    S.applyCommands(restored, side, { groups: [{ shipIds: [ship.id], flight: { mode: "coast" } }] }, { assess: false });
    assert.deepEqual(S.observe(restored, side).ownSiteReadings[bodyId], expected, "cancellation cannot discard the seeded measurement");
    const savedAgain = (await restoreSave(dir, await save(restored, 2))).world;
    assert.deepEqual(S.observe(savedAgain, side).ownSiteReadings[bodyId], expected, "the admitted sample persists through the next boundary save");
    restored.siteReadings[side][bodyId] = initial;
    const paused = (await restoreSave(dir, await save(restored, 3))).world;
    assert.deepEqual(S.observe(paused, side).ownSiteReadings[bodyId], initial, "a paused operation supplies no recoverable acquisition epoch");
    assert.deepEqual(w.siteReadings[side][bodyId], initial, "restore does not rewrite the saved source");
  });
  test(`${scenario}: retained own excavation never freshens from an ineligible hull or opposing work`, () => {
    const w = deployed(options), ship = extractor(w), attacker = extractor(w, w.skirmish.attackerSide), bodyId = w.skirmish.bodyId;
    attend(w, ship); S.capture(w, 0); progress(w, 200);
    assert.equal(S.observe(w, attacker.side).ownSiteReadings[bodyId], undefined, "unobserved opposing work stays private");
    w.time++;
    S.applyCommands(w, ship.side, { groups: [{ shipIds: [ship.id], flight: { mode: "coast" } }] }, { assess: false });
    const expected = { at: 200, excavation: w.skirmish.excavationDone + 200, shipId: ship.id };
    const reading = () => pick(S.observe(w, ship.side).ownSiteReadings[bodyId], ["at", "excavation", "shipId"]);
    assert.deepEqual(reading(), expected, "clearing a task retains its last acquired sample, not the command epoch");
    attend(w, attacker); S.capture(w, 0); progress(w, 50);
    assert.equal(w.sites[bodyId].excavation, expected.excavation + 50);
    assert.deepEqual(reading(), expected, "opposing progress cannot update an own retained sample");
    assert.deepEqual(pick(S.observe(w, attacker.side).ownSiteReadings[bodyId], ["at", "excavation", "shipId"]),
      { at: 251, excavation: expected.excavation + 50, shipId: attacker.id });
    ship.x += 1000;
    S.applyCommands(w, ship.side, { groups: [{ shipIds: [ship.id], flight: { mode: "capture", bodyId } }] }, { assess: false });
    S.capture(w, 0);
    assert.deepEqual(reading(), expected, "tasking an ineligible extractor grants no current site measurement");
  });
  test(`${scenario}: every own module task retains its sample independently of the hull summary and task lifetime`, () => {
    const w = S.create(1573, 73, { budget: 25, ...options }), bodyId = w.skirmish.bodyId;
    for (const side of ["a", "b"]) {
      const plan = S.observe(w, side).plan;
      if (side === w.skirmish.defenderSide) plan.ships[0].modules = { drive: 4, sensor: 1, capture: 2 };
      S.deploy(w, side, plan);
    }
    const ship = extractor(w), [first, second] = ship.inventory.filter(m => m.type === "capture");
    const issue = moduleMissions => S.applyCommands(w, ship.side, { groups: [{ shipIds: [ship.id], moduleMissions }] }, { assess: false });
    const settle = seconds => { w.time += seconds; align(w, ship); S.capture(w, seconds); };
    const mission = { mode: "capture", bodyId };
    align(w, ship); issue({ [second.id]: mission }); settle(0); settle(100);
    issue({ [first.id]: mission }); settle(100);
    const excavation = w.skirmish.excavationDone + 200;
    assert.equal(second.captureState.extraction.excavation, excavation);
    assert.ok(ship.extraction.excavation < excavation, "the hull summary is not the latest module reading");
    w.time++;
    issue({ [first.id]: null, [second.id]: null });
    assert.equal(first.captureState, undefined); assert.equal(second.captureState, undefined);
    assert.deepEqual(pick(S.observe(w, ship.side).ownSiteReadings[bodyId], ["at", "excavation", "shipId"]),
      { at: 200, excavation, shipId: ship.id });
  });
  test(`${scenario}: stopping a contested extractor retains its actual sample epoch and accumulated contest`, () => {
    const w = deployed(options), ship = extractor(w), attacker = extractor(w, w.skirmish.attackerSide), bodyId = w.skirmish.bodyId;
    attend(w, ship); S.capture(w, 0); progress(w, 100);
    attend(w, attacker); S.capture(w, 0); progress(w, 50);
    w.time++; ship.x += 1000; align(w, attacker); S.capture(w, 1);
    const row = S.observe(w, ship.side).ownSiteReadings[bodyId];
    assert.equal(row.at, 150, "a pause is not a new local measurement, even when excavation was frozen");
    assert.equal(row.excavation, w.skirmish.excavationDone + 100);
    assert.equal(row.contestSeconds, 51); assert.equal(row.contestSince, null); assert.deepEqual(row.contestShips, []);
    S.applyCommands(w, ship.side, { groups: [{ shipIds: [ship.id], flight: { mode: "coast" } }] }, { assess: false });
    progress(w, 20);
    assert.deepEqual(S.observe(w, ship.side).ownSiteReadings[bodyId], row);
    attend(w, ship); S.capture(w, 0); progress(w, 10);
    const resumed = S.observe(w, ship.side).ownSiteReadings[bodyId];
    assert.equal(resumed.contestSince, 171); assert.equal(resumed.contestSeconds, 51);
    assert.deepEqual(resumed.contestShips, [ship.id]); assert.equal(resumed.at, 181);
    assert.equal(resumed.excavation, w.skirmish.excavationDone + 121);
  });
}
test("G24 capture preview distinguishes public initial work from delivered current progress and unknown sites", () => {
  const w = deployed(), ship = extractor(w), bodyId = w.skirmish.bodyId;
  const phases = bodyId => S.preview(w, ship.side, { groups: [{ shipIds: [ship.id],
    flight: { mode: "capture", bodyId } }] }, { horizon: 5 }).paths[0].phases.operation;
  const initial = phases(bodyId);
  assert.equal(initial.remainingWorkSeconds, 950);
  assert.equal(initial.progressBasis, "public initial excavation; no later site progress assumed");
  assert.equal(initial.fullCycleSeconds, 3900);
  assert.equal(initial.workSeconds, undefined);
  w.sites[bodyId].excavation = 3500;
  assert.equal(phases(bodyId).remainingWorkSeconds, 950, "hidden current work must not enter the forecast");
  attend(w, ship); S.capture(w, 0);
  const current = phases(bodyId);
  assert.equal(current.remainingWorkSeconds, 400);
  assert.equal(current.progressBasis, "own delivered operation progress");
  const other = w.bodies.find(b => b.kind === "moon" && b.id !== bodyId).id;
  const unknown = phases(other);
  assert.equal(unknown.remainingWorkSeconds, 3900);
  assert.equal(unknown.progressBasis, "full cycle assumed; current site progress unknown");
});
test("G28 alternative previews: a changed flight restarts forecast coupling and the comparison shows original vs revised clocks", () => {
  const w = deployed(), ship = extractor(w), bodyId = w.skirmish.bodyId;
  attend(w, ship);
  for (let i = 0; i < 70; i++) progress(w, 10);
  assert.ok(ship.extraction.coupling > 0 && ship.extraction.excavation >= ship.extraction.requiredExcavation);
  const coupling = ship.extraction.coupling, required = ship.extraction.requiredCoupling;
  const alternatives = [{ name: "same", command: { groups: [{ shipIds: [ship.id], flight: { mode: "capture", bodyId } }] } },
    { name: "changed", command: { groups: [{ shipIds: [ship.id], flight: { mode: "capture", bodyId, emergencyPower: false } }] } }];
  const beforePreviews = JSON.stringify(w);
  const result = { turn: w.turn, start: w.time, horizon: 5, alternatives: alternatives.map(a =>
    ({ name: a.name, forecast: S.preview(w, ship.side, a.command, { horizon: 5 }) })) };
  assert.equal(JSON.stringify(w), beforePreviews, "alternative previews do not settle the authoritative picture");
  const same = result.alternatives[0].forecast.paths[0].phases.operation, changed = result.alternatives[1].forecast.paths[0].phases.operation;
  assert.equal(same.remainingWorkSeconds, required - coupling);
  assert.equal(same.couplingRestart, undefined);
  assert.equal(changed.remainingWorkSeconds, required, "a replacing flight restarts coupling exactly as applyCommands does");
  assert.equal(changed.couplingRestart.lostSeconds, coupling);
  for (const [i, kept] of [[0, coupling], [1, 0]]) {
    const copy = S.clone(w);
    S.applyCommands(copy, ship.side, alternatives[i].command, { assess: false });
    assert.equal(copy.ships.find(s => s.id === ship.id).extraction.coupling, kept);
  }
  const decisionView = Play.commander(S.observe(w, ship.side));
  const before = JSON.stringify(w);
  const table = Play.previewComparison(Play.compactAgentPreview(result), alternatives, decisionView);
  assert.equal(JSON.stringify(w), before, "comparison is read-only");
  assert.deepEqual(table.rows.map(r => [r.alternative, r.shipId, r.flight]), [["same", ship.id, "replaced"], ["changed", ship.id, "replaced"]]);
  const accel = S.preview(w, ship.side, alternatives[0].command, { horizon: 5 }).paths[0].propulsion.ratedAcceleration;
  assert.ok(accel > 0 && table.rows.every(r => r.ratedAcceleration === Number(accel.toFixed(4))));
  assert.deepEqual(pick(table.rows[0].work, ["originalRemaining", "revisedRemaining", "couplingLostSeconds"]),
    { originalRemaining: required - coupling, revisedRemaining: required - coupling, couplingLostSeconds: undefined });
  assert.deepEqual(pick(table.rows[1].work, ["originalRemaining", "revisedRemaining", "couplingLostSeconds"]),
    { originalRemaining: required - coupling, revisedRemaining: required, couplingLostSeconds: coupling });
  assert.ok(table.rows[1].work.completionAt > table.rows[0].work.completionAt);
  const failed = Play.previewComparison({ alternatives: [{ name: "bad", error: { code: "INVALID_COMMAND" } }] }, [], null);
  assert.deepEqual(failed.rows, [{ alternative: "bad", error: "INVALID_COMMAND" }]);
});
test("G7 staged-approach comparisons report contest/secure ETA slack against the public objective clock", () => {
  const w = deployed(), bodyId = w.skirmish.bodyId, body = w.bodies.find(b => b.id === bodyId);
  const table = (side, time) => {
    w.time = time;
    const ship = extractor(w, side), pose = S.bodyPose(w.bodies, bodyId, w.time);
    Object.assign(ship, { layer: 0, x: pose.x + body.radius + 400, y: pose.y, vx: pose.vx, vy: pose.vy });
    const alternatives = [{ name: "capture", command: { groups: [{ shipIds: [ship.id], flight: { mode: "capture", bodyId } }] } },
      { name: "coast", command: { groups: [{ shipIds: [ship.id], flight: { mode: "coast" } }] } }];
    const result = { turn: w.turn, start: w.time, horizon: 600, alternatives: alternatives.map(a =>
      ({ name: a.name, forecast: S.preview(w, side, a.command, { horizon: 600 }) })) };
    return Play.previewComparison(Play.compactAgentPreview(result), alternatives, Play.commander(S.observe(w, side)));
  };
  const early = table(w.skirmish.attackerSide, 0), [capture, coast] = early.rows;
  assert.equal(capture.objective.role, "attacker");
  assert.equal(capture.objective.contestEta, capture.captureReadyAt);
  assert.equal(capture.objective.earliestDefenderSecure, 950, "public start + unpaused defender work, no hidden progress");
  assert.equal(capture.objective.slackSeconds, Number((950 - capture.captureReadyAt).toFixed(1)));
  assert.equal(coast.objective, undefined);
  assert.match(early.basis, /slackSeconds<0 = too late/);
  const late = table(w.skirmish.attackerSide, 900).rows[0].objective;
  assert.ok(late.contestEta > 950 && late.slackSeconds < 0, "arriving after the earliest possible securing is flagged too late");
  const defender = table(w.skirmish.defenderSide, 0).rows[0].objective;
  assert.equal(defender.role, "defender");
  assert.equal(defender.timeLimit, w.skirmish.timeLimit);
  assert.equal(defender.slackSeconds, Number((w.skirmish.timeLimit - defender.secureAt).toFixed(1)));
  assert.ok(defender.secureAt > defender.captureReadyAt);
});
test("v2 couples public initial work and approach geometry; rejects impossible attack windows and invalid values", async () => {
  const w = deployed(), p = w.skirmish;
  assert.equal(p.remainingSecureTime, 950);
  assert.equal(p.nominalApproachTime, 177);
  assert.equal(w.sites[p.bodyId].excavation, 2950);
  assert.equal(w.rules.timeLimit, 1350);
  assert.equal(w.rules.executionWindow, 60);
  assert.throws(() => Scenario.parameters({ timeLimit: null }), /finite/);
  assert.match(Scenario.briefing("a"), /Scenario skirmish-v2/);
  assert.equal(Scenario.parameters({ excavationDone: 2600, attackerDistance: 30000, attackerSpeed: 60 }).remainingSecureTime, 1300);
  assert.equal(Scenario.parameters({ excavationDone: 0, timeLimit: 3900 }).remainingSecureTime, 3900);
  for (const options of [{ excavationDone: 3000 }, { attackerDistance: 8000 }, { attackerSpeed: 20 }, { engagementMargin: 800 }])
    assert.throws(() => S.create(1, 2, { scenario: Scenario.ID, ...options }), /remaining secure time.*nominal approach/);
  for (const options of [{ excavationDone: -1 }, { excavationDone: 3601 }, { excavationDone: null },
    { attackerDistance: 2000 }, { attackerDistance: Infinity }, { attackerSpeed: 0 }, { attackerSpeed: 601 },
    { engagementMargin: -1 }, { engagementMargin: NaN }, { timeLimit: 949 }, { timeLimit: null }, { timeLimit: Infinity }])
    assert.throws(() => S.create(1, 2, { scenario: Scenario.ID, ...options }));
  assert.throws(() => S.create(1, 2, { scenario: "skirmish-v1", excavationDone: 1 }), /require skirmish-v2/);
  assert.throws(() => S.create(1, 2, { excavationDone: 1 }), /require a skirmish/);
  // Configuration failure precedes host/controller creation.
  await assert.rejects(require("../skirmish-run.cjs").run({
    dir: ".test-work/invalid-skirmish-must-not-launch", excavationDone: 3600 }), /remaining secure time/);
  for (const side of ["a", "b"]) {
    const own = S.observe(w, side), briefing = Play.briefing(Play.commander(own), { publicOnly: true });
    assert.match(own.missionBriefing, /Attacker starts 6000 km from the body at 40 km\/s/);
    assert.match(own.missionBriefing, /remaining secure work: 950 s/);
    assert.match(own.missionBriefing, /Nominal brake-to-orbit arrival 177 s; weapon-range entry 95 s \(fire can start earlier\)/);
    assert.match(own.missionBriefing, /engagement margin 750 s/);
    assert.match(own.missionBriefing, /time limit: 1350 s/);
    assert.match(own.missionBriefing, new RegExp(`strategic and tactical requests default to ${own.commandLimits.defaultDuration} s`, "i"));
    assert.match(briefing.objective, /950s initial work/);
    assert.match(briefing.timeLimit.scoring, /Attacker wins at the limit/);
    assert.match(Play.rules(Play.commander(own), "capture").text, /no edge flight/i);
    assert.equal(own.scenario.remainingSecureTime, 950);
  }
});
test("brake-to-orbit reference uses actual default-fleet acceleration at each budget and public map seed", () => {
  for (const budget of [25, 75, 100, 125, 200, 300]) {
    const w = deployed({ budget }), p = w.skirmish;
    const actual = Math.min(...w.ships.filter(s => s.side === p.attackerSide).map(s => S.acceleration(s)));
    assert.equal(p.approachAcceleration, actual);
    const body = w.bodies.find(b => b.id === p.bodyId), radius = body.radius + 80;
    assert.ok(Math.abs(p.approachBrakeTime * actual - p.attackerSpeed) < 1e-10);
    const travelled = p.approachCoastTime * p.attackerSpeed +
      p.attackerSpeed * p.approachBrakeTime - .5 * actual * p.approachBrakeTime ** 2;
    assert.ok(Math.abs(travelled - (p.attackerDistance - radius)) < 1e-8);
    assert.ok(Math.abs(p.approachOrbitInsertionTime * actual - Math.sqrt(body.mu / radius)) < 1e-10);
    const arrival = p.approachCoastTime + p.approachBrakeTime + p.approachOrbitInsertionTime;
    assert.ok(p.nominalApproachTime >= arrival && p.nominalApproachTime < arrival + 1);
    assert.ok(p.remainingSecureTime >= p.nominalApproachTime + p.engagementMargin);
  }
  const w = S.create(99, 73, { scenario: Scenario.ID }), p = w.skirmish;
  assert.equal(p.nominalApproachTime, Scenario.parameters({ seed: 99 }).nominalApproachTime);
  const required = p.nominalApproachTime + p.engagementMargin;
  assert.doesNotThrow(() => S.create(99, 73, { scenario: Scenario.ID, excavationDone: 3900 - required }));
  assert.throws(() => S.create(99, 73, { scenario: Scenario.ID, excavationDone: 3901 - required }), /remaining secure time/);
  assert.throws(() => Scenario.parameters({ attackerDistance: 12000, attackerSpeed: 150 }), /needs .* km to brake/);
  assert.throws(() => Scenario.parameters({ excavationDone: 2900, attackerDistance: 12000, attackerSpeed: 120,
    engagementMargin: 900 }), /remaining secure time/);
});
test("standard skirmish briefing agrees with the enforced window in combat and on approach", () => {
  for (const options of [{}, { executionWindow: 120 }]) {
    const w = deployed(options), limits = S.commandLimits(w);
    const brief = Scenario.briefing("a", w.skirmish.defenderSide, w.skirmish);
    assert.match(brief, new RegExp(`strategic and tactical requests default to ${limits.defaultDuration} s`, "i"));
    assert.match(brief, new RegExp(`nonterminal.*minimum.*${limits.minDuration} s`, "i"));
  }
});

test("default close start reaches weapon range in about 60-120 s after two paused approach boundaries", () => {
  for (const budget of [25, 125, 300]) {
    const w = deployed({ budget }), p = w.skirmish, limits = S.commandLimits(w);
    assert.ok(p.nominalWeaponRangeEntryTime >= 60 && p.nominalWeaponRangeEntryTime <= 120, String(p.nominalWeaponRangeEntryTime));
    // Boundaries at 0 and one default request precede weapon range, leaving room to set formation and braking.
    assert.equal(limits.defaultDuration, 60);
    assert.ok(p.nominalWeaponRangeEntryTime > limits.defaultDuration);
    assert.ok(p.approachCoastTime > limits.defaultDuration);
    assert.ok(p.approachBrakeDistance < S.RULES.engagementRange, "braking starts inside laser range, so arrival is a combat approach");
    const body = w.bodies.find(b => b.id === p.bodyId), pose = S.bodyPose(w.bodies, body.id, w.time);
    for (const ship of w.ships.filter(s => s.side === p.attackerSide)) {
      const range = Math.hypot(ship.x - pose.x, ship.y - pose.y);
      assert.ok(Math.abs(range - p.attackerDistance) < 1e-6);
      assert.ok(range > body.radius + w.skirmish.defenderAltitude + S.RULES.engagementRange, "nobody starts inside laser range");
      const speed = Math.hypot(ship.vx - pose.vx, ship.vy - pose.vy);
      assert.ok(Math.abs(speed - p.attackerSpeed) < 1e-8);
    }
    assert.ok(p.remainingSecureTime >= p.nominalApproachTime + p.engagementMargin);
    assert.equal(w.rules.timeLimit - p.remainingSecureTime, 400);
  }
  const custom = S.create(1573, 73, { scenario: Scenario.ID, executionWindow: 300 });
  assert.equal(custom.rules.executionWindow, 300);
  assert.equal(custom.skirmish.strategicPlanningWindow, 300);
  assert.equal(S.create(1573, 73, { scenario: "skirmish-v1" }).rules.executionWindow, undefined);
  const fixed = S.create(1573, 73, { scenario: Scenario.ID, decisionCadence: "fixed-planning" });
  assert.equal(fixed.rules.executionWindow, undefined);
  assert.equal(fixed.skirmish.strategicPlanningWindow, null);
});
test("G26 securing clock: own-observed contest and conditional earliest securing, no opposing progress", () => {
  const w = deployed(), defender = extractor(w), attacker = extractor(w, "b");
  const securing = side => Play.decisionSituation(Play.commander(S.observe(w, side))).securing;
  assert.deepEqual(pick(securing("b"), ["observedContestSeconds", "contestActive", "latestOwnReading", "conditionalEarliestSecureAt"]),
    { observedContestSeconds: 0, contestActive: false, latestOwnReading: null, conditionalEarliestSecureAt: 950 });
  attend(w, defender); S.capture(w, 0); progress(w, 50);
  assert.equal(securing("b").conditionalEarliestSecureAt, 950, "unobserved defender work stays private");
  attend(w, attacker); S.capture(w, 0); progress(w, 100);
  const during = securing("b");
  assert.equal(during.contestActive, true); assert.equal(during.observedContestSeconds, 100);
  assert.equal(during.latestOwnReading.siteExcavation, 3000);
  assert.equal(during.conditionalEarliestSecureAt, 1050, "if contest ended now: 600 s excavation + 300 s coupling");
  // G28: a shrinking margin under contest is shown as an exact trend with the delivered interference evidence.
  const limit = w.skirmish.timeLimit, trend = during.marginTrend;
  assert.deepEqual(trend.samples, [[during.contestSince, limit - during.contestSince - 900], [w.time, during.marginSeconds]]);
  assert.equal(trend.samples[0][1] - trend.samples[1][1], 100);
  assert.deepEqual(trend.interference, { reason: "opposing-excavation-interference", since: during.contestSince,
    ownExtractorsReporting: [attacker.id], observedContestSeconds: 100 });
  assert.doesNotMatch(JSON.stringify(trend), /withdraw|should|recommend/i, "state only, no tactic advice");
  const brief = Play.situation(Play.commander(S.observe(w, "b"))).securingMargin;
  assert.deepEqual(brief.samples, trend.samples, "must-see in the command brief, not only the decision situation");
  assert.equal(brief.marginSeconds, during.marginSeconds);
  const windowed = S.observe(w, "b");
  windowed.turnReport = { ...windowed.turnReport, startTime: during.contestSince + 40 };
  assert.deepEqual(Play.decisionSituation(Play.commander(windowed)).securing.marginTrend.samples.map(r => r[0]),
    [during.contestSince, during.contestSince + 40, w.time]);
  S.applyCommands(w, "b", { groups: [{ shipIds: [attacker.id], flight: { mode: "coast" } }] }, { assess: false });
  S.capture(w, 0); progress(w, 100);
  const after = securing("b");
  assert.equal(after.contestActive, false); assert.equal(after.observedContestSeconds, 100);
  assert.equal(after.marginTrend, undefined, "no trend once the contest has ended");
  assert.equal(Play.situation(Play.commander(S.observe(w, "b"))).securingMargin, undefined);
  assert.equal(after.conditionalEarliestSecureAt, 1050);
  assert.equal(after.beforeLimit, after.conditionalEarliestSecureAt <= w.skirmish.timeLimit);
  assert.equal(securing("a").latestOwnReading.siteExcavation, 3100, "defender reads its own live work");
  progress(w, 800);
  assert.equal(w.skirmish.securedAt, 1050);
});
test("C2 G4 objective clock: exact win rule, own securing slack and must-see escalation for both roles without opposing progress", () => {
  const w = deployed(), defender = extractor(w), attacker = extractor(w, w.skirmish.attackerSide), limit = w.skirmish.timeLimit;
  const brief = side => Play.decisionBriefing(Play.commander(S.observe(w, side))).decisionBrief;
  const D = defender.side, A = attacker.side;
  assert.match(brief(D).objectiveClock.line, /^WIN: secure planet-4-moon-1 by t=1350 .*leave the opposing fleet without operational drives\. OWN: 650 s excavation \+ 300 s coupling left; no own extractor/);
  assert.match(brief(A).objectiveClock.line, /^WIN: deny securing until t=1350.*DEFENDER NEEDS: ≥650 s excavation \+ 300 s unbroken coupling/);
  attend(w, defender); S.capture(w, 0); progress(w, 569);
  attend(w, attacker); S.capture(w, 0);
  const frozenAt = w.time;
  progress(w, 280);
  let d = brief(D);
  assert.equal(d.objectiveClock.level, "ok");
  assert.match(d.objectiveClock.line, new RegExp(`81 s excavation \\+ 300 s coupling left; work frozen since t=${frozenAt} by contest.*slack 120 s \\(resume by t=969\\)`));
  assert.ok(!d.mustSee?.code.startsWith("SECURING_"));
  progress(w, 1);
  d = brief(D);
  assert.equal(d.objectiveClock.level, "low");
  assert.equal(d.mustSee.code, "SECURING_SLACK_LOW", "slack under two planning windows is must-see, not a tail field");
  assert.match(d.mustSee.message, /slack 119 s .*frozen since t=569\).*resume by t=969/);
  assert.match(d.mustSee.recovery, /inspect board planet-4-moon-1 facet:full.*Attacker immobility also wins/);
  const summary = Play.situationSummary(Play.decisionSituation(Play.commander(S.observe(w, D))), 2000);
  assert.equal(summary.decisionBrief.objectiveClock.level, "low", "the clock survives the bounded summary");
  let a = brief(A);
  assert.equal(a.objectiveClock.level, "ok");
  assert.equal(a.objectiveClock.holdContestPast, 969);
  assert.match(a.objectiveClock.line, /own extractor contests since t=569 .*holding contest past t=969 makes securing before the limit impossible/);
  progress(w, 170);
  assert.equal(w.time, 1020);
  d = brief(D);
  assert.equal(d.objectiveClock.level, "impossible");
  assert.equal(d.objectiveClock.earliestIfResumedNow, 1401);
  assert.equal(d.mustSee.code, "SECURING_IMPOSSIBLE");
  assert.match(d.mustSee.recovery, /attacker immobility/);
  assert.equal(Play.situation(Play.commander(S.observe(w, D))).objectiveClock.warning.code, "SECURING_IMPOSSIBLE");
  a = brief(A);
  assert.equal(a.objectiveClock.level, "denial-assured");
  assert.match(a.objectiveClock.line, /already impossible/);
  assert.ok(!a.mustSee?.code.startsWith("SECURING_"));
});
for (const [caseName, eligibilityStatus] of [
  ["no capture hardware", "infeasible-no-capture-hardware"],
  ["an own estimate beyond the securing bound", "estimate-misses-lower-bound"]
]) test(`C2 G4 preserves denial assurance after the contest ends with ${caseName}`, () => {
  const { w, attacker } = endedContest();
  if (eligibilityStatus === "infeasible-no-capture-hardware") {
    for (const module of attacker.inventory.filter(m => m.type === "capture")) module.hp = 0;
  } else {
    const body = w.bodies.find(b => b.id === w.skirmish.bodyId), pose = S.bodyPose(w.bodies, body.id, w.time);
    Object.assign(attacker, { layer: 0, x: pose.x + body.radius + 100000, y: pose.y,
      vx: pose.vx + 1, vy: pose.vy });
  }
  const view = Play.commander(S.observe(w, attacker.side));
  const clock = Play.decisionBriefing(view).decisionBrief.objectiveClock;
  const situationClock = Play.situation(view).objectiveClock;
  assert.equal(Play.decisionSituation(view).securing.contestActive, false);
  assert.equal(clock.defenderLowerBound, 1401);
  assert.ok(clock.defenderLowerBound > w.skirmish.timeLimit);
  assert.equal(clock.level, "denial-assured");
  assert.equal(clock.captureEligibility.status, eligibilityStatus);
  assert.equal(situationClock.level, "denial-assured");
  assert.equal(situationClock.warning, undefined);
  assert.match(clock.line, /^WIN: deny securing until t=1350, remove all opposing capture modules or all opposing drive modules from play, or extract first;/);
  assert.match(clock.line, /OWN DENIAL: securing lower bound exceeds the time limit; capture eligibility is informational only\./);
  assert.doesNotMatch(clock.line, /activate capture|contest with an own eligible extractor/);
});
test("C2 G4 treats a securing lower bound equal to the time limit as still possible", () => {
  const { w } = endedContest(400);
  const clock = Play.decisionBriefing(Play.commander(S.observe(w, w.skirmish.attackerSide))).decisionBrief.objectiveClock;
  assert.equal(clock.defenderLowerBound, w.skirmish.timeLimit);
  assert.notEqual(clock.level, "denial-assured");
});
test("C2 G4 defender clock uses own coupling and pauses; the attacker clock never reads defender coupling", () => {
  const w = deployed(), defender = extractor(w), D = defender.side, A = w.skirmish.attackerSide;
  const view = side => Play.commander(S.observe(w, side));
  attend(w, defender); S.capture(w, 0); progress(w, 650); progress(w, 100);
  assert.equal(defender.extraction.coupling, 100);
  const securing = Play.decisionSituation(view(D)).securing;
  assert.equal(securing.conditionalEarliestSecureAt, w.time + 200, "own coupling is known to the defender");
  assert.match(securing.basis, /^Own clock: .*remaining own coupling/);
  const clock = Play.decisionBriefing(view(D)).decisionBrief.objectiveClock;
  assert.match(clock.line, /0 s excavation \+ 200 s coupling left; own coupling progressing/);
  const attacker = Play.decisionBriefing(view(A)).decisionBrief;
  assert.equal(attacker.objectiveClock.defenderLowerBound, 950, "public start only: no hidden defender work");
  assert.doesNotMatch(JSON.stringify(attacker), /coupling left|200 s/);
  S.applyCommands(w, D, { groups: [{ shipIds: [defender.id], flight: { mode: "coast" } }] }, { assess: false });
  progress(w, 10);
  const paused = Play.decisionBriefing(view(D)).decisionBrief;
  assert.match(paused.objectiveClock.line, new RegExp(`300 s coupling left; own extractor ${defender.id} paused since t=760`), "a pause restarts coupling");
  assert.equal(Play.decisionSituation(view(D)).securing.conditionalEarliestSecureAt, w.time + 300);
});
test("Relic Run objective clock states the public win rule, both public scores and the limit", () => {
  const w = S.create(1573, 73, { timeLimit: 21600 });
  for (const side of ["a", "b"]) S.deploy(w, side, S.observe(w, side).plan);
  const clock = Play.decisionBriefing(Play.commander(S.observe(w, "a"))).decisionBrief.objectiveClock;
  assert.equal(clock.level, "info");
  assert.match(clock.line, /^WIN: first to extract 2 of 3 relics; at t=21600: more extractions, then more destroyed enemy materiel.*SCORE own 0, opposing 0; 21600 s left/);
});
test("G27 skirmish capture timelines lead with the on-site securing clock; attacker extraction is labelled optional denial", () => {
  const w = deployed(), defender = extractor(w), attacker = extractor(w, w.skirmish.attackerSide);
  const timeline = ship => Play.captureTimelines(Play.commander(S.observe(w, ship.side)), Play.commander(S.observe(w, ship.side)).own.find(s => s.id === ship.id))[0];
  attend(w, defender); S.capture(w, 0); progress(w, 50);
  const own = timeline(defender), limit = w.skirmish.timeLimit;
  assert.equal(own.goal, "secure-on-site"); assert.equal("escape" in own, false, "no generic escape stage for on-site securing");
  assert.equal(own.excavation, 3600 - defender.extraction.excavation); assert.equal(own.coupling, 300);
  assert.equal(own.total, own.travel + own.excavation + own.coupling);
  assert.equal(own.timeRemaining, limit - w.time); assert.equal(own.risk, own.total > limit - w.time ? "over-limit" : own.total >= (limit - w.time) * .8 ? "tight" : "within-estimate");
  assert.match(own.assumptions, /no escape flight is required/);
  const compact = Play.situation(Play.commander(S.observe(w, defender.side))).ships.find(s => s.id === defender.id).captureTimelines[0];
  assert.equal(compact.goal, "secure-on-site"); assert.equal(compact.stages.length, 3);
  attend(w, attacker); S.capture(w, 0); progress(w, 10);
  const contested = timeline(defender);
  assert.ok(contested.blocked, "a delivered own contest still blocks the estimate");
  const deny = timeline(attacker);
  assert.equal(deny.goal, "extract-to-deny"); assert.ok("escape" in deny);
  assert.match(deny.assumptions, /^Optional denial: the attacker also wins at the limit/);
});
const engine = "ordinary";
for (const defenderSide of ["a", "b"]) test(`${engine}: ${defenderSide} secures only after actual excavation and coupling on site`, () => {
  const w = deployed({ defenderSide }), ship = extractor(w);
  attend(w, ship); S.capture(w, 0);
  progress(w, 650);
  assert.equal(ship.extraction.excavation, 3600); assert.equal(ship.extraction.coupling, 0);
  progress(w, 299);
  assert.equal(w.phase, "planning");
  progress(w, 1);
  assert.equal(w.phase, "complete"); assert.equal(w.winner, defenderSide);
  assert.equal(w.relic.kind, "carried"); assert.equal(w.objectives.score[defenderSide], 0);
  assert.equal(w.skirmish.securedAt, 950);
  assert.equal(S.observe(w, defenderSide).outcome.reason, "skirmish-relic-secured");
  assert.equal(Public.adjudicate(w, S.COSTS), false);
});
test(`${engine}: opposing extractors pause unfinished excavation; departure resumes without backlog`, () => {
  const w = deployed(), defender = extractor(w), attacker = extractor(w, "b");
  attend(w, defender); S.capture(w, 0); progress(w, 50);
  attend(w, attacker); S.capture(w, 0); progress(w, 100);
  assert.equal(w.sites[w.skirmish.bodyId].excavation, 3000);
  assert.equal(defender.extraction.status, "contested"); assert.equal(w.phase, "planning");
  S.applyCommands(w, "b", { groups: [{ shipIds: [attacker.id], flight: { mode: "coast" } }] }, { assess: false });
  S.capture(w, 0); progress(w, 900);
  assert.equal(w.winner, "a"); assert.equal(w.skirmish.securedAt, 1050);
});
test(`${engine}: operational capture hardware is required; attacker wins simultaneous hardware denial`, () => {
  const w = deployed(), ship = extractor(w);
  attend(w, ship); S.capture(w, 0); progress(w, 949);
  for (const hull of w.ships) for (const m of hull.inventory) if (m.type === "capture") m.hp = 0;
  progress(w, 1); Public.adjudicate(w, S.COSTS);
  assert.equal(w.winner, "b"); assert.equal(S.observe(w, "a").outcome.reason, "skirmish-capture-hardware-destroyed");
});
test(`${engine}: loose pickup or an edge crossing cannot substitute for on-site securing`, () => {
  const w = deployed(), ship = extractor(w), slot = ship.inventory.find(m => m.type === "capture");
  Object.assign(w.relic, { kind: "carried", bodyId: null, moduleId: slot.id, carrierId: ship.id });
  S.capture(w, 0); assert.equal(w.phase, "planning");
  ship.x = S.RULES.outerRadius; ship.y = 0;
  S.capture(w, 0); Public.adjudicate(w, S.COSTS);
  assert.equal(w.winner, "b");
  assert.equal(S.observe(w, "a").outcome.reason, "skirmish-relic-denied");
});
test(`${engine}: secure-at-limit beats timeout, otherwise attacker denial wins without a materiel tiebreak`, () => {
  const w = deployed({ timeLimit: 950 }), ship = extractor(w);
  attend(w, ship); S.capture(w, 0); progress(w, 950);
  Public.adjudicate(w, S.COSTS); assert.equal(w.winner, "a");
  const denied = deployed(); denied.time = 1349;
  // Adjudication can name a future epoch before the global boundary moves.
  Public.adjudicate(denied, S.COSTS, 1350);
  assert.equal(denied.winner, "b"); assert.equal(denied.events.at(-1).time, 1350);
  assert.equal(S.observe(denied, "a").outcome.reason, "skirmish-time-limit");
  // G16 regression: post-finish combat receipts must not prune the terminal reason from the bounded log.
  for (let i = 0; i < 600; i++) S.record(denied, "combat-fire", { side: "a", shipId: "a-1", at: 1350 });
  for (const side of ["a", "b"]) {
    const observation = S.observe(denied, side);
    assert.equal(observation.outcome.reason, "skirmish-time-limit");
    const summary = Play.outcomeSummary(observation);
    assert.match(summary.explanation, /^Skirmish time limit reached at t=1350 s; decided by this scenario rule: The defender did not secure/);
  }
  const recovered = deployed();
  require("../end-conditions.js").recoverImpact(recovered, recovered.relic, "star", recovered.time);
  Public.adjudicate(recovered, S.COSTS); assert.equal(recovered.winner, null);
  assert.equal(recovered.relic.kind, "body"); assert.equal(recovered.relic.bodyId, "star");
});
test(`${engine}: real advancement completes an active capture, without edge flight`, async t => {
  const w = deployed({ excavationDone: 3600, engagementMargin: 0, attackerDistance: 6000 });
  const ship = extractor(w); attend(w, ship); S.capture(w, 0);
  const m = ship.inventory.find(m => m.type === "capture");
  m.captureState.extraction.coupling = 299;
  ship.extraction.coupling = 299;
  await S.advance(w, 60);
  if (w.phase === "planning") await S.advance(w, 60);
  assert.equal(w.phase, "complete"); assert.equal(w.winner, "a");
  assert.equal(S.observe(w, "a").outcome.reason, "skirmish-relic-secured");
  assert.ok(w.time <= 3);
});

test("C2 G4 moon-station nonconvergence reports the match-limited span and an explicit burn/brake recovery that converges", () => {
  const w = S.create(84127, 73, { scenario: "skirmish-v2", budget: 125 });
  require("./helpers/historical-gravity.cjs")(w);
  for (const side of ["a", "b"]) S.deploy(w, side, S.observe(w, side).plan);
  const ship = w.ships.find(s => s.side === "b" && s.inventory.length === 3 &&
    s.inventory.filter(m => m.type === "drive").length === 2 && s.inventory.some(m => m.type === "sensor"));
  const bodyId = w.skirmish.bodyId;
  w.time = 660;
  const pose = S.bodyPose(w.bodies, bodyId, w.time);
  Object.assign(ship, { layer: 0, x: pose.x, y: pose.y + 12000, vx: pose.vx, vy: pose.vy });
  for (const [i, other] of w.ships.filter(s => s !== ship).entries())
    Object.assign(other, { layer: 0, x: pose.x + (other.side === "a" ? -1 : 1) * (80000 + 1000 * i), y: pose.y, vx: pose.vx, vy: pose.vy });
  const station = { mode: "station", bodyId, offset: { x: 0, y: 1200 }, positionTolerance: 25, velocityTolerance: .2 };
  let issue;
  assert.throws(() => S.applyCommands(S.clone(w), "b", { groups: [{ shipIds: [ship.id], flight: station }] }), error =>
    !!(issue = error.issues?.find(i => i.code === "GUIDANCE_NOT_CONVERGED" && i.shipId === ship.id)));
  assert.match(issue.message, /within the 690 s forecast; it stopped at the simulated match limit t=1350\./);
  assert.doesNotMatch(issue.message, /86400/);
  assert.equal(issue.forecastHorizon, S.RULES.maxFlightHorizon);
  const { legs, estimatedSeconds, forecastSeconds, distanceKm, closest } = issue.explicitLegs;
  assert.equal(distanceKm, 10800); assert.equal(forecastSeconds, 690);
  assert.ok(closest.positionErrorKm > 1000 && estimatedSeconds < forecastSeconds);
  assert.deepEqual(legs.map(l => [l.mode, l.heading, l.power]), [["burn", -1.571, 1], ["burn", 1.571, 1]]);
  assert.match(issue.recovery, /^Target is 10800 km away .*burn heading -1\.571 rad power 1 for 121\.4 s, then burn heading 1\.571 rad power 1/);
  assert.match(issue.recovery, /not an ETA or proof/);
  // The suggested explicit pattern is a feasible own-forecast recovery, not merely advice text.
  const sequence = { mode: "sequence", legs: [...legs, { ...station, timeout: 600 }] };
  const preview = S.preview(S.clone(w), "b", { groups: [{ shipIds: [ship.id], flight: sequence }] }, { horizon: 600 });
  const path = preview.paths.find(p => p.id === ship.id), reached = path.transitions.find(t => t.index === 2);
  assert.ok(reached && reached.time < 1000, JSON.stringify(reached));
  assert.equal(path.rendezvous.safeRoute.arrivalAt, reached.time);
  assert.equal(path.rendezvous.velocityMatching.at, reached.time);
  assert.equal(path.rendezvous.assumptions.targetOrSiteSurvives, "assumed-not-guaranteed");
  assert.equal(issue.explicitLegs.frame, `body-relative:${bodyId}`);
  assert.deepEqual(issue.explicitLegs.phases, ["accelerate", "brake"]);
  assert.deepEqual(issue.explicitLegs.suggestedFlight, sequence);
  assert.doesNotThrow(() => S.applyCommands(S.clone(w), "b", { groups: [{ shipIds: [ship.id], flight: sequence }] }));
});
test("moving-waypoint preview separates activation restart, actual hull capture readiness and survival assumptions", () => {
  const w = deployed(), ship = extractor(w), bodyId = w.skirmish.bodyId, body = w.bodies.find(b => b.id === bodyId);
  w.time = 60;
  const pose = S.bodyPose(w.bodies, bodyId, w.time), capture = ship.inventory.find(m => m.type === "capture");
  Object.assign(ship, { layer: 0, x: pose.x + body.radius + 80, y: pose.y, vx: pose.vx, vy: pose.vy });
  const point = { x: ship.x - ship.vx * 60, y: ship.y - ship.vy * 60, vx: ship.vx, vy: ship.vy };
  S.applyCommands(w, ship.side, { groups: [{ shipIds: [ship.id], flight: { mode: "waypoint", point },
    moduleMissions: { [capture.id]: { mode: "capture", bodyId } } }] }, { assess: false });
  ship.flight.startedAt = 0;
  const preserved = S.preview(w, ship.side, { groups: [] }, { horizon: 5 }).paths.find(p => p.id === ship.id);
  const repeated = S.preview(w, ship.side, { groups: [{ shipIds: [ship.id], flight: { mode: "waypoint", point } }] },
    { horizon: 5 }).paths.find(p => p.id === ship.id);
  const resubmitted = S.preview(w, ship.side, { groups: [{ shipIds: [ship.id],
    flight: { mode: "waypoint", point: { ...point, x: point.x + 1 } } }] }, { horizon: 5 }).paths.find(p => p.id === ship.id);
  assert.equal(preserved.rendezvous.activation.at, 0);
  assert.deepEqual(repeated.rendezvous.activation, preserved.rendezvous.activation);
  assert.equal(resubmitted.rendezvous.activation.at, 60);
  assert.equal(resubmitted.rendezvous.activation.priorAt, 0);
  assert.deepEqual(resubmitted.rendezvous.activation.priorTargetNow, { x: ship.x, y: ship.y });
  assert.match(resubmitted.rendezvous.activation.warning, /restarts activation/);
  assert.equal(resubmitted.rendezvous.captureReadiness.at, 60, "actual hull starts in capture geometry even though the moving goal was reset");
  assert.equal(resubmitted.rendezvous.captureReadiness.final.bodyId, bodyId);
  assert.equal(resubmitted.rendezvous.captureReadiness.geometryOnly, true);
  assert.ok(resubmitted.rendezvous.work.remainingWorkSeconds > 0);
  const compact = Play.compactAgentPreview({ paths: [resubmitted] }).paths[0];
  assert.deepEqual(compact.rendezvous, resubmitted.rendezvous);
  assert.match(compact.rendezvous.assumptions.capture, /uncontested/);
  const captureRoute = S.preview(w, ship.side, { groups: [{ shipIds: [ship.id], flight: { mode: "capture", bodyId } }] },
    { horizon: 5 }).paths.find(p => p.id === ship.id).rendezvous;
  assert.equal(captureRoute.safeRoute.arrivalAt, 60, "capture route arrival excludes the later excavation/coupling work clock");
  assert.equal(captureRoute.velocityMatching.required, false);
  assert.ok(captureRoute.work.remainingWorkSeconds > 5);
});
test("bounded body rendezvous timeout includes a body-relative burn/brake suggestion, never an impossibility verdict", () => {
  const w = deployed(), ship = extractor(w), bodyId = w.skirmish.bodyId, pose = S.bodyPose(w.bodies, bodyId, 0);
  Object.assign(ship, { layer: 0, x: pose.x, y: pose.y + 12000, vx: pose.vx, vy: pose.vy });
  const command = { groups: [{ shipIds: [ship.id], flight: { mode: "sequence", legs: [
    { mode: "rendezvous", bodyId, altitude: 80, hold: undefined, timeout: 5 }] } }] };
  delete command.groups[0].flight.legs[0].hold;
  const preview = S.preview(w, ship.side, command, { horizon: 10 }), path = preview.paths.find(p => p.id === ship.id);
  assert.equal(path.failure.code, "GOAL_TIMEOUT");
  assert.equal(path.failure.explicitLegs.frame, `body-relative:${bodyId}`);
  assert.deepEqual(path.failure.explicitLegs.phases, ["accelerate", "brake"]);
  assert.match(path.failure.explicitLegs.finalVelocity, /insert circular velocity/);
  assert.ok(path.failure.explicitLegs.suggestedFlight.legs.at(-1).timeout >= 600, "recovery does not repeat the failed five-second search");
  assert.match(path.failure.scope, /not an exhaustive search/);
  assert.equal(path.rendezvous.safeRoute.status, "predicted-failure");
  assert.equal(path.rendezvous.safeRoute.arrivalAt, null);
});
