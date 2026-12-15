"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const S = require("../system-model.js");
const Fleet = require("../fleet-intelligence.js");
const Commands = require("../play-commands.js");
const Combat = require("../combat-model.js");

const originX = 2700000, originY = 500000;
function deploy(world, fit, ownIds = []) {
  for (const side of ["a", "b"]) {
    const plan = S.observe(world, side).plan, template = plan.ships[0];
    const selected = side === "a" ? fit : [{ drive: 1, capture: 1 }];
    const spent = selected.reduce((total, modules) => total + Object.entries(modules)
      .reduce((n, [type, count]) => n + S.COSTS[type] * count, 0), 0);
    plan.ships = [...selected, { drive: 25 - spent }].map((modules, i) =>
      ({ ...structuredClone(template), id: (side === "a" && ownIds[i]) || `${side}-${i + 1}`,
        name: `${side}-${i + 1}`, offset: i * 10, modules }));
    S.deploy(world, side, plan);
  }
}
function fixture(fit, ownIds) {
  const world = S.create(1573, 73, { scenario: "skirmish-v1", defenderSide: "b", budget: 25 });
  deploy(world, fit, ownIds);
  for (const [i, hull] of world.ships.entries()) if (hull.side === "a") {
    Object.assign(hull, { layer: 0, x: originX - 700, y: originY + i * 20, vx: 10, vy: 0 });
    Object.assign(hull.systems.sensor, { mode: "off", active: false });
    hull.systems.shield.enabled = false;
  }
  return world;
}
function contact(world, ship, id, fields) {
  const data = { id, ownerId: ship.id, kind: "track", layer: 0, x: originX, y: originY, vx: 2, vy: -.5,
    epoch: world.time - 2, measurementEpoch: world.time - 4, deliveredAt: world.time, receivedAt: world.time,
    positionSigma: .3, velocitySigma: .01, observations: 4, ...fields };
  Fleet.receive(world, ship, { id: `own:${id}`, kind: "contact", receiverLocal: true,
    originId: ship.id, sentAt: world.time, observedAt: data.measurementEpoch, data }, { at: world.time });
}
test("squadron salvo uses the leader's own delivered estimate, never a newer fleet estimate", async () => {
  const world = fixture([{ drive: 3, warhead: 1 }, { drive: 1, sensor: 1 }, { drive: 1, sensor: 1 }]);
  const [striker, leader, remote] = world.ships;
  remote.x -= 200000;
  world.time = 10;
  Fleet.settleBubbles(world);
  const origin = { observerId: leader.id, trackId: "moving" };
  contact(world, remote, "remote", { origin, x: originX - 16000, epoch: 10, measurementEpoch: 10 });
  const mutation = { kind: "upsert", leaderId: leader.id, members: [striker.id, leader.id],
    objective: { kind: "contact", contactId: "moving" },
    blocks: [{ type: "salvo-release", params: { arriveAfterSeconds: 80 } },
      { type: "cued-terminal-ping" }, { type: "passive-triangulate" }] };
  S.applyCommands(world, "a", { squadrons: [mutation] }, { assess: false });
  const captains = S.Captains.createRuntime();
  await S.Captains.review(world, S, captains);
  assert.equal(S.Squadrons.ownView(world, "a")[0].status.salvo, null);
  world.time = 15;
  contact(world, leader, "moving", { origin });
  contact(world, remote, "moving", { origin, x: originX - 16000, epoch: 15, measurementEpoch: 15 });
  await S.Captains.review(world, S, captains);
  const salvo = S.Squadrons.ownView(world, "a")[0].status.salvo;
  assert.deepEqual(salvo.strikerIds, [striker.id]);
  assert.equal(salvo.arriveAt, 95);
  assert.equal(striker.flight.captainFlightLock, "until-pass");
  assert.equal(striker.flight.legs.at(-1).arm, "terminal");
  assert.equal(striker.flight.legs.at(-1).armRange, 100);
  assert.equal(leader.systems.sensor.active, false);
  world.time = 80;
  await S.Captains.review(world, S, captains);
  assert.equal(leader.systems.sensor.active, true);
  const [squadron] = S.Squadrons.ownView(world, "a");
  S.applyCommands(world, "a", { squadrons: [{ kind: "remove", id: squadron.id }] }, { assess: false });
  assert.equal(S.Squadrons.nextReviewDeadline(world), 92);
  world.time = 92;
  await S.Captains.review(world, S, captains);
  assert.equal(leader.systems.sensor.active, false);
});

test("squadron directives cross bubble boundaries at finite light time and respect later commander orders", async () => {
  const world = fixture([{ drive: 1, laser: 1 }, { drive: 1, laser: 1 }, { drive: 1, laser: 1 }]);
  const [leader, remote, manual] = world.ships;
  remote.x -= 200000; manual.x -= 200000;
  world.time = 10;
  Fleet.settleBubbles(world);
  const config = { kind: "upsert", members: [leader.id, remote.id, manual.id], reviewSeconds: 30,
    blocks: [{ type: "focus-fire-cue", params: { holdFire: true } }] };
  S.applyCommands(world, "a", { squadrons: [config] }, { assess: false });
  const captains = S.Captains.createRuntime();
  const changed = await S.Captains.review(world, S, captains);
  assert.ok(changed.includes(leader.id));
  assert.equal(leader.systems.laser.enabled, false);
  assert.equal(remote.systems.laser.enabled, true);
  const due = world.time + .5 + Math.hypot(remote.x - leader.x, remote.y - leader.y) / S.RULES.lightSpeed;
  assert.equal(S.Squadrons.nextReviewDeadline(world), due);
  assert.equal(S.stepSize(world, 30), due - world.time);
  S.applyCommands(world, "a", { groups: [{ shipIds: [manual.id], systems: { laser: { enabled: true } } }] }, { assess: false });
  world.time = due - .01;
  await S.Captains.review(world, S, captains);
  assert.equal(remote.systems.laser.enabled, true);
  world.time = due + .01;
  assert.ok((await S.Captains.review(world, S, captains)).includes(remote.id));
  assert.equal(remote.systems.laser.enabled, false);
  assert.equal(manual.systems.laser.enabled, true);
  const [view] = S.observe(world, "a").squadrons;
  assert.equal(view.status.memberStatus[remote.id].linkStatus, "light-delayed");
  assert.deepEqual(view.status.memberStatus[manual.id].overriddenFields, ["laser"]);
  assert.equal(S.observe(world, "b").squadrons, undefined);
});

