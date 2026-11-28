"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const Plans = require("../fair-plans.js");
const Fair = require("../fair-combat.js");

function freeze(value) {
  if (value && typeof value === "object") {
    Object.values(value).forEach(freeze);
    Object.freeze(value);
  }
  return value;
}

function contact(id, x, y, overrides = {}) {
  return {
    id, kind: "track", ranged: true, x, y, vx: 0, vy: 2, epoch: 2,
    receivedAt: 2.5, deliveredAt: 2.5, positionSigma: 1,
    ...overrides,
  };
}

function packet(tracks = [], overrides = {}) {
  return {
    own: { id: "own", team: "enemy", x: 380, y: -100, vx: -160 / 42, vy: 100 / 42, mass: 18, maxDriveForce: 2.4 },
    tracks, time: 3, physics: { mu: 900, c: 80, maxSpeed: 18 },
    prior: Fair.PUBLIC_PRIOR, controller: { type: "guided", cadence: 0.5 },
    payloads: [], ...overrides,
  };
}

function customDefense(modules, extras = {}) {
  return {
    id: "custom-defense", name: "Custom defense",
    budgetPoints: Plans.vehicleCost({ modules, ...extras }),
    units: [{ id: "objective", objective: true, placement: "fleet", modules, ...extras }],
  };
}

function customAttack(modules) {
  return { id: "custom-attack", name: "Custom attack", units: [{ id: "craft", modules }] };
}

test("any implemented module is purchasable by either team with identical price and physics", () => {
  const names = Object.keys(Plans.MODULE_COSTS);
  const counts = Object.fromEntries(names.map(name => [name, 1]));
  const total = Plans.vehicleCost({ modules: counts });
  const config = Fair.createScenario(customDefense(names), customAttack(counts), { attackBudgetPoints: total });
  const [defender, attacker] = config.bodies;
  assert.deepEqual(defender.modules, attacker.modules);
  for (const body of config.bodies) {
    assert.deepEqual([body.hullMass, body.radius, body.signature], [0, 1.2, 0.3], "version-15 hulls are massless bundles");
    assert.ok(body.modules.some(module => module.type === "laser"));
    assert.ok(body.modules.some(module => module.type === "shield"));
    for (const module of body.modules) {
      assert.equal(module.mass, Plans.MODULE_PHYSICS[module.type].mass);
      assert.equal(module.hp, Plans.MODULE_PHYSICS[module.type].hp);
    }
  }
  for (const side of ["defender", "attacker"]) assert.equal(config.resourceLedger[side].spentPoints, total);
  assert.equal(Plans.vehicleCost({ modules: ["hull", { type: "drive", count: 1 }, "sensor", "warhead"] }), 4);
  assert.throws(() => Plans.moduleCounts(["hull", "constructor"]), /Invalid module/);
  assert.throws(() => Plans.moduleCounts(JSON.parse('{"__proto__":{"hull":1}}')), /Invalid module/);
});

test("attached payload purchases conserve the exact recursive points and physical mass", () => {
  const config = Fair.createScenario(Plans.DEFENSE_PLANS[2], Plans.ATTACK_PLANS[0]);
  const carrier = config.bodies.find(body => body.team === "friendly");
  const payload = carrier.payloads[0].body;
  const bill = config.resourceLedger.defender.bodies[0];
  const mass = body => body.hullMass + body.modules.reduce((sum, module) => sum + module.mass, 0);
  assert.equal(bill.points, 14);
  assert.equal(bill.payloads[0].points, 6);
  assert.equal(bill.attachedMass, 9, "nine paid modules at unit mass");
  assert.equal(bill.attachedMass, mass(carrier) + mass(payload));
  assert.equal(bill.payloads[0].attachedMass, mass(payload));
  assert.equal(bill.attachedMass - mass(payload), 4);
  assert.equal(bill.maxDriveForce, Plans.driveRatedForce(1), "a reserved drive is not a free carrier drive");
  assert.equal(config.bodies.some(body => body.id === payload.id), false, "payload is not predeployed");
  assert.equal(payload.team, carrier.team);
  assert.deepEqual([payload.hullMass, payload.radius], [carrier.hullMass, carrier.radius]);
  assert.equal(config.resourceLedger.attacker.spentPoints, 7);
  assert.equal(config.resourceLedger.attacker.unspentPoints, 0);
  const control = Fair.createScenario(Plans.DEFENSE_PLANS[2], Plans.ATTACK_PLANS[0], { noDefense: true });
  assert.deepEqual(config.bodies, control.bodies);
  assert.ok(Object.isFrozen(Plans.DEFENSE_PLANS[2].units[0].payloads));
});

