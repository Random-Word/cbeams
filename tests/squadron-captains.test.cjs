"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const S = require("../system-model.js");
const Battle = require("../system-battle.js");
const Fleet = require("../fleet-intelligence.js");
const Commands = require("../play-commands.js");
const Boundary = require("../boundary-store.cjs");
const State = require("../boundary-state.cjs");
const fs = require("node:fs/promises");
const path = require("node:path");

const { Squadrons, SquadronSchema: Schema } = S;
const X = 2700000, Y = 500000, DEG = Math.PI / 180;
const range = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);
const near = (actual, expected, tolerance = 1e-6) =>
  assert.ok(Math.abs(actual - expected) <= tolerance, `${actual} ≠ ${expected} ± ${tolerance}`);
const place = (ship, x, y, vx = 0, vy = 0, layer = 0) => Object.assign(ship, { x, y, vx, vy, layer });
const ring = (ship, radius, deg) => place(ship, X + radius * Math.cos(deg * DEG), Y + radius * Math.sin(deg * DEG));
const configure = (w, ...squadrons) => S.applyCommands(w, "a", { squadrons }, { assess: false });
const order = (w, ship, fields) => S.applyCommands(w, ship.side, { groups: [{ shipIds: [ship.id], ...fields }] }, { assess: false });
const squadron = w => w.squadrons.items[0];
const worldReset = w => {
  delete w.contactBubbles;
  Fleet.settleBubbles(w);
  w.history = {}; w.moduleHistory = {};
  S.remember(w);
};
function fixture(aFits, bFits = [], budget = 30) {
  const w = S.create(1573, 73, { budget });
  for (const [side, fits] of [["a", aFits], ["b", bFits]]) {
    const plan = S.observe(w, side).plan, template = plan.ships[0];
    const used = fits.flatMap(modules => Object.entries(modules)).reduce((n, [type, count]) => n + S.COSTS[type] * count, 0);
    const reserve = { drive: budget - used - S.COSTS.capture, capture: 1 };
    assert.ok(reserve.drive > 0);
    plan.speed = 0;
    plan.ships = [...fits, reserve].map((modules, i) => ({
      ...structuredClone(template), id: `${side}-${i + 1}`, name: `${side}-${i + 1}`, offset: i * 10, modules,
    }));
    S.deploy(w, side, plan);
  }
  const [a, b] = ["a", "b"].map(side => {
    const ships = w.ships.filter(ship => ship.side === side).slice(0, -1);
    for (const [i, ship] of ships.entries()) place(ship, X - 600, Y + 40 * i);
    // Both sides retain a live extractor on another layer, outside the encounter.
    return ships;
  });
  worldReset(w);
  return { w, a, b };
}
function delivered(w, ship, fields = {}) {
  const data = { id: "local-target", ownerId: ship.id, kind: "track", layer: 0,
    x: X, y: Y, vx: 0, vy: 0, epoch: w.time, measurementEpoch: w.time, deliveredAt: w.time,
    receivedAt: w.time, positionSigma: .3, velocitySigma: .01, observations: 4, ...fields };
  Fleet.receive(w, ship, { id: `own:${data.id}:${w.time}`, kind: "contact", receiverLocal: true,
    originId: ship.id, sentAt: w.time, observedAt: data.measurementEpoch, data }, { at: w.time });
}
function reviewAt(w, at) {
  w.time = at;
  const changed = [];
  Squadrons.review(w, S, at, null, changed);
  return changed;
}

test("squadron schema infers roles from live hardware and expands editable playbooks", () => {
  const { w, a: [striker, extractor, jammer, spotter, escort] } = fixture([
    { warhead: 1, capture: 1, drive: 1 }, { capture: 1, laser: 1, drive: 1 }, { deceiver: 1, drive: 1 },
    { sensor: 1, drive: 1 }, { laser: 1, sensor: 1, drive: 1 },
  ]);
  const roles = ["striker", "extractor", "jammer", "spotter", "escort"];
  const ships = w.ships.slice(0, 5);
  assert.deepEqual(Schema.inferRoles(ships), {
    leaderId: escort.id, members: ships.map((s, i) => ({ shipId: s.id, role: roles[i] })),
  });
  escort.alive = false;
  assert.equal(Schema.inferRoles(ships).leaderId, extractor.id);
  extractor.alive = false;
  assert.equal(Schema.inferRoles(ships).leaderId, spotter.id);
  assert.equal(Schema.inferRoles([striker, jammer]).leaderId, jammer.id);
  const expected = {
    "standoff-salvo": ["stage", "triangulate-array", "loiter-stage", "passive-triangulate", "cued-terminal-ping", "off-axis-jam",
      "salvo-release", "withdraw-reposition"],
    "recon-net": ["survey", "triangulate-array", "screen-formation", "passive-triangulate", "withdraw-reposition"],
    "escort-task-force": ["capture", "screen-formation", "focus-fire-cue", "intercept-threat", "capture-escort-cycle", "withdraw-reposition"],
    "hunter-killer": ["hunt", "passive-triangulate", "cued-terminal-ping", "focus-fire-cue", "intercept-threat", "salvo-release", "withdraw-reposition"],
  };
  for (const [book, [phase, ...blocks]] of Object.entries(expected)) {
    const type = blocks[0];
    const expanded = Schema.expandPlaybook(book, { [type]: { priority: 88, enabled: false } },
      [{ id: "reserve-screen", type: "screen-formation", roles: ["screen"], params: { spacingKm: 430 } }]);
    assert.deepEqual(expanded.blocks.map(b => b.type), [...blocks, "screen-formation"]);
    assert.equal(expanded.phases[0].id, phase);
    assert.equal(expanded.blocks[0].priority, 88);
    assert.equal(expanded.blocks[0].enabled, false);
    assert.equal(expanded.blocks.at(-1).params.spacingKm, 430);
    assert.equal(expanded.blocks.at(-1).params.standoffKm, 800);
    expanded.blocks[0].roles.push("reserve");
    expanded.phases[0].id = "changed";
    const again = Schema.expandPlaybook(book);
    assert.ok(!again.blocks[0].roles.includes("reserve"));
    assert.equal(again.phases[0].id, phase);
  }
  const { blocks } = Schema.expandPlaybook("escort-task-force", { "screen-formation": { params: { spacingKm: 620 } } });
  assert.deepEqual({ ...blocks[0].params }, { ...Schema.BLOCK_CATALOG["screen-formation"].defaults, anchorRole: "extractor", spacingKm: 620 });
});

