"use strict";
const test = require("node:test"), assert = require("node:assert/strict");
const P = require("../play-state.js"), G = require("../game-model.js"), Commands = require("../play-commands.js");
function observation() {
  return { phase: "planning", side: "a", turn: 8, time: 600, rules: { version: 21, outerRadius: 4000000 },
    bodies: [{ id: "site", layer: 0, x: 0, y: 0, vx: 0, vy: 0, radius: 100 }],
    publicRelicSites: [{ bodyId: "site" }], contacts: [], relic: { ownCargo: [] },
    commandLimits: { defaultDuration: 600 }, own: [{
      id: "a-1", alive: true, x: 1000, y: 0, vx: 0, vy: 0, layer: 0,
      flight: { mode: "coast" }, systems: G.defaultOrders(),
      captain: { program: require("../captain-model.js").standingOrders(), revision: 0 }, inventory: [
        { id: "drive", type: "drive", hp: 18, maxHp: 18 },
        { id: "capture", type: "capture", hp: 35, maxHp: 35, cargo: false },
        { id: "laser", type: "laser", hp: 35, maxHp: 35 },
        { id: "sensor", type: "sensor", hp: 35, maxHp: 35 },
        { id: "shield", type: "shield", hp: 35, maxHp: 35, shieldCharge: 100, shieldCapacity: 130 }
      ] }] };
}
const brief = o => P.decisionTurnBrief(P.commander(o));
const allWarnings = b => [b.decisionBrief.mustSee, ...b.decisionBrief.exceptions].filter(Boolean);
test("stale cue notices retain writer attribution without repeating across accepted turns", () => {
  const o = observation(), ship = o.own[0];
  ship.systems.sensor = { mode: "track", targetId: "pinned", active: true, width: .5 };
  ship.systemOwners = { sensor: { targetId: { kind: "commander", at: 400 } } };
  const contact = { ownerId: ship.id, kind: "track", layer: 0, x: 1200, y: 0, vx: 0, vy: 0,
    epoch: 400, measurementEpoch: 400, deliveredAt: 400, positionSigma: 2, velocitySigma: .1 };
  o.contacts.push({ ...contact, id: "pinned" });
  let baseline = null;
  const next = () => {
    const view = P.commander(o), current = P.updatePlanningMemory(P.semanticSnapshot(view), baseline);
    const result = () => allWarnings(P.decisionTurnBrief(view, { current, baseline })).find(w => w.code === "SENSOR_CUE_STALE");
    const warning = result();
    assert.deepEqual(result(), warning, "Polling the same boundary must not move the review baseline.");
    baseline = current;
    o.turn++; o.time++;
    return warning;
  };
  const first = next();
  assert.equal(first.cueStatus, "stale-pinned");
  assert.equal(first.effectiveWriter, "commander");
  assert.equal(next(), undefined, "A larger age alone is not a new warning.");
  o.contacts.push({ ...contact, id: "new-candidate", measurementEpoch: o.time - 1, deliveredAt: o.time });
  assert.equal(next().correctiveCall.patch.sensorCue.targetId, "new-candidate");
  assert.equal(next(), undefined, "The same candidate is not a new warning either.");
  o.contacts.pop();
  assert.equal(next(), undefined, "Losing the candidate doesn't make the old pinned cue new.");
  ship.systemOwners.sensor.targetId = { kind: "reflex", id: "range-the-shooter", at: o.time };
  assert.equal(next().effectiveWriter, "reflex:range-the-shooter");
  const cue = P.inspect(P.commander(o), { kind: "ship", id: ship.id, facet: "sensing" }).data.rows[0];
  assert.equal(cue.cueStatus, "stale-pinned");
  assert.equal(cue.effectiveWriter, "reflex:range-the-shooter");
  assert.equal(cue.owners.targetId.id, "range-the-shooter");
});
test("carrier race shows conditional outward time for live layer 0 carriers only", () => {
  const o = observation(), s = o.own[0];
  o.layers = [{ layer: 0, outerRadius: 5000 }];
  Object.assign(s, { x: 4000, y: 0, vx: 10, vy: 30, cargoCount: 1,
    flight: { mode: "sequence", legs: [{ mode: "escape" }, { mode: "coast" }] }, flightProgress: { index: 0, status: "running" } });
  o.own.push({ ...s, id: "inward", carryingRelic: true, cargoCount: 0, vx: -1, flight: { mode: "coast" } },
    { ...s, id: "dead", alive: false }, { ...s, id: "other-layer", layer: 1 }, { ...s, id: "empty", cargoCount: 0 });
  const cards = brief(o).decisionBrief.objective.carrierRace;
  assert.deepEqual(cards.map(({ note, ...card }) => card), [
    { shipId: s.id, radiusKm: 4000, outerRadiusKm: 5000, remainingToBoundaryKm: 1000, outwardSpeedKmS: 10,
      conditionalCrossingSeconds: 100, departureStatus: "escaping", escapeLegActive: true },
    { shipId: "inward", radiusKm: 4000, outerRadiusKm: 5000, remainingToBoundaryKm: 1000, outwardSpeedKmS: -1,
      conditionalCrossingSeconds: null, departureStatus: "no-qualifying-departure", escapeLegActive: false },
  ]);
  assert.match(cards[0].note, /Conditional.*outward radial speed/);
  const full = P.decisionSituation(P.commander(o));
  assert.deepEqual(full.decisionBrief.objective.carrierRace, cards);
  const summary = P.situationSummary(full);
  assert.deepEqual(summary.decisionBrief.objective.carrierRace[0], cards[0]);
  assert.ok(Buffer.byteLength(JSON.stringify(summary)) <= 4096);
});
test("new and revised mobile fits lead an empty-contact brief, with scoped comparison and direct paged inspection", () => {
  const o = observation(), mobile = o.relic.mobile = { tracks: [] };
  for (let i = 0; i < 12; i++) mobile.tracks.push({ id: `cargo-${i}`, fix: {
    kind: "mobile", epoch: 580 - i, x: 2300, y: 0, vx: 12, vy: 0, positionSigma: 70, velocitySigma: .5 } });
  const baseline = P.semanticSnapshot(P.commander(o));
  o.turn++; o.time += 60;
  mobile.tracks[9].fix.vx = -1;
  mobile.tracks.push({ id: "cargo-new", fix: { ...mobile.tracks[0].fix, epoch: 575 } });
  const v = P.commander(o), context = { baseline }, turn = P.decisionTurnBrief(v, context);
  const cargo = turn.decisionBrief.mobileCargo;
  assert.deepEqual(cargo.tracks.map(t => [t.id, t.change, t.conditionalCV.trend]),
    [["cargo-new", "new", "outward"], ["cargo-9", "changed", "inward"]]);
  assert.equal(cargo.omitted, 11);
  const situation = P.decisionSituation(v, context), summary = P.situationSummary(situation);
  assert.equal(situation.contacts.total, 0);
  assert.deepEqual(situation.mobileCargo, cargo);
  assert.deepEqual(P.situationBoard(v, context).mobileCargo, cargo);
  assert.equal(summary.mobileCargo.tracks[0].id, "cargo-new");
  assert.ok(Buffer.byteLength(JSON.stringify(summary)) <= 4096);
  assert.ok(Buffer.byteLength(JSON.stringify(cargo)) < 900);
  const delta = situation.changes.digest.changes.find(r => r.id === "cargo-9");
  assert.deepEqual([delta.before.vx, delta.after.vx], [12, -1]);
  assert.equal(P.inspect(v, delta.inspect, context).data.tracks[0].change, "changed");
  const index = P.inspect(v, cargo.inspect, context);
  assert.equal(index.data.tracks.length, 3);
  assert.equal(P.inspect(v, index.next, context).data.tracks[0].id, "cargo-1");
  const direct = P.inspect(v, { ...cargo.inspect, id: "cargo-11" }, context);
  assert.equal(direct.data.tracks[0].change, "unchanged");
  const partial = { ...baseline, omitted: { evidence: 1 } };
  assert.equal(P.cargoIntelligence(v, { id: "cargo-new", baseline: partial }).tracks[0].change, "unknown");
  assert.equal(P.cargoIntelligence(v, { baseline, scopeId: "elsewhere" }).tracks[0].change, "unknown");
});
test("fresh channel bearings and relays never freshen or identify a stale fit, even near an own carrier", () => {
  const o = observation(), fix = { kind: "mobile", epoch: 300, x: -100, y: 0, vx: 1, vy: 0,
    positionSigma: 20, velocitySigma: .5, deliveredAt: 600, cargoOrigin: "hidden-origin" };
  o.relic.mobile = { lastReceivedAt: 589, tracks: [{ id: "cargo-local", lastReceivedAt: 599, fix }],
    bearings: [{ observerId: "a-1", receivedAt: 590, deliveredAt: 600, sourceId: "hidden-source" },
      { observerId: "a-2", receivedAt: 598, anchored: true }, { receivedAt: 610 }] };
  o.relic.ownCargo = [{ shipId: "a-1", x: 200, y: 0, epoch: 600 }];
  const result = P.cargoIntelligence(o), [track] = result.tracks;
  assert.deepEqual([result.rawEpoch, result.rawAgeSeconds, track.fitEpoch, track.fitAgeSeconds, track.rawLeadSeconds],
    [590, 10, 300, 300, 290]);
  assert.equal(track.stale, true);
  assert.equal(track.projectedSigmaKm, 170);
  assert.equal(track.cv.x, 200);
  assert.equal(track.cv.radialKmS, 1);
  assert.match(track.reason, /one identified observer.*unknown/);
  assert.doesNotMatch(JSON.stringify([result, brief(o)]), /hidden-origin|hidden-source/);
  const moved = structuredClone(o);
  moved.relic.ownCargo[0].x = 1000000;
  moved.relic.mobile.tracks[0].fix.cargoOrigin = "another";
  moved.relic.mobile.bearings[0].sourceId = "another";
  moved.relic.mobile.tracks[0].bearings = [{ receivedAt: 300 }];
  moved.relic.operations = [{ receivedAt: 290, bodyId: "site" }];
  assert.deepEqual(P.cargoIntelligence(moved), result);
  assert.equal(P.siteObjectiveGone(P.commander(moved), "site"), null);
  moved.relic.mobile.tracks[0].settlement = { confirmedAt: 510, bodyId: "hidden" };
  const settled = P.cargoIntelligence(moved).tracks[0];
  assert.equal(settled.cv, null); assert.match(settled.reason, /historical/);
});
test("captains see only their own delivered mobile channel and never acquire a commander fit from ambiguous rays", () => {
  const o = observation();
  o.relic.mobile = { tracks: [{ id: "fleet-track", fix: { kind: "mobile", epoch: 540 } }] };
  const captain = P.captain({ ...o, own: o.own[0], intelligence: { survey: { mobile: {
    bearings: [{ receivedAt: 590 }], identification: { status: "need-unambiguous-association" } } } } });
  const cargo = P.situation(captain).mobileCargo;
  assert.match(cargo.reason, /No unambiguous/);
  assert.equal(cargo.total, 0);
  assert.deepEqual(P.inspect(captain, cargo.inspect).data.tracks, []);
  assert.throws(() => P.inspect(captain, { ...cargo.inspect, id: "fleet-track" }), { code: "INVALID_COMMAND" });
  assert.doesNotMatch(JSON.stringify(P.briefing(captain)), /fleet-track/);
});
test("phase-constrained orbit warns only near target altitude with excessive body-relative velocity mismatch", () => {
  const o = observation(), s = o.own[0];
  Object.assign(o.bodies[0], { x: 900, y: 0, vx: 20, vy: 10, mu: 400 });
  Object.assign(s, { x: 1125, vx: 23, vy: 10 + Math.sqrt(2),
    flight: { mode: "sequence", legs: [{ mode: "coast", duration: 100 },
      { mode: "orbit", bodyId: "site", altitude: 100, arrivalAngle: 0, timeout: 800 }] },
    flightProgress: { index: 0, startedAt: 550, status: "running" } });
  const leg = s.flight.legs[1];
  const warning = () => allWarnings(brief(o)).find(w => w.code === "ORBIT_PHASE_THRASHING");
  assert.equal(warning(), undefined, "a queued orbit does not compare the current velocity to its future target");
  s.flightProgress.index = 1;
  assert.equal(warning().blocking, false);
  assert.equal(warning().altitudeErrorKm, 25);
  assert.equal(warning().velocityMismatchKmS, 3);
  assert.match(warning().recovery, /orbit without arrivalAngle/);
  s.x++;
  assert.equal(warning(), undefined);
  s.x--; s.vx = 22;
  assert.equal(warning(), undefined, "a 2 km/s mismatch does not trip the warning");
  s.vx = 20; s.vy = 7;
  assert.ok(warning(), "a tangential mismatch also trips the warning");
  s.flightProgress.status = "complete";
  assert.equal(warning(), undefined);
  s.flightProgress.status = "running"; leg.hold = "station";
  assert.equal(warning(), undefined);
  delete leg.hold; delete leg.arrivalAngle;
  assert.equal(warning(), undefined);
});
test("latest window collapses captain amendments into one ownership and reset summary", () => {
  const o = observation(), s = o.own[0], S = require("../system-model.js"), Orders = require("../captain-orders.js");
  s.captain.program = Orders.compile({ preset: "hold-site" }, s);
  s.officerRouting = { available: { choice: true, conversation: true }, mode: "deterministic", modelEnabled: true };
  s.flightOwner = { kind: "preset", id: "evade" };
  const w = { time: 600, events: [], turnReport: { sides: Object.fromEntries(["a", "b"].map(side =>
    [side, { counts: {}, ships: {}, notices: [], omittedNotices: 0 }])) } };
  const record = (at, activity) => S.record(w, "captain-decision", { side: "a", shipId: s.id, at, status: "decided", activity });
  record(550, { source: "response:shield-low", id: "evade", trigger: { shield: .08, below: .1 },
    applied: "flight:burn", replacedOrder: "flight:orbit", flightChanged: true, resumeStatus: "held-by-captain" });
  for (let i = 0; i < 80; i++)
    record(551 + i / 2, { source: "response:incoming-beams", id: "cover", applied: "systems:shield→steady", replacedOrder: "shield:auto" });
  o.turnReport = { startTime: 540, endTime: 600, ...w.turnReport.sides.a };
  assert.equal(w.turnReport.sides.b.captainActivity, undefined);
  assert.equal(o.turnReport.captainActivity[s.id].entries.length, 8);
  const expected = { at: 550, trigger: { event: "shield-low", ruleId: "evade", value: .08, threshold: .1 },
    action: "flight:burn", replacedOrder: "flight:orbit", flightOwner: "captain:evade", resumeStatus: "held-by-captain", count: 81 };
  assert.deepEqual(brief(o).decisionBrief.interventions.rows, [{ shipId: s.id, ...expected }]);
  const view = P.commander(o), officers = P.inspect(view, { kind: "officers", id: s.id, facet: "summary" }).data;
  assert.deepEqual(officers.lastIntervention, expected);
  assert.equal(officers.policyCard.summary, "Standing (MD-1 + Luna)");
  assert.match(officers.policyCard.triggers, /incoming-beams/);
  assert.match(officers.policyCard.actions, /shield/);
  assert.match(officers.policyCard.authority, /no flight/);
  assert.match(officers.policyCard.reset, /restore/);
  const [effective] = P.inspect(view, { kind: "officers", id: s.id, facet: "effective-orders" }).data;
  assert.deepEqual(effective.lastIntervention, expected);
  assert.deepEqual(effective.policyCard, officers.policyCard);
  record(598, { source: "return", applied: "flight:orbit", replacedOrder: "flight:burn", flightChanged: true, resumeStatus: "resumed" });
  s.flightOwner = { kind: "commander" };
  assert.deepEqual(brief(o).decisionBrief.interventions.rows, [{ shipId: s.id, ...expected,
    flightOwner: "commander", resumeStatus: "resumed", count: 82 }]);
  o.turnReport = null;
  assert.equal(brief(o).decisionBrief.interventions, undefined);
});
function pages(view, args, context = {}) {
  let page = P.inspect(view, args, context), rows = [];
  for (;;) {
    rows.push(...page.data);
    if (!page.next) return rows;
    page = P.inspect(view, page.next, context);
  }
}
test("decision brief leads with loaded departure, keeps current exceptions and separates history", () => {
  const o = observation(), s = o.own[0];
  s.inventory[1].cargo = true; o.relic.ownCargo.push({ moduleId: "capture", cargoId: "own-cargo" });
  s.inventory[0].hp = 8; s.flight = { mode: "capture", bodyId: "site" };
  s.flightProgress = { status: "failed", failure: { reason: "timeout", time: 500 } };
  o.saved = false; o.transitionFailure = { code: "SAVE_FAILED", recovery: "Repair storage." };
  o.planningClock = { remainingSeconds: 45, incrementSeconds: 90, state: "running" };
  const b = brief(o), warnings = allWarnings(b);
  assert.equal(warnings[0].code, "LOW_PLANNING_CLOCK");
  assert.deepEqual(warnings.find(w => w.code === "CARGO_DEPARTURE_REVIEW").shipIds, ["a-1"]);
  for (const code of ["OWN_DAMAGED_HARDWARE", "OWN_ORDERS_NEED_REVIEW", "SAVE_FAILED"])
    assert.ok(warnings.some(w => w.code === code), code);
  assert.ok(warnings.every(w => w.inspect?.kind || w.correctiveCall?.tool));
  assert.equal(b.decisionBrief.commitment.clock.remainingSeconds, 45);
  assert.equal(b.decisionBrief.tasks.rows[0][b.decisionBrief.tasks.columns.indexOf("cargo")], 1);
  assert.equal(b.history.inspect.kind, "events");
  const acquisition = warnings.findIndex(w => /ACQUISITION|EXCAVATION/.test(w.code));
  if (acquisition !== -1) assert.ok(acquisition > 0);
});
test("loaded outbound layer-zero coast after a burn counts as a task", () => {
  const o = observation(), s = o.own[0];
  Object.assign(o.bodies[0], { mu: 2500000 });
  o.relic.ownCargo.push({ moduleId: "capture", cargoId: "own-cargo" });
  Object.assign(s, { x: 1000000, vx: 600, flight: { mode: "burn", startedAt: 0, duration: 500, power: 1 } });
  for (const [flight, progress] of [[s.flight, undefined], [{ mode: "coast" }, undefined],
    [{ mode: "sequence", legs: [s.flight, { mode: "coast" }] }, { status: "running", index: 1 }],
    [{ mode: "sequence", legs: [s.flight] }, { status: "complete", index: 1 }]]) {
    Object.assign(s, { flight, flightProgress: progress });
    const view = P.commander(o), board = P.decisionSituation(view).decisionBrief;
    assert.ok(![board.mustSee, ...(board.alsoMustSee || [])].some(w =>
      ["CARGO_DEPARTURE_REVIEW", "OWN_HULLS_WITHOUT_TASK"].includes(w?.code)));
    const tasks = brief(o).decisionBrief.tasks;
    assert.equal(tasks.rows[0][tasks.columns.indexOf("task")], "active-mission");
    assert.deepEqual(Commands.orderCoverage(o.own, { continue: [s.id] }, o.time, [], view).idleContinued, []);
  }
});
test("loaded burn through timed coast tails retains the objective route at the leg boundary", () => {
  const o = observation(), s = o.own[0];
  o.bodies[0].mu = 2500000;
  o.relic.ownCargo.push({ moduleId: "capture", bodyId: "site" });
  Object.assign(s, { x: 1000000, vx: 600, flight: { mode: "sequence", legs: [
    { mode: "burn", heading: 0, power: 1, duration: 600 }, { mode: "coast", duration: 300 },
    { mode: "coast", duration: 900 }] } });
  let baseline;
  for (const [time, index, startedAt, expected] of [[500, 0, 0, "outward-burn"], [600, 0, 0, "coast-crossing-forecast"],
    [700, 1, 600, "coast-crossing-forecast"], [1000, 2, 900, "coast-crossing-forecast"]]) {
    o.time = time;
    s.flightProgress = { status: "running", index, startedAt };
    const view = P.commander(o), current = P.semanticSnapshot(view), b = P.decisionTurnBrief(view, { current, baseline });
    assert.equal(b.decisionBrief.objective.carrierRace[0].departureStatus, expected);
    assert.ok(!allWarnings(b).some(w => w.code === "CARGO_DEPARTURE_REVIEW" ||
      w.changes?.some(c => c.change === "last objective route lost")));
    const site = P.inspect(view, { kind: "board", id: "site", facet: "full" }).data;
    assert.equal(site.ownCargo[0].escapeStatus, time < 600 ? "outward-burn" : "outward-coast");
    assert.equal(site.ownCargo[0].escapeCrossingAt, null, "a standing route is not a draft crossing");
    baseline = current; o.turn++;
  }
});
test("outbound unverified and missing departure remain distinct despite conditional extraction times", () => {
  const o = observation(), s = o.own[0];
  o.objectives = { target: 2, total: 3, score: { a: 0, b: 0 } };
  o.bodies[0].mu = 2500000;
  s.inventory[1].cargo = true;
  Object.assign(s, { x: 1000000, vx: .5, acceleration: .66, flight: { mode: "sequence", legs: [
    { mode: "burn", heading: 0, power: 1, duration: 600 }, { mode: "coast", duration: 300 }] },
    flightProgress: { status: "running", index: 1, startedAt: 500 } });
  const orbit = structuredClone(s);
  Object.assign(orbit, { id: "orbit", flight: { mode: "orbit", bodyId: "site" }, flightProgress: undefined });
  orbit.inventory[1].id = "other-capture";
  o.own.push(orbit);
  const b = brief(o), warning = allWarnings(b).find(w => w.code === "CARGO_DEPARTURE_REVIEW");
  assert.deepEqual(warning.shipIds, [s.id, orbit.id]);
  assert.deepEqual(warning.outboundUnverifiedShipIds, [s.id]);
  assert.match(warning.message, /outbound, crossing unverified/);
  assert.match(b.decisionBrief.objectiveClock.line, /conditional radial departure, not an order or forecast/);
  const race = b.decisionBrief.objective.carrierRace;
  assert.ok(race.every(r => r.conditionalCrossingSeconds > 0));
  assert.deepEqual(race.map(r => r.departureStatus), ["outbound-crossing-unverified", "no-qualifying-departure"]);
});
test("loaded waypoint departure is a conditional order, not a crossing, on both the brief and site board", () => {
  const o = observation(), ship = o.own[0];
  o.layers = [{ layer: 0, outerRadius: 50000 }];
  o.relic.ownCargo.push({ moduleId: "capture", bodyId: "site" });
  const point = { x: 51000, y: 0, vx: 0, vy: 0 };
  const waypoint = { mode: "waypoint", point }, prefix = { mode: "coast", duration: 300 };
  const sequence = (...legs) => ({ mode: "sequence", legs });
  const progress = { index: 0, status: "running", startedAt: 500 };
  const check = (flight, flightProgress, expected) => {
    Object.assign(ship, { x: 20000, vx: 50, flight, flightProgress });
    const b = brief(o), [race] = b.decisionBrief.objective.carrierRace;
    assert.equal(race.departureStatus, expected);
    assert.equal(race.escapeLegActive, false);
    assert.equal(race.conditionalCrossingSeconds, 600);
    assert.ok(!allWarnings(b).some(w => w.code === "CARGO_DEPARTURE_REVIEW"));
    const [cargo] = P.inspect(P.commander(o), { kind: "board", id: "site", facet: "full" }).data.ownCargo;
    assert.equal(cargo.escapeStatus, expected);
    assert.equal(cargo.escapeCrossingAt, null);
  };
  check(waypoint, undefined, "outward-waypoint");
  check(sequence(prefix, { ...waypoint, timeout: 1000 }), progress, "queued-outward-waypoint");
  check(sequence(prefix, { ...waypoint, point: { ...point, x: 49000, vx: 20 }, timeout: 1000 }),
    { ...progress, index: 1 }, "outward-waypoint");
  for (const patch of [
    { flight: { ...waypoint, point: { ...point, x: 50000 } } },
    { flight: { ...waypoint, point: { ...point, x: -51000 } } },
    { flight: { ...waypoint, point: { ...point, vx: -50 } } },
    { flight: sequence({ mode: "coast" }, waypoint), vx: 0 },
    { flight: sequence({ ...waypoint, timeout: 1000 }, { mode: "orbit", bodyId: "site" }) },
    { flight: sequence({ ...waypoint, timeout: 120 }) },
    { flightProgress: { ...progress, status: "stalled" } },
    { flightProgress: { ...progress, status: "failed" }, vx: 0 },
    { vx: -10 }, { layer: 1 },
  ]) {
    Object.assign(ship, { flight: sequence({ ...waypoint, timeout: 1000 }), flightProgress: progress, layer: 0, vx: 50 }, patch);
    assert.ok(allWarnings(brief(o)).some(w => w.code === "CARGO_DEPARTURE_REVIEW"), JSON.stringify(patch));
  }
  ship.inventory[0].hp = 0;
  Object.assign(ship, { layer: 0, flight: waypoint, flightProgress: undefined });
  assert.ok(allWarnings(brief(o)).some(w => w.code === "CARGO_DEPARTURE_REVIEW"));
});
test("loaded outbound burns suppress departure review only while executing a departure route", () => {
  const o = observation(), s = o.own[0];
  s.inventory[1].cargo = true;
  Object.assign(s, { x: 2285000, vx: 600 });
  const burn = { mode: "burn", heading: 0, power: 1, duration: 7200 };
  const sequence = (...remaining) => ({ mode: "sequence", legs: [{ mode: "capture", bodyId: "site" }, burn, ...remaining] });
  const running = { status: "running", index: 1, startedAt: 500 };
  const warns = () => allWarnings(brief(o)).some(w => w.code === "CARGO_DEPARTURE_REVIEW");

  s.flight = { ...burn, startedAt: 500 };
  assert.equal(warns(), false, "standalone burn");
  Object.assign(s, { flight: sequence(burn, { mode: "coast" }), flightProgress: running });
  assert.equal(warns(), false, "active burn with only outbound burns and coasts ahead");
  s.flight = sequence({ mode: "escape", heading: 0 });
  assert.equal(warns(), false, "active outbound burn followed by escape");
  for (const [reason, patch] of [
    ["future orbit", { flight: sequence({ mode: "orbit", bodyId: "site" }) }],
    ["future inward burn", { flight: sequence({ ...burn, heading: Math.PI }) }],
    ["expired leg", { flightProgress: { ...running, startedAt: o.time - burn.duration } }],
    ["not yet started", { flightProgress: { ...running, startedAt: o.time + 1 } }],
    ["failed sequence", { flightProgress: { ...running, status: "failed" }, vx: 0 }],
    ["inward velocity", { vx: -1 }],
    ["inward thrust", { flight: { ...burn, heading: Math.PI, startedAt: 500 }, flightProgress: undefined }],
    ["tangential thrust", { flight: { ...burn, heading: Math.PI / 2, startedAt: 500 }, flightProgress: undefined }],
    ["zero power", { flight: { mode: "sequence", legs: [{ mode: "coast", duration: 500 }, { ...burn, power: 0 }] } }],
    ["layer one", { layer: 1 }],
    ["layer two", { layer: 2 }],
  ]) {
    Object.assign(s, { flight: sequence(), flightProgress: running, vx: 600, layer: 0 }, patch);
    assert.equal(warns(), true, reason);
  }
});
test("loaded departure reviews follow a bounded remaining sequence without treating queued escape as active", () => {
  const o = observation(), s = o.own[0];
  s.inventory[1].cargo = true;
  const burn = { mode: "burn", heading: 2.95, duration: 185, power: 1 }, escape = { mode: "escape", heading: -.91 };
  const timed = { mode: "coast", duration: 185 }, gated = { mode: "orbit", bodyId: "site", timeout: 300 };
  const past = { mode: "coast", duration: 5 };
  const progress = { index: 1, startedAt: 550, status: "running" };
  const check = (legs, patch, departure, queued) => {
    Object.assign(s, { x: Math.sin(2.95) * 1000, y: -Math.cos(2.95) * 1000, vx: 0, vy: 0,
      flight: { mode: "sequence", startedAt: 545, legs: [past, ...legs] }, flightProgress: progress }, patch);
    const b = brief(o), [race] = b.decisionBrief.objective.carrierRace;
    assert.equal(allWarnings(b).some(w => w.code === "CARGO_DEPARTURE_REVIEW"), !departure);
    assert.equal(race.escapeLegQueued === true, queued);
    assert.equal(race.escapeLegActive, false);
  };
  check([burn, escape], {}, true, true);
  check([timed, gated, escape], {}, true, true);
  check([timed, { ...burn, heading: Math.atan2(-Math.cos(2.95), Math.sin(2.95)) }], {}, true, false);
  check([{ mode: "coast" }], {}, false, false);
  check([{ mode: "coast" }, escape], {}, false, false);
  check([{ ...burn, heading: -Math.PI / 2 }], {}, false, false);
  check([gated, escape], { flightProgress: { ...progress, startedAt: 299 } }, false, false);
  check([gated, escape], { flightProgress: { ...progress, status: "stalled" } }, false, false);
  check([gated, escape], { flightProgress: { ...progress, status: "failed" } }, false, false);
  s.inventory[0].hp = 0;
  check([burn, escape], {}, false, false);
  check([timed, escape], {}, false, false);
});
test("idle review distinguishes a timed coast from an indefinite coast with an unreachable queued order", () => {
  const o = observation(), s = o.own[0];
  const legs = [{ mode: "coast", duration: 120 }, { mode: "escape", heading: 0 }];
  Object.assign(s, { flight: { mode: "sequence", legs }, flightProgress: { index: 0, startedAt: 550, status: "running" } });
  const idle = () => allWarnings(brief(o)).some(w => w.code === "OWN_HULLS_WITHOUT_TASK");
  assert.equal(idle(), false);
  delete legs[0].duration;
  assert.equal(idle(), true);
});
test("loaded inward, orbiting, bound, obstructed and deep-layer hulls still need departure review", () => {
  const o = observation(), s = o.own[0];
  Object.assign(o.bodies[0], { mu: 2500000 });
  s.inventory[1].cargo = true;
  const warn = () => allWarnings(brief(o)).some(w => w.code === "CARGO_DEPARTURE_REVIEW");
  for (const [reason, patch] of [
    ["orbiting", { flight: { mode: "orbit", bodyId: "site" } }],
    ["tangential", { vx: 0, vy: 600 }],
    ["inward", { vx: -600 }],
    ["bound", { vx: .5 }],
    ["layer one", { layer: 1 }],
    ["layer two", { layer: 2 }],
    ["pending turn", { flight: { mode: "sequence", legs: [{ mode: "coast", duration: 1200 }, { mode: "orbit", bodyId: "site" }] } }],
  ]) {
    Object.assign(s, { flight: { mode: "coast" }, layer: 0, x: 1000000, y: 0, vx: 600, vy: 0 }, patch);
    assert.equal(warn(), true, reason);
  }
  Object.assign(s, { flight: { mode: "coast" } });
  const t = 500, orbitRadius = s.x + s.vx * t, period = 2 * Math.PI * orbitRadius / 30;
  o.bodies.push({ id: "interposer", parentId: "site", radius: 1000, mu: 0,
    orbitRadius, period, direction: 1, phase: -2 * Math.PI * (o.time + t) / period });
  assert.equal(warn(), true, "an orbiting public body enters the ballistic lane before the boundary");
  s.flight = { mode: "escape", heading: 0 };
  assert.equal(warn(), false, "authored escape remains an active departure");
});
test("damage brief identifies surviving warhead hulls that lost all their own drives", () => {
  const o = observation(), template = o.own[0];
  const drive = (id, hp, extra) => ({ id, type: "drive", hp, maxHp: 18, ...extra });
  const warhead = (id, hp, extra) => ({ id, type: "warhead", hp, maxHp: 10, ...extra });
  const hull = (id, inventory, extra) => ({ ...template, id: `a-${id}`, inventory, ...extra });
  o.own = [
    hull(1, [drive("d1", 0), drive("d1-spare", 8), warhead("w1", 10)]),
    hull(4, [drive("d4", 0, { burnedOutAt: 400 }), warhead("w4", 8)], { flightProgress: { status: "failed" } }),
    hull(2, [drive("d2", 0), warhead("w2", 10), drive("stowed-d2", 18, { payloadId: "stowed" })],
      { flightProgress: { status: "running" }, vx: 60 }),
    hull(3, [warhead("w3", 9)]),
    hull(5, [drive("d5", 0), warhead("w5", 0)], { alive: false, flightProgress: { status: "failed" } }),
    hull(6, [drive("d6", 0), warhead("stowed-w6", 10, { payloadId: "stowed" })]),
    hull(7, [drive("stowed-d7", 0, { payloadId: "stowed" }), warhead("w7", 10)]),
  ];
  const view = P.commander(o), b = P.decisionTurnBrief(view), warnings = allWarnings(b);
  const damage = warnings.find(w => w.code === "OWN_DAMAGED_HARDWARE");
  assert.deepEqual(damage.shipIds, ["a-1", "a-4", "a-2", "a-3", "a-6", "a-7"]);
  assert.deepEqual(damage.newPoweredStrikeUnavailable, { shipIds: ["a-2", "a-4"], omittedHulls: 0 });
  assert.match(damage.message, /live warheads.*cannot take a new powered strike: all drives lost/);
  assert.deepEqual(damage.inspect, { tool: "inspect", kind: "ship", id: "a-2", facet: "resources" });
  const { tool, ...inspect } = damage.inspect;
  assert.equal(P.inspect(view, inspect).data.newPoweredStrikeUnavailable, "all-drives-lost");
  assert.equal(P.inspect(view, { ...inspect, id: "a-1" }).data.newPoweredStrikeUnavailable, undefined);
  assert.deepEqual(warnings.find(w => w.code === "OWN_ORDERS_NEED_REVIEW").shipIds, ["a-4"]);
  const tasks = b.decisionBrief.tasks;
  assert.equal(tasks.rows.find(row => row[0] === "a-2")[tasks.columns.indexOf("status")], "running");
});
test("hardware warnings distinguish new damage from quiet turns with unchanged wrecks", () => {
  const o = observation(), [ship] = o.own;
  const [drive, , laser] = ship.inventory;
  laser.hp = 0;
  const old = { ...structuredClone(ship), id: "a-old", inventory: [{ ...laser, id: "old-laser" }] };
  o.own.push(old);
  const damage = () => allWarnings(brief(o)).find(w => w.code === "OWN_DAMAGED_HARDWARE");
  assert.deepEqual(damage().shipIds, [ship.id, old.id], "retain warnings without a prior baseline");
  o.turnReport = { startTime: 540, endTime: 600,
    hardwareLoss: [{ shipIdAtStart: ship.id, moduleId: laser.id, before: laser.maxHp, after: 0, hpLost: laser.maxHp }] };
  assert.deepEqual(damage().shipIds, [ship.id]);
  o.time = 660;
  o.turnReport = { startTime: 600, endTime: 660, hardwareLoss: [] };
  assert.equal(damage(), undefined);
  Object.assign(drive, { hp: 0, burnedOutAt: 635 });
  assert.deepEqual(damage().shipIds, [ship.id], "a new burnout is actionable even when no loss row is available");
  o.time = 720;
  o.turnReport = { startTime: 660, endTime: 720, hardwareLoss: [] };
  assert.equal(damage(), undefined);
  ship.inventory.push({ id: "warhead", type: "warhead", hp: 10, maxHp: 10 });
  assert.deepEqual(damage().newPoweredStrikeUnavailable, { shipIds: [ship.id], omittedHulls: 0 });
});
test("drive-loss selection stays bounded for a full strike wing and omitted hulls remain inspectable", () => {
  const o = observation(), n = Commands.missileStrikeRequest.properties.shipIds.maxItems;
  const ids = Array.from({ length: n }, (_, i) => `a-${String(i + 1).padStart(2, "0")}`);
  o.own = [...ids].reverse().map(id => ({ ...o.own[0], id, inventory: [
    { id: `${id}-drive`, type: "drive", hp: 0, maxHp: 18 },
    { id: `${id}-payload`, type: "warhead", hp: 10, maxHp: 10 },
  ] }));
  const view = P.commander(o), damage = allWarnings(P.decisionTurnBrief(view)).find(w => w.code === "OWN_DAMAGED_HARDWARE");
  assert.deepEqual(damage.newPoweredStrikeUnavailable, { shipIds: ids.slice(0, 4), omittedHulls: n - 4 });
  assert.ok(Buffer.byteLength(JSON.stringify(damage)) < 512);
  const omitted = damage.shipIds.find(id => !damage.newPoweredStrikeUnavailable.shipIds.includes(id));
  const { tool, ...inspect } = damage.inspect;
  assert.equal(P.inspect(view, { ...inspect, id: omitted }).data.newPoweredStrikeUnavailable, "all-drives-lost");
});
test("quiet continuation distinguishes completed routes, unassigned hulls and deliberate reserves", () => {
  const o = observation();
  o.own.push({ ...structuredClone(o.own[0]), id: "a-2", captain: {
    commanderHold: { since: 500, sinceTurn: 7, at: 500, purpose: "Guard gateway", statedAt: 500, reviewAt: 900 } } });
  o.own[0].flight = { mode: "sequence", legs: [{ mode: "burn", duration: 10, x: 1, y: 0 }] };
  o.own[0].flightProgress = { status: "complete", index: 1 };
  const b = brief(o);
  const task = (id, field) => b.decisionBrief.tasks.rows.find(row => row[0] === id)[b.decisionBrief.tasks.columns.indexOf(field)];
  assert.equal(task("a-1", "status"), "complete-coasting");
  assert.equal(task("a-1", "task"), "idle-no-task");
  assert.equal(task("a-2", "task"), "deliberate-reserve");
  assert.equal(task("a-2", "reserve").purpose, "Guard gateway");
});
test("reserve display ignores older holds after retasking and never calls a carrier or working extractor a reserve", () => {
  const o = observation(), [ship] = o.own;
  ship.captain = { commanderHold: { since: 500, sinceTurn: 7, at: 500, purpose: "Guard gateway", statedAt: 500, reviewAt: 540 } };
  const reserve = () => {
    const tasks = brief(o).decisionBrief.tasks;
    return tasks.rows.find(row => row[0] === ship.id)[tasks.columns.indexOf("reserve")];
  };
  ship.flight = { mode: "station", startedAt: 450 };
  assert.equal(reserve().purpose, "Guard gateway", "a deliberate hold of the current support flight still applies");
  ship.flight.startedAt = 550;
  assert.equal(reserve(), null);
  ship.flight.startedAt = 450;
  ship.carryingRelic = true;
  assert.equal(reserve(), null);
  ship.carryingRelic = false;
  ship.flight.mode = "capture";
  assert.equal(reserve(), null);
});
test("late delivered threats retain measurement age, uncertainty and receiver provenance; hidden truth cannot change projections", () => {
  const o = observation();
  o.contacts = [{ id: "local", kind: "track", ownerId: "a-1", observationId: "original",
    x: 1500, y: 0, vx: -1, vy: 0, layer: 0, epoch: 550, measurementEpoch: 550, deliveredAt: 600,
    positionSigma: 120, velocitySigma: .1, probability: .9 }];
  const v = P.commander(o), b = brief(o), rows = pages(v, { kind: "ship", id: "a-1", facet: "defense" });
  const evidence = rows.find(r => r.record === "delivered-evidence");
  assert.equal(evidence.ageSeconds, 50); assert.equal(evidence.deliveredAt, 600);
  assert.equal(evidence.positionSigma, 120); assert.equal(evidence.receiverId, "a-1");
  o.enemy = [{ id: "hidden", x: 1000, hp: 0 }]; o.hiddenSiteOccupancy = { site: true };
  assert.deepEqual(brief(o), b);
  assert.deepEqual(pages(P.commander(o), { kind: "ship", id: "a-1", facet: "defense" }), rows);
  assert.deepEqual(pages(P.commander(o), { kind: "ship", id: "a-1", facet: "departure" }),
    pages(v, { kind: "ship", id: "a-1", facet: "departure" }));
  o.contacts[0].measurementEpoch = 600;
  assert.notDeepEqual(brief(o), b, "delivered evidence changes the brief");
});
test("kind-specific discovery and rejected facets provide concrete supported recovery", () => {
  const view = P.commander(observation());
  const registry = P.inspect(view, { kind: "rules", facet: "facets" }).data;
  assert.deepEqual(registry, P.kindFacets);
  for (const [kind, facets] of Object.entries(registry)) {
    for (const facet of facets) {
      try { P.inspect(view, { kind, facet }); }
      catch (error) {
        assert.equal(error.code, "INVALID_COMMAND", `${kind}/${facet} must return data or structured argument recovery`);
        assert.ok(!error.issues?.some(i => i.path === "facet"), `${kind}/${facet} is registered, not a facet rejection`);
      }
    }
    assert.throws(() => P.inspect(view, { kind, facet: "not-a-facet" }), error => {
      assert.deepEqual(error.issues[0].validFacets, facets);
      assert.equal(error.issues[0].correctiveCall.kind, kind);
      assert.ok(facets.includes(error.issues[0].correctiveCall.facet));
      return true;
    });
  }
  for (const kind of ["ship", "flight"]) assert.throws(() => P.inspect(view, { kind, id: "a-1", facet: "escape" }),
    error => error.issues[0].validFacets.includes("summary") && !error.issues[0].validFacets.includes("escape") &&
      error.issues[0].correctiveCall.kind === "officers" && error.issues[0].correctiveCall.facet === "escape");
  assert.ok(registry.officers.includes("escape"));
});
test("task facets reuse effective settings and ownership, and never forecast implicitly", () => {
  const o = observation(), ship = o.own[0];
  ship.flightOwner = { kind: "captain", decisionId: "own-decision", at: 590 };
  ship.systemOwners = { laser: { enabled: { kind: "response", responseId: "hold-fire", at: 590 } } };
  ship.inventory.find(m => m.id === "laser").mission = { enabled: false };
  ship.captain = { pending: { applyAt: 620, orders: { systems: { shield: { enabled: false } } } } };
  const view = P.commander(o), expected = Commands.effectiveOrderTable(ship, { patch: {}, time: 600 });
  const defense = pages(view, { kind: "ship", id: ship.id, facet: "defense" });
  for (const row of defense.filter(r => r.record === "module")) {
    const source = expected.rows.find(r => r.moduleId === row.moduleId);
    assert.deepEqual(row.effective, source.effective); assert.deepEqual(row.writer, source.writer);
  }
  assert.ok(defense.some(r => r.conditional?.some(c => c.id === "pending-captain-amendment")));
  const departure = pages(view, { kind: "ship", id: ship.id, facet: "departure" });
  assert.deepEqual(departure[0].installedFlightOwner, ship.flightOwner);
  assert.equal(departure.find(r => r.record === "extraction").outerRadiusKm, 4000000);
  assert.equal(departure.find(r => r.record === "preview").status, "absent");
});
test("commitment ledger fences edits, replacement, boundaries, uncertain receipts and saved forecasts", () => {
  const o = observation(), view = P.commander(o), snapshotId = P.snapshot(view);
  o.own.push({ ...structuredClone(o.own[0]), id: "a-2" });
  const draft = { id: "draft", revision: 1, snapshotId, hash: "hash1", input: { phase: "orders", turn: 8,
    command: { duration: 600, groups: [{ shipIds: ["a-1"], systems: { laser: { enabled: false } } }], hold: ["a-2"] } } };
  // The actual view includes both own hulls at its named boundary.
  const v = P.commander(o); draft.snapshotId = P.snapshot(v);
  let l = P.commitmentLedger(v, draft);
  assert.equal(l.installed, false); assert.deepEqual(l.changes[0].fields, ["systems.laser.enabled"]);
  assert.deepEqual(l.deliberateReserves, ["a-2"]); assert.equal(l.next.tool, "validate_draft");
  assert.equal(l.next.hash, undefined, "validate_draft rejects a hash argument");
  assert.equal(P.decisionTurnBrief(v, { draft }).decisionBrief.commitment.next.snapshotId, draft.snapshotId);
  const wireError = require("../officer-context.cjs").toolError(Object.assign(new Error("Correct this draft."),
    { code: "INVALID_COMMAND", commitment: l }));
  assert.deepEqual(wireError.commitment, l, "validation errors retain the ledger and explicit recovery path");
  draft.valid = true; draft.validation = { hash: draft.hash, snapshotId: draft.snapshotId };
  draft.latestValidation = { ...draft.validation, valid: true };
  const preview = { previewId: "p", snapshotId: draft.snapshotId, draftHash: draft.hash, horizonSeconds: 600,
    scope: "draft-command", shipIds: ["a-1"], assumptions: ["constant-velocity contacts", "uncontested capture"] };
  l = P.commitmentLedger(v, draft, { savedPreview: preview });
  assert.equal(l.validation.status, "passed"); assert.equal(l.next.tool, "seal_draft");
  assert.equal(l.preview.status, "compatible");
  assert.deepEqual(l.preview.assumptions, preview.assumptions);
  assert.equal(P.savedPreviewStatus(v, draft, { ...preview, alternatives: ["alternate"] }).status, "alternatives-only");
  assert.equal(P.savedPreviewStatus(v, draft, { ...preview, scope: "propulsion-loss-counterfactual" }).status, "counterfactual-or-unknown-scope");
  assert.equal(P.savedPreviewStatus(v, draft, preview, "a-2").status, "outside-preview-scope");
  draft.hash = "hash2"; draft.revision++; draft.valid = false;
  l = P.commitmentLedger(v, draft, { savedPreview: preview });
  assert.equal(l.validation.latest.hash, "hash1"); assert.equal(l.validation.stale, true);
  assert.equal(l.preview.status, "stale-draft"); assert.equal(l.next.tool, "validate_draft");
  assert.equal(P.commitmentLedger(v, draft, { pendingMutation: true }).next.tool, "recovery_status");
  const later = P.commander({ ...o, time: 601, turn: 9 });
  assert.equal(P.commitmentLedger(later, draft, { savedPreview: preview }).preview.status, "stale-boundary");
  assert.equal(P.commitmentLedger(later, draft).next.tool, "situation");
  assert.equal(P.commitmentLedger(v, { ...draft, id: "replacement" }).draftId, "replacement");
  const sealed = P.commitmentLedger(P.commander({ ...o, submitted: true }), draft);
  assert.equal(sealed.status, "sealed-awaiting-application");
  assert.equal(sealed.installed, false); assert.equal(sealed.next.tool, "situation");
  assert.ok(sealed.blockers.some(b => b.code === "BOUNDARY_SEALED"));
});
test("ledger edits expose installed preset/rule writers and completed mission ownership", () => {
  const o = observation(), ship = o.own[0], Orders = require("../captain-orders.js");
  ship.flight = { mode: "sequence", legs: [{ mode: "coast", duration: 10 }] };
  ship.flightProgress = { status: "complete", index: 1 };
  const shield = ship.inventory.find(m => m.type === "shield");
  shield.mission = { strategy: "sync-open" };
  shield.missionOwners = { strategy: { kind: "response", id: "hold-site-bank", source: "preset:hold-site", at: 590 } };
  ship.captain.program = Orders.compile({ preset: "hold-site", params: { shieldFraction: .45 } }, ship);
  const view = P.commander(o), draft = { id: "owned", snapshotId: P.snapshot(view), hash: "owned",
    input: { command: { groups: [{ shipIds: [ship.id], systems: { shield: { strategy: "steady" } } }] } } };
  const ledger = P.commitmentLedger(view, draft), ownership = ledger.ownership[0];
  assert.equal(ownership.flight.continuation, "completed-mission-not-restarted");
  assert.equal(ownership.flight.staged, false);
  const affected = ownership.affectedModules.find(m => m.moduleId === shield.id);
  assert.equal(typeof affected.writer === "string" ? affected.writer : affected.writer.strategy,
    "module/commander(draft)", "the edit replaces the old module writer");
  assert.ok(affected.conditional.some(r => r.source === "preset:hold-site"));
  assert.ok(affected.conditional.every(r => r.programStatus === "installed"));
  assert.ok(P.compactCommitment(ledger).ownership.some(r => r.shipId === ship.id));
});
test("task inspection pages large own programs losslessly and captains see only their receiver evidence", () => {
  const o = observation(), ship = o.own[0];
  ship.flight = { mode: "sequence", legs: Array.from({ length: 60 }, (_, i) => ({
    mode: "coast", duration: 60, note: `leg-${i}:` + "own ".repeat(600) })) };
  const view = P.commander(o), rows = pages(view, { kind: "ship", id: ship.id, facet: "departure" });
  const routeFields = rows.filter(r => r.record === "route-field" && r.path[0] === "flight");
  assert.ok(routeFields.length > 60);
  assert.ok(rows.every(r => Buffer.byteLength(JSON.stringify(r)) < 2800));
  assert.equal(routeFields.filter(r => r.path.at(-1) === "mode").length, 61);
  const receiver = P.captain({ time: 600, own: ship, bodies: o.bodies,
    public: { rules: o.rules }, standingOrders: { responses: [], authority: {} },
    contacts: [{ id: "bearing", kind: "bearing", epoch: 570, deliveredAt: 600, bearing: .2, bearingSigma: .1 }],
    intelligence: {} });
  const defense = pages(receiver, { kind: "ship", id: ship.id, facet: "defense" });
  const evidence = defense.find(r => r.record === "delivered-evidence");
  assert.equal(evidence.ageSeconds, 30);
  assert.equal(evidence.geometry.reason, "bearing-only-or-missing-position");
  assert.equal(evidence.geometry.rangeKm, undefined);
  const receiverRegistry = P.inspect(receiver, { kind: "rules", facet: "facets" }).data;
  assert.throws(() => P.inspect(receiver, { kind: "contact", facet: "bad" }),
    error => JSON.stringify(error.issues[0].validFacets) === JSON.stringify(receiverRegistry.contact));
  assert.throws(() => P.inspect(receiver, { kind: "ship", id: "a-2", facet: "defense" }), { code: "INVALID_COMMAND" });
});