test("sealed fleet truth never changes public-prior launch motion or attack hardware pointing", () => {
  const build = truthSeed => Fair.createScenario(Plans.DEFENSE_PLANS[3], Plans.ATTACK_PLANS[1], { seed: 19, truthSeed, prior: Fair.PUBLIC_PRIOR });
  const first = build(1), second = build(2);
  assert.notDeepEqual(first.fairStudy.truthDebug.initialFleetPose, second.fairStudy.truthDebug.initialFleetPose);
  const attackers = config => config.bodies.filter(body => body.team === "enemy");
  assert.deepEqual(attackers(first), attackers(second));
  const attacker = attackers(first)[0], prior = first.fairStudy.publicPrior;
  assert.equal(attacker.vx, (prior.center.x - attacker.x) / prior.arrivalTime);
  assert.equal(attacker.vy, (prior.center.y - attacker.y) / prior.arrivalTime);
  assert.equal(attacker.shieldHeading, attacker.sensorHeading);
  assert.deepEqual(first.missions, []);
  const flank = Fair.createScenario(Plans.DEFENSE_PLANS[3], Plans.ATTACK_PLANS[3], { seed: 19, truthSeed: 1 });
  assert.deepEqual(first.bodies.filter(body => body.team === "friendly"), flank.bodies.filter(body => body.team === "friendly"));
  assert.equal(first.bodies.find(body => body.id.endsWith(":picket")).sensorHeading, prior.approachAxis);
});

test("commandFor accepts frozen sanitized packets, bounds force, and never mutates input", () => {
  assert.equal(typeof Fair.commandFor, "function");
  for (const mass of [18, 32]) {
    const input = freeze(packet([contact("track:1", 221, 5)], {
      own: { ...packet().own, mass },
    }));
    const before = JSON.stringify(input);
    const result = Fair.commandFor(input);
    assert.equal(result.trackId, "track:1");
    assert.ok(Number.isFinite(result.fx) && Number.isFinite(result.fy));
    assert.ok(Math.hypot(result.fx, result.fy) <= input.own.maxDriveForce + 1e-12);
    assert.equal(JSON.stringify(input), before);
    assert.equal("seed" in input, false);
    assert.equal("truthDebug" in input, false);
    assert.equal("bodies" in input, false);
    assert.deepEqual(result, Fair.commandFor(input));
  }
  const disabled = Fair.commandFor(freeze(packet([contact("track:1", 221, 5)], { own: { ...packet().own, maxDriveForce: 0 } })));
  assert.deepEqual([disabled.fx, disabled.fy], [0, 0]);
});

test("bearing-only, future, stale or absent measurements never acquire a target", () => {
  const examples = [
    [],
    [contact("bearing:1", 221, 5, { kind: "bearing", ranged: false })],
    [contact("future:1", 221, 5, { receivedAt: 5, deliveredAt: 5 })],
    [contact("future-epoch:1", 221, 5, { epoch: 5 })],
    [contact("stale:1", 221, 5, { epoch: -12, receivedAt: -11, deliveredAt: -11 })],
  ];
  for (const tracks of examples) {
    const command = Fair.commandFor(freeze(packet(tracks)));
    assert.deepEqual([command.fx, command.fy], [0, 0]);
    assert.equal(command.mode, "coarse-prior-coast");
    assert.equal(command.trackId, undefined);
  }
  const unknownVelocity = contact("fix:1", 221, 5);
  delete unknownVelocity.vx;
  delete unknownVelocity.vy;
  const guided = Fair.commandFor(freeze(packet([unknownVelocity])));
  assert.ok(Number.isFinite(guided.fx) && Number.isFinite(guided.fy));
});