test("squadron commands reject invalid mutations atomically and reassign own members", () => {
  const { w, a: [lead, remote, dead], b: [foreign] } = fixture(
    [{ laser: 1, drive: 1 }, { laser: 1, drive: 1 }, { drive: 1 }], [{ sensor: 1, drive: 1 }]);
  dead.alive = false;
  for (const m of dead.inventory) { m.hp = 0; m.alive = false; }
  place(remote, lead.x - 210000, lead.y);
  worldReset(w);
  const invalid = (mutation, field, prefix = []) => {
    const squadrons = [...prefix, { kind: "upsert", members: [lead.id], ...mutation }];
    const before = structuredClone(w.squadrons);
    const expected = `squadrons[${prefix.length}].${field}`;
    const rejects = e => e.code === "INVALID_COMMAND" &&
      e.issues?.some(issue => issue.code === "SQUADRON_MUTATION" && issue.path === expected);
    assert.throws(() => S.validateCommands(w, "a", { squadrons }, { assess: false }), rejects);
    assert.throws(() => configure(w, ...squadrons), rejects);
    assert.deepEqual(w.squadrons, before);
  };
  invalid({ members: [foreign.id] }, "members");
  invalid({ members: [dead.id] }, "members");
  invalid({ objective: { kind: "body", bodyId: "imaginary" } }, "objective.bodyId");
  invalid({ blocks: [{ type: "passive-triangulate", params: { trackWidthDeg: 361 } }] }, "blocks[0].params.trackWidthDeg");
  configure(w, { kind: "upsert", members: [lead.id, remote.id],
    blocks: [{ type: "focus-fire-cue", params: { holdFire: true } }], phases: [{ id: "watch" }, { id: "reserve" }] });
  const { id } = squadron(w);
  reviewAt(w, 0);
  const { pendingDirectives, runtime } = structuredClone(squadron(w));
  assert.equal(pendingDirectives.length, 1);
  invalid({ members: [lead.id] }, "members", [{ kind: "set-phase", id, phase: "reserve" }, { kind: "upsert", id, name: "Rejected" }]);
  invalid({ members: [lead.id], enabled: false }, "members");
  configure(w, { kind: "upsert", id, name: "Picketers" }, { kind: "set-phase", id, phase: "reserve" });
  assert.equal(squadron(w).name, "Picketers");
  assert.equal(squadron(w).activePhase, "reserve");
  assert.deepEqual(squadron(w).pendingDirectives, pendingDirectives);
  assert.deepEqual(squadron(w).runtime.issued, runtime.issued);
  configure(w, { kind: "upsert", members: [lead.id], reassign: true });
  assert.deepEqual(squadron(w).members.map(m => m.shipId), [remote.id]);
  assert.equal(squadron(w).leaderId, remote.id);
  assert.deepEqual(squadron(w).runtime.issued, {});
  configure(w, { kind: "remove", id });
  assert.deepEqual(w.squadrons.items.map(s => s.members.map(m => m.shipId)), [[lead.id]]);
});

test("squadron array spreads three spotters and stages strikers cold after reaching station", () => {
  const { w, a: [p1, p2, p3, striker] } = fixture([
    { drive: 1, sensor: 1 }, { drive: 1, sensor: 1 }, { drive: 1, sensor: 1 }, { drive: 2, warhead: 1 },
  ]);
  ring(p1, 2000, 0);
  ring(p2, 6000, 130);
  ring(p3, 6000, 250);
  ring(striker, 1500, 180);
  worldReset(w);
  configure(w, { kind: "upsert", members: [p1.id, p2.id, p3.id, striker.id],
    objective: { kind: "point", x: X, y: Y },
    blocks: [
      { type: "triangulate-array", params: { baseBearingDeg: 0, positionTolerance: 100 } },
      { type: "loiter-stage", params: { baseBearingDeg: 180, standoffKm: 800 } },
    ] });
  reviewAt(w, 0);
  for (const [i, probe] of [p1, p2, p3].entries()) {
    assert.equal(probe.flight.mode, "waypoint");
    near(range(probe.flight.point, { x: X, y: Y }), i ? 5000 : 5100);
    near(Math.atan2(probe.flight.point.y - Y, probe.flight.point.x - X), [0, 120, -120][i] * DEG);
  }
  assert.equal(striker.flight.mode, "waypoint");
  near(striker.flight.point.x, X - 800);
  ring(striker, 800, 180);
  reviewAt(w, 5);
  assert.equal(striker.flight.mode, "coast");
  const revision = striker.flightRevision;
  reviewAt(w, 10);
  assert.equal(striker.flightRevision, revision);
});

for (const frame of ["threat-facing", "velocity", "body-normal"]) {
  test(`squadron screen rotates the escort slots in the ${frame} frame with an off-axis offset`, () => {
    const { w, a: [anchor, first, second] } = fixture([{ drive: 1, capture: 1 }, { drive: 1, laser: 1 }, { drive: 1, laser: 1 }]);
    const body = w.bodies.find(b => b.id === w.relics[0].bodyId), pose = S.bodyPose(w.bodies, body.id, 0);
    const center = frame === "body-normal" ? { x: pose.x, y: pose.y + body.radius + 1200 } : { x: X, y: Y };
    place(anchor, center.x, center.y, 0, 5);
    place(first, center.x - 600, center.y - 20);
    place(second, center.x - 600, center.y + 20);
    worldReset(w);
    delivered(w, anchor, { x: anchor.x + 2000, y: anchor.y });
    configure(w, { kind: "upsert", members: [anchor.id, first.id, second.id], leaderId: anchor.id,
      blocks: [{ type: "screen-formation", params: { anchorRole: "extractor", frame, pattern: "line",
        spacingKm: 160, standoffKm: 450, angleOffsetDeg: 30 } }] });
    reviewAt(w, 0);
    const heading = (frame === "threat-facing" ? 30 : 120) * DEG;
    for (const [i, escort] of [first, second].entries()) {
      assert.equal(escort.flight.mode, "station");
      assert.equal(escort.flight.shipId, anchor.id);
      const { x, y } = escort.flight.offset;
      near(x * Math.cos(heading) + y * Math.sin(heading), 450);
      near(-x * Math.sin(heading) + y * Math.cos(heading), i ? -160 : 160);
    }
    if (frame === "velocity") {
      anchor.vx = 5; anchor.vy = 0;
      reviewAt(w, 5);
      near(first.flight.offset.x, 450 * Math.cos(30 * DEG) - 160 * Math.sin(30 * DEG));
    }
  });
}