test("squadron mutation batches are atomic and retain queued directives across a rename", async () => {
  const world = fixture([{ drive: 1, laser: 1 }, { drive: 1, laser: 1 }]);
  const [leader, member] = world.ships, { Squadrons } = S;
  member.x -= 200000;
  world.time = 10;
  Fleet.settleBubbles(world);
  Squadrons.applyMutations(world, "a", [{ kind: "upsert", members: [leader.id, member.id],
    blocks: [{ type: "focus-fire-cue", params: { holdFire: true } }] }]);
  await S.Captains.review(world, S, S.Captains.createRuntime());
  const [sq] = world.squadrons.items, queued = structuredClone(sq.pendingDirectives);
  assert.equal(queued.length, 1);
  assert.throws(() => Squadrons.applyMutations(world, "a", [{ kind: "upsert", id: sq.id, name: "Scout" },
    { kind: "upsert", members: [member.id] }]), error => error.issues?.[0]?.path === "squadrons[1].members");
  assert.equal(world.squadrons.items[0].name, "Squadron");
  Squadrons.applyMutations(world, "a", [{ kind: "upsert", id: sq.id, name: "Scout" }]);
  assert.deepEqual(world.squadrons.items[0].pendingDirectives, queued);
  const [view] = Squadrons.ownView(world, "a");
  view.members.pop();
  assert.equal(Squadrons.ownView(world, "a")[0].members.length, 2);
  Squadrons.applyMutations(world, "a", [{ kind: "upsert", reassign: true, members: [leader.id] }]);
  assert.equal(Squadrons.ownView(world, "a")[0].leaderId, member.id);
  assert.throws(() => Squadrons.restore({ squadrons: { format: "future" } }), { code: "SAVE_SQUADRON_SCHEMA", status: 409 });
});

test("squadron capture leaves the installed capture clock alone until own pickup triggers egress", async () => {
  const world = fixture([{ drive: 2, capture: 1 }, { drive: 1, laser: 1 }]), [extractor, escort] = world.ships;
  const [{ bodyId }] = S.publicRelicSites(world);
  S.applyCommands(world, "a", { squadrons: [{ kind: "upsert", playbook: "escort-task-force",
    members: [extractor.id, escort.id], objective: { kind: "body", bodyId } }] }, { assess: false });
  const captains = S.Captains.createRuntime();
  await S.Captains.review(world, S, captains);
  assert.equal(extractor.flight.mode, "capture");
  assert.equal(extractor.flight.bodyId, bodyId);
  const module = extractor.inventory.find(m => m.type === "capture"), capture = module.captureState;
  assert.ok(capture.flight);
  world.time = 5;
  await S.Captains.review(world, S, captains);
  assert.equal(module.captureState, capture);
  assert.equal(extractor.flight.startedAt, 0);
  Object.assign(S.relics(world)[0], { kind: "carried", moduleId: module.id });
  world.time = 5.5;
  await S.Captains.review(world, S, captains);
  assert.equal(S.Squadrons.ownView(world, "a")[0].activePhase, "egress");
  assert.equal(extractor.flight.mode, "escape");
  assert.equal(escort.flight.mode, "escape");
});
test("ballistic aim extrapolates delivered contact epochs and rejects unknown, non-L0 and bearing-only evidence", async () => {
  const world = fixture([{ drive: 3, warhead: 1 }]), ship = world.ships[0];
  world.time = 10;
  contact(world, ship, "moving");
  contact(world, ship, "other-layer", { layer: 1 });
  contact(world, ship, "bearing-only", { kind: "bearing", bearing: .1, x: undefined, y: undefined });
  contact(world, ship, "not-yet", { deliveredAt: world.time + 1 });
  const request = { shipId: ship.id, contactId: "moving", arriveAt: 90, burnSeconds: 20,
    terminalStrike: { fuseMaxAge: 20 }, terminalLeadSeconds: 12 };
  const enemy = world.ships.find(hull => hull.side === "b");
  const original = S.ballisticAim(world, "a", request);
  assert.equal(original.status, "solved");
  assert.equal(S.validateCommands(world, "a", { groups: [{ shipIds: [ship.id], flight: original.flight }] }).valid, true);
  Object.defineProperty(enemy, "x", { get() { assert.fail("enemy truth is not a planning input"); } });
  const aim = await S.ballisticAimAsync(world, "a", request);
  assert.deepEqual(aim, original);
  assert.equal(aim.basis, "own-delivered-contact-constant-velocity");
  assert.equal(aim.contactId, `fleet:${JSON.stringify([ship.id, "moving"])}`);
  assert.equal(aim.localContactId, "moving");
  assert.equal(aim.contactAgeSeconds, 4);
  assert.equal(aim.positionSigmaKm, .3);
  assert.deepEqual(aim.projectedTarget, { x: originX + 164, y: originY - 41, vx: 2, vy: -.5, layer: 0, at: 90 });
  assert.ok(aim.arrivalMissKm <= 1);
  assert.equal(aim.coastSeconds, 48);
  assert.equal(aim.terminalStartsAt, 78);
  assert.deepEqual(aim.flight.legs.map(leg => leg.mode), ["burn", "coast", "strike"]);
  const strike = aim.flight.legs[2];
  assert.equal(strike.arm, "terminal");
  assert.equal(strike.terminalThrust, "if-needed");
  assert.equal(strike.fuseMaxAge, 20);
  assert.equal(strike.timeout, 27);
  assert.doesNotThrow(() => Commands.validate(aim.flight, Commands.flight));
  for (const [id, problem] of [["missing", "UNKNOWN"], ["not-yet", "UNKNOWN"],
    ["other-layer", "LAYER"], ["bearing-only", "UNRANGED"]]) {
    assert.throws(() => S.ballisticAim(world, "a", { ...request, contactId: id }), e =>
      e.issues?.some(issue => issue.code === `BALLISTIC_CONTACT_${problem}` && issue.path === "contactId"));
  }
});

