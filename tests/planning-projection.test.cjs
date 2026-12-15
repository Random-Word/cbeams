"use strict";
const test = require("node:test"), assert = require("node:assert/strict");
const S = require("../system-model.js"), C = S.Captains, Play = require("../play-state.js");
const Fleet = require("../fleet-intelligence.js");
const LocalFleet = require("../local-fleet.js");
const { inputFixture } = require("../tools/capture-diff-fixture.cjs");
const orders = (ship, flight, extra = {}) => ({ shipIds: [ship.id], flight, ...extra });
const packet = (w, ship) => ({ ...C.observation(w, S, ship), standingOrders: ship.captain.program });
const rehearse = (view, ship, command) =>
  Play.inspect(view, { kind: "officers", facet: "rehearsal", id: ship.id }, command ? { command } : {}).data;
const burn = (heading, duration) => ({ mode: "burn", heading, power: 1, duration });
const surface = (w, ship, clearance, vx = 0) => {
  w.bodies = [{ id: "star", name: "Star", kind: "star", radius: 100, mu: 0 }];
  Object.assign(ship, { layer: 0, x: 100 + ship.radius + clearance, y: 0, vx, vy: 0 });
};

function strikeTrack(w, ship, observedAt = w.time, deliveredAt = w.time) {
  Fleet.settleBubbles(w);
  Fleet.setContact(Fleet.ensure(ship), "strike-track", {
    id: "strike-track", kind: "track", ownerId: ship.id, layer: ship.layer,
    x: ship.x + 100000, y: ship.y, vx: 0, vy: 0, epoch: observedAt, deliveredAt,
    positionSigma: .1, velocitySigma: .01, observations: 10,
  });
  return { mode: "strike", contactId: "strike-track", arm: "immediate" };
}

test("projection: a stale strike coasts across long horizons, retaining arming, timeout and impact", async () => {
  const { w, ship } = inputFixture(S, "coast", null, Fleet, { drive: 2, warhead: 1 });
  Object.assign(ship, { layer: 2, x: 10000, y: 0, vx: 0, vy: 0 });
  w.time = 200;
  const flight = strikeTrack(w, ship, 0), command = { groups: [orders(ship, flight)] };
  const horizon = 21600;
  const result = await S.validateSubmissionAsync(w, "a", command);
  assert.equal(result.strikeRoutes?.[0].terminalReason, "timeout");
  assert.equal(result.strikeRoutes[0].through, 200 + horizon);
  S.applyCommands(w, "a", command, { assess: false });
  assert.equal(S.stepSize(w, 30), .5, "waiting respects the immediate arming boundary");
  w.time += .5;
  assert.ok(S.stepSize(w, 30) > .05, "stale range does not select terminal-guidance cadence");
  w.time -= .5;
  const path = S.preview(w, "a", command, { horizon }).paths.find(p => p.id === ship.id);
  assert.equal(path.strikeForecast.armedAt, 200.5);
  assert.equal(path.intercept.execution.endedAt, 200 + horizon);
  assert.equal(path.intercept.execution.terminalReason, "timeout");
  assert.equal(path.detonatedAt, undefined);
  const delayed = strikeTrack(w, ship, 200, 208.375);
  const queued = S.preview(w, "a", { groups: [orders(ship, { ...delayed, horizon: 60 })] }, { horizon: 9 }).paths[0];
  assert.equal(queued.strikeForecast.closestEstimate.at, 208.375);
  surface(w, ship, 100, -2);
  const impact = S.preview(w, "a", command, { horizon: 60 }).paths.find(p => p.id === ship.id).impact;
  assert.equal(impact.bodyId, "star");
  assert.ok(Math.abs(impact.time - 250) < 1e-8);
});