for (const warning of ["damage", "shield", "range"]) {
  test(`squadron withdrawal responds to ${warning} and hands flight back after quiet`, () => {
    const { w, a: [ship] } = fixture([{ drive: 2, shield: 1, warhead: 1 }]);
    configure(w, { kind: "upsert", members: [ship.id], reviewSeconds: 1, objective: { kind: "point", x: ship.x, y: ship.y },
      blocks: [...(warning === "range" ? [] : [{ type: "loiter-stage", params: { standoffKm: 0 } }]),
        { type: "withdraw-reposition", params: { onDamageFraction: warning === "damage" ? .1 : 0,
          onShieldFraction: warning === "shield" ? .25 : 0, onThreatRangeKm: warning === "range" ? 1000 : 0,
          distanceKm: 1200, returnAfterQuietSeconds: 3 } }] });
    reviewAt(w, 0);
    const drive = ship.inventory.find(m => m.type === "drive");
    const shield = ship.inventory.find(m => m.type === "shield");
    if (warning === "damage") drive.hp = 1;
    if (warning === "shield") shield.shieldCharge = 5;
    delivered(w, ship, { x: warning === "range" ? X : X + 6000 });
    reviewAt(w, 1);
    assert.equal(ship.flight.mode, "waypoint");
    near(ship.flight.point.x, ship.x - 1200);
    near(ship.flight.point.y, ship.y);
    shield.shieldCharge = S.SENSOR.shieldCapacity;
    w.time = 2;
    delivered(w, ship, { x: X + 6000 });
    reviewAt(w, 3);
    assert.equal(ship.flight.mode, "waypoint");
    reviewAt(w, 6);
    assert.equal(ship.flight.mode, "coast");
    assert.deepEqual(squadron(w).runtime.recentEvents.map(e => e.type), ["withdrawal-started", "withdrawal-ended"]);
  });
}

test("squadron passive listening needs a ranged cue; stale fixes return the array to wide search", () => {
  const { w, a: [lead, remote] } = fixture([{ drive: 1, sensor: 1 }, { drive: 1, sensor: 1 }]);
  configure(w, { kind: "upsert", members: [lead.id, remote.id], reviewSeconds: 1,
    blocks: [{ type: "passive-triangulate", params: { staleSeconds: 3 } }] });
  const wide = () => {
    for (const ship of [lead, remote]) {
      assert.equal(ship.systems.sensor.active, false);
      assert.equal(ship.systems.sensor.mode, "auto");
      near(ship.systems.sensor.width, 360 * DEG);
    }
  };
  reviewAt(w, 0);
  wide();
  delivered(w, lead, { kind: "bearing", bearing: .1, x: undefined, y: undefined });
  reviewAt(w, 1);
  wide();
  delivered(w, lead, { id: "ranged" });
  reviewAt(w, 2);
  for (const ship of [lead, remote]) {
    assert.equal(ship.systems.sensor.active, false);
    assert.equal(ship.systems.sensor.mode, "track");
    assert.equal(ship.systems.sensor.targetId, "ranged");
    near(ship.systems.sensor.width, 15 * DEG);
    near(ship.systems.sensor.heading, Math.atan2(Y - ship.y, X - ship.x));
  }
  reviewAt(w, 5);
  wide();
});

test("squadron fire cues designate the same contact and face both shield postures toward it", () => {
  const { w, a: [first, second, shield] } = fixture([
    { drive: 1, shield: 1, laser: 1 }, { drive: 1, shield: 1, laser: 1 }, { drive: 1, shield: 1 },
  ]);
  delivered(w, first, { x: X, y: Y + 500 });
  configure(w, { kind: "upsert", members: [first.id, second.id, { shipId: shield.id, role: "escort" }],
    blocks: [{ type: "focus-fire-cue" }] });
  reviewAt(w, 0);
  for (const escort of [first, second]) {
    assert.equal(escort.systems.laser.enabled, true);
    assert.equal(escort.systems.laser.mode, "track");
    assert.equal(escort.systems.laser.targetId, "local-target");
    assert.equal(escort.systems.shield.strategy, "sync-open");
    assert.equal(escort.systems.shield.syncSystem, "laser");
  }
  assert.equal(shield.systems.shield.strategy, "steady");
  for (const escort of [first, second, shield]) {
    assert.equal(escort.systems.shield.targetId, "local-target");
    near(escort.systems.shield.heading, Math.atan2(Y + 500 - escort.y, X - escort.x));
  }
});

test("squadron intercept commits one escort, retains it in the outer band, then restores the screen", () => {
  const { w, a: [lead, first, second] } = fixture([{ drive: 1, sensor: 1 }, { drive: 1, laser: 1 }, { drive: 1, laser: 1 }]);
  configure(w, { kind: "upsert", leaderId: lead.id, members: [lead.id, first.id, second.id], reviewSeconds: 1,
    blocks: [{ type: "screen-formation" }, { type: "intercept-threat", params: {
      defenseRadiusKm: 2000, releaseRadiusKm: 3000, maxCommit: 1,
    } }] });
  delivered(w, lead, { x: lead.x + 2300 });
  reviewAt(w, 0);
  assert.equal(first.flight.mode, "station");
  assert.equal(second.flight.mode, "station");
  w.time = 1;
  delivered(w, lead, { x: lead.x + 1700 });
  reviewAt(w, 1);
  assert.equal(first.flight.mode, "intercept");
  assert.equal(first.flight.contactId, "local-target");
  assert.equal(second.flight.mode, "station");
  w.time = 2;
  delivered(w, lead, { x: lead.x + 2500 });
  reviewAt(w, 2);
  assert.equal(first.flight.mode, "intercept");
  w.time = 3;
  delivered(w, lead, { x: lead.x + 3200 });
  reviewAt(w, 3);
  assert.deepEqual(squadron(w).runtime.interceptCommits, {});
  assert.equal(first.flight.mode, "station");
});