test("solved plots separate conditional blast-scale uncertainty from route feasibility", () => {
  const world = fixture([{ drive: 3, warhead: 1 }, ...Array.from({ length: 6 }, () => ({ sensor: 1 }))]);
  const [missile, observer, ...others] = world.ships;
  const replacements = others.slice(0, 3);
  for (const [i, hull] of others.slice(0, 5).entries())
    Object.assign(hull, { x: originX - 100 * (i + 1), y: originY, layer: i === 3 ? 1 : 0 });
  const origin = { observerId: observer.id, trackId: "moving" };
  world.time = 9;
  contact(world, missile, "moving", { origin, lastOwnEchoAt: 3 });
  world.time = 10;
  contact(world, missile, "moving", { origin });
  const request = { shipId: missile.id, contactId: "moving", arriveAt: 90, burnSeconds: 20 };
  const direct = S.ballisticAim(world, "a", request);
  assert.equal(direct.solved, true);
  assert.deepEqual(direct.terminalEvidence, {
    observerId: observer.id, observerAlive: true, observationAgeSeconds: 4, currentSigmaKm: .3,
    projectedSigmaAtArrivalKm: Commands.strikePositionSigma({ epoch: 8, positionSigma: .3, velocitySigma: .01 }, 90),
    conditional: true, projectionBasis: "no-fresh-update", blastRadiusKm: 12, sigmaVsBlast: "exceeds-blast",
    lastOwnEchoAgeSeconds: 7, replacementObservers: replacements.map((hull, i) =>
      ({ shipId: hull.id, distanceKm: Math.hypot((i + 1) * 100 + 4, 1) })),
  });
  observer.alive = false;
  const salvo = S.coordinateSalvo(world, "a", { target: { contactId: "moving" }, arriveAt: 90,
    entries: [{ shipId: missile.id }, { shipId: replacements[0].id, role: "sensor", sensorMode: "active", arrivalOffsetSeconds: -75 }] });
  assert.equal(salvo.solved, true, JSON.stringify(salvo.timing));
  assert.deepEqual(salvo.timing[0].terminalEvidence, { ...direct.terminalEvidence, observerAlive: false });
  assert.equal(salvo.timing[1].terminalEvidence.sigmaVsBlast, "within-blast");
  assert.equal(salvo.timing[1].terminalEvidence.observerAlive, false);
  assert.equal(salvo.timing[0].arrivalMissKm, direct.arrivalMissKm);
});

