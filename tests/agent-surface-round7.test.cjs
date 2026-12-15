"use strict";
const test = require("node:test"), assert = require("node:assert/strict");
const S = require("../system-model.js"), P = require("../play-state.js"), Commands = require("../play-commands.js");
const { SnapshotHistory } = require("../agent-snapshots.cjs");

const hull = (id, patch = {}) => ({ id, alive: true, layer: 2, x: 0, y: 0,
  flight: { mode: "coast" }, inventory: [{ id: `${id}:drive`, type: "drive", hp: 10 }], ...patch });
const later = (turn, own, contacts = []) => P.commander({ phase: "planning", side: "a", turn, time: turn * 600,
  own, contacts, ...(turn ? { turnReport: { startTime: (turn - 1) * 600, endTime: turn * 600 } } : {}) });
const warnings = b => [b.decisionBrief.mustSee, ...b.decisionBrief.exceptions].filter(Boolean).map(w => w.code);

test("planning echoes current notices but coalesces them across boundaries and re-arms a worsening reserve set", async () => {
  const history = new SnapshotHistory({ scope: { side: "a" }, evolve: P.updatePlanningMemory });
  const publish = view => history.publish(P.semanticSnapshot(view), context => P.decisionTurnBrief(view, context));
  const warning = "LAYER2_PURPOSE_REVIEW", a = hull("a-1"), b = hull("a-2");
  assert.ok(warnings(await publish(later(0, [a]))).includes(warning));
  assert.ok(warnings(await publish(later(0, [a]))).includes(warning), "duplicate reads neither clear nor rotate the same boundary");
  assert.ok(!warnings(await publish(later(1, [a]))).includes(warning));
  assert.ok(warnings(await publish(later(2, [a, b]))).includes(warning), "additional idle hull");
  const tasked = [a, b].map(s => ({ ...s, flight: { mode: "burn", duration: 600, startedAt: 1800 } }));
  assert.ok(!warnings(await publish(later(3, tasked))).includes(warning));
  assert.ok(warnings(await publish(later(4, [a, b]))).includes(warning), "resolved condition re-arms");
});

test("material review distinguishes last-route failure and worsening delivered danger from persistence", () => {
  const route = hull("a-1", { layer: 0, flight: { mode: "sequence", legs: [{ mode: "capture", bodyId: "planet-1" }] },
    inventory: [{ id: "c", type: "capture", hp: 1, cargo: false }] });
  const track = { id: "local", ownerId: "a-1", kind: "track", layer: 0, y: 0, vx: 0, vy: 0 };
  const o = (turn, x, ship = route) => later(turn, [ship], [{ ...track, x,
    epoch: turn * 600, measurementEpoch: turn * 600, deliveredAt: turn * 600 }]);
  const before = P.semanticSnapshot(o(1, 1500)), closer = o(2, 200);
  const warning = P.decisionTurnBrief(closer, { baseline: before }).decisionBrief.mustSee;
  assert.equal(warning.code, "MATERIAL_CHANGE_REVIEW");
  assert.deepEqual(warning.changes.map(row => row.change), ["threat worsened"]);
  const failed = o(3, 200, { ...route, flightProgress: { status: "failed", failure: { time: 1600 } } });
  const loss = P.materialReview(failed, { baseline: P.semanticSnapshot(closer) });
  assert.deepEqual(loss.changes, [{ change: "last objective route lost" }]);
  assert.equal(P.materialReview(o(3, 200), { baseline: P.semanticSnapshot(closer) }), null);
});

test("invalidation ends a hull or module capture route but does not erase another site's task", () => {
  const flight = { mode: "capture", bodyId: "planet-1" }, invalid = { bodyId: flight.bodyId, status: "invalidated", invalidatedAt: 900 };
  const slot = { id: "c", type: "capture", hp: 1, cargo: false }, route = hull("a-1", { layer: 0, flight, inventory: [slot] });
  const expectLoss = (before, after) => assert.deepEqual(P.materialReview(later(2, [after]), {
    baseline: P.semanticSnapshot(later(1, [before])) })?.changes, [{ change: "last objective route lost" }]);
  expectLoss(route, { ...route, captureTarget: invalid });
  const state = { flight, binding: "explicit:c:1", originId: route.id };
  const onModule = { ...route, flight: { mode: "coast" }, inventory: [{ ...slot, captureState: state }] };
  const ended = { ...onModule, inventory: [{ ...slot, captureState: { ...state, captureTarget: invalid } }] };
  expectLoss(onModule, ended);
  assert.equal(P.materialReview(later(2, [{ ...ended, inventory: [...ended.inventory,
    { ...slot, id: "c2", captureState: { flight: { ...flight, bodyId: "planet-2" } } }] }]),
  { baseline: P.semanticSnapshot(later(1, [onModule])) }), null);
});

