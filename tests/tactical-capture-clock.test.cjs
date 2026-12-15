"use strict";
const restoreBoundary = require("./helpers/native-boundary.cjs");
const test = require("node:test"), assert = require("node:assert/strict");
const S = require("../system-model.js"), B = require("../system-battle.js");
const { hash } = require("../system-service.cjs");
const Fleet = require("../fleet-intelligence.js");

async function fixture({ excavation = 0, prime = true, groupFlight = false, local = false, rulesVersion = 21,
  tactical = true, idle = false, captureCount = 2, fixedSensors = false } = {}) {
  const w = S.create(1573, 12, { rulesVersion });
  for (const side of ["a", "b"]) {
    const plan = S.initialPlan(side, w.entryBearings[side], w.arrival);
    plan.ships = plan.ships.slice(0, side === "a" ? 2 : 1);
    // Tactical mode persists only while delivered ranged evidence supports the
    // encounter (31c30a1); sensorless hulls would resume strategic after 15 s.
    for (const ship of plan.ships) ship.modules = { drive: 2, sensor: 1, laser: 1, shield: 1, capture: captureCount };
    plan.speed = 0;
    S.deploy(w, side, plan);
  }
  w.time = 1000;
  for (const ship of w.ships) {
    Object.assign(ship, { x: ship.side === "a" ? 0 : 500, y: 0, vx: 0, vy: 0 });
    ship.systems.laser.enabled = false;
    ship.systems.shield.enabled = false;
    for (const m of ship.inventory.filter(m => ["laser", "shield"].includes(m.type))) m.mission.enabled = false;
    if (fixedSensors && ship.id !== "a-1")
      S.applyCommands(w, ship.side, { groups: [{ shipIds: [ship.id], systems: { sensor: {
        mode: "fixed", heading: ship.side === "a" ? 0 : Math.PI, width: 2 * Math.PI, active: true,
      } } }] }, { assess: false });
  }
  const ship = w.ships[0], bodyId = w.relics[0].bodyId;
  const body = w.bodies.find(b => b.id === bodyId), pose = S.bodyPose(w.bodies, bodyId, w.time);
  Object.assign(ship, { layer: 0, x: pose.x + body.radius + 80, y: pose.y, vx: pose.vx, vy: pose.vy });
  Fleet.settleBubbles(w);
  Fleet.ensureSurvey(ship).bodyEvidence = w.intel.a.bodyEvidence = {
    [bodyId]: { bodyId, status: "surveyed", epoch: w.time },
  };
  const slots = ship.inventory.filter(m => m.type === "capture");
  const mission = { mode: "capture", bodyId };
  if (!idle) S.applyCommands(w, "a", { groups: [{ shipIds: [ship.id], ...(groupFlight ?
    { flight: { ...mission, moduleId: slots[0].id } } :
    { moduleMissions: Object.fromEntries(slots.map(m => [m.id, mission])) }) }] }, { assess: false });
  w.sites[bodyId] = { excavation, lastWorkedAt: w.time };
  if (prime) S.capture(w, 0);
  if (local) Object.assign(w.ships.find(s => s.id === "b-1"), {
    layer: ship.layer, x: ship.x + 500, y: ship.y, vx: ship.vx, vy: ship.vy,
  });
  w.history = {}; w.moduleHistory = {}; S.remember(w);
  if (tactical) {
    await B.enter(w, S, [[local ? ship.id : "a-2", "b-1"]]);
    assert.equal(w.engagement.shipIds.includes(ship.id), local);
  }
  return { w, bodyId, shipId: ship.id, moduleIds: slots.map(m => m.id), origin: w.time };
}
function slot(w, id) {
  return w.ships.flatMap(s => s.inventory).find(m => m.id === id);
}
function alignCapture(w, ship, bodyId, at = w.time) {
  const body = w.bodies.find(b => b.id === bodyId), p = S.bodyPose(w.bodies, bodyId, at);
  Object.assign(ship, { layer: 0, x: p.x + body.radius + 80, y: p.y, vx: p.vx, vy: p.vy });
}
for (const handoff of ["transfer-clear", "local-split"]) {
  test(`spare starts its own coupling clock at the ${handoff} epoch`, async () => {
    const { w, bodyId, moduleIds: [first, spare] } = await fixture({ excavation: 3600, idle: true, tactical: false });
    const ship = w.ships[0], local = handoff === "local-split", start = local ? 0 : w.time;
    w.time = start;
    alignCapture(w, ship, bodyId);
    const detached = local ? null : S.Topology.split(w, ship, [spare], "a-spare");
    S.applyCommands(w, "a", { groups: [{ shipIds: [ship.id], flight: { mode: "capture", bodyId } }] }, { assess: false });
    S.capture(w, 0);
    const settle = (at, dt) => {
      if (!local) w.time = at;
      alignCapture(w, ship, bodyId, at);
      S.capture(w, dt, { at });
    };
    const at = start + 299;
    settle(at, 299);
    assert.equal(slot(w, first).captureState.extraction.coupling, 299);
    if (local) {
      assert.equal(w.time, 0);
      S.Topology.split(w, ship, [first], "a-detached", undefined, { at });
    } else {
      alignCapture(w, detached, bodyId);
      S.Topology.transfer(w, detached, ship, [spare]);
      S.applyCommands(w, "a", { groups: [{ shipIds: [ship.id], moduleMissions: { [first]: null } }] }, { assess: false });
    }
    assert.equal(slot(w, spare).captureState.boundAt, at);
    settle(at + 1, 1);
    assert.equal(slot(w, spare).captureState.extraction.coupling, 1);
    assert.equal(w.relics[0].kind, "body");
    settle(at + 300, 299);
    assert.equal(w.relics[0].moduleId, spare);
  });
}
test("a completed capture flight never assigns the spare or invalidates its pickup", async () => {
  const { w, bodyId, moduleIds: [first, spare] } = await fixture({ excavation: 3600, idle: true, tactical: false });
  const ship = w.ships[0];
  S.applyCommands(w, "a", { groups: [{ shipIds: [ship.id], flight: { mode: "capture", bodyId } }] }, { assess: false });
  S.capture(w, 0);
  w.time += 297; alignCapture(w, ship, bodyId); S.capture(w, 297);
  delete w.intel.a.bodyEvidence[bodyId];
  w.time += 2; alignCapture(w, ship, bodyId); S.capture(w, 2);
  w.intel.a.bodyEvidence[bodyId] = { bodyId, status: "surveyed", epoch: w.time };
  w.time++; alignCapture(w, ship, bodyId); S.capture(w, 1);
  assert.equal(w.relics[0].moduleId, first);
  assert.equal(ship.extraction.status, "cargo-acquired");
  w.time++; alignCapture(w, ship, bodyId); S.capture(w, 1);
  assert.equal(ship.extraction.status, "cargo-acquired");
  assert.equal(slot(w, spare).captureState, undefined);
  S.Topology.split(w, ship, [first], "a-loaded");
  w.time++; alignCapture(w, ship, bodyId); S.capture(w, 1);
  assert.equal(ship.extraction.status, "cargo-acquired");
  assert.equal(slot(w, spare).captureState, undefined);
  assert.equal(S.activeFlight(ship, ship.flight, w.bodies, w.time).mode, "coast");
});
test("an explicit extractor completes the matching hull leg, not its own task revision", async () => {
  const { w, bodyId, moduleIds: [first] } = await fixture({ excavation: 3600, idle: true, tactical: false });
  const ship = w.ships[0], issue = group => S.applyCommands(w, "a",
    { groups: [{ shipIds: [ship.id], ...group }] }, { assess: false });
  const task = { mode: "capture", bodyId };
  issue({ moduleMissions: { [first]: task } });
  issue({ flight: { mode: "burn", heading: 0, power: .1, duration: 1 } });
  issue({ flight: { mode: "sequence", legs: [{ ...task, timeout: 900 },
    { mode: "escape", heading: 0, duration: 2 }, { mode: "coast", duration: 10 }] } });
  assert.notEqual(slot(w, first).captureState.flightRevision, ship.flightRevision);
  S.capture(w, 0);
  w.time += 300; alignCapture(w, ship, bodyId); S.capture(w, 300);
  assert.equal(w.relics[0].moduleId, first);
  assert.equal(ship.flightProgress.index, 1);
  assert.equal(S.activeFlight(ship, ship.flight, w.bodies, w.time).mode, "escape");
  w.time += 2;
  assert.equal(S.activeFlight(ship, ship.flight, w.bodies, w.time).mode, "coast");
  assert.equal(ship.flightProgress.index, 2);
  assert.equal(ship.flightProgress.failure, undefined);
});
test("the hull's pickup outcome belongs to the extractor that actually picked up cargo", async () => {
  const { w, bodyId, moduleIds: [first, second] } = await fixture({ excavation: 3600, idle: true, tactical: false });
  const ship = w.ships[0], issue = group => S.applyCommands(w, "a",
    { groups: [{ shipIds: [ship.id], ...group }] }, { assess: false });
  const task = { mode: "capture", bodyId };
  issue({ moduleMissions: { [second]: task } });
  S.capture(w, 0);
  w.time += 20; alignCapture(w, ship, bodyId); S.capture(w, 20);
  issue({ flight: { mode: "capture", bodyId }, moduleMissions: { [first]: task } });
  S.capture(w, 0);
  w.time += 280; alignCapture(w, ship, bodyId); S.capture(w, 280);
  assert.equal(w.relics[0].moduleId, second);
  assert.equal(ship.extraction.status, "cargo-acquired");
});
test("commander readiness follows the loaded module after a second extractor hull picks up cargo", async () => {
  const { w, bodyId, moduleIds: [firstSlot] } = await fixture({ excavation: 3600, idle: true, tactical: false });
  const [first, second] = w.ships, secondSite = w.relics[1].bodyId;
  const [spare, loaded] = second.inventory.filter(m => m.type === "capture");
  alignCapture(w, second, secondSite);
  Fleet.settleBubbles(w);
  Fleet.ensureSurvey(second).bodyEvidence = { [secondSite]: { bodyId: secondSite, status: "surveyed", epoch: w.time } };
  w.sites[secondSite] = { excavation: S.RULES.excavationDwell, lastWorkedAt: w.time };
  const issue = (ship, group) => S.applyCommands(w, "a", { groups: [{ shipIds: [ship.id], ...group }] }, { assess: false });
  const settle = elapsed => {
    w.time += elapsed;
    alignCapture(w, first, bodyId);
    alignCapture(w, second, secondSite);
    S.capture(w, elapsed);
  };
  issue(first, { moduleMissions: { [firstSlot]: { mode: "capture", bodyId } } });
  settle(0);
  const task = { mode: "capture", bodyId: secondSite };
  settle(20); issue(second, { moduleMissions: { [loaded.id]: task } }); settle(0);
  settle(20); issue(second, { flight: task, moduleMissions: { [spare.id]: task } }); settle(0);
  settle(260);
  assert.equal(w.relics[0].moduleId, firstSlot);
  assert.equal(w.relics[1].kind, "body");
  settle(20); settle(1);
  assert.equal(w.relics[1].moduleId, loaded.id);
  assert.equal(spare.captureState.extraction.status, "invalidated");
  w.relics[1].carrierId = first.id;
  const own = S.observe(w, "a").own;
  assert.deepEqual(own.map(ship => ship.cargoSlots.map(slot => slot.moduleId)), [[firstSlot], [loaded.id]]);
  assert.deepEqual(own.map(ship => ship.operationReadiness.stage), ["cargo-acquired", "cargo-acquired"]);
});
test("appending escape to a live capture preserves its pickup forecast and physical clock", async () => {
  const { w, bodyId, moduleIds: [first] } = await fixture({ excavation: 3599, idle: true, tactical: false });
  const ship = w.ships[0];
  S.applyCommands(w, "a", { groups: [{ shipIds: [ship.id], flight: { mode: "capture", bodyId } }] }, { assess: false });
  S.capture(w, 0);
  const startedAt = ship.flight.startedAt;
  const settle = dt => { w.time += dt; alignCapture(w, ship, bodyId); S.capture(w, dt); };
  const command = (bodyId, heading = 0, moduleId) => ({ groups: [{ shipIds: [ship.id], flight: { mode: "sequence", legs: [
    { mode: "capture", bodyId, timeout: 500, ...(moduleId && { moduleId }) }, { mode: "escape", heading },
  ] } }] });
  const preview = draft => S.preview(w, "a", draft, { horizon: 3, mandatorySafety: false });
  const review = draft => preview(draft).paths.find(p => p.id === ship.id);

  settle(300);
  const operation = { ...slot(w, first).captureState.extraction };
  assert.equal(operation.excavation, 3600);
  assert.equal(operation.coupling, 299);
  const pickupAt = w.time + 1;
  for (const heading of [0, 1]) {
    const draft = command(bodyId, heading, heading === 0 ? first : undefined), path = review(draft);
    assert.equal(path.milestones.pickupAt, pickupAt);
    assert.deepEqual(path.captureClockComparison, { retainedLiveClock: true,
      liveEstimatedPickupAt: pickupAt, draftEstimatedPickupAt: pickupAt, clockDeltaSeconds: 0 });
    assert.equal(path.phases.operation.legTimeoutAt, startedAt + 500);
    S.applyCommands(w, "a", draft, { assess: false });
    assert.equal(ship.flightProgress.startedAt, startedAt);
    assert.equal(ship.flight.legs[0].moduleId, first);
    assert.deepEqual(slot(w, first).captureState.extraction, operation);
  }
  const P = require("../play-state.js"), Format = require("../agent-surface-format.cjs");
  const draft = command(bodyId, 2), view = P.commander(S.observe(w, "a"));
  const forecast = P.compactAgentPreview(preview(draft), { view, command: draft, shipId: ship.id });
  const reply = Format.project("preview_draft", P.previewSummary({ forecast }));
  assert.equal(reply.routes.find(row => row.shipId === ship.id).captureClockComparison.draftEstimatedPickupAt, pickupAt);
  const otherBody = w.relics[1].bodyId;
  Fleet.ensureSurvey(ship).bodyEvidence[otherBody] = { bodyId: otherBody, status: "surveyed", epoch: w.time };
  const changed = command(otherBody), reset = review(changed).captureClockComparison;
  assert.equal(reset.retainedLiveClock, false);
  assert.equal(reset.liveEstimatedPickupAt, pickupAt);
  assert.match(reset.reason, /different target/);
  const replacement = await restoreBoundary(w);
  S.applyCommands(replacement, "a", changed, { assess: false });
  assert.equal(replacement.ships[0].flightProgress?.startedAt ?? replacement.ships[0].flight.startedAt, w.time);
  assert.equal(slot(replacement, first).captureState.extraction?.coupling ?? 0, 0);
  assert.equal(replacement.sites[bodyId].excavation, 3600);

  settle(1);
  assert.equal(w.relics[0].moduleId, first);
  assert.equal(ship.flightProgress.index, 1);
  assert.equal(ship.flightProgress.startedAt, pickupAt);
});
test("editing future capture-sequence legs keeps the active timeout and implicit coupling", async () => {
  const { w, bodyId, moduleIds: [first] } = await fixture({ excavation: 3600, idle: true, tactical: false });
  const ship = w.ships[0], command = legs => ({ groups: [{ shipIds: [ship.id], flight: { mode: "sequence", legs } }] });
  const issue = legs => S.applyCommands(w, "a", command(legs), { assess: false });
  const settle = dt => { w.time += dt; alignCapture(w, ship, bodyId); S.capture(w, dt); };
  const coast = { mode: "coast", duration: 1 }, capture = { mode: "capture", bodyId, moduleId: first, timeout: 500 };
  const escape = { mode: "escape", heading: 0 };
  issue([coast, capture]); settle(0); settle(1); settle(23);
  const startedAt = ship.flightProgress.startedAt;
  assert.equal(ship.flightProgress.index, 1);
  assert.equal(slot(w, first).captureState.extraction.coupling, 23);
  const replacement = S.validateCommands(w, "a", command([coast, { ...capture, timeout: 600 }, escape]), { assess: false });
  assert.ok(replacement.warnings.some(warning => warning.code === "CAPTURE_PROGRESS_RESET"));
  const unseenCargo = { mode: "capture", cargoId: "unseen", timeout: 100 };
  assert.throws(() => S.validateCommands(w, "a", command([coast, capture, unseenCargo]), { assess: false }),
    error => error.issues?.some(issue => issue.code === "CARGO_FIX_REQUIRED" && issue.legIndex === 2));
  for (const [legs, index] of [[[coast, capture, escape], 1], [[capture, { ...escape, heading: 1 }], 0]]) {
    const review = S.validateCommands(w, "a", command(legs), { assess: false });
    assert.equal(review.valid, true);
    assert.ok(!review.warnings?.some(warning => warning.code === "CAPTURE_PROGRESS_RESET"));
    issue(legs);
    assert.equal(ship.flightProgress.index, index);
    assert.equal(ship.flightProgress.startedAt, startedAt);
    assert.equal(slot(w, first).captureState.extraction.coupling, 23);
  }
  settle(276);
  assert.equal(slot(w, first).captureState.extraction.coupling, 299);
  const changedTail = [capture, { ...escape, heading: 2 }];
  const path = S.preview(w, "a", command(changedTail), { horizon: 3, mandatorySafety: false }).paths.find(p => p.id === ship.id);
  assert.equal(path.milestones.pickupAt, w.time + 1);
  issue(changedTail);
  const enemy = w.ships.find(s => s.id === "b-1");
  Object.assign(enemy, { layer: ship.layer, x: ship.x + 500, y: ship.y, vx: ship.vx, vy: ship.vy });
  w.history = {}; w.moduleHistory = {}; S.remember(w);
  await B.enter(w, S, [[ship.id, enemy.id]]);
  await advanceTo(w, w.time + 1);
  assert.equal(w.relics[0].moduleId, first);
  assert.equal(ship.flight.legs[ship.flightProgress.index].heading, 2);
});
test("native guidance and restore carry explicit pickup into the escape leg", async () => {
  const { w, bodyId, moduleIds: [first] } = await fixture({ excavation: 3600, idle: true, tactical: false });
  const ship = w.ships[0], issue = group => S.applyCommands(w, "a",
    { groups: [{ shipIds: [ship.id], ...group }] }, { assess: false });
  const task = { mode: "capture", bodyId };
  issue({ moduleMissions: { [first]: task } });
  issue({ flight: { mode: "coast" } });
  issue({ flight: { mode: "sequence", legs: [{ ...task, timeout: 900 },
    { mode: "escape", heading: 0, duration: 2 }, { mode: "coast", duration: 10 }] } });
  S.capture(w, 0);
  w.time += 299; alignCapture(w, ship, bodyId); S.capture(w, 299);
  const enemy = w.ships.find(s => s.id === "b-1");
  Object.assign(enemy, { layer: ship.layer, x: ship.x + 500, y: ship.y, vx: ship.vx, vy: ship.vy });
  w.history = {}; w.moduleHistory = {}; S.remember(w);
  await B.enter(w, S, [[ship.id, enemy.id]]);
  const pickupAt = w.time + 1;
  await advanceTo(w, pickupAt);
  assert.equal(w.relics[0].moduleId, first);
  assert.equal(ship.flightProgress.index, 1);
  const restored = await restoreBoundary(w);
  await advanceTo(w, pickupAt + 2.5);
  await advanceTo(restored, pickupAt + 2.5);
  assert.equal(ship.flightProgress.index, 2);
  assert.equal(ship.flightProgress.transitions[1].time, pickupAt + 2);
  assert.equal(hash(restored), hash(w));
});
test("unpinned capture restores its matching explicit task and dwell", async t => {
  const fs = require("node:fs/promises"), path = require("node:path");
  const { writeSave, restoreSave } = require("../boundary-store.cjs");
  const dir = path.join(__dirname, `.capture-explicit-${process.pid}-${crypto.randomUUID()}`);
  await fs.mkdir(dir, { mode: 0o700 });
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const { w, bodyId, moduleIds: [first, spare] } = await fixture({ excavation: 3600, idle: true, tactical: false });
  const ship = w.ships[0], issue = group => S.applyCommands(w, "a",
    { groups: [{ shipIds: [ship.id], ...group }] }, { assess: false });
  S.Topology.split(w, ship, [spare], "a-spare");
  const task = { mode: "capture", bodyId };
  issue({ flight: task });
  issue({ moduleMissions: { [first]: task } });
  S.capture(w, 0);
  w.time += 100; alignCapture(w, ship, bodyId); S.capture(w, 100);
  const ref = await writeSave(dir, { world: w, native: null }, 1);
  const { world } = await restoreSave(dir, ref);
  assert.equal(slot(world, first).captureState.extraction.coupling, 100);
  world.time += 5; alignCapture(world, world.ships[0], bodyId); S.capture(world, 5);
  assert.equal(slot(world, first).captureState.extraction.coupling, 105);
});
test("reissuing an identical capture after requalification replaces the extractor's invalid verdict", async () => {
  const { w, bodyId, moduleIds: [first] } = await fixture({ groupFlight: true, tactical: false });
  const ship = w.ships[0], settle = dt => {
    w.time += dt; alignCapture(w, ship, bodyId); S.capture(w, dt);
  };
  const evidence = status => { w.intel.a.bodyEvidence[bodyId] = { bodyId, status, epoch: w.time }; };
  settle(30);
  evidence("inconsistent");
  settle(1);
  assert.equal(slot(w, first).captureState.captureTarget.status, "invalidated");
  evidence("surveyed");
  S.applyCommands(w, "a", { groups: [{ shipIds: [ship.id], flight: { mode: "capture", bodyId, moduleId: first } }] },
    { assess: false });
  assert.equal(slot(w, first).captureState.captureTarget.status, "committed");
  settle(0);
  settle(5);
  assert.equal(w.sites[bodyId].excavation, 35);
});
test("reissuing the hull order with a new pin requalifies its matching explicit task without replacing its dwell", async () => {
  const { w, bodyId, moduleIds: [first] } = await fixture({ groupFlight: true, tactical: false });
  const ship = w.ships[0], flight = { mode: "capture", bodyId, moduleId: first };
  const issue = group => S.applyCommands(w, "a", { groups: [{ shipIds: [ship.id], ...group }] }, { assess: false });
  const settle = dt => { w.time += dt; alignCapture(w, ship, bodyId); S.capture(w, dt); };
  const evidence = status => { w.intel.a.bodyEvidence[bodyId] = { bodyId, status, epoch: w.time }; };
  issue({ flight: { mode: "capture", bodyId } });
  issue({ moduleMissions: { [first]: { mode: "capture", bodyId } } });
  settle(0); settle(30);
  evidence("inconsistent"); settle(1);
  const task = slot(w, first).captureState, dwell = task.extraction, revision = task.flightRevision, boundAt = task.boundAt;
  assert.equal(task.captureTarget.status, "invalidated");
  evidence("surveyed");
  issue({ flight });
  assert.equal(slot(w, first).captureState, task);
  assert.equal(task.captureTarget.status, "committed");
  assert.equal(task.extraction, dwell);
  assert.equal(task.flightRevision, revision);
  assert.equal(task.boundAt, boundAt);
  settle(0); settle(8);
  assert.equal(w.sites[bodyId].excavation, 38);
});
test("capture timeout clears only the expired flight's excavation binding", async () => {
  const { w, bodyId, moduleIds: [first] } = await fixture({ idle: true, tactical: false });
  const ship = w.ships[0];
  S.applyCommands(w, "a", { groups: [{ shipIds: [ship.id], flight: { mode: "sequence", legs: [
    { mode: "capture", bodyId, timeout: 900 }, { mode: "escape", heading: 0, duration: 2 },
  ] } }] }, { assess: false });
  S.capture(w, 0);
  w.time += 901; alignCapture(w, ship, bodyId); S.capture(w, 901);
  assert.equal(S.activeFlight(ship, ship.flight, w.bodies, w.time).mode, "coast");
  assert.equal(ship.flightProgress.failure.code, "GOAL_TIMEOUT");
  w.time += 2; alignCapture(w, ship, bodyId); S.capture(w, 2);
  assert.equal(slot(w, first).captureState, undefined);
  assert.equal(w.sites[bodyId].excavation, 901);
});
test("recorded cancellations survive restore without rebinding the cancelled extractor", async t => {
  const fs = require("node:fs/promises"), path = require("node:path");
  const { writeSave, restoreSave } = require("../boundary-store.cjs");
  const dir = path.join(__dirname, `.capture-cancel-${process.pid}-${crypto.randomUUID()}`);
  await fs.mkdir(dir, { mode: 0o700 });
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  for (const kind of ["pinned", "unchanged", "regrouped", "multiple"]) {
    const pinned = kind === "pinned";
    const { w, bodyId, moduleIds: [first, spare] } = await fixture({
      idle: true, tactical: false, captureCount: kind === "unchanged" ? 1 : 2,
    });
    const ship = w.ships[0];
    if (kind === "regrouped") S.Topology.split(w, ship, [spare], "a-spare");
    S.applyCommands(w, "a", { groups: [{ shipIds: [ship.id], flight: { mode: "capture", bodyId,
      ...(pinned ? { moduleId: first } : {}) } }] }, { assess: false });
    S.applyCommands(w, "a", { groups: [{ shipIds: [ship.id], moduleMissions: { [first]: null } }] }, { assess: false });
    assert.equal(slot(w, first).captureState, undefined);
    const ref = await writeSave(dir, { world: w, native: null }, ["pinned", "unchanged", "regrouped", "multiple"].indexOf(kind) + 1);
    const { world } = await restoreSave(dir, ref);
    assert.deepEqual(world.ships[0].captureCancellations, { index: 0, moduleIds: [first] });
    S.capture(world, 0);
    world.time += 5; alignCapture(world, world.ships[0], bodyId); S.capture(world, 5);
    assert.equal(slot(world, first).captureState, undefined);
    assert.equal(world.sites[bodyId].excavation, kind === "multiple" ? 5 : 0);
  }
});
test("restoring at pickup preserves completion before the next guidance step", async t => {
  const fs = require("node:fs/promises"), path = require("node:path");
  const { writeSave, restoreSave } = require("../boundary-store.cjs");
  const dir = path.join(__dirname, `.capture-pickup-${process.pid}-${crypto.randomUUID()}`);
  await fs.mkdir(dir, { mode: 0o700 });
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const { w, bodyId, moduleIds: [first] } = await fixture({ idle: true, excavation: 3600, tactical: false });
  const ship = w.ships[0];
  S.applyCommands(w, "a", { groups: [{ shipIds: [ship.id], flight: { mode: "capture", bodyId } }] }, { assess: false });
  S.capture(w, 0);
  w.time += 300; alignCapture(w, ship, bodyId); S.capture(w, 300);
  const completion = ship.captureLegCompletion;
  const [receipt] = ship.captureReceipts;
  assert.equal(receipt.moduleId, first);
  const { world } = await restoreSave(dir, await writeSave(dir, { world: w, native: null }, 1));
  const resumed = world.ships[0];
  assert.deepEqual(resumed.captureLegCompletion, completion);
  assert.equal(S.activeFlight(resumed, resumed.flight, world.bodies, world.time + 1).mode, "coast");
});
test("accepted capture carries its survey commitment into the first excavation tick", async () => {
  const { w, bodyId, moduleIds } = await fixture({ prime: false, groupFlight: true, tactical: false });
  const ship = w.ships[0];
  assert.equal(slot(w, moduleIds[0]).captureState.captureTarget?.status, "committed");
  delete w.intel.a.bodyEvidence[bodyId];
  S.capture(w, 0);
  w.time += 10; alignCapture(w, ship, bodyId); S.capture(w, 10);
  assert.equal(w.sites[bodyId].excavation, 10);
});
test("an unpinned capture rebinds its spare after the working extractor is split off", async () => {
  const { w, bodyId, moduleIds } = await fixture({ idle: true, tactical: false });
  const ship = w.ships[0];
  S.applyCommands(w, "a", { groups: [{ shipIds: [ship.id], flight: { mode: "capture", bodyId } }] }, { assess: false });
  S.capture(w, 0);
  w.time += 2; alignCapture(w, ship, bodyId); S.capture(w, 2);
  assert.equal(w.sites[bodyId].excavation, 2);
  const child = S.Topology.split(w, ship, [moduleIds[0]], "a-detached");
  assert.equal(child.flight.mode, "coast");
  assert.equal(slot(w, moduleIds[0]).captureState?.flight, undefined);
  assert.equal(slot(w, moduleIds[1]).captureState?.flight.bodyId, bodyId);
  w.time += 6; alignCapture(w, ship, bodyId); S.capture(w, 6);
  assert.equal(w.sites[bodyId].excavation, 8);
});
test("restoring after a split preserves the donor's capture and the recipient's coast", async t => {
  const fs = require("node:fs/promises"), path = require("node:path");
  const { writeSave, restoreSave } = require("../boundary-store.cjs");
  const { w, bodyId, moduleIds } = await fixture({ idle: true, tactical: false });
  const ship = w.ships[0];
  S.applyCommands(w, "a", { groups: [{ shipIds: [ship.id], flight: { mode: "capture", bodyId } }] }, { assess: false });
  const child = S.Topology.split(w, ship, [moduleIds[0]], "a-detached");
  assert.equal(child.flight.mode, "coast");
  assert.ok(w.ships.every(s => !s.flightLayers));
  const dir = path.join(__dirname, `.capture-split-${process.pid}-${crypto.randomUUID()}`);
  await fs.mkdir(dir, { mode: 0o700 });
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const { world } = await restoreSave(dir, await writeSave(dir, { world: w, native: null }, 1));
  assert.equal(slot(world, moduleIds[0]).captureState?.flight, undefined);
  assert.equal(slot(world, moduleIds[1]).captureState?.flight.bodyId, bodyId);
  const before = world.sites[bodyId].excavation;
  world.time += 6;
  world.ships[0].layer = 1;
  alignCapture(world, world.ships.find(s => s.id === child.id), bodyId);
  S.capture(world, 6);
  assert.equal(world.sites[bodyId].excavation, before);
});
test("Hold retires a capture doctrine's excavation without cancelling an explicit module mission", async () => {
  const { w, bodyId, moduleIds } = await fixture({ idle: true, tactical: false });
  const ship = w.ships[0], [derived, explicit] = moduleIds;
  const owner = { ownerShipId: ship.id, ownerKind: "doctrine", ownerId: "capture" };
  const capture = { mode: "capture", bodyId };
  S.commitMissionFlight(ship, S.planMissionFlight(ship, { add: { ...owner, expiry: { kind: "doctrine-review" } } },
    { flight: { ...capture, moduleId: derived, startedAt: w.time } }), w);
  S.capture(w, 0);
  assert.ok(slot(w, derived).captureState);
  ship.vx += 10; // Coast is surface-clear from this outward trajectory.
  S.retireDoctrineMissions(ship, w, owner);
  assert.equal(ship.flight.mode, "coast");
  assert.equal(ship.captureBinding, undefined);
  assert.equal(slot(w, derived).captureState, undefined);
  w.time += 6; alignCapture(w, ship, bodyId); S.capture(w, 6);
  assert.equal(w.sites[bodyId].excavation, 0);

  S.applySystemPatch(w, ship, { moduleMissions: { [explicit]: capture } });
  S.commitMissionFlight(ship, S.planMissionFlight(ship, { add: { ...owner, expiry: { kind: "doctrine-review" } } },
    { flight: { ...capture, moduleId: explicit, startedAt: w.time } }), w);
  S.retireDoctrineMissions(ship, w, owner);
  assert.match(slot(w, explicit).captureState.binding, /^explicit:/);
  S.capture(w, 0); w.time += 6; alignCapture(w, ship, bodyId); S.capture(w, 6);
  assert.equal(w.sites[bodyId].excavation, 6);
});
test("v18 null capture task stops the unchanged flight and warns with a module-level recovery", async () => {
  const { w, bodyId, shipId, moduleIds } = await fixture({ groupFlight: true });
  const ship = w.ships.find(s => s.id === shipId);
  w.time += 120; alignCapture(w, ship, bodyId); S.capture(w, 120);
  const before = w.sites[bodyId].excavation;
  const command = { groups: [{ shipIds: [shipId], moduleMissions: { [moduleIds[0]]: null } }] };
  const validation = S.validateCommands(w, "a", command, { assess: false });
  assert.equal(validation.valid, true);
  const warning = validation.warnings.find(w => w.code === "CAPTURE_MODULE_TASK_REQUIRED");
  assert.equal(warning.shipId, shipId); assert.equal(warning.blocking, false);
  assert.match(warning.recovery, /moduleMissions/);
  S.applyCommands(w, "a", command, { assess: false });
  assert.equal(ship.flight.mode, "capture");
  assert.equal(slot(w, moduleIds[0]).captureState, undefined);
  for (let i = 0; i < 3; i++) { w.time += 120; alignCapture(w, ship, bodyId); S.capture(w, 120); }
  assert.equal(w.sites[bodyId].excavation, before);
  assert.equal(ship.extraction.active, false); assert.equal(ship.extraction.coupling, 0);
  assert.equal(S.carriedRelics(w, ship).length, 0);
  S.applyCommands(w, "a", { groups: [{ shipIds: [shipId],
    moduleMissions: { [moduleIds[1]]: { mode: "capture", bodyId } } }] }, { assess: false });
  S.capture(w, 0); w.time += 120; alignCapture(w, ship, bodyId); S.capture(w, 120);
  assert.equal(w.sites[bodyId].excavation, before + 120);
});
test("v18 null task stops coupling and cannot use a completed hull summary for pickup", async () => {
  const { w, bodyId, shipId, moduleIds } = await fixture({ groupFlight: true, excavation: 3600 });
  const ship = w.ships.find(s => s.id === shipId);
  S.capture(w, 0); w.time += 100; alignCapture(w, ship, bodyId); S.capture(w, 100);
  assert.equal(ship.extraction.coupling, 100);
  const command = { groups: [{ shipIds: [shipId], moduleMissions: Object.fromEntries(moduleIds.map(id => [id, null])) }] };
  S.applyCommands(w, "a", command, { assess: false });
  w.time += 400; alignCapture(w, ship, bodyId); S.capture(w, 400);
  assert.equal(ship.extraction.complete, false); assert.equal(ship.extraction.active, false);
  assert.equal(S.carriedRelics(w, ship).length, 0);
  assert.ok(moduleIds.every(id => !slot(w, id).captureState));
});
test("v18 null task removes only that site's attendance and releases opposing work", async () => {
  const { w, bodyId, shipId, moduleIds } = await fixture({ groupFlight: true });
  const ship = w.ships.find(s => s.id === shipId), enemy = w.ships.find(s => s.side === "b");
  enemy.phase = "local";
  alignCapture(w, enemy, bodyId);
  Fleet.settleBubbles(w);
  Fleet.ensureSurvey(enemy).bodyEvidence = { [bodyId]: { bodyId, status: "surveyed", epoch: w.time } };
  const second = w.relics.find(r => r.bodyId !== bodyId).bodyId;
  w.sites[second] = { excavation: 1800, lastWorkedAt: w.time };
  S.applyCommands(w, "a", { groups: [{ shipIds: [shipId],
    moduleMissions: { [moduleIds[1]]: { mode: "capture", bodyId: second } } }] }, { assess: false });
  const enemyModule = enemy.inventory.find(m => m.type === "capture");
  S.applyCommands(w, "b", { groups: [{ shipIds: [enemy.id],
    moduleMissions: { [enemyModule.id]: { mode: "capture", bodyId } } }] }, { assess: false });
  S.capture(w, 0);
  const before = w.sites[bodyId].excavation;
  w.time += 120; alignCapture(w, ship, bodyId); alignCapture(w, enemy, bodyId); S.capture(w, 120);
  assert.equal(w.sites[bodyId].excavation, before);
  const otherBefore = w.sites[second]?.excavation ?? 0;
  S.applyCommands(w, "a", { groups: [{ shipIds: [shipId], moduleMissions: { [moduleIds[0]]: null } }] }, { assess: false });
  S.capture(w, 0);
  w.time += 120; alignCapture(w, ship, bodyId); alignCapture(w, enemy, bodyId); S.capture(w, 120);
  assert.equal(w.sites[bodyId].excavation, before + 120);
  assert.equal(w.sites[second]?.excavation ?? 0, otherBefore);
  assert.equal(slot(w, moduleIds[1]).captureState.flight.bodyId, second);
});
test("v18 same-command null overrides the initial capture flight binding", async () => {
  const { w, bodyId, shipId, moduleIds } = await fixture({ prime: false, groupFlight: true });
  const ship = w.ships.find(s => s.id === shipId), command = { groups: [{ shipIds: [shipId],
    flight: { mode: "capture", bodyId, moduleId: moduleIds[0] }, moduleMissions: { [moduleIds[0]]: null } }] };
  assert.ok(S.validateCommands(w, "a", command, { assess: false }).warnings
    .some(w => w.code === "CAPTURE_MODULE_TASK_REQUIRED"));
  S.applyCommands(w, "a", command, { assess: false });
  const before = w.sites[bodyId]?.excavation ?? 0;
  S.capture(w, 0); w.time += 120; alignCapture(w, ship, bodyId); S.capture(w, 120);
  assert.equal(slot(w, moduleIds[0]).captureState, undefined);
  assert.equal(w.sites[bodyId]?.excavation ?? 0, before);
});
test("v18 same-command null stays cancelled through the first capture sequence leg", async () => {
  const { w, bodyId, shipId, moduleIds } = await fixture({ prime: false, groupFlight: true, tactical: false });
  const ship = w.ships.find(s => s.id === shipId);
  S.applyCommands(w, "a", { groups: [{ shipIds: [shipId], flight: { mode: "sequence", legs: [
    { mode: "capture", bodyId, moduleId: moduleIds[0], timeout: 3900 }, { mode: "coast", duration: 5 }] },
    moduleMissions: { [moduleIds[0]]: null } }] }, { assess: false });
  const before = w.sites[bodyId]?.excavation ?? 0;
  assert.equal(slot(w, moduleIds[0]).captureState, undefined);
  for (let i = 0; i < 3; i++) {
    S.capture(w, 0); w.time += 120; alignCapture(w, ship, bodyId); S.capture(w, 120);
    assert.equal(slot(w, moduleIds[0]).captureState, undefined);
    assert.equal(ship.flightProgress.index, 0);
  }
  assert.equal(w.sites[bodyId]?.excavation ?? 0, before);
});
test("v18 destroyed capture hardware cannot finish pickup", async () => {
  const { w, bodyId, shipId, moduleIds } = await fixture({ groupFlight: true, excavation: 3600 });
  const ship = w.ships.find(s => s.id === shipId);
  S.capture(w, 0); w.time += 250; alignCapture(w, ship, bodyId); S.capture(w, 250);
  assert.equal(ship.extraction.coupling, 250);
  slot(w, moduleIds[0]).hp = 0;
  w.time += 100; alignCapture(w, ship, bodyId); S.capture(w, 100);
  assert.equal(ship.extraction.complete, false); assert.equal(ship.extraction.active, false);
  assert.equal(S.carriedRelics(w, ship).length, 0);
  assert.equal(slot(w, moduleIds[0]).captureState?.flight, undefined);
});
test("v18 a completed module task at another site cannot finish a cancelled capture flight leg", async () => {
  const { w, bodyId, shipId, moduleIds } = await fixture({ groupFlight: true, tactical: false });
  const ship = w.ships.find(s => s.id === shipId), second = w.relics.find(r => r.bodyId !== bodyId).bodyId;
  w.intel.a.bodyEvidence[second] = { bodyId: second, status: "surveyed", epoch: w.time };
  w.sites[second] = { excavation: 3600, lastWorkedAt: w.time };
  S.applyCommands(w, "a", { groups: [{ shipIds: [shipId], flight: { mode: "sequence", legs: [
    { mode: "capture", bodyId, timeout: 3900 }, { mode: "coast", duration: 5 }] },
    moduleMissions: { [moduleIds[0]]: null, [moduleIds[1]]: { mode: "capture", bodyId: second } } }] }, { assess: false });
  assert.equal(slot(w, moduleIds[0]).captureState, undefined);
  alignCapture(w, ship, second); S.capture(w, 0);
  w.time += 300; alignCapture(w, ship, second); S.capture(w, 300);
  assert.equal(slot(w, moduleIds[0]).captureState, undefined);
  assert.equal(slot(w, moduleIds[1]).captureState.extraction.complete, true,
    JSON.stringify(slot(w, moduleIds[1]).captureState));
  const live = w.ships.find(s => s.id === shipId);
  assert.equal(S.flightGoal(live, live.flight.legs[0], w.bodies, w.time).reached, false);
  S.activeFlight(live, live.flight, w.bodies, w.time, w.intel.a.contacts, w.intel.a.fix, true);
  assert.equal(live.flightProgress.index, 0);
});
test("v18 capture warnings follow the winning module patch rather than an overwritten implicit task", async () => {
  const { w, bodyId, shipId, moduleIds } = await fixture({ groupFlight: true });
  const second = w.relics.find(r => r.bodyId !== bodyId).bodyId;
  const command = { groups: [{ shipIds: [shipId], flight: { mode: "capture", bodyId, moduleId: moduleIds[0] },
    moduleMissions: { [moduleIds[0]]: { mode: "capture", bodyId: second } } }] };
  assert.ok(S.validateCommands(w, "a", command, { assess: false }).warnings
    .some(w => w.code === "CAPTURE_MODULE_TASK_REQUIRED" && w.shipId === shipId));
  S.applyCommands(w, "a", command, { assess: false });
  assert.equal(slot(w, moduleIds[0]).captureState.flight.bodyId, second);
});
test("v18 task warnings inspect the active leg and recognize a matching capture task", async () => {
  const { w, bodyId, shipId, moduleIds } = await fixture({ groupFlight: true });
  const future = { groups: [{ shipIds: [shipId], flight: { mode: "sequence", legs: [
    { mode: "coast", duration: 10 }, { mode: "capture", bodyId, moduleId: moduleIds[0], timeout: 3900 }] },
    moduleMissions: { [moduleIds[0]]: null } }] };
  assert.ok(!S.validateCommands(w, "a", future, { assess: false }).warnings
    .some(w => w.code === "CAPTURE_MODULE_TASK_REQUIRED"));
  S.applyCommands(w, "a", { groups: [{ shipIds: [shipId], flight: { mode: "capture", bodyId },
    moduleMissions: { [moduleIds[0]]: { mode: "capture", bodyId } } }] }, { assess: false });
  assert.ok(!(S.validateCommands(w, "a", { groups: [{ shipIds: [shipId], systems: {} }] }, { assess: false }).warnings || [])
    .some(w => w.code === "CAPTURE_MODULE_TASK_REQUIRED"));
});
test("v18 newly activated capture leg predicts its binding and preserves a module-only null override", async () => {
  const { w, bodyId, shipId, moduleIds } = await fixture({ groupFlight: true, tactical: false, excavation: 3600 });
  const ship = w.ships.find(s => s.id === shipId), other = w.relics.find(r => r.bodyId !== bodyId).bodyId;
  w.intel.a.bodyEvidence[other] = { bodyId: other, status: "surveyed", epoch: w.time };
  S.applyCommands(w, "a", { groups: [{ shipIds: [shipId], flight: { mode: "sequence", legs: [
    { mode: "capture", bodyId, timeout: 3900 }, { mode: "capture", bodyId: other, timeout: 3900 }] } }] }, { assess: false });
  S.capture(w, 0); w.time += 300; alignCapture(w, ship, bodyId); S.capture(w, 300);
  assert.equal(ship.flightProgress.index, 1);
  assert.ok(!(S.validateCommands(w, "a", { groups: [] }, { assess: false }).warnings || [])
    .some(w => w.code === "CAPTURE_MODULE_TASK_REQUIRED"));
  const command = { groups: [{ shipIds: [shipId], moduleMissions: { [moduleIds[1]]: null } }] };
  assert.ok(S.validateCommands(w, "a", command, { assess: false }).warnings
    .some(w => w.code === "CAPTURE_MODULE_TASK_REQUIRED"));
  S.applyCommands(w, "a", command, { assess: false });
  alignCapture(w, ship, other); S.capture(w, 0);
  w.time += 120; alignCapture(w, ship, other); S.capture(w, 120);
  assert.equal(slot(w, moduleIds[1]).captureState, undefined);
  assert.equal(w.sites[other]?.excavation ?? 0, 0);
  assert.equal(w.sites[bodyId].excavation, 3600);
});
async function advanceTo(w, time, partition = 30) {
  while (w.time < time - 1e-8) {
    const before = w.time;
    assert.equal(w.mode, "tactical");
    await B.advance(w, S, Math.min(partition, time - w.time));
    assert.ok(w.time > before);
  }
}
function physicalWorld(w) {
  const copy = S.clone(w);
  for (const key of ["engagement", "turn", "lastAdvance"]) delete copy[key];
  // Order receipt epochs count API boundaries, not physical progression.
  for (const body of copy.tacticalFrame.bodies) delete body.orderEpoch;
  return copy;
}