test("the first step of a strike leg uses terminal cadence when it binds a fresh track", () => {
  const { w, ship } = inputFixture(S, "coast", null, Fleet, { drive: 2, warhead: 1 });
  Object.assign(ship, { layer: 2, x: 10000, y: 0, vx: 0, vy: 0 });
  const strike = { ...strikeTrack(w, ship), contactId: "nearest-contact", timeout: 60 };
  const flight = { mode: "sequence", legs: [{ mode: "coast", duration: 1 }, strike] };
  S.applyCommands(w, "a", { groups: [orders(ship, flight)] }, { assess: false });
  w.time = 1;
  assert.equal(ship.flightProgress.index, 0);
  assert.equal(S.stepSize(w, 30), .05);
  assert.equal(ship.flightProgress.targetBinding?.contactId, "strike-track");
});

test("projection: capture plans contend for the same forecast pickup, even with an unrelated hull", () => {
  const { w, ship, wing } = inputFixture(S, "scope-id");
  const bodyId = "site-2";
  Object.assign(wing, { x: ship.x + 5, y: ship.y, vx: ship.vx, vy: ship.vy });
  Fleet.settleBubbles(w);
  for (const hull of [ship, wing])
    Fleet.ensureSurvey(hull).fix = { kind: "body", bodyId, epoch: w.time };
  w.rules.excavationDwell = 3;
  w.rules.captureDwell = 2;
  const extra = { ...structuredClone(w.ships.find(s => s.side === "b")), id: "a-extra", side: "a", layer: 2 };
  w.ships.push(extra);
  const flight = { mode: "sequence", legs: [{ mode: "capture", bodyId, timeout: 60 },
    { mode: "coast", duration: 10 }] };
  assert.throws(() => S.validateSubmission(w, "a", {
    groups: [orders(ship, flight), orders(wing, flight)], continue: [extra.id],
  }), error => error.issues?.length === 1 && error.issues[0].shipId === wing.id &&
    error.issues[0].code === "CAPTURE_TARGET_INVALIDATED");
});

test("projection: an unrelated active strike does not change an orbit sequence's validation", () => {
  const { w, ship, wing } = inputFixture(S, "scope-id", null, Fleet, { drive: 2, capture: 2, warhead: 1 });
  const body = w.bodies.find(b => b.id === "site-2");
  body.mu = 10;
  wing.layer = 2;
  const flight = { mode: "sequence", legs: [{ mode: "coast", duration: 10 },
    { mode: "orbit", bodyId: body.id, altitude: 80, direction: 1, timeout: 120 }] };
  const command = { groups: [orders(ship, flight)], continue: [wing.id] };
  const baseline = S.validateSubmission(w, "a", command);
  S.applyCommands(w, "a", { groups: [orders(wing, strikeTrack(w, wing))] }, { assess: false });
  assert.equal(S.stepSize(w, 30), .05, "the other hull has usable delivered evidence and active terminal cadence");
  const withStrike = S.validateSubmission(w, "a", command);
  assert.deepEqual(withStrike.forecast, baseline.forecast);
  assert.deepEqual(withStrike.routeThreats, baseline.routeThreats);
});

test("projection: rendezvous keeps its moving receiver in the selected component", () => {
  const { w, ship, wing } = inputFixture(S, "scope-id");
  Object.assign(ship, { x: 120000, y: 0, vx: 2, vy: 0 });
  Object.assign(wing, { x: ship.x + .5, y: ship.y, vx: 2, vy: 0 });
  const flight = { mode: "sequence", legs: [{ mode: "rendezvous", shipId: wing.id, timeout: 60 },
    { mode: "coast", duration: 5 }] };
  const command = { groups: [orders(ship, flight)], continue: [wing.id] };
  const expected = S.validateSubmission(w, "a", command).forecast[0].transitions[0];
  const third = { ...structuredClone(w.ships.find(s => s.side === "b")), id: "a-extra", side: "a", layer: 2 };
  w.ships.push(third);
  command.continue.push(third.id);
  const result = S.validateSubmission(w, "a", command);
  assert.equal(expected.mode, "rendezvous");
  assert.ok(expected.time >= S.RULES.dockDwell);
  assert.deepEqual(result.forecast[0].transitions[0], expected);
});