test("squadron phase gates and salvo evidence gates select support orders only when eligible", () => {
  const { w, a: [lead, jammer, vanguard, dart] } = fixture([
    { drive: 1, sensor: 1 }, { drive: 1, deceiver: 1 }, { drive: 2, shield: 1, warhead: 1 }, { drive: 2, warhead: 1 },
  ]);
  configure(w, { kind: "upsert", members: [lead.id, jammer.id, vanguard.id, dart.id], reviewSeconds: 2,
    phases: [
      { id: "listen", transitions: [{ to: "qualify", when: { type: "phase-elapsed", seconds: 1 } }] },
      { id: "qualify", transitions: [{ to: "release", when: { type: "target-acquired", maxSigmaKm: 20 } }] },
      { id: "release", transitions: [{ to: "support", when: { type: "salvo-launched" } }] },
      { id: "support", blocks: ["listen-narrow", "cued-terminal-ping", "off-axis-jam"] },
    ],
    blocks: [
      { id: "listen-wide", type: "passive-triangulate", phases: ["listen", "qualify"], params: { preferNarrow: false } },
      { id: "listen-narrow", type: "passive-triangulate", phases: ["release", "support"] },
      { type: "salvo-release", phase: "release", params: {
        maxSigmaKm: 5, maxAgeSeconds: 3, maxRangeKm: 800, minStrikers: 2, vanguardLeadSeconds: 4, arriveAfterSeconds: 85,
      } },
      { type: "cued-terminal-ping", phase: "support", params: { withinSeconds: 12, pingSeconds: 8 } },
      { type: "off-axis-jam", params: { cloakWhenIdle: true, postArrivalSeconds: 3 } },
    ],
  });
  reviewAt(w, 0);
  assert.equal(squadron(w).activePhase, "listen");
  assert.equal(jammer.systems.deceiver.effect, "conceal");
  assert.equal(Squadrons.nextReviewDeadline(w), 1);
  reviewAt(w, 1);
  assert.equal(squadron(w).activePhase, "qualify");
  for (const [at, fields] of [[3, { positionSigma: 10 }], [5, { measurementEpoch: 0 }], [7, { x: X + 300 }]]) {
    w.time = at;
    delivered(w, lead, fields);
    reviewAt(w, at);
    assert.equal(squadron(w).activePhase, "release");
    assert.equal(squadron(w).runtime.salvo, undefined, `unqualified evidence at t=${at}`);
    assert.equal(vanguard.flight.mode, "coast");
    assert.equal(dart.flight.mode, "coast");
    assert.equal(jammer.systems.deceiver.effect, "conceal");
  }
  w.time = 9;
  delivered(w, lead);
  reviewAt(w, 9);
  const { salvo } = squadron(w).runtime;
  assert.deepEqual(salvo.strikerIds, [vanguard.id, dart.id]);
  assert.equal(salvo.arrivals[dart.id] - salvo.arrivals[vanguard.id], 4);
  for (const striker of [vanguard, dart]) {
    assert.equal(striker.flight.captainFlightLock, "until-pass");
    assert.deepEqual(striker.flight.legs.map(l => l.mode), ["burn", "coast", "strike"]);
  }
  reviewAt(w, 9.5);
  assert.equal(squadron(w).activePhase, "support");
  assert.equal(jammer.systems.deceiver.effect, "jam");
  assert.equal(jammer.systems.deceiver.targetId, "local-target");
  near(jammer.systems.deceiver.width, 25 * DEG);
  const terminal = salvo.arrivals[vanguard.id] - 12;
  w.time = terminal - .5;
  delivered(w, lead);
  reviewAt(w, terminal - .5);
  assert.equal(lead.systems.sensor.active, false);
  reviewAt(w, terminal);
  assert.equal(lead.systems.sensor.active, true);
  assert.equal(lead.systems.sensor.mode, "track");
  near(lead.systems.sensor.width, 10 * DEG);
  assert.equal(lead.squadronPing.endsAt, terminal + 8);
  w.time = terminal + 8;
  delivered(w, lead);
  reviewAt(w, w.time);
  assert.equal(lead.systems.sensor.active, false);
  near(lead.systems.sensor.width, 15 * DEG);
  assert.equal(squadron(w).runtime.salvo.count, 1, "the release phase no longer owns flight");
  configure(w, { kind: "remove", id: squadron(w).id });
  assert.equal(Squadrons.nextReviewDeadline(w), salvo.arriveAt + 3);
  reviewAt(w, salvo.arriveAt + 2.99);
  assert.equal(jammer.systems.deceiver.effect, "jam");
  reviewAt(w, salvo.arriveAt + 3);
  assert.equal(jammer.systems.deceiver.effect, "conceal");
});

test("squadron terminal ping listens passively even without a separate passive block", () => {
  const { w, a: [lead] } = fixture([{ drive: 1, sensor: 1 }]);
  order(w, lead, { systems: { sensor: { mode: "fixed", heading: 0, width: 360 * DEG, active: true } } });
  configure(w, { kind: "upsert", members: [lead.id], reviewSeconds: 1,
    blocks: [{ type: "cued-terminal-ping", params: { activeRangeKm: 750, pingSeconds: 4 } }] });
  reviewAt(w, 0);
  assert.equal(lead.systems.sensor.active, false);
  delivered(w, lead);
  reviewAt(w, 1);
  assert.equal(lead.systems.sensor.active, true);
  near(lead.systems.sensor.width, 10 * DEG);
  reviewAt(w, 5);
  assert.equal(lead.systems.sensor.active, false);
  assert.equal(lead.systems.sensor.mode, "fixed");
  near(lead.systems.sensor.width, 360 * DEG);
  reviewAt(w, 6);
  assert.equal(lead.systems.sensor.active, false, "the same cue does not re-trigger a spent ping");
});