test("Rematch #2 uses the same delivered address for inspection, aim, salvo, approach and orders", () => {
  const Play = require("../play-state.js");
  const world = fixture([{ drive: 1 }, { drive: 3, sensor: 1, laser: 1, deceiver: 1, warhead: 1 },
    { drive: 1 }, { sensor: 1 }, { sensor: 1 }], ["a-10", "a-5", "a-8", "a-6", "a-12", "a-spare"]);
  const [owner, recipient, , origin, isolated] = world.ships;
  isolated.x -= 400000;
  world.time = 10; Fleet.settleBubbles(world);
  const id = "contact-a-1-7", canonical = 'fleet:["a-6","contact-a-1-7"]';
  const memberFleet = 'fleet:["a-8","contact-a-1-7"]', memberReceiver = 'receiver:["a-8","contact-a-1-7"]';
  contact(world, origin, id, { origin: { observerId: origin.id, trackId: id } });
  const view = () => Play.commander(S.observe(world, "a"));
  assert.equal(view().own.find(s => s.id === recipient.id).contactPictureOwnerId, owner.id);
  const aim = contactId => S.ballisticAim(world, "a", { shipId: recipient.id, contactId, arriveAt: 90, burnSeconds: 20 });
  const salvo = contactId => S.coordinateSalvo(world, "a", { target: { contactId }, arriveAt: 90,
    entries: [{ shipId: recipient.id }] });
  const orders = targetId => ({ groups: [{ shipIds: [recipient.id],
    flight: { mode: "strike", contactId: targetId, horizon: 60 },
    systems: { sensor: { mode: "track", targetId }, laser: { mode: "track", targetId },
      deceiver: { mode: "track", effect: "jam", targetId } },
    moduleMissions: { [recipient.inventory.find(m => m.type === "deceiver").id]: { mode: "track", targetId } },
  }] });
  const preview = { start: 10, end: 70, horizon: 60, paths: [] };
  for (const ref of [id, memberFleet, memberReceiver, canonical]) {
    const picture = view();
    assert.equal(Play.inspect(picture, { kind: "contact", shipId: recipient.id, id: ref, facet: "full" }).data[0].id, id);
    assert.equal(aim(ref).contactId, canonical);
    assert.equal(salvo(ref).target.contactId, canonical);
    assert.equal(Play.compactAgentPreview(preview, { view: picture, command: orders(ref),
      approach: { contactId: ref, shipIds: [recipient.id] } }).approachPlot.rows[0].reference, canonical);
    assert.equal(S.validateCommands(world, "a", orders(ref), { assess: false }).valid, true);
  }
  contact(world, isolated, id, { origin: { observerId: isolated.id, trackId: id }, x: originX + 8000 });
  const picture = view();
  const candidates = Play.contactLookup(picture, id).acceptedForms;
  assert.deepEqual(candidates, ['fleet:["a-12","contact-a-1-7"]', canonical]);
  for (const call of [() => aim(id), () => salvo(id), () => Play.inspect(picture, { kind: "contact", id })])
    assert.throws(call, e => {
      assert.deepEqual(e.issues[0].candidates, candidates);
      assert.deepEqual(e.issues[0].acceptedForms, candidates);
      return true;
    });
  assert.equal(S.validateCommands(world, "a", orders(id), { assess: false }).valid, true,
    "Recipient-local bare IDs remain usable even when the fleet union is ambiguous.");
  for (const ref of [memberFleet, memberReceiver, canonical]) {
    assert.equal(aim(ref).contactId, canonical);
    const isolatedResult = Play.contactLookup(picture, ref, isolated.id).acceptedForms;
    assert.deepEqual(isolatedResult, [candidates[0]]);
    assert.throws(() => Play.inspect(picture, { kind: "contact", shipId: isolated.id, id: ref, facet: "full" }),
      e => e.issues[0].acceptedForms[0] === candidates[0]);
    assert.throws(() => S.validateCommands(world, "a", { groups: [{ shipIds: [isolated.id],
      systems: { sensor: { mode: "track", targetId: ref } } }] }, { assess: false }),
      e => e.issues.some(issue => issue.acceptedForms?.[0] === candidates[0]));
  }
});

test("capture, intercept, strike and inspection resolve the same receiver-delivered cargo fix", () => {
  const Play = require("../play-state.js");
  const world = fixture([{ drive: 3, warhead: 1, capture: 1 }, { sensor: 1 }]), [ship, peer] = world.ships;
  world.time = 10; Fleet.settleBubbles(world);
  const id = "cargo-local", origin = { observerId: ship.id, trackId: id };
  const address = `receiver:${JSON.stringify([peer.id, id])}`;
  Fleet.ensure(ship).survey = { mobile: { tracks: [{ id, lastReceivedAt: 9, deliveredAt: 10,
    fix: { kind: "mobile", x: ship.x + 30, y: ship.y, vx: ship.vx, vy: ship.vy, epoch: 9, origin } }] } };
  for (const ref of [id, address, `fleet:${JSON.stringify([ship.id, id])}`]) {
    for (const mode of ["capture", "intercept", "strike"]) {
      const flight = { mode, cargoId: ref, ...(mode === "strike" ? { horizon: 60 } : {}) };
      const command = { groups: [{ shipIds: [ship.id], flight }] };
      assert.equal(S.validateCommands(world, "a", command, { assess: false }).valid, true);
    }
    const selected = Play.inspect(Play.commander(S.observe(world, "a")), { kind: "contact", facet: "full", shipId: ship.id, id: ref });
    assert.equal(selected.data[0].id, id);
    assert.equal(selected.data[0].kind, "cargo");
  }
  S.applyCommands(world, "a", { groups: [{ shipIds: [ship.id],
    flight: { mode: "strike", cargoId: address, horizon: 60 } }] }, { assess: false });
  const Intercept = require("../system-intercept.js");
  Intercept.guide(ship, ship.flight, world.bodies, world.time, S.guidanceContacts(world, ship), S.interceptAPI(world));
  assert.equal(ship.interceptPlan.execution.arming.armedAt, 10);
  assert.equal(ship.interceptPlan.execution.arming.pendingEvidence.localContactId, id);
});

test("ballistic loft clears an occluding body and can solve either side of the chord", async () => {
  const world = fixture([{ drive: 3, warhead: 1 }]), ship = world.ships[0];
  Object.assign(ship, { x: -40, y: 0, vx: 0, vy: 0 });
  const [primary, ...otherBodies] = world.bodies;
  world.bodies = [{ ...primary, radius: 20, mu: 43.86 }, ...otherBodies];
  const request = { shipId: ship.id, point: { x: 40, y: 0 }, arriveAt: 120, burnSeconds: 4,
    minClearanceKm: 2, toleranceKm: .05 };
  const direct = S.ballisticAim(world, "a", { ...request, loftSide: "direct" });
  assert.equal(direct.status, "surface-blocked");
  assert.equal(direct.limitingConstraint, "body-blocked");
  assert.equal(direct.blockedBodyId, primary.id);
  assert.equal(direct.flight, undefined);
  let right;
  for (const loftSide of ["auto", "left", "right"]) {
    const aim = S.ballisticAim(world, "a", { ...request, loftSide });
    assert.equal(aim.status, "solved");
    assert.equal(aim.lofted, true);
    if (loftSide !== "auto") assert.equal(aim.loftSide, loftSide);
    assert.equal(Math.sign(aim.flight.legs[0].heading), aim.loftSide === "left" ? 1 : -1);
    assert.ok(aim.surfaceClearance.km >= 2 && aim.arrivalMissKm <= .05);
    assert.equal(aim.surfaceClearance.bodyId, primary.id);
    assert.ok(aim.search.trials < 85);
    if (loftSide === "right") right = aim.flight;
  }
  const vacuum = S.ballisticAim({ ...world, bodies: world.bodies.map(body => ({ ...body, mu: 0 })) }, "a", request);
  assert.equal(vacuum.solved, false, "Without public gravity, the single boost cannot bend around the surface.");
  const command = { groups: [{ shipIds: [ship.id], flight: right }] };
  assert.equal(S.validateCommands(world, "a", command).valid, true);
  S.applyCommands(world, "a", command);
  await S.advance(world, 120);
  assert.equal(world.time, 120);
  const arrived = world.ships.find(hull => hull.id === ship.id);
  assert.ok(arrived.alive && Math.hypot(arrived.x - 40, arrived.y) < .1);
  assert.ok(world.history[ship.id].some(row => row.time > 40 && row.y < -30));
});

