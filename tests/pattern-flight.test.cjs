"use strict";
const test = require("node:test"), assert = require("node:assert/strict");
const fs = require("node:fs/promises"), path = require("node:path");
const S = require("../system-model.js"), Bind = require("../pattern-bind.js");
const Flight = require("../pattern-flight.js"), Battle = require("../system-battle.js");
const Instances = require("../pattern-instance.js");
const { writeSave, encodeSave, restoreSave } = require("../boundary-store.cjs");
const { lower } = require("../pattern-compile.cjs"), F = require("./fixtures/pattern-sortie.cjs");
const shape = { assess: false, diagnostics: false, combatWarnings: false };
const close = (actual, expected, tolerance = 1e-8) => assert.ok(Math.abs(actual - expected) <= tolerance, `${actual} != ${expected}`);

function sortie({ timeout = 1200, queue = true } = {}) {
  const w = F.world(), lead = w.ships[0], bundle = F.bundle();
  bundle.nodes[0].recall = { beforeLeadFlight: "recall", timeoutSeconds: timeout };
  if (queue) S.applyCommands(w, "a", { groups: [{ shipIds: [lead.id], flight: { mode: "sequence", legs: [
    { mode: "coast", duration: 5 }, { mode: "burn", heading: 0, power: .5, duration: 20 },
    { mode: "coast", duration: 60 },
  ] } }] }, shape);
  const previous = lead.flight, revision = lead.flightRevision;
  const draft = F.standing(w, "a"), plan = F.sortie(w, 28, draft, lower(bundle));
  S.applyCommands(w, "a", Bind.expand(draft, plan, w), shape);
  assert.equal(lead.flight, previous, "detach must not replace the standing flight");
  assert.equal(lead.flightRevision, revision);
  const id = w.patterns.instances[0].id, children = plan.slots.map(slot => w.ships.find(s => s.id === slot.childId));
  const command = action => ({ ...F.standing(w, "a", 60), patternRecalls: [{ instanceId: id, action }] });
  return { w, lead, children, command };
}
const settle = (w, epoch) => {
  while (w.time < epoch - 1e-8) {
    const dt = S.scoringStep(w, Math.min(.25, epoch - w.time));
    S.afterStep(w, dt);
  }
};
const released = w => w.events.filter(e => e.type === "pattern-departure-released");

test("rotating station has angular velocity, ignores radio delay, and latches discontinuities until review", () => {
  const child = { x: 0, y: 0, vx: 0, vy: 0, layer: 0, alive: true, flightRevision: 1,
    patternSlot: { outwardHeading: 0, revision: 1 }, flight: { mode: "station", shipId: "lead",
      positionTolerance: .1, velocityTolerance: .1 } };
  const parent = { x: 10, y: 0, vx: 0, vy: 2, layer: 0, alive: true, layerSegment: 0 };
  const out = {}, pose = {}, center = (_, id, t, p) => Object.assign(p, { x: 0, y: 0, vx: 0, vy: 0 });
  let state = Flight.station({ kind: "bodyNormal", bodyId: "public", timeout: 10 },
    { forwardKm: 3, lateralKm: 4, flightRevision: 1 }, child.flight, 0, 0);
  assert.equal(S.navigationUsesContacts(child.flight), false);
  assert.equal(Flight.targetInto(state, child, parent, [], 0, 0, center, out, pose), out);
  close(out.x, 13); close(out.y, 4); close(out.vx, -.8); close(out.vy, 2.6);
  parent.layerSegment = 1;
  Flight.sample(state, child, parent, [], 1, center, out, pose, false);
  parent.layerSegment = 2;
  Flight.sample(state, child, parent, [], 2, center, out, pose, false);
  assert.equal(state.failure, "frame-unavailable");
  assert.equal(Flight.targetInto(state, child, parent, [], 2, 0, center, out, pose), null);
  Flight.sample(state, child, parent, [], 2, center, out, pose, true);
  assert.equal(state.failure, undefined);
  close(state.rate, .2);
  state = Flight.station({ kind: "leadVelocity", timeout: 30 },
    { forwardKm: 3, lateralKm: 0, flightRevision: 1 }, child.flight, 0, 0);
  parent.vx = 2; parent.vy = 0;
  Flight.sample(state, child, parent, [], 0, center, out, pose, false);
  parent.vx = 0; parent.vy = 2;
  Flight.sample(state, child, parent, [], 1, center, out, pose, false);
  close(out.x, 10); close(out.y, 3); close(out.vx, -Math.PI * 1.5); close(out.vy, 2);
  parent.vy = 0;
  Flight.sample(state, child, parent, [], 2, center, out, pose, false);
  assert.equal(state.status, "waiting-for-navigation");
  close(out.y, 3); close(out.vx, 0);
  Flight.sample(state, child, parent, [], 4, center, out, pose, false);
  assert.equal(state.failure, "frame-unavailable");
});