test("pickup hands off the objective route to the current outward burn and completed outward coast", () => {
  const slot = { id: "capture", type: "capture", hp: 10, cargo: false };
  const carrier = hull("a-1", { layer: 0, x: 3950000, vx: 100, vy: 0,
    flight: { mode: "sequence", legs: [{ mode: "capture", bodyId: "site" },
      { mode: "burn", duration: 600, power: 1, heading: 0 }, { mode: "coast" }] },
    inventory: [slot, { id: "drive", type: "drive", hp: 10 }] });
  const burning = { ...carrier, inventory: [{ ...slot, cargo: true }, carrier.inventory[1]],
    flightProgress: { index: 1, status: "running", startedAt: 1100 } };
  const before = P.semanticSnapshot(later(1, [carrier])), depart = later(2, [burning]);
  assert.equal(P.materialReview(depart, { baseline: before }), null);
  const coasting = { ...burning, flightProgress: { index: 2, status: "complete", startedAt: 1700 } };
  assert.equal(P.materialReview(later(3, [coasting]), { baseline: P.semanticSnapshot(depart) }), null);
  const stalled = later(3, [{ ...coasting, vx: 0 }]);
  assert.deepEqual(P.materialReview(stalled, { baseline: P.semanticSnapshot(depart) })?.changes,
    [{ change: "last objective route lost" }]);
  const path = { id: carrier.id, points: [{ time: 1200, x: 3950000, y: 0, layer: 0, legIndex: 1, mode: "burn" }],
    extraction: { time: 1580 } };
  const coordination = P.coordinationSummary(depart, { paths: [path], end: 1800 });
  const [route] = P.previewSummary({ previewId: "departure", forecast: { coordinationSummary: coordination } }).decisionRoutes;
  assert.deepEqual(route.activeLeg, { legIndex: 1, mode: "burn", loaded: true });
  assert.equal(route.goal, "burn");
  assert.equal(route.departure.boundaryCrossingAt, 1580);
  assert.deepEqual(route.completedCaptureLegs, [{ legIndex: 0, targetId: "site" }]);
  const inspected = P.hullDecisionReport(depart, burning, {}, {}, path, coordination.rows[0]);
  assert.equal(inspected.target.requestedId, null);
  assert.equal(inspected.flightClock.forecastGoalAt, 1580);
});

test("reflex gaps are announced once until the set of unprepared hulls changes", async () => {
  const history = new SnapshotHistory({ scope: { side: "a" }, evolve: P.updatePlanningMemory });
  const publish = view => history.publish(P.semanticSnapshot(view), context => P.decisionTurnBrief(view, context));
  const a = hull("a-1"), b = hull("a-2", { inventory: [{ id: "shield", type: "shield", hp: 10 }] });
  const groups = brief => [brief.decisionBrief.mustSee, ...brief.decisionBrief.exceptions]
    .filter(w => w?.code === "NO_PREPARED_REFLEXES").flatMap(w => w.shipIds).sort();
  assert.deepEqual(groups(await publish(later(0, [a, b]))), [a.id, b.id]);
  assert.deepEqual(groups(await publish(later(1, [a, b]))), []);
  const covered = { ...a, captain: { program: { responses: [{ id: "watch" }] } } };
  assert.deepEqual(groups(await publish(later(2, [covered, b]))), [b.id]);
  assert.deepEqual(groups(await publish(later(3, [a, b]))), [a.id, b.id]);
});

test("first received fire is material even while a possible payload already threatens the same hull", () => {
  const ship = hull("a-1"), observation = (turn, shot) => {
    const time = turn * 600;
    return later(turn, [{ ...ship, incomingBeams: shot ? { groups: [{ lastAt: time - 1 }] } : null }],
      [{ id: "payload", kind: "track", ownerId: ship.id, layer: 2, x: 1000, y: 0, vx: -20, vy: 0,
        positionSigma: 1, velocitySigma: .1, epoch: time, measurementEpoch: time, deliveredAt: time,
        bands: { warhead: { state: "present", epoch: time, confidence: .9 } } }]);
  };
  const prior = observation(1, false), fire = observation(2, true);
  assert.equal(P.payloadHypotheses(prior)[0].exposed[0].shipId, ship.id);
  const change = P.materialReview(fire, { baseline: P.semanticSnapshot(prior) }).changes[0];
  assert.equal(change.threats[0].kind, "received fire");
  assert.equal(P.materialReview(observation(3, true), { baseline: P.semanticSnapshot(fire) }), null);
});

test("empty escape is not an objective route and a boundary-coincident failure is consumed once", () => {
  const failure = { index: 0, status: "failed", failure: { time: 1200 } };
  const slot = { id: "capture", type: "capture", hp: 10, cargo: false };
  const drive = { id: "drive", type: "drive", hp: 10 };
  const empty = hull("a-1", { layer: 0, inventory: [drive, slot], flight: { mode: "sequence", legs: [{ mode: "escape" }] } });
  assert.equal(P.materialReview(later(2, [{ ...empty, flightProgress: failure }]), {
    baseline: P.semanticSnapshot(later(1, [empty])) }), null);
  const carrier = { ...empty, inventory: [drive, { ...slot, cargo: true }] };
  const failed = { ...carrier, flightProgress: failure }, first = later(2, [failed]);
  const review = P.materialReview(first, { baseline: P.semanticSnapshot(later(1, [carrier])) });
  assert.deepEqual(review.changes, [{ change: "last objective route lost" }]);
  assert.equal(P.materialReview(later(3, [failed]), { baseline: P.semanticSnapshot(first) }), null);
});

