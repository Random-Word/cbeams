"use strict";
const restoreBoundary = require("./helpers/native-boundary.cjs");
const test = require("node:test"), assert = require("node:assert/strict");
const S = require("../system-model.js"), B = require("../system-battle.js");
function world() {
  const w = S.create(1573, 12, { rulesVersion: 19, relicCount: 1, victoryTarget: 1 });
  for (const side of ["a", "b"]) {
    const p = S.initialPlan(side, w.entryBearings[side], w.arrival); p.ships = p.ships.slice(0, 1);
    S.deploy(w, side, p);
  }
  Object.assign(w.ships[0], { x: 4000000, y: 0, vx: 0, vy: 0 });
  return w;
}
const orders = (flight, duration = 60) => ({ duration, groups: [{ shipIds: ["a-1"], flight }] });
const manoeuvres = () => ({ mode: "sequence", legs: [
  { mode: "coast", duration: 2 }, { mode: "burn", heading: Math.PI / 2, power: 1, duration: 3 },
  { mode: "coast", duration: 2 }, { mode: "burn", heading: 0, power: 0.5, duration: 4 },
] });
test("inert day-old orbital fixes do not affect a no-extractor coast preview", () => {
  const Fleet = require("../fleet-intelligence.js");
  const { w, ship } = require("../tools/capture-diff-fixture.cjs").inputFixture(S, "public-sites");
  ship.inventory = ship.inventory.filter(m => m.type !== "capture");
  w.bodies[0].mu = 1e6;
  w.time = 86400;
  const picture = Fleet.ensure(ship);
  const empty = { mobile: { tracks: [] } };
  const aged = { mobile: { tracks: Array.from({ length: 6 }, (_, i) => {
    const id = `old-orbit-${i}`, x = 2000 + i * 200;
    return { id, lastReceivedAt: 0, fix: { kind: "mobile", id, x, y: 0, vx: 0,
      vy: Math.sqrt(w.bodies[0].mu / x), epoch: 0 } };
  }) } };
  const preview = survey => {
    picture.survey = survey;
    return S.preview(w, "a", orders({ mode: "coast" }), { horizon: 1, mandatorySafety: false });
  };
  assert.deepEqual(preview(aged), preview(empty));
});
function couplingTieFixture(version = 20, single = false) {
  const { w, ship, wing, track } = require("../tools/capture-diff-fixture.cjs").inputFixture(S, "public-sites", version === 19 ? 17 : 0);
  if (single) {
    [w.relic] = w.relics;
    delete w.relics;
    w.objectives.total = 1;
    w.objectives.target = 1;
  }
  Object.assign(w.rules, { excavationDwell: 4, captureDwell: 4, looseCaptureDwell: 10 });
  Object.assign(wing, { layer: 0, x: ship.x, y: ship.y, vx: 0, vy: 0 });
  const order = (hull, mode) => S.applyCommands(w, hull.side, { groups: [{ shipIds: [hull.id],
    flight: mode === "capture" ? { mode, bodyId: "site-2" } : { mode } }] }, { assess: false });
  order(ship, "capture"); order(wing, "capture");
  w.sites["site-2"] = { excavation: 4 };
  S.capture(w, 0); w.time = 4; S.capture(w, 4);
  assert.equal(ship.extraction.contest.opposingPickupTied, true);
  const spare = ship.inventory.filter(m => m.type === "capture")[1].id;
  const retask = { groups: [{ shipIds: [ship.id], flight: { mode: "coast" },
    moduleMissions: { [spare]: { mode: "capture", cargoId: track.id } } }] };
  return { w, ship, wing, order, retask };
}
test("a completed firsthand empty search supersedes the older tie through restore", async () => {
  const { w, ship, wing, order, retask } = couplingTieFixture();
  order(wing, "coast");
  const slot = wing.inventory.find(m => m.type === "capture");
  Object.assign(w.relics[0], { kind: "carried", bodyId: null, moduleId: slot.id, carrierId: wing.id });
  w.time = 9; S.capture(w, 5);
  assert.equal(ship.extraction.status, "no-relic-found");
  wing.x = S.rulesFor(w).outerRadius; w.time = 14; S.capture(w, 5);
  assert.equal(w.objectives.score.b, 1);
  S.applyCommands(w, "a", retask, { assess: false });
  const restored = await restoreBoundary(w);
  for (const state of [w, restored]) {
    const preview = S.preview(state, "a", { groups: [] }, { horizon: 30, mandatorySafety: false });
    assert.equal(preview.paths[0].milestones.pickupAt, 34);
  }
  while (w.time < 40) {
    const dt = S.stepSize(w, 40 - w.time); S.moveShips(w, dt); S.afterStep(w, dt);
  }
  assert.equal(ship.captureReceipts.at(-1).at, 34);
});
test("capture clearance covers the authored sequence and its rollout coast", () => {
  const { w, ship } = require("../tools/capture-diff-fixture.cjs").inputFixture(S, "public-sites");
  Object.assign(w.rules, { excavationDwell: 4, captureDwell: 4 });
  const flight = { mode: "sequence", legs: [{ mode: "capture", bodyId: "site-2", timeout: 35 },
    { mode: "burn", heading: Math.PI, power: 1, duration: 5 }] };
  const command = { duration: 120, groups: [{ shipIds: [ship.id], flight }] };
  const result = S.preview(w, "a", command, { horizon: 120, mandatorySafety: false });
  const impact = result.paths[0].surfaceAssessment.hazard;
  assert.ok(impact.time > 23 && impact.time < 120);
  const same = S.preview(w, "a", command, { horizon: 10, mandatorySafety: false });
  assert.equal(same.paths[0].surfaceAssessment.hazard.time, impact.time);
  assert.equal(same.end, 10, "clearance beyond the display horizon does not extend displayed geometry");
  assert.throws(() => S.validateCommands(w, "a", command), error =>
    error.issues?.some(issue => issue.code === "PREDICTED_SURFACE_IMPACT" && issue.predictedTime === impact.time));
  S.applyCommands(w, "a", { duration: command.duration, groups: [] }, { assess: false });
  const packet = S.Captains.observation(w, S, ship);
  assert.throws(() => require("../captain-safety.js").flightExposure(packet, { mode: "admission", flight }), error =>
    error.issues?.some(issue => issue.code === "PREDICTED_SURFACE_IMPACT" && issue.time === impact.time));
});
test("a short rollout still rejects an autonomous rendezvous whose later route hits a surface", () => {
  const { w, ship } = require("../tools/capture-diff-fixture.cjs").inputFixture(S, "public-sites");
  ship.x = S.bodyPose(w.bodies, "site-2", 0).x + 3000;
  ship.vx = -3;
  const command = { duration: 60, groups: [{ shipIds: [ship.id], flight: { mode: "rendezvous", bodyId: "site-1" } }] };
  const geometry = S.preview(w, "a", command, { horizon: 180, mandatorySafety: false }).paths[0];
  assert.ok(geometry.failure.time > 60);
  assert.throws(() => S.validateCommands(w, "a", command), error => error.issues?.some(issue =>
    issue.code === "PREDICTED_SURFACE_IMPACT" && issue.predictedTime === geometry.failure.time));
});
test("editing another hull does not erase the standing capture impact", () => {
  const { w, ship } = require("../tools/capture-diff-fixture.cjs").inputFixture(S, "public-sites");
  Object.assign(w.rules, { excavationDwell: 4, captureDwell: 4 });
  const wing = S.clone(ship);
  Object.assign(wing, { id: "a-distant", x: 400000, vx: 0, receivedIntel: {}, flight: { mode: "coast", startedAt: 0 } });
  wing.inventory.forEach(m => { m.id += "-wing"; });
  w.ships.push(wing);
  const flight = { mode: "sequence", legs: [{ mode: "capture", bodyId: "site-2", timeout: 100, onFailure: 2 },
    { mode: "burn", heading: Math.PI, power: 1, duration: 100 }, { mode: "coast", duration: 20 }] };
  const moduleId = ship.inventory.find(m => m.type === "capture").id;
  const moduleMissions = { [moduleId]: { mode: "capture", bodyId: "site-2" } };
  S.applyCommands(w, "a", { groups: [{ shipIds: [ship.id], flight, moduleMissions }] }, { assess: false });
  const draft = { duration: 100, groups: [{ shipIds: [wing.id], flight: { mode: "coast" } }] };
  const assess = groups => S.preview(w, "a", { duration: 100, groups },
    { horizon: 100, mandatorySafety: false }).paths.find(path => path.id === ship.id).surfaceAssessment;
  const standing = assess([]);
  assert.equal(standing.status, "impact");
  assert.deepEqual(assess(draft.groups), standing);
  assert.equal(S.validateCommands(w, "a", draft).valid, true, "unrelated standing impacts are displayed but do not deny an edit");
  const repeated = { ...draft, groups: [...draft.groups, { shipIds: [ship.id], flight, moduleMissions }] };
  assert.deepEqual(assess(repeated.groups), standing);
  assert.equal(S.validateCommands(w, "a", repeated).valid, true);
});
test("split receiver pictures share one physical forecast cargo per delivered origin", () => {
  const { w, ship, wing, track, command } = require("../tools/capture-diff-fixture.cjs").inputFixture(S, "scope-id");
  const F = require("../fleet-intelligence.js");
  F.ensure(ship).survey.mobile.tracks[0].fix.cargoOrigin = 1001;
  F.ensure(wing).survey = {};
  wing.x = ship.x + 100000;
  w.time = 1;
  F.settleBubbles(w);
  assert.equal(F.receiverPicture(ship), F.receiverPicture(wing));
  wing.x = ship.x + 190000;
  w.time = 2;
  F.settleBubbles(w);
  assert.notEqual(F.receiverPicture(ship), F.receiverPicture(wing));
  assert.ok(F.ensure(wing).survey.mobile.tracks.some(row => row.fix.cargoOrigin === 1001));
  command.groups = command.groups.filter(group => group.shipIds.includes(ship.id));
  assert.equal(Object.values(command.groups[0].moduleMissions)[0].cargoId, track.id);
  const forecast = S.preview(w, "a", command, { horizon: 40, mandatorySafety: false });
  S.applyCommands(w, "a", command, { assess: false });
  while (w.time < 40) {
    const dt = S.stepSize(w, 40 - w.time); S.moveShips(w, dt); S.afterStep(w, dt);
  }
  assert.ok(ship.captureReceipts?.[0]);
  assert.equal(forecast.paths.find(path => path.id === ship.id).milestones.pickupAt, ship.captureReceipts[0].at);
});
test("an isolated receiver cannot revive a settled origin as a competing local cargo fix", () => {
  const { w, ship, wing, track } = require("../tools/capture-diff-fixture.cjs").inputFixture(S, "scope-id");
  const Fleet = require("../fleet-intelligence.js");
  w.time = 6;
  w.rules.looseCaptureDwell = 10;
  ship.x = track.x;
  const local = Fleet.ensure(ship).survey, remote = Fleet.ensure(wing).survey;
  const live = local.mobile.tracks[0], settled = { ...live.fix,
    id: "local-settled", cargoOrigin: 1002, x: wing.x, epoch: 1, deliveredAt: 1 };
  local.mobile = { ...local.mobile, tracks: [live, { id: settled.id, fix: settled, lastReceivedAt: 1,
    settlement: { confirmedAt: 5, bodyId: "site-2" } }] };
  const installRemote = x => {
    const fix = { ...settled, id: "remote-private", ownerId: wing.id, x };
    remote.mobile = { ...remote.mobile, tracks: [{ id: fix.id, fix, lastReceivedAt: 1 }] };
  };
  const command = cargoId => ({ duration: 60, groups: [{ shipIds: [ship.id], flight: { mode: "capture", cargoId } }] });
  assert.throws(() => S.validateCommands(w, "a", command(settled.id), { assess: false }),
    e => e.issues?.some(issue => issue.code === "CARGO_FIX_REQUIRED"));
  S.applyCommands(w, "a", command(track.id), { assess: false });
  S.capture(w, 0);
  const preview = () => S.preview(w, "a", { duration: 60, groups: [] }, { horizon: 45, mandatorySafety: false });
  installRemote(wing.x);
  assert.equal(preview().paths.find(path => path.id === ship.id).milestones.pickupAt, 16);
  installRemote(ship.x);
  const forecast = preview();
  assert.equal(forecast.paths.find(path => path.id === ship.id).milestones.pickupAt, 16);
  assert.ok(forecast.paths.find(path => path.id === ship.id).milestones.pickups.every(row => row.targetId !== "remote-private"));
});
function aboardOrigin() {
  const { w, ship, track } = require("../tools/capture-diff-fixture.cjs").inputFixture(S, "public-sites");
  const Fleet = require("../fleet-intelligence.js");
  const task = { mode: "capture", cargoId: track.id };
  const report = { ...track, kind: "mobile", x: ship.x, cargoOrigin: 1001 };
  const survey = Fleet.ensure(ship).survey;
  const publish = at => { survey.mobile = { ...survey.mobile,
    tracks: [{ id: track.id, lastReceivedAt: at, fix: { ...report, epoch: at, deliveredAt: at } }] }; };
  w.rules.looseCaptureDwell = 4;
  w.relics = [{ kind: "drifting", pose: { x: ship.x, y: ship.y, vx: 0, vy: 0 } },
    { kind: "body", bodyId: "site-1" }];
  publish(0);
  S.applyCommands(w, "a", { groups: [{ shipIds: [ship.id], flight: task }] }, { assess: false });
  S.capture(w, 0); w.time = 4; S.capture(w, 4);
  assert.equal(ship.captureReceipts[0].at, 4);
  w.time = 6; publish(6);
  const flight = { mode: "sequence", legs: [{ ...task, timeout: 30, onFailure: 2 },
    { mode: "burn", heading: Math.PI, duration: 35, power: 1 }, { mode: "escape", heading: 0, duration: 30 }] };
  return { w, ship, flight };
}
test("captain clearance does not offer a fresh fix of cargo already aboard", () => {
  const { w, ship, flight } = aboardOrigin(), Safety = require("../captain-safety.js");
  const command = { duration: 110, groups: [{ shipIds: [ship.id], flight }] };
  assert.equal(S.preview(w, "a", command, { horizon: 110, mandatorySafety: false }).paths[0].surfaceAssessment.status,
    "clear-through-preview");
  const packet = S.Captains.observation(w, S, ship);
  assert.doesNotThrow(() => Safety.flightExposure(packet, { mode: "admission", flight, minHorizon: 110 }));
});
for (const kind of ["withdrawal", "payload evasion"]) test(`captain ${kind} retains aboard cargo origin in its return forecast`, t => {
  const { w, ship, flight } = aboardOrigin(), C = S.Captains, Orders = require("../captain-orders.js");
  S.applyCommands(w, "a", { groups: [{ shipIds: [ship.id], flight }] }, { assess: false });
  const spec = { quietSeconds: 1, maxAwaySeconds: 1, maxPauseSeconds: 120 };
  const response = kind === "withdrawal" ? { id: "retreat", when: "damage", minHpLoss: .1, orders: {},
    escape: { alternatives: [{ heading: 0, seconds: 1 }], sustainSeconds: 1, return: spec } } :
    { id: "retreat", when: "payload-threat", orders: {}, payloadDefense: { ...require("../captain-reflexes.js").payloadDefaults,
      laser: false, shield: false, evade: true, allowFlightChange: true, urgentThreatFallback: false,
      evadeSeconds: 1, power: 1, duration: 10, cooldown: 10, maxCount: 1,
      return: { ...spec, quietSeconds: 5, maxAwaySeconds: 30 } } };
  const program = Orders.compile({ responses: [response], authority: { systems: [], flightModes: ["burn", "sequence", "coast"],
    evasion: { maxBurnSeconds: 1, maxPower: 1, maxAwaySeconds: 120, maxCouplingLossSeconds: 120,
      maxObjectiveDelaySeconds: 120 } } }, ship);
  const reconstruct = S.forecastOwnCargo, worlds = [];
  t.mock.method(S, "forecastOwnCargo", (world, side, slots) => {
    const cargo = reconstruct(world, side, slots);
    if (world.time > w.time) worlds.push(cargo.relics);
    return cargo;
  });
  const { departurePreview } = C.policyView(w, S, ship, program, null, true).reflexes[0];
  assert.equal(departurePreview.return.status, "validated", JSON.stringify(departurePreview));
  assert.ok(worlds.length > 0, "assessed future own state");
  assert.ok(worlds.every(cargo => cargo.length === 1 && cargo[0].captureOrigin?.cargoOrigin === 1001),
    "return worlds account for the original relic in its occupied slot, not a second loose relic");
});
test("an isolated update cannot relocate shared-origin cargo or offer it again after own pickup", () => {
  const { w, ship, wing, track } = require("../tools/capture-diff-fixture.cjs").inputFixture(S, "scope-id");
  const F = require("../fleet-intelligence.js");
  F.ensure(ship).survey.mobile.tracks[0].fix.cargoOrigin = 1001;
  F.ensure(wing).survey = {};
  wing.x = ship.x + 100000; w.time = 1; F.settleBubbles(w);
  wing.x = ship.x + 190000; w.time = 2; F.settleBubbles(w);
  const survey = F.ensure(wing).survey, local = survey.mobile.tracks[0];
  assert.equal(local.fix.cargoOrigin, 1001);
  survey.mobile = { ...survey.mobile, tracks: [{ ...local, lastReceivedAt: 2,
    fix: { ...local.fix, x: wing.x, y: wing.y, epoch: 2, deliveredAt: 2 } }] };
  w.rules.looseCaptureDwell = 10;
  const task = { mode: "capture", cargoId: track.id };
  const primary = { groups: [{ shipIds: [ship.id], flight: task }] };
  ship.x = track.x;
  S.applyCommands(w, "a", primary, { assess: false });
  S.capture(w, 0);
  const preview = command => S.preview(w, "a", command, { horizon: 45, mandatorySafety: false });
  assert.equal(preview({ groups: [] }).paths.find(path => path.id === ship.id).milestones.pickupAt, 12);
  while (w.time < 12) {
    const dt = S.stepSize(w, 12 - w.time); S.moveShips(w, dt); S.afterStep(w, dt);
  }
  assert.equal(ship.captureReceipts[0].at, 12);
  const stale = { groups: [{ shipIds: [wing.id], flight: { ...task, cargoId: local.id } }] };
  assert.equal(preview(stale).paths.find(path => path.id === wing.id).milestones.pickupAt, null);
});
test("reissuing a completed capture starts a new instance and recovers the drop with the spare", () => {
  const { w, ship, track } = require("../tools/capture-diff-fixture.cjs").inputFixture(S, "survey-only");
  const F = require("../fleet-intelligence.js");
  w.rules.looseCaptureDwell = 4;
  const command = { groups: [{ shipIds: [ship.id], flight: { mode: "capture", cargoId: track.id } }] };
  const captureAt = at => { const dt = at - w.time; w.time = at; S.capture(w, dt); };
  S.applyCommands(w, "a", command, { assess: false });
  captureAt(0); captureAt(4);
  assert.equal(ship.captureReceipts[0].at, 4);
  const first = ship.inventory.find(m => m.id === ship.captureReceipts[0].moduleId);
  first.hp = 0;
  captureAt(5);
  assert.equal(w.relics[0].kind, "drifting");
  const entry = F.ensure(ship).survey.mobile.tracks[0];
  Object.assign(entry, { lastReceivedAt: 6, fix: { ...entry.fix, ...w.relics[0].pose, epoch: 6, deliveredAt: 6 } });
  w.time = 6;
  S.applyCommands(w, "a", command, { assess: false });
  captureAt(6); captureAt(10);
  assert.equal(w.relics[0].kind, "carried");
  assert.notEqual(w.relics[0].moduleId, first.id);
  assert.equal(ship.captureReceipts.at(-1).at, 10);
});
test("a forecast-time bubble join rebinds an origin to the receiver's new shared estimate", () => {
  const { w, ship, wing, track } = require("../tools/capture-diff-fixture.cjs").inputFixture(S, "scope-id");
  const F = require("../fleet-intelligence.js");
  w.rules.looseCaptureDwell = 4;
  wing.x = ship.x + 150001;
  wing.vx = -.25;
  for (const [hull, x] of [[ship, wing.x], [wing, wing.x + 200]]) {
    const survey = F.ensure(hull).survey, entry = survey.mobile.tracks[0];
    survey.mobile = { ...survey.mobile, tracks: [{ ...entry, fix: { ...entry.fix, x, cargoOrigin: 1001 } }] };
  }
  w.relics[0] = { kind: "drifting", pose: { x: wing.x, y: 0, vx: 0, vy: 0 } };
  w.relics[1] = { kind: "body", bodyId: "site-1" };
  const flight = { mode: "sequence", legs: [{ mode: "coast", duration: 8 },
    { mode: "capture", cargoId: track.id, timeout: 30 }] };
  const command = { duration: 60, groups: [{ shipIds: [wing.id], flight }] };
  const { paths } = S.preview(w, "a", command, { horizon: 45, mandatorySafety: false });
  S.applyCommands(w, "a", command, { assess: false });
  while (w.time < 13) {
    const dt = S.stepSize(w, 13 - w.time); S.moveShips(w, dt); S.afterStep(w, dt);
  }
  assert.equal(wing.captureReceipts?.[0]?.at, 12);
  assert.equal(paths.find(path => path.id === wing.id).milestones.pickupAt, 12);
});
test("resubmitting a live sequence validates from its coast after a completed translation", () => {
  const { w, ship } = require("../tools/capture-diff-fixture.cjs").inputFixture(S, "survey-only");
  Object.assign(ship, { layer: 2, x: 1e5, y: 1e5 });
  const flight = { mode: "sequence", legs: [{ mode: "crash-translate", toLayer: 1, timeout: 2 },
    { mode: "coast", duration: 60 }] };
  const command = { duration: 60, groups: [{ shipIds: [ship.id], flight }] };
  S.applyCommands(w, "a", command, { assess: false });
  S.moveShips(w, 1); S.afterStep(w, 1);
  S.activeFlight(ship, ship.flight, w.bodies, w.time);
  assert.equal(ship.layer, 1);
  assert.equal(ship.flightProgress.index, 1);
  assert.equal(S.validateCommands(w, "a", { duration: 60, groups: [] }).valid, true);
  assert.equal(S.validateCommands(w, "a", command).valid, true);
  const revision = ship.flightRevision;
  S.applyCommands(w, "a", command, { assess: false });
  assert.equal(ship.flightRevision, revision);
});
const { names: lifecycleModes, lifecycleInvariant } = require("../tools/flight-lifecycle-fixture.cjs");
for (const mode of lifecycleModes) test(`standing flight lifecycle: ${mode}`, () => {
  const { outcomes } = lifecycleInvariant(S, require("../fleet-intelligence.js"), 37, mode);
  for (const [state, matches] of Object.entries(outcomes)) assert.ok(matches, `${mode}: ${state}`);
});
test("the rollout window follows a capture mission assigned to a separation child", () => {
  const { w, ship } = require("../tools/capture-diff-fixture.cjs").inputFixture(S, "public-sites");
  Object.assign(w.rules, { excavationDwell: 4, captureDwell: 4 });
  const childId = "a-child", extractor = ship.inventory.find(m => m.type === "capture").id;
  const orders = S.Captains.commandFor(ship.id, { separations: [{ childId,
    moduleIds: [ship.inventory.find(m => m.type === "drive").id, extractor],
    orders: { moduleMissions: { [extractor]: { mode: "capture", bodyId: "site-2" } } } }] });
  const result = S.preview(w, "a", { ...orders, duration: 120 }, { horizon: 2, mandatorySafety: false });
  const child = result.paths.find(path => path.id === childId);
  assert.ok(child.surfaceAssessment.through >= 120);
  assert.equal(S.preview(w, "a", orders, { horizon: 120, mandatorySafety: false })
    .paths.find(path => path.id === childId).milestones.pickups[0].assumes, "relic-present");
});
test("commander clearance rejects unforked extractor edits and flight edits with retained tasks", () => {
  const { inputFixture } = require("../tools/capture-diff-fixture.cjs");
  const task = { mode: "capture", bodyId: "site-2" };
  for (const retained of [false, true]) {
    const { w, ship } = inputFixture(S, "public-sites");
    const moduleId = ship.inventory.find(m => m.type === "capture").id;
    const moduleMissions = { [moduleId]: task };
    const flight = { mode: "sequence", legs: [{ mode: "coast", duration: 5 },
      { mode: "burn", heading: Math.PI, duration: 5, power: 1 }] };
    if (retained) {
      Object.assign(w.rules, { excavationDwell: 1, captureDwell: 1 });
      S.applyCommands(w, "a", { groups: [{ shipIds: [ship.id], moduleMissions }] }, { assess: false });
    } else ship.vx = -2;
    const command = { duration: 60, groups: [{ shipIds: [ship.id], ...(retained ? { flight } : { moduleMissions }) }] };
    const preview = S.preview(w, "a", command, { horizon: 60, mandatorySafety: false });
    const path = preview.paths.find(p => p.id === ship.id);
    assert.equal(path.surfaceAssessment.status, "impact");
    const at = path.surfaceAssessment.hazard?.time ?? path.failure.time;
    assert.throws(() => S.validateCommands(w, "a", command), error =>
      error.issues?.some(issue => issue.code === "PREDICTED_SURFACE_IMPACT" && issue.predictedTime === at));
  }
});
test("display length cannot change commander or captain clearance for the same orders", () => {
  const { w, ship } = require("../tools/capture-diff-fixture.cjs").inputFixture(S, "public-sites");
  const Safety = require("../captain-safety.js");
  Object.assign(w.rules, { excavationDwell: 4, captureDwell: 4 });
  const task = { mode: "capture", bodyId: "site-2", timeout: 23 };
  for (const unsafe of [true, false]) {
    const flight = { mode: "sequence", legs: [task, unsafe ?
      { mode: "burn", heading: Math.PI, duration: 5, power: 1 } : { mode: "coast", duration: 5 }] };
    const command = { groups: [{ shipIds: [ship.id], flight }] };
    const verdict = (run, field) => {
      try { run(); return null; }
      catch (error) {
        const impact = error.issues?.find(row => row.code === "PREDICTED_SURFACE_IMPACT");
        if (!impact) throw error;
        return impact[field];
      }
    };
    const admitted = verdict(() => S.validateCommands(w, "a", command), "predictedTime");
    const packet = S.Captains.observation(w, S, ship);
    assert.equal(verdict(() => Safety.flightExposure(packet, { mode: "admission", flight }), "time"), admitted);
    assert.equal(Number.isFinite(admitted), unsafe);
    for (const horizon of [1, 10, 28, 60, 900, 1200]) {
      const { paths: [path] } = S.preview(w, "a", command, { horizon, mandatorySafety: false });
      assert.equal(path.surfaceAssessment.hazard?.time ?? null, admitted, `horizon ${horizon}`);
    }
  }
});
test("a merged bubble does not apply a cargo pickup to an unrelated track with the same label", () => {
  const Fleet = require("../fleet-intelligence.js");
  const { w, ship, wing, track } = require("../tools/capture-diff-fixture.cjs").inputFixture(S, "scope-id");
  const [origin, otherOrigin] = [4294967299, 8589934595];
  Fleet.ensure(ship).survey.mobile.tracks[0].fix.cargoOrigin = origin;
  Fleet.ensure(wing).survey.mobile.tracks[0].fix.cargoOrigin = otherOrigin;
  w.rules.looseCaptureDwell = 10;
  ship.x = track.x;
  const task = { mode: "capture", cargoId: track.id };
  const order = hull => S.applyCommands(w, "a", { groups: [{ shipIds: [hull.id], flight: task }] }, { assess: false });
  order(wing);
  S.capture(w, 0); w.time = 10; S.capture(w, 10);
  assert.equal(wing.captureReceipts.at(-1).at, 10);
  wing.x = ship.x + 10000;
  w.time = 21;
  Fleet.settleBubbles(w);
  order(ship);
  S.capture(w, 0);
  const forecast = S.preview(w, "a", { groups: [] }, { horizon: 30, mandatorySafety: false });
  w.time = 31; S.capture(w, 10);
  assert.equal(ship.captureReceipts.at(-1).at, 31);
  assert.equal(forecast.paths.find(row => row.id === ship.id).milestones.pickupAt, 31);
  const picture = Fleet.ensure(ship), [row] = picture.survey.mobile.tracks;
  (picture.contactAliases ||= {})[track.id] = "cargo-remapped";
  row.id = "cargo-remapped";
  // An alias must not duplicate cargo still aboard.
  S.applyCommands(w, "a", { groups: [{ shipIds: [ship.id], flight: { mode: "coast" },
    moduleMissions: { [ship.inventory.filter(m => m.type === "capture")[1].id]: task } }] }, { assess: false });
  const next = S.preview(w, "a", { groups: [] }, { horizon: 30, mandatorySafety: false });
  assert.equal(next.paths.find(row => row.id === ship.id).milestones.pickupAt, null);
});
test("async preview yields while propagating an old ordered cargo fix", async () => {
  const Fleet = require("../fleet-intelligence.js");
  const { w, ship } = require("../tools/capture-diff-fixture.cjs").inputFixture(S, "public-sites");
  w.time = 86400 * 10;
  const id = "old-cargo";
  Fleet.ensure(ship).survey = { mobile: { tracks: [{ id, lastReceivedAt: 0,
    fix: { kind: "mobile", id, x: 2000, y: 0, vx: 0, vy: 0, epoch: 0 } }] } };
  let beats = 0, immediate;
  const beat = () => { beats++; immediate = setImmediate(beat); };
  immediate = setImmediate(beat);
  try {
    await S.previewAsync(w, "a", orders({ mode: "capture", cargoId: id }), { horizon: 1, mandatorySafety: false });
    assert.ok(beats > 1, `${beats} event-loop turns during preview`);
  } finally { clearImmediate(immediate); }
});
test("the selected browser forecast shows clearance and the capture assumption", () => {
  const { readFileSync } = require("node:fs"), { runInNewContext } = require("node:vm");
  const source = readFileSync(require.resolve("../system.js"), "utf8");
  const uiFunction = name => source.match(new RegExp(`^  function ${name}\\(.*?^  }`, "ms"))[0];
  const warning = { code: "PREDICTED_SURFACE_IMPACT", message: "Surface impact predicted." };
  const state = { groups: [{ flight: { mode: "coast" }, shipIds: ["a-1"] }], selected: new Set(["a-1"]),
    reconfigure: [], invalidDrafts: new Set(), previewWarnings: [warning, { shipId: "a-2" }], standingWarnings: [{ shipId: "a-1" }] };
  const { selectedForecastWarnings, forecastSummary } = runInNewContext(
    ["changedCourses", "currentDraftWarnings", "selectedForecastWarnings", "forecastSummary"].map(uiFunction)
      .concat("({ selectedForecastWarnings, forecastSummary })").join("\n"),
    { state, number: n => Number(n.toFixed(2)).toString() });
  const result = { start: 4, end: 84, paths: [{ id: "a-1", status: "arrived", milestones: { pickupAt: 20, pickups: [{ assumes: "relic-present" }] },
    surfaceAssessment: { status: "impact", hazard: { time: 44.93 } } },
  { id: "a-2", status: "arrived", surfaceAssessment: { status: "clear-through-preview", through: 84 } }] };
  assert.deepEqual(Array.from(selectedForecastWarnings()), [warning]);
  state.previewing = true;
  assert.deepEqual(Array.from(selectedForecastWarnings()), [], "a pending edit has neither the old draft nor its standing warning");
  assert.doesNotMatch(forecastSummary("Draft", result), /a-2/);
  assert.match(forecastSummary("Draft", result), /impact.*40\.93 s/i);
  assert.match(forecastSummary("Draft", result), /assumes relic present/);
  result.paths[0].surfaceAssessment = { status: "clear-through-preview", through: 54 };
  assert.match(forecastSummary("Draft", result), /clear.*50 s/i);
});
test("seeded pickup forecasts match the executed coast into a surface", () => {
  const { surfaceScenario } = require("../tools/capture-diff-fixture.cjs");
  const { ahead, preview, captain, execution } = surfaceScenario(S, require("../captain-safety.js"), 51, 19);
  assert.equal(ahead, "match");
  assert.equal(preview, "match");
  assert.equal(captain, "match");
  assert.ok(execution.at > 390 && execution.at < 410);
});
test("forecast and execution settle pickup at the same fractional dwell deadline", () => {
  const { w, ship, command } = require("../tools/capture-diff-fixture.cjs").inputFixture(S, "public-sites");
  w.time = 12.15;
  Object.assign(w.rules, { excavationDwell: 2, captureDwell: 2 });
  S.applyCommands(w, "a", command, { assess: false });
  S.capture(w, 0);
  const forecast = S.preview(w, "a", { groups: [] }, { horizon: 30, mandatorySafety: false });
  assert.equal(forecast.paths[0].milestones.pickupAt, 16.15);
  const dt = S.stepSize(w, 30);
  S.moveShips(w, dt); S.afterStep(w, dt);
  assert.equal(ship.captureReceipts[0].at, 16.15);
});
test("an ordered loose relic's impact resets forecast excavation like execution", () => {
  const { w, ship, command, track } = require("../tools/capture-diff-fixture.cjs").inputFixture(S, "public-sites");
  const Fleet = require("../fleet-intelligence.js");
  Object.assign(w.rules, { excavationDwell: 10, captureDwell: 2, looseCaptureSpeed: 1 });
  const pose = { x: 101010, y: 0, vx: -5, vy: 0 };
  Object.assign(Fleet.ensure(ship).survey.mobile.tracks[0].fix, pose);
  w.relics[1].pose = pose;
  w.sites = { "site-2": { excavation: 8 } };
  const slot = ship.inventory.filter(module => module.type === "capture")[1];
  command.groups[0].moduleMissions = { [slot.id]: { mode: "capture", cargoId: track.id } };
  S.applyCommands(w, "a", command, { assess: false });
  S.capture(w, 0);
  const forecast = S.preview(w, "a", { groups: [] }, { horizon: 30, mandatorySafety: false });
  while (w.time < 30) {
    const dt = S.stepSize(w, 30 - w.time);
    S.moveShips(w, dt); S.afterStep(w, dt);
  }
  assert.equal(ship.captureReceipts[0].at, 12);
  assert.equal(forecast.paths[0].milestones.pickupAt, ship.captureReceipts[0].at);
});
test("retasking the sole extractor at second 299 does not forecast a pickup or surface impact", () => {
  const { surfaceScenario } = require("../tools/capture-diff-fixture.cjs");
  const { ahead, preview, captain, execution } = surfaceScenario(S, require("../captain-safety.js"), 51, 19, true);
  assert.equal(execution.at, null);
  assert.equal(ahead, "match");
  assert.equal(preview, "match");
  assert.equal(captain, "match");
});
test("captain validation accepts a cargo fix fused from six delivered EM bearings without a combat contact", async () => {
  const { w, ship, intel } = require("./fixtures/mobile-watermark.cjs").receiverFixture();
  const Safety = require("../captain-safety.js"), C = S.Captains;
  ship.inventory.push({ id: `${ship.id}:probe-extractor`, type: "capture", hp: 1, mass: 1 });
  C.assign(ship, { ...C.standingOrders(), authority: { flightModes: ["capture"], systems: [] } });
  const packet = { ...C.observation(w, S, ship), standingOrders: ship.captain.program, actions: [] };
  assert.equal(intel.bearings.length, 6);
  const [{ id: cargoId }] = packet.intelligence.survey.mobile.tracks;
  assert.ok(!packet.contacts.some(c => c.id === cargoId));
  assert.deepEqual(await C.decisionTools(w, S, ship, packet).validate({ flight: { mode: "capture", cargoId } }), { valid: true });
  const { fix, lastReceivedAt } = packet.intelligence.survey.mobile.tracks[0];
  const alternate = S.clone(packet);
  alternate.intelligence.survey.mobile.tracks.push(
    { id: "bearing-only", lastReceivedAt },
    { id: "future", fix, lastReceivedAt, deliveredAt: packet.time + 1 },
    { id: "settled", fix, lastReceivedAt, settlement: { confirmedAt: packet.time } },
    { id: "bad-range", fix: { ...fix, positionSigma: -1 }, lastReceivedAt });
  alternate.contacts.push({ ...fix, id: cargoId, kind: "cargo", layer: 0, deliveredAt: packet.time });
  const projected = Safety.planningWorld(alternate).intel[ship.side].contacts.filter(c => c.kind === "cargo");
  assert.deepEqual(projected.map(c => [c.id, c.deliveredAt]), [[cargoId, packet.time]]);
});
test("a draft for the second public site does not turn excess hypotheses into an empty search", () => {
  const { w, ship, command } = require("../tools/capture-diff-fixture.cjs").inputFixture(S, "public-sites");
  const opts = { horizon: 3940, mandatorySafety: false };
  const draft = S.preview(w, "a", command, opts).paths[0];
  const alternate = S.clone(w);
  alternate.relics[0].bodyId = "site-1";
  assert.deepEqual(S.preview(alternate, "a", command, opts).paths[0].milestones, draft.milestones);
  const opposingCarrier = alternate.ships.find(hull => hull.side === "b");
  alternate.relics[0] = { kind: "carried", moduleId: opposingCarrier.inventory.find(m => m.type === "capture").id };
  assert.deepEqual(S.preview(alternate, "a", command, opts).paths[0].milestones, draft.milestones);
  S.applyCommands(w, "a", command, { assess: false });
  const standing = S.preview(w, "a", { groups: [] }, opts).paths[0];
  assert.equal(standing.id, ship.id);
  assert.equal(standing.milestones.pickupAt, 3910);
  assert.equal(draft.milestones.pickupAt, standing.milestones.pickupAt);
  assert.notEqual(draft.operationReadiness.stage, "no-relic-found");
});
test("a strategic-only mobile fix cannot divert an isolated hull's surveyed capture", () => {
  const { w, ship, track } = require("../tools/capture-diff-fixture.cjs").inputFixture(S, "public-sites");
  Object.assign(w.rules, { excavationDwell: 2, captureDwell: 2 });
  w.intel.a.fix = { ...track, kind: "mobile" };
  const flight = { mode: "sequence", legs: [{ mode: "capture", bodyId: "site-2", timeout: 60 },
    { mode: "escape", heading: 0, duration: 10 }] };
  const command = { groups: [{ shipIds: [ship.id], flight }] };
  const [path] = S.preview(w, "a", command, { horizon: 45, mandatorySafety: false }).paths;
  S.applyCommands(w, "a", command, { assess: false });
  while (w.time < 45 && ship.alive) {
    const dt = S.stepSize(w, 45 - w.time); S.moveShips(w, dt); S.afterStep(w, dt);
  }
  assert.ok(path.milestones.pickupAt > 0);
  assert.equal(ship.captureReceipts[0].at, path.milestones.pickupAt);
  assert.deepEqual(ship.flightProgress.transitions, path.transitions);
});
test("hidden absence does not change the preview; execution still follows the empty-search fallback", () => {
  const { w, ship } = require("../tools/capture-diff-fixture.cjs").inputFixture(S, "public-sites");
  Object.assign(w.rules, { excavationDwell: 4, captureDwell: 4 });
  const flight = { mode: "sequence", legs: [{ mode: "capture", bodyId: "site-2", timeout: 100, onFailure: 2 },
    { mode: "burn", heading: Math.PI, power: 1, duration: 100 }, { mode: "coast", duration: 20 }] };
  const command = { groups: [{ shipIds: [ship.id], flight }] }, options = { horizon: 100, mandatorySafety: false };
  const predict = () => S.preview(w, "a", command, options);
  const present = predict();
  w.relics[0].bodyId = "site-1";
  assert.deepEqual(predict(), present);
  assert.equal(present.assumes, "relic-present");
  assert.ok(present.paths[0].milestones.pickupAt < present.end);
  S.applyCommands(w, "a", command, { assess: false });
  while (w.time < 100 && ship.alive) {
    const dt = S.stepSize(w, 100 - w.time); S.moveShips(w, dt); S.afterStep(w, dt);
  }
  assert.equal(ship.flightProgress.fallbacks[0].failure.targetReason, "no-relic-found");
  assert.equal(ship.captureReceipts?.length ?? 0, 0);
});
test("coasting extractor settles a qualified receiver-only cargo task in execution", () => {
  const { w, ship, track } = require("../tools/capture-diff-fixture.cjs").inputFixture(S, "survey-only");
  const moduleId = ship.inventory.find(m => m.type === "capture").id;
  w.intel.a.fix = { kind: "body", bodyId: "site-2", epoch: 0 };
  const command = { groups: [{ shipIds: [ship.id], moduleMissions: { [moduleId]: { mode: "capture", cargoId: track.id } } }] };
  assert.equal(S.preview(w, "a", command, { horizon: 70, mandatorySafety: false }).paths[0].milestones.pickupAt, 30);
  S.applyCommands(w, "a", command, { assess: false });
  while (w.time < 70) { const dt = S.stepSize(w, 70 - w.time); S.moveShips(w, dt); S.afterStep(w, dt); }
  assert.equal(w.relics[0].moduleId, moduleId);
  assert.equal(ship.flight.mode, "coast");
});
test("a received settlement retires the retained cargo contact until newer evidence reopens it", () => {
  const F = require("../fleet-intelligence.js");
  const { w, ship, command, track } = require("../tools/capture-diff-fixture.cjs").inputFixture(S, "survey-only");
  w.time = 12;
  const picture = F.ensure(ship), row = picture.survey.mobile.tracks[0];
  picture.contacts[track.id] = track;
  w.intel.a.contacts.push(track);
  row.settlement = { bodyId: "site-2", confirmedAt: 10 };
  picture.contacts[track.id] = { ...track, deliveredAt: 11 };
  assert.throws(() => S.validateCommands(w, "a", command, { assess: false }),
    error => error.issues?.some(issue => issue.code === "CARGO_FIX_REQUIRED"));
  row.lastReceivedAt = 11;
  row.fix = { ...row.fix, epoch: 11 };
  assert.equal(S.validateCommands(w, "a", command, { assess: false }).valid, true);
});
test("v20 validates cargo from the authoritative bubble picture and keeps colliding IDs private", () => {
  const F = require("../fleet-intelligence.js");
  const { w, ship, wing, command, track } = require("../tools/capture-diff-fixture.cjs").inputFixture(S, "scope-id");
  assert.notEqual(F.receiverPicture(ship), F.receiverPicture(wing));
  delete ship.receivedIntel.survey;
  assert.equal(F.snapshot(ship).survey.mobile.tracks[0].id, track.id);
  const opts = { horizon: 70, mandatorySafety: false };
  for (const ships of [w.ships, [...w.ships].reverse()]) {
    const world = { ...w, ships };
    assert.equal(S.validateCommands(world, "a", command, { assess: false }).valid, true);
    const paths = S.preview(world, "a", command, opts).paths;
    for (const id of [ship.id, wing.id])
      assert.equal(paths.find(p => p.id === id).milestones.pickupAt, 30);
  }
});
test("a distant ally's search cannot remove site B from a qualified forecast", () => {
  const { w, ship, wing, command } = require("../tools/capture-diff-fixture.cjs").inputFixture(S, "public-sites");
  const ally = { ...S.clone(wing), id: "a-distant", side: "a", layer: 0, x: -350000, y: 0, vx: 0, vy: 0 };
  ally.inventory = ally.inventory.map(m => ({ ...m, id: `${m.id}-distant` }));
  delete ally.receivedIntel;
  w.ships.push(ally);
  w.objectives.score.b = 1;
  Object.assign(w.rules, { excavationDwell: 20, captureDwell: 7 });
  command.groups.unshift({ shipIds: [ally.id], flight: { mode: "capture", bodyId: "site-1" } });
  const paths = S.preview(w, "a", command, { horizon: 65, mandatorySafety: false }).paths;
  assert.equal(paths.find(p => p.id === ally.id).milestones.pickupAt, null);
  assert.deepEqual(paths.find(p => p.id === ship.id).milestones.pickups.map(row => [row.at, row.assumes]),
    [[37, "relic-present"]]);
});
test("a second mobile report and an occupied slot do not establish which loose objective is real", () => {
  const F = require("../fleet-intelligence.js");
  const { w, ship, command, track } = require("../tools/capture-diff-fixture.cjs").inputFixture(S, "survey-only");
  const [loaded] = ship.inventory.filter(m => m.type === "capture");
  w.objectives.score.b = 1;
  w.relics[0].pose.x = ship.x;
  w.relics[1] = { kind: "carried", moduleId: loaded.id, carrierId: ship.id };
  const tracks = F.receiverPicture(ship).survey.mobile.tracks;
  Object.assign(tracks[0].fix, { x: ship.x, positionSigma: 3000 });
  tracks.push({ id: "cargo-other", lastReceivedAt: 0, fix: { ...tracks[0].fix, x: ship.x + 10000 } });
  const path = S.preview(w, "a", command, { horizon: 70, mandatorySafety: false }).paths[0];
  assert.deepEqual(path.milestones.pickups.map(row => [row.at, row.targetId, row.assumes]),
    [[30, track.id, "relic-present"]]);
  S.applyCommands(w, "a", command, { assess: false });
  while (w.time < 70) { const dt = S.stepSize(w, 70 - w.time); S.moveShips(w, dt); S.afterStep(w, dt); }
  assert.equal(ship.captureReceipts[0].at, 30);
});
test("continuous sequence escape can forecast extraction without a horizon warning", () => {
  const w = world(), ship = w.ships[0], cap = ship.inventory.find(m => m.type === "capture");
  Object.assign(ship, { layer: 0, x: S.RULES.outerRadius - 1000, y: 0, vx: 100, vy: 0, carryingRelic: true });
  Object.assign(S.relics(w)[0], { kind: "carried", carrierId: ship.id, moduleId: cap.id });
  const before = S.clone(w);
  const forecast = S.preview(w, "a", orders({ mode: "sequence", legs: [
    { mode: "burn", heading: 0, power: .5, duration: 1 }, { mode: "escape", heading: 0 },
  ] }), { horizon: 30 }), path = forecast.paths[0];
  assert.ok(path.extraction.time < forecast.end);
  assert.equal(path.status, "running");
  assert.equal(path.horizonLimited, false);
  assert.equal(path.previewCoverage.status, "continuing-control");
  assert.equal(forecast.warnings.some(w => w.code === "PREVIEW_HORIZON_LIMIT"), false);
  assert.equal(forecast.notices?.some(w => w.code === "PREVIEW_HORIZON_LIMIT") ?? false, false);
  assert.deepEqual(w, before, "Read-only preview must preserve standing clocks and cargo.");
});
test("unreached preview goals are informational while actual forecast failures remain failures", () => {
  const w = world(), command = orders({ mode: "sequence", legs: [
    { mode: "coast", duration: 120 },
    { mode: "waypoint", layer: 0, point: { x: 6000000, y: 0, vx: 0, vy: 0 }, timeout: 600 },
  ] });
  const forecast = S.preview(w, "a", command, { horizon: 30 });
  assert.equal(forecast.paths[0].horizonLimited, true);
  assert.equal(forecast.paths[0].previewCoverage.status, "not-reached-within-preview");
  const notice = forecast.notices.find(n => n.code === "PREVIEW_HORIZON_LIMIT");
  assert.equal(notice.severity, "info");
  assert.match(notice.message, /No failure was predicted.*separate from.*turn duration/);
  assert.equal(forecast.warnings.some(w => w.code === notice.code), false);
  const failed = S.preview(w, "a", orders({ mode: "sequence", legs: [
    { mode: "waypoint", layer: 0, point: { x: 6000000, y: 0, vx: 0, vy: 0 }, timeout: 1 },
  ] }), { horizon: 30 });
  assert.ok(failed.paths[0].failure);
  assert.equal(failed.paths[0].previewCoverage.status, "predicted-failure");
  assert.equal(failed.paths[0].horizonLimited, false);
});
test("a low-orbit body change forecasts the actual impacts; an explicit escape clears the departure body", () => {
  const w = S.create(27319, 2908689486, { relicCount: 1, victoryTarget: 1 });
  require("./helpers/historical-gravity.cjs")(w);
  // Keep the authored local departure poses/velocities as v17 moves their origin's macro ephemeris.
  const fixtures = [
    { id: "a-2", x: 2144757.0289883246, y: -397403.4529434384, vx: 17.407552188967365, vy: 94.32140130212845,
      modules: { drive: 4, sensor: 7 }, target: "planet-2" },
    { id: "a-4", x: 2144438.768622223, y: -397584.08137214876, vx: 18.463304667158727, vy: 92.78915688446045,
      modules: { drive: 3, sensor: 9, laser: 3, shield: 1 }, target: "planet-2-moon-2" },
    { id: "a-5", x: 2144441.1940143392, y: -397588.8655617411, vx: 18.0285815794873, vy: 92.78668391460337,
      modules: { drive: 3, sensor: 9, laser: 3, shield: 1 }, target: "planet-2-moon-2" },
  ];
  for (const side of ["a", "b"]) {
    const plan = S.initialPlan(side, w.entryBearings[side], w.arrival);
    if (side === "a") plan.ships = fixtures.map((f, i) => ({ ...plan.ships[i], id: f.id, modules: f.modules }));
    else plan.ships = plan.ships.slice(0, 1);
    S.deploy(w, side, plan);
  }
  w.time = 29021.668476597344;
  const priorGeometry = w.bodies.map(b => b.parentId ? { ...b, orbitRadius: b.orbitRadius * 2 } : b);
  const prior = S.bodyPose(priorGeometry, "planet-2-moon-1", w.time);
  const current = S.bodyPose(w.bodies, "planet-2-moon-1", w.time);
  for (const f of fixtures) Object.assign(w.ships.find(s => s.id === f.id), {
    x: f.x + current.x - prior.x, y: f.y + current.y - prior.y,
    vx: f.vx + current.vx - prior.vx, vy: f.vy + current.vy - prior.vy });
  const simulate = (state, seconds) => {
    const end = state.time + seconds;
    while (state.time < end - 1e-8) {
      const dt = S.stepSize(state, end - state.time);
      S.moveShips(state, dt); state.time += dt;
    }
  };
  const command = { duration: 300, groups: fixtures.map(f => ({ shipIds: [f.id],
    flight: { mode: "rendezvous", bodyId: f.target } })) };
  const forecast = S.preview(w, "a", command, { horizon: 300 });
  for (const f of fixtures) {
    const path = forecast.paths.find(p => p.id === f.id);
    assert.equal(path.collision, true);
    assert.equal(path.failure.code, "PREDICTED_SURFACE_IMPACT");
    assert.equal(path.failure.bodyId, "planet-2-moon-1");
    assert.ok(path.failure.recovery);
    assert.ok(forecast.warnings.some(w => w.shipId === f.id && w.code === "PREDICTED_SURFACE_IMPACT"));
  }
  assert.throws(() => S.validateCommands(w, "a", command), e => e.issues.length === fixtures.length &&
    e.issues.every(i => i.code === "PREDICTED_SURFACE_IMPACT" && i.forecastHorizon === command.duration));
  const crash = S.clone(w);
  S.applyCommands(crash, "a", command, { assess: false }); simulate(crash, 60);
  assert.equal(crash.events.filter(e => e.type === "surface-impact").length, 3);
  assert.ok(crash.ships.filter(s => s.side === "a").every(s => !s.alive));
  const escape = { groups: fixtures.map(f => {
    const target = S.bodyPose(w.bodies, f.target, w.time);
    const ship = w.ships.find(s => s.id === f.id);
    return { shipIds: [f.id], flight: { mode: "escape", heading: Math.atan2(target.y - ship.y, target.x - ship.x) } };
  }) };
  assert.ok(S.preview(w, "a", escape, { horizon: 900 }).paths.every(p => !p.collision));
  S.applyCommands(w, "a", escape); simulate(w, 900);
  const origin = w.bodies.find(b => b.id === "planet-2-moon-1"), p = S.bodyPose(w.bodies, origin.id, w.time);
  for (const s of w.ships.filter(s => s.side === "a")) {
    assert.equal(s.alive, true);
    assert.ok(Math.hypot(s.x - p.x, s.y - p.y) - origin.radius > 10000);
  }
});
test("multiple burns start and stop at exact strategic boundaries and match own preview", async () => {
  const w = world(), ship = w.ships[0], a = S.acceleration(ship), cmd = orders(manoeuvres(), 60);
  const forecast = S.preview(w, "a", cmd).paths[0];
  S.applyCommands(w, "a", cmd); await S.advance(w, 60);
  assert.equal(ship.flightProgress.status, "complete");
  assert.deepEqual(ship.flightProgress.transitions.map(t => t.time), [2, 5, 7, 11]);
  assert.ok(Math.abs(ship.vy - 3 * a) < 1e-4);
  for (const key of ["x", "y", "vx", "vy"]) assert.ok(Math.abs(ship[key] - forecast.points.at(-1)[key]) < 1e-6, key);
  assert.ok(forecast.points.some(p => p.time === 2 && p.mode === "burn"));
  assert.ok(forecast.points.some(p => p.time === 5 && p.mode === "coast"));
});
test("cross-turn and system-only edits preserve clocks; explicit flight replacement restarts", async () => {
  const w = world(), flight = manoeuvres();
  flight.legs[0].duration = 90;
  const cmd = orders(flight, 60);
  S.applyCommands(w, "a", cmd); await S.advance(w, 60);
  const progress = S.clone(w.ships[0].flightProgress);
  S.applyCommands(w, "a", { groups: [{ shipIds: ["a-1"], systems: { sensor: { active: false } } }] });
  assert.deepEqual(w.ships[0].flightProgress, progress);
  await S.advance(w, 60);
  assert.deepEqual(w.ships[0].flightProgress.transitions.map(t => t.time), [90, 93, 95, 99]);
  S.applyCommands(w, "a", cmd);
  assert.equal(w.ships[0].flightProgress.index, 0);
  assert.equal(w.ships[0].flightProgress.startedAt, 120);
});
test("invalid legs produce actionable per-leg diagnostics and cannot partially apply", () => {
  const w = world(), before = S.clone(w);
  const cmd = orders({ mode: "sequence", legs: [
    { mode: "burn", power: 2, heading: 0, duration: 5 }, { mode: "intercept", contactId: "not-delivered", timeout: 60 },
  ] });
  assert.throws(() => S.applyCommands(w, "a", cmd), error => {
    assert.equal(error.code, "INVALID_COMMAND"); assert.equal(error.issues.length, 2);
    assert.equal(error.issues[0].legIndex, 0); assert.equal(error.issues[0].max, 1);
    assert.equal(error.issues[1].legIndex, 1); assert.equal(error.issues[1].code, "RANGED_CONTACT_REQUIRED");
    assert.ok(error.issues.every(i => i.path.startsWith("groups[0].flight.legs[") && i.recovery)); return true;
  });
  assert.deepEqual(w, before);
});
test("unknown ships and malformed groups do not hide independent flight and systems issues", () => {
  const w = S.create(1573, 12, { relicCount: 1, victoryTarget: 1 });
  for (const side of ["a", "b"]) S.deploy(w, side, S.initialPlan(side, w.entryBearings[side], w.arrival));
  const before = S.clone(w);
  const command = { groups: [
    { shipIds: ["b-1"], flight: { mode: "coast" } },
    null,
    { shipIds: ["a-1"], flight: { mode: "sequence", legs: [
      { mode: "burn", heading: 0, power: 2, duration: 1 },
      { mode: "intercept", contactId: "unknown", timeout: 30 },
    ] } },
    { shipIds: ["a-2"], systems: null, flight: { mode: "burn", heading: 0, power: -1, duration: 2 } },
    { shipIds: ["a-3"], systems: { deceiver: { groups: {} } } },
    { shipIds: ["a-4"], systems: { sensor: { mode: "track", targetId: "unknown-body" } } },
    { shipIds: ["a-1"], flight: { mode: "coast" } },
  ] };
  for (const fn of [S.validateCommands, S.applyCommands, S.preview]) assert.throws(() => fn(w, "a", command), error => {
    assert.equal(error.code, "INVALID_COMMAND");
    assert.equal(error.issues.length, 9);
    assert.deepEqual(error.issues.map(i => i.code), ["INVALID_OWN_SHIP", "COMMAND_SHAPE", "FIELD_RANGE",
      "RANGED_CONTACT_REQUIRED", "COMMAND_SHAPE", "FIELD_RANGE", "TYPED_FIELD", "RECEIVER_TARGET_REQUIRED", "DUPLICATE_SHIP"]);
    assert.ok(error.issues.every(i => i.path.startsWith("groups[") && i.recovery));
    assert.equal(error.issues[2].shipId, "a-1"); assert.equal(error.issues[2].legIndex, 0);
    assert.equal(error.issues[3].legIndex, 1);
    assert.equal(error.issues[6].path, "groups[4].systems.deceiver.groups");
    assert.equal(error.issues[7].path, "groups[5].systems.sensor.targetId");
    assert.equal(error.issues[7].targetId, "unknown-body");
    return true;
  });
  assert.deepEqual(w, before);
});
test("deployment defaults optional controls and validates installed task-group shapes before using them", () => {
  const w = S.create(1573, 12, { relicCount: 1, victoryTarget: 1 }), plan = S.initialPlan("a", w.entryBearings.a, w.arrival), before = S.clone(w);
  const optional = S.clone(plan);
  delete optional.ships[0].systems.navigation;
  delete optional.ships[0].systems.shield;
  assert.equal(S.validateDeployment(w, "a", optional).valid, true);
  for (const [modify, path] of [
    [p => delete p.ships[0].systems, "plan.ships[0].systems.sensor"],
    [p => p.ships[0].systems.shield.mode = "invalid", "plan.ships[0].systems.shield.mode"],
    [p => p.ships[0].systems.deceiver.groups = {}, "plan.ships[0].systems.deceiver.groups"],
    [p => p.ships[0].systems.deceiver.groups = [null], "plan.ships[0].systems.deceiver.groups[0]"],
    [p => p.ships[0].systems.sensor.groups = [{ id: "survey", name: "Survey", mode: "fixed" }], "plan.ships[0].systems.sensor.groups[0].moduleIds"],
  ]) {
    const invalid = S.clone(plan); modify(invalid);
    assert.throws(() => S.deploy(w, "a", invalid), error => {
      assert.equal(error.status, 400); assert.equal(error.code, "INVALID_COMMAND");
      assert.equal(error.issues[0].path, path); assert.equal(error.issues[0].shipId, "a-1");
      assert.ok(error.issues[0].recovery); assert.doesNotMatch(error.message, /undefined|not iterable|Cannot read/); return true;
    });
    assert.deepEqual(w, before);
  }
  for (const invalid of [null, [], {}, { ...plan, ships: [null] }, { ...plan, ships: [{ ...plan.ships[0], modules: null }] }])
    assert.throws(() => S.validateDeployment(w, "a", invalid), error => error.code === "INVALID_COMMAND" && !!error.issues[0].recovery);
  assert.equal(S.validateDeployment(w, "a", plan).spent, 75);
});
test("unachieved goals report measured residuals rather than silently running later burns", () => {
  const w = world(), before = S.clone(w);
  const cmd = orders({ mode: "sequence", legs: [
    { mode: "waypoint", point: { x: 6000000, y: 0, vx: 0, vy: 0 }, timeout: 10 },
    { mode: "burn", power: 1, heading: Math.PI, duration: 5 },
  ] });
  assert.throws(() => S.validateCommands(w, "a", cmd), error => {
    const issue = error.issues[0];
    assert.equal(issue.code, "PREDICTED_GOAL_TIMEOUT"); assert.equal(issue.legIndex, 0);
    assert.ok(issue.positionError > 1900000); assert.ok(issue.acceleration > 0);
    assert.equal(issue.goal.mode, "waypoint");
    assert.ok(issue.best.positionError > 1900000);
    assert.equal(issue.best.tolerance.position, 10);
    assert.equal(issue.predictedTime, 10);
    assert.equal(issue.forecastHorizon, 10);
    assert.match(issue.recovery, /timeout/); return true;
  });
  assert.deepEqual(w, before);
});
test("delivered-cargo capture goals without a body or extraction report acquisition only", () => {
  const w = world(), ship = w.ships[0];
  delete ship.extraction;
  const goal = S.flightGoal(ship, { mode: "capture", cargoId: "cargo-1", startedAt: 0 }, w.bodies, 0, [], null);
  assert.equal(goal.reached, false);
  assert.equal(goal.excavationRemaining, undefined);
  assert.equal(goal.operationStatus, undefined);
});
test("orbit immediately before same-body capture completes at capture-ready geometry, not precision-orbit tolerance", () => {
  const w = world(), ship = w.ships[0], body = w.bodies.find(b => b.id === w.relic.bodyId);
  const pose = S.bodyPose(w.bodies, body.id, 0), radius = body.radius + 95;
  Object.assign(ship, { layer: 0, x: pose.x + radius, y: pose.y, vx: pose.vx,
    vy: pose.vy + Math.sqrt(body.mu / radius) });
  const orbit = { mode: "orbit", bodyId: body.id, altitude: 80, timeout: 20 };
  assert.equal(S.flightGoal(ship, orbit, w.bodies, 0, [], null).reached, false);
  const flight = { mode: "sequence", startedAt: 0, legs: [orbit, { mode: "capture", bodyId: body.id, timeout: 4000 }] };
  assert.equal(S.activeFlight(ship, flight, w.bodies, 0).mode, "capture");
  assert.equal(ship.flightProgress.index, 1);
  assert.equal(ship.flightProgress.transitions[0].time, 0);
  for (const change of [{ arrivalAngle: Math.PI }, { altitude: 400 }]) {
    delete ship.flightProgress;
    const strict = { ...flight, legs: [{ ...orbit, ...change }, flight.legs[1]] };
    assert.equal(S.activeFlight(ship, strict, w.bodies, 0).mode, "orbit");
    assert.equal(ship.flightProgress.index, 0, "explicit phase and out-of-band orbit goals remain strict");
  }
  delete ship.flightProgress;
  ship.layer = 2;
  assert.equal(S.activeFlight(ship, flight, w.bodies, 0).mode, "orbit");
  assert.equal(ship.flightProgress.goal.altitude, null);
  ship.layer = 0;
  delete ship.flightProgress;
  w.intel.a.bodyEvidence = { [body.id]: { bodyId: body.id, status: "surveyed", epoch: 0 } };
  assert.throws(() => S.validateCommands(w, "a", orders({ mode: "sequence",
    legs: [{ ...orbit, arrivalAngle: Math.PI, timeout: 1 }, { ...flight.legs[1], timeout: 10 }] })), error => {
    const issue = error.issues[0];
    assert.equal(issue.code, "PREDICTED_GOAL_TIMEOUT");
    assert.equal(issue.shipId, ship.id); assert.equal(issue.legIndex, 0);
    assert.equal(issue.goal.bodyId, body.id);
    assert.ok(issue.best.altitudeError > issue.best.tolerance.altitude);
    assert.ok(issue.best.angleError > issue.best.tolerance.angle);
    assert.equal(issue.predictedTime, 1); assert.equal(issue.requestedHorizon, 11);
    assert.match(issue.recovery, /capture directly/); return true;
  });
  ship.vx += 10;
  assert.equal(S.activeFlight(ship, flight, w.bodies, 0).mode, "orbit", "capture-ready still requires the real speed limit");
});
test("forecasts stop at finite simulated match limits instead of stalling clocks on long capture sequences", () => {
  const w = S.create(1573, 73, { scenario: "skirmish-v2", budget: 25 });
  for (const side of ["a", "b"]) S.deploy(w, side, S.observe(w, side).plan);
  const ship = w.ships.find(s => s.side === "b" && s.inventory.some(m => m.type === "capture"));
  const command = { groups: [{ shipIds: [ship.id], flight: { mode: "sequence", legs: [
    { mode: "orbit", bodyId: w.skirmish.bodyId, timeout: 1200 },
    { mode: "capture", bodyId: w.skirmish.bodyId, timeout: 3000 },
  ] } }] };
  const before = S.clone(w);
  const validation = S.validateCommands(w, "b", command);
  assert.ok(validation.valid);
  assert.equal(validation.forecastCoverage.reason, "simulated-time-limit");
  assert.ok(validation.warnings.some(w => w.code === "FORECAST_TIME_LIMIT"));
  const preview = S.preview(w, "b", command, { horizon: 4200 });
  assert.equal(preview.end, 1350);
  assert.equal(preview.stopReason, "simulated-time-limit");
  assert.equal(preview.forecastHorizon, 1350);
  assert.ok(preview.warnings.some(w => w.code === "FORECAST_TIME_LIMIT"));
  assert.deepEqual(w, before);
});
test("capture forecasts use public skirmish head-start work, not hidden current site progress", () => {
  const w = S.create(1573, 73, { scenario: "skirmish-v2", budget: 25 });
  for (const side of ["a", "b"]) S.deploy(w, side, S.observe(w, side).plan);
  const ship = w.ships.find(s => s.side === "a" && s.inventory.some(m => m.type === "capture"));
  const command = { groups: [{ shipIds: [ship.id], flight: { mode: "capture", bodyId: w.skirmish.bodyId } }] };
  const forecast = S.preview(w, "a", command, { horizon: 1100 });
  assert.ok(forecast.paths[0].milestones.pickupAt >= 950 && forecast.paths[0].milestones.pickupAt < 990);
  w.sites[w.skirmish.bodyId].excavation = 3500;
  assert.deepEqual(S.preview(w, "a", command, { horizon: 1100 }), forecast);
});
test("achieve orbit then burn waits for the specified geometry, not a guessed timestamp", () => {
  const w = world(), ship = w.ships[0], body = w.bodies.find(b => b.id === w.relic.bodyId);
  const p = S.bodyPose(w.bodies, body.id, 0), speed = Math.sqrt(body.mu / (body.radius + 80));
  Object.assign(ship, { x: p.x + body.radius + 80, y: p.y, vx: p.vx, vy: p.vy + speed });
  const cmd = orders({ mode: "sequence", legs: [
    { mode: "orbit", bodyId: body.id, altitude: 80, arrivalAngle: 0, timeout: 20 },
    { mode: "burn", heading: 0, power: 0.5, duration: 2 },
  ] });
  S.validateCommands(w, "a", cmd); S.applyCommands(w, "a", cmd);
  assert.equal(ship.flightProgress.index, 1);
  assert.equal(ship.flightProgress.transitions[0].time, 0);
  const goal = S.flightGoal(ship, { ...cmd.groups[0].flight.legs[0], arrivalAngle: Math.PI }, w.bodies, 0, [], null);
  assert.equal(goal.reached, false); assert.ok(goal.angleError > 3);
});
test("hardware loss fails the running sequence visibly without executing later legs", async () => {
  const w = world(); S.applyCommands(w, "a", orders(manoeuvres()));
  for (const m of w.ships[0].inventory) if (m.type === "drive") m.hp = 0;
  await S.advance(w, 60);
  assert.equal(w.ships[0].flightProgress.status, "failed");
  assert.equal(w.ships[0].flightProgress.failure.code, "PROPULSION_LOST");
  assert.equal(w.events.filter(e => e.type === "flight-plan-failed").length, 1);
});
test("a standing station hold whose drives all fail coasts with a private PROPULSION_LOST failure", async () => {
  const w = world(), ship = w.ships[0], body = w.bodies.find(b => b.id === w.relic.bodyId);
  const p = S.bodyPose(w.bodies, body.id, 0);
  Object.assign(ship, { x: p.x + body.radius + 1000, y: p.y, vx: p.vx, vy: p.vy });
  S.applyCommands(w, "a", orders({ mode: "orbit", bodyId: body.id, altitude: 1000, arrivalAngle: 0, hold: "station" }));
  await S.advance(w, 60);
  assert.notEqual(ship.flightProgress.status, "failed");
  for (const m of ship.inventory) if (m.type === "drive") m.hp = 0;
  await S.advance(w, 60);
  assert.equal(ship.flightProgress.status, "failed");
  assert.equal(ship.flightProgress.failure.code, "PROPULSION_LOST");
  assert.equal(S.activeFlight(ship, ship.flight, w.bodies, w.time).mode, "coast");
  assert.equal(w.events.filter(e => e.type === "flight-plan-failed" && e.shipId === ship.id).length, 1);
});
test("goal validation ignores other ships' failed standing plans and assesses the complete replacement command", () => {
  const w = world(), ship = w.ships[0], stranded = S.clone(ship);
  stranded.id = "a-stranded";
  stranded.inventory = stranded.inventory.map(m => ({ ...m, id: m.id.replace(ship.id, stranded.id), hp: m.type === "drive" ? 0 : m.hp }));
  stranded.flight = { mode: "sequence", startedAt: 0, legs: [{ mode: "burn", heading: 0, power: 1, duration: 2 }] };
  S.activeFlight(stranded, stranded.flight, w.bodies, w.time);
  w.ships.push(stranded);
  const goal = { mode: "sequence", legs: [{ mode: "waypoint", point: { x: ship.x, y: ship.y, vx: 0, vy: 0 }, timeout: 1 },
    { mode: "coast" }] };
  for (const alive of [true, false]) for (const replacement of [false, true]) {
    stranded.alive = alive;
    const cmd = { groups: [
      ...(replacement && alive ? [{ shipIds: [stranded.id], flight: { mode: "coast" } }] : []),
      { shipIds: [ship.id], flight: goal },
    ] };
    const before = S.clone(w);
    const validation = S.validateCommands(w, "a", cmd);
    assert.deepEqual(validation.forecast.map(p => p.shipId), [ship.id]);
    assert.deepEqual(w, before);
    const copy = S.clone(w); S.applyCommands(copy, "a", cmd);
    if (replacement && alive) assert.equal(copy.ships.find(s => s.id === stranded.id).flight.mode, "coast");
  }
  stranded.alive = true;
  const invalid = { groups: [{ shipIds: [ship.id], flight: { mode: "coast" } },
    { shipIds: [stranded.id], flight: { mode: "burn", heading: 0, power: 1, duration: 2 } }] };
  const before = S.clone(w);
  assert.throws(() => S.applyCommands(w, "a", invalid), e => e.issues[0].code === "NO_PROPULSION" &&
    e.issues[0].shipId === stranded.id && e.issues[0].path === "groups[1].flight.mode");
  assert.deepEqual(w, before);
});
test("group goal failures retain the correct submitted ship, group and leg without partial mutation", () => {
  const w = world(), other = S.clone(w.ships[0]); other.id = "a-other"; w.ships.push(other);
  const cmd = { groups: [{ shipIds: ["a-other"], flight: { mode: "coast" } }, { shipIds: ["a-1"],
    flight: { mode: "sequence", legs: [{ mode: "coast", duration: 1 },
      { mode: "waypoint", point: { x: 6000000, y: 0, vx: 0, vy: 0 }, timeout: 1 }] } }] };
  const before = S.clone(w);
  assert.throws(() => S.applyCommands(w, "a", cmd), e => e.issues.length === 1 &&
    e.issues[0].code === "PREDICTED_GOAL_TIMEOUT" && e.issues[0].shipId === "a-1" &&
    e.issues[0].legIndex === 1 && e.issues[0].path === "groups[1].flight.legs[1]" && !!e.issues[0].recovery);
  assert.deepEqual(w, before);
});
test("tactical sequences survive a paused native save with the same clocks and thrust", async () => {
  const w = world(), [a, b] = w.ships;
  Object.assign(b, { x: a.x + 1000, y: 0, vx: 10, vy: 0 });
  S.applyCommands(w, "a", orders(manoeuvres(), 60));
  await B.enter(w, S, [[a.id, b.id]]); await S.advance(w, 60);
  const restored = await restoreBoundary(w);
  await S.advance(w, 60); await S.advance(restored, 60);
  assert.deepEqual(restored, w);
  assert.deepEqual(a.flightProgress.transitions.map(t => t.time), [2, 5, 7, 11]);
  assert.ok(Math.abs(a.vy - 3 * S.acceleration(a)) < 0.01);
});
test("native guidance steers to the receiver's survey-only cargo fix", async () => {
  const { inputFixture } = require("../tools/capture-diff-fixture.cjs");
  const { w, ship, track } = inputFixture(S, "survey-only");
  const mobile = require("../fleet-intelligence.js").ensure(ship).survey.mobile;
  mobile.tracks[0].fix.x += 200;
  w.relics[0].pose.x = mobile.tracks[0].fix.x;
  const from = ship.x;
  S.applyCommands(w, "a", { groups: [{ shipIds: [ship.id], flight: { mode: "capture", cargoId: track.id } }] }, { assess: false });
  await B.enter(w, S, [[ship.id]]);
  await B.advance(w, S, 10);
  assert.ok(ship.x > from + 5);
  assert.equal(w.intel.a.contacts.some(contact => contact.id === track.id), false);
});
test("private long-horizon forecasts do not consume hidden enemy state or relic placement", () => {
  const w = world(), cmd = orders(manoeuvres()), before = S.clone(w);
  const a = S.preview(w, "a", cmd, { horizon: 3600 });
  assert.deepEqual(w, before); assert.equal(a.end, 3600);
  w.relic.bodyId = "planet-1-moon-1";
  Object.assign(w.ships[1], { x: w.ships[0].x + 2, y: 0, vx: 0, vy: 0 });
  assert.deepEqual(S.preview(w, "a", cmd, { horizon: 3600 }), a);
});
test("capture-then-extract is conditional on actual pickup and interrupts tactical rollout without replay drift", async () => {
  const w = world(), [a, b] = w.ships, body = w.bodies.find(b => b.id === w.relic.bodyId);
  const p = S.bodyPose(w.bodies, body.id, 0), speed = Math.sqrt(body.mu / (body.radius + 80));
  Object.assign(a, { x: p.x + body.radius + 80, y: p.y, vx: p.vx, vy: p.vy + speed });
  Object.assign(b, { x: p.x + body.radius + 3000, y: p.y, vx: p.vx, vy: p.vy });
  w.intel.a.fix = { kind: "body", bodyId: body.id };
  w.sites[body.id] = { excavation: S.RULES.excavationDwell, lastWorkedAt: 0 };
  a.extraction = { bodyId: body.id, excavation: S.RULES.excavationDwell, active: true, lastAt: 0, coupling: S.RULES.captureDwell - 20 };
  S.applyCommands(w, "a", orders({ mode: "sequence", legs: [
    { mode: "capture", bodyId: body.id, timeout: S.RULES.excavationDwell + S.RULES.captureDwell + 700 }, { mode: "escape", heading: 0 },
  ] }, 60));
  a.extraction = { bodyId: body.id, excavation: S.RULES.excavationDwell, active: true, lastAt: 0, coupling: S.RULES.captureDwell - 20 };
  a.inventory.find(m => m.type === "capture").captureState.extraction = S.clone(a.extraction);
  assert.equal(a.flightProgress.index, 0); assert.equal(w.relic.kind, "body", "validation does not actually capture");
  for (const ship of w.ships) ship.systems.sensor.mode = "off";
  await B.enter(w, S, [[a.id, b.id]]); await S.advance(w, 60);
  assert.equal(w.relic.carrierId, a.id); assert.equal(a.flightProgress.index, 1);
  assert.equal(w.time, 60);
  assert.ok(a.flightProgress.transitions[0].time < 30, "Pickup keeps its physical epoch inside the commander window.");
  const restored = await restoreBoundary(w);
  await S.advance(w, 60); await S.advance(restored, 60);
  assert.deepEqual(restored, w);
});
test("intercept position prediction uses target motion rather than requested arrival velocity", () => {
  const w = world(), ship = w.ships[0];
  const contacts = [{ id: "track", kind: "track", epoch: 0, x: ship.x + 100, y: ship.y, vx: 10, vy: 0 }];
  w.intel.a.contacts = contacts;
  const f = { mode: "intercept", contactId: "track", approachBearing: 0, range: 100, relativeSpeed: 20 };
  const target = S.flightTarget(f, w.bodies, 10, contacts, null);
  assert.equal(target.x, ship.x + 300); assert.equal(target.vx, -10); assert.equal(target.motionVx, 10);
  const impossible = { ...f, approachBearing: Math.PI, relativeSpeed: 600 };
  assert.throws(() => S.validateCommands(w, "a", orders(impossible)), error => error.issues[0].code === "UNREACHABLE_RELATIVE_VELOCITY");
});
test("new delivered fixes interrupt long rollouts without leaking the other side's evidence", async () => {
  const w = world();
  const body = w.bodies.find(b => b.id === w.relic.bodyId), p = S.bodyPose(w.bodies, body.id, 0);
  Object.assign(w.ships[0], { x: p.x + 25000, y: p.y, vx: p.vx, vy: p.vy });
  Object.assign(w.ships[0].systems.sensor, { mode: "fixed", heading: Math.PI, width: .7 });
  for (const s of w.ships.filter(s => s.side === "b")) s.systems.sensor.mode = "off";
  for (let i = 0; i < 5 && !w.intel.a.fix; i++) await S.advance(w, 3600);
  const a = S.observe(w, "a"), b = S.observe(w, "b");
  assert.ok(w.time < 3600); assert.ok(a.relic.fix);
  assert.ok(a.rollout.causes.some(c => c.reason === "relic-fix"));
  assert.equal(b.relic.fix, null);
  assert.deepEqual(b.rollout.causes.map(c => c.reason), ["other-side-decision"]);
  assert.equal(JSON.stringify(b.rollout).includes(a.relic.fix.bodyId), false);
  const pausedAt = w.time;
  await S.advance(w, 60);
  assert.equal(w.time, pausedAt + 60, "updating the same fix must not repeatedly interrupt");
});
test("terminal outcome is public while own-carrier location is exact and remote estimates stay labelled", () => {
  const w = world(), a = w.ships[0];
  w.relic = { kind: "carried", carrierId: a.id, moduleId: a.inventory.find(m => m.type === "capture").id };
  w.intel.a.fix = { kind: "mobile", x: a.x + 900, y: a.y, vx: 0, vy: 0, epoch: 0, positionSigma: 990 };
  const own = S.observe(w, "a");
  assert.equal(own.relic.location.kind, "own-carrier"); assert.equal(own.relic.location.x, a.x);
  assert.equal(own.relic.location.positionSigma, 0); assert.equal(own.relic.fix.positionSigma, 990);
  a.x = S.RULES.outerRadius + 1; a.y = 0; S.capture(w, 0);
  const other = S.observe(w, "b");
  assert.equal(other.outcome.reason, "relic-extracted"); assert.equal(other.outcome.winner, "a");
  assert.equal(other.events.some(e => e.type === "relic-extracted"), false);
});
test("delivered beacon changes trim tactical rollout and survive a paused native save", async () => {
  const w = world(), a = w.ships[0], b = w.ships[1];
  Object.assign(b, { x: a.x + 6000, y: a.y, vx: 0, vy: 0 });
  await B.enter(w, S, [[a.id, b.id]]);
  w.pendingReports.push({ type: "beacon", side: "a", availableAt: 2,
    data: { observerId: a.id, x: a.x, y: a.y, receivedAt: 1, anchored: false, bearing: 0, sigma: 0.001 } });
  await S.advance(w, 60);
  assert.equal(w.time, 60);
  assert.ok(S.observe(w, "a").rollout.causes.some(c => c.reason === "beacon-state-changed"));
  assert.deepEqual(S.observe(w, "b").rollout.causes.map(c => c.reason), ["other-side-decision"]);
  const restored = await restoreBoundary(w);
  await S.advance(w, 60); await S.advance(restored, 60);
  assert.deepEqual(restored, w);
});
test("body-bound capture stops visibly when delivered mobile evidence invalidates its target", async () => {
  const w = world(), a = w.ships[0], body = w.bodies.find(b => b.id === w.relic.bodyId), p = S.bodyPose(w.bodies, body.id, 0);
  Object.assign(a, { x: p.x + body.radius + 80, y: p.y, vx: p.vx, vy: p.vy + Math.sqrt(body.mu / (body.radius + 80)) });
  w.intel.a.fix = { kind: "body", bodyId: body.id };
  S.applyCommands(w, "a", orders({ mode: "sequence", legs: [
    { mode: "capture", bodyId: body.id, timeout: S.RULES.excavationDwell + S.RULES.captureDwell + 700 }, { mode: "escape", heading: 0 },
  ] }));
  w.intel.a.fix = { kind: "mobile", x: a.x + 10000, y: a.y, vx: 10, vy: 0, epoch: w.time };
  await S.advance(w, 60);
  assert.equal(a.flightProgress.failure.code, "CAPTURE_TARGET_MOVED");
  assert.ok(S.observe(w, "a").rollout.causes.some(c => c.reason === "flight-plan-failed"));
  assert.equal(a.flightProgress.index, 0);
});
test("malformed empty-shaped commands are rejected rather than treated as coast", () => {
  const w = world();
  for (const value of [[], 42, false, "", { groups: null }, { groups: false }, { duration: null }])
    assert.throws(() => S.validateCommands(w, "a", value), error => error.code === "INVALID_COMMAND" && !!error.issues[0].recovery);
});
test("own extraction forecast and formation diagnostics use permitted geometry only", () => {
  const w = world(), a = w.ships[0];
  a.x = S.RULES.outerRadius - 3000; a.y = 0; a.vx = 100; a.vy = 0; a.carryingRelic = true;
  w.relic = { kind: "carried", carrierId: a.id, moduleId: a.inventory.find(m => m.type === "capture").id };
  const escort = S.clone(a); escort.id = "a-escort"; escort.y = 4000; escort.carryingRelic = false; w.ships.push(escort);
  const preview = S.preview(w, "a", { duration: 60, groups: [] });
  const extraction = preview.paths[0].extraction;
  assert.ok(extraction.time > 29 && extraction.time < 31); assert.equal(extraction.conditional, false);
  assert.ok(Math.abs(Math.hypot(extraction.x, extraction.y) - S.RULES.outerRadius) < 1e-6);
  assert.equal(preview.coordination.length, 1);
  assert.ok(preview.coordination[0].finalSeparation > 3900);
  assert.equal(preview.coordination[0].withinLaserDistanceAtEnd, false);
});