test("projection: reissuing a temporary mid-burn sequence cannot evade captain collision admission", async () => {
  const { w, ship } = inputFixture(S, "scope-id");
  surface(w, ship, 25);
  w.rules.executionWindow = 60;
  const flight = { mode: "sequence", legs: [burn(Math.PI, 10), { mode: "coast", duration: 10 }] };
  C.assign(ship, { ...C.standingOrders(), authority: { flightModes: ["sequence", "burn", "coast"], systems: [] } });
  S.commitMissionFlight(ship, S.planMissionFlight(ship, { add: { ownerShipId: ship.id, ownerKind: "flight-response",
    ownerId: "temporary", startedAt: 0, expiry: { at: 20 } } }, { flight: { ...flight, startedAt: 0 } }), w);
  w.time = 9.95;
  ship.flightProgress = { index: 0, startedAt: 0, status: "running", transitions: [] };
  const command = { groups: [orders(ship, flight)] }, p = packet(w, ship);
  assert.throws(() => S.validateCommands(w, "a", command), error =>
    error.issues?.some(issue => issue.code === "PREDICTED_SURFACE_IMPACT"));
  await assert.rejects(C.decisionTools(w, S, ship, p).validate({ flight }), error =>
    error.bindingReason === "surface-collision" || error.issues?.some(issue => issue.code === "PREDICTED_SURFACE_IMPACT"));
});

test("projection: transfer rehearsal matches the receiving hull immediately after transfer", () => {
  const { w, ship, wing } = inputFixture(S, "scope-id");
  surface(w, ship, 22, -1.5);
  Object.assign(wing, { x: ship.x - .8, y: 0, vx: -1.55, vy: 0, layer: 0 });
  w.time = 10;
  LocalFleet.join(w, ship, wing);
  w.localCouplings = { [[ship.id, wing.id].sort().join("|")]: { since: 0 } };
  const op = { kind: "dock", shipId: wing.id, targetId: ship.id, moduleIds: [wing.inventory[0].id] };
  const draft = { groups: [orders(ship, burn(0, 60))], reconfigure: [op] };
  const before = rehearse(Play.commander(S.observe(w, "a")), ship, draft).hazards;
  S.applyCommands(w, "a", draft, { assess: false });
  const after = rehearse(Play.commander(S.observe(w, "a")), ship).hazards;
  assert.ok(after.lossNow?.impact);
  assert.deepEqual(before.lossNow, after.lossNow);
});

test("projection: receiver rehearsal will not re-solve a live grouped intercept", () => {
  const { w, ship, wing } = inputFixture(S, "scope-id");
  surface(w, ship, 75, -7);
  Object.assign(wing, { layer: 0, x: 500, y: 200 });
  const flight = { mode: "intercept", profile: "least-time", contactId: "track", horizon: 120, range: 20 };
  for (const hull of [ship, wing]) {
    const contact = { id: "track", ownerId: hull.id, kind: "track", layer: 0, x: 180, y: 140,
      vx: 0, vy: 0, epoch: 0, deliveredAt: 0, observations: 3, positionSigma: 1 };
    w.intel.a.contacts.push(contact);
    Fleet.ensure(hull).contacts.track = contact;
  }
  const command = { groups: [{ shipIds: [ship.id, wing.id], flight }] };
  S.applyCommands(w, "a", command, { assess: false });
  const view = Play.captain(packet(w, ship)), revision = ship.flightRevision;
  assert.equal(rehearse(view, ship).returnProofs.status, "standing-guidance-unavailable");
  assert.deepEqual(rehearse(view, ship, command), rehearse(view, ship));
  S.applyCommands(w, "a", command, { assess: false });
  assert.equal(ship.flightRevision, revision);
});

