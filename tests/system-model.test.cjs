"use strict";
const restoreBoundary = require("./helpers/native-boundary.cjs");
const test = require("node:test"), assert = require("node:assert/strict");
const S = require("../system-model.js"), B = require("../system-battle.js"), P = require("../system-policy.js");
const FleetIntel = require("../fleet-intelligence.js");
function installIntel(w, ship, { contacts, contactAliases = {} }) {
  FleetIntel.settleBubbles(w);
  const picture = FleetIntel.ensure(ship);
  for (const [id, contact] of Object.entries(contacts)) FleetIntel.setContact(picture, id, { ...contact });
  for (const [id, alias] of Object.entries(contactAliases)) FleetIntel.setAlias(picture, id, alias);
}
function world(options = {}, ownHullCount = 1) {
  const w = S.create(1573, 12, { rulesVersion: 21, relicCount: 1, victoryTarget: 1, ...options });
  for (const side of ["a", "b"]) {
    const p = S.initialPlan(side, w.entryBearings[side], w.arrival); p.ships = p.ships.slice(0, side === "a" ? ownHullCount : 1);
    S.deploy(w, side, p);
  }
  return w;
}
function place(w, ship, bodyId, altitude = 80, speed = 0) {
  const b = w.bodies.find(b => b.id === bodyId), p = S.bodyPose(w.bodies, bodyId, w.time);
  Object.assign(ship, { layer: 0, x: p.x + b.radius + altitude, y: p.y, vx: p.vx, vy: p.vy + speed });
}
function captureSite(w, ship, bodyId, surveyed = true) {
  FleetIntel.settleBubbles(w);
  if (surveyed) FleetIntel.ensureSurvey(ship).fix = { kind: "body", bodyId, epoch: w.time };
  S.applyCommands(w, ship.side, { groups: [{ shipIds: [ship.id], flight: { mode: "capture", bodyId } }] }, { assess: false });
}
test("full-circle sensor, shield and jammer orders accept rounded widths and install exact arcs", () => {
  const w = world(), ship = w.ships.find(s => s.side === "a"), full = 2 * Math.PI;
  for (const type of ["sensor", "shield", "deceiver"])
    if (!ship.inventory.some(m => m.type === type))
      ship.inventory.push({ id: `${ship.id}:${type}-test`, type, hp: 35, maxHp: 35, mass: 1 });
  const moduleId = type => ship.inventory.find(m => m.type === type).id;
  const { normalizeDeployment } = require("../play-commands.js");
  const { defaultOrders } = require("../game-model.js");
  const plan = S.initialPlan("a", w.entryBearings.a, w.arrival);
  plan.ships[0].systems.sensor.width = 6.29;
  assert.equal(normalizeDeployment(plan, defaultOrders()).ships[0].systems.sensor.width, full);
  assert.equal(plan.ships[0].systems.sensor.width, 6.29);

  const { groups: _groups, ...search } = ship.systems.sensor;
  const command = width => ({ groups: [{ shipIds: [ship.id], systems: {
    sensor: { width, groups: [{ ...search, id: "search", name: "Search",
      moduleIds: ship.inventory.filter(m => m.type === "sensor").map(m => m.id), policy: "coverage", width, focusWidth: width }] },
    shield: { width },
    deceiver: { width, effect: "jam", signalTargetId: "self" },
  }, moduleMissions: { [moduleId("shield")]: { width } } }] });
  for (const width of [6.2832, 6.29]) {
    const order = command(width);
    S.applyCommands(w, "a", order, { assess: false });
    const { sensor, shield, deceiver } = ship.systems;
    assert.deepEqual([sensor.width, sensor.groups[0].width, sensor.groups[0].focusWidth,
      shield.width, deceiver.width, ship.inventory.find(m => m.id === moduleId("shield")).mission.width],
    Array(6).fill(full));
    assert.equal(order.groups[0].systems.sensor.groups[0].width, width);
  }
  for (const width of [6.5, 7, -1, NaN])
    assert.throws(() => S.validateCommands(w, "a", command(width), { assess: false }), { code: "INVALID_COMMAND" });
});