test("swapping idle hulls re-arms the warning even when the count is unchanged", async () => {
  const history = new SnapshotHistory({ scope: { side: "a" }, evolve: P.updatePlanningMemory });
  const publish = view => history.publish(P.semanticSnapshot(view), context => P.decisionTurnBrief(view, context));
  const tasked = id => hull(id, { flight: { mode: "orbit", bodyId: "planet-1" } });
  const warning = "OWN_HULLS_WITHOUT_TASK";
  assert.ok(warnings(await publish(later(0, [hull("a-1"), tasked("a-2")]))).includes(warning));
  assert.ok(!warnings(await publish(later(1, [hull("a-1"), tasked("a-2")]))).includes(warning));
  assert.ok(warnings(await publish(later(2, [tasked("a-1"), hull("a-2")]))).includes(warning));
});

test("deep capture suggests an actual draft patch and timeout names the measurable shortfall", () => {
  const w = S.create(1573, 125);
  for (const side of ["a", "b"]) S.deploy(w, side, S.initialPlan(side, w.entryBearings[side], w.arrival, w));
  const [ship, ...rest] = w.ships.filter(s => s.side === "a"), bodyId = w.bodies[1].id;
  w.intel.a.bodyEvidence = { [bodyId]: { bodyId, status: "surveyed", epoch: 0 } };
  const command = flight => ({ duration: 600, groups: [{ shipIds: [ship.id], flight }], continue: rest.map(s => s.id) });
  assert.throws(() => S.validateSubmission(w, "a", command({ mode: "capture", bodyId })), error => {
    const [issue] = error.issues;
    assert.equal(issue.code, "BODY_LAYER");
    const { tool, ...edit } = issue.correctiveCall;
    assert.equal(tool, "draft_edit");
    const observation = S.observe(w, "a");
    const patched = Commands.compose({ phase: "orders", command: command({ mode: "coast" }) }, edit, observation);
    const { legs } = patched.command.groups[0].flight;
    assert.deepEqual(legs.slice(0, 2).map(leg => [leg.mode, leg.toLayer]), [["translate", 1], ["translate", 0]]);
    assert.ok(legs.some(leg => leg.mode === "capture" && leg.bodyId === bodyId));
    return true;
  });
  const flight = { mode: "sequence", legs: [{ mode: "waypoint", point: { x: ship.x + 1000, y: ship.y + 1000, vx: 0, vy: 0 },
    layer: 2, timeout: 1 }] };
  assert.throws(() => S.validateSubmission(w, "a", command(flight)), error => {
    const [issue] = error.issues;
    assert.equal(issue.code, "PREDICTED_GOAL_TIMEOUT");
    assert.equal(issue.shipId, ship.id);
    assert.equal(issue.legIndex, 0);
    assert.match(issue.condition, /position and velocity/);
    assert.ok(issue.gap.remaining > 0);
    assert.match(issue.recovery, /revalidate/);
    return true;
  });
});

test("deep capture without a delivered site or a live capture slot proposes staging only", () => {
  const w = S.create(1573, 125);
  for (const side of ["a", "b"]) S.deploy(w, side, S.initialPlan(side, w.entryBearings[side], w.arrival, w));
  const known = w.bodies[1].id, unknown = w.bodies.find(b => b.parentId && b.id !== known).id;
  w.intel.a.bodyEvidence = { [known]: { bodyId: known, status: "surveyed", epoch: 0 } };
  const o = S.observe(w, "a"), ships = w.ships.filter(s => s.side === "a");
  const capturer = ships.find(s => s.inventory.some(m => m.type === "capture"));
  const scout = ships.find(s => !s.inventory.some(m => m.type === "capture") && s.inventory.some(m => m.type === "drive"));
  for (const [ship, bodyId, missing] of [[capturer, unknown, /delivered surveyed site/], [scout, known, /empty capture slot/]]) {
    const order = flight => ({ duration: 600, groups: [{ shipIds: [ship.id], flight }], continue: ships.filter(s => s !== ship).map(s => s.id) });
    assert.throws(() => S.validateSubmission(w, "a", order({ mode: "capture", bodyId })), error => {
      const { correctiveCall, recovery, code } = error.issues[0];
      assert.equal(code, "BODY_LAYER");
      assert.match(recovery, /Capture is not staged/);
      assert.match(recovery, missing);
      assert.equal(correctiveCall.patch.flightPreset.capture, false);
      const { tool: _tool, ...patch } = correctiveCall;
      const { command } = Commands.compose({ phase: "orders", command: order({ mode: "coast" }) }, patch, o);
      assert.ok(command.groups[0].flight.legs.some(l => l.mode === "orbit"));
      assert.ok(!command.groups[0].flight.legs.some(l => l.mode === "capture"));
      assert.doesNotThrow(() => S.validateCommands(w, "a", command, { assess: false }));
      return true;
    });
  }
});