test("coordinate salvo installs staggered cold flights and synchronized off-angle support in a live window", async () => {
  const world = fixture([{ drive: 3, shield: 1, warhead: 1 }, { drive: 3, warhead: 1 }, { drive: 3, warhead: 1 },
    { drive: 1, sensor: 1 }, { drive: 1, sensor: 1 }, { drive: 1, deceiver: 1 }]);
  const [vanguard, dart1, dart2, passive, active, jammer, reserve] = world.ships;
  for (const [hull, x, y] of [[passive, -500, 300], [active, -400, -350], [jammer, -300, -170]])
    Object.assign(hull, { x: originX + x, y: originY + y, vx: 0, vy: 0 });
  const target = { x: originX, y: originY };
  const request = { target: { point: target }, arriveAt: 80, burnSeconds: 20, entries: [
    { shipId: vanguard.id, role: "vanguard", arrivalOffsetSeconds: -4, shieldHeading: "target", terminalStrike: true },
    { shipId: dart1.id, role: "striker" },
    { shipId: dart2.id, arrivalOffsetSeconds: 3, burnSeconds: 22 },
    { shipId: passive.id, role: "sensor", sensorMode: "passive" },
    { shipId: active.id, role: "sensor", sensorMode: "active", sensorWidthRad: .2 },
    { shipId: jammer.id, role: "jammer", jamTarget: true },
  ] };
  const result = await S.coordinateSalvoAsync(world, "a", request);
  const { arriveAt: _, ...automatic } = request;
  const searched = await S.coordinateSalvoAsync(world, "a", automatic);
  assert.equal(searched.solved, true, JSON.stringify(searched.timing));
  assert.ok(searched.arriveAt < result.arriveAt);
  const verified = S.coordinateSalvo(world, "a", { ...automatic, arriveAt: searched.arriveAt });
  assert.deepEqual(searched, verified);
  assert.ok(searched.timing.slice(3).every(row => row.supportWindow.from + 10 === row.arriveAt));
  const bounded = S.coordinateSalvo(world, "a", { ...automatic, window: { earliestAt: 79.99, latestAt: 80.01 } });
  assert.equal(bounded.arriveAt, 80);
  assert.equal(bounded.solved, true);
  assert.throws(() => S.coordinateSalvo(world, "a", { ...request, coastSeconds: 30 }), error =>
    error.issues?.some(issue => issue.code === "SALVO_CLOCK"));
  assert.equal(result.solved, true, JSON.stringify(result.timing));
  const mobileSupport = S.coordinateSalvo(world, "a", { ...request,
    entries: [{ shipId: jammer.id, role: "jammer", burnSeconds: 30 }] });
  assert.equal(mobileSupport.solved, true);
  assert.ok(mobileSupport.command.groups[0].flight && mobileSupport.command.groups[0].systems.deceiver);
  assert.deepEqual(result.timing.slice(0, 3).map(row => [row.arriveAt, row.coastSeconds]), [[76, 41], [80, 60], [83, 61]]);
  assert.ok(result.timing.slice(0, 3).every(row => row.arrivalMissKm <= 1 && row.surfaceClearance.km >= .1));
  assert.deepEqual(result.command.continue, [reserve.id]);
  const [shielded, ...rest] = result.command.groups;
  assert.equal(shielded.systems.shield.enabled, true);
  assert.ok(Math.abs(shielded.systems.shield.heading) < .02);
  assert.equal(shielded.flight.legs.at(-1).contactId, "nearest-contact");
  assert.ok(rest.slice(2).every(group => !group.flight));
  assert.ok(rest[2].systems.sensor.heading < 0 && rest[3].systems.sensor.heading > 0);
  for (const part of [rest[2].systems.sensor, rest[3].systems.sensor, rest[4].systems.deceiver]) {
    assert.equal(Combat.scheduleOn(part.schedule, 69.5), false);
    assert.equal(Combat.scheduleOn(part.schedule, 80), true);
    assert.equal(Combat.scheduleOn(part.schedule, 90), false);
  }
  const standing = [passive, active, jammer].map(hull => structuredClone(hull.flight));
  const command = JSON.parse(JSON.stringify(result.command));
  Commands.validate(command, Commands.command);
  assert.equal(S.validateCommands(world, "a", command).valid, true);
  S.applyCommands(world, "a", command);
  assert.deepEqual([passive, active, jammer].map(hull => hull.flight), standing);
  assert.equal(active.systems.sensor.active, true);
  assert.equal(passive.systems.sensor.active, false);
  assert.equal(jammer.systems.deceiver.effect, "jam");
  await S.advance(world, 83);
  assert.equal(world.time, 83, JSON.stringify(world.outcome ?? world.lastAdvance));
  for (const [hull, at] of [[vanguard, 76], [dart1, 80], [dart2, 83]]) {
    const latest = world.ships.find(ship => ship.id === hull.id);
    const state = world.history[hull.id].findLast(row => row.time <= at);
    assert.ok(state && Math.hypot(state.x + state.vx * (at - state.time) - target.x,
      state.y + state.vy * (at - state.time) - target.y) < 1.5, JSON.stringify({ at, state }));
    assert.equal(latest.alive, true);
  }
  const unresolved = S.coordinateSalvo(world, "a", { ...request, arriveAt: 150,
    entries: [{ shipId: dart1.id, maxPower: 0 }, { shipId: reserve.id, role: "sensor" }] });
  assert.equal(unresolved.solved, false);
  assert.equal(unresolved.command, undefined);
  assert.equal(unresolved.timing[0].issues[0].code, "BALLISTIC_ARRIVAL_MISS");
  assert.equal(unresolved.timing[1].issues[0].code, "SALVO_SUPPORT_HARDWARE");
});