test("G37 quiet none with an empty deceiver group list validates and installs without fabricated group membership", () => {
  const w = world(), ship = w.ships.find(s => s.side === "a");
  ship.inventory.push({ id: "quiet-deceiver", type: "deceiver", hp: 35, maxHp: 35, mass: 1 });
  ship.systems.deceiver = { mode: "fixed", heading: 0, width: .5, effect: "jam", signalTargetId: "self",
    groups: [{ id: "old-jam", moduleIds: ["quiet-deceiver"], mode: "fixed", heading: 0, width: .5, effect: "jam" }] };
  const command = { groups: [{ shipIds: [ship.id], systems: { deceiver: { effect: "none", groups: [] } } }] };
  const before = S.clone(w), input = structuredClone(command);
  assert.equal(S.validateCommands(w, "a", command, { assess: false }).valid, true);
  assert.deepEqual(w, before); assert.deepEqual(command, input);
  S.applyCommands(w, "a", command, { assess: false });
  assert.equal(ship.systems.deceiver.effect, "none");
  assert.equal(ship.systems.deceiver.groups, undefined);
  assert.equal(require("../play-commands.js").moduleSettings(ship, ship.inventory.at(-1)).effect, "none");
  const active = { groups: [{ shipIds: [ship.id], systems: { deceiver: { effect: "jam", groups: [] } } }] };
  assert.throws(() => S.validateCommands(w, "a", active, { assess: false }), /group/i, "Active uncovered groups still fail.");
});
test("clearing sensor and jammer groups restores active hull inheritance and removes per-module pointing owners", () => {
  const w = world(), ship = w.ships.find(s => s.side === "a");
  const { moduleSettings } = require("../play-commands.js");
  for (const type of ["sensor", "deceiver"]) {
    const modules = ship.inventory.filter(m => m.type === type);
    for (let i = modules.length; i < 2; i++) {
      const m = { id: `${ship.id}:regroup-${type}-${i}`, type, hp: 35, maxHp: 35, mass: 1 };
      modules.push(m); ship.inventory.push(m);
    }
    const apply = patch => S.applyCommands(w, "a", { groups: [{ shipIds: [ship.id], ...patch }] }, { assess: false });
    const active = type === "deceiver" ? { effect: "jam", signalTargetId: "self" } : { active: true };
    apply({ moduleMissions: Object.fromEntries(modules.map((m, i) => [m.id,
      { ...active, mode: "fixed", heading: 1 + i / 10, width: .5 }])) });
    assert.ok(ship.systems[type].groups.length > 1);
    const command = { groups: [{ shipIds: [ship.id], systems: { [type]: { ...moduleSettings(ship, modules[0]), groups: null } },
      moduleMissions: Object.fromEntries(modules.map(m => [m.id, null])) }] };
    assert.equal(S.validateCommands(w, "a", command, { assess: false }).valid, true);
    S.applyCommands(w, "a", command, { assess: false });
    assert.equal(ship.systems[type].groups, undefined);
    for (const m of modules) {
      assert.equal(moduleSettings(ship, m).heading, 1);
      assert.equal(m.missionOwners?.heading, undefined);
    }
  }
});
test("G32 strike preview retains first arming and closest delivered-estimate approach through completion", () => {
  const w = world(), ship = w.ships.find(s => s.side === "a");
  Object.assign(ship, { layer: 2, x: 1000000, y: 0, vx: 30, vy: 0 });
  ship.inventory.push({ id: "preview-payload", type: "warhead", hp: 35, maxHp: 35, mass: 1 });
  const track = { id: "target", ownerId: ship.id, kind: "track", layer: 2,
    x: ship.x + 600, y: ship.y, vx: 0, vy: 0, epoch: 0, measurementEpoch: 0, deliveredAt: 0,
    positionSigma: .1, velocitySigma: .01, observations: 10 };
  installIntel(w, ship, { contacts: { target: track } });
  const before = S.clone(w);
  for (const arm of ["terminal", "immediate"]) {
    const result = S.preview(w, "a", { groups: [{ shipIds: [ship.id],
      flight: { mode: "strike", contactId: "target", arm, armRange: 100, horizon: 60, coastSeconds: 5,
        emergencyPower: true } }] }, { horizon: 90 });
    const path = result.paths.find(p => p.id === ship.id), gate = path.strikeForecast;
    assert.ok(Number.isFinite(gate.armedAt), JSON.stringify(gate));
    assert.ok(gate.closestEstimate.rangeKm < 100);
    assert.equal(gate.closestEstimate.observedAt, 0);
    assert.ok(gate.assessedThrough >= gate.armedAt);
    assert.equal(gate.startedAt, 5);
    assert.ok(gate.armedAt >= 5.5, "coasting never arms the payload");
    assert.equal(path.terminalReadiness.arming.forecastArmedAt, gate.armedAt);
    assert.equal(path.surfaceAssessment.status, "no-layer-0-segment");
    if (arm === "immediate") assert.equal(gate.armedAt, gate.startedAt + .5);
    else assert.ok(gate.armedAt > .5);
  }
  assert.deepEqual(w, before, "Forecasting changes neither physics nor player evidence.");
});
test("escape selects a public outward heading and brakeFirst installs a rated relative-velocity burn", () => {
  const w = world(), ship = w.ships[0], body = w.bodies.find(b => b.id === w.relic.bodyId);
  place(w, ship, body.id, 1800, 40);
  const at = w.time, { bodyClearEscapeHeading, brakingEstimate } = require("../play-commands.js");
  const heading = bodyClearEscapeHeading(ship, w.bodies, at);
  assert.ok(Number.isFinite(heading));
  const order = flight => S.applyCommands(w, "a", { groups: [{ shipIds: [ship.id], flight }] }, { assess: false });
  order({ mode: "escape" });
  assert.equal(ship.flight.heading, heading);
  const estimate = brakingEstimate(ship, S.bodyPose(w.bodies, body.id, at));
  assert.ok(estimate.minimumBrakingSeconds > 0);
  order({ mode: "station", bodyId: body.id, brakeFirst: true, offset: { x: 2000, y: 500 } });
  const [burn, station] = ship.flight.legs;
  assert.deepEqual(burn, { mode: "burn", power: 1, duration: Math.round(estimate.minimumBrakingSeconds * 20) / 20,
    heading: estimate.brakingHeadingRad });
  assert.equal(station.mode, "station");
  assert.equal(station.bodyId, body.id);
  assert.deepEqual(station.offset, { x: 2000, y: 500 });
});
test("G31 preview preserves the freshest shared-site work despite later destroyed hulls and stops at the completion clock", () => {
  const w = world(), a = w.ships[0], id = w.relic.bodyId;
  w.time = 350.25; place(w, a, id); captureSite(w, a, id);
  w.sites[id] = { excavation: 3132, lastWorkedAt: w.time };
  S.capture(w, 0);
  a.extraction = { bodyId: id, active: true, lastAt: w.time, excavation: 3132, requiredExcavation: 3600,
    coupling: 0, requiredCoupling: 300, complete: false };
  const dead = S.clone(a);
  dead.id = "dead-worker"; dead.alive = false; dead.extraction.excavation = 3070;
  w.ships.push(dead);
  const before = structuredClone(w);
  const path = S.preview(w, "a", { groups: [] }, { horizon: 800 }).paths.find(p => p.id === a.id);
  assert.ok(Math.abs(path.milestones.pickupAt - 1118.25) < 1e-8);
  assert.ok(Math.abs(path.phases.operation.earliestCompletionAt - path.milestones.pickupAt) < 1e-8);
  assert.equal(path.milestones.captureGeometryAt, path.captureApproach.captureReady.epoch);
  assert.deepEqual(w, before);
  w.ships.pop();
  const alone = S.preview(w, "a", { groups: [] }, { horizon: 800 }).paths.find(p => p.id === a.id);
  assert.deepEqual(path.milestones, alone.milestones, "Stale hull order cannot change the site forecast.");
});
test("G31 orbit geometry milestones agree with capture readiness before a capture leg or task starts", () => {
  const w = world(), a = w.ships[0], body = w.bodies.find(b => b.kind === "moon");
  for (const altitude of [80, 1200]) {
    place(w, a, body.id, altitude);
    const path = S.preview(w, "a", { groups: [{ shipIds: [a.id],
      flight: { mode: "orbit", bodyId: body.id, altitude: 80 } }] }, { horizon: 1800 }).paths.find(p => p.id === a.id);
    assert.ok(path.captureApproach.captureReady);
    assert.equal(path.milestones.captureGeometryAt, path.captureApproach.captureReady.epoch);
    assert.ok(path.captureApproach.captureReady.altitude <= 160);
    assert.ok(path.captureApproach.captureReady.captureSpeedResidual <= 8);
    assert.equal(path.captureApproach.captureReady.velocityFrame, "body-relative");
    assert.equal(path.milestones.pickupAt, null, "An orbit alone does not task capture.");
  }
});
test("orbit station hold without altitude uses public ephemeris through validation and preview", () => {
  const w = world(), a = w.ships[0], body = w.bodies.find(b => b.kind === "moon"), Commands = require("../play-commands.js");
  const pose = S.bodyPose(w.bodies, body.id, w.time), speed = Math.hypot(pose.vx, pose.vy);
  Object.assign(a, { layer: 0, x: pose.x - pose.vx / speed * (body.radius + 1800),
    y: pose.y - pose.vy / speed * (body.radius + 1800), vx: 0, vy: 0 });
  const before = S.clone(a);
  const draft = Commands.compose({ phase: "orders", turn: 0, command: { groups: [] } },
    { shipId: a.id, patch: { flight: { mode: "orbit", hold: "station", bodyId: body.id } } }, S.observe(w, "a"));
  S.validateCommands(w, "a", draft.command, { assess: false });
  const path = S.preview(w, "a", draft.command, { horizon: 1200 }).paths.find(p => p.id === a.id);
  assert.equal(path.collision, false);
  assert.equal(path.failure, null);
  assert.ok(path.transitions.some(t => t.mode === "orbit"), "The normal finite station-hold goal converges.");
  assert.deepEqual(a, before, "Plotting and preview install no orders.");
  S.applyCommands(w, "a", draft.command, { assess: false });
  const [leg] = a.flight.legs;
  assert.ok(Math.abs(leg.altitude - 1800) < 1e-8);
  assert.equal(leg.arrivalAngle, Math.atan2(a.y - pose.y, a.x - pose.x));
});
test("G15 inspect and validation resolve one compatible shared-evidence designation per receiver, without importing a foreign estimate", () => {
  const w = world(), source = w.ships.find(s => s.side === "a"), Play = require("../play-state.js");
  const receiver = { ...S.clone(source), id: "a-2" };
  receiver.inventory.forEach(m => { m.id = `a-2:${m.id}`; });
  w.ships.push(receiver); w.time = 360;
  const track = (ship, id) => ({ id, ownerId: ship.id, origin: { observerId: ship.id, trackId: id },
    kind: "track", layer: 2, x: 2129.9411802478844, y: 0, vx: 0, vy: 0,
    epoch: 360, measurementEpoch: 359.25, deliveredAt: 359.6075727941236,
    positionSigma: 14.983430047973664, velocitySigma: 6.881795196822793,
    observations: 5, observationId: "shared-cross-fix" });
  for (const ship of [source, receiver]) {
    const x = ship === receiver ? 500000 : 0;
    Object.assign(ship, { layer: 2, x, y: 0, vx: 0, vy: 0 });
    ship.inventory.push({ id: `${ship.id}:audit-laser`, type: "laser", hp: 10, maxHp: 10, mass: 1 });
    ship.systems.shield.enabled = false;
    ship.inventory.filter(m => m.type === "shield").forEach(m => { m.mission.enabled = false; });
  }
  for (const ship of [source, receiver]) {
    const c = track(ship, ship === source ? "contact-a-1-42" : "contact-a-2-43");
    installIntel(w, ship, { contacts: { [c.id]: c } });
  }
  const id = `fleet:${JSON.stringify([source.id, "contact-a-1-42"])}`, view = Play.commander(S.observe(w, "a"));
  const inspected = Play.inspect(view, { kind: "contact", id, shipId: receiver.id, facet: "fire-control" }).data.rows[0];
  const command = { groups: [{ shipIds: [source.id, receiver.id],
    systems: { laser: { enabled: true, mode: "track", targetIds: [id], firePolicy: "eliminate", maxEvidenceAge: 8 } } }] };
  const before = S.clone(w), result = S.validateCommands(w, "a", command, { assess: false });
  assert.equal(inspected.addressResolution.status, "resolved");
  assert.equal(inspected.addressResolution.via, "shared-evidence-association");
  const alias = result.contactResolutions.find(r => r.shipId === receiver.id && r.from === id);
  assert.equal(alias.to, inspected.localId); assert.equal(alias.via, inspected.addressResolution.via);
  assert.equal(!!result.warnings?.some(r => r.code === "LASER_TARGET_UNRESOLVED"), false);
  const evidence = result.targetSources.find(r => r.shipId === receiver.id);
  assert.equal(evidence.contactId, "contact-a-2-43");
  assert.equal(evidence.originId, receiver.id); assert.equal(evidence.evidenceAge, .75);
  assert.equal(result.fireGates.find(r => r.shipId === receiver.id).rows[0].reach.result, "blocked");
  assert.deepEqual(w, before);
  Object.assign(w.ships.find(s => s.side === "b"), { x: -100000000, y: 100000000 });
  assert.deepEqual(S.validateCommands(w, "a", command, { assess: false }), result, "opposing truth cannot change the audit");
  receiver.receivedIntel.contacts["ambiguous"] = { ...track(receiver, "ambiguous") };
  const ambiguousView = Play.commander(S.observe(w, "a"));
  assert.equal(Play.resolveReceiverContact(ambiguousView, id, receiver.id).via, "ambiguous-shared-evidence");
  assert.throws(() => S.validateCommands(w, "a", command, { assess: false }), error => {
    const issue = error.issues.find(r => r.code === "CONTACT_ADDRESS_AMBIGUOUS");
    assert.equal(issue.shipId, receiver.id);
    assert.deepEqual(issue.acceptedForms, [`fleet:["${receiver.id}","ambiguous"]`, `fleet:["${receiver.id}","contact-a-2-43"]`]);
    return true;
  });
  receiver.receivedIntel.contacts.ambiguous.deliveredAt = 361;
  receiver.receivedIntel.contacts.ambiguous.x = -1000000;
  assert.equal(!!S.validateCommands(w, "a", command, { assess: false }).warnings?.some(r => r.code === "LASER_TARGET_UNRESOLVED"), false);
  Object.assign(receiver.systems.laser, { enabled: true, mode: "track", targetId: id, targetIds: [id] });
  const laser = receiver.inventory.find(m => m.type === "laser"); laser.nextFire = 367;
  const patch = { groups: [{ shipIds: [receiver.id], systems: { laser: { maxEvidenceAge: 8 } } }] };
  const refreshed = S.validateCommands(w, "a", patch, { assess: false });
  assert.equal(refreshed.targetSources[0].contactId, "contact-a-2-43", "system-only edits resolve inherited target references too");
  S.applyCommands(w, "a", patch, { assess: false });
  assert.deepEqual(receiver.systems.laser.targetIds, ["contact-a-2-43"]);
  assert.equal(laser.nextFire, 367, "alias binding does not reset physical laser cadence");
});
test("system shield recharge waits 30 hit-free seconds per module at 12/s in both rulesets", () => {
  for (const rulesVersion of [21]) {
    const w = S.create(1573, 12, { rulesVersion });
    for (const side of ["a", "b"]) {
      const p = S.initialPlan(side, w.entryBearings[side], w.arrival); p.ships = [p.ships[0]];
      p.ships[0].modules = { drive: 1, shield: 2 };
      S.deploy(w, side, p);
    }
    const ship = w.ships[0], shields = ship.inventory.filter(m => m.type === "shield");
    for (const s of w.ships) Object.assign(s, { layer: 2, x: 1000000, y: 1000000, vx: 0, vy: 0, flight: { mode: "coast" } });
    shields[0].shieldCharge = 0; shields[0].lastHit = 0;
    shields[1].shieldCharge = 0; shields[1].lastHit = -10;
    ship.shieldBank = 0;
    const stepTo = at => { S.moveShips(w, at - w.time); w.time = at; };
    stepTo(29); assert.equal(shields[0].shieldCharge, 0); assert.equal(shields[1].shieldCharge, 108);
    stepTo(30); assert.equal(shields[0].shieldCharge, 0); assert.equal(shields[1].shieldCharge, 120);
    stepTo(30.5); assert.equal(shields[0].shieldCharge, 6); assert.equal(shields[1].shieldCharge, 126);
    stepTo(31); assert.equal(shields[0].shieldCharge, 12);
    assert.equal(shields[1].shieldCharge, 130, "older hit clock permits independent recharge");
    stepTo(50); assert.equal(shields[0].shieldCharge, 130);
  }
});
test("G9 topology validation names an obsolete post-transfer acknowledgement, preserving atomicity and recipient hardware", () => {
  const w = world(), source = w.ships.find(s => s.side === "a");
  const capture = source.inventory.find(m => m.type === "capture");
  for (const m of source.inventory) if (m !== capture) m.hp = 0;
  const receiver = { ...structuredClone(source), id: "a-recipient",
    inventory: [{ ...structuredClone(source.inventory.find(m => m.type === "drive")), id: "recipient-drive", hp: 18 }],
    systems: structuredClone(source.systems), captain: undefined };
  w.ships.push(receiver); w.time = 20;
  for (const ship of [source, receiver]) Object.assign(ship, { x: 4000000, y: 0, vx: 0, vy: 0, layer: 2, localFleetId: "a-local" });
  w.localCouplings = { [`${[source.id, receiver.id].sort().join("|")}`]: { since: 0 } };
  const reconfigure = [{ kind: "dock", shipId: source.id, targetId: receiver.id, moduleIds: [capture.id] }];
  const command = { duration: 60, reconfigure, groups: [], continue: [receiver.id], hold: [source.id] };
  const before = source.inventory.map(m => m.id);
  assert.throws(() => S.validateCommands(w, "a", command, { assess: false, requireAll: true }), error => {
    assert.equal(error.issues[0].code, "HULL_EMPTIED_BY_RECONFIGURATION");
    assert.equal(error.issues[0].path, "hold[0]"); assert.deepEqual(error.issues[0].recipients, [receiver.id]);
    assert.match(error.issues[0].message, /topology edit itself passed/);
    assert.match(error.issues[0].recovery, /Remove.*hold/);
    return true;
  });
  assert.deepEqual(source.inventory.map(m => m.id), before, "failed validation does not transfer hardware");
  const valid = { ...command, hold: [] };
  assert.equal(S.validateCommands(w, "a", valid, { assess: false, requireAll: true }).valid, true);
  const preview = S.preview(w, "a", valid, { horizon: 10 });
  assert.ok(!preview.paths.some(p => p.id === source.id), "The emptied source has no future physical route.");
  const rescue = preview.rescueReadiness.find(r => r.shipId === source.id && r.kind === "dock");
  assert.equal(rescue.chain.gates.operationalAt, 20, "Keep the pre-transfer coupling proof after retiring the source route.");
  assert.equal(rescue.chain.postMerge.liveDrives, 1);
  assert.equal(rescue.chain.postMerge.mass, 2, "Do not count transferred hardware twice.");
  assert.equal(rescue.chain.postMerge.ratedAccelerationKmS2, .55);
  assert.deepEqual(source.inventory.map(m => m.id), before, "Preview leaves authoritative hardware unchanged.");
  S.applyCommands(w, "a", valid, { assess: false });
  const observed = S.observe(w, "a");
  assert.equal(observed.own.find(s => s.id === source.id).alive, false);
  assert.equal(observed.own.find(s => s.id === receiver.id).inventory.some(m => m.id === capture.id), true);
});
test("consolidated contact fire control uses actual standing module gates, original clocks and receiver aliases", () => {
  const w = world(), ship = w.ships.find(s => s.side === "a"), Play = require("../play-state.js");
  w.time = 20;
  Object.assign(ship, { layer: 2, x: 0, y: 0, vx: 0, vy: 0 });
  const laser = { id: "laser-g8", type: "laser", hp: 10, maxHp: 10, mass: 1 };
  ship.inventory.push(laser);
  ship.inventory.filter(m => m.type === "shield").forEach(m => { m.mission.enabled = false; });
  ship.systems.shield.enabled = false;
  ship.systems.laser = { ...ship.systems.laser, enabled: true, mode: "track", targetId: "old-53",
    targetIds: ["old-53"], firePolicy: "standard", maxEvidenceAge: 15, width: 2 * Math.PI };
  laser.mission = { ...ship.systems.laser };
  const contact = (id, measurementEpoch) => ({ id, ownerId: ship.id, kind: "track", layer: 2, x: 100, y: 0,
    vx: 0, vy: 0, epoch: 20, measurementEpoch, deliveredAt: 19.8, positionSigma: .1, velocitySigma: 0,
    observations: 5 });
  installIntel(w, ship, { contacts: { "local-56": { ...contact("local-56", 11), aliases: ["old-53"] },
    other: contact("other", 20) }, contactAliases: { "old-53": "local-56" } });
  const sensor = ship.inventory.find(m => m.type === "sensor");
  sensor.mission = { ...ship.systems.sensor, active: true, mode: "track", targetId: "local-56", width: .2 };
  ship.systems.sensor = { ...sensor.mission };
  const before = S.clone(w), view = Play.commander(S.observe(w, "a"));
  const read = id => Play.inspect(view, { kind: "contact", id, shipId: ship.id, facet: "fire-control" }).data.rows.find(r => r.weapon === "laser");
  const row = read("old-53");
  assert.equal(row.localId, "local-56");
  assert.ok(row.aliases.includes("old-53"));
  assert.equal(row.evidence.age, 9);
  assert.ok(Math.abs(row.evidence.deliveryAgeSeconds - .2) < 1e-8);
  assert.equal(row.evidence.range, "constant-velocity-extrapolated");
  assert.equal(row.authored.maxEvidenceAge, 15);
  assert.equal(row.effective.maxEvidenceAge, 8);
  assert.equal(row.current.status, "blocked");
  assert.ok(row.current.reasons.includes("stale-track"));
  assert.ok(row.aperture.covering.includes(sensor.id));
  const other = read("other");
  assert.equal(other.designation.listed, false);
  assert.equal(other.current.firstGate, "not-in-priority-list");
  assert.deepEqual(other.current.reasons, ["not-in-priority-list"]);
  assert.equal(other.conditionalDesignation.status, "eligible", "a possible retarget is separate from actual standing gates");
  assert.deepEqual(w, before, "observing gates changes neither clocks nor physical state");
  FleetIntel.setContact(FleetIntel.ensure(ship), "local-56", {
    ...FleetIntel.contactOf(ship, "local-56"), measurementEpoch: 20,
  });
  const friendly = { ...S.clone(ship), id: "own-lane-blocker", x: 50, radius: 3 };
  w.ships.push(friendly);
  ship.receivedIntel.friendly[friendly.id] = { id: friendly.id, layer: 2, x: 50, y: 0, vx: 0, vy: 0, epoch: 20, radius: 3 };
  const laneView = Play.commander(S.observe(w, "a"));
  const fire = Play.inspect(laneView, { kind: "ship", id: ship.id, facet: "fire-control" }).data;
  assert.equal(fire.current.status, "blocked");
  assert.equal(fire.current.blocker.friendlyOccluder.blockerId, friendly.id);
  assert.ok(Play.decisionBriefing(laneView).state.notices.friendlyOcclusion.count > 0,
    "standing-gate projections retain blocker geometry for must-see current warnings");
});
test("validation reports designated receiver alias, original relay age and actual probability/reach/lane gates for changed stops", () => {
  const w = world(), ship = w.ships.find(s => s.side === "a");
  w.time = 20;
  ship.inventory.push({ id: "laser-fixture", type: "laser", hp: 10, maxHp: 10, mass: 1 });
  Object.assign(ship, { layer: 2, x: 0, y: 0, vx: 0, vy: 0 });
  ship.systems.shield.enabled = false;
  ship.systems.laser = { ...ship.systems.laser, enabled: true, mode: "track", targetId: "old-alias",
    targetIds: null, maxEvidenceAge: 15, firePolicy: "standard", heading: 0, width: 2 * Math.PI };
  const contact = { id: "local", ownerId: ship.id, estimateReceiverId: "a-relay", kind: "track",
    layer: 2, epoch: 20, measurementEpoch: 11, deliveredAt: 19, x: 100, y: 0, vx: 0, vy: 0,
    positionSigma: .1, velocitySigma: 0, observations: 5 };
  installIntel(w, ship, { contacts: { local: contact }, contactAliases: { "old-alias": "local" } });
  const command = { groups: [{ shipIds: [ship.id], systems: { laser: { maxEvidenceAge: 8 } } }] };
  const before = S.clone(ship);
  const result = S.validateCommands(w, "a", command, { assess: false });
  const row = result.fireGates[0].rows[0];
  assert.equal(row.localId, "local");
  assert.equal(row.evidence.source, "relayed");
  assert.equal(row.evidence.age, 9, "age is measured from the original observation, not the extrapolated epoch");
  assert.equal(row.evidence.orderAgeStopSeconds, 8);
  assert.equal(row.evidence.ageGate, "blocked");
  const Play = require("../play-state.js"), view = Play.commander(S.observe(w, "a"));
  const review = Play.decisionReview(view, command, [], result);
  assert.equal(review.ships[0].warnings.some(r => r.code === "FIRE_ELIGIBILITY_UNASSESSED"), false);
  assert.equal(review.ships[0].fireControlAssessment.settings, "proposed-boundary");
  const summary = Play.validationSummary({ ...result, review });
  assert.equal(summary.fireGates.rows[0][5], 8);
  assert.ok(Buffer.byteLength(JSON.stringify(summary)) <= 4096);
  assert.deepEqual(ship, before, "diagnostic validation installs no systems or clocks");
  contact.measurementEpoch = 20;
  installIntel(w, ship, { contacts: { local: contact } });
  const fresh = S.validateCommands(w, "a", command, { assess: false }).fireGates[0].rows[0];
  assert.equal(fresh.standardProbability.result, "passed");
  assert.equal(fresh.reach.result, "passed");
  assert.equal(fresh.lane.result, "clear");
  contact.positionSigma = 100;
  installIntel(w, ship, { contacts: { local: contact } });
  assert.equal(S.validateCommands(w, "a", command, { assess: false }).fireGates[0].rows[0].standardProbability.result, "blocked");
  contact.x = 3000;
  installIntel(w, ship, { contacts: { local: contact } });
  assert.equal(S.validateCommands(w, "a", command, { assess: false }).fireGates[0].rows[0].reach.result, "blocked");
});
test("fire gates list qualified unlisted delivered tracks separately when every listed target is ineligible", () => {
  const w = world(), ship = w.ships.find(s => s.side === "a");
  w.time = 20;
  ship.inventory.push({ id: "laser-fixture", type: "laser", hp: 10, maxHp: 10, mass: 1 });
  Object.assign(ship, { layer: 2, x: 0, y: 0, vx: 0, vy: 0 });
  ship.systems.shield.enabled = false;
  ship.inventory.find(m => m.type === "shield").mission.enabled = false;
  ship.systems.laser = { ...ship.systems.laser, enabled: true, mode: "track", targetId: "stale", targetIds: ["stale"],
    maxEvidenceAge: 15, firePolicy: "standard", heading: 0, width: 2 * Math.PI };
  const track = (id, x, y, measurementEpoch) => ({ id, ownerId: ship.id, kind: "track", layer: 2, epoch: 20, measurementEpoch,
    deliveredAt: 19, x, y, vx: 0, vy: 0, positionSigma: .1, velocitySigma: 0, observations: 5 });
  // f3 is collinear behind f1 from the shooter: each delivered hypothesis stays its own row.
  installIntel(w, ship, { contacts: { stale: track("stale", 300, 0, 1), f1: track("f1", 100, 0, 20), f2: track("f2", 0, 150, 20),
    f3: track("f3", 200, 0, 20) } });
  const command = { groups: [{ shipIds: [ship.id], systems: { laser: { maxEvidenceAge: 15 } } }] };
  const result = S.validateCommands(w, "a", command, { assess: false }), unlisted = result.fireGates[0].unlisted;
  assert.equal(result.fireGates[0].rows[0].status, "stale");
  assert.equal(unlisted.allListedIneligible, true);
  assert.deepEqual(unlisted.eligible.map(r => r.localId).sort(), ["f1", "f2", "f3"]);
  assert.deepEqual(unlisted.listedStatus, [{ id: "stale", status: "stale", reason: "max-evidence-age", ageSeconds: 19 }]);
  assert.deepEqual(unlisted.correctiveCall.arguments.patch.systems.laser.targetIds.slice(0, 1), ["stale"]);
  assert.deepEqual(unlisted.correctiveCall.arguments.patch.systems.laser.targetIds.slice(1).sort(), ["f1", "f2", "f3"]);
  const Play = require("../play-state.js"), view = Play.commander(S.observe(w, "a"));
  const brief = Play.decisionSituation(view).decisionBrief;
  assert.equal(brief.mustSee.code, "LASER_LIST_EXCLUDES_ELIGIBLE");
  assert.equal(brief.mustSee.correctiveCall.arguments.snapshotId, Play.snapshot(view));
  const review = Play.decisionReview(view, command, [], result);
  assert.ok(review.ships[0].warnings.some(r => r.code === "LASER_LIST_EXCLUDES_ELIGIBLE" && r.correctiveCall.arguments.snapshotId));
  assert.deepEqual(Play.validationSummary({ ...result, review }).fireGates.qualifyingUnlisted[0].allListedIneligible, true);
  installIntel(w, ship, { contacts: { stale: track("stale", 300, 0, 20) } });
  assert.equal(S.validateCommands(w, "a", command, { assess: false }).fireGates[0].unlisted.allListedIneligible, undefined,
    "an eligible listed target suppresses the all-ineligible warning");
});
test("ordinary approach previews publish bounded exposure from delivered estimates independent of opposing truth", () => {
  const w = world(), ship = w.ships.find(s => s.side === "a");
  Object.assign(ship, { layer: 2, x: -3000, y: 0, vx: 100, vy: 0, flight: { mode: "coast" } });
  const contact = { id: "delivered", ownerId: ship.id, kind: "track", layer: 2, epoch: 0, deliveredAt: 0,
    x: 0, y: 0, vx: 0, vy: 0, positionSigma: 1, velocitySigma: 0, observations: 4 };
  installIntel(w, ship, { contacts: { delivered: contact } });
  const command = { groups: [{ shipIds: [ship.id], flight: { mode: "coast" } }] };
  const first = S.preview(w, "a", command, { horizon: 60 }).paths.find(p => p.id === ship.id).exposure;
  assert.equal(first.contacts[0].firstInsideAt, 10);
  assert.equal(first.contacts[0].exposedSeconds, 40);
  assert.equal(first.contacts[0].closestAt, 30);
  const enemy = w.ships.find(s => s.side === "b");
  Object.assign(enemy, { x: 999999, y: -500000, vx: 600, vy: 50 });
  enemy.inventory.forEach(m => { m.hp = 0; });
  assert.deepEqual(S.preview(w, "a", command, { horizon: 60 }).paths.find(p => p.id === ship.id).exposure, first);
  for (let i = 0; i < 100; i++) ship.receivedIntel.contacts[`extra-${i}`] = { ...contact, id: `extra-${i}` };
  const bounded = S.preview(w, "a", command, { horizon: 60 }).paths.find(p => p.id === ship.id).exposure;
  assert.equal(bounded.contacts.length, 8);
  assert.equal(bounded.omittedContacts, 93);
  assert.ok(Buffer.byteLength(JSON.stringify(bounded)) < 16384);
});
test("optional drive-loss coast forecasts public impacts without mutating flight, hardware or hidden truth", () => {
  const w = world(), ship = w.ships.find(s => s.side === "a"), enemy = w.ships.find(s => s.side === "b");
  ship.inventory = ship.inventory.filter(m => m.type === "drive");
  ship.radius = require("../module-physics.js").radius(ship.inventory);
  w.bodies = [{ id: "star", name: "Public test surface", kind: "star", radius: 10, mu: 0 }];
  w.relics = [];
  Object.assign(ship, { layer: 0, x: 20, y: 0, vx: -1, vy: 0, flight: { mode: "coast" } });
  const contact = { id: "delivered", ownerId: ship.id, kind: "track", layer: 0, epoch: 0, deliveredAt: 0,
    x: 30, y: 0, vx: 0, vy: 0, positionSigma: 1, velocitySigma: 0 };
  installIntel(w, ship, { contacts: { delivered: contact } });
  const command = { groups: [{ shipIds: [ship.id], flight: { mode: "burn", heading: 0, power: 1, duration: 20 } }] };
  const before = S.clone(w), normal = S.preview(w, "a", command, { horizon: 20 }).paths[0];
  const forecast = () => S.preview(w, "a", command, { horizon: 20, propulsionLoss: { shipId: ship.id } }).paths[0];
  const path = forecast(), loss = path.propulsionLoss;
  assert.deepEqual(w, before); assert.deepEqual(path.points, normal.points);
  assert.equal(normal.collision, false); assert.equal(loss.status, "predicted-body-impact");
  assert.equal(loss.impact.bodyId, "star");
  assert.ok(Math.abs(loss.impact.at - (10 - ship.radius)) < 1e-8);
  assert.equal(loss.through, loss.impact.at); assert.equal(loss.start.radius, ship.radius);
  assert.ok(Math.abs(loss.exposure.anyContactExposedSeconds - loss.impact.at) < 1e-3);
  assert.ok(loss.exposure.unassessedAfterSeconds > 10); assert.ok(loss.points.length < 512);
  for (const p of loss.points) assert.equal(p.vx, -1);
  Object.assign(enemy, { x: ship.x, y: ship.y, vx: 600, vy: -600 });
  enemy.inventory.forEach(m => { m.hp = 0; }); w.hazardSeed ^= 123456;
  assert.deepEqual(forecast().propulsionLoss, loss, "opposing truth and private burnout seed are not forecast inputs");
  assert.equal(normal.propulsionLoss, undefined, "the extra integration is opt-in");
});
test("drive-loss selection captures actual leg activation and labels unreached legs and display excursions", () => {
  const w = world(), ship = w.ships.find(s => s.side === "a");
  Object.assign(ship, { layer: 2, x: 0, y: 0, vx: 10, vy: 0, flight: { mode: "coast" } });
  const command = { groups: [{ shipIds: [ship.id], flight: { mode: "sequence", legs: [
    { mode: "burn", heading: Math.PI / 2, power: .5, duration: 5 },
    { mode: "coast", duration: 10 }, { mode: "burn", heading: Math.PI, power: .5, duration: 5 }] } }] };
  const result = S.preview(w, "a", command, { horizon: 25, propulsionLoss: { shipId: ship.id, legIndex: 1 } });
  const path = result.paths[0], loss = path.propulsionLoss;
  assert.equal(loss.lossAt, 5);
  const first = path.points.find(p => p.legIndex === 1);
  for (const key of ["x", "y", "vx", "vy"]) assert.equal(loss.start[key], first[key]);
  assert.equal(loss.points.at(-1).vx, first.vx);
  assert.ok(path.points.at(-1).vx < first.vx);
  const unvisited = S.preview(w, "a", command, { horizon: 2, propulsionLoss: { shipId: ship.id, legIndex: 2 } }).paths[0];
  assert.equal(unvisited.propulsionLoss.status, "not-forecast");
  assert.ok(unvisited.exposure.unreachedLegIndices.includes(2));
  for (const option of [null, { shipId: ship.id, legIndex: -1 }, { shipId: ship.id, other: 1 }])
    assert.throws(() => S.preview(w, "a", command, { horizon: 2, propulsionLoss: option }),
      e => e.issues?.[0]?.code === "PREVIEW_PROPULSION_LOSS");
  assert.throws(() => S.preview(w, "a", command, { horizon: 2, propulsionLoss: { shipId: "b-1" } }),
    e => e.issues?.[0]?.code === "PREVIEW_PROPULSION_LOSS_SHIP");
  Object.assign(ship, { x: S.rulesFor(w).outerRadius * .0625 - 5, vx: 10, vy: 0 });
  const boundary = S.preview(w, "a", { groups: [{ shipIds: [ship.id], flight: { mode: "coast" } }] },
    { horizon: 2, propulsionLoss: { shipId: ship.id } }).paths[0].propulsionLoss;
  assert.equal(boundary.escape.crossing.kind, "display-boundary-excursion");
  assert.equal(boundary.escape.crossing.at, .5);
  assert.equal(boundary.escape.unboundAtLoss, null);
  assert.match(boundary.escape.basis, /not defeat/);
  ship.x += 5;
  const onBoundary = S.preview(w, "a", { groups: [{ shipIds: [ship.id], flight: { mode: "coast" } }] },
    { horizon: 2, propulsionLoss: { shipId: ship.id } }).paths[0].propulsionLoss;
  assert.equal(onBoundary.escape.atOrBeyondBoundaryAtLoss, true);
  assert.equal(onBoundary.escape.crossing.at, w.time);
});
test("drive-loss coast retains public gravity and moving-body collision geometry", () => {
  const w = world(), ship = w.ships.find(s => s.side === "a");
  w.relics = [];
  w.bodies = [{ id: "star", name: "Public surface", kind: "star", radius: 10, mu: 100 }];
  Object.assign(ship, { layer: 0, x: 20, y: 0, vx: 0, vy: 0, flight: { mode: "coast" } });
  const forecast = () => S.preview(w, "a", { groups: [{ shipIds: [ship.id], flight: { mode: "coast" } }] },
    { horizon: 20, propulsionLoss: { shipId: ship.id } }).paths[0].propulsionLoss;
  const falling = forecast(), r = 10 + ship.radius, ratio = r / 20;
  const analytic = Math.sqrt(20 ** 3 / 200) * (Math.acos(Math.sqrt(ratio)) + Math.sqrt(ratio * (1 - ratio)));
  assert.equal(falling.impact.bodyId, "star");
  assert.ok(Math.abs(falling.impact.at - analytic) < .02);
  w.bodies = [{ id: "star", name: "Origin", kind: "star", radius: 1, mu: 0 },
    { id: "moving", name: "Moving public planet", kind: "planet", parentId: "star", radius: 2, mu: 0,
      orbitRadius: 20, period: 80, phase: Math.PI / 2, direction: -1 }];
  Object.assign(ship, { x: 5, y: 20 });
  const moving = forecast();
  assert.equal(moving.impact.bodyId, "moving"); assert.ok(moving.impact.at > 0 && moving.impact.at < 5);
  assert.equal(moving.points.at(-1).x, 5); assert.equal(moving.points.at(-1).y, 20);
});
test("heuristic autopilot leaves propulsion-only reserves out of survey and escort goal orders", () => {
  const w = world();
  w.ships[0].layer = 0;
  const observation = S.observe(w, "a");
  const reserve = { ...S.clone(observation.own[0]), id: "a-reserve",
    modules: { hull: 1, drive: 50 }, flight: { mode: "coast" } };
  observation.own.push(reserve);
  for (const carryingRelic of [false, true]) {
    observation.own[0].carryingRelic = carryingRelic;
    assert.ok(P.decide(observation).command.groups.every(group => !group.shipIds.includes(reserve.id)));
  }
});
test("heuristic autopilot withholds only surface-unsafe proposals and does not hide hardware errors", () => {
  const w = world(), observation = S.observe(w, "a"), first = observation.own[0];
  observation.own.push({ ...S.clone(first), id: "a-second" });
  const original = P.decide(observation), unsafeId = original.command.groups[0].shipIds[0];
  const safer = P.decide(observation, command => {
    if (command.groups.some(group => group.shipIds.includes(unsafeId) && group.flight.mode !== "coast"))
      throw Object.assign(new Error("Surface intersection"), {
        code: "INVALID_COMMAND", issues: [{ code: "PREDICTED_SURFACE_IMPACT", shipId: unsafeId }] });
  });
  assert.deepEqual(safer.command.groups[0].flight, { mode: "coast" });
  assert.deepEqual(safer.command.groups[1], original.command.groups[1]);
  assert.equal(safer.turn, observation.turn);
  const hardwareError = Object.assign(new Error("No drives"), {
    code: "INVALID_COMMAND", issues: [{ code: "NO_DRIVES", shipId: unsafeId }] });
  assert.throws(() => P.decide(observation, () => { throw hardwareError; }), error => error === hardwareError);
});
test("system patches accept canonical optional fields omitted from deployed orders", () => {
  const w = S.create(1573, 12);
  for (const side of ["a", "b"]) {
    const plan = S.initialPlan(side, w.entryBearings[side], w.arrival);
    plan.ships = plan.ships.slice(0, 1);
    delete plan.ships[0].systems.sensor.targetId;
    delete plan.ships[0].systems.shield.targetId;
    S.deploy(w, side, plan);
  }
  const ship = w.ships[0], bodyId = w.bodies.find(b => b.kind === "planet").id;
  ship.layer = 0;
  const command = { groups: [{ shipIds: [ship.id], systems: {
    sensor: { mode: "track", targetId: bodyId },
    shield: { mode: "track", targetId: bodyId },
  } }] };
  S.validateCommands(w, "a", command);
  S.applyCommands(w, "a", command);
  assert.equal(ship.systems.sensor.targetId, bodyId);
  assert.equal(ship.systems.shield.targetId, bodyId);
  assert.throws(() => S.validateCommands(w, "a", { groups: [{ shipIds: [ship.id],
    systems: { sensor: { madeUpField: true } } }] }), /Unknown sensor field/);
  ship.layer = 2;
  assert.throws(() => S.validateCommands(w, "a", { groups: [{ shipIds: [ship.id],
    systems: { sensor: { targetId: w.bodies.find(b => b.kind === "moon").id } } }] }), /layer 0/);
});