test("squadron escort-task-force screens a live capture without resetting coupling, then escapes with the relic", async t => {
  const { w, a: [extractor, escort1, escort2] } = fixture([
    { drive: 2, capture: 1 }, { drive: 2, laser: 1 }, { drive: 2, laser: 1 },
  ]);
  t.after(() => Battle.discard(w));
  const relic = w.relics[0], body = w.bodies.find(b => b.id === relic.bodyId), pose = S.bodyPose(w.bodies, body.id, 0);
  place(extractor, pose.x + body.radius + 80, pose.y, pose.vx, pose.vy);
  place(escort1, extractor.x + 800 * Math.cos(1), extractor.y + 800 * Math.sin(1), pose.vx, pose.vy);
  place(escort2, extractor.x + 800 * Math.cos(1), extractor.y - 800 * Math.sin(1), pose.vx, pose.vy);
  worldReset(w);
  Fleet.ensureSurvey(extractor).bodyEvidence = { [body.id]: { bodyId: body.id, status: "surveyed", epoch: 0 } };
  // Begin at the normal excavation/coupling handoff; coupling itself is played through.
  w.sites[body.id] = { excavation: S.RULES.excavationDwell, lastWorkedAt: 0 };
  configure(w, { kind: "upsert", playbook: "escort-task-force", members: [extractor.id, escort1.id, escort2.id],
    objective: { kind: "body", bodyId: body.id } });
  const slot = extractor.inventory.find(m => m.type === "capture");
  let boundAt, revision, previousCoupling = 0;
  for (let turn = 0; turn < 7 && relic.kind === "body"; turn++) {
    await S.advance(w, 60);
    assert.equal(w.phase, "planning");
    if (relic.kind !== "body") break;
    assert.equal(squadron(w).activePhase, "capture");
    assert.equal(extractor.flight.mode, "capture");
    assert.equal(extractor.flight.bodyId, body.id);
    boundAt ??= slot.captureState.boundAt;
    revision ??= extractor.flightRevision;
    assert.equal(slot.captureState.boundAt, boundAt);
    assert.equal(extractor.flightRevision, revision);
    const { coupling } = slot.captureState.extraction;
    assert.ok(coupling > previousCoupling, JSON.stringify(slot.captureState.extraction));
    previousCoupling = coupling;
    for (const escort of [escort1, escort2]) {
      assert.equal(escort.flight.mode, "station");
      assert.equal(escort.flight.shipId, extractor.id);
      near(Math.hypot(escort.flight.offset.x, escort.flight.offset.y), 800);
      assert.ok(range(escort, extractor) < 1500, JSON.stringify({ at: w.time, ship: escort.id,
        range: range(escort, extractor), body: body.id, altitude: range(extractor, S.bodyPose(w.bodies, body.id, w.time)) - body.radius }));
    }
  }
  assert.ok(previousCoupling >= 180);
  assert.equal(relic.kind, "carried");
  assert.equal(relic.moduleId, slot.id);
  assert.equal(squadron(w).activePhase, "egress");
  assert.ok(squadron(w).runtime.recentEvents.some(e => e.type === "relic-picked-up" && e.shipId === extractor.id));
  for (const ship of [extractor, escort1, escort2]) {
    assert.equal(ship.flight.mode, "escape");
    const gateway = S.Space.gateways(0, w).filter(g => g.toLayer === 1).sort((a, b) => range(ship, a) - range(ship, b))[0];
    assert.ok(Math.cos(ship.flight.heading - Math.atan2(gateway.y - ship.y, gateway.x - ship.x)) > 0);
  }
  const altitude = () => range(extractor, S.bodyPose(w.bodies, body.id, w.time));
  const departing = altitude();
  await S.advance(w, 60);
  assert.ok(altitude() > departing + 100);
});

test("squadron cannot acquire a hidden hull or borrow a distant member's undelivered cue", async t => {
  const { w, a: [leader, launcher, remote], b: [enemy] } = fixture(
    [{ drive: 1, sensor: 1 }, { drive: 2, warhead: 1 }, { drive: 1, sensor: 1 }], [{ drive: 1 }]);
  t.after(() => Battle.discard(w));
  place(enemy, X + 320000, Y);
  place(remote, X + 210000, Y);
  worldReset(w);
  configure(w, { kind: "upsert", playbook: "standoff-salvo", members: [leader.id, launcher.id, remote.id] });
  await S.advance(w, 60);
  assert.equal(w.phase, "planning");
  assert.equal(Fleet.receiverContacts(leader).length, 0);
  delivered(w, remote, { x: enemy.x, y: enemy.y });
  assert.ok(Fleet.receiverContacts(remote).some(row => row.id === "local-target"));
  reviewAt(w, w.time + .5);
  const [own] = S.observe(w, "a").squadrons;
  assert.equal(own.activePhase, "stage");
  assert.equal(own.status.targetContactId, null);
  assert.equal(own.status.salvo, null);
  assert.equal(leader.systems.sensor.mode, "auto");
  assert.notEqual(launcher.flight.mode, "sequence");
  assert.equal(S.observe(w, "b").squadrons, undefined);
});