test("projection: commander rehearsal retains receiver-local leg cancellation", () => {
  const { w, ship, track } = inputFixture(S, "scored");
  const spare = ship.inventory.filter(m => m.type === "capture")[1];
  surface(w, ship, 6, -2);
  w.objectives.score.b = 0;
  Object.assign(track, { x: ship.x + 7, y: 0 });
  Object.assign(Fleet.ensure(ship).survey.mobile.tracks[0].fix, { x: track.x, y: 0 });
  Object.assign(w.rules, { looseCaptureDwell: .5, looseCaptureRange: 25, looseCaptureSpeed: 12 });
  const flight = { mode: "sequence", legs: [{ mode: "capture", cargoId: track.id, moduleId: spare.id, timeout: 80 },
    burn(Math.PI, 20)] };
  S.applyCommands(w, "a", { groups: [orders(ship, flight)] }, { assess: false });
  S.applyCommands(w, "a", { groups: [{ shipIds: [ship.id], moduleMissions: { [spare.id]: null } }] }, { assess: false });
  assert.deepEqual(ship.captureCancellations, { index: 0, moduleIds: [spare.id] });
  assert.deepEqual(S.observe(w, "a").own.find(hull => hull.id === ship.id).captureCancellations, ship.captureCancellations);
  const receiver = rehearse(Play.captain(packet(w, ship)), ship).hazards;
  assert.deepEqual(rehearse(Play.commander(S.observe(w, "a")), ship).hazards, receiver);
});

test("projection: an unrelated separation does not enter a receiver's physical projection", () => {
  const { w, ship, wing } = inputFixture(S, "scope-id");
  const view = Play.captain(packet(w, ship));
  const command = { groups: [], reconfigure: [{ kind: "separate", shipId: wing.id,
    moduleIds: [wing.inventory[0].id], childId: "a-detached" }] };
  assert.deepEqual(rehearse(view, ship, command), rehearse(view, ship));
});

test("projection: rollout clearance is distinct from the current intervention gate", () => {
  const { w, ship, wing } = inputFixture(S, "scope-id");
  surface(w, ship, 25);
  w.decisionCadence = "fixed-planning";
  const command = { groups: [orders(ship, burn(Math.PI, 10))], continueWindows: 2 };
  const view = Play.commander(S.observe(w, "a"));
  const before = rehearse(view, ship, command);
  assert.equal(before.hazards.surface.status, "no-current-mandatory-gate");
  assert.equal(before.clearance.status, "impact");
  assert.deepEqual(rehearse(Play.captain(packet(w, ship)), ship, command).clearance, before.clearance);
  wing.layer = 2;
  const separate = { ...command, reconfigure: [{ kind: "separate", shipId: wing.id,
    moduleIds: [wing.inventory[0].id], childId: "a-detached" }] };
  const withAlly = rehearse(Play.commander(S.observe(w, "a")), ship, separate);
  const { time: allyTime, ...allyVerdict } = withAlly.clearance;
  const { time: beforeTime, ...beforeVerdict } = before.clearance;
  assert.deepEqual(allyVerdict, beforeVerdict);
  assert.ok(Math.abs(allyTime - beforeTime) < .001);
  assert.deepEqual(withAlly.rejectionCodes, before.rejectionCodes);
  S.applyCommands(w, "a", command, { assess: false });
  assert.deepEqual(C.forecastSurfaceSafety(w, S, ship, { rollout: true }), before.clearance);
});

test("projection: evasive rehearsal uses the real own-hardware schedule", () => {
  const { w, ship } = inputFixture(S, "scope-id", 2);
  surface(w, ship, 0);
  Object.assign(ship, { x: 10, y: 105, vx: -4 });
  w.rules.executionWindow = 60;
  const command = { groups: [orders(ship, { mode: "evasive", duration: 20 })] };
  const impact = S.rolloutHazard(w, "a", command, ship.id);
  assert.equal(impact.status, "impact");
  assert.deepEqual(rehearse(Play.commander(S.observe(w, "a")), ship, command).clearance, impact);
  assert.deepEqual(rehearse(Play.captain(packet(w, ship)), ship, command).clearance, impact);
  const incomplete = packet(w, ship);
  incomplete.own.inventory = incomplete.own.inventory.map((module, i) => i ? module : { ...module, serial: undefined });
  assert.deepEqual(rehearse(Play.captain(incomplete), ship, command).clearance,
    { status: "unavailable", reason: "GUIDANCE_INPUT_UNAVAILABLE" });
});