test("initial retrieval budget permits a positioned response, not arbitrary repositioning or guaranteed interception", () => {
  const w = S.create(1573);
  for (const side of ["a", "b"]) {
    const plan = S.initialPlan(side, w.entryBearings[side], w.arrival);
    plan.ships = [{ ...plan.ships[0], modules: { drive: 6, sensor: 1, laser: 2, capture: 1 } }];
    assert.equal(S.validateDeployment(w, side, plan).spent, 17);
    S.deploy(w, side, plan);
  }
  const a = S.acceleration(w.ships[0]), speed = S.RULES.maxSpeed;
  assert.ok(Math.abs(a - .66) < 1e-12, "an ordinary armed cargo hull in the v17 acceleration band");
  const capDistance = speed ** 2 / (2 * a);
  assert.ok(Math.abs(capDistance - 272727.2727272727) < 1e-6);
  const flyby = distance => distance <= capDistance ? Math.sqrt(2 * distance / a) :
    speed / a + (distance - capDistance) / speed;
  const stop = distance => distance <= 2 * capDistance ? 2 * Math.sqrt(distance / a) :
    2 * speed / a + (distance - 2 * capDistance) / speed;
  const dwell = S.RULES.excavationDwell + S.RULES.captureDwell;
  assert.equal(S.RULES.excavationDwell, 3600);
  assert.equal(S.RULES.captureDwell, 300);
  assert.equal(dwell, 65 * 60);
  const reaction = S.RULES.strategicTurn + 60 + 300;
  for (const [distance, minutes] of [[.5e6, 21.464646465], [1e6, 35.353535354], [1.5e6, 49.242424242], [2.5e6, 77.020202020]]) {
    assert.ok(Math.abs(flyby(distance) / 60 - minutes) < 1e-8);
  }
  assert.ok(Math.abs((dwell - reaction - flyby(1e6)) / 60 - 8.646464646) < 1e-8);
  assert.ok(reaction + flyby(1e6) < dwell);
  assert.ok(reaction + flyby(1.5e6) > dwell);
  assert.ok(flyby(2.5e6) > dwell, "even zero reaction cannot make a distant normal-space rest-start fit");
  assert.ok(reaction + stop(.5e6) < dwell);
  assert.ok(reaction + stop(1e6) < dwell);
  assert.ok(reaction + stop(1.5e6) > dwell, "matching velocity costs more than an attack flyby");

  const response = range => require("../combat-model.js").sensorResponse({
    range, strength: S.RULES.extractionStrength, count: 1, width: 2 * Math.PI,
  }, S.SENSOR);
  const cutoff = Math.sqrt(S.RULES.extractionStrength * S.SENSOR.signalScale / S.SENSOR.minSNR);
  assert.equal(S.RULES.extractionStrength, 200000000, "shared cargo beacon strength is not increased");
  assert.equal(S.RULES.buriedStrength, 50);
  assert.ok(Math.abs(cutoff - 70710678.11865476) < 1e-6);
  assert.ok(response(cutoff * (1 - 1e-9)));
  assert.equal(response(cutoff * (1 + 1e-9)), null);
  assert.ok(response(2 * S.RULES.outerRadius), "ideal full-circle passive aperture already spans map diameter");
  assert.ok(5e6 / S.RULES.lightSpeed + S.RULES.beaconInterval + S.SENSOR.processingLatency < 60,
    "nominal light travel, one sensing cadence and processing fit the illustrative allowance");
});
test("seeded ephemerides are deterministic and velocities differentiate positions", () => {
  assert.deepEqual(S.catalog(71), S.catalog(71));
  assert.notDeepEqual(S.catalog(71), S.catalog(72));
  const bodies = S.catalog(71);
  for (const b of bodies) {
    const a = S.bodyPose(bodies, b.id, 99.99), p = S.bodyPose(bodies, b.id, 100), z = S.bodyPose(bodies, b.id, 100.01);
    assert.ok(Math.abs((z.x - a.x) / 0.02 - p.vx) < 1e-5);
    assert.ok(Math.abs((z.y - a.y) / 0.02 - p.vy) < 1e-5);
  }
});
test("private observations omit placement and enemy state; preview ignores hidden enemies", () => {
  const w = world(), o = S.observe(w, "a");
  assert.equal(o.relic.fix, null); assert.equal(o.relicSeed, undefined);
  assert.equal(o.own.length, 1); assert.ok(o.own.every(s => s.side === "a"));
  assert.equal(JSON.stringify(o).includes('"sourceKey"'), false);
  const cmd = { duration: 60, groups: [] }, baseline = S.preview(w, "a", cmd);
  Object.assign(w.ships[1], { x: w.ships[0].x + 1, y: w.ships[0].y });
  assert.deepEqual(S.preview(w, "a", cmd), baseline);
});
test("private observations retain receiver evidence without traversing internal delivery indexes", () => {
  const w = world();
  for (const ship of w.ships) {
    const evidence = { contacts: { track: { id: "track", epoch: 0, measurement: { observationId: "raw" },
      provenance: { evidenceId: "delivered" } } },
      bearings: [{ bearing: 1, receivedAt: 0 }], survey: { fix: { kind: "body", bodyId: "body" } },
      friendly: { ally: { id: "ally", epoch: 0 } }, messages: [{ text: "received" }],
      operations: { site: { bodyId: "body" } }, retiredContacts: { old: { id: "old" } } };
    const intel = FleetIntel.ensure(ship);
    Object.assign(intel, S.clone(evidence), { evidenceRevision: 7 });
    ship.receivedIntel.friendly = S.clone(evidence.friendly);
    for (const key of ["seen", "surveyDirty", "numericSeen", "tacticalStore"])
      Object.defineProperty(intel, key, { configurable: true, enumerable: true,
        get() { throw new Error(`Traversed ${key}`); } });
    const observed = S.observe(w, ship.side).own.find(s => s.id === ship.id).receivedIntel;
    assert.equal(observed.friendly[ship.id].epoch, w.time);
    delete observed.friendly[ship.id];
    const Fleet = require("../fleet-intelligence.js");
    assert.deepEqual(observed, { ...evidence, contactAliases: {},
      contacts: { track: Fleet.playerContact(evidence.contacts.track, w.time) },
      retiredContacts: { old: Fleet.playerContact(evidence.retiredContacts.old, w.time) } });
    assert.equal(intel.evidenceRevision, 7, "the memo revision remains internal, not player evidence");
    assert.equal(JSON.stringify(observed).includes('"seen"'), false);
    observed.contacts.track.measurement.observationId = "changed";
    observed.bearings.push({ bearing: 2 });
    assert.deepEqual(intel.contacts, evidence.contacts);
    assert.deepEqual(intel.bearings, evidence.bearings);
    assert.equal(FleetIntel.receiverPicture(ship), intel);
    assert.ok(Object.hasOwn(intel, "seen"), "the authoritative dedup index remains installed");
  }
});
test("observing received intelligence preserves subsequent duplicate-delivery suppression", () => {
  const Fleet = require("../fleet-intelligence.js"), w = world(), ship = w.ships[0];
  const report = { id: "friendly-report", kind: "friendly", originId: "ally", observedAt: 0, sentAt: 0,
    data: { id: "ally", epoch: 0, x: 1, y: 2 } };
  assert.equal(Fleet.receive(w, ship, report), true);
  const intel = ship.receivedIntel, before = S.clone(intel);
  const observed = S.observe(w, ship.side).own[0].receivedIntel.friendly;
  assert.equal(observed[ship.id].epoch, w.time);
  delete observed[ship.id];
  assert.deepEqual(observed, before.friendly);
  assert.equal(ship.receivedIntel, intel);
  assert.deepEqual(intel, before);
  assert.equal(Fleet.receive(w, ship, report), false);
  assert.deepEqual(intel, before);
});
test("capture hardware is purchased, validation rejects enemy commands and bad module groups", () => {
  const w = world();
  assert.equal(S.COSTS.capture, 3);
  assert.throws(() => S.validateCommands(w, "a", { groups: [{ shipIds: ["b-1"], flight: { mode: "coast" } }] }), /own ship/);
  assert.throws(() => S.validateCommands(w, "a", { groups: [{ shipIds: ["a-1"], systems: { navigation: { mode: "coast" } } }] }),
    error => error.issues.some(issue => issue.code === "SYSTEM_CONTROL_UNAVAILABLE" &&
      issue.path.endsWith(".systems.navigation") && /Use flight/.test(issue.recovery)));
  assert.throws(() => S.validateCommands(w, "a", { groups: [{ shipIds: ["a-1"], systems: { sensor: { groups: [{ id: "fake", moduleIds: ["b-1:sensor-1"] }] } } }] }));
  w.ships[0].inventory.find(m => m.type === "capture").hp = 0;
  assert.throws(() => S.validateCommands(w, "a", { groups: [{ shipIds: ["a-1"], flight: { mode: "capture" } }] }), /capture module/);
});
test("one validation reports captain, module and system errors across multiple hulls", () => {
  const w = world({}, 2), [lead, wing] = w.ships.filter(s => s.side === "a");
  const moduleId = lead.inventory.find(m => m.type === "capture").id;
  const sensorId = wing.inventory.find(m => m.type === "sensor").id;
  const command = { groups: [
    { shipIds: [lead.id], captain: {}, flight: { mode: "coast" }, systems: { laser: { maxEvidenceAge: -1 } },
      moduleMissions: { [moduleId]: { mode: "capture", moduleId, emergencyPower: true } } },
    { shipIds: [wing.id], systems: { navigation: {}, launch: {}, sensor: { groups: [null] } },
      moduleMissions: { [sensorId]: { heading: 0 } } },
  ] };
  assert.throws(() => S.validateCommands(w, "a", command, { assess: false }), error => {
    assert.equal(error.code, "INVALID_COMMAND");
    const issues = error.issues;
    assert.ok(issues.some(i => i.shipId === lead.id && i.path.startsWith("groups[0].captain")));
    assert.ok(issues.some(i => i.shipId === lead.id && i.path === "groups[0].systems" && /maxEvidenceAge/.test(i.message)));
    for (const field of ["moduleId", "emergencyPower"])
      assert.ok(issues.some(i => i.shipId === lead.id && i.code === "MODULE_TASK_FIELD" &&
        i.path === `groups[0].moduleMissions.${moduleId}.${field}` && i.recovery));
    for (const field of ["navigation", "launch"])
      assert.ok(issues.some(i => i.shipId === wing.id && i.code === "SYSTEM_CONTROL_UNAVAILABLE" &&
        i.path === `groups[1].systems.${field}` && i.recovery));
    assert.ok(issues.some(i => i.shipId === wing.id && i.code === "SYSTEMS_SCHEMA" &&
      i.path === "groups[1].systems.sensor.groups[0]"));
    return true;
  });
});
test("buried survey requires sustained resolved evidence, not distant bearings or elapsed time", async () => {
  const w = world();
  await S.advance(w, 900);
  assert.equal(w.intel.a.fix, null);
  for (let i = 0; i < 16; i++) {
    w.time += 15;
    for (const ship of w.ships) {
      place(w, ship, w.relic.bodyId, 25000);
      Object.assign(ship.systems.sensor, { mode: "fixed", heading: Math.PI, width: .7 });
    }
    for (const side of ["a", "b"]) w.intel[side].fix = null;
    S.remember(w); S.sense(w); w.time += 1; S.deliver(w);
  }
  for (const side of ["a", "b"]) {
    const o = S.observe(w, side);
    assert.equal(o.relic.fix.bodyId, w.relic.bodyId);
    assert.equal(o.relic.fix.confidence, 1);
    assert.ok(o.relic.bearings.every(b => b.receivedAt < o.time));
  }
  const one = world(), p = S.bodyPose(one.bodies, one.relic.bodyId, 0);
  one.intel.a.bearings = Array.from({ length: 10 }, (_, i) => ({
    x: 7000000, y: 0, receivedAt: i, bearing: Math.atan2(p.y, p.x - 7000000), sigma: 0.001, anchored: true,
  }));
  S.triangulate(one, "a"); assert.equal(one.intel.a.fix, null);
});
test("sensor off prevents relic acquisition and historical transmission gates active range", () => {
  const w = world(), a = w.ships[0], b = w.ships[1];
  Object.assign(a, { x: 4000000, y: 0, vx: 0, vy: 0 });
  Object.assign(b, { x: 4000500, y: 0, vx: 0, vy: 0 });
  a.systems.sensor.mode = "off"; S.remember(w);
  w.time = 10; S.remember(w); S.sense(w);
  assert.ok(!w.pendingReports.some(r => r.side === "a"));
  a.systems.sensor.mode = "fixed"; S.remember(w); S.sense(w);
  assert.ok(!w.pendingReports.some(r => r.side === "a" && r.data.kind === "track"));
  w.time = 11; S.remember(w); S.sense(w);
  assert.ok(w.pendingReports.some(r => r.side === "a" && r.data.kind === "track"));
});
test("capture needs survey, persistent excavation and sustained final coupling", () => {
  const w = world(), a = w.ships[0], id = w.relic.bodyId;
  place(w, a, id, 80, 9); captureSite(w, a, id, false);
  FleetIntel.ensureSurvey(a).fix = { kind: "body", bodyId: id, epoch: w.time };
  S.capture(w, 30); assert.equal(a.captureProgress, 0);
  place(w, a, id); FleetIntel.ensureSurvey(a).fix = null;
  S.capture(w, 30); assert.equal(w.relic.kind, "body");
  FleetIntel.ensureSurvey(a).fix = { kind: "body", bodyId: id, epoch: w.time };
  S.capture(w, 0);
  w.time = S.RULES.excavationDwell + S.RULES.captureDwell - 1;
  place(w, a, id); S.capture(w, w.time); assert.equal(w.relic.kind, "body");
  w.time++; place(w, a, id); S.capture(w, 1);
  assert.equal(w.relic.carrierId, a.id);
  a.inventory.find(m => m.type === "capture").hp = 0;
  S.capture(w, 0); assert.equal(w.relic.kind, "drifting");
  assert.deepEqual(w.relic.pose, { x: a.x, y: a.y, vx: a.vx, vy: a.vy });
});
// Capture-interval edge cases (ported from the retired adaptive interval suite to the ordinary sampled engine).
function captureFixture(modules = { "a-1": { drive: 2, capture: 1 } }) {
  const w = S.create(1573, 75);
  w.bodies = [{ id: "p", kind: "planet", radius: 1000, mu: 0 },
    { id: "q", kind: "moon", parentId: "p", radius: 1000, mu: 0, orbitRadius: 10000, period: 1e12, phase: 0, direction: 1 }];
  w.relics.forEach((relic, i) => { relic.bodyId = i === 1 ? "q" : "p"; relic.history = []; });
  const count = Math.max(...["a", "b"].map(side => Object.keys(modules).filter(id => id[0] === side).length), 1);
  for (const side of ["a", "b"]) {
    const plan = S.initialPlan(side, w.entryBearings[side], w.arrival);
    plan.ships = plan.ships.slice(0, count); plan.speed = 0;
    plan.ships.forEach((ship, i) => { ship.modules = modules[`${side}-${i + 1}`] || { drive: 2, capture: 1 }; });
    S.deploy(w, side, plan);
  }
  for (const ship of w.ships) Object.assign(ship, { layer: 0, x: 1e6, y: 1e6, vx: 0, vy: 0 });
  return w;
}
function captureTask(w, id, bodyId = "p") {
  (w.intel[id[0]].bodyEvidence ||= {})[bodyId] = { bodyId, status: "surveyed", epoch: 0 };
  const picture = require("../fleet-intelligence.js").ensure(w.ships.find(ship => ship.id === id));
  ((picture.survey ||= {}).bodyEvidence ||= {})[bodyId] = w.intel[id[0]].bodyEvidence[bodyId];
  S.applyCommands(w, id[0], { groups: [{ shipIds: [id], flight: { mode: "capture", bodyId } }] }, { assess: false });
}
const hover = (w, bodyId, altitude) => () => {
  const body = w.bodies.find(b => b.id === bodyId), p = S.bodyPose(w.bodies, bodyId, w.time);
  return { x: p.x + body.radius + altitude, y: p.y, vx: p.vx, vy: p.vy };
};
// Drive ordinary capture accounting at explicit sample epochs with prescribed poses.
function sampleCapture(w, paths, epochs) {
  const pose = () => { for (const ship of w.ships) Object.assign(ship, paths[ship.id]?.(w.time) || {}); };
  pose(); S.capture(w, 0);
  for (const at of epochs) { const dt = at - w.time; w.time = at; pose(); S.capture(w, dt); }
}
test("a sub-step fast pass is sampled at ordinary step boundaries without overcounting", () => {
  const w = captureFixture({ "a-1": { capture: 1 }, "b-1": { drive: 2, capture: 1 } }), y = 1159.9995;
  captureTask(w, "a-1");
  const a = w.ships.find(s => s.id === "a-1"), b = w.ships.find(s => s.id === "b-1");
  Object.assign(a, { x: -2, y, vx: 8, vy: 0 }); b.flight = { mode: "coast" };
  S.capture(w, 0);
  const steps = [];
  while (w.time < .5 - 1e-9) { const dt = S.stepSize(w, .5 - w.time); steps.push(dt); S.moveShips(w, dt); S.afterStep(w, dt); }
  assert.ok(steps.every(dt => dt >= .25), `${steps}`);
  assert.ok(Math.abs(a.x - 2) < 1e-9 && a.y === y, "the pass coasts straight through the eligible chord");
  const dwell = 2 * Math.sqrt(1160 ** 2 - y ** 2) / 8;
  assert.ok(dwell > .25 && dwell < .5);
  assert.equal(w.sites.p?.excavation ?? 0, 0, "One eligible sample does not complete an eligible interval.");
  assert.equal(a.extraction.active, false);
});
test("constant eligibility is partition invariant and a threshold crossing errs by at most its sample interval", () => {
  const run = (epochs, path, capture = 1) => {
    const w = captureFixture({ "a-1": { drive: 2, capture } });
    captureTask(w, "a-1");
    sampleCapture(w, { "a-1": path(w), "b-1": hover(w, "p", 300) }, epochs);
    return w.sites.p?.excavation || 0;
  };
  const still = w => hover(w, "p", 80);
  assert.equal(run([30], still), 30);
  assert.equal(run([.113, .25, 7, 19.4, 30], still), 30);
  const leaving = () => at => ({ x: 1159 + 4 * at, y: 0, vx: 4, vy: 0 });
  for (const epochs of [[.5], [.113, .2499999, .2500001, .397, .5], [.25, .5]]) {
    const work = run(epochs, leaving), crossing = epochs.findIndex(at => at > .25);
    const interval = epochs[crossing] - (epochs[crossing - 1] ?? 0);
    assert.ok(Math.abs(work - .25) <= interval + 1e-9, `${epochs}: ${work}`);
  }
  assert.ok(Math.abs(run([.25, .5], leaving) - .25) < 1e-9);
});
test("extra capture modules and allied hulls add capacity, not excavation rate", () => {
  const work = capture => {
    const w = captureFixture({ "a-1": { drive: 2, capture } });
    captureTask(w, "a-1");
    sampleCapture(w, { "a-1": hover(w, "p", 80), "b-1": hover(w, "p", 300) }, [.25, .5, 10]);
    return w.sites.p.excavation;
  };
  assert.equal(work(1), 10);
  assert.equal(work(3), 10);
  const w = captureFixture({ "a-1": { drive: 2, capture: 1 }, "a-2": { drive: 2, capture: 2 } });
  captureTask(w, "a-1"); captureTask(w, "a-2");
  sampleCapture(w, { "a-1": hover(w, "p", 80), "a-2": hover(w, "p", 120), "b-1": hover(w, "p", 300),
    "b-2": hover(w, "p", 300) }, [.25, .5, 10]);
  assert.equal(w.sites.p.excavation, 10);
});
test("opponent departure resumes unit-rate excavation only after it leaves, and another site is unaffected", () => {
  const w = captureFixture({ "a-1": { drive: 2, capture: 2 }, "a-2": { drive: 2, capture: 2 },
    "b-1": { drive: 2, capture: 2 }, "b-2": { drive: 2, capture: 2 } });
  captureTask(w, "a-1"); captureTask(w, "b-1"); captureTask(w, "a-2", "q");
  sampleCapture(w, { "a-1": hover(w, "p", 80), "b-1": at => ({ x: 1159 + 4 * at, y: 0, vx: 4, vy: 0 }),
    "a-2": hover(w, "q", 80), "b-2": hover(w, "q", 300) }, [.25, .5]);
  assert.ok(Math.abs(w.sites.p.excavation - .25) < 1e-9);
  assert.ok(Math.abs(w.sites.q.excavation - .5) < 1e-9);
  assert.equal(w.ships.find(s => s.id === "b-1").captureProgress, 0);
});
test("capture altitude and speed limits are inclusive without tolerance inflation", () => {
  for (const [altitude, speed, expected] of [[160, 8, .5], [160 + 1e-7, 8, 0], [159.9999999, 8 + 1e-7, 0]]) {
    const w = captureFixture();
    captureTask(w, "a-1");
    sampleCapture(w, { "a-1": () => ({ x: 1000 + altitude, y: 0, vx: speed, vy: 0 }), "b-1": hover(w, "p", 300) }, [.5]);
    assert.equal(w.sites.p?.excavation || 0, expected, `${altitude} km at ${speed} km/s`);
  }
});
test("simultaneous opposing pickup stays contested and a loose relic can be recaptured at zero separation", () => {
  const w = world(), id = w.relic.bodyId;
  for (const s of w.ships) { place(w, s, id); captureSite(w, s, id); }
  w.sites[id] = { excavation: S.RULES.excavationDwell, lastWorkedAt: w.time };
  S.capture(w, 0); w.time = S.RULES.excavationDwell + S.RULES.captureDwell;
  for (const s of w.ships) place(w, s, id);
  S.capture(w, w.time); assert.equal(w.relic.kind, "body");
  const [a, b] = w.ships;
  S.applyCommands(w, "b", { groups: [{ shipIds: [b.id], flight: { mode: "coast" } }] }, { assess: false });
  w.relic = { kind: "drifting", pose: { x: a.x, y: a.y, vx: a.vx, vy: a.vy } };
  FleetIntel.ensureSurvey(a).fix = { kind: "mobile", layer: 0, epoch: w.time, ...w.relic.pose };
  S.applyCommands(w, "a", { groups: [{ shipIds: [a.id], flight: { mode: "capture" } }] }, { assess: false });
  S.capture(w, 0); w.time += 20; S.capture(w, 20); assert.equal(w.relic.carrierId, a.id);
});
test("a live relic carrier extracts at the boundary and a dropped relic settles on a body", () => {
  const w = world(), a = w.ships[0], slot = a.inventory.find(m => m.type === "capture");
  w.relic = { kind: "carried", carrierId: a.id, moduleId: slot.id };
  Object.assign(a, { layer: 0, x: S.RULES.outerRadius + 1, y: 0 });
  S.capture(w, 0); assert.equal(w.winner, "a"); assert.equal(w.phase, "complete");
  const v = world(), body = v.bodies.find(b => b.id === v.relic.bodyId), p = S.bodyPose(v.bodies, body.id, 0);
  v.relic = { kind: "drifting", pose: { x: p.x + body.radius + 5, y: p.y, vx: p.vx - 10, vy: p.vy } };
  S.moveShips(v, 1); assert.equal(v.relic.kind, "body"); assert.equal(v.relic.bodyId, body.id);
});
test("reachability rejects fast receding ships but includes a reachable laser pass", () => {
  const w = world(), [a, b] = w.ships;
  Object.assign(a, { x: 4000000, y: 0, vx: 0, vy: 0 });
  Object.assign(b, { x: 4005000, y: 0, vx: 500, vy: 0 });
  assert.equal(S.reachable(a, b), false);
  b.vx = -40; assert.equal(S.reachable(a, b), true);
});
test("rendezvous brakes to a capturable low orbit without surface collision", () => {
  const w = world({ objectiveVisibility: "public-v1" }), a = w.ships[0];
  const body = w.bodies.find(b => b.id === w.relic.bodyId), p = S.bodyPose(w.bodies, body.id, 0);
  Object.assign(a, { layer: 0, x: p.x + 20000, y: p.y, vx: p.vx - 30, vy: p.vy });
  captureSite(w, a, body.id, false);
  const horizon = 2200 + S.RULES.excavationDwell + S.RULES.captureDwell;
  for (let i = 0; i < horizon && w.relic.kind === "body" && a.alive; i++) { S.moveShips(w, 1); S.afterStep(w, 1); }
  assert.equal(a.alive, true); assert.equal(w.relic.carrierId, a.id);
});
test("persistent tactical turns retain force, damage, energy and replayed state, then disengage", async () => {
  const w = world(), [a, b] = w.ships;
  Object.assign(a, { x: 4000000, y: 0, vx: 0, vy: 0 });
  Object.assign(b, { x: 4001000, y: 0, vx: 500, vy: 0 });
  a.inventory[0].hp = 10; a.shieldBank = 5; a.shieldLastHit = 0;
  a.flight = { mode: "burn", heading: Math.PI / 2, power: 1, duration: 60, startedAt: 0 };
  S.remember(w); await B.enter(w, S, [[a.id, b.id]]);
  await S.advance(w, 60); assert.ok(a.vy > 0.8, "tactical bridge must actually execute guidance");
  assert.equal(a.inventory[0].hp, 10); assert.equal(w.time, 60); assert.equal(w.mode, "tactical");
  const restored = await restoreBoundary(w);
  await S.advance(w, 60); await S.advance(restored, 60);
  assert.deepEqual(restored, w);
  await S.advance(w, 60); assert.equal(w.mode, "strategic"); assert.equal(w.time, 180);
  assert.ok(a.shieldBank > 5); assert.ok(b.x > 4010000);
});
test("both tactical teams measure opponents, not their own sensor-source IDs", async () => {
  const w = S.create(1573, 12, { rulesVersion: 21, relicCount: 1, victoryTarget: 1 });
  for (const side of ["a", "b"]) {
    const plan = S.initialPlan(side, w.entryBearings[side], w.arrival);
    plan.ships = plan.ships.slice(0, 2);
    // Spare drives keep both fleets mobile through the exchange, so the shared
    // immobile-opponent end condition (7ae9cbf) does not complete the fixture.
    for (const ship of plan.ships) ship.modules = { drive: 3, sensor: 1, laser: 1, capture: 1 };
    S.deploy(w, side, plan);
  }
  for (const [i, s] of w.ships.entries()) {
    Object.assign(s, { x: 4000000 + (s.side === "b" ? 412 : 0), y: (i % 2) * 1000,
      vx: s.side === "b" ? -1 : 1, vy: 0 });
    Object.assign(s.systems.sensor, { mode: "fixed", width: Math.PI * 2 });
    s.systems.shield.enabled = false;
    for (const module of s.inventory) if (module.type === "laser")
      module.mission.schedule = { period: 60, duty: 4 / 60, phase: 56 };
  }
  S.remember(w); await B.enter(w, S, [["a-1", "b-1"]]); await S.advance(w, 60);
  assert.equal(w.phase, "planning");
  for (const side of ["a", "b"]) {
    const o = S.observe(w, side), tracks = o.contacts.filter(q => q.kind === "track");
    assert.ok(tracks.length > 0);
    const shots = o.events.filter(e => e.type === "combat-fire");
    assert.ok(shots.length > 0, "both teams still auto-fire at delivered opponent tracks");
    assert.ok(shots.every(e => e.estimatedRangeKm > 0), "own receipts retain the delivered predicted-intercept range, not target truth");
    const first = o.own.find(s => s.id === shots[0].shipId).fireLedger.firstShotEvidence;
    assert.ok(first.estimatedRangeKm > 0);
    assert.ok(first.at <= shots[0].at);
    for (const ship of o.own.filter(s => s.fireLedger?.pulsesEmitted)) {
      const quality = ship.fireLedger.emissionQuality, ownShots = shots.filter(e => e.shipId === ship.id);
      assert.equal(quality.pulsesRecorded, ship.fireLedger.pulsesEmitted);
      assert.equal(quality.pulsesRecorded, ownShots.length);
      assert.equal(quality.predictedHitProbability.measured, ownShots.length);
      assert.equal(quality.last.predictedHitProbability, ownShots.at(-1).hitProbability);
      assert.equal(quality.last.trackAgeSeconds, ownShots.at(-1).trackAge);
    }
    assert.ok(shots.every(e => o.own.find(s => s.id === e.shipId)?.receivedIntel.contacts[e.contactId]));
    for (const q of tracks) {
      assert.ok(q.sourceId.startsWith(side + "-"));
      assert.equal(q.sensorSourceId, q.sourceId);
      const nearest = w.ships.map(s => ({ s, range: Math.hypot(q.x - s.x, q.y - s.y) }))
        .sort((a, b) => a.range - b.range)[0];
      assert.notEqual(nearest.s.side, side);
      assert.ok(nearest.range < 10, "track follows opponent geometry, not report source geometry");
      assert.equal(q.truthBodyId, undefined);
    }
  }
  // Removing the enemy's emission leaves no same-team measurement or auto fire.
  for (const side of ["a", "b"]) {
    const alone = S.clone(w);
    alone.ships = alone.ships.filter(s => s.side === side);
    alone.engagement = null; alone.tacticalFrame = null;
    // Fair scenario construction requires both manifests, so keep the opposing
    // hulls in the configuration but place them beyond detectable range.
    for (const s of w.ships.filter(s => s.side !== side))
      alone.ships.push({ ...S.clone(s), x: -4000000, y: 1000000 + alone.ships.length * 1000 });
    // Moving a hull cannot erase its already-emitted local afterglow. This
    // source-removal fixture must remove opposing transient and continuous sources explicitly,
    // while retaining own afterglows to exercise same-team rejection.
    alone.emissionEvents = (alone.emissionEvents || []).filter(e => e.side === side);
    const removedModules = new Set(w.ships.filter(s => s.side !== side).flatMap(s => s.inventory.map(m => m.id)));
    for (const id of removedModules) delete alone.moduleHistory[id];
    assert.ok(alone.emissionEvents.some(e => e.end > w.time), "own active afterglows remain in the no-opponent fixture");
    await B.enter(alone, S, [[`${side}-1`, `${side}-2`]]);
    await S.advance(alone, 60);
    assert.ok(S.observe(alone, side).contacts.every(c => c.deliveredAt <= w.time ||
      c.id.startsWith("report:") && c.epoch <= w.time && c.provenance?.sentAt <= w.time),
    "only already-emitted fleet reports may arrive after removing the enemy emissions; no new measurements");
    const retainedShots = alone.events.filter(e => e.type === "combat-fire" && e.side === side && e.at > w.time);
    assert.ok(retainedShots.every(e => e.evidenceEpoch <= w.time && Math.abs(e.trackAge - (e.at - e.evidenceEpoch)) < 1e-8),
      "retained own or relayed tracks may support fire, but cannot create or freshen an observation");
  }
});
test("a valid empty combat order after a late half-second decision keeps the live runner aligned instead of replaying the engagement", async () => {
  const w = world(), [a, b] = w.ships;
  for (const [i, ship] of w.ships.entries()) {
    Object.assign(ship, { x: 4000000 + i * 300, y: 0, vx: 0, vy: 0 });
    ship.flight = { mode: "coast" };
    ship.systems.sensor.mode = "off";
    ship.systems.laser.enabled = false;
  }
  // Hold tactical mode with delivered tracks, not hidden proximity.
  for (let at = 0; at <= 750; at += 15)
    w.pendingReports.push({ type: "contact", side: "a", availableAt: at,
      data: { ownerId: a.id, sourceId: a.id, kind: "track", layer: a.layer,
        x: b.x, y: b.y, vx: b.vx, vy: b.vy, epoch: at, receivedAt: at,
        positionSigma: 1, velocitySigma: .01, scanId: `alignment-fixture:${at}` } });
  S.remember(w); await B.enter(w, S, [[a.id, b.id]]);
  for (let turn = 0; turn < 9; turn++) await S.advance(w, 60);
  assert.equal(w.time, 540);
  const decisions = S.decisionPoints, integrate = S.integrate;
  let integrations = 0;
  try {
    S.decisionPoints = current => current.time >= 600.5 ?
      [{ side: "a", reason: "extraction-state-changed", message: "Fixture delivered local extraction interruption." }] : [];
    await S.advance(w, 180);
    assert.equal(w.time, 600.5);
    S.decisionPoints = decisions;
    const reconstructed = await restoreBoundary(w);
    S.integrate = (...args) => { integrations++; return integrate(...args); };
    for (const side of ["a", "b"]) S.applyCommands(w, side, { duration: 60, groups: [],
      continue: w.ships.filter(ship => ship.side === side && ship.alive).map(ship => ship.id) });
    await S.advance(w, 60);
    assert.equal(integrations, 60 / w.engagement.config.dt * w.ships.length,
      "Only the new 60 seconds execute at the configured physical cadence, never the earlier 600.5.");
    S.integrate = integrate;
    for (const side of ["a", "b"]) S.applyCommands(reconstructed, side, { duration: 60, groups: [],
      continue: reconstructed.ships.filter(ship => ship.side === side && ship.alive).map(ship => ship.id) });
    await S.advance(reconstructed, 60);
    assert.deepEqual(reconstructed, w, "a paused native save retains identical physical state, clocks and private evidence");
    for (const side of ["a", "b"]) {
      const observation = S.observe(w, side);
      assert.equal(observation.time, 660.5);
      assert.equal(Object.hasOwn(observation, "mode"), false);
      assert.ok(observation.own.every(ship => ship.side === side));
    }
  } finally {
    S.decisionPoints = decisions; S.integrate = integrate;
  }
});
test("heuristic controller chooses only from the supplied private observation", () => {
  const w = world();
  w.ships[0].layer = 0;
  assert.equal(P.decide(S.observe(w, "a")).command.groups[0].flight.mode, "rendezvous");
  w.intel.a.fix = { kind: "body", bodyId: w.relic.bodyId };
  const action = P.decide(S.observe(w, "a"));
  assert.equal(action.command.groups[0].flight.mode, "capture");
});
test("escape clears a closing parent before entering its stopping-distance envelope", () => {
  const w = world(), ship = w.ships[0], body = w.bodies.find(b => b.id === "planet-2");
  const pose = S.bodyPose(w.bodies, body.id, 0);
  Object.assign(ship, { layer: 0, x: pose.x - 20000, y: pose.y, vx: pose.vx + 130, vy: pose.vy });
  const force = S.navigation(ship, { mode: "escape", heading: 0 }, w.bodies, 0);
  assert.ok(force.x < 0, "brake the inbound velocity while still outside the old 10,000 km buffer");
  assert.ok(Math.hypot(force.x, force.y) <= S.driveForce(ship));
});
test("planet and moon fixtures admit observation-driven survey, sustained pickup and safe departure", async () => {
  for (const bodyId of ["planet-1-moon-1", "planet-2-moon-1", "planet-2-moon-2", "planet-1", "planet-2", "planet-3", "planet-4"]) {
    const w = S.create(1573, 12, { relicCount: 1, victoryTarget: 1 });
    w.relic.bodyId = bodyId;
    for (const side of ["a", "b"]) {
      const plan = S.initialPlan(side, w.entryBearings[side], w.arrival); plan.ships = plan.ships.slice(0, 1);
      S.deploy(w, side, plan);
    }
    const host = S.bodyPose(w.bodies, w.relic.bodyId, 0), courier = w.ships[0];
    Object.assign(courier, { layer: 0, x: host.x + 25000, y: host.y, vx: host.vx, vy: host.vy });
    Object.assign(courier.systems.sensor, { mode: "fixed", heading: Math.PI, width: .7 });
    S.remember(w);
    S.applyCommands(w, "b", { groups: [{ shipIds: ["b-1"], flight: { mode: "escape", heading: w.entryBearings.b },
      systems: { sensor: { mode: "off" } } }] });
    for (let turns = 0; turns < 150 && w.phase !== "complete"; turns++) {
      S.applyCommands(w, "a", P.decide(S.observe(w, "a")).command);
      await S.advance(w, w.mode === "tactical" ? 30 : 900);
    }
    assert.equal(w.winner, "a", `Relic host ${bodyId} must not send the courier into its host during departure.`);
  }
});
test("mobile beacon fixes infer position and velocity from retarded bearings without a host hint", () => {
  const w = world(); w.time = 200;
  const position = t => ({ x: 4000000 + 25 * t, y: 1000000 - 4 * t });
  for (let time = 0; time <= 200; time += 20) for (const y of [-1000000, 1000000]) {
    const observer = { x: 1000000 + 50 * time, y }; let emitted = time;
    for (let i = 0; i < 8; i++) {
      const p = position(emitted); emitted = time - Math.hypot(p.x - observer.x, p.y - observer.y) / S.RULES.lightSpeed;
    }
    const p = position(emitted);
    w.intel.a.bearings.push({ ...observer, receivedAt: time, anchored: false, sigma: 0.0005,
      bearing: Math.atan2(p.y - observer.y, p.x - observer.x) });
  }
  S.triangulate(w, "a"); const fix = w.intel.a.fix, p = position(200);
  assert.equal(fix.kind, "mobile"); assert.ok(Math.hypot(fix.x - p.x, fix.y - p.y) < 1);
  assert.ok(Math.hypot(fix.vx - 25, fix.vy + 4) < 0.01);
});
test("a moving moon occludes tactical sensor returns as well as strategic ones", async () => {
  const w = world(), moon = w.bodies.find(b => b.id === "planet-2-moon-2"), p = S.bodyPose(w.bodies, moon.id, 0);
  for (const [i, ship] of w.ships.entries()) Object.assign(ship, {
    layer: 0, x: p.x + (i ? 1 : -1) * (moon.radius + 80), y: p.y, vx: p.vx, vy: p.vy,
  });
  S.remember(w); await B.enter(w, S, [[w.ships[0].id, w.ships[1].id]]); await S.advance(w, 60);
  assert.equal(S.observe(w, "a").contacts.length, 0);
  assert.equal(S.observe(w, "b").contacts.length, 0);
});
test("a distant hull beyond the scenario editor bounds survives tactical entry and restore", async t => {
  const w = world({}, 2), [near, distant, other] = w.ships;
  for (const [ship, x, y] of [[near, 400000, 0], [other, 400500, 0], [distant, 1024407, -10400082]])
    Object.assign(ship, { layer: 0, x, y, vx: 0, vy: 0 });
  S.remember(w);
  const Combat = require("../combat-model.js");
  const config = B.makeConfig(w, S);
  assert.throws(() => Combat.createInteractiveRun(config), /Invalid body y/);
  config.bodies.find(b => b.id === distant.id).y = Infinity;
  assert.throws(() => Combat.createInteractiveRun(config, { systemCoordinates: true }), /Invalid body y/);
  await B.enter(w, S, [[near.id, other.id]]);
  t.after(() => B.discard(w));
  const restored = await restoreBoundary(w);
  t.after(() => B.discard(restored));
  const remote = restored.tacticalFrame.bodies.find(b => b.id === distant.id);
  assert.equal(remote.x, distant.x);
  assert.equal(remote.y, distant.y);
  await S.advance(restored, 60);
  assert.equal(restored.time, 60);
});
test("a detected feasible encounter automatically interrupts a strategic rollout", async () => {
  const w = world();
  Object.assign(w.ships[0], { x: 4000000, y: 0, vx: 0, vy: 0 });
  // v18 round trip: a default uncued 360° single-sensor sweep ranges a standard hull
  // only inside ~640 km (Spectral.activeRange), so place the hulls 500 km apart.
  Object.assign(w.ships[1], { x: 4000500, y: 0, vx: 0, vy: 0 });
  S.remember(w); await S.advance(w, 900);
  assert.equal(w.mode, "tactical"); assert.ok(w.time < 900);
  assert.ok(w.events.some(e => e.type === "tactical-interrupt"));
  assert.equal(w.engagement.config.laserPower, 50, "system bridge retains canonical tactical weapon tuning");
  assert.equal(w.engagement.config.trackerMode, "gravity");
});
test("legacy forecasts copy no histories, opposing private state or own delivery ledgers", async () => {
  const w = S.create(1573, 12, { relicCount: 1, victoryTarget: 1 });
  for (const side of ["a", "b"]) {
    const p = S.initialPlan(side, w.entryBearings[side], w.arrival); p.ships = p.ships.slice(0, 2);
    S.deploy(w, side, p);
  }
  for (const side of ["a", "b"]) S.applyCommands(w, side, { duration: 60, groups: [] });
  await S.advance(w, 60);
  const own = w.ships.find(ship => ship.side === "a"), parent = own.id;
  const split = { duration: 60, groups: [], reconfigure: [{ kind: "separate", shipId: parent,
    moduleIds: [own.inventory.at(-1).id], childId: "a-split" }] };
  const plain = { duration: 120, groups: [{ shipIds: [parent], flight: { mode: "coast" } }] };
  const outputs = () => [S.preview(w, "a", plain), S.preview(w, "a", split), S.validateCommands(w, "a", split)];
  const baseline = outputs(), before = JSON.stringify(w);
  // Transparent proxies are uncopyable snapshots: copying any of these would throw.
  const opaque = value => new Proxy(value, {});
  for (const ship of w.ships) {
    if (ship.side === "a") ship.receivedIntel.seen = opaque(ship.receivedIntel.seen);
    else for (const key of ["receivedIntel", "captainReview", "fireControl"]) ship[key] = opaque(ship[key]);
  }
  for (const key of Object.keys(w.history)) w.history[key] = opaque(w.history[key]);
  for (const key of Object.keys(w.moduleHistory)) w.moduleHistory[key] = opaque(w.moduleHistory[key]);
  w.intel.b.contacts = opaque(w.intel.b.contacts);
  assert.deepEqual(outputs(), baseline);
  assert.equal(JSON.stringify(w), before);
});
test("yielding command application validates before mutation and matches the synchronous result", async () => {
  const w = world(), ship = w.ships.find(s => s.side === "a");
  const command = { duration: 60, groups: [{ shipIds: [ship.id], flight: { mode: "coast" } }] };
  const sync = S.clone(w), async = S.clone(w);
  S.applyCommands(sync, "a", command);
  const pending = S.applyCommandsAsync(async, "a", command);
  assert.equal(typeof pending.then, "function");
  await pending;
  assert.deepEqual(async, sync);
  const rejected = S.clone(w), untouched = JSON.stringify(rejected);
  await assert.rejects(S.applyCommandsAsync(rejected, "a", { groups: [{ shipIds: ["b-1"], flight: { mode: "coast" } }] }), /own ship/);
  assert.equal(JSON.stringify(rejected), untouched);
});