test("a local tactical encounter cannot accelerate a distant worker's shared excavation clock", async () => {
  const { w, bodyId, moduleIds, origin } = await fixture();
  assert.ok(w.engagement.config.bodies.every(b => b.modules.every(m => !Object.hasOwn(m, "captureState"))));
  for (let i = 0; i < 60; i++) {
    const time = w.time, work = w.sites[bodyId].excavation;
    await B.advance(w, S, .5);
    assert.equal(w.sites[bodyId].excavation - work, w.time - time);
  }
  assert.equal(w.sites[bodyId].excavation, 30, "sixty half-second frames perform 30 seconds, not 915");
  for (const id of moduleIds) {
    const state = slot(w, id).captureState;
    assert.equal(state.extraction.lastAt, w.time);
    assert.equal(state.extraction.excavation, 30);
    assert.equal(state.extraction.coupling, 0);
    assert.equal(state.flight.startedAt, origin, "capture epochs stay in absolute system time");
  }
});

test("capture state first created inside a tactical frame persists into subsequent frames", async () => {
  const { w, bodyId, moduleIds, origin } = await fixture({ prime: false, groupFlight: true });
  await advanceTo(w, origin + 10);
  assert.equal(w.sites[bodyId].excavation, 9.5);
  assert.equal(slot(w, moduleIds[0]).captureState.extraction.lastAt, w.time);
  assert.equal(w.ships[0].extraction.excavation, 9.5);
});