test("squadron cross-bubble orders wait for processing and light time in live execution", async t => {
  const { w, a: [leader, remote] } = fixture([{ drive: 1, laser: 1 }, { drive: 1, laser: 1 }]);
  t.after(() => Battle.discard(w));
  place(remote, leader.x - 212000, leader.y);
  worldReset(w);
  configure(w, { kind: "upsert", members: [leader.id, remote.id], reviewSeconds: 30,
    blocks: [{ type: "focus-fire-cue", params: { holdFire: true } }] });
  reviewAt(w, 0);
  const expected = .5 + range(leader, remote) / S.RULES.lightSpeed;
  const [pending] = squadron(w).pendingDirectives;
  near(pending.deliverAt, expected);
  assert.equal(leader.systems.laser.enabled, false);
  assert.equal(remote.systems.laser.enabled, true);
  reviewAt(w, expected - .01);
  assert.equal(remote.systems.laser.enabled, true);
  await S.advance(w, 60);
  assert.equal(remote.systems.laser.enabled, false);
  const status = S.observe(w, "a").squadrons[0].status.memberStatus[remote.id];
  assert.equal(status.linkStatus, "light-delayed");
  near(status.lastDirectiveAt, expected);
  assert.deepEqual(squadron(w).pendingDirectives, []);
});

test("squadron promotes a role-priority backup on the next review", () => {
  const { w, a: [leader, spotter, escort, wing] } = fixture([
    { drive: 1, shield: 1 }, { drive: 1, sensor: 1 }, { drive: 1, laser: 1 }, { drive: 1, laser: 1 },
  ]);
  configure(w, { kind: "upsert", members: [{ shipId: leader.id, role: "lead" }, spotter.id, escort.id, wing.id],
    reviewSeconds: 30, escalation: "deterministic", blocks: [{ type: "screen-formation" }] });
  reviewAt(w, 0);
  assert.equal(wing.flight.shipId, leader.id);
  leader.alive = false;
  for (const module of leader.inventory) { module.hp = 0; module.alive = false; }
  Fleet.settleBubbles(w);
  reviewAt(w, .5);
  assert.equal(squadron(w).leaderId, escort.id);
  assert.equal(squadron(w).enabled, true);
  assert.equal(wing.flight.shipId, escort.id);
  assert.equal(squadron(w).runtime.lost, 1);
  assert.deepEqual(squadron(w).runtime.recentEvents.map(e => [e.type, e.shipId]),
    [["member-lost", leader.id], ["leader-promoted", escort.id]]);
});

test("squadron promotes after a deliberate lead merge without counting a loss or holding the squadron", () => {
  const { w, a: [leader, receiver, wing] } = fixture([
    { drive: 1, shield: 1 }, { drive: 1, laser: 1 }, { drive: 1, laser: 1 },
  ]);
  const LocalFleet = require("../local-fleet.js");
  place(receiver, leader.x, leader.y + .5);
  LocalFleet.join(w, leader, receiver);
  LocalFleet.before(w, S.RULES);
  LocalFleet.step(w, S.RULES.dockDwell, S.RULES, { at: S.RULES.dockDwell });
  configure(w, { kind: "upsert", members: [{ shipId: leader.id, role: "lead" },
    { shipId: receiver.id, role: "escort" }, { shipId: wing.id, role: "screen" }],
    escalation: "hold", blocks: [{ type: "screen-formation" }] });
  reviewAt(w, 0);
  assert.equal(wing.flight.shipId, leader.id);
  w.time = S.RULES.dockDwell;
  S.applyCommands(w, "a", { reconfigure: [{ kind: "dock", shipId: leader.id, targetId: receiver.id }] }, { assess: false });
  assert.equal(leader.mergedInto, receiver.id);
  reviewAt(w, w.time);
  const { leaderId, runtime } = squadron(w);
  assert.equal(leaderId, receiver.id);
  assert.equal(wing.flight.shipId, receiver.id);
  assert.equal(runtime.lost, 0);
  assert.equal(runtime.escalationHold, undefined);
  assert.deepEqual(runtime.recentEvents.map(({ type, shipId, targetId }) => [type, shipId, targetId]),
    [["member-merged", leader.id, receiver.id], ["leader-promoted", receiver.id, undefined]]);
});

test("squadron drops a light-delayed station directive to a destroyed anchor", () => {
  const { w, a: [leader, backup, remote] } = fixture([
    { drive: 1, shield: 1 }, { drive: 1, laser: 1 }, { drive: 1, laser: 1 },
  ]);
  place(remote, leader.x - 212000, leader.y);
  worldReset(w);
  configure(w, { kind: "upsert", members: [{ shipId: leader.id, role: "lead" },
    { shipId: backup.id, role: "escort" }, { shipId: remote.id, role: "screen" }],
    blocks: [{ type: "screen-formation" }] });
  reviewAt(w, 0);
  const pending = squadron(w).pendingDirectives.find(row => row.shipId === remote.id);
  assert.equal(pending.fields.flight.value.shipId, leader.id);
  leader.alive = false;
  for (const module of leader.inventory) { module.hp = 0; module.alive = false; }
  Fleet.settleBubbles(w);
  reviewAt(w, pending.deliverAt);
  assert.equal(squadron(w).runtime.memberStatus[remote.id].rejected, undefined);
  const replacement = squadron(w).pendingDirectives.find(row => row.shipId === remote.id);
  assert.equal(replacement.fields.flight.value.shipId, backup.id);
  reviewAt(w, replacement.deliverAt);
  assert.equal(remote.flight.shipId, backup.id);
});

test("squadron flight lock and manual admiral edits preserve active burns and resume after completion", async t => {
  const { w, a: [leader, locked, manual] } = fixture([{ drive: 1, sensor: 1 }, { drive: 1, laser: 1 }, { drive: 1, laser: 1 }]);
  t.after(() => Battle.discard(w));
  // This order predates the squadron: only the flight lock protects it.
  order(w, locked, { flight: { mode: "burn", heading: 0, power: .1, duration: 5, captainFlightLock: "until-pass" } });
  configure(w, { kind: "upsert", leaderId: leader.id, members: [leader.id, locked.id, manual.id], reviewSeconds: 2,
    blocks: [{ type: "screen-formation" }] });
  reviewAt(w, 0);
  assert.equal(manual.flight.mode, "station");
  order(w, manual, { flight: { mode: "burn", heading: Math.PI / 2, power: .1, duration: 8 } });
  const privateStatus = () => S.observe(w, "a").squadrons[0].status.memberStatus;
  const flights = [locked, manual].map(ship => structuredClone(ship.flight));
  reviewAt(w, 2);
  for (const [i, ship] of [locked, manual].entries()) {
    assert.deepEqual(ship.flight, flights[i]);
    assert.deepEqual(privateStatus()[ship.id].overriddenFields, ["flight"]);
  }
  assert.equal(Commands.captainFlightLocked(locked, w.time), true);
  assert.equal(Commands.captainFlightLocked(manual, w.time), false);
  await S.advance(w, 60);
  for (const [i, ship] of [locked, manual].entries()) {
    assert.equal(ship.flight.mode, "station");
    assert.equal(ship.flight.shipId, leader.id);
    assert.ok(ship.flight.startedAt >= flights[i].duration);
    assert.deepEqual(privateStatus()[ship.id].overriddenFields, []);
  }
});

