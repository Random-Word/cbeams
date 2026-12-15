"use strict";
const restoreBoundary = require("./helpers/native-boundary.cjs");
const test = require("node:test"), assert = require("node:assert/strict");
const S = require("../system-model.js"), B = require("../system-battle.js"), { hash, protocol } = require("../system-service.cjs");
const { brief } = require("../system-ai.cjs");
const fs = require("node:fs"), path = require("node:path");
function proof(name, data) {
  const root = path.resolve(__dirname, "..", ".test-work", "local-fleet-validation");
  fs.mkdirSync(root, { recursive: true });
  fs.writeFileSync(path.join(root, `${name}.json`), JSON.stringify(data, null, 2));
}
function pair({ sensorless = false } = {}) {
  const w = S.create(1573, 12, { rulesVersion: 21 });
  for (const side of ["a", "b"]) {
    const p = S.initialPlan(side, w.entryBearings[side], w.arrival);
    p.ships = [p.ships[0]];
    p.ships[0].modules = { drive: 4, sensor: sensorless ? 0 : 2, laser: 2, shield: sensorless ? 4 : 2, capture: 2 };
    p.speed = 0; S.deploy(w, side, p);
  }
  const a = w.ships[0];
  const ids = a.inventory.filter(m => ["drive", "laser", "shield", "capture"].includes(m.type))
    .filter((m, i) => i % 2 === 0).map(m => m.id);
  S.applyCommands(w, "a", { reconfigure: [{ kind: "separate", shipId: a.id, moduleIds: ids, childId: "a-local" }] });
  return { w, a, b: w.ships.find(s => s.id === "a-local") };
}
function totals(w) {
  return w.ships.filter(s => s.side === "a").reduce((sum, s) => {
    const mass = S.mass(s);
    for (const [key, value] of Object.entries({ mass, px: mass * s.vx, py: mass * s.vy,
      cx: mass * s.x, cy: mass * s.y, hp: s.inventory.reduce((n, m) => n + m.hp, 0),
      bank: s.shieldBank })) sum[key] = (sum[key] || 0) + value;
    return sum;
  }, {});
}
function transfer(a, b, ids) { return { reconfigure: [{ kind: "dock", shipId: a.id, targetId: b.id, moduleIds: ids }] }; }
function physicalSteps(w, intervals) {
  let boundary = w.time, steps = 0;
  for (const seconds of intervals) {
    boundary += seconds;
    while (w.time < boundary - 1e-8) {
      const dt = S.stepSize(w, boundary - w.time);
      assert.ok(dt > 0);
      S.moveShips(w, dt); S.afterStep(w, dt); steps++;
    }
    S.applyCommands(w, "a", { groups: [] });
  }
  return steps;
}
test("scoped local-fleet work uses explicit epochs and preserves unrelated coupling records without fleet traversal", () => {
  const { w, a, b } = pair(), F = require("../local-fleet.js");
  w.localCouplings["unrelated-a|unrelated-b"] = { since: 3, before: true };
  const unrelated = w.localCouplings["unrelated-a|unrelated-b"];
  w.ships = new Proxy(w.ships, { get() { throw new Error("Scoped local fleet traversed world ships."); } });
  F.before(w, S.RULES, { ships: [a, b] });
  F.step(w, 4, S.RULES, { at: 10, ships: [a, b] });
  assert.equal(F.status(w, a, b, S.RULES, { at: 11 }).dwell, 5);
  assert.equal(w.localCouplings["unrelated-a|unrelated-b"], unrelated);
  delete b.localFleetId;
  F.before(w, S.RULES, { ships: [a, b] });
  assert.equal(w.localCouplings[[a.id, b.id].sort().join("|")], undefined);
  assert.equal(w.localCouplings["unrelated-a|unrelated-b"], unrelated);
  assert.equal(w.time, 0);
});
test("persistent far or cross-layer memberships and distant friendly rendezvous retain bounded strategic step counts", () => {
  const far = pair({ sensorless: true }); far.b.x += 1e6;
  assert.equal(S.stepSize(far.w, 30), 30);
  const farSteps = physicalSteps(far.w, [3600]); assert.equal(farSteps, 120);
  assert.equal(far.a.localFleetId, far.b.localFleetId);
  const layers = pair({ sensorless: true }); layers.b.layer = 1;
  assert.equal(S.stepSize(layers.w, 30), 30);
  assert.equal(physicalSteps(layers.w, [300]), 10);
  const approach = pair({ sensorless: true }); approach.b.x += 1e7;
  delete approach.a.localFleetId; delete approach.b.localFleetId;
  S.applyCommands(approach.w, "a", { groups: [{ shipIds: [approach.b.id],
    flight: { mode: "rendezvous", shipId: approach.a.id } }] });
  assert.equal(S.stepSize(approach.w, 30), 30);
  assert.equal(approach.b.docking.guidance.period, 30);
  const approachSteps = physicalSteps(approach.w, [3600]); assert.equal(approachSteps, 120);
  assert.ok(approach.b.docking);
  const forecast = S.preview(approach.w, "a", {}, { horizon: 300 });
  assert.equal(forecast.paths.find(p => p.id === approach.b.id).docking.guidance.period, 30);
  proof("sampling-performance", { persistentFleetStepsPerHour: farSteps, distantRendezvousStepsPerHour: approachSteps,
    oldQuarterSecondStepsPerHour: 14400, distantGuidanceCadence: approach.b.docking.guidance.period });
});
test("reachable closing speed and acceleration trigger close precision before contact; cache epochs bound physical steps and survive distant pauses", () => {
  const closing = pair(); closing.b.x += 10000; closing.b.vx = -500;
  assert.equal(S.stepSize(closing.w, 30), .25);
  const powered = pair(); powered.b.x += 30;
  assert.equal(S.stepSize(powered.w, 30), .25);
  const unpowered = pair({ sensorless: true }); unpowered.b.x += 30;
  for (const ship of [unpowered.a, unpowered.b]) for (const m of ship.inventory.filter(m => m.type === "drive")) m.hp = 0;
  assert.equal(S.stepSize(unpowered.w, 30), 30);
  const far = pair({ sensorless: true }); far.b.x += 100000; far.b.vx = 2; far.a.vx = 100;
  delete far.a.localFleetId; delete far.b.localFleetId;
  S.applyCommands(far.w, "a", { groups: [{ shipIds: [far.b.id], flight: { mode: "rendezvous", shipId: far.a.id } }] });
  const full = S.clone(far.w), paused = S.clone(far.w), initialCache = S.clone(far.b.docking.guidance);
  assert.equal(initialCache.period, 30);
  const dt = S.stepSize(far.w, 3.13); S.moveShips(far.w, dt); S.afterStep(far.w, dt);
  assert.deepEqual(far.b.docking.guidance, initialCache);
  assert.ok(S.stepSize(far.w, 60) <= initialCache.until - far.w.time);
  physicalSteps(full, [300]); physicalSteps(paused, [3.13, 7.07, 9.31, 280.49]);
  for (const id of [far.a.id, far.b.id]) {
    const a = full.ships.find(s => s.id === id), b = paused.ships.find(s => s.id === id);
    for (const k of ["x", "y", "vx", "vy"]) assert.ok(Math.abs(a[k] - b[k]) < 1e-8, `${id}.${k}`);
  }
});
test("numerical moving friendly rendezvous matches velocity and associates distinct hulls without receiver retasking", async () => {
  const { w, a, b } = pair();
  delete a.localFleetId; delete b.localFleetId;
  a.vx = b.vx = 2; b.x += 20; b.vy = .5;
  const receiverFlight = S.clone(a.flight), receiverInventory = a.inventory.map(m => m.id), start = b.x;
  S.applyCommands(w, "a", { groups: [{ shipIds: [b.id], flight: { mode: "rendezvous", shipId: a.id } }] });
  const forecast = S.preview(w, "a", {}, { horizon: 300 });
  const path = forecast.paths.find(p => p.id === b.id), Play = require("../play-state.js");
  assert.equal(path.docking.status, "local-fleet");
  assert.equal(path.goalReachedAt, path.docking.completedAt);
  assert.equal(path.rendezvous.safeRoute.arrivalAt, path.docking.completedAt);
  const view = Play.commander(S.observe(w, "a"));
  const rescue = Play.rescueReadiness(view, {}, forecast).find(r => r.shipId === b.id);
  const coordination = Play.coordinationSummary(view, forecast).rows.find(r => r.shipId === b.id);
  assert.equal(coordination.status, "goal-reached-in-forecast");
  assert.equal(coordination.arrivalAt, rescue.earliestTransferAt);
  assert.deepEqual(coordination.rendezvous, rescue.rendezvous);
  assert.equal(rescue.rendezvous.transferAt, null);
  for (let i = 0; i < 20 && !b.localFleetId; i++) await S.advance(w, 60);
  assert.ok(b.localFleetId); assert.equal(b.localFleetId, a.localFleetId);
  assert.ok(a.alive && b.alive && b.inventory.length);
  assert.deepEqual(a.flight, receiverFlight); assert.deepEqual(a.inventory.map(m => m.id), receiverInventory);
  assert.ok(Math.abs(b.x - start) > 1);
  const status = S.observe(w, "a").own.find(s => s.id === b.id).localFleet.members[0];
  assert.ok(status.distance <= 1 && status.relativeSpeed <= .1 && status.dwell >= 10);
  assert.ok(w.events.some(e => e.type === "local-fleet-joined"));
  assert.ok(!w.events.some(e => e.type === "groups-merged"));
  assert.ok(S.observe(w, "b").own.every(s => !s.localFleet?.members.some(m => m.shipId === a.id)));
  proof("numerical-rendezvous", { time: w.time, receiverFlight, readiness: status,
    ships: [a, b].map(s => ({ id: s.id, x: s.x, y: s.y, vx: s.vx, vy: s.vy,
      mass: S.mass(s), localFleetId: s.localFleetId, moduleIds: s.inventory.map(m => m.id) })),
    event: w.events.find(e => e.type === "local-fleet-joined") });
});
test("queued following flight suppresses automatic association; serialized guidance and irregular pauses preserve physical result", async () => {
  const { w, a, b } = pair({ sensorless: true });
  delete a.localFleetId; delete b.localFleetId;
  b.x += 20; b.vy = .5;
  S.applyCommands(w, "a", { groups: [{ shipIds: [b.id], flight: { mode: "sequence", legs: [
    { mode: "rendezvous", shipId: a.id, timeout: 300 }, { mode: "burn", heading: 1, power: .3, duration: 20 }
  ] } }] });
  const restored = await restoreBoundary(w);
  await S.advance(w, 100); await S.advance(restored, 100);
  assert.deepEqual(restored, w); assert.equal(b.localFleetId, undefined);
  assert.ok(b.flightProgress.transitions.some(t => t.mode === "rendezvous"));
  const fixture = pair({ sensorless: true }); delete fixture.a.localFleetId; delete fixture.b.localFleetId;
  fixture.b.x += 20; fixture.b.vy = .5;
  S.applyCommands(fixture.w, "a", { groups: [{ shipIds: [fixture.b.id], flight: { mode: "rendezvous", shipId: fixture.a.id } }] });
  const full = S.clone(fixture.w), paused = S.clone(fixture.w);
  physicalSteps(full, [60]); physicalSteps(paused, [3.13, 7.07, 9.31, 40.49]);
  for (const id of [fixture.a.id, fixture.b.id]) {
    const x = full.ships.find(s => s.id === id), y = paused.ships.find(s => s.id === id);
    for (const k of ["x", "y", "vx", "vy"]) assert.ok(Math.abs(x[k] - y[k]) < 1e-8, `${id}.${k}: ${x[k]} / ${y[k]}`);
    assert.equal(x.localFleetId, y.localFleetId);
  }
});
test("sealed transfer conserves COM momentum damaged/dead hardware banks clocks unknown fields and loaded-module ownership", async () => {
  const { w, a, b } = pair();
  await S.advance(w, 60);
  const laser = a.inventory.find(m => m.type === "laser"), cargo = a.inventory.find(m => m.type === "capture");
  laser.hp = 0; laser.nextFire = 345; laser.launchedShotIndex = 71; laser.laserAimCursor = 9;
  laser.futureHardwareField = { future: [9, 4] };
  laser.mission = { ...a.systems.laser, enabled: false, firePolicy: "standard" }; laser.actuationGroup = "original-array";
  Object.assign(w.relics[0], { kind: "carried", moduleId: cargo.id, carrierId: a.id, bodyId: null });
  b.x += .2; b.vx += .01;
  const before = totals(w), hardware = S.clone([laser, cargo]), flights = [S.clone(a.flight), S.clone(b.flight)];
  S.applyCommands(w, "a", transfer(a, b, [laser.id, cargo.id]));
  for (const [key, value] of Object.entries(before)) assert.ok(Math.abs(totals(w)[key] - value) < 1e-7, key);
  assert.deepEqual(b.inventory.filter(m => [laser.id, cargo.id].includes(m.id)), hardware);
  assert.deepEqual([a.flight, b.flight], flights);
  assert.equal(S.carriedRelics(w, a).length, 0); assert.equal(S.carriedRelics(w, b).length, 1);
  assert.doesNotThrow(() => S.validateCommands(w, "a", { groups: [{ shipIds: [a.id], flight: { mode: "crash-translate", toLayer: 1 } }] }));
  assert.throws(() => S.validateCommands(w, "a", { groups: [{ shipIds: [b.id], flight: { mode: "crash-translate", toLayer: 1 } }] }));
  assert.ok(w.dockingDissipation > 0);
  proof("transfer-conservation", { before, after: totals(w), movedHardware: hardware,
    dissipated: w.dockingDissipation, cargoOwner: S.cargoOwner(w, w.relics[0]).id });
});
test("a coupled dock without moduleIds merges immediately and publishes at the current epoch", async () => {
  const { w, a, b } = pair();
  await S.advance(w, 60);
  S.applyCommands(w, "a", { reconfigure: [{ kind: "dock", shipId: b.id, targetId: a.id }] });
  assert.equal(b.alive, false);
  assert.equal(b.inventory.length, 0);
  assert.equal(b.mergedInto, a.id);
  assert.equal(w.events.findLast(e => e.type === "groups-merged").time, w.time);
  const commander = S.observe(w, "a").own.find(ship => ship.id === a.id).receivedIntel.friendly;
  const captain = require("../captain-model.js").observation(w, S, a).intelligence.friendly;
  for (const hull of [a, b]) {
    const fix = commander[hull.id];
    assert.deepEqual(fix, { id: hull.id, layer: hull.layer, x: hull.x, y: hull.y, vx: hull.vx, vy: hull.vy,
      radius: hull.radius, epoch: w.time, accelerationBound: 0, ended: !hull.alive });
    assert.deepEqual(captain.find(row => row.id === hull.id), fix);
  }
});
test("coupled partial dock supplies the receiver's drives for same-boundary validation", async () => {
  const { w, a, b } = pair();
  await S.advance(w, 60);
  for (const drive of b.inventory.filter(m => m.type === "drive")) drive.hp = 0;
  const drive = a.inventory.find(m => m.type === "drive");
  const command = { ...transfer(a, b, [drive.id]), groups: [{ shipIds: [b.id],
    flight: { mode: "burn", power: .1, heading: 0, duration: 5 } }] };
  assert.throws(() => S.validateCommands(w, "a", { groups: command.groups }, { assess: false }),
    e => e.issues.some(issue => issue.code === "NO_PROPULSION"));
  S.applyCommands(w, "a", command, { assess: false });
  assert.equal(a.alive, true);
  assert.equal(b.inventory.find(m => m.id === drive.id), drive);
  assert.equal(b.flight.mode, "burn");
  assert.equal(w.events.findLast(e => e.type === "modules-transferred").time, w.time);
});
test("an uncoupled partial dock survives restore, then moves only surviving selected hardware at coupling", async () => {
  const { w, a, b } = pair();
  const [drive, doomed] = [a.inventory.find(m => m.type === "drive"), a.inventory.find(m => m.type === "laser")];
  const command = transfer(a, b, [drive.id, doomed.id]);
  const forecast = S.preview(w, "a", command, { horizon: 20 });
  assert.equal(forecast.paths.find(row => row.id === a.id).docking.status, "transferred");
  S.applyCommands(w, "a", command);
  assert.deepEqual(S.observe(w, "a").own.find(s => s.id === a.id).docking.moduleIds, [drive.id, doomed.id]);
  assert.ok(a.inventory.includes(drive));
  const restored = await restoreBoundary(w), source = restored.ships.find(s => s.id === a.id),
    target = restored.ships.find(s => s.id === b.id);
  assert.deepEqual(source.docking.moduleIds, [drive.id, doomed.id]);
  source.inventory.find(m => m.id === doomed.id).hp = 0;
  physicalSteps(restored, [9.75]);
  assert.ok(source.inventory.some(m => m.id === drive.id));
  physicalSteps(restored, [.25]);
  assert.equal(source.docking, undefined);
  assert.ok(source.alive && target.alive);
  assert.ok(source.inventory.some(m => m.id === doomed.id));
  assert.ok(target.inventory.some(m => m.id === drive.id));
  assert.deepEqual(restored.events.findLast(e => e.type === "modules-transferred").moduleIds, [drive.id]);
});
test("coincident paid deployment groups and split children associate but require dwell; no-drive far rendezvous rejects", async () => {
  const w = S.create(1573, 12);
  for (const side of ["a", "b"]) {
    const p = S.initialPlan(side, w.entryBearings[side], w.arrival); p.speed = 0;
    // 7ae9cbf ends a match at once when both sides are immobile, so each side's second hull has a drive;
    // the first hull still has no propulsion of its own for the far-rendezvous rejection.
    p.ships = [0, 5].map((offset, i) => ({ ...S.clone(p.ships[0]), id: `${side}-${i + 1}`, offset,
      modules: i ? { drive: 1, sensor: 1, capture: 1 } : { sensor: 1, capture: 1 } }));
    S.deploy(w, side, p);
  }
  const [a, b] = w.ships.filter(s => s.side === "a");
  assert.equal(a.localFleetId, b.localFleetId);
  assert.equal(S.observe(w, "a").own[0].localFleet.members[0].ready, false);
  await S.advance(w, 60);
  assert.ok(S.observe(w, "a").own[0].localFleet.members[0].ready);
  b.x += 20; const before = hash(w);
  assert.throws(() => S.applyCommands(w, "a", { groups: [{ shipIds: [a.id], flight: { mode: "rendezvous", shipId: b.id } }] }),
    e => e.issues[0].code === "DOCK_NO_PROPULSION");
  assert.equal(hash(w), before);
});
test("wrong side, layer, unknown IDs and invalid later docks roll back the entire command", async () => {
  for (const kind of ["side", "layer", "unknown", "later"]) {
    const { w, a, b } = pair();
    if (kind !== "dwell") await S.advance(w, 60);
    if (kind === "side") b.side = "b";
    if (kind === "layer") b.layer = 1;
    if (kind === "range") b.x += 2;
    if (kind === "speed") b.vx += .2;
    const command = transfer(a, b, [kind === "unknown" ? "unknown" : a.inventory[0].id]);
    if (kind === "later") command.reconfigure.push({ kind: "dock", shipId: a.id, targetId: b.id, moduleIds: ["missing"] });
    const before = hash(w);
    assert.throws(() => S.applyCommands(w, "a", command), e => !!e.issues);
    assert.equal(hash(w), before, kind);
    if (["side", "layer"].includes(kind)) {
      assert.throws(() => S.applyCommands(w, "a", { groups: [{ shipIds: [a.id],
        flight: { mode: "rendezvous", shipId: b.id } }] }), e => !!e.issues);
      assert.equal(hash(w), before, `${kind} friendly target`);
    }
  }
});
test("real departure defers a new dock transfer without dissolving fleet or retasking the receiver", async () => {
  const { w, a, b } = pair(); await S.advance(w, 60);
  const sourceFlight = S.clone(a.flight), fleetId = a.localFleetId;
  S.applyCommands(w, "a", { groups: [{ shipIds: [b.id], flight: { mode: "burn", heading: 0, power: 1, duration: 20 } }] });
  await S.advance(w, 60);
  assert.equal(a.localFleetId, fleetId); assert.equal(b.localFleetId, fleetId);
  assert.deepEqual(a.flight, sourceFlight); assert.ok(b.vx > a.vx + .1);
  assert.equal(S.observe(w, "a").own.find(s => s.id === a.id).localFleet.members[0].ready, false);
  const receiverFlight = S.clone(b.flight), module = a.inventory[0];
  S.applyCommands(w, "a", transfer(a, b, [module.id]));
  assert.deepEqual(a.docking.moduleIds, [module.id]);
  assert.ok(a.inventory.includes(module));
  assert.deepEqual(b.flight, receiverFlight);
});
test("close dwell remains ten physical seconds and a real departure/reattachment restarts it; CLI brief retains readiness", async () => {
  const { w, a, b } = pair();
  assert.equal(physicalSteps(w, [9.75]), 39);
  assert.equal(S.observe(w, "a").own[0].localFleet.members[0].ready, false);
  physicalSteps(w, [.25]); assert.ok(S.observe(w, "a").own[0].localFleet.members[0].ready);
  S.applyCommands(w, "a", { groups: [{ shipIds: [b.id], flight: { mode: "burn", heading: 0, power: 1, duration: 20 } }] });
  await S.advance(w, 60);
  assert.equal(S.observe(w, "a").own[0].localFleet.members[0].status, "separated");
  S.applyCommands(w, "a", { groups: [{ shipIds: [b.id], flight: { mode: "rendezvous", shipId: a.id } }] });
  const underway = S.observe(w, "a"), compact = brief(underway).own.find(s => s.id === b.id);
  for (const key of ["docking", "localFleetId", "localFleet"]) assert.deepEqual(compact[key], underway.own.find(s => s.id === b.id)[key]);
  await S.advance(w, 60);
  assert.equal(S.observe(w, "a").own[0].localFleet.members[0].ready, false);
  for (let i = 0; i < 15 && !S.observe(w, "a").own[0].localFleet.members[0].ready; i++) await S.advance(w, 60);
  const o = S.observe(w, "a");
  assert.ok(o.own[0].localFleet.members[0].ready); assert.ok(b.friendlyArrival);
  assert.deepEqual(brief(o).own.find(s => s.id === b.id).friendlyArrival, b.friendlyArrival);
});
test("all hardware transfer leaves historical inactive shell that cannot be resurrected or reused; departure resets readiness", async () => {
  const { w, a, b } = pair(); await S.advance(w, 60);
  const ids = a.inventory.map(m => m.id);
  S.applyCommands(w, "a", transfer(a, b, ids));
  assert.equal(a.alive, false); assert.equal(a.inventory.length, 0); assert.equal(S.mass(a), 0);
  assert.throws(() => S.applyCommands(w, "a", transfer(b, a, [ids[0]])));
  assert.throws(() => S.applyCommands(w, "a", { reconfigure: [{ kind: "separate", shipId: b.id, moduleIds: [ids[0]], childId: a.id }] }));
  const fixture = pair(); await S.advance(fixture.w, 60); fixture.b.x += 5;
  assert.equal(S.observe(fixture.w, "a").own.find(s => s.id === fixture.a.id).localFleet.members[0].status, "separated");
  await S.advance(fixture.w, 60);
  fixture.b.x = fixture.a.x;
  const [pending] = fixture.a.inventory;
  S.applyCommands(fixture.w, "a", transfer(fixture.a, fixture.b, [pending.id]));
  assert.deepEqual(fixture.a.docking.moduleIds, [pending.id]);
  assert.ok(fixture.a.inventory.includes(pending));
});
test("tactical transfer retains in-flight pulses through a paused native save", async () => {
  const { w, a, b } = pair();
  for (const s of w.ships) {
    s.x = s.side === "a" ? 0 : 500; s.y = 0; s.vx = s.side === "a" ? 1 : -1;
    s.systems.shield.enabled = false; s.systems.sensor.active = true;
    for (const m of s.inventory.filter(m => m.type === "shield")) m.mission.enabled = false;
  }
  S.remember(w); physicalSteps(w, [S.RULES.dockDwell]);
  await B.enter(w, S, [[a.id, w.ships[1].id]]);
  w.engagement.config.c = 1000;
  const fresh = S.clone(w);
  for (let i = 0; i < 120 && !fresh.tacticalFrame?.beams?.length; i++) await B.advance(fresh, S, .5);
  const source = fresh.ships.find(s => s.id === a.id), target = fresh.ships.find(s => s.id === b.id);
  assert.ok(fresh.tacticalFrame?.beams?.length, JSON.stringify(fresh.events.slice(-5)));
  S.applyCommands(fresh, "a", transfer(source, target, [source.inventory.find(m => m.type === "laser").id]));
  const saved = await restoreBoundary(fresh);
  await B.advance(fresh, S, 1); await B.advance(saved, S, 1);
  assert.deepEqual(saved, fresh);
  assert.ok(protocol(S).flightModes.rendezvous.includes("shipId"));
});
