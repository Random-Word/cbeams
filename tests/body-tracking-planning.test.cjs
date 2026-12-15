"use strict";
const test = require("node:test"), assert = require("node:assert/strict");
const S = require("../system-model.js"), B = require("../system-battle.js");
const { deliverContact } = require("./helpers/delivered-contact.cjs");
const Fleet = require("../fleet-intelligence.js");
function world() {
  const w = S.create(1573, 12, { rulesVersion: 21, relicCount: 1, victoryTarget: 1 });
  for (const side of ["a", "b"]) {
    const plan = S.observe(w, side).plan;
    plan.ships = [plan.ships[0]];
    plan.ships[0].modules = { drive: 2, sensor: 2, deceiver: 1, shield: 1, capture: 1 };
    S.deploy(w, side, plan);
  }
  for (const ship of w.ships) ship.layer = 0;
  return w;
}
test("public body pointing tracks moving ephemerides without contacts or changing the deception effect", () => {
  const w = world(), ship = w.ships[0], bodyId = "planet-1";
  S.applyCommands(w, "a", { groups: [{ shipIds: [ship.id], systems: {
    sensor: { mode: "track", targetId: bodyId, width: .1 },
    deceiver: { mode: "track", targetId: bodyId, effect: "jam" },
    shield: { mode: "track", targetId: bodyId },
  } }] });
  for (const time of [0, 1000]) {
    w.time = time; ship.x = 4000000 + time * 50; ship.y = 2000000;
    S.remember(w);
    const expected = S.publicBodyTarget(w.bodies, bodyId, time);
    const heading = Math.atan2(expected.y - ship.y, expected.x - ship.x);
    assert.equal(w.history[ship.id].at(-1).sensors[0].heading, heading);
    assert.equal(w.history[ship.id].at(-1).effects[0].heading, heading);
    assert.equal(ship.systems.sensor.width, .1);
    assert.equal(w.intel.a.contacts.length, 0);
  }
  ship.layer = 1;
  assert.throws(() => S.validateCommands(w, "a", { groups: [{ shipIds: [ship.id],
    systems: { sensor: { targetId: "planet-2", mode: "track" } } }] }), /layer 0/);
  ship.layer = 0;
  assert.throws(() => S.validateCommands(w, "a", { groups: [{ shipIds: [ship.id],
    systems: { sensor: { targetId: "secret-enemy-id", mode: "track" } } }] }),
  error => error.issues?.[0]?.code === "RECEIVER_TARGET_REQUIRED" && /No same-layer target estimate/.test(error.message));
});
test("body tracking continues through tactical play and exact runner restoration", async () => {
  const w = world(), [a, b] = w.ships;
  Object.assign(a, { x: 4000000, y: 0, vx: 0, vy: 0 });
  Object.assign(b, { x: 4001000, y: 0, vx: 0, vy: 0 });
  S.applyCommands(w, "a", { groups: [{ shipIds: [a.id], systems: {
    sensor: { mode: "track", targetId: "planet-1" },
    shield: { mode: "track", targetId: "planet-1" },
  } }] });
  S.remember(w); await B.enter(w, S, [[a.id, b.id]]);
  await S.advance(w, 60);
  const restored = await require("./helpers/native-boundary.cjs")(w);
  await S.advance(w, 60); await S.advance(restored, 60);
  assert.deepEqual(restored, w);
  assert.equal(S.observe(w, "a").own[0].systems.sensor.targetId, "planet-1");
  const body = w.tacticalFrame.bodies.find(b => b.id === a.id);
  const target = S.publicBodyTarget(w.bodies, "planet-1", w.time);
  assert.ok(Math.abs(body.shield.heading - Math.atan2(target.y - body.y, target.x - body.x)) < 1e-4,
    "the actual tactical deflector follows the body, not merely the stored order");
});
test("general route telemetry measures final coast and propulsion without requiring weapons", () => {
  const w = world(), ship = w.ships[0];
  Object.assign(ship, { layer: 2, x: 100000, y: 100000, vx: 0, vy: 0 });
  const before = S.clone(w), command = { duration: 120, groups: [{ shipIds: [ship.id],
    flight: { mode: "sequence", legs: [{ mode: "burn", heading: 0, power: 1, duration: 30 },
      { mode: "coast", duration: 90 }] } }] };
  const p = S.preview(w, "a", command, { horizon: 120 }).paths[0];
  assert.equal(p.propulsion.lastBurnEnd, 30);
  assert.equal(p.propulsion.finalCoast, 90);
  assert.ok(Math.abs(p.propulsion.deltaV - S.acceleration(ship) * 30) < 1e-9);
  assert.equal(p.milestones.pickupAt, null);
  assert.deepEqual(w, before);
});
test("survey and capture readiness distinguish approach from operating without inventing arrival time", () => {
  const w = world(), ship = w.ships[0], bodyId = "planet-1";
  ship.flight = { mode: "orbit", bodyId, altitude: 15000 };
  assert.match(S.observe(w, "a").own[0].operationReadiness.message, /flyby/);
  ship.flight = { mode: "capture", bodyId };
  const r = S.observe(w, "a").own[0].operationReadiness;
  assert.equal(r.stage, "approaching"); assert.equal(r.captureGeometry, false);
  assert.equal(r.speedLimit, 8); assert.equal(r.altitudeLimit, 160);
  assert.match(r.message, /Outside capture geometry.*not an ETA/);
  assert.equal(r.eta, undefined);
  Fleet.ensureSurvey(ship).bodyEvidence = { [bodyId]: { bodyId, status: "surveyed", epoch: 0 } };
  S.applyCommands(w, "a", { groups: [{ shipIds: [ship.id], flight: { mode: "capture", bodyId } }] }, { assess: false });
  S.capture(w, 0);
  assert.equal(ship.extraction.status, "paused");
  assert.match(ship.extraction.action, /hardware is intact.*Approaching/);
  assert.doesNotMatch(ship.extraction.action, /Restore live capture/);
  assert.equal(S.observe(w, "a").commandLimits.maxDuration, 3600);
  w.mode = "tactical";
  w.engagement = { shipIds: w.ships.map(s => s.id) };
  assert.equal(S.observe(w, "a").commandLimits.maxDuration, 3600);
});
test("navigation estimates explain missing weapon evidence; eligible designations agree with validation", () => {
  const w = world(), ship = w.ships[0];
  const contact = { id: "navigation-track", ownerId: ship.id, kind: "track", layer: 0,
    x: ship.x + 1000, y: ship.y, vx: 0, vy: 0, epoch: 0, deliveredAt: 0,
    positionSigma: 10, velocitySigma: 1, sourceKey: "private-source" };
  deliverContact(w, contact);
  let observed = S.observe(w, "a").contacts[0];
  assert.equal(observed.weaponEvidence.designationEligible, false);
  assert.deepEqual(observed.weaponEvidence.missing, ["two-weapon-ranging-observations-required"]);
  assert.equal(observed.weaponEvidence.observations, null);
  assert.equal(observed.sourceKey, undefined);
  const command = { groups: [{ shipIds: [ship.id], systems: {
    laser: { mode: "track", targetId: contact.id, firePolicy: "eliminate", enabled: true } } }] };
  assert.equal(S.validateCommands(w, "a", command).targetSources[0].warning, "STANDING_TARGET_PENDING");
  Object.assign(contact, { observations: 3 });
  deliverContact(w, contact);
  observed = S.observe(w, "a").contacts[0];
  assert.equal(observed.weaponEvidence.designationEligible, true);
  assert.ok(S.validateCommands(w, "a", command).valid);
  delete contact.observations;
  deliverContact(w, contact);
  assert.equal(S.validateCommands(w, "a", command).targetSources[0].warning, "STANDING_TARGET_PENDING");
});
