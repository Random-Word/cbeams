"use strict";
const test = require("node:test"), assert = require("node:assert/strict");
const S = require("../system-model.js"), B = require("../system-battle.js"), C = require("../combat-model.js");
const { hash } = require("../system-service.cjs");
const restoreBoundary = require("./helpers/native-boundary.cjs");
test("receiver joins retain new geometry and changed origins with or without a memo", () => {
  const receiver = { id: "receiver" };
  const memo = { receiverId: receiver.id, pairs: new WeakMap() };
  const local = [
    { id: "a", ownerId: receiver.id, kind: "track", layer: 0, deliveredAt: 0, epoch: 1, x: 1,
      origin: Object.freeze({ observerId: "source-a", trackId: "original-a" }) },
    { id: "b", ownerId: receiver.id, kind: "track", layer: 0, deliveredAt: 0, epoch: 2, x: 2,
      origin: Object.freeze({ observerId: "source-b", trackId: "original-b" }) },
  ];
  assert.deepEqual(C.mergeDeliveredContacts(receiver, local, [], 3, memo), local);
  local[0].x = 100;
  local[1] = { ...local[1], epoch: 3, x: 200 };
  assert.deepEqual(C.mergeDeliveredContacts(receiver, local, [], 4, memo), local);
  for (const change of [
    () => { local[1].origin = local[0].origin; },
    () => { local[1].kind = "bearing"; },
    () => { local[1].deliveredAt = 10; },
    () => { local[1].deliveredAt = 0; local[1].origin = { observerId: "mutable", trackId: "one" }; },
    () => { local[1].origin.trackId = "two"; },
  ]) {
    change();
    assert.deepEqual(C.mergeDeliveredContacts(receiver, local, [], 4, memo),
      C.mergeDeliveredContacts(receiver, local, [], 4));
  }
});
test("three-objective deployment observations report the sealed editable speed, not the default template", () => {
  const w = S.create(73129, 12);
  for (const side of ["a", "b"]) {
    const plan = S.observe(w, side).plan;
    plan.speed = side === "a" ? 400 : 0;
    S.deploy(w, side, plan);
  }
  for (const side of ["a", "b"]) {
    const observation = S.observe(w, side), expected = side === "a" ? 400 : 0;
    assert.equal(observation.plan.speed, expected);
    assert.ok(observation.own.every(s => Math.abs(Math.hypot(s.vx, s.vy) - expected) < 1e-9));
  }
});
test("receiver-local alias lookup scales with aliases plus contacts and preserves their order", () => {
  const Fleet = require("../fleet-intelligence.js"), original = Fleet.resolveContactId;
  const aliases = Object.fromEntries(Array.from({ length: 200 }, (_, i) => [`old-${i}`, `contact-${i % 100}`]));
  const ship = { id: "receiver", contactBubbleVersion: 20, flight: { mode: "coast" } };
  const picture = Fleet.ensure(ship);
  const contacts = Array.from({ length: 100 }, (_, i) => ({ id: `contact-${i}`, aliases: ["standing"] }));
  for (const contact of contacts) Fleet.setContact(picture, contact.id, { ...contact });
  for (const [from, to] of Object.entries(aliases)) Fleet.setAlias(picture, from, to);
  let calls = 0; Fleet.resolveContactId = (...args) => { calls++; return original(...args); };
  let actual;
  try { actual = S.guidanceContacts({ time: 0 }, ship); } finally { Fleet.resolveContactId = original; }
  assert.ok(calls <= 300, `Resolved aliases ${calls} times for 200 aliases and 100 contacts.`);
  assert.deepEqual(actual[0].aliases, ["standing", "old-0", "old-100"]);
  Fleet.setAlias(picture, "new-alias", "contact-0");
  assert.deepEqual(S.guidanceContacts({ time: 0 }, ship)[0].aliases, ["standing", "old-0", "old-100", "new-alias"]);
  assert.deepEqual(contacts[0].aliases, ["standing"]);
});
test("memoized receiver joins never freshen evidence or cross receiver scopes", () => {
  const receiver = { id: "own", layer: 0 };
  const freeze = value => { if (value && typeof value === "object") { Object.values(value).forEach(freeze); Object.freeze(value); } return value; };
  const local = freeze({ id: "contact", kind: "track", epoch: 2, deliveredAt: 2, ownerId: "own" });
  const delivered = freeze({ id: "contact", kind: "track", epoch: 1, deliveredAt: 1, ownerId: "own",
    origin: { observerId: "other", trackId: "remote" } });
  const memo = { receiverId: "own", pairs: new WeakMap() };
  const first = C.mergeDeliveredContacts(receiver, [local], [delivered], 3, memo);
  const later = C.mergeDeliveredContacts(receiver, [local], [delivered], 4, memo);
  assert.deepEqual(first[0], later[0]); assert.equal(later[0].epoch, 2);
  for (let i = 0; i < 10; i++)
    assert.deepEqual(C.mergeDeliveredContacts(receiver, [local], [delivered], 4, memo)[0], first[0]);
  const changed = freeze({ ...local, epoch: 3, x: 7 });
  const next = C.mergeDeliveredContacts(receiver, [changed], [delivered], 4, memo)[0];
  assert.equal(next.x, 7); assert.equal(next.epoch, 3);
  assert.deepEqual(next.aliases, first[0].aliases); assert.deepEqual(next.lineage, first[0].lineage);
  const revised = freeze({ ...changed, origin: { observerId: "another", trackId: "revised" } });
  const revisedResult = C.mergeDeliveredContacts(receiver, [revised], [delivered], 4, memo)[0];
  assert.deepEqual(revisedResult, C.mergeDeliveredContacts(receiver, [revised], [delivered], 4)[0]);
  const raw = { ...local, x: 1 };
  const rawFirst = C.mergeDeliveredContacts(receiver, [raw], [delivered], 4, memo)[0];
  raw.x = 2;
  const rawNext = C.mergeDeliveredContacts(receiver, [raw], [delivered], 4, memo)[0];
  assert.equal(rawNext.x, 2); assert.equal(Object.isFrozen(raw), false);
  assert.deepEqual(rawNext.lineage, rawFirst.lineage);
  raw.aliases = ["new-alias"];
  C.mergeDeliveredContacts(receiver, [raw], [delivered], 4, memo);
  raw.aliases.push("later-alias"); raw.origin = { observerId: "mutable", trackId: "source" };
  assert.deepEqual(C.mergeDeliveredContacts(receiver, [raw], [delivered], 4, memo),
    C.mergeDeliveredContacts(receiver, [raw], [delivered], 4));
});
test("contact-independent navigation keeps identical forces while pursuit and mobile cargo retain delivered targets", () => {
  const w = world(), ship = w.ships[0]; ship.layer = 0;
  const contact = { id: "target", kind: "track", ownerId: ship.id, layer: 0,
    epoch: 0, deliveredAt: 1, x: ship.x + 100000, y: ship.y + 40000, vx: 0, vy: 0 };
  const bodyId = w.bodies.find(body => body.kind === "planet").id;
  const fix = { ...contact, kind: "mobile" };
  for (const flight of [
    { mode: "coast" }, { mode: "burn", heading: 1, power: .7, duration: 10, startedAt: 0 },
    { mode: "escape", heading: 1 }, { mode: "evasive", duration: 10, startedAt: 0 },
    { mode: "orbit", bodyId, altitude: 1000 }, { mode: "capture", bodyId }, { mode: "capture" },
  ]) {
    assert.equal(S.navigationUsesContacts(flight), false);
    assert.deepEqual(S.navigation(S.clone(ship), flight, w.bodies, 1, [contact], fix),
      S.navigation(S.clone(ship), flight, w.bodies, 1, [], fix));
  }
  for (const flight of [{ mode: "intercept", contactId: contact.id }, { mode: "capture", cargoId: contact.id }]) {
    const target = { ...contact, kind: flight.mode === "capture" ? "cargo" : "track" };
    assert.equal(S.navigationUsesContacts(flight), true);
    const receiver = S.clone(ship), Fleet = require("../fleet-intelligence.js");
    if (flight.mode === "capture") Fleet.setContact(Fleet.ensure(receiver), target.id, target);
    assert.deepEqual(S.navigation(receiver, flight, w.bodies, .5, [target]),
      S.navigation(S.clone(ship), flight, w.bodies, .5, []));
    assert.notDeepEqual(S.navigation(receiver, flight, w.bodies, 1, [target]),
      S.navigation(S.clone(ship), flight, w.bodies, 1, []));
  }
});
function world(modules = { drive: 2, sensor: 2, laser: 2, shield: 2, capture: 2 }) {
  const w = S.create(1573, 12);
  for (const side of ["a", "b"]) {
    const p = S.initialPlan(side, w.entryBearings[side], w.arrival); p.ships = [p.ships[0]];
    p.ships[0].modules = modules; p.speed = 0; S.deploy(w, side, p);
  }
  return w;
}
function atBody(w, ship, bodyId) {
  const b = w.bodies.find(b => b.id === bodyId), p = S.bodyPose(w.bodies, bodyId, w.time);
  Object.assign(ship, { layer: 0, x: p.x + b.radius + 80, y: p.y, vx: p.vx, vy: p.vy });
  (w.intel[ship.side].bodyEvidence ||= {})[bodyId] = { bodyId, status: "surveyed", epoch: w.time };
  const picture = require("../fleet-intelligence.js").ensure(ship);
  ((picture.survey ||= {}).bodyEvidence ||= {})[bodyId] = w.intel[ship.side].bodyEvidence[bodyId];
}
test("a capture module keeps its physical excavation mission through separation/merge with a coasting receiver, pauses out of geometry, and resumes without faster excavation", () => {
  const w = world(), ship = w.ships[0], bodyId = w.relics[0].bodyId;
  const slots = ship.inventory.filter(m => m.type === "capture");
  atBody(w, ship, bodyId);
  S.applyCommands(w, "a", { duration: 60, groups: [{ shipIds: [ship.id],
    moduleMissions: { [slots[0].id]: { mode: "capture", bodyId } } }] });
  S.capture(w, 0); w.time += 1000; atBody(w, ship, bodyId); S.capture(w, 1000);
  assert.equal(w.sites[bodyId].excavation, 1000);
  S.applyCommands(w, "a", { duration: 60, reconfigure: [{ kind: "separate", shipId: ship.id, moduleIds: [slots[0].id], childId: "a-excavator" }] });
  const child = w.ships.find(s => s.id === "a-excavator");
  assert.equal(child.flight.mode, "coast");
  w.time += 100; atBody(w, child, bodyId); S.capture(w, 100);
  assert.equal(w.sites[bodyId].excavation, 1100);
  assert.deepEqual(child.extraction, slots[0].captureState.extraction);
  S.applyCommands(w, "a", { duration: 60, groups: [{ shipIds: [ship.id], flight: { mode: "coast" } }] });
  S.Topology.merge(w, child, ship);
  assert.equal(ship.flight.mode, "coast");
  w.time += 100; atBody(w, ship, bodyId); S.capture(w, 100);
  assert.equal(w.sites[bodyId].excavation, 1200);
  ship.x += 10000; w.time += 100; S.capture(w, 100);
  assert.equal(slots[0].captureState.extraction.active, false);
  assert.equal(w.sites[bodyId].excavation, 1200);
  atBody(w, ship, bodyId); S.capture(w, 0);
  const remaining = S.RULES.excavationDwell - 1200 + S.RULES.captureDwell;
  w.time += remaining; atBody(w, ship, bodyId); S.capture(w, remaining);
  assert.equal(w.relics[0].moduleId, slots[0].id);
  assert.equal(slots[0].captureState.extraction.status, "cargo-acquired");
});
test("actual unladen remainder translates while two separated loaded capture modules stay locked; joining and destroying one leaves the other cargo intact", () => {
  const w = world(), ship = w.ships[0], slots = ship.inventory.filter(m => m.type === "capture");
  slots.forEach((m, i) => Object.assign(w.relics[i], { kind: "carried", bodyId: null, moduleId: m.id }));
  S.applyCommands(w, "a", { reconfigure: slots.map((m, i) => ({ kind: "separate", shipId: ship.id, moduleIds: [m.id], childId: `a-loaded-${i}` })) });
  S.applyCommands(w, "a", { groups: [{ shipIds: [ship.id], flight: { mode: "crash-translate", toLayer: 1 } }] });
  S.moveShips(w, 10);
  S.afterStep(w, 10);
  assert.equal(ship.layer, 1);
  for (let i = 0; i < 2; i++) {
    const child = w.ships.find(s => s.id === `a-loaded-${i}`);
    assert.equal(child.layer, 2); assert.equal(S.carriedRelics(w, child).length, 1);
    assert.throws(() => S.validateCommands(w, "a", { groups: [{ shipIds: [child.id], flight: { mode: "crash-translate", toLayer: 1 } }] }));
  }
  const first = w.ships.find(s => s.id === "a-loaded-0"), second = w.ships.find(s => s.id === "a-loaded-1");
  S.Topology.merge(w, first, second);
  second.inventory.find(m => m.id === slots[0].id).hp = 0;
  S.capture(w, 0);
  assert.equal(w.relics[0].kind, "drifting"); assert.equal(w.relics[1].moduleId, slots[1].id);
  assert.equal(S.carriedRelics(w, second).length, 1);
});
test("autonomous dock cycles with damaged hardware and spent banks preserve physical totals and changing preview dwell matches actual completion", async () => {
  const w = world({ drive: 4, laser: 2, capture: 1 }), ship = w.ships[0];
  ship.inventory[0].hp = 3;
  const hp = ship.inventory.reduce((n, m) => n + m.hp, 0), mass = S.mass(ship);
  const control = S.clone(w), controlShip = control.ships[0];
  for (let i = 0; i < 5; i++) {
    const ids = ship.inventory.filter(m => m.type === "drive").slice(0, 1).map(m => m.id), childId = `a-cycle-${i}`;
    S.applyCommands(w, "a", { reconfigure: [{ kind: "separate", shipId: ship.id, moduleIds: ids, childId },
      { kind: "dock", shipId: childId, targetId: ship.id }] });
    const preview = S.preview(w, "a", { groups: [] }, { horizon: 20 });
    const forecast = preview.paths.find(p => p.id === childId);
    assert.equal(forecast.docking.status, "merged"); assert.equal(forecast.docking.completedAt, w.time + 10);
    assert.ok(forecast.dockingHistory.some(p => p.dwell > 0 && p.dwell < 10));
    await S.advance(w, S.RULES.minimumCommanderWindow);
    await S.advance(control, S.RULES.minimumCommanderWindow);
    assert.equal(w.ships.find(s => s.id === childId).inventory.length, 0);
    assert.equal(S.mass(ship), mass);
    assert.equal(ship.laserBank, undefined); assert.equal(controlShip.laserBank, undefined);
    assert.equal(ship.inventory.reduce((n, m) => n + m.hp, 0), hp);
  }
});
test("module laser schedules and cadence operate independently after joining, not the latest shared trigger", async () => {
  let w = world({ drive: 2, sensor: 2, laser: 2, capture: 1 });
  for (const s of w.ships) {
    s.x = s.side === "a" ? 0 : 500; s.y = 0; s.vx = s.side === "a" ? 1 : -1;
    s.systems.sensor.active = true; s.systems.shield.enabled = false;
  }
  const ship = w.ships[0], guns = ship.inventory.filter(m => m.type === "laser");
  S.Topology.saveResources(ship);
  guns[0].mission.enabled = true; guns[0].nextFire = 0;
  guns[1].mission.enabled = false; guns[1].nextFire = 100;
  const child = S.Topology.split(w, ship, [guns[1].id], "a-off-gun");
  S.Topology.merge(w, child, ship);
  await B.enter(w, S, [[ship.id, w.ships[1].id]]);
  w.engagement.config.c = 1000; w = S.clone(w);
  for (let i = 0; i < 20 && !w.events.some(e => e.type === "combat-fire" && e.side === "a"); i++) await B.advance(w, S, 1);
  const actual = w.ships[0].inventory.filter(m => m.type === "laser");
  assert.ok(w.events.some(e => e.type === "combat-fire" && e.side === "a"));
  assert.equal(actual.find(m => m.id === guns[1].id).nextFire, 100);
  assert.equal(actual.find(m => m.id === guns[1].id).mission.enabled, false);
  assert.ok(actual.find(m => m.id === guns[0].id).nextFire < 100);
  const restored = await restoreBoundary(w);
  await B.advance(w, S, 1);
  await B.advance(restored, S, 1); assert.deepEqual(w, restored);
});
test("same-epoch tactical physical docking completes exact dwell and reconstructs damaged bank/cooldown state without a runner restart", async () => {
  const w = world({ drive: 2, sensor: 1, shield: 1, capture: 1 }), ship = w.ships[0];
  const child = S.Topology.split(w, ship, [ship.inventory.find(m => m.type === "drive").id], "a-tactical-dock");
  const moduleId = child.inventory[0].id;
  child.inventory[0].hp = 4;
  await B.enter(w, S, [[ship.id, w.ships.find(s => s.side === "b").id]]);
  S.applyCommands(w, "a", { reconfigure: [{ kind: "dock", shipId: child.id, targetId: ship.id }] });
  const restored = await restoreBoundary(w);
  await B.advance(w, S, 10);
  assert.equal(w.ships.find(s => s.id === child.id).inventory.length, 0);
  const merge = w.events.find(e => e.type === "groups-merged");
  assert.equal(merge.time, 10);
  await B.advance(restored, S, 10);
  assert.deepEqual(w, restored);
  assert.equal(ship.inventory.find(m => m.id === moduleId).hp, 4);
});
test("explicit per-module API missions retask only selected hardware and capture cancellation preserves group flight", () => {
  const w = world(), ship = w.ships[0], guns = ship.inventory.filter(m => m.type === "laser"), slot = ship.inventory.find(m => m.type === "capture");
  S.Topology.saveResources(ship);
  const untouched = S.clone(guns[1].mission), before = hash(w);
  assert.throws(() => S.applyCommands(w, "a", { groups: [{ shipIds: [ship.id], moduleMissions: { foreign: { enabled: false } } }] }));
  assert.equal(hash(w), before);
  atBody(w, ship, w.relics[0].bodyId);
  S.applyCommands(w, "a", { duration: 60, groups: [{ shipIds: [ship.id], moduleMissions: {
    [guns[0].id]: { enabled: false }, [slot.id]: { mode: "capture", bodyId: w.relics[0].bodyId } } }] });
  assert.equal(guns[0].mission.enabled, false); assert.deepEqual(guns[1].mission, untouched);
  assert.equal(ship.flight.mode, "coast"); S.capture(w, 0);
  assert.equal(slot.captureState.extraction.active, true);
  S.applyCommands(w, "a", { duration: 60, groups: [{ shipIds: [ship.id], moduleMissions: { [slot.id]: null } }] });
  assert.equal(slot.captureState, undefined); assert.equal(ship.flight.mode, "coast");
  assert.equal(w.history[ship.id].at(-1).operation, null);
  assert.equal(w.moduleHistory[slot.id].at(-1).operation, null);
});
test("independent capture missions report live hull progress and emit from working hardware", () => {
  const w = world(), ship = w.ships[0], bodyId = w.relics[0].bodyId;
  const slots = ship.inventory.filter(m => m.type === "capture");
  atBody(w, ship, bodyId);
  S.applyCommands(w, "a", { groups: [{ shipIds: [ship.id], flight: { mode: "orbit", bodyId, altitude: 80 },
    moduleMissions: { [slots[1].id]: { mode: "capture", bodyId } } }] }, { assess: false });
  S.capture(w, 0); w.time += 10; atBody(w, ship, bodyId); S.capture(w, 10); S.remember(w);
  const observed = S.observe(w, "a").own.find(s => s.id === ship.id);
  assert.deepEqual(observed.extraction, slots[1].captureState.extraction);
  assert.equal(observed.extraction.excavation, 10);
  assert.equal(observed.operationReadiness.stage, "working");
  assert.equal(w.history[ship.id].at(-1).operation.bodyId, bodyId);
  assert.equal(w.moduleHistory[slots[0].id].at(-1).operation, null);
  assert.equal(w.moduleHistory[slots[1].id].at(-1).operation.bodyId, bodyId);
  assert.equal(w.moduleHistory[slots[1].id].at(-1).signature,
    slots[1].coldSignature + S.RULES.extractionStrength);
  assert.equal(w.moduleHistory[slots[0].id].at(-1).signature, slots[0].coldSignature);
  const before = S.decisionState(w);
  ship.x += 10000; w.time++; S.capture(w, 1); S.remember(w);
  assert.equal(ship.extraction.status, "paused");
  assert.ok(S.decisionPoints(w, before).some(c => c.side === "a" && c.reason === "extraction-state-changed"));
  assert.equal(w.moduleHistory[slots[1].id].at(-1).operation, null);
  assert.equal(ship.flight.mode, "orbit");
});
test("the public retrieval contract derives capture dwell times from the pinned rules", () => {
  const protocol = require("../system-service.cjs").protocol;
  for (const rules of [S.RULES, { ...S.RULES, excavationDwell: 1234, captureDwell: 56 }]) {
    const p = protocol({ ...S, RULES: rules });
    const text = JSON.stringify(p);
    assert.ok(text.includes(`${rules.excavationDwell} s excavation persists`));
    assert.ok(text.includes(`${rules.captureDwell} s final coupling`));
  }
});
test("independent capture emission yields only delayed receiver-local extraction evidence", () => {
  const w = world(), ship = w.ships[0], observer = w.ships[1], bodyId = w.relics[0].bodyId;
  const slot = ship.inventory.find(m => m.type === "capture");
  atBody(w, ship, bodyId);
  Object.assign(observer, { layer: 0, x: ship.x + 1000, y: ship.y, vx: ship.vx, vy: ship.vy });
  Object.assign(observer.systems.sensor, { mode: "fixed", heading: Math.PI, width: Math.PI * 2, active: false });
  S.applyCommands(w, "a", { duration: 60, groups: [{ shipIds: [ship.id],
    moduleMissions: { [slot.id]: { mode: "capture", bodyId } } }] });
  S.capture(w, 0);
  for (const time of [0, 10, 20]) { w.time = time; S.remember(w); }
  w.pendingReports = []; S.sense(w);
  const reports = w.pendingReports.filter(r => r.side === "b" && r.type === "operation" && r.data.bodyId === bodyId);
  assert.ok(reports.length);
  assert.ok(reports.every(r => r.availableAt > w.time && r.data.observerId === observer.id));
  assert.ok(reports.every(r => !("shipId" in r.data) && !("excavation" in r.data) && !("coupling" in r.data)));
  assert.equal(S.observe(w, "b").relic.operations.length, 0);
  w.time += S.SENSOR.processingLatency; S.deliver(w);
  assert.ok(S.observe(w, "b").relic.operations.some(o => o.bodyId === bodyId));
});
test("joined shield synchronization retains its original laser mission instead of receiver default clock", () => {
  const w = world(), receiver = w.ships[0];
  receiver.systems.laser.enabled = false;
  const shield = receiver.inventory.find(m => m.type === "shield");
  shield.mission = { ...S.clone(receiver.systems.shield), enabled: true, strategy: "sync-active", syncSystem: "laser" };
  shield.syncedLaserMission = { ...S.clone(receiver.systems.laser), enabled: true, schedule: { period: 2, duty: .5, phase: 0 } };
  const child = S.Topology.split(w, receiver, [shield.id], "a-sync-shield");
  S.Topology.merge(w, child, receiver);
  assert.equal(C.shieldRaisedAt(S.modelBody(receiver), .25), true);
  for (const m of receiver.inventory.filter(m => m.type === "shield" && m.id !== shield.id)) m.mission = { ...receiver.systems.shield, enabled: false };
  assert.equal(C.shieldRaisedAt(S.modelBody(receiver), 1.25), false);
});
test("flight-only edits keep explicit capture module missions and progress; resends are idempotent", () => {
  const w = world(), ship = w.ships[0], bodyId = w.relics[0].bodyId;
  const slot = ship.inventory.find(m => m.type === "capture");
  atBody(w, ship, bodyId);
  S.applyCommands(w, "a", { groups: [{ shipIds: [ship.id], flight: { mode: "orbit", bodyId, altitude: 80 },
    moduleMissions: { [slot.id]: { mode: "capture", bodyId } } }] }, { assess: false });
  S.capture(w, 0); w.time += 10; atBody(w, ship, bodyId); S.capture(w, 10);
  assert.equal(slot.captureState.extraction.excavation, 10);
  const orbit = { groups: [{ shipIds: [ship.id], flight: { mode: "orbit", bodyId, altitude: 140 } }] };
  const validation = S.validateCommands(w, "a", orbit, { assess: false });
  assert.ok(!(validation.warnings || []).some(x => x.code === "CAPTURE_PROGRESS_RESET"));
  assert.ok(!validation.warnings?.some(x => x.dropsCaptureEligibility));
  S.applyCommands(w, "a", orbit, { assess: false });
  assert.equal(slot.captureState.flight.bodyId, bodyId);
  assert.equal(slot.captureState.extraction.excavation, 10);
  const resend = { groups: [{ shipIds: [ship.id], moduleMissions: { [slot.id]: { bodyId, mode: "capture" } } }] };
  assert.ok(!(S.validateCommands(w, "a", resend, { assess: false }).warnings || []).length);
  S.applyCommands(w, "a", resend, { assess: false });
  assert.equal(slot.captureState.extraction.excavation, 10);
  const cleared = S.validateCommands(w, "a", { groups: [{ shipIds: [ship.id], moduleMissions: { [slot.id]: null } }] }, { assess: false });
  assert.ok(!cleared.warnings.some(x => x.code === "CAPTURE_PROGRESS_RESET"));
  const warning = cleared.warnings.find(x => x.code === "CAPTURE_TASK_PAUSED");
  assert.equal(warning.moduleId, slot.id); assert.equal(warning.excavation, 10); assert.match(warning.recovery, /Omit/);
  assert.deepEqual([warning.task, warning.work, warning.excavationStatus, warning.couplingStatus],
    ["cancelled", "paused-until-retasked", "retained", "none"]);
});
test("replacing a hull capture flight labels a pause with retained site excavation, and work actually resumes from it", () => {
  const w = world(), ship = w.ships[0], bodyId = w.relics[0].bodyId;
  const slot = ship.inventory.find(m => m.type === "capture");
  atBody(w, ship, bodyId);
  S.applyCommands(w, "a", { groups: [{ shipIds: [ship.id], flight: { mode: "capture", bodyId, moduleId: slot.id } }] });
  S.capture(w, 0); w.time += 10; atBody(w, ship, bodyId); S.capture(w, 10);
  const command = { groups: [{ shipIds: [ship.id], flight: { mode: "orbit", bodyId, altitude: 140 } }] };
  for (const patch of [{ flight: { mode: "capture", bodyId, moduleId: slot.id } },
    { systems: { laser: { enabled: false } } }]) {
    const review = S.validateCommands(w, "a", { groups: [{ shipIds: [ship.id], ...patch }] }, { assess: false });
    assert.ok(!review.warnings?.some(x => x.dropsCaptureEligibility));
  }
  const warnings = S.validateCommands(w, "a", command, { assess: false }).warnings;
  assert.ok(!warnings.some(x => x.code === "CAPTURE_PROGRESS_RESET"), "excavation is site work; nothing is discarded");
  const warning = warnings.find(x => x.code === "CAPTURE_TASK_PAUSED");
  assert.equal(warning.dropsCaptureEligibility, true);
  assert.equal(warning.mustSee, true);
  assert.equal(warning.shipId, ship.id); assert.equal(warning.path, "groups[0].flight");
  assert.deepEqual([warning.task, warning.work, warning.excavation, warning.excavationStatus, warning.coupling, warning.couplingStatus],
    ["cancelled", "paused-until-retasked", 10, "retained", 0, "none"]);
  assert.match(warning.message, /retained/); assert.doesNotMatch(warning.message, /discard/);
  assert.match(warning.recovery, new RegExp(`moduleMissions\\.${slot.id}`));
  assert.ok(S.preview(w, "a", command, { horizon: 1 }).warnings.some(x => x.code === "CAPTURE_TASK_PAUSED"));
  S.applyCommands(w, "a", command, { assess: false });
  w.time += 5; atBody(w, ship, bodyId); S.capture(w, 5);
  assert.equal(w.sites[bodyId].excavation, 10, "no work while the task is cancelled");
  const retask = { groups: [{ shipIds: [ship.id], flight: { mode: "capture", bodyId, moduleId: slot.id } }] };
  assert.equal((S.validateCommands(w, "a", retask, { assess: false }).warnings || [])
    .filter(x => /^CAPTURE_(PROGRESS_RESET|TASK_PAUSED)$/.test(x.code)).length, 0);
  S.applyCommands(w, "a", retask, { assess: false });
  S.capture(w, 0); w.time += 10; atBody(w, ship, bodyId); S.capture(w, 10);
  assert.equal(slot.captureState.extraction.excavation, 20, "retained excavation resumes");
});
test("replacing a capture flight during final coupling warns of the coupling reset it actually causes", () => {
  const w = world(), ship = w.ships[0], bodyId = w.relics[0].bodyId, R = S.rulesFor(w);
  const slot = ship.inventory.find(m => m.type === "capture");
  atBody(w, ship, bodyId);
  S.applyCommands(w, "a", { groups: [{ shipIds: [ship.id], flight: { mode: "capture", bodyId, moduleId: slot.id } }] });
  S.capture(w, 0);
  w.sites[bodyId].excavation = R.excavationDwell - 5;
  w.time += 15; atBody(w, ship, bodyId); S.capture(w, 15);
  assert.equal(slot.captureState.extraction.coupling, 10);
  const command = { groups: [{ shipIds: [ship.id], flight: { mode: "sequence", legs: [
    { mode: "orbit", bodyId, altitude: 140, direction: 1, timeout: 600 }, { mode: "capture", bodyId, timeout: 3600 }] } }] };
  const warning = S.validateCommands(w, "a", command, { assess: false }).warnings.find(x => x.code === "CAPTURE_PROGRESS_RESET");
  assert.equal(warning.dropsCaptureEligibility, true);
  assert.deepEqual([warning.task, warning.work, warning.excavation, warning.excavationStatus, warning.coupling, warning.couplingStatus],
    ["cancelled", "paused-until-new-task-active", R.excavationDwell, "retained", 10, "reset"]);
  assert.match(warning.message, /coupling is reset/);
  S.applyCommands(w, "a", { groups: [{ shipIds: [ship.id], flight: { mode: "orbit", bodyId, altitude: 140 } }] }, { assess: false });
  S.applyCommands(w, "a", { groups: [{ shipIds: [ship.id], flight: { mode: "capture", bodyId, moduleId: slot.id } }] }, { assess: false });
  S.capture(w, 0); w.time += 4; atBody(w, ship, bodyId); S.capture(w, 4);
  assert.equal(slot.captureState.extraction.excavation, R.excavationDwell);
  assert.equal(slot.captureState.extraction.coupling, 4, "coupling restarted from zero");
});
test("departing with authenticated module-bound cargo ends the site task without resetting completed coupling", () => {
  const w = world(), ship = w.ships[0], bodyId = w.relics[0].bodyId, R = S.rulesFor(w);
  const slot = ship.inventory.find(m => m.type === "capture");
  atBody(w, ship, bodyId);
  S.applyCommands(w, "a", { groups: [{ shipIds: [ship.id], flight: { mode: "capture", bodyId, moduleId: slot.id } }] }, { assess: false });
  S.capture(w, 0);
  w.sites[bodyId].excavation = R.excavationDwell;
  w.time += R.captureDwell; atBody(w, ship, bodyId); S.capture(w, R.captureDwell);
  assert.equal(S.observe(w, "a").own[0].cargoCount, 1);
  w.relics[0].carrierId = "stale-carrier-alias";
  const command = { groups: [{ shipIds: [ship.id], flight: { mode: "escape", heading: 0 } }] };
  const warnings = S.validateCommands(w, "a", command, { assess: false }).warnings;
  assert.ok(!warnings.some(r => r.code === "CAPTURE_PROGRESS_RESET"));
  assert.ok(!warnings.some(r => r.dropsCaptureEligibility));
  const warning = warnings.find(r => r.code === "CAPTURE_TASK_ENDED_WITH_CARGO");
  assert.equal(warning.cargoStatus, "retained-aboard");
  assert.equal(warning.couplingStatus, "complete");
  assert.match(warning.message, /cargo stays aboard; only the site task ends/);
  assert.doesNotMatch(warning.message, /coupling.*reset/);
  const completed = S.clone(slot.captureState);
  S.applyCommands(w, "a", command, { assess: false });
  assert.equal(S.carriedRelics(w, ship)[0].moduleId, slot.id);
  const other = ship.inventory.find(m => m.type === "capture" && m !== slot);
  other.captureState = { ...completed, originId: ship.id,
    flight: { mode: "capture", bodyId: w.relics[1].bodyId },
    extraction: { bodyId: w.relics[1].bodyId, excavation: R.excavationDwell, coupling: 10, active: true } };
  const reset = S.validateCommands(w, "a", { groups: [{ shipIds: [ship.id], moduleMissions: { [other.id]: null } }] },
    { assess: false }).warnings.find(r => r.code === "CAPTURE_PROGRESS_RESET");
  assert.equal(reset.moduleId, other.id, "Cargo on another module cannot hide unfinished coupling.");
  assert.match(reset.message, /Other authenticated cargo stays aboard/);
});