test("projection: a distant ally's longer sequence cannot extend my rollout clearance", () => {
  const { w, ship, wing } = inputFixture(S, "scope-id");
  surface(w, ship, 100, -1);
  Object.assign(wing, { layer: 2, x: 240000, y: 0 });
  w.rules.executionWindow = 60;
  const solo = { groups: [orders(ship, { mode: "sequence", legs: [{ mode: "coast", duration: 30 }] })] };
  const together = { groups: [...solo.groups, orders(wing, { mode: "sequence", legs: [
    { mode: "coast", duration: 90 }, { mode: "coast", duration: 90 }] })] };
  S.validateCommands(w, "a", solo);
  S.validateCommands(w, "a", together);
  assert.deepEqual(S.rolloutHazard(w, "a", together, ship.id), { status: "clear", through: 60 });
});

test("projection: receiver rehearsal checks formation peers across authored rows", () => {
  const { w, ship, wing } = inputFixture(S, "scope-id");
  const flight = { mode: "formation", id: "pair", pattern: "line", spacing: 30,
    approachBearing: 0, objective: { point: { x: 500, y: 0, vx: 0, vy: 0, layer: 2 } }, timeout: 600 };
  Object.assign(ship, { layer: 2, x: 0, y: 0 });
  Object.assign(wing, { layer: 2, x: 50, y: 0 });
  const command = { groups: [orders(ship, flight), orders(wing, flight)] };
  S.validateCommands(w, "a", command, { assess: false });
  assert.deepEqual(rehearse(Play.captain(packet(w, ship)), ship, command).clearance,
    { status: "unavailable", reason: "receiver-peer-state-unavailable" });
});

test("projection: commander and captain rehearsals retain receiver-delivered body survey", () => {
  const { w, ship } = inputFixture(S, "scope-id");
  surface(w, ship, 20);
  Object.assign(w.rules, { executionWindow: 60, excavationDwell: .5, captureDwell: .5 });
  w.relics = [{ kind: "body", bodyId: "star" }, ...w.relics.slice(1)];
  (Fleet.ensureSurvey(ship).bodyEvidence ||= {}).star = { bodyId: "star", status: "surveyed", epoch: 0 };
  const command = { groups: [orders(ship, { mode: "sequence", legs: [
    { mode: "capture", bodyId: "star", timeout: 20 }, burn(Math.PI, 20)] })] };
  const expected = S.rolloutHazard(w, "a", command, ship.id);
  assert.equal(expected.status, "impact");
  assert.deepEqual(rehearse(Play.commander(S.observe(w, "a")), ship, command).clearance, expected);
  assert.deepEqual(rehearse(Play.captain(packet(w, ship)), ship, command).clearance, expected);
});

test("projection: a pending dock does not grant receiver hardware at the boundary", () => {
  const { w, ship, wing } = inputFixture(S, "scope-id");
  const command = { groups: [], reconfigure: [{ kind: "dock", shipId: wing.id,
    targetId: ship.id, moduleIds: [wing.inventory[0].id] }] };
  assert.doesNotThrow(() => S.validateCommands(w, "a", command));
  const view = Play.commander(S.observe(w, "a"));
  assert.deepEqual(rehearse(view, ship, command).clearance, S.rolloutHazard(w, "a", command, ship.id));
  const timeline = Play.inspect(view, { kind: "ship", id: ship.id, facet: "captain-timeline" }, { command }).data[0];
  assert.equal(timeline.boundary.liveModules, ship.inventory.length);
});