test("standing orders select first or grouped delivered beliefs and launch only available purchases", () => {
  const tracks = [
    contact("early", 100, 100, { receivedAt: 1, deliveredAt: 1 }),
    contact("group-A", 220, 0),
    contact("group-B", 224, 0, { receivedAt: 2.6, deliveredAt: 2.6 }),
  ];
  const input = freeze(packet(tracks));
  assert.equal(Fair.chooseContact(input, { priority: "first" }).track.id, "early");
  assert.equal(Fair.chooseContact(input, { priority: "grouped" }).track.id, "group-A");
  const uncertain = packet(tracks.map(track => track.id.startsWith("group") ? { ...track, positionSigma: 30 } : track));
  assert.equal(Fair.chooseContact(uncertain, { priority: "grouped" }).track.id, "early");
  const standingOrder = { trigger: "delivered-contact", priority: "grouped" };
  const launchInput = freeze(packet(tracks, { payloads: [{ id: "paid-payload", available: true, standingOrder }] }));
  const before = JSON.stringify(launchInput);
  assert.deepEqual(Fair.commandFor(launchInput).launch, { reserveId: "paid-payload", trackId: "group-A" });
  assert.equal(JSON.stringify(launchInput), before);
  assert.equal(Fair.commandFor(packet(tracks, { payloads: [{ id: "paid-payload", available: false, standingOrder }] })).launch, undefined);
  assert.equal(Fair.commandFor(packet(tracks.map(track => ({ ...track, kind: "bearing" })), { payloads: [{ id: "paid-payload", available: true, standingOrder }] })).launch, undefined);
});

test("larger preference uses measured proxies with uncertainty or explicitly falls back to first", () => {
  const tracks = [
    contact("early", 100, 100, { receivedAt: 1, deliveredAt: 1 }),
    contact("extent", 220, 0, { observedExtent: 5, extentSigma: 4 }),
    contact("proxy", 224, 0, { sizeProxy: 3, sizeProxySigma: 0.2 }),
  ];
  const selected = Fair.chooseContact(freeze(packet(tracks)), { priority: "larger" });
  assert.equal(selected.track.id, "proxy");
  assert.match(selected.selectionMeaning, /measured extent|sensor-return size proxy/);
  const missing = tracks.map(({ observedExtent, extentSigma, sizeProxy, sizeProxySigma, ...track }) => track);
  const fallback = Fair.chooseContact(freeze(packet(missing)), { priority: "larger" });
  assert.equal(fallback.track.id, "early");
  assert.match(fallback.selectionMeaning, /Larger unavailable: explicit earliest-contact fallback/);
});

test("first-contact preference uses acquisition chronology rather than whichever track was refreshed least recently", () => {
  const input = packet([
    contact("first-acquired", 220, 0, { createdAt: 1, receivedAt: 2.9, deliveredAt: 2.9 }),
    contact("second-acquired", 225, 5, { createdAt: 2, receivedAt: 2.1, deliveredAt: 2.1 }),
  ]);
  assert.equal(Fair.chooseContact(input).track.id, "first-acquired");
});

test("heavy missile finds a later feasible intercept without demanding velocity matching or excess thrust", () => {
  const own = { x: 357.0365, y: -85.6871, vx: -3.8458, vy: 2.3901 };
  const target = { x: 228.9198, y: -4.7194, vx: 0.5104, vy: 2.2161 };
  const plan = Fair.planIntercept(own, target, 0.075, { mu: 0 });
  assert.equal(plan.reachable, true);
  assert.ok(plan.timeToGo > 45, "the previous fixed 45-second horizon excluded feasible interception");
  assert.ok(Math.hypot(plan.ax, plan.ay) <= 0.075);
  const t = plan.timeToGo;
  assert.ok(Math.hypot(own.x + own.vx * t + 0.5 * plan.ax * t * t - target.x - target.vx * t,
    own.y + own.vy * t + 0.5 * plan.ay * t * t - target.y - target.vy * t) < 0.25);
  assert.ok(Math.hypot(own.vx + plan.ax * t - target.vx, own.vy + plan.ay * t - target.vy) > 1,
    "interception can have substantial relative velocity");
});