test("awaiting recall never starts the sealed burn; the last exact merge releases once", () => {
  const { w, lead, children, command } = sortie();
  assert.equal(lead.patternDeparture.status, "awaiting-recall");
  assert.equal(S.navigation(lead, lead.flight, w.bodies, 30).x, 0);
  children.at(-1).x += 2;
  S.applyCommands(w, "a", command("recall"), shape);
  settle(w, 10);
  assert.equal(w.events.filter(e => e.type === "groups-merged").length, 3);
  assert.equal(released(w).length, 0);
  assert.equal(S.navigation(lead, lead.flight, w.bodies, w.time).x, 0);
  children.at(-1).x = lead.x;
  settle(w, 20);
  assert.equal(released(w).length, 1);
  assert.equal(released(w)[0].time, 20);
  assert.equal(lead.flightProgress.startedAt, 20);
  assert.ok(S.navigation(lead, lead.flight, w.bodies, w.time).x > 0);
  assert.equal(S.observe(w, "a").own.find(s => s.id === lead.id).departureGate.status, "released");
  assert.ok(S.observe(w, "b").own.every(s => !s.departureGate));
  settle(w, 25);
  assert.equal(released(w).length, 1);
});

test("nested recall docks leaves first and an addressed acknowledgement never restarts coupling", () => {
  const { w, lead, children: [parent, leaf], command } = sortie();
  const instance = w.patterns.instances[0], slot = instance.slots.find(s => s.shipId === leaf.id);
  slot.parentId = parent.id;
  lead.patternDeparture.goalSet.find(s => s.shipId === leaf.id).parentId = parent.id;
  const reply = () => S.acceptPatternRecall(w, { instance, slot, ship: leaf, at: w.time });
  assert.equal(reply(), false, "an unstaged recall cannot move a child");
  S.applyCommands(w, "a", command("recall"), shape);
  assert.equal(parent.docking, undefined);
  assert.equal(leaf.docking.targetId, parent.id);
  settle(w, 5);
  assert.equal(reply(), true);
  assert.equal(leaf.docking.dwell, 5);
  settle(w, 10);
  assert.equal(parent.docking.targetId, lead.id);
  assert.equal(parent.docking.dwell, 0);
  assert.equal(released(w).length, 0);
  settle(w, 20);
  assert.deepEqual(w.events.filter(e => e.type === "groups-merged" && [leaf.id, parent.id].includes(e.shipId))
    .map(e => [e.shipId, e.targetId, e.time]), [[leaf.id, parent.id, 10], [parent.id, lead.id, 20]]);
  assert.equal(released(w)[0].time, 20);
});

test("a sealed addressed recall admits only its named hull, not the whole departure gate", () => {
  const { w, lead, children: [ship] } = sortie();
  const instance = w.patterns.instances[0], slot = instance.slots.find(s => s.shipId === ship.id);
  assert.equal(S.acceptPatternRecall(w, { instance, slot, ship, at: w.time, intent: { commanderStaged: true } }), true);
  assert.equal(ship.docking.targetId, lead.id);
  settle(w, 10);
  assert.equal(lead.patternDeparture.status, "awaiting-recall");
  assert.equal(Flight.remaining(lead.patternDeparture).length, 3);
  assert.equal(released(w).length, 0);
});