test("early ballistic and salvo arrivals report deficits and a working suggested arrival", () => {
  const world = fixture([{ drive: 3, warhead: 1 }, { drive: 2, warhead: 1 }]), [lead, dart] = world.ships;
  contact(world, lead, "moving");
  const request = { target: { contactId: "moving" }, arriveAt: 25,
    entries: [{ shipId: lead.id }, { shipId: dart.id }] };
  const result = S.coordinateSalvo(world, "a", request);
  assert.equal(result.solved, false);
  assert.equal(result.limitingHull, lead.id);
  assert.ok(result.timing.every(row => row.arrivalMissKm > 1 && row.limitingConstraint === "too-fast-for-window"));
  assert.ok(result.suggestedArriveAt > request.arriveAt);
  assert.equal(S.coordinateSalvo(world, "a", { ...request, arriveAt: result.suggestedArriveAt }).solved, true);
  const aimRequest = { shipId: lead.id, ...request.target, arriveAt: request.arriveAt };
  const aim = S.ballisticAim(world, "a", aimRequest);
  assert.equal(aim.status, "no-solution-in-search");
  assert.equal(aim.limitingConstraint, "too-fast-for-window");
  assert.ok(aim.suggestedArriveAt > request.arriveAt);
  assert.equal(S.ballisticAim(world, "a", { ...aimRequest, arriveAt: aim.suggestedArriveAt }).solved, true);
  lead.vx = S.RULES.maxSpeed - 1;
  const beyondCap = { shipId: lead.id, point: { x: lead.x + 18000, y: lead.y }, arriveAt: 25 };
  const capped = S.ballisticAim(world, "a", beyondCap);
  assert.equal(capped.limitingConstraint, "max-speed-cap");
  assert.equal(S.ballisticAim(world, "a", { ...beyondCap, arriveAt: capped.suggestedArriveAt }).solved, true);
});

test("ballistic recovery verifies a later window at normal flight resolution", () => {
  const world = fixture([{ drive: 3, warhead: 1 }]), [lead] = world.ships;
  const longShot = { shipId: lead.id, point: { x: lead.x + 5500, y: lead.y }, arriveAt: 100 };
  const long = S.ballisticAim(world, "a", longShot);
  assert.ok(long.suggestedArriveAt > 180);
  const verified = S.ballisticAim(world, "a", { ...longShot, arriveAt: long.suggestedArriveAt });
  assert.equal(verified.solved, true);
  assert.ok(verified.arrivalMissKm <= 1);
});

test("coordinate salvo spools a layer-1 breach hull before a synchronized layer-0 pass", async t => {
  const world = fixture([{ drive: 3, shield: 1, warhead: 1 }, { drive: 3, warhead: 1 }]), [lead, breacher] = world.ships;
  Object.assign(breacher, { layer: 1, x: (originX - 700) / 4, y: (originY + 40) / 4, vx: 2.5, vy: 0 });
  const point = { x: originX, y: originY };
  const entries = [
    { shipId: lead.id, role: "vanguard", offsetSeconds: -2, shieldHeading: "target" },
    { shipId: breacher.id, role: "breach", toLayer: 0, leadSeconds: 2 },
  ];
  const salvo = S.coordinateSalvo(world, "a", { target: { point }, window: { earliestAt: 75.15, latestAt: 100 }, entries });
  assert.equal(salvo.solved, true, JSON.stringify(salvo.timing));
  const spool = require("../module-physics.js").BREACH_SPOOL_SECONDS;
  const [vanguard, breach] = salvo.timing;
  assert.equal(vanguard.arriveAt, breach.arriveAt - 2);
  assert.equal(breach.emergenceAt, vanguard.arriveAt);
  assert.equal(breach.spoolStartsAt, breach.emergenceAt - spool);
  assert.ok(breach.arrivalMissKm <= 1);
  const flight = salvo.command.groups[1].flight;
  assert.deepEqual(flight.legs.map(leg => leg.mode), ["burn", "coast", "breach-intercept"]);
  Commands.validate(salvo.command, Commands.command);
  assert.equal(S.validateCommands(world, "a", salvo.command, { assess: false }).valid, true);
  const path = S.preview(world, "a", salvo.command, { horizon: salvo.arriveAt, mandatorySafety: false })
    .paths.find(row => row.id === breacher.id);
  const emergence = path.points.find(p => p.layer === 0);
  assert.ok(Math.abs(emergence?.time - breach.emergenceAt) < 1e-8, JSON.stringify(path.failure ?? path.points.at(-1)));
  const atPass = path.points.at(-1);
  assert.ok(Math.hypot(atPass.x - point.x, atPass.y - point.y) < 1.5, JSON.stringify(atPass));
  const B = require("../system-battle.js");
  t.after(() => B.discard(world));
  S.applyCommands(world, "a", salvo.command, { assess: false });
  await B.enter(world, S, [[lead.id], [breacher.id]]);
  await B.advance(world, S, salvo.arriveAt);
  if (world.time < salvo.arriveAt) await B.advance(world, S, salvo.arriveAt - world.time);
  assert.ok(Math.abs(breacher.lastTranslation?.time - breach.emergenceAt) < 1e-8,
    JSON.stringify(breacher.flightProgress));
  assert.equal(breacher.layer, 0);
  assert.ok(Math.abs(world.time - salvo.arriveAt) < 1e-8);
  assert.ok(Math.hypot(breacher.x - point.x, breacher.y - point.y) < 1.5, JSON.stringify({
    now: world.time, at: breach.arriveAt, x: breacher.x, y: breacher.y, vx: breacher.vx, vy: breacher.vy, flight: breacher.flightProgress,
  }));
});

