"use strict";
const test = require("node:test"), assert = require("node:assert/strict");
const S = require("../system-model.js"), C = require("../combat-model.js"), B = require("../system-battle.js");
const { deliverContact } = require("./helpers/delivered-contact.cjs");
const command = (flight, id = "a-1", duration = 60) => ({ duration, groups: [{ shipIds: [id], flight }] });
// A distant mobile reserve keeps side a operational when the tested hull loses
// every drive; otherwise the shared immobile-side end condition (7ae9cbf)
// completes the match before the translation outcome can be inspected.
function world(design = { drive: 4, sensor: 1, laser: 1, capture: 1 }, { reserve = false, rulesVersion = 21 } = {}) {
  const w = S.create(1573, 12, { relicCount: 1, victoryTarget: 1, rulesVersion });
  for (const side of ["a", "b"]) {
    const p = S.initialPlan(side, w.entryBearings[side], w.arrival); p.ships = p.ships.slice(0, side === "a" && reserve ? 2 : 1); p.ships[0].modules = design;
    if (p.ships[1]) p.ships[1].modules = { drive: 1 };
    S.deploy(w, side, p);
  }
  Object.assign(w.ships.find(s => s.id === "a-1"), { layer: 0, x: 450000, y: 0, vx: 600, vy: 0 });
  Object.assign(w.ships.find(s => s.side === "b"), { layer: 0, x: -3500000, y: 0, vx: 0, vy: 0 });
  if (reserve) Object.assign(w.ships.find(s => s.id === "a-2"), { layer: 0, x: -3500000, y: 1000000, vx: 0, vy: 0 });
  return w;
}
const gate = (id, toLayer) => ({ mode: "translate", nodeId: id, ...(toLayer === undefined ? {} : { toLayer }) });
test("public fixed endpoints scale position exactly, preserve velocity and have disjoint adjacent pairs", () => {
  const p = { layer: 0, x: 1234567.25, y: -987654.125, vx: 517.4, vy: -13.8 };
  assert.deepEqual(S.Space.mapPosition(S.Space.mapPosition(p, 1), 0), p);
  assert.deepEqual(S.Space.mapPosition(S.Space.mapPosition(S.Space.mapPosition(S.Space.mapPosition(p, 1), 2), 1), 0), p);
  for (const g of S.Space.GATEWAYS) {
    const a = S.Space.endpoint(g, g.lower), b = S.Space.endpoint(g, g.upper);
    assert.equal(b.x, a.x / 4); assert.equal(b.y, a.y / 4);
    assert.ok(Math.hypot(g.anchor.x, g.anchor.y) > 400000);
  }
  const nodes = S.Space.gateways(1);
  for (const a of nodes.filter(g => g.toLayer === 0)) for (const b of nodes.filter(g => g.toLayer === 2))
    assert.ok(Math.hypot(a.x - b.x, a.y - b.y) > 2 * S.Space.APERTURE);
  const w = world();
  for (const flight of [gate("gate-0-1-0-0", 2), gate("gate-1-2-0-0", 2), gate("unknown", 1)])
    assert.throws(() => S.applyCommands(w, "a", command(flight)), e => !!e.issues[0].recovery);
});
test("armed 600 km/s swept aperture crossing splits coarse steps, never jumps on proximity or oscillates", async () => {
  const w = world(), ship = w.ships[0]; ship.x = 446000;
  await S.advance(w, 60); assert.equal(ship.layer, 0);
  ship.x = 446000; ship.vx = 600; w.history = {}; S.remember(w);
  const cmd = command(gate("gate-0-1-0-0"), "a-1", 60);
  const forecast = S.preview(w, "a", cmd).paths[0];
  S.applyCommands(w, "a", cmd); await S.advance(w, 60);
  assert.equal(ship.layer, 1);
  assert.ok(ship.lastTranslation.time - (w.time - w.lastAdvance.actualDuration) < 4);
  assert.equal(w.lastAdvance.actualDuration, 60);
  const endpoint = forecast.points.at(-1);
  for (const key of ["x", "y", "vx", "vy"])
    assert.ok(Math.abs(ship[key] - endpoint[key]) < 1e-8, `${key} agrees with the path at the forecast boundary`);
  const lost = ship.inventory.filter(m => !m.hp).length;
  await S.advance(w, 60); assert.equal(ship.layer, 1); assert.equal(ship.layerSegment, 1);
  assert.equal(ship.inventory.filter(m => !m.hp).length, lost);
});
test("normal gateway guidance acquires a feasible approach from rest, not just prealigned ballistic fixtures", async () => {
  const w = world(), ship = w.ships[0];
  Object.assign(ship, { layer: 1, x: 210000, y: 15000, vx: 0, vy: 0 });
  const cmd = command({ mode: "sequence", legs: [
    { mode: "translate", nodeId: "gate-1-2-0-0", toLayer: 2, timeout: 3000 }, { mode: "coast", duration: 1 },
  ] });
  S.applyCommands(w, "a", cmd);
  for (let i = 0; ship.layer === 1 && i < 5; i++) await S.advance(w, 900);
  assert.equal(ship.layer, 2); assert.equal(ship.alive, true); assert.ok(Math.hypot(ship.vx, ship.vy) > 10);
  assert.equal(ship.lastTranslation.lostDrives.length, 0);
});
test("emergency translation damages deterministic ceil half drives once; can strand; relic is forbidden", async () => {
  const w = world({ drive: 3, sensor: 1, capture: 1 }, { reserve: true }), ship = w.ships[0];
  ship.vx = 75; const initialX = ship.x, live = ship.inventory.filter(m => m.type === "drive").map(m => m.id).sort();
  S.applyCommands(w, "a", command({ mode: "crash-translate", toLayer: 1 })); await S.advance(w, 60);
  assert.deepEqual(ship.lastTranslation.lostDrives, live.slice(0, 2)); assert.equal(S.moduleCount(ship, "drive"), 1);
  assert.equal(ship.lastTranslation.time, 10);
  assert.ok(Math.abs(ship.lastTranslation.before.x - (initialX + 750)) < 1);
  assert.equal(ship.vx, ship.lastTranslation.before.vx);
  assert.throws(() => S.applyCommands(w, "a", command({ mode: "crash-translate", toLayer: 1 })));
  await S.advance(w, 60); assert.equal(S.moduleCount(ship, "drive"), 1);
  S.applyCommands(w, "a", command({ mode: "crash-translate", toLayer: 2 })); await S.advance(w, 60);
  assert.equal(S.moduleCount(ship, "drive"), 0); assert.equal(ship.layer, 2);
  assert.throws(() => S.applyCommands(w, "a", command(gate("gate-1-2-0-0", 1))), e => e.issues[0].code === "NO_PROPULSION");
  const carrier = world(); carrier.relic = { kind: "carried", carrierId: "a-1", moduleId: carrier.ships[0].inventory.find(m => m.type === "capture").id };
  for (const flight of [gate("gate-0-1-0-0"), { mode: "crash-translate", toLayer: 1 }])
    assert.throws(() => S.applyCommands(carrier, "a", command(flight)), e => e.issues[0].code === "RELIC_TRANSLATION_FORBIDDEN");
});
test("loss of drives after a standalone gateway is armed reports actionable own failure, never crash fallback", async () => {
  const w = world(undefined, { reserve: true }), ship = w.ships[0];
  S.applyCommands(w, "a", command(gate("gate-0-1-0-0", 1)));
  for (const m of ship.inventory) if (m.type === "drive") m.hp = 0;
  await S.advance(w, 60);
  assert.equal(ship.layer, 0); assert.ok(ship.translationFailure.recovery);
  assert.equal(w.lastAdvance.causes[0].reason, "translation-failed");
  const events = w.events.filter(e => e.type === "translation-failed").length;
  await S.advance(w, 60);
  assert.equal(w.events.filter(e => e.type === "translation-failed").length, events);
});
test("deep integration is gravity-free, while default layer 0 RK4 stays unchanged", () => {
  const w = world(), p = { x: 4000000, y: 0, vx: 30, vy: 5 };
  assert.deepEqual(S.integrate(w.bodies, { ...p, layer: 2 }, 0, 30), { x: 4000900, y: 150, vx: 30, vy: 5, layer: 2 });
  assert.deepEqual(S.integrate(w.bodies, p, 0, 30), S.integrate(w.bodies, { ...p, layer: 0 }, 0, 30));
  assert.notEqual(S.integrate(w.bodies, p, 0, 30).vx, 30);
});
test("retarded histories never bridge layer discontinuities; departed old-layer light remains causal", () => {
  const h = [{ time: 0, layer: 0, segment: 0, x: 1000, y: 0, vx: 0, vy: 0, alive: true },
    { time: 1, layer: 0, segment: 0, x: 1000, y: 0, vx: 0, vy: 0, alive: true },
    { time: 1, layer: 1, segment: 1, x: 250, y: 0, vx: 0, vy: 0, alive: true },
    { time: 3, layer: 1, segment: 1, x: 250, y: 0, vx: 0, vy: 0, alive: true }];
  const old = C.retardedSample(h, { layer: 0, x: 0, y: 0 }, 1.5, 1000);
  assert.ok(Math.abs(old.epoch - 0.5) < 1e-8); assert.equal(old.x, 1000);
  assert.equal(C.retardedSample(h, { layer: 2, x: 0, y: 0 }, 1.5, 1000), null);
  assert.equal(C.retardedSample(h, { layer: 0, x: 0, y: 0 }, 3, 1000), null);
  assert.equal(C.sampleHistory(h, 1.0001).layer, 1);
});
test("same-layer deep causal lasers work; identical cross-layer positions are invisible and unhittable", async () => {
  for (const [ownLayer, targetLayer] of [[1, 1], [2, 2], [1, 2]]) {
    const w = world(), [a, b] = w.ships;
    Object.assign(a, { layer: ownLayer, x: 400000, y: 10000, vx: 1, vy: 0 });
    Object.assign(b, { layer: targetLayer, x: ownLayer === targetLayer ? 400300 : a.x, y: 10000, vx: -1, vy: 0 });
    for (const s of w.ships) { s.systems.shield.enabled = false; Object.assign(s.systems.sensor, { mode: "fixed", width: Math.PI * 2 }); }
    w.history = {}; S.remember(w); await B.enter(w, S, [["a-1", "b-1"]]); await S.advance(w, 60);
    const o = S.observe(w, "a");
    assert.equal(o.contacts.some(c => c.kind === "track"), ownLayer === targetLayer);
    assert.equal(o.events.some(e => e.type === "combat-fire"), ownLayer === targetLayer);
    if (ownLayer !== targetLayer) assert.deepEqual(b.inventory.map(m => m.hp), b.inventory.map(m => m.maxHp));
    assert.ok(o.contacts.every(c => c.layer === ownLayer));
  }
});
test("four adjacent-node route, subsequent burn, forecast and input replay agree across all three layers", async () => {
  const w = world();
  w.ships[0].vx = 0;
  const initial = S.clone(w);
  const flight = { mode: "sequence", legs: [{ mode: "coast", duration: 1 },
    ...["gate-0-1-0-0", "gate-1-2-0-0", "gate-1-2-1-0", "gate-0-1-2-0"]
      .map((nodeId, i) => ({ mode: "translate", nodeId, toLayer: [1, 2, 1, 0][i], timeout: 12000 })),
    { mode: "burn", heading: Math.PI / 2, power: 0.5, duration: 2 }] };
  const cmd = command(flight), turns = [];
  S.applyCommands(w, "a", cmd);
  while ((w.ships[0].layerSegment ?? 0) < 4 && turns.length < 28) { turns.push(900); await S.advance(w, 900); }
  turns.push(60); await S.advance(w, 60);
  assert.equal(w.ships[0].layerSegment, 4); assert.equal(w.ships[0].layer, 0);
  const forecast = S.preview(initial, "a", cmd, { horizon: w.time }).paths[0], endpoint = forecast.points.at(-1);
  for (const k of ["x", "y", "vx", "vy"]) assert.ok(Math.abs(w.ships[0][k] - endpoint[k]) < 1e-6, k);
  assert.deepEqual(w.ships[0].flightProgress.transitions, forecast.transitions);
  const replay = S.clone(initial); S.applyCommands(replay, "a", cmd);
  for (const dt of turns) await S.advance(replay, dt);
  assert.deepEqual(replay.ships, w.ships); assert.equal(replay.time, w.time);
});
test("the opposite ring-2 shortcut crosses L2 substantially faster than L1 without stopping at junctions", t => {
  const design = { drive: 3, sensor: 1, laser: 1 };
  const times = [];
  for (const nodes of [["gate-0-1-2-0", "gate-0-1-2-4"],
    ["gate-0-1-2-0", "gate-1-2-1-0", "gate-1-2-1-4", "gate-0-1-2-4"]]) {
    const w = world(design), ship = w.ships[0];
    Object.assign(ship, { x: 3250000, y: 0, vx: 0, vy: 0 });
    const cmd = command({ mode: "sequence", legs: nodes.map(nodeId => ({ ...gate(nodeId), timeout: 5000 })) });
    S.applyCommands(w, "a", cmd);
    const crossings = [];
    while (crossings.length < nodes.length && w.time < 5000) {
      const dt = S.stepSize(w, 5000 - w.time);
      S.moveShips(w, dt); w.time += dt;
      if (ship.layerSegment > crossings.length) crossings.push(ship.lastTranslation);
    }
    assert.deepEqual(crossings.map(c => c.nodeId), nodes);
    assert.ok(crossings.slice(1).every(({ before }) => Math.hypot(before.vx, before.vy) > 300));
    times.push(crossings.at(-1).time);
  }
  t.diagnostic(`Ring 2 opposite, from rest: L1 ${times[0]} s; L2 ${times[1]} s.`);
  assert.ok(times[1] < times[0] * .75);
});
test("translate recovers from close perpendicular 600 km/s passes and crosses with closing speed", () => {
  for (const distance of [2200, 19000]) {
    const w = world({ drive: 3, sensor: 1, laser: 1 }), ship = w.ships[0];
    const nodeId = "gate-0-1-2-0", target = S.Space.gateways(1).find(g => g.id === nodeId);
    Object.assign(ship, { layer: 1, x: target.x + distance, y: target.y, vx: 0, vy: 600 });
    S.applyCommands(w, "a", command(gate(nodeId, 0)));
    while (ship.layer === 1 && w.time < 2500) {
      const dt = S.stepSize(w, 2500 - w.time);
      S.moveShips(w, dt); w.time += dt;
    }
    assert.equal(ship.lastTranslation?.nodeId, nodeId);
    const { x, y, vx, vy } = ship.lastTranslation.before;
    const dx = target.x - x, dy = target.y - y, range = Math.hypot(dx, dy);
    assert.ok(range <= S.Space.APERTURE);
    assert.ok((vx * dx + vy * dy) / range > 300);
  }
});
test("four-node gateway steering is invariant to empty-order pauses, including near-node irregular boundaries", () => {
  const initial = S.create(27319, 12, { relicCount: 1, victoryTarget: 1 });
  for (const side of ["a", "b"]) {
    const p = S.initialPlan(side, initial.entryBearings[side], initial.arrival); p.ships = p.ships.slice(0, 1);
    if (side === "a") p.ships[0].modules = { drive: 6, sensor: 1, laser: 1 };
    S.deploy(initial, side, p);
  }
  const pose = { x: -4635789.115134023, y: 5509070.636686818, vx: 96.25938519831413, vy: -115.03969211208184 };
  Object.assign(initial.ships[0], { ...pose, layer: 0, x: pose.x / 2, y: pose.y / 2 });
  const flight = { mode: "sequence", legs: [
    { mode: "translate", nodeId: "gate-0-1-2-3", toLayer: 1, timeout: 10000 },
    { mode: "translate", nodeId: "gate-1-2-1-3", toLayer: 2, timeout: 5000 },
    { mode: "translate", nodeId: "gate-1-2-1-7", toLayer: 1, timeout: 10000 },
    { mode: "translate", nodeId: "gate-0-1-2-7", toLayer: 0, timeout: 6000 },
    { mode: "coast", duration: 60 },
  ] };
  const cmd = command(flight), horizon = 4800;
  function simulate(chunks, translationInterrupts) {
    let w = S.clone(initial); w.ships = w.ships.filter(s => s.side === "a");
    S.applyCommands(w, "a", cmd);
    let index = 0, boundary = chunks[0], segment = 0;
    const crossings = [];
    while (w.time < horizon - 1e-8) {
      const dt = S.stepSize(w, Math.min(boundary, horizon) - w.time);
      assert.ok(dt > 0);
      S.moveShips(w, dt); w.time += dt;
      const s = w.ships[0];
      S.activeFlight(s, s.flight, w.bodies, w.time);
      const translated = (s.layerSegment ?? 0) !== segment;
      if (translated) { segment = s.layerSegment; crossings.push(S.clone(s.lastTranslation)); }
      if (w.time < horizon - 1e-8 && (w.time >= boundary - 1e-8 || translated && translationInterrupts)) {
        const duration = chunks[++index % chunks.length];
        S.applyCommands(w, "a", { groups: [] });
        w = S.clone(w);
        boundary = w.time + duration;
      }
    }
    return { ship: w.ships[0], crossings };
  }
  const base = simulate([horizon], false);
  const forecast = S.preview(initial, "a", cmd, { horizon }).paths[0];
  assert.equal(base.ship.flightProgress.status, "complete");
  assert.deepEqual(base.crossings.map(c => c.toLayer), [1, 2, 1, 0]);
  for (const actual of [simulate([900], false), simulate([900], true),
    simulate([998.15, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 313, 47], true),
    simulate([37, 853, 11, 719, 59, 997, 1, 1, 1, 101, 1507], true)]) {
    assert.equal(actual.ship.layer, 0);
    assert.equal(actual.ship.flightProgress.status, "complete");
    for (const [i, crossing] of actual.crossings.entries()) {
      assert.ok(Math.abs(crossing.time - base.crossings[i].time) < 1e-6);
      for (const k of ["x", "y"]) assert.ok(Math.abs(crossing.before[k] - base.crossings[i].before[k]) < 0.001, k);
      for (const k of ["vx", "vy"]) assert.ok(Math.abs(crossing.before[k] - base.crossings[i].before[k]) < 1e-7, k);
    }
    for (const k of ["x", "y"]) assert.ok(Math.abs(actual.ship[k] - base.ship[k]) < 0.001, k);
    for (const k of ["vx", "vy"]) assert.ok(Math.abs(actual.ship[k] - base.ship[k]) < 1e-7, k);
  }
  for (const k of ["x", "y"]) assert.ok(Math.abs(base.ship[k] - forecast.points.at(-1)[k]) < 1e-3, k);
  for (const k of ["vx", "vy"]) assert.ok(Math.abs(base.ship[k] - forecast.points.at(-1)[k]) < 1e-6, k);
  assert.deepEqual(base.ship.flightProgress.transitions, forecast.transitions);
});
test("held gateway guidance respects literal replacement timing and immediately observes propulsion loss", () => {
  const w = world(), ship = w.ships[0];
  Object.assign(ship, { layer: 1, x: 200000, y: 10000, vx: 0, vy: 0 });
  S.applyCommands(w, "a", command(gate("gate-1-2-0-0", 2)));
  const force = S.gatewayForce(ship, w.bodies, 0);
  const cache = S.clone(ship.gatewayGuidance);
  w.time = 0.35;
  S.applyCommands(w, "a", { groups: [] });
  assert.deepEqual(S.gatewayForce(ship, w.bodies, w.time), force);
  assert.deepEqual(ship.gatewayGuidance, cache);
  S.applyCommands(w, "a", command({ mode: "burn", heading: Math.PI / 2, power: 1, duration: 1 }));
  const burn = S.gatewayForce(ship, w.bodies, w.time);
  assert.ok(Math.abs(burn.x) < 1e-10); assert.ok(burn.y > 0);
  assert.equal(ship.flight.startedAt, 0.35); assert.equal(ship.gatewayGuidance, undefined);
  S.applyCommands(w, "a", command(gate("gate-1-2-0-0", 2)));
  assert.ok(Math.hypot(...Object.values(S.gatewayForce(ship, w.bodies, w.time))) > 0);
  for (const m of ship.inventory) if (m.type === "drive") m.hp = 0;
  assert.equal(Math.hypot(...Object.values(S.gatewayForce(ship, w.bodies, w.time + 0.05))), 0);
});
test("new-build gateway sample state survives serialized replay without resampling on restored pauses", async () => {
  const { replayRecord, hash } = require("../system-service.cjs");
  const w = S.create(27319, 12, { relicCount: 1, victoryTarget: 1 }), history = [];
  for (const side of ["a", "b"]) {
    const plan = S.initialPlan(side, w.entryBearings[side], w.arrival); plan.ships = plan.ships.slice(0, 1);
    if (side === "a") plan.ships[0].modules = { drive: 6, sensor: 1, laser: 1 };
    S.deploy(w, side, plan); history.push({ phase: "deployment", side, plan });
  }
  const route = command({ mode: "sequence", legs: [
    { mode: "translate", nodeId: "gate-1-2-2-3", toLayer: 1, timeout: 10000 },
    { mode: "translate", nodeId: "gate-0-1-2-3", toLayer: 0, timeout: 5000 },
    { mode: "translate", nodeId: "gate-0-1-1-3", toLayer: 1, timeout: 10000 },
    { mode: "translate", nodeId: "gate-1-2-1-3", toLayer: 2, timeout: 6000 },
    { mode: "coast", duration: 60 },
  ] }, "a-1", 900);
  for (let i = 0; i < 4; i++) {
    for (const side of ["a", "b"]) {
      const cmd = i === 0 && side === "a" ? route : { duration: 900, groups: [] };
      history.push({ phase: "orders", side, turn: w.turn, command: cmd }); S.applyCommands(w, side, cmd);
    }
    await S.advance(w, 900);
  }
  assert.ok(w.ships[0].gatewayGuidance);
  const replayed = await replayRecord(S.clone({ seed: 27319, relicSeed: 12, objectiveOptions: { relicCount: 1, victoryTarget: 1 }, history }), S);
  assert.equal(hash(replayed.world), hash(w));
  const restored = S.clone(w);
  await S.advance(w, 60); await S.advance(restored, 60);
  assert.deepEqual(restored, w);
});
test("whole sequence projects layers, damage and target tags; previews ignore all hidden truth", () => {
  const w = world();
  w.ships[0].vx = 0;
  const route = { mode: "sequence", legs: [
    { ...gate("gate-0-1-0-0", 1), timeout: 30 },
    { mode: "coast", duration: 1 },
    { ...gate("gate-1-2-0-0", 2), timeout: 12000 },
    { mode: "waypoint", point: { x: 30000, y: 0, vx: 600, vy: 0, layer: 2 }, timeout: 10 },
  ] };
  S.validateCommands(w, "a", command(route), { assess: false });
  const invalid = S.clone(route); invalid.legs[3] = { mode: "orbit", bodyId: "planet-1", timeout: 60 };
  assert.throws(() => S.validateCommands(w, "a", command(invalid)), e => e.issues[0].code === "BODY_LAYER" && e.issues[0].legIndex === 3);
  const stranded = { mode: "sequence", legs: [0, 1, 2].map((_, i) => ({ mode: "crash-translate", toLayer: i === 1 ? 2 : 1, timeout: 10 }))
    .concat({ mode: "burn", power: 1, heading: 0, duration: 1 }) };
  assert.throws(() => S.validateCommands(w, "a", command(stranded)), e => e.issues.some(i => i.code === "NO_PROPULSION"));
  deliverContact(w, { id: "deep", ownerId: "a-1", layer: 1, kind: "track", x: 900000, y: 0, vx: 0, vy: 0, epoch: 0, deliveredAt: 0 });
  assert.throws(() => S.applyCommands(w, "a", command({ mode: "intercept", contactId: "deep" })),
    e => e.issues.some(issue => ["CONTACT_LAYER", "RANGED_CONTACT_REQUIRED"].includes(issue.code)));
  const cmd = command({ mode: "sequence", legs: route.legs.slice(0, 3) });
  const first = S.preview(w, "a", cmd, { horizon: 9000 });
  w.relic.bodyId = "planet-4-moon-2"; w.ships[1].layer = 2; w.ships[1].x = 899999;
  assert.deepEqual(S.preview(w, "a", cmd, { horizon: 9000 }), first);
  assert.ok(first.paths[0].points.some(p => p.layer === 2));
});
test("mid-tactical translation restores the paused native boundary without clock/energy reset", async () => {
  const w = world(), [a, b] = w.ships;
  Object.assign(a, { x: 446000, y: 0, vx: 600, vy: 0 });
  Object.assign(b, { x: 445500, y: 0, vx: 600, vy: 0 });
  for (const s of w.ships) s.systems.laser.enabled = false;
  S.applyCommands(w, "a", command({ mode: "sequence", legs: [
    { ...gate("gate-0-1-0-0", 1), timeout: 30 }, { mode: "burn", heading: Math.PI / 2, power: 0.5, duration: 2 },
  ] }));
  await B.enter(w, S, [["a-1", "b-1"]]); await S.advance(w, 60);
  assert.equal(a.layer, 1); assert.equal(w.time, 60); assert.ok(a.lastTranslation.time < 4);
  assert.equal(a.flightProgress.index, 1);
  assert.ok(Math.abs(a.x - a.lastTranslation.before.x / 4 - a.lastTranslation.before.vx * (w.time - a.lastTranslation.time)) < 1,
    "only actual local post-crossing motion, never copied pretranslation endpoint");
  const copy = await require("./helpers/native-boundary.cjs")(w);
  await S.advance(w, 60); await S.advance(copy, 60);
  assert.deepEqual(copy.ships, w.ships); assert.equal(copy.time, w.time);
  assert.ok(a.vy > 0); assert.equal(a.layerSegment, 1);
});
test("in-flight old-layer laser pulse survives issuer translation and hits only its emission layer", async () => {
  const w = world(undefined, { rulesVersion: 21 }), [a, b] = w.ships;
  Object.assign(a, { x: 4000000, y: 10000, vx: 1, vy: 0 });
  Object.assign(b, { x: 4001000, y: 10000, vx: -1, vy: 0 });
  for (const s of w.ships) { s.systems.shield.enabled = false; s.systems.sensor.mode = "fixed"; }
  b.systems.laser.enabled = false;
  deliverContact(w, { id: "old-layer-target", kind: "track", ownerId: a.id, layer: 0,
    x: b.x, y: b.y, vx: b.vx, vy: b.vy, epoch: 0, measurementEpoch: 0, deliveredAt: 0, observationId: 4294967297,
    measurement: { observationId: 4294967297, kind: "track", epoch: 0, sourceId: a.id, receivedAt: 0 },
    positionSigma: .001, velocitySigma: .001, observations: 4 });
  await B.enter(w, S, [["a-1", "b-1"]]);
  const config = S.clone(w.engagement.config);
  Object.assign(config, { dt: 0.001, duration: 1.2, sampleInterval: 0.001, sensorCadence: 0.05,
    processingLatency: 0.05, weaponsFreeAt: 1, beamDivergence: 0.01 });
  const runner = C.createInteractiveRun(config, { beamRange: 2000, guidanceController: () => ({ fx: 0, fy: 0 }),
    transitionBody(body, from, time) {
      if (body.id !== a.id || body.layer || time < 1.001 - 1e-9) return null;
      Object.assign(body, S.Space.mapPosition(body, 1)); body.layerSegment = 1;
      return { fromLayer: 0, toLayer: 1, time };
    } });
  try {
    await runner.start(); const chunk = await runner.advance({}, 1.2);
    const fire = chunk.events.find(e => e.type === "fire" && e.actorId === a.id);
    assert.ok(fire); assert.ok(fire.time < 1.001);
    assert.ok(chunk.frames.some(f => f.bodies.find(s => s.id === a.id).layer === 1 && f.pulses.some(p => p.actorId === a.id && p.layer === 0)),
      "the old photon remains present after the emitting actor leaves");
    assert.ok(chunk.events.some(e => ["hit", "beam-tail"].includes(e.type) && e.actorId === a.id && e.bodyId === b.id && e.time > 1.001),
      JSON.stringify(chunk.events.filter(e => ["hit", "beam-tail", "miss"].includes(e.type))));
  } finally { runner.close(); }
});
test("distant queued translation and system retasking work during local combat and reconstruct exactly", async () => {
  const w = world(), [a, b] = w.ships;
  Object.assign(a, { x: 4000000, y: 10000, vx: 1, vy: 0 });
  Object.assign(b, { x: 4001000, y: 10000, vx: -1, vy: 0 });
  const distant = S.clone(a); Object.assign(distant, { id: "a-distant", x: 450000, y: 0, vx: 100, vy: 0 });
  distant.inventory = distant.inventory.map(m => ({ ...m, id: m.id.replace("a-1", distant.id) }));
  distant.flight = { ...S.normalizeFlight(gate("gate-0-1-0-0", 1), 0), startedAt: 0 };
  for (const s of [a, b, distant]) s.systems.laser.enabled = false;
  for (const s of [a, b, distant]) for (const module of s.inventory)
    if (module.type === "laser" && module.mission) module.mission.enabled = false;
  w.ships.push(distant); await B.enter(w, S, [[a.id, b.id]]);
  assert.equal(S.observe(w, "a").own.find(s => s.id === distant.id).editable, true);
  assert.equal(Object.hasOwn(S.observe(w, "a").own.find(s => s.id === distant.id), "inEncounter"), false);
  const flight = S.clone(distant.flight);
  S.applyCommands(w, "a", { groups: [{ shipIds: [distant.id], systems: { laser: { enabled: false } } }] });
  assert.deepEqual(distant.flight, flight);
  await S.advance(w, 60);
  assert.equal(distant.layer, 1);
  const copy = await require("./helpers/native-boundary.cjs")(w); await S.advance(w, 60); await S.advance(copy, 60);
  assert.deepEqual(copy.ships, w.ships);
});
test("PUBLIC cargo evidence permits both-layer ahead-exit pursuit with feasible emergence braking and actual delivered encounter", async () => {
  const w = world({ drive: 7, sensor: 2, laser: 2, capture: 7 }, { rulesVersion: 21 }), [pursuer, carrier] = w.ships;
  assert.equal(S.acceleration(pursuer), 7 * 1.1 / 18);
  Object.assign(pursuer, { x: -3500000, y: 0, vx: 600, vy: 0 });
  const escapeHeading = -0.138;
  Object.assign(carrier, { x: -3325000, y: 1000000, vx: 600 * Math.cos(escapeHeading), vy: 600 * Math.sin(escapeHeading) });
  carrier.systems.laser.enabled = false; pursuer.systems.shield.enabled = false;
  carrier.flight = { mode: "escape", heading: escapeHeading, startedAt: 0 };
  w.relic = { kind: "carried", carrierId: carrier.id, moduleId: carrier.inventory.find(m => m.type === "capture").id };
  carrier.carryingRelic = true;
  // A second public receiver supplies separated real cargo-beacon rays, not host target coordinates.
  const survey = S.clone(pursuer); survey.id = "a-survey"; survey.y = 1000000;
  survey.inventory = survey.inventory.map(m => ({ ...m, id: m.id.replace("a-1", survey.id) }));
  w.ships.push(survey); w.history = {}; S.remember(w);
  for (let i = 0; i < 30; i++) { S.moveShips(w, 5); S.afterStep(w, 5); }
  const observation = S.observe(w, "a"), evidence = observation.relic.mobile;
  assert.ok(evidence.bearings.length >= 4, "natural retarded cargo rays delivered");
  assert.ok(evidence.fix, JSON.stringify(evidence.identification));
  const target = evidence.fix, own = observation.own.find(s => s.id === pursuer.id), gap = target.x + target.vx * (w.time - target.epoch) - own.x;
  assert.ok(gap > 125000);
  assert.ok(pursuer.vx - carrier.vx < 10, "equal capped direct pursuit cannot close appreciably");
  assert.ok(target.vx > 0, "delivered evidence supports an outward crossing prediction");
  // Policy consumes ONLY this observation and public nodes. No hidden carrier position in commands.
  const ids = ["gate-0-1-2-4", "gate-1-2-1-4", "gate-1-2-1-0", "gate-0-1-2-0"];
  const legs = ids.map((id, i) => ({ mode: "translate", nodeId: observation.gateways.find(g => g.id === id).id,
    toLayer: [1, 2, 1, 0][i], timeout: 12000 }));
  const approach = S.preview(w, "a", command({ mode: "sequence", legs }, pursuer.id), { horizon: 24000 }).paths[0];
  const emergence = approach.points.find(p => p.layer === 0 && p.segment === 4);
  assert.ok(emergence, "public own-ship forecast completes the radial gateway chain");
  const brake = Math.hypot(emergence.vx, emergence.vy) / own.acceleration;
  const stopX = emergence.x + emergence.vx ** 2 / (2 * own.acceleration);
  const crossingAt = target.epoch + (stopX - target.x) / target.vx;
  const interceptPoint = { x: stopX, y: target.y + target.vy * (crossingAt - target.epoch),
    vx: 0, vy: 0, layer: 0 };
  legs.push({ mode: "burn", heading: Math.atan2(emergence.vy, emergence.vx) + Math.PI, power: 1, duration: Math.round(brake * 20) / 20 },
    { mode: "waypoint", point: interceptPoint, timeout: 12000 },
    { mode: "coast", duration: 14000 });
  const cmd = command({ mode: "sequence", legs }, pursuer.id, 3600);
  S.applyCommands(w, "a", cmd);
  let surfaced = null, encounter = null, tracking = false;
  for (let i = 0; i < 60 && w.phase !== "complete"; i++) {
    await S.advance(w, !surfaced ? 900 : crossingAt - w.time < 900 ? 60 : 300);
    const o = S.observe(w, "a");
    if (!surfaced && pursuer.layerSegment === 4) {
      surfaced = { time: w.time, x: pursuer.x, vx: pursuer.vx, prediction: target.x + target.vx * (w.time - target.epoch) };
      assert.ok(surfaced.x > surfaced.prediction + 500000, "ahead exit, not a distance-only claim");
      const stop = surfaced.x + surfaced.vx ** 2 / (2 * S.acceleration(pursuer));
      assert.ok(stop < S.RULES.outerRadius, "real retained emergence velocity can be braked before boundary");
    }
    if (surfaced) {
      encounter = require("../fleet-intelligence.js").receiverContacts(pursuer)
        .find(c => c.layer === 0 && c.kind === "track" && c.deliveredAt > surfaced.time);
      if (encounter || w.phase === "complete") break;
    }
    tracking ||= surfaced && pursuer.flightProgress?.index >= 5;
    const current = o.relic.mobile.fix;
    if (tracking && current?.vx > 0) {
      const at = current.epoch + (stopX - current.x) / current.vx;
      const update = command({ mode: "waypoint", point: { ...interceptPoint,
        y: current.y + current.vy * (at - current.epoch) } }, pursuer.id, 300);
      if (at - w.time < 900) {
        const age = w.time - current.epoch;
        const heading = Math.atan2(current.y + current.vy * age - pursuer.y, current.x + current.vx * age - pursuer.x);
        update.groups[0].systems = { sensor: { mode: "fixed", heading, width: Math.PI / 2, active: true } };
      }
      S.applyCommands(w, "a", update);
    }
  }
  assert.ok(surfaced); assert.ok(encounter, "actual reachable tactical encounter gated by own delivered same-layer contact before extraction");
  assert.ok(w.time < (S.RULES.outerRadius - target.x) / target.vx + target.epoch);
  assert.ok(encounter.measurementEpoch <= encounter.deliveredAt, "a local ranged measurement, not projected hidden geometry");
});