test("squadron boundary save restores a live salvo, phase, and in-flight orders and rejects an unknown squadron format", async t => {
  const { w, a: [lead, striker, remote], b: [defender] } = fixture(
    [{ drive: 1, sensor: 1 }, { drive: 2, warhead: 1 }, { drive: 1, laser: 1 }], [{ sensor: 1, drive: 1 }]);
  const dir = path.join(__dirname, ".boundary-tests", `squadron-${crypto.randomUUID()}`);
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  t.after(() => Battle.discard(w));
  place(defender, X, Y);
  place(remote, lead.x - 212000, lead.y);
  worldReset(w);
  order(w, defender, { systems: { sensor: { mode: "fixed", heading: 0, width: 2 * Math.PI, active: true } } });
  delivered(w, lead);
  configure(w, { kind: "upsert", leaderId: lead.id, members: [lead.id, striker.id, remote.id], reviewSeconds: 30,
    phases: [{ id: "inbound", transitions: [{ to: "weapons-hold", when: { type: "phase-elapsed", seconds: 60 } }] },
      { id: "weapons-hold" }],
    blocks: [{ type: "salvo-release", phase: "inbound", params: { arriveAfterSeconds: 85 } },
      { type: "focus-fire-cue", phase: "weapons-hold", params: { holdFire: true } }],
  });
  await S.advance(w, 60);
  assert.equal(w.time, 60);
  assert.equal(w.mode, "tactical");
  assert.equal(squadron(w).activePhase, "weapons-hold");
  assert.equal(squadron(w).runtime.salvo.arriveAt, 85);
  assert.ok(Commands.captainFlightLocked(striker, w.time));
  assert.equal(remote.systems.laser.enabled, true);
  const [pending] = squadron(w).pendingDirectives;
  assert.equal(pending.shipId, remote.id);
  assert.ok(pending.deliverAt > w.time);
  const native = await S.exportRuntime(w);
  const modules = await State.capture(w);
  const ref = await Boundary.writeSave(dir, { world: Battle.saveView(w, native), native, modules }, 1);
  const payload = await Boundary.restoreSave(dir, ref), restored = payload.world;
  t.after(() => Battle.discard(restored));
  Squadrons.restore(restored);
  await State.restore(restored, payload.modules);
  Fleet.settleBubbles(restored);
  await S.restoreRuntime(restored, payload.native);
  assert.deepEqual(restored.squadrons, w.squadrons);
  assert.deepEqual(S.observe(restored, "a").squadrons, S.observe(w, "a").squadrons);
  await S.advance(w, 60);
  await S.advance(restored, 60);
  const resumedRemote = restored.ships.find(s => s.id === remote.id);
  assert.equal(resumedRemote.systems.laser.enabled, false);
  assert.ok(squadron(restored).runtime.memberStatus[remote.id].lastDirectiveAt >= pending.deliverAt - 1e-8);
  assert.deepEqual(restored.squadrons, w.squadrons);
  assert.deepEqual(restored.ships.map(s => [s.x, s.y, s.flightRevision, s.inventory.map(m => m.hp)]),
    w.ships.map(s => [s.x, s.y, s.flightRevision, s.inventory.map(m => m.hp)]));

  const store = Boundary.createBoundaryStore(dir), id = crypto.randomUUID(), buildId = "squadron-boundary-test";
  const saved = { id, kind: "system-match", buildId, history: [] };
  restored.squadrons.format = "future-squadron-format";
  assert.throws(() => Squadrons.restore(restored), { code: "SAVE_SQUADRON_SCHEMA", status: 409 });
  try { await store.publish(saved, { world: restored, buildId, modules }); }
  finally { await store.close(); }
  const service = require("../system-service.cjs").createSystemService({ logDir: dir, liveReplay: false });
  try { await assert.rejects(service.request(id, "own-player", ""), { code: "SAVE_SQUADRON_SCHEMA", status: 409 }); }
  finally { await service.close(); }
});