test("timeout, new orders, destroyed hulls and cancel-dock cannot masquerade as a physical merge", () => {
  for (const reason of ["timeout", "cancel", "retask", "destroyed", "destroyed-lead", "release"]) {
    const { w, lead, children, command } = sortie({ timeout: 5 });
    S.applyCommands(w, "a", command("recall"), shape);
    if (reason === "destroyed") children[0].alive = false;
    if (reason === "destroyed-lead") {
      settle(w, 4.75);
      lead.alive = false;
      for (const m of lead.inventory) m.hp = 0;
    }
    if (reason === "cancel") S.applyCommands(w, "a", { ...F.standing(w, "a"),
      reconfigure: [{ kind: "cancel-dock", shipId: children[0].id }] }, shape);
    if (reason === "retask") {
      const { id } = children[0], orders = F.standing(w, "a");
      orders.continue = orders.continue.filter(shipId => shipId !== id);
      orders.groups = [{ shipIds: [id], flight: { mode: "coast" } }];
      S.applyCommands(w, "a", orders, shape);
      assert.equal(children[0].docking, undefined);
    }
    if (reason === "release") S.applyCommands(w, "a", command("release"), shape);
    settle(w, 5);
    assert.equal(released(w).length, 0);
    if (reason === "release") {
      assert.equal(lead.patternDeparture.status, "released");
      assert.ok(children.every(child => !child.docking));
      assert.ok(S.navigation(lead, lead.flight, w.bodies, w.time).x > 0);
    } else {
      const code = { timeout: "PATTERN_RECALL_TIMEOUT", cancel: "PATTERN_RECALL_INTERRUPTED", retask: "PATTERN_RECALL_INTERRUPTED",
        destroyed: "PATTERN_RECALL_MEMBER_LOST", "destroyed-lead": "PATTERN_RECALL_LEAD_LOST" }[reason];
      assert.equal(lead.patternDeparture.failure.code, code);
      assert.ok(lead.patternDeparture.failure.remaining.some(s => s.shipId === children[0].id));
      assert.equal(S.navigation(lead, lead.flight, w.bodies, w.time).x, 0);
    }
  }
});

test("a replacement lead route stages recall without installing a burn or touching the hold", () => {
  const { w, lead, children } = sortie({ queue: false });
  const order = lead.flight, command = F.standing(w, "a");
  command.continue = command.continue.filter(id => id !== lead.id);
  command.groups = [{ shipIds: [lead.id], flight: { mode: "burn", heading: 0, power: .25, duration: 40 } }];
  S.applyCommands(w, "a", command, shape);
  assert.equal(lead.flight, order);
  assert.ok(children.every(child => child.docking?.targetId === lead.id));
  assert.equal(S.navigation(lead, lead.flight, w.bodies, 5).x, 0);
  settle(w, 10);
  assert.equal(lead.flight.startedAt, 10);
  assert.equal(lead.flight.duration, 40);
  assert.ok(S.navigation(lead, lead.flight, w.bodies, 10).x > 0);
});

test("the same seal can release a pattern and start independent lead and slot routes", () => {
  const { w, lead, children, command } = sortie({ queue: false });
  // Layer 0 edits require an actual clearance forecast during validation.
  for (const ship of [lead, ...children]) Object.assign(ship, { layer: 0, x: ship.x + 1e6 });
  const release = command("release"), assigned = [lead, ...children];
  release.groups = assigned.map((ship, i) => ({ shipIds: [ship.id],
    flight: { mode: "burn", heading: i, power: .1, duration: 10 } }));
  release.continue = release.continue.filter(id => !assigned.some(ship => ship.id === id));
  const { patternRecalls, ...withoutRelease } = release;
  assert.throws(() => S.validateCommands(w, "a", withoutRelease), e =>
    e.issues.some(issue => issue.code === "PATTERN_RECALL_CONFLICT"));
  assert.equal(S.validateCommands(w, "a", release).valid, true);
  assert.equal(w.patterns.instances[0].recall.beforeLeadFlight, "recall", "validation never releases live slots");
  assert.equal(S.preview(w, "a", release, { horizon: 10 }).patternRecalls[0].action, "release");
  S.applyCommands(w, "a", release);
  for (const [i, ship] of assigned.entries()) {
    assert.equal(ship.flight.mode, "burn");
    assert.equal(ship.flight.heading, i);
    assert.equal(ship.docking, undefined);
  }
  assert.ok(children.every(child => child.patternSlot.station.status === "independent"));
  assert.equal(lead.patternDeparture, undefined);
});

test("at the inclusive merge deadline the gate checks recombined propulsion and cargo", () => {
  for (const failure of [null, "NO_PROPULSION", "CAPTURE_CAPACITY_OCCUPIED"]) {
    const { w, lead, children, command } = sortie({ timeout: 10, queue: failure !== "CAPTURE_CAPACITY_OCCUPIED" });
    const recall = command("recall");
    if (failure === "CAPTURE_CAPACITY_OCCUPIED") {
      lead.layer = 0;
      for (const child of children) child.layer = 0;
      recall.continue = recall.continue.filter(id => id !== lead.id);
      recall.groups = [{ shipIds: [lead.id], flight: { mode: "capture", bodyId: w.relics[0].bodyId } }];
    }
    S.applyCommands(w, "a", recall, shape);
    if (failure === "NO_PROPULSION")
      for (const ship of [lead, ...children]) for (const m of ship.inventory) if (m.type === "drive") m.hp = 0;
    if (failure === "CAPTURE_CAPACITY_OCCUPIED")
      Object.assign(w.relics[0], { kind: "carried", moduleId: lead.inventory.find(m => m.type === "capture").id, carrierId: lead.id });
    settle(w, 10);
    assert.equal(w.events.filter(e => e.type === "groups-merged").length, 4);
    assert.equal(released(w).length, failure ? 0 : 1);
    if (failure) {
      assert.equal(lead.patternDeparture.failure.code, "PATTERN_DEPARTURE_INELIGIBLE");
      assert.equal(lead.patternDeparture.failure.eligibility, failure);
    }
  }
});