test("final coupling accumulates physical time continuously and resumes exactly from a native save", async () => {
  const { w, bodyId, moduleIds, origin } = await fixture({ excavation: S.RULES.excavationDwell - 5 });
  await advanceTo(w, origin + 10);
  for (const id of moduleIds) assert.equal(slot(w, id).captureState.extraction.coupling, 5);
  const restored = await restoreBoundary(w);
  await advanceTo(w, origin + 30);
  await advanceTo(restored, origin + 30);
  assert.equal(hash(restored), hash(w));
  assert.equal(w.sites[bodyId].excavation, S.RULES.excavationDwell);
  for (const id of moduleIds) assert.equal(slot(w, id).captureState.extraction.coupling, 25);
  assert.equal(w.relics[0].kind, "body", "thirty seconds cannot finish the final coupling dwell");
});

test("partitioned and uninterrupted tactical work have identical physical state and replay continuation", async () => {
  const { w, bodyId, origin } = await fixture({ fixedSensors: true });
  const partitioned = await restoreBoundary(w);
  await advanceTo(w, origin + 30);
  await advanceTo(partitioned, origin + 30, 2.5);
  assert.equal(w.sites[bodyId].excavation, 30);
  assert.deepEqual(physicalWorld(partitioned), physicalWorld(w));
  for (const source of [w, partitioned]) {
    const restored = await restoreBoundary(source);
    await advanceTo(source, origin + 31);
    await advanceTo(restored, origin + 31);
    assert.equal(hash(restored), hash(source));
  }
});