test("squadron salvo triangulates passively and damages a live gunship without admiral retasking", async t => {
  const { w, a, b: [defender] } = fixture([
    ...Array.from({ length: 3 }, () => ({ sensor: 1, drive: 1 })), { deceiver: 1, drive: 1 },
    { warhead: 1, shield: 1, drive: 2 }, { warhead: 1, drive: 2 }, { warhead: 1, drive: 2 },
  ], [{ laser: 3, shield: 1, sensor: 1, drive: 3 }]);
  t.after(() => Battle.discard(w));
  const [p1, p2, p3, jammer, vanguard, dart1, dart2] = a, probes = [p1, p2, p3];
  place(defender, X, Y);
  probes.forEach((s, i) => ring(s, 5000, 180 + i * 120));
  ring(jammer, 5300, 155);
  [vanguard, dart1, dart2].forEach((s, i) => {
    ring(s, 5500, 180 + i * 40);
    s.vx = (X - s.x) / 55;
    s.vy = (Y - s.y) / 55;
  });
  worldReset(w);
  order(w, defender, { systems: { sensor: { mode: "fixed", heading: 0, width: 2 * Math.PI, active: true } } });
  configure(w, { kind: "upsert", playbook: "standoff-salvo", members: a.map(s => s.id),
    objective: { kind: "point", x: X, y: Y }, reviewSeconds: 2,
    overrides: { "salvo-release": { params: { minStrikers: 3, maxSalvos: 1, arriveAfterSeconds: 48 } } } });
  assert.equal(squadron(w).leaderId, p1.id);
  const samples = [], combat = [];
  let minStandoff = Infinity, maxStandoff = 0, pingWindows, jamWindows, launchTrack, defenderFired = false;
  const materialize = require("../combat-model.js").materializeFrame;
  const replay = require("../replay-live-hooks.cjs");
  replay.load(path.join(__dirname, ".."));
  replay.observers.set(w, { sample(_world, _force, frame) {
    const { sensor } = p1.systems, { deceiver } = jammer.systems;
    const ranges = probes.map(ship => range(ship, defender));
    minStandoff = Math.min(minStandoff, ...ranges);
    maxStandoff = Math.max(maxStandoff, ...ranges);
    const id = squadron(w).runtime.salvo?.targetContactId;
    if (!launchTrack && id) launchTrack = Fleet.deliveredContact(p1, Fleet.contactsOf(p1)[id]);
    if (!pingWindows && sensor.active && frame)
      pingWindows = materialize(frame).windows.filter(win => win.active && probes.some(ship => ship.id === win.observerId));
    if (!jamWindows && deceiver.effect === "jam" && frame)
      jamWindows = materialize(frame).bodies.find(body => body.id === jammer.id).deceptionGroups;
    const last = samples.at(-1);
    if (!last || last.active !== sensor.active || last.sensor !== sensor.mode ||
        last.width !== sensor.width || last.ew !== deceiver.effect)
      samples.push({ at: w.time, active: sensor.active, sensor: sensor.mode, width: sensor.width,
        ew: deceiver.effect, jamWidth: deceiver.width, target: deceiver.targetId,
        probes: probes.map(ship => ({ ...ship.systems.sensor })),
        locks: [vanguard, dart1, dart2].map(ship => ship.flight.captainFlightLock) });
  }, event() {}, combat(chunk) {
    defenderFired ||= chunk.events.some(e => e.type === "fire" && e.actorId === defender.id);
    combat.push(...chunk.events.filter(e => e.type === "blast" || (e.type === "module-destroyed" && e.bodyId === defender.id)));
  } });
  t.after(() => replay.observers.delete(w));
  for (let i = 0; i < 3 && w.phase === "planning" && w.time < 120; i++) await S.advance(w, 60);
  assert.equal(w.phase, "planning");
  assert.ok(w.turn >= 2);
  assert.ok(minStandoff > 4000 && maxStandoff < 6000);
  assert.equal(samples[0].active, false);
  near(samples[0].width, 360 * DEG);
  assert.equal(samples[0].ew, "none");
  const tracking = samples.find(row => row.sensor === "track");
  assert.ok(tracking);
  for (const sensor of tracking.probes) {
    assert.equal(sensor.active, false);
    assert.equal(sensor.mode, "track");
    near(sensor.width, 15 * DEG);
  }
  const { salvo } = squadron(w).runtime;
  assert.equal(salvo.count, 1);
  assert.equal(squadron(w).activePhase, "engage");
  assert.ok(tracking.at < salvo.launchedAt);
  assert.equal(launchTrack.kind, "track");
  assert.ok(launchTrack.positionSigma <= 25);
  assert.deepEqual(salvo.strikerIds, [vanguard.id, dart1.id, dart2.id]);
  near(salvo.arrivals[dart1.id] - salvo.arrivals[vanguard.id], 3);
  near(salvo.arrivals[dart2.id], salvo.arrivals[dart1.id]);
  const jam = samples.find(row => row.ew === "jam");
  assert.ok(jam.at >= salvo.launchedAt && jam.at <= salvo.launchedAt + 1);
  assert.equal(jam.target, salvo.targetContactId);
  near(jam.jamWidth, 25 * DEG);
  assert.ok(jamWindows.some(group => group.effect === "jam"));
  assert.deepEqual(jam.locks, Array(3).fill("until-pass"));
  const ping = samples.find(row => row.active);
  const firstArrival = salvo.arrivals[vanguard.id], pingWindow = firstArrival - 15;
  assert.ok(ping.at >= pingWindow && ping.at <= pingWindow + .5 + 1e-8);
  assert.equal(ping.sensor, "track");
  near(ping.width, 10 * DEG);
  assert.ok(pingWindows.some(win => win.observerId === p1.id));
  const passiveAgain = samples.find(row => row.at > ping.at && !row.active);
  near(passiveAgain.at - ping.at, 12);
  near(passiveAgain.width, 15 * DEG);
  const quiet = samples.find(row => row.at > jam.at && row.ew === "none");
  assert.ok(quiet.at >= salvo.arriveAt + 5 && quiet.at <= salvo.arriveAt + 5.5 + 1e-8);
  const blast = combat.find(e => e.type === "blast" && e.affectedBodyIds.includes(defender.id));
  assert.ok(blast && salvo.strikerIds.includes(blast.actorId));
  assert.ok(ping.at < blast.time);
  assert.ok(Math.abs(blast.time - salvo.arrivals[blast.actorId]) < 3);
  assert.ok(Math.hypot(blast.x - defender.x, blast.y - defender.y) < S.SENSOR.blastRadius);
  const destroyed = defender.inventory.filter(m => m.hp <= 0).length;
  assert.ok(destroyed > 0);
  assert.ok(defenderFired);
  assert.equal(combat.filter(e => e.type === "module-destroyed" && e.actorId === blast.actorId).length, destroyed);
  assert.equal(probes.filter(ship => ship.alive).length, 3);
  t.diagnostic(`Probes ${minStandoff.toFixed(1)}–${maxStandoff.toFixed(1)} km, 3/3 survived; ` +
    `salvo launched ${salvo.launchedAt.toFixed(2)} s, planned ${firstArrival.toFixed(2)}/${salvo.arriveAt.toFixed(2)} s; ` +
    `jam observed ${jam.at.toFixed(2)}–${quiet.at.toFixed(2)} s, ping ${ping.at.toFixed(2)}–${passiveAgain.at.toFixed(2)} s; ` +
    `blast ${blast.time.toFixed(2)} s, ${destroyed}/${defender.inventory.length} defender modules destroyed.`);
});