test("forecast and tactical runtime use the same release epoch through durable coupling and release checkpoints", async t => {
  const { w, lead, command } = sortie();
  const directory = path.join(".test-work", "pattern-flight", crypto.randomUUID());
  await fs.mkdir(directory, { recursive: true, mode: 0o700 });
  t.after(() => fs.rm(directory, { recursive: true, force: true }));
  const enemy = w.ships.find(s => s.side === "b");
  Object.assign(enemy, { x: lead.x + 3000, y: lead.y, vx: lead.vx, vy: lead.vy });
  await Battle.enter(w, S, [[lead.id, enemy.id]]);
  const recall = command("recall");
  const preview = S.preview(w, "a", recall, { horizon: 15, mandatorySafety: false });
  const view = preview.paths.find(p => p.id === lead.id).departureGate;
  assert.equal(view.releasedAt, 10);
  S.applyCommands(w, "a", recall, shape);
  const resume = async at => {
    await Battle.advance(w, S, at - w.time);
    const boundary = await Battle.checkpoint(w, S);
    const ref = await writeSave(directory, encodeSave({ world: Battle.saveView(w, boundary), native: boundary }, at), at);
    const { world: next, native } = await restoreSave(directory, ref);
    Instances.restore(next);
    await Battle.restoreRuntime(next, S, native);
    return next;
  };
  try {
    const mid = await resume(5);
    try {
      assert.ok(mid.ships.some(s => s.docking?.dwell === 5));
      await Battle.advance(mid, S, 5);
      assert.equal(released(mid).length, 1);
      assert.equal(released(mid)[0].time, view.releasedAt);
    } finally { Battle.discard(mid); }
    const boundary = await resume(10);
    try {
      assert.equal(boundary.ships[0].flightProgress.startedAt, view.releasedAt);
      await Battle.advance(boundary, S, 2);
      assert.equal(released(boundary).length, 1);
      assert.ok(boundary.ships[0].vx > 0);
    } finally { Battle.discard(boundary); }
  } finally { Battle.discard(w); }
});

test("the requested numerical slot forecast follows the turning lead and stops at the approach deadline", async () => {
  const w = F.world(), lead = w.ships[0], enemy = w.ships.find(s => s.side === "b");
  lead.vx = 10;
  Object.assign(enemy, { x: lead.x + 3000, y: lead.y, vx: lead.vx, vy: lead.vy });
  w.history = {}; w.moduleHistory = {}; S.remember(w);
  const bundle = F.bundle();
  bundle.nodes[0].formations[0].frame = { kind: "leadVelocity" };
  bundle.nodes[0].formations[0].approach.timeoutSeconds = 10;
  await Battle.enter(w, S, [[lead.id, enemy.id]]);
  try {
    const draft = F.standing(w, "a");
    draft.continue = draft.continue.filter(id => id !== lead.id);
    draft.groups = [{ shipIds: [lead.id], flight: { mode: "burn", heading: Math.PI / 2, power: .5, duration: 20 } }];
    const plan = F.sortie(w, 28, draft, lower(bundle));
    const orders = Bind.expand(draft, plan, w), id = plan.slots[0].childId;
    const forecast = await S.previewPatternSlot(w, "a", orders, id, 15, plan.slots.slice(1).map(s => s.childId));
    assert.equal(forecast.path.patternStation.failure, "timed-out");
    S.applyCommands(w, "a", orders, shape);
    await Battle.advance(w, S, 15);
    const child = w.ships.find(s => s.id === id), predicted = forecast.path.points.at(-1);
    assert.equal(child.flightProgress.failure.code, "PATTERN_STATION_TIMEOUT");
    assert.equal(child.flightProgress.failure.time, 10);
    assert.notEqual(child.patternSlot.outwardHeading, plan.slots[0].outwardHeading);
    close(child.x, predicted.x, .1); close(child.y, predicted.y, .1);
    close(child.vx, predicted.vx, .02); close(child.vy, predicted.vy, .02);
  } finally { Battle.discard(w); }
});