test("working capture modules retain identity and independent physical resources through tactical split/transfer/replay", async () => {
  const { w, bodyId, moduleIds, origin } = await fixture();
  const ship = w.ships[0], gun = ship.inventory.find(m => m.type === "laser");
  gun.nextFire = origin + 100;
  slot(w, moduleIds[0]).hp = 4;
  // Reconcile these fixture resource changes through the ordinary topology bridge.
  const child = S.Topology.split(w, ship, [moduleIds[0], gun.id], "a-worker");
  await advanceTo(w, origin + 5);
  assert.equal(slot(w, moduleIds[0]).captureState.extraction.excavation, 5);
  assert.equal(child.flight.mode, "coast");
  const state = S.clone(slot(w, moduleIds[0]).captureState);
  S.Topology.merge(w, child, ship);
  assert.deepEqual(slot(w, moduleIds[0]).captureState, state);
  const restored = await restoreBoundary(w);
  await advanceTo(w, origin + 10);
  await advanceTo(restored, origin + 10);
  assert.equal(hash(restored), hash(w));
  assert.equal(w.sites[bodyId].excavation, 10, "joining two workers does not multiply shared work");
  assert.equal(slot(w, moduleIds[0]).hp, 4);
  assert.equal(slot(w, gun.id).nextFire, origin + 100);
  assert.equal(slot(w, gun.id).mission.enabled, false);
  assert.equal(slot(w, gun.id).laserCharge, undefined);
  assert.deepEqual(ship.inventory.filter(m => m.type === "capture").map(m => m.id).sort(), moduleIds.sort());
  assert.ok(w.engagement.config.bodies.every(b => b.modules.every(m => !Object.hasOwn(m, "captureState"))));
});