test("salvo breach contact must be a ranged designation delivered to the breacher", () => {
  const world = fixture([{ drive: 3, shield: 1, warhead: 1 }, { drive: 3, warhead: 1 }]), [lead, breacher] = world.ships;
  Object.assign(breacher, { layer: 1, x: (originX - 700) / 4, y: (originY + 40) / 4, vx: 2.5, vy: 0 });
  contact(world, lead, "foreign");
  const request = { target: { contactId: "foreign" }, arriveAt: 80, entries: [{ shipId: lead.id },
    { shipId: breacher.id, role: "breach", leadSeconds: 2 }] };
  const absent = S.coordinateSalvo(world, "a", request);
  assert.equal(absent.timing[1].issues[0].code, "SALVO_BREACH_CONTACT");
  contact(world, breacher, "local");
  const salvo = S.coordinateSalvo(world, "a", { ...request, target: { contactId: "local" } });
  assert.equal(salvo.solved, true, JSON.stringify(salvo.timing));
  assert.equal(salvo.command.groups[1].flight.legs.at(-1).contactId, "local");
  assert.equal(S.validateCommands(world, "a", salvo.command, { assess: false }).valid, true);
});

test("own strikeTimeline orders installed passes, arming and track freshness without enemy state", () => {
  const Play = require("../play-state.js");
  const world = fixture([{ drive: 2, warhead: 1 }, { drive: 2, warhead: 1, shield: 1 },
    { drive: 2, warhead: 1 }, { drive: 1, sensor: 1 }]);
  const [dart, lead, breach, sensor] = world.ships;
  world.time = 20;
  for (const [hull, gap, age, arm] of [[dart, 100, 8, "terminal"], [lead, 50, 4, "immediate"]]) {
    Object.assign(hull, { x: originX - gap, y: originY, vx: 10, vy: 0 });
    const id = `track-${hull.id}`;
    contact(world, hull, id, { vx: 0, vy: 0, measurementEpoch: world.time - age });
    hull.flight = { mode: "strike", contactId: id, arm };
  }
  lead.systems.shield.enabled = true;
  lead.interceptPlan = { target: { id: lead.flight.contactId }, execution: { arming: { armedAt: 19, shipId: lead.id } } };
  Object.assign(breach, { layer: 1, x: (originX - 120) / 4, y: originY / 4, vx: 5, vy: 0,
    flight: { mode: "breach-intercept", toLayer: 0, point: { x: originX, y: originY } },
    flightProgress: { status: "running", breachSpool: { startedAt: 14, fromLayer: 1, toLayer: 0 } } });
  Object.assign(sensor.systems.sensor, { mode: "fixed", heading: 0, width: Math.PI, active: true,
    schedule: { phase: 15, period: 20, duty: .5 } });
  const foe = world.ships.find(hull => hull.side === "b");
  foe.flight = { mode: "strike", contactId: "hidden-foe-order" };
  const inspect = () => Play.inspect(Play.commander(S.observe(world, "a")), { kind: "flight", facet: "strikes" });
  const { data } = inspect();
  assert.deepEqual(data.strikeTimeline.map(row => [row.shipId, row.mode, row.etaSeconds, row.shielded, row.armed,
    row.armMode, row.trackAgeSeconds, row.sensorCoverage]), [
    [lead.id, "strike", 5, true, true, "immediate", 4, true],
    [dart.id, "strike", 10, false, false, "terminal", 8, true],
    [breach.id, "breach-intercept", 12, false, false, "terminal", null, true],
  ]);
  assert.equal(data.total, 3);
  assert.ok(Buffer.byteLength(JSON.stringify(data)) < 4096);
  sensor.systems.sensor.schedule.phase = 5;
  assert.ok(inspect().data.strikeTimeline.every(row => row.sensorCoverage === false));
});