test("explicit contact interception extrapolates stale evidence without automatic reassignment", () => {
  const old = contact("chosen", 240, 10, { epoch: 0, receivedAt: 0, deliveredAt: 0, vx: 1, vy: 0 });
  const input = packet([old, contact("easier", 260, 0, { epoch: 30, receivedAt: 30, deliveredAt: 30 })],
    { time: 30, physics: { mu: 0 }, controller: { type: "guided", parameters: { guidanceTargetId: "chosen" } } });
  const command = Fair.guidanceCommand(freeze(input));
  assert.equal(command.trackId, old.id);
  assert.equal(command.lastKnown, true);
  assert.equal(command.reportAge, 30);
  const advanced = { ...old, x: 270, epoch: 30 };
  const predicted = Fair.guidanceCommand({ ...input, tracks: [advanced] });
  assert.deepEqual([command.fx, command.fy], [predicted.fx, predicted.fy], "extrapolation does not freeze after twenty seconds");
  assert.ok(Math.hypot(command.fx, command.fy) <= input.own.maxDriveForce);
  for (const invalid of [{ ...old, kind: "bearing" }, { ...old, deliveredAt: 31 }, { ...old, receivedAt: 31 }])
    assert.equal(Fair.guidanceCommand({ ...input, tracks: [invalid] }).trackId, undefined);
  assert.equal(Fair.guidanceCommand({ ...input, tracks: [old], controller: { type: "guided" } }).trackId, undefined,
    "automatic acquisition still rejects stale contacts");
});

test("defensive interception is bounded by the threatened carrier's approach deadline", () => {
  const target = { x: 100, y: 0, vx: -10, vy: 0 };
  const guard = { x: 0, y: 0, vx: 0, vy: 0, radius: 1 };
  const physics = { mu: 0, blastRadius: 12 };
  const tooLate = Fair.planIntercept(guard, target, 0.1, physics, guard);
  assert.equal(tooLate.reachable, false);
  assert.ok(tooLate.timeToGo <= tooLate.protectedDeadline);
  assert.ok(tooLate.protectedDeadline < 10);
  const forward = Fair.planIntercept({ ...guard, x: 20 }, target, 0.1, physics, guard);
  assert.equal(forward.reachable, true);
  assert.ok(forward.timeToGo <= forward.protectedDeadline);
});

test("quantum links require paid active endpoints and logical endpoints add no free mass or double cost", () => {
  const base = ["hull", "drive", "sensor", "laser"];
  const endpoints = [...base, { type: "quantum-endpoint", count: 2 }];
  const quantum = Fair.createScenario(customDefense(endpoints), customAttack(endpoints), {
    attackBudgetPoints: 11, reportLinkByTeam: { friendly: "quantum", enemy: "quantum" },
  });
  for (const team of ["defender", "attacker"]) {
    assert.equal(quantum.resourceLedger[team].spentPoints, 10);
    assert.equal(quantum.resourceLedger[team].bodies[0].attachedMass, 3);
  }
  assert.ok(quantum.bodies.every(body => body.quantumEndpointCount === 2));
  assert.ok(quantum.bodies.every(body => !body.modules.some(module => module.type === "quantum-endpoint")));
  assert.throws(() => Fair.createScenario(customDefense(base), customAttack(endpoints), {
    attackBudgetPoints: 11, reportLinkByTeam: { friendly: "quantum", enemy: "quantum" },
  }), /two paid active endpoints/);
  const reserveOnly = customDefense(base, {
    payloads: [{ id: "endpoints-attached", modules: ["hull", { type: "quantum-endpoint", count: 2 }] }],
  });
  assert.throws(() => Fair.createScenario(reserveOnly, customAttack(base), {
    reportLinkByTeam: { friendly: "quantum", enemy: "local" },
  }), /two paid active endpoints/);
});