test("explicit mission cancellation cannot resurrect stale runner capture state after transfer or reconstruction", async () => {
  const { w, bodyId, moduleIds, origin } = await fixture({ local: true });
  await advanceTo(w, origin + 5);
  const ship = w.ships[0];
  S.applyCommands(w, "a", { duration: 60, groups: [{ shipIds: [ship.id],
    moduleMissions: Object.fromEntries(moduleIds.map(id => [id, null])) }] });
  await advanceTo(w, origin + 7);
  assert.equal(w.sites[bodyId].excavation, 5);
  for (const id of moduleIds) assert.equal(slot(w, id).captureState, undefined);
  const child = S.Topology.split(w, ship, [moduleIds[0]], "a-cancelled");
  const restored = await restoreBoundary(w);
  await advanceTo(w, origin + 10);
  await advanceTo(restored, origin + 10);
  assert.equal(hash(restored), hash(w));
  assert.equal(w.sites[bodyId].excavation, 5);
  for (const id of moduleIds) assert.equal(slot(w, id).captureState, undefined);
  S.Topology.merge(w, child, ship);
  await advanceTo(w, origin + 12);
  assert.equal(w.sites[bodyId].excavation, 5);
  for (const id of moduleIds) assert.equal(slot(w, id).captureState, undefined);
});