test("salvo service round-trips the finite commander request and returns an ordinary command", async t => {
  const fs = require("node:fs/promises"), { randomUUID } = require("node:crypto");
  const { createSystemService } = require("../system-service.cjs"), { atomicJSON } = require("../durable-store.cjs");
  const { initialize, playerRuntime } = require("../system-acp-player.cjs");
  const logDir = `.test-ballistic-salvo-${randomUUID()}`;
  await fs.mkdir(logDir);
  const model = { ...S, deploy(w, side, plan, prepared) {
    S.deploy(w, side, plan, prepared);
    if (w.phase === "planning") for (const hull of w.ships) if (hull.side === "a")
      Object.assign(hull, { layer: 0, x: originX, y: originY + 100, vx: 5, vy: 0 });
  } };
  const service = createSystemService({ logDir, atomicJSON, liveReplay: false, model });
  t.after(async () => { await service.close(); await fs.rm(logDir, { recursive: true, force: true }); });
  const match = await service.create({ seed: 1573, scenario: "skirmish-v1", controllers: { a: "external", b: "external" } });
  const call = (side, action = "", body) => service.request(match.matchId, match.players[side].token, action, body);
  for (const side of ["a", "b"]) await call(side, "deploy", { plan: (await call(side)).plan });
  const planning = await call("a"), hull = planning.own.find(ship => ship.layer === 0);
  const { time, turn } = planning;
  const args = { target: { point: { x: hull.x + 450, y: hull.y } }, arriveAt: time + 80, entries: [{ shipId: hull.id }] };
  const wire = Commands.wireSchema(Commands.coordinateSalvo);
  assert.doesNotThrow(() => Commands.validate(JSON.parse(JSON.stringify(args)), wire));
  assert.throws(() => Commands.validate({ ...args, entries: [{ ...args.entries[0], maxPower: NaN }] }, wire));
  const result = JSON.parse(JSON.stringify(await call("a", "salvo", { turn, request: args })));
  assert.equal(result.solved, true);
  assert.deepEqual(result.command.groups[0].shipIds, [hull.id]);
  assert.doesNotThrow(() => Commands.validate(result.command, Commands.command));
  await assert.rejects(call("a", "salvo", { turn: turn + 1, request: args }), /Stale/);
  await assert.rejects(call("a", "salvo", { turn, request: { ...args, target: { ...args.target, bodyId: "cinder" } } }),
    error => error.code === "INVALID_COMMAND" && error.issues[0].path.startsWith("salvo.target"));
  const aim = await call("a", "ballistic", { turn, request: { ...args.target, shipId: hull.id, arriveAt: args.arriveAt } });
  assert.deepEqual(aim.flight, result.command.groups[0].flight);
  const playerFile = `${logDir}/player.json`, dir = `${logDir}/commander`;
  await atomicJSON(playerFile, { url: "http://127.0.0.1:1", matchId: match.matchId, ...match.players.a });
  await initialize({ dir, playerFile, model: "test" });
  let toolRoundTrip;
  const untouched = planning.own.find(ship => ship.id !== hull.id && ship.alive);
  assert.ok(untouched);
  const runtime = playerRuntime(dir, {
    request: async (url, options) => {
      const action = url.split(`/matches/${match.matchId}`)[1].slice(1);
      assert.ok(["", "salvo", "ballistic"].includes(action), "Read-only tools must not issue orders.");
      return Response.json(await call("a", action, options.body && JSON.parse(options.body)));
    },
    provider: { async run({ tools }) {
      const { snapshotId } = await tools.situation.call({});
      const strikes = await tools.inspect.call({ snapshotId, kind: "flight", facet: "strikes" });
      assert.deepEqual(strikes.data.strikeTimeline, []);
      const input = { snapshotId, ...args };
      Commands.validate(input, tools.coordinate_salvo.inputSchema);
      const plan = await tools.coordinate_salvo.call(input);
      const initial = await tools.orders.call({ snapshotId, stage: true,
        changes: [{ hulls: [untouched.id], actions: [{ action: "coast" }] }] });
      const staged = await tools.coordinate_salvo.call({ ...input, stage: true });
      const locked = await tools.read_draft.call({ draftId: staged.draftId, facet: "input" });
      const precise = await tools.ballistic_aim.call({ snapshotId, ...args.target, shipId: hull.id, arriveAt: args.arriveAt,
        stage: true, lockCaptainFlight: false });
      const draft = await tools.read_draft.call({ draftId: staged.draftId, facet: "input" });
      const failed = await tools.coordinate_salvo.call({ ...input, arriveAt: time + 1, stage: true });
      const afterFailure = await tools.read_draft.call({ draftId: staged.draftId, facet: "input" });
      toolRoundTrip = { plan, precise, initial, staged, locked, draft, failed, afterFailure };
    } },
  });
  try { await runtime.step(); } finally { await runtime.close(); }
  assert.equal(toolRoundTrip?.plan.ordersIssued, false);
  assert.deepEqual(toolRoundTrip.plan.command, result.command);
  assert.deepEqual(toolRoundTrip.precise.flight, aim.flight);
  const { initial, staged, precise, locked, draft, failed, afterFailure } = toolRoundTrip;
  assert.equal(staged.staged, true);
  assert.equal(staged.command.groups[0].flight.captainFlightLock, "until-pass");
  assert.equal(locked.input.command.groups.find(group => group.shipIds.includes(hull.id)).flight.captainFlightLock, "until-pass");
  assert.equal(staged.draftId, initial.draftId);
  assert.equal(staged.revision, initial.revision + 1);
  assert.equal(staged.sealed, false);
  assert.deepEqual(staged.next.arguments, { draftId: staged.draftId, snapshotId: staged.snapshotId });
  assert.equal(precise.staged, true);
  assert.equal(precise.revision, staged.revision + 1);
  assert.equal(precise.validationRequired, true);
  assert.equal(failed.staged, false);
  assert.equal(failed.draftId, undefined);
  assert.deepEqual(afterFailure, draft);
  assert.equal(draft.input.command.groups.find(group => group.shipIds.includes(untouched.id)).flight.mode, "coast");
  assert.deepEqual(draft.input.command.groups.find(group => group.shipIds.includes(hull.id)).flight, aim.flight);
  assert.equal((await call("a")).submitted, false);
  assert.deepEqual((await call("a")).own.map(ship => ship.flight), planning.own.map(ship => ship.flight));
});
