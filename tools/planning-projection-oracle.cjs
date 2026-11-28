"use strict";
const assert = require("node:assert/strict");
const S = require("../system-model.js"), C = S.Captains, Play = require("../play-state.js");
const Fleet = require("../fleet-intelligence.js"), LocalFleet = require("../local-fleet.js");
const { inputFixture } = require("./capture-diff-fixture.cjs");

function sameVerdict(actual, expected, message) {
  const { time, ...result } = actual;
  const { time: referenceTime, ...reference } = expected;
  assert.deepEqual(result, reference, message);
  if (actual.status === "impact")
    assert.ok(Math.abs(time - referenceTime) <= .25, `${message}: ${time} versus ${referenceTime}`);
}

function projectionInvariant(seed) {
  let state = seed;
  const next = () => (state = (Math.imul(state, 1664525) + 1013904223) >>> 0) / 2 ** 32;
  const kind = seed % 16, editing = ![1, 6, 14, 15].includes(kind);
  const { w, ship, wing, track } = inputFixture(S, "scope-id", seed);
  const body = { id: "star", name: "Star", kind: "star", radius: 100, mu: 0 };
  w.bodies = [body];
  w.rules.executionWindow = 60;
  w.objectives.score = { a: 0, b: 0 };
  w.time = 10 + Math.floor(next() * 100) / 20;
  Object.assign(ship, { layer: 0, x: 100 + ship.radius + 12 + next() * 12,
    y: 0, vx: -3.2 - next() * .8, vy: 0 });
  Object.assign(wing, { layer: 2, x: ship.x + 240000, y: 0, vx: 0, vy: 0 });
  const heading = next() < .5 ? 0 : Math.PI;
  const burn = { mode: "burn", heading, power: 1, duration: 60 };
  const group = (flight, shipIds = [ship.id]) => ({ shipIds, flight });
  const command = { groups: [group(burn)] };
  const install = command => S.applyCommands(w, "a", command, { assess: false });
  if ([1, 2, 6].includes(kind)) {
    const legs = [{ ...burn, duration: 10 }, { mode: "coast", duration: 20 }];
    const flight = { mode: "sequence", legs };
    const start = w.time - (kind === 2 ? 9.95 : next() * 10);
    if (kind === 2) {
      S.commitMissionFlight(ship, S.planMissionFlight(ship, { add: { ownerShipId: ship.id,
        ownerKind: "flight-response", ownerId: "test", startedAt: start, expiry: { at: w.time + 60 } } },
      { flight: { ...flight, startedAt: start } }), w);
    } else install({ groups: [group(flight, kind === 6 ? [ship.id, wing.id] : [ship.id])] });
    ship.flight.startedAt = start;
    ship.flightProgress = { index: 0, status: "running", startedAt: start, transitions: [] };
    if (kind === 6) {
      wing.flight.startedAt = start;
      wing.flightProgress = { index: 0, status: "running", startedAt: start, transitions: [] };
    }
    command.groups = kind === 1 && next() < .5 ? [] : [group(flight, kind === 6 ? [ship.id, wing.id] : [ship.id])];
  } else if (kind === 3) {
    Object.assign(wing, { layer: 0, x: ship.x + (next() - .5), vx: ship.vx + (next() - .5) * .1 });
    LocalFleet.join(w, ship, wing);
    w.localCouplings = { [[ship.id, wing.id].sort().join("|")]: { since: 0 } };
    command.reconfigure = [{ kind: "transfer", shipId: wing.id, targetId: ship.id, moduleIds: [wing.inventory[0].id] }];
  } else if (kind === 4) {
    command.reconfigure = [{ kind: "separate", shipId: ship.id, childId: "a-child", moduleIds: [ship.inventory.at(-1).id] }];
  } else if (kind === 5 || kind === 7) {
    const moduleId = ship.inventory.find(m => m.type === "capture").id;
    const fix = { ...track, x: ship.x + 7, y: 0, vx: 0, epoch: w.time, deliveredAt: w.time, kind: "mobile" };
    Fleet.ensure(ship).survey = { mobile: { tracks: [{ id: track.id, fix, lastReceivedAt: w.time }] } };
    w.intel.a.mobile = Fleet.ensure(ship).survey.mobile;
    w.relics = [{ kind: "drifting", pose: fix }, ...w.relics.slice(1)];
    Object.assign(w.rules, { looseCaptureDwell: .5, looseCaptureRange: 25, looseCaptureSpeed: 12 });
    const flight = { mode: "sequence", legs: [{ mode: "capture", cargoId: track.id, moduleId, timeout: 50 }, burn] };
    install({ groups: [group(flight)] });
    command.groups = [{ shipIds: [ship.id], moduleMissions: { [moduleId]: null } }];
    if (kind === 7) command.groups[0].flight = flight;
  } else if (kind === 8) {
    Object.assign(ship, { x: 10, y: 103 + next() * 5, vx: -4 });
    command.groups = [group({ mode: "evasive", duration: 20 })];
  } else if (kind === 9) {
    Object.assign(ship, { layer: 2, x: 0, vx: 0 });
    Object.assign(wing, { x: 50 + next() * 5 });
    const formation = { mode: "formation", id: "pair", pattern: "line", spacing: 30,
      approachBearing: 0, objective: { point: { x: 500, y: 0, vx: 0, vy: 0, layer: 2 } }, timeout: 600 };
    command.groups = [group(formation), group(formation, [wing.id])];
  } else if (kind === 10) {
    wing.layer = 0;
    command.reconfigure = [{ kind: "transfer", shipId: wing.id, targetId: ship.id, moduleIds: [wing.inventory[0].id] }];
  } else if (kind === 11) {
    command.groups = [group({ mode: "crash-translate", toLayer: 2 })];
  } else if (kind === 12) {
    Object.assign(ship, { layer: 2, x: 0, vx: 0 });
    command.groups = [group({ mode: "waypoint", x: 100000, y: 0, timeout: 60 })];
  } else if (kind === 13) {
    Object.assign(ship, { x: 100 + ship.radius + 100, vx: -1 });
    command.groups = [group({ mode: "sequence", legs: [{ mode: "coast", duration: 90 }, { mode: "coast", duration: 90 }] })];
  } else if (kind === 14 || kind === 15) {
    Object.assign(ship, { x: 100 + ship.radius + 40 + next() * 10, vx: 0 });
    const fix = { ...track, x: ship.x, y: 0, vx: 0, epoch: w.time, deliveredAt: w.time, kind: "mobile" };
    const target = kind === 14 ? { bodyId: body.id } : { cargoId: track.id };
    w.publicStartingSites = [{ bodyId: body.id }];
    Fleet.ensure(ship).survey = { mobile: { tracks: kind === 15 ?
      [{ id: track.id, fix, lastReceivedAt: w.time }] : [] } };
    w.intel.a.mobile = Fleet.ensure(ship).survey.mobile;
    w.relics = [kind === 14 ? { kind: "body", bodyId: body.id } : { kind: "drifting", pose: fix }, ...w.relics.slice(1)];
    Object.assign(w.rules, { excavationDwell: 2, captureDwell: 2, looseCaptureDwell: 2,
      looseCaptureRange: 25, looseCaptureSpeed: 12 });
    const orders = [group({ mode: "sequence", legs: [{ mode: "capture", ...target, timeout: 25 },
      { ...burn, heading: Math.PI, duration: 20 }] })];
    install({ groups: orders });
    S.capture(w, 0);
    command.groups = kind === 14 ? [] : orders;
  }
  const at = w.time;
  const args = { kind: "officers", facet: "rehearsal", id: ship.id };
  const tactical = () => Play.commander(S.observe(w, "a"));
  const receiver = () => Play.captain({ ...C.observation(w, S, ship), standingOrders: ship.captain.program });
  const verdict = (view, input) => {
    return Play.inspect(view, args, input ? { command: input } : {}).data;
  };
  const rejection = input => {
    try { S.validateCommands(w, "a", input, { watchAdmission: true }); return []; }
    catch (error) {
      if (!error.issues?.length) throw error;
      return error.issues;
    }
  };
  const codes = issues => [...new Set(issues.map(issue => issue.code))].sort();
  const issues = rejection(command);
  const commanderResult = verdict(tactical(), command), receiverResult = verdict(receiver(), command);
  const commander = commanderResult.clearance, privateVerdict = receiverResult.clearance;
  const unavailable = privateVerdict.status === "unavailable" && !receiverResult.rejectionCodes;
  assert.deepEqual(commanderResult.rejectionCodes ?? [], codes(issues), "(j) commander rejection parity");
  if (!unavailable) assert.deepEqual(receiverResult.rejectionCodes ?? [], codes(issues), "(j) receiver rejection parity");
  if ([10, 11, 12].includes(kind)) {
    assert.ok(issues.length, "(j) expected validation rejection");
    if (kind === 10) assert.deepEqual(codes(issues), ["TRANSFER_NOT_READY"]);
    return { kind, unavailable, rejected: true };
  }
  assert.ok(issues.every(issue => issue.code === "PREDICTED_SURFACE_IMPACT"),
    `(j) unexpected rejection: ${JSON.stringify(issues)}`);
  const issue = issues.find(issue => issue.shipId === ship.id);
  const part = kind === 3 ? wing.inventory.at(-1) : wing.inventory[0];
  const withOther = { ...command, reconfigure: [...(command.reconfigure ?? []), { kind: "separate",
    shipId: wing.id, childId: "a-other", moduleIds: [part.id] }] };
  // The wing is a participant in a group command or transfer, not unrelated.
  const unrelated = ![3, 6, 9].includes(kind);
  if (unrelated) {
    sameVerdict(verdict(tactical(), withOther).clearance, commander, "(h) commander changed under unrelated separation");
    sameVerdict(verdict(receiver(), withOther).clearance, privateVerdict, "(h) receiver changed under unrelated separation");
    const otherFlight = seed % 3 === 0 ? { mode: "evasive", duration: 75 } : seed % 3 === 1 ?
      { mode: "sequence", legs: [{ mode: "coast", duration: 90 }, { mode: "coast", duration: 90 }] } :
      { mode: "formation", id: "unrelated", pattern: "line", spacing: 30, approachBearing: 0,
        objective: { point: { x: wing.x + 100, y: 0, vx: 0, vy: 0, layer: 2 } }, timeout: 60 };
    const withFlight = { ...command, groups: [...command.groups, group(otherFlight, [wing.id])] };
    sameVerdict(verdict(tactical(), withFlight).clearance, commander, "(h′) commander changed under unrelated flight");
    sameVerdict(verdict(receiver(), withFlight).clearance, privateVerdict, "(h′) receiver changed under unrelated flight");
    assert.deepEqual(codes(rejection(withFlight).filter(row => row.shipId !== wing.id)), codes(issues),
      "(h′) unrelated flight changed actor admission");
  }
  install(command);
  assert.equal(w.time, at);
  const applied = verdict(tactical()).clearance;
  const live = C.forecastSurfaceSafety(w, S, ship, { rollout: true });
  sameVerdict(applied, commander, "(g) pre- and post-application rehearsal differ");
  sameVerdict(applied, live, "(f) captain and commander disagree");
  if (editing) assert.equal(applied.status === "impact", !!issue,
    `(f) admission and rehearsal disagree: ${JSON.stringify({ heading, applied, live, issue })}`);
  if (issue) sameVerdict({ status: "impact", bodyId: issue.bodyId, time: issue.predictedTime,
    windowEnd: issue.forecastThrough }, commander, "(f) admission impact or window disagrees");
  if (!unavailable) sameVerdict(privateVerdict, applied, "(f) receiver differs without missing peer state");
  else assert.ok([3, 6, 9].includes(kind), "(f) unexpected unavailable");
  // The actual SYSTEM integrator sees the same target geometry and no opposing action.
  const windowEnd = at + (kind === 13 ? 180 : [5, 7].includes(kind) ? 110 : 60);
  let actual, tick;
  while (w.time < windowEnd && !actual && w.phase !== "complete") {
    tick = S.stepSize(w, windowEnd - w.time);
    S.moveShips(w, tick);
    S.afterStep(w, tick);
    actual = w.events.find(event => event.type === "surface-impact" && event.shipId === ship.id);
  }
  if (kind === 14 || kind === 15) assert.ok(ship.captureReceipts?.length, "(i) targeted relic was not picked up");
  if (!actual) assert.equal(w.time, windowEnd, "(i) actual integration did not cover the expected window");
  for (const forecast of [commander, applied, live, ...(!unavailable ? [privateVerdict] : [])]) {
    assert.equal(forecast.status, actual ? "impact" : "clear", `(i) forecast differs from actual ${JSON.stringify(actual)}`);
    assert.equal(forecast.windowEnd ?? forecast.through, windowEnd, "(i) incorrect clearance horizon");
    if (actual) {
      assert.equal(forecast.bodyId, actual.bodyId, "(i) impact body differs from execution");
      assert.ok(Math.abs(forecast.time - actual.time) <= tick + 1e-8,
        `(i) impact ${forecast.time} differs from actual ${actual.time} by more than tick ${tick}`);
    }
  }
  return { kind, impact: applied.status === "impact", unavailable, unrelated, groundTruth: true };
}

if (require.main === module) {
  const start = Number(process.argv[2] ?? 1), seeds = Number(process.argv[3] ?? 2000);
  if (!Number.isSafeInteger(start) || !Number.isSafeInteger(seeds) || start < 1 || seeds < 1)
    throw new Error("Usage: node tools/planning-projection-oracle.cjs [first seed] [seed count]");
  const summary = { start, seeds, cases: {}, impacts: 0, unavailable: 0, unrelated: 0, rejected: 0, groundTruth: 0 };
  for (let seed = start; seed < start + seeds; seed++) {
    try {
      const { kind, impact, unavailable, unrelated, rejected, groundTruth } = projectionInvariant(seed);
      summary.cases[kind] = (summary.cases[kind] ?? 0) + 1;
      summary.impacts += +!!impact;
      summary.unavailable += +!!unavailable;
      summary.unrelated += +!!unrelated;
      summary.rejected += +!!rejected;
      summary.groundTruth += +!!groundTruth;
    } catch (error) {
      console.error(`Projection oracle seed ${seed}: ${error.stack}`);
      process.exitCode = 1;
      break;
    }
  }
  if (!process.exitCode) console.log(JSON.stringify(summary));
}
module.exports = { projectionInvariant };