test("a replacement group flight clears its module capture mission without losing prior site work", async () => {
  const { w, bodyId, moduleIds, origin } = await fixture({ groupFlight: true, local: true });
  await advanceTo(w, origin + 5);
  S.applyCommands(w, "a", { duration: 60, groups: [{ shipIds: [w.ships[0].id], flight: { mode: "coast" } }] });
  const restored = await restoreBoundary(w);
  await advanceTo(w, origin + 10);
  await advanceTo(restored, origin + 10);
  assert.equal(hash(restored), hash(w));
  assert.equal(w.sites[bodyId].excavation, 5);
  assert.equal(slot(w, moduleIds[0]).captureState, undefined);
});

test("retasking one capture module resets only its coupling clock and replays the replacement mission", async () => {
  const { w, bodyId, moduleIds, origin } = await fixture({ excavation: S.RULES.excavationDwell, local: true });
  await advanceTo(w, origin + 5);
  const assign = mission => S.applyCommands(w, "a", { duration: 60, groups: [{ shipIds: [w.ships[0].id],
    moduleMissions: { [moduleIds[0]]: mission } }] });
  assign({ mode: "capture", bodyId });
  assert.equal(slot(w, moduleIds[0]).captureState.flight.startedAt, origin, "an identical resend keeps progress");
  assign(null);
  assign({ mode: "capture", bodyId });
  const restored = await restoreBoundary(w);
  await advanceTo(w, origin + 8);
  await advanceTo(restored, origin + 8);
  assert.equal(hash(restored), hash(w));
  assert.equal(slot(w, moduleIds[0]).captureState.flight.startedAt, origin + 5);
  assert.equal(slot(w, moduleIds[0]).captureState.extraction.coupling, 2.5);
  assert.equal(slot(w, moduleIds[1]).captureState.extraction.coupling, 8);
});
