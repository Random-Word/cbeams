"use strict";
const restoreBoundary = require("./helpers/native-boundary.cjs");
const test = require("node:test"), assert = require("node:assert/strict");
const S = require("../system-model.js"), { hash } = require("../system-service.cjs"), { brief } = require("../system-ai.cjs");
const Fleet = require("../fleet-intelligence.js");
function world() {
  const w = S.create(1573, 12, { arrivalScenario: "fold-arrival" });
  for (const side of ["a", "b"]) {
    const p = S.initialPlan(side, w.entryBearings[side], w.arrival);
    p.ships = [p.ships[0], p.ships[4]];
    S.deploy(w, side, p);
  }
  for (const ship of w.ships) { ship.layer = 0; ship.layerSegment = (ship.layerSegment ?? 0) + 1; }
  return w;
}
function orbit(w, ship, bodyId) {
  const body = w.bodies.find(b => b.id === bodyId), p = S.bodyPose(w.bodies, bodyId, w.time);
  if (ship.layer !== 0) ship.layerSegment++;
  Object.assign(ship, { layer: 0, x: p.x + body.radius + 80, y: p.y, vx: p.vx, vy: p.vy });
  Fleet.settleBubbles(w);
  (Fleet.ensureSurvey(ship).bodyEvidence ||= {})[bodyId] =
    { bodyId, status: "surveyed", epoch: w.time };
  if (ship.flight.mode !== "capture" || ship.flight.bodyId !== bodyId)
    S.applyCommands(w, ship.side, { groups: [{ shipIds: [ship.id], flight: { mode: "capture", bodyId } }] }, { assess: false });
}
function load(w, index, ship) {
  Object.assign(w.relics[index], { kind: "carried", bodyId: null, carrierId: ship.id,
    moduleId: ship.inventory.find(m => m.type === "capture").id });
  ship.carryingRelic = true;
}
test("Relic Run return previews and paused readouts keep only own last excavation through a saved diversion", async () => {
  const w = world(), ship = w.ships[0], bodyId = w.relics[0].bodyId, other = w.relics[1].bodyId;
  const orders = (target, id = ship.id) => ({ groups: [{ shipIds: [id], flight: { mode: "capture", bodyId: target } }] });
  const phase = (world, target, receiver = ship) =>
    S.preview(world, receiver.side, orders(target, receiver.id), { horizon: 5 }).paths.find(p => p.id === receiver.id).phases.operation;
  orbit(w, ship, bodyId);
  S.capture(w, 0);
  w.time = 1648;
  orbit(w, ship, bodyId);
  S.capture(w, 0);
  assert.equal(ship.extraction.excavation, 1648);

  S.applyCommands(w, ship.side, orders(other), { assess: false });
  S.capture(w, 0);
  assert.equal(ship.extraction.bodyId, other, "the current hull readout no longer stores the first site's work");
  const enemy = w.ships.find(s => s.side !== ship.side && s.inventory.some(m => m.type === "capture"));
  orbit(w, enemy, bodyId);
  S.capture(w, 0);
  w.time += 100;
  orbit(w, enemy, bodyId);
  S.capture(w, 0);
  assert.equal(w.sites[bodyId].excavation, 1748);
  w.sites[other] = { excavation: 1000, lastWorkedAt: w.time };

  const saved = await restoreBoundary(w), restored = saved.ships.find(s => s.id === ship.id);
  const before = phase(saved, bodyId);
  assert.equal(before.remainingWorkSeconds, 3900 - 1648, "only the own earlier measurement survives into the preview");
  assert.equal(before.progressBasis, "own delivered operation progress");
  const unknown = phase(saved, other);
  assert.equal(unknown.remainingWorkSeconds, 3900);
  assert.equal(unknown.progressBasis, "full cycle assumed; current site progress unknown");

  const p = S.bodyPose(saved.bodies, bodyId, saved.time);
  Object.assign(restored, { x: p.x + 8000, y: p.y, vx: p.vx, vy: p.vy });
  S.applyCommands(saved, ship.side, orders(bodyId), { assess: false });
  S.capture(saved, 0);
  const observed = S.observe(saved, ship.side).own.find(s => s.id === ship.id);
  assert.equal(observed.operationReadiness.stage, "paused");
  assert.deepEqual([observed.extraction.excavation, observed.extraction.coupling], [1648, 0]);
  assert.equal(phase(saved, bodyId).remainingWorkSeconds, before.remainingWorkSeconds);
});
test("default selects three distinct planetary systems, with private planet-or-moon choices", () => {
  for (const seed of [...Array(100).keys(), 27319, 73129, 0xfffffffe, 0xffffffff]) {
    const publicWorld = S.create(seed, 123), choices = new Set(), families = new Set();
    for (let hidden = 0; hidden < 32; hidden++) {
      const w = S.create(seed, hidden), ids = w.relics.map(r => r.bodyId);
      assert.deepEqual(w, S.create(seed, hidden));
      assert.deepEqual(w.bodies, publicWorld.bodies);
      assert.deepEqual(w.bodies, S.catalog(seed), "preserve the physical public catalog");
      assert.deepEqual(w.entryBearings, publicWorld.entryBearings);
      assert.deepEqual(w.arrival, publicWorld.arrival);
      assert.deepEqual(S.observe(w, "a"), S.observe(publicWorld, "a"), "hidden choices never change public/private undelivered observations");
      const bodies = ids.map(id => w.bodies.find(b => b.id === id));
      assert.ok(bodies.every(b => b && ["planet", "moon"].includes(b.kind)));
      assert.equal(new Set(bodies.map(b => b.kind === "planet" ? b.id : b.parentId)).size, 3);
      bodies.forEach(b => { choices.add(b.id); families.add(b.kind === "planet" ? b.id : b.parentId); });
      S.remember(w);
      assert.ok(w.relics.every(r => r.history.length && r.history.every(p => p.layer === 0)));
    }
    assert.ok(choices.size > 3, "a public map must not force three specific hidden bodies");
    assert.equal(families.size, 4, "all four planetary families are selectable");
    assert.equal(choices.size, 11, "every planet and moon actually appears across hidden seeds");
    const w = publicWorld;
    const o = S.observe(w, "a");
    assert.deepEqual(o.objectives, { total: 3, target: 2, score: { a: 0, b: 0 } });
    assert.equal(o.relic.fix, null); assert.equal(o.relic.location, null); assert.equal(o.relic.carriedByOwn, null);
    assert.equal(o.relicSeed, undefined); assert.equal(o.relics, undefined);
    assert.equal(JSON.stringify(o).includes('"carrierId"'), false);
  }
  assert.notDeepEqual(S.create(1573, 12).relics.map(r => r.bodyId), S.create(1573, 98).relics.map(r => r.bodyId));
});
test("one- and two-relic fixtures obey the same distinct-family contract", () => {
  for (const relicCount of [1, 2]) for (let hidden = 0; hidden < 50; hidden++) {
    const w = S.create(73129, hidden, { relicCount, victoryTarget: 1 });
    const relics = w.relics || [w.relic];
    const families = relics.map(r => {
      const b = w.bodies.find(b => b.id === r.bodyId);
      return b.kind === "planet" ? b.id : b.parentId;
    });
    assert.equal(new Set(families).size, relicCount);
  }
});
test("generated surfaces and capture shells are separated throughout the public orbits", () => {
  for (let seed = 0; seed < 100; seed++) {
    const w = S.create(seed);
    for (const time of [0, 3600, 86400, 1000000]) {
      for (const [i, a] of w.bodies.entries()) for (const b of w.bodies.slice(i + 1)) {
        const p = S.bodyPose(w.bodies, a.id, time), q = S.bodyPose(w.bodies, b.id, time);
        assert.ok(Math.hypot(p.x - q.x, p.y - q.y) > a.radius + b.radius + 2 * S.RULES.captureAltitude);
      }
    }
  }
});
test("a generated planet relic is surveyed causally, excavated, coupled, then scored or physically dropped", async () => {
  for (const ending of ["escape", "drop"]) {
    const w = world(), ship = w.ships[0];
    const relic = w.relics.find(r => w.bodies.find(b => b.id === r.bodyId).kind === "planet");
    assert.ok(relic, "this explicit seeded fixture contains a generated planet objective");
    const id = relic.bodyId, body = w.bodies.find(b => b.id === id);
    const place = () => {
      const p = S.bodyPose(w.bodies, id, w.time);
      Object.assign(ship, { layer: 0, x: p.x + body.radius + 80, y: p.y, vx: p.vx, vy: p.vy });
    };
    Object.assign(ship.systems.sensor, { mode: "fixed", heading: Math.PI, width: Math.PI, active: false });
    place();
    S.applyCommands(w, "a", { groups: [{ shipIds: [ship.id], flight: { mode: "capture", bodyId: id } }] });
    S.capture(w, 0);
    assert.equal(ship.extraction.status, "awaiting-evidence");
    assert.equal(S.observe(w, "a").relic.anchored.fixes.length, 0);
    for (let time = 0; time <= 210; time += 5) {
      w.time = time; place(); S.remember(w); S.sense(w);
      if (time === 5) {
        assert.ok(w.pendingReports.some(r => r.type === "beacon" && r.side === "a"));
        assert.equal(S.observe(w, "a").relic.anchored.fixes.length, 0, "pending evidence is private");
      }
      S.deliver(w); S.capture(w, 5);
    }
    assert.equal(w.intel.a.bodyEvidence[id].basis, "delivered-body-survey");
    assert.ok(S.observe(w, "a").relic.anchored.fixes.some(f => f.bodyId === id));
    assert.equal(ship.extraction.status, "working");
    assert.ok(ship.extraction.excavation > 0 && ship.extraction.excavation < S.RULES.excavationDwell);
    const remaining = S.RULES.excavationDwell - ship.extraction.excavation;
    w.time += remaining; place(); S.capture(w, remaining);
    assert.equal(ship.extraction.status, "coupling"); assert.equal(relic.kind, "body");
    w.time += S.RULES.captureDwell; place(); S.capture(w, S.RULES.captureDwell); S.remember(w);
    assert.equal(relic.kind, "carried"); assert.equal(S.cargoOwner(w, relic).id, ship.id);
    assert.equal(ship.extraction.status, "cargo-acquired");
    assert.deepEqual(w.objectives.score, { a: 0, b: 0 });
    assert.ok(relic.history.every(p => p.layer === 0));
    if (ending === "escape") {
      Object.assign(ship, { x: S.RULES.outerRadius - 100, y: 0, vx: 100, vy: 0 });
      S.applyCommands(w, "a", { groups: [{ shipIds: [ship.id], flight: { mode: "escape", heading: 0 } }] });
      await S.advance(w, 60);
      assert.equal(w.objectives.score.a, 1); assert.equal(relic.kind, "extracted");
      assert.equal(ship.carryingRelic, false); assert.ok(ship.alive);
      S.capture(w, 0); assert.equal(w.objectives.score.a, 1);
    } else {
      const pose = { x: ship.x, y: ship.y, vx: ship.vx, vy: ship.vy };
      ship.inventory.find(m => m.id === relic.moduleId).hp = 0; S.capture(w, 0); S.remember(w);
      assert.equal(relic.kind, "drifting"); assert.deepEqual(relic.pose, pose);
      assert.equal(ship.carryingRelic, false); assert.equal(w.objectives.score.a, 0);
    }
  }
});
test("multi-relic candidate qualifications interrupt per body without epoch spam or opponent leakage", () => {
  const w = world(), intel = w.intel.a;
  const emptyBody = w.bodies.find(b => b.kind === "moon" && !w.relics.some(r => r.bodyId === b.id)).id;
  const secondBody = "planet-4";
  intel.candidates = [{ bodyId: emptyBody, confidence: .3, status: "ambiguous" }];
  intel.anchored = { fixes: [] };
  S.decisionPoints(w, { ...S.decisionState(w), a: { ...S.decisionState(w).a, candidates: [] } });
  const candidate = S.decisionState(w);
  intel.candidates[0] = { bodyId: emptyBody, confidence: 1, status: "surveyed" };
  intel.anchored.fixes.push({ kind: "body", bodyId: emptyBody, epoch: 120 });
  const causes = S.decisionPoints(w, candidate);
  assert.deepEqual(causes.map(c => [c.side, c.reason, c.bodyId]), [["a", "relic-fix", emptyBody]]);
  assert.equal(intel.fix, null, "do not recreate the multi-relic legacy alias");
  assert.equal(w.relics.some(r => r.bodyId === emptyBody), false, "delivered hypotheses, not occupancy, cause decisions");
  const qualified = S.decisionState(w);
  intel.anchored.fixes[0].epoch += 15;
  assert.deepEqual(S.decisionPoints(w, qualified), []);
  intel.anchored.fixes.push({ kind: "body", bodyId: secondBody, epoch: 135 });
  const second = S.decisionPoints(w, qualified);
  assert.deepEqual(second.map(c => [c.side, c.reason, c.bodyId]), [["a", "relic-fix", secondBody]]);
  assert.deepEqual(S.decisionPoints(w, S.decisionState(w)), []);
  S.finishAdvance(w, { time: w.time - 15, mode: "strategic" }, 900, second);
  assert.deepEqual(S.observe(w, "a").rollout.causes, second.map(({ side, ...cause }) => cause));
  assert.deepEqual(S.observe(w, "b").rollout.causes, [{
    reason: "other-side-decision", message: "The other side reached a decision point; its observations remain private.",
  }]);
  const legacy = S.create(1573, 12, { relicCount: 1, victoryTarget: 1 }), before = S.decisionState(legacy);
  legacy.intel.a.fix = { kind: "body", bodyId: emptyBody };
  assert.equal(S.decisionPoints(legacy, before)[0].reason, "relic-fix");
});
test("own cargo fixes do not wake the commander, but unresolved or non-own fixes do", () => {
  const w = world(), [own, , enemy] = w.ships, intel = w.intel.a;
  const fixes = causes => causes.filter(c => c.reason === "cargo-fix" || c.reason === "relic-fix");
  Object.assign(own, { x: 1000000, y: 120000, vx: 30, vy: -4 });
  load(w, 0, own);
  w.relics[0].carrierId = enemy.id; // The authenticated own module, not this cached alias, owns the cargo.
  w.time = 60;
  const fix = { kind: "mobile", epoch: 55, x: own.x - 150, y: own.y + 20,
    vx: 30, vy: -4, positionSigma: 20, velocitySigma: 1 };
  const before = S.decisionState(w);
  intel.mobile = { tracks: [{ id: "own-return", fix }] };
  assert.deepEqual(fixes(S.decisionPoints(w, before)), []);
  intel.mobile.tracks.push({ id: "other-return", fix: { ...fix, x: fix.x + 2000 } });
  assert.deepEqual(fixes(S.decisionPoints(w, before)).map(c => [c.side, c.reason, c.cargoId]),
    [["a", "cargo-fix", "other-return"]]);
  // Absence of hidden truth at the delivery point does not change the interrupt result.
  load(w, 1, enemy);
  Object.assign(enemy, { x: fix.x + 2000, y: fix.y, vx: fix.vx, vy: fix.vy });
  assert.deepEqual(fixes(S.decisionPoints(w, before)).map(c => c.cargoId), ["other-return"]);
  intel.mobile.tracks = [{ id: "different-velocity", fix: { ...fix, x: own.x, y: own.y, epoch: w.time, vx: -30 } }];
  assert.deepEqual(fixes(S.decisionPoints(w, before)).map(c => c.cargoId), ["different-velocity"]);
  intel.mobile.tracks = [{ id: "formation", fix: { ...fix, centroidSigma: 20, extentSigma: 500 } }];
  assert.deepEqual(fixes(S.decisionPoints(w, before)).map(c => c.cargoId), ["formation"]);
  intel.mobile.tracks = [];
  intel.fix = fix;
  assert.deepEqual(fixes(S.decisionPoints(w, before)), []);
  intel.fix = { ...fix, x: fix.x - 2000 };
  assert.deepEqual(fixes(S.decisionPoints(w, before)).map(c => [c.side, c.reason, c.channel]),
    [["a", "relic-fix", "mobile"]]);
});
test("actual multi-relic advance stops on delivered qualification after a previously announced candidate", async () => {
  const w = S.create(1573, 12, { arrivalScenario: "fold-arrival" });
  for (const side of ["a", "b"]) {
    const plan = S.initialPlan(side, w.entryBearings[side], w.arrival);
    plan.ships = plan.ships.slice(0, 1); S.deploy(w, side, plan);
  }
  const ship = w.ships[0], id = w.relics[0].bodyId, body = w.bodies.find(b => b.id === id);
  w.ships[1].systems.sensor.duty = 0;
  Object.assign(ship.systems.sensor, { mode: "fixed", heading: Math.PI, width: Math.PI, active: false });
  for (let time = 0; time <= 45; time += 5) {
    w.time = time;
    const p = S.bodyPose(w.bodies, id, time);
    Object.assign(ship, { layer: 0, x: p.x + body.radius + 3000, y: p.y, vx: p.vx, vy: p.vy });
    S.remember(w); S.sense(w); S.deliver(w);
  }
  assert.equal(w.intel.a.anchored.fixes.length, 0);
  assert.ok(w.intel.a.candidates.some(c => c.bodyId === id && c.confidence >= .25));
  const candidate = S.decisionState(w);
  S.decisionPoints(w, { ...candidate, a: { ...candidate.a, candidates: [] } });
  const orders = S.clone(ship.flight), systems = S.clone(ship.systems), startedAt = ship.flight.startedAt;
  let found = false;
  for (let turn = 0; turn < 5 && !found; turn++) {
    await S.advance(w, 900);
    found = w.lastAdvance.causes.some(c => c.side === "a" && c.reason === "relic-fix" && c.bodyId === id);
  }
  assert.ok(found, "qualification must itself interrupt, not wait for an unrelated later event");
  assert.ok(w.lastAdvance.actualDuration < 900);
  assert.equal(w.lastAdvance.interrupted, true);
  assert.equal(w.events.filter(e => e.type === "relic-localized" && e.side === "a" && e.bodyId === id).at(-1).time, w.time);
  assert.deepEqual(ship.flight, orders); assert.deepEqual(ship.systems, systems);
  assert.equal(ship.flight.startedAt, startedAt);
  assert.equal(w.intel.a.fix, null);
  assert.ok(S.observe(w, "b").rollout.causes.every(c => c.reason === "other-side-decision"));
  assert.deepEqual(S.decisionPoints(w, S.decisionState(w)), []);
});
test("two bodies excavate independently, pickup earns no score, and unrelated commitments persist", () => {
  const w = world(), [a, ally] = w.ships, ids = w.relics.map(r => r.bodyId);
  orbit(w, a, ids[0]); orbit(w, ally, ids[1]); S.capture(w, 0);
  w.time = 3000; orbit(w, a, ids[0]); orbit(w, ally, ids[1]); S.capture(w, 3000);
  assert.equal(w.sites[ids[0]].excavation, 3000); assert.equal(w.sites[ids[1]].excavation, 3000);
  ally.flight = { mode: "coast" }; S.capture(w, 0);
  const remaining = S.RULES.excavationDwell + S.RULES.captureDwell - w.time;
  w.time += remaining; orbit(w, a, ids[0]); S.capture(w, remaining);
  assert.equal(w.relics[0].carrierId, a.id); assert.deepEqual(w.objectives.score, { a: 0, b: 0 });
  assert.equal(w.sites[ids[1]].excavation, 3000);
  orbit(w, ally, ids[1]); S.capture(w, 0);
  assert.equal(ally.captureTarget.status, "committed");
  w.time += remaining; orbit(w, ally, ids[1]); S.capture(w, remaining);
  assert.equal(w.relics[1].carrierId, ally.id);
  assert.equal(S.observe(w, "a").relic.ownCargo.length, 2);
  assert.throws(() => S.validateCommands(w, "a", { groups: [{ shipIds: [a.id], flight: { mode: "capture", bodyId: ids[2] } }] }),
    e => e.issues[0].code === "CAPTURE_CAPACITY_OCCUPIED");
});
test("first boundary extraction continues and clears only cargo; second wins exactly once with third remaining", async () => {
  const w = world(), [a, ally] = w.ships;
  load(w, 0, a); load(w, 1, ally);
  Object.assign(a, { x: S.RULES.outerRadius - 100, y: 0, vx: 100, vy: 0, flight: { mode: "coast" } });
  Object.assign(ally, { x: S.RULES.outerRadius - 14000, y: 0, vx: 100, vy: 0, flight: { mode: "coast" } });
  const Play = require("../play-state.js"), view = Play.commander(S.observe(w, "a"));
  const forecast = S.preview(w, "a", { groups: [] }, { horizon: 60 });
  const [route] = Play.coordinationSummary(view, forecast, {}, { shipId: a.id }).rows;
  assert.deepEqual(route.activeLeg, { legIndex: 0, mode: "coast", loaded: true });
  assert.ok(Math.abs(route.departure.boundaryCrossingAt - 1) < .001);
  await S.advance(w, 60);
  assert.equal(w.phase, "planning"); assert.deepEqual(w.objectives.score, { a: 1, b: 0 });
  assert.equal(w.time, 60); assert.ok(w.relics[0].extractedAt < 1.001);
  assert.equal(a.carryingRelic, false); assert.ok(a.alive);
  const savedInventory = S.clone(a.inventory);
  S.capture(w, 0); S.capture(w, 0); assert.equal(w.objectives.score.a, 1);
  S.validateCommands(w, "a", { groups: [{ shipIds: [a.id], flight: { mode: "crash-translate", toLayer: 1 } }] });
  assert.deepEqual(a.inventory, savedInventory);
  assert.throws(() => S.validateCommands(w, "a", { groups: [{ shipIds: [ally.id], flight: { mode: "crash-translate", toLayer: 1 } }] }),
    e => e.issues[0].code === "RELIC_TRANSLATION_FORBIDDEN");
  S.applyCommands(w, "a", { groups: [{ shipIds: [a.id], flight: { mode: "crash-translate", toLayer: 1 } }] });
  const translationStart = w.time;
  await S.advance(w, 60); assert.equal(a.layer, 1); assert.equal(w.objectives.score.a, 1);
  assert.equal(w.time, translationStart + 60,
    "Nonterminal translation damage waits for the full commander minimum.");
  for (let attempt = 0; attempt < 4 && w.phase !== "complete" && w.time < 180; attempt++) {
    const start = w.time;
    await S.advance(w, 60);
    assert.ok(w.time > start, "Every resumed rollout makes physical progress.");
  }
  assert.equal(w.phase, "complete"); assert.equal(w.winner, "a"); assert.equal(w.objectives.score.a, 2);
  assert.ok(w.time > 120 && w.time < 180);
  assert.equal(w.time, w.relics[1].extractedAt, "Terminal extraction stops at its physical epoch, before the requested boundary.");
  assert.equal(w.relics[2].kind, "body");
  S.capture(w, 0); assert.deepEqual(w.objectives.score, { a: 2, b: 0 });
  assert.equal(S.observe(w, "b").outcome.time, w.time); assert.deepEqual(S.observe(w, "b").outcome.score, { a: 2, b: 0 });
  assert.deepEqual(brief(S.observe(w, "a")).objectives, w.objectives);
});
test("split 1-1 is not victory; simultaneous crossings use deterministic vessel order, not placement order", async () => {
  const w = world(), a = w.ships[0], b = w.ships[2];
  load(w, 0, a); load(w, 1, b);
  for (const ship of [a, b]) Object.assign(ship, { x: S.RULES.outerRadius - 100, y: 0, vx: 100, vy: 0, flight: { mode: "coast" } });
  await S.advance(w, 60);
  assert.deepEqual(w.objectives.score, { a: 1, b: 1 }); assert.equal(w.phase, "planning");
  assert.deepEqual(w.events.filter(e => e.type === "relic-extracted").map(e => e.shipId), [a.id, b.id]);
  const v = world(); v.objectives.score = { a: 1, b: 0 };
  Object.assign(v.relics[2], { kind: "extracted", extractedBy: "a", extractedAt: 0, pose: { x: 8000000, y: 0, vx: 0, vy: 0 } });
  load(v, 0, v.ships[2]); load(v, 1, v.ships[0]); v.relics.reverse();
  for (const ship of [v.ships[0], v.ships[2]]) Object.assign(ship, { x: S.RULES.outerRadius + 1, y: 0 });
  S.capture(v, 0); assert.equal(v.winner, "a"); assert.deepEqual(v.objectives.score, { a: 2, b: 0 });
});
test("carrier destruction drops the correct relic, leaves the other cargo untouched, and recoveries require its specific track", () => {
  const w = world(), [a, ally] = w.ships, rescuer = w.ships[2];
  load(w, 0, a); load(w, 1, ally);
  Object.assign(a, { x: 4100000, y: 1000000, vx: 0, vy: 0 });
  a.inventory.find(m => m.id === w.relics[0].moduleId).hp = 0; S.capture(w, 0);
  assert.equal(w.relics[0].kind, "drifting"); assert.equal(w.relics[1].carrierId, ally.id);
  assert.deepEqual(w.relics[0].pose, { x: a.x, y: a.y, vx: a.vx, vy: a.vy });
  const cargo = { id: "cargo-b-90", kind: "cargo", layer: 0, x: a.x, y: a.y, vx: 0, vy: 0,
    epoch: 0, positionSigma: 1, velocitySigma: .01, deliveredAt: 0 };
  Object.assign(rescuer, { x: a.x, y: a.y, vx: 0, vy: 0 });
  Fleet.settleBubbles(w);
  Fleet.setContact(Fleet.ensure(rescuer), cargo.id, cargo);
  S.applyCommands(w, "b", { groups: [{ shipIds: [rescuer.id], flight: { mode: "capture", cargoId: cargo.id } }] }, { assess: false });
  S.capture(w, 0); w.time = 20; S.capture(w, 20);
  assert.equal(w.relics[0].carrierId, rescuer.id); assert.equal(w.relics[1].carrierId, ally.id);
  assert.equal(w.relics[2].kind, "body");
});
test("body retarget reports the correct waiting operation; mobile evidence cannot globally invalidate other sites", () => {
  const w = world(), a = w.ships[0], ids = w.relics.map(r => r.bodyId);
  orbit(w, a, ids[0]); S.capture(w, 0);
  const unknown = w.bodies.find(b => b.kind === "moon" && !ids.includes(b.id)).id;
  a.x += 3000;
  S.applyCommands(w, "a", { groups: [{ shipIds: [a.id], flight: { mode: "capture", bodyId: unknown } }] });
  assert.equal(S.validateCommands(w, "a", { groups: [{ shipIds: [a.id],
    flight: { mode: "capture", bodyId: unknown } }] }).routeAssessment.horizon, 1800);
  S.capture(w, 0); assert.equal(a.extraction.bodyId, unknown); assert.equal(a.extraction.status, "awaiting-evidence");
  orbit(w, a, ids[0]); S.capture(w, 0);
  w.intel.a.bearings.push({ anchored: false, observerId: a.id, x: a.x, y: a.y, receivedAt: 0, bearing: 0, sigma: .01 });
  S.triangulate(w, "a"); assert.equal(a.captureTarget.status, "committed");
  assert.throws(() => S.validateCommands(w, "a", { groups: [{ shipIds: [a.id], flight: { mode: "capture" } }] }),
    e => e.issues[0].code === "CAPTURE_TARGET_REQUIRED");
});
test("same-body ally pickup cannot duplicate cargo and opposing ties are scoped to that site", () => {
  const w = world(), ids = w.relics.map(r => r.bodyId), [a, ally, b, reserve] = w.ships;
  orbit(w, a, ids[0]); orbit(w, b, ids[0]); orbit(w, ally, ids[1]); S.capture(w, 0);
  w.time = S.RULES.excavationDwell + S.RULES.captureDwell;
  orbit(w, a, ids[0]); orbit(w, b, ids[0]); orbit(w, ally, ids[1]); S.capture(w, w.time);
  assert.equal(a.extraction.status, "contested"); assert.equal(b.extraction.status, "contested");
  assert.equal(w.relics[0].kind, "body"); assert.equal(w.relics[1].carrierId, ally.id);
  assert.equal(w.sites[ids[0]].excavation, 0);
  b.alive = false; S.capture(w, 0);
  w.time += S.RULES.excavationDwell + S.RULES.captureDwell;
  orbit(w, a, ids[0]); S.capture(w, S.RULES.excavationDwell + S.RULES.captureDwell);
  assert.equal(w.relics[0].carrierId, a.id);
  orbit(w, reserve, ids[2]); S.capture(w, 0); assert.equal(reserve.extraction.status, "working");
  const v = world(), va = v.ships[0], vb = v.ships[1], bodyId = v.relics[0].bodyId;
  orbit(v, va, bodyId); orbit(v, vb, bodyId); S.capture(v, 0);
  v.time = S.RULES.excavationDwell + S.RULES.captureDwell;
  orbit(v, va, bodyId); orbit(v, vb, bodyId); S.capture(v, v.time);
  assert.equal(v.relics.filter(r => r.kind === "carried").length, 1);
  assert.equal(vb.extraction.status, "site-secured");
  assert.equal(v.sites[bodyId].excavation, S.RULES.excavationDwell);
});
test("settlement resets only the impacted body's excavation; star impacts preserve recoverable relics", () => {
  const w = world(), body = w.bodies.find(b => b.id === w.relics[0].bodyId), p = S.bodyPose(w.bodies, body.id, 0);
  w.sites[body.id] = { excavation: S.RULES.excavationDwell }; const other = w.relics[1].bodyId; w.sites[other] = { excavation: 1234 };
  Object.assign(w.relics[0], { kind: "drifting", pose: { x: p.x + body.radius + 5, y: p.y, vx: p.vx - 10, vy: p.vy } });
  S.moveShips(w, 1); assert.equal(w.relics[0].kind, "body"); assert.equal(w.relics[0].bodyId, body.id);
  assert.equal(w.sites[body.id], undefined); assert.equal(w.sites[other].excavation, 1234);
  Object.assign(w.relics[0], { kind: "drifting", pose: { x: 100005, y: 0, vx: -10, vy: 0 } });
  S.moveShips(w, 1); assert.equal(w.relics[0].kind, "body"); assert.equal(w.relics[0].bodyId, "star"); assert.equal(w.phase, "planning");
  assert.ok(!S.observe(w, "a").events.some(e => e.type === "relic-lost-to-star"));
  assert.ok(!S.observe(w, "b").events.some(e => e.type === "relic-lost-to-star"));
  Object.assign(w.relics[1], { kind: "drifting", pose: { x: 100005, y: 0, vx: -10, vy: 0 } });
  S.moveShips(w, 1); assert.equal(w.phase, "planning"); assert.equal(w.winner, null);
  assert.equal(w.relics[1].kind, "body"); assert.equal(w.relics[1].bodyId, "star");
});
test("capture preview uses live post-impact excavation instead of an ally's stale paused reading", () => {
  const w = world(), [live, paused] = w.ships, relic = w.relics[0], bodyId = relic.bodyId;
  const body = w.bodies.find(b => b.id === bodyId), radius = body.radius + 80;
  const place = ship => {
    const pose = S.bodyPose(w.bodies, bodyId, w.time);
    Object.assign(ship, { x: pose.x + radius, y: pose.y, vx: pose.vx, vy: pose.vy + Math.sqrt(body.mu / radius) });
  };
  for (const ship of [live, paused]) { orbit(w, ship, bodyId); place(ship); }
  S.capture(w, 0);
  w.time = 90; place(live); place(paused); S.capture(w, 90);
  paused.x += 10000; S.capture(w, 0);
  const pose = S.bodyPose(w.bodies, bodyId, w.time);
  Object.assign(relic, { kind: "drifting", bodyId: null,
    pose: { x: pose.x + body.radius + 5, y: pose.y, vx: pose.vx - 10, vy: pose.vy } });
  S.moveShips(w, 1);
  assert.equal(relic.bodyId, bodyId);
  assert.equal(w.sites[bodyId], undefined);
  place(live); S.capture(w, 0);
  w.time += 10; place(live); S.capture(w, 10);
  assert.deepEqual([live.extraction.active, live.extraction.excavation], [true, 10]);
  assert.deepEqual([paused.extraction.active, paused.extraction.excavation], [false, 90]);
  const path = S.preview(w, "a", { groups: [] }, { horizon: 3900 }).paths.find(p => p.id === live.id);
  const pickupAt = w.time + S.RULES.excavationDwell - 10 + S.RULES.captureDwell;
  assert.ok(Math.abs(path.milestones.pickupAt - pickupAt) < 1e-6,
    `expected pickup at ${pickupAt}, got ${path.milestones.pickupAt}`);
});
test("two authentic mobile streams independently fit from delayed sensing despite hull deception", () => {
  const w = world(), [r1, r2, c1, c2] = w.ships;
  const r3 = S.clone(r1); r3.id = "a-third"; w.ships.push(r3);
  Object.assign(r3, { x: 4320000, y: 1450000, vx: -10, vy: 5 });
  Object.assign(r1, { x: 4000000, y: 900000, vx: 0, vy: 0 });
  Object.assign(r2, { x: 4000000, y: 1100000, vx: 0, vy: 0 });
  Object.assign(c1, { x: 4200000, y: 1000000, vx: 15, vy: 0 });
  Object.assign(c2, { x: 4300000, y: 1450000, vx: -10, vy: 5 });
  c2.inventory.push({ id: `${c2.id}:deceiver-1`, type: "deceiver", hp: 30, maxHp: 30, mass: 1 });
  Object.assign(c2.systems.deceiver, { mode: "fixed", heading: 0, width: Math.PI * 2,
    effect: "conceal", signalTargetId: "self" });
  load(w, 0, c1); load(w, 1, c2);
  for (const ship of w.ships) Object.assign(ship.systems.sensor, { mode: ship.side === "a" ? "fixed" : "off", heading: 0, width: 2 * Math.PI, active: false });
  for (let time = 0; time <= 180; time += 15) {
    w.time = time;
    Object.assign(c1, { x: 4200000 + 15 * time, y: 1000000 });
    Object.assign(c2, { x: 4300000 - 10 * time, y: 1450000 + 5 * time });
    Object.assign(r3, { x: c2.x + 20000, y: c2.y });
    S.remember(w); S.sense(w); S.deliver(w);
  }
  w.time += S.SENSOR.processingLatency; S.deliver(w);
  const o = S.observe(w, "a"), tracks = o.relic.mobile.tracks;
  assert.equal(tracks.length, 2, JSON.stringify(tracks));
  for (const ship of [c1, c2]) assert.ok(tracks.some(t => Math.hypot(t.fix.x - ship.x, t.fix.y - ship.y) < 5000));
  assert.ok(tracks.every(t => t.bearings.every(ray => !("carrierId" in ray) && !("sourceKey" in ray) && !("bodyId" in ray))));
  assert.equal(JSON.stringify(o.relic).includes(c1.id), false);
  assert.equal(JSON.stringify(o.relic).includes(c2.id), false);
  const before = tracks.map(t => t.id);
  for (let time = w.time + 15; time <= 300; time += 15) {
    w.time = time;
    Object.assign(c1, { x: 4200000 + 15 * time, y: 1000000 });
    Object.assign(c2, { x: 4300000 - 10 * time, y: 1450000 + 5 * time });
    Object.assign(r3, { x: c2.x + 20000, y: c2.y });
    S.remember(w); S.sense(w); S.deliver(w);
  }
  assert.deepEqual(S.observe(w, "a").relic.mobile.tracks.map(t => t.id), before);
  assert.deepEqual(brief(o).relic.mobile.tracks, tracks);
});
test("multi-pickup/score state resumes from both tactical boundaries and score at physical time", async () => {
  const w = world(), ids = w.relics.map(r => r.bodyId), [a, ally] = w.ships;
  orbit(w, a, ids[0]); orbit(w, ally, ids[1]); S.capture(w, 0);
  w.time = S.RULES.excavationDwell + S.RULES.captureDwell;
  orbit(w, a, ids[0]); orbit(w, ally, ids[1]); S.capture(w, w.time);
  assert.equal(w.relics.filter(r => r.kind === "carried").length, 2);
  Object.assign(a, { x: S.RULES.outerRadius - 20, y: 0, vx: 100, vy: 0, flight: { mode: "coast" } });
  Object.assign(ally, { x: S.RULES.outerRadius - 100000, y: 0, vx: 100, vy: 0, flight: { mode: "coast" } });
  const Battle = require("../system-battle.js");
  await Battle.enter(w, S, [[a.id, w.ships[2].id]]);
  const saved = await restoreBoundary(w), startAt = w.time;
  await S.advance(w, 60);
  await S.advance(saved, 60);
  assert.deepEqual(saved, w); assert.equal(w.objectives.score.a, 1);
  assert.equal(w.time - startAt, 60);
  assert.ok(w.relics[0].extractedAt - startAt < .3, "Scoring retains its physical epoch, not the next commander boundary.");
  const post = await restoreBoundary(w);
  for (let i = 0; i < 20 && w.mode === "tactical"; i++) await S.advance(w, 60);
  for (let i = 0; i < 20 && post.mode === "tactical"; i++) await S.advance(post, 60);
  assert.deepEqual(post, w); assert.equal(w.mode, "strategic");
});
test("a scored hull keeps its secured result while continuing its standing escape", async () => {
  const w = world(), [carrier] = w.ships;
  load(w, 0, carrier);
  carrier.extraction = { bodyId: w.relics[1].bodyId, status: "cargo-acquired" };
  Object.assign(carrier, { x: S.RULES.outerRadius - 20, y: 0, vx: 100, vy: 0, flight: { mode: "escape", heading: 0 } });
  await S.advance(w, 60);
  assert.equal(w.objectives.score.a, 1);
  assert.equal(carrier.extraction.status, "secured");
  const restored = await restoreBoundary(w), x = carrier.x;
  await S.advance(w, 60);
  await S.advance(restored, 60);
  assert.equal(hash(w), hash(restored));
  assert.equal(carrier.extraction.status, "secured");
  assert.equal(carrier.extraction.reason, "cargo-extracted");
  assert.equal(carrier.carryingRelic, false);
  assert.equal(carrier.alive, true);
  assert.ok(carrier.x > x);
  assert.equal(w.objectives.score.a, 1);
});
test("module-bound capture reports cargo and keeps its scored result during queued escape", () => {
  const w = world(), carrier = w.ships[0], bodyId = w.relics[0].bodyId;
  orbit(w, carrier, bodyId);
  S.applyCommands(w, "a", { groups: [{ shipIds: [carrier.id], flight: { mode: "sequence", legs: [
    { mode: "capture", bodyId, timeout: 20000 }, { mode: "escape", heading: 0 },
  ] } }] }, { assess: false });
  S.capture(w, 0);
  w.time = S.RULES.excavationDwell + S.RULES.captureDwell;
  const pose = S.bodyPose(w.bodies, bodyId, w.time), body = w.bodies.find(b => b.id === bodyId);
  Object.assign(carrier, { x: pose.x + body.radius + 80, y: pose.y, vx: pose.vx, vy: pose.vy });
  S.capture(w, w.time);
  const cap = carrier.inventory.find(m => m.type === "capture");
  assert.equal(carrier.extraction.status, "cargo-acquired");
  assert.equal(cap.captureState.flight, undefined, "queued escape keeps the outcome, not the capture assignment");
  assert.equal(cap.captureState.binding, undefined);
  assert.equal(S.observe(w, "a").own[0].operationReadiness.stage, "cargo-acquired");
  assert.match(S.observe(w, "a").own[0].operationReadiness.message, /cargo|escape|extraction|boundary/i);
  Object.assign(carrier, { x: S.RULES.outerRadius + 1, y: 0 });
  w.time += 30; S.capture(w, 30);
  assert.equal(w.objectives.score.a, 1);
  assert.equal(carrier.extraction.status, "secured");
  assert.equal(cap.captureState.extraction.status, "secured");
  w.time += 30; S.capture(w, 30);
  assert.equal(carrier.extraction.status, "secured");
  assert.equal(S.observe(w, "a").own[0].operationReadiness.stage, "secured");
  assert.equal(w.objectives.score.a, 1);
  const nextBodyId = w.relics[1].bodyId;
  orbit(w, carrier, nextBodyId);
  S.applyCommands(w, "a", { groups: [{ shipIds: [carrier.id], flight: { mode: "capture", bodyId: nextBodyId } }] },
    { assess: false });
  S.capture(w, 0);
  assert.equal(carrier.extraction.bodyId, nextBodyId);
  assert.equal(carrier.extraction.status, "working", "a fresh explicit mission can reuse the scored module");
});
