"use strict";
// R-S3-84 public-surface-deception-occlusion-v1: a public body that blocks a
// deceiver's line of sight to the receiver blocks its jam, conceal/project and
// displacement, exactly as it blocks the deceiver's own return.
const test = require("node:test");
const assert = require("node:assert/strict");
const S = require("../system-model.js");
const P = require("../module-physics.js");

// Receiver (10000,0); clear drive target on +x; deceiver 100 km on +y, behind
// a 3 km moon at (10000,50) when `occluded`.
function scene({ effect = "jam", occluded = false, active = false, targetX = 100, transient = false } = {}) {
  const w = S.create(1573, 73, { budget: 125 });
  for (const side of ["a", "b"]) S.deploy(w, side, S.observe(w, side).plan);
  const receiver = w.ships.find(s => s.side === "a" && s.inventory.some(m => m.type === "sensor"));
  const target = w.ships.find(s => s.side === "b" && s.inventory.some(m => m.type === "drive"));
  const deceiver = w.ships.find(s => s.side === "b" && s !== target && s.inventory.some(m => m.type === "deceiver"));
  for (const [s, kind] of [[receiver, "sensor"], [target, "drive"], [deceiver, "deceiver"]])
    s.inventory = s.inventory.filter(m => m.type === kind).slice(0, 1);
  w.ships = [receiver, target, deceiver]; w.relics = [];
  w.bodies = [{ id: "root", name: "root", kind: "planet", radius: 10, mu: 0 }];
  if (occluded) w.bodies.push({ id: "surface", name: "surface", kind: "moon", parentId: "root",
    radius: 3, mu: 0, orbitRadius: Math.hypot(10000, 50), phase: Math.atan2(50, 10000), period: 1e30, direction: 1 });
  for (const [s, x, y] of [[receiver, 10000, 0], [target, 10000 + targetX, 0], [deceiver, 10000, 100]])
    Object.assign(s, { x, y, vx: 0, vy: 0, layer: 0, flight: { mode: "coast" } });
  S.applyCommands(w, "a", { groups: [{ shipIds: [receiver.id], systems: { sensor: { mode: "fixed", active,
    heading: 0, width: 2 * Math.PI, schedule: { period: 2, duty: 1, phase: 0 } } } }] }, { assess: false });
  S.applyCommands(w, "b", { groups: [{ shipIds: [deceiver.id], systems: { deceiver: {
    mode: "fixed", effect: effect === "none" ? "jam" : effect,
    signalTargetId: effect === "jam" || effect === "none" ? "self" : target.id,
    ...(effect === "conceal" ? { concealBands: ["drive"], projectBands: [] } : {}),
    heading: -Math.PI / 2, width: 2 * Math.PI, schedule: { period: 2, duty: effect === "none" ? 0 : 1, phase: 0 } } } }] },
  { assess: false });
  w.history = {}; w.moduleHistory = {};
  for (const time of [0, 10]) { w.time = time; S.remember(w); }
  if (transient) w.emissionEvents = [P.emission("warhead", target, 2, [])];
  w.time = 8; w.pendingReports = []; S.sense(w);
  const reports = w.pendingReports.filter(r => r.side === "a" && r.type === "contact").map(r => ({
    receivedAt: r.data.receivedAt, kind: r.data.kind, snr: r.data.measuredSNR, noise: r.data.measuredNoise,
    bearing: r.data.bearing, sigma: r.data.bearingSigma, spread: r.data.angularSpread, ranged: Number.isFinite(r.data.x) }));
  const near = (r, bearing) => Math.abs(r.bearing - bearing) < .2;
  return { w, reports,
    target: reports.filter(r => r.receivedAt === 8 && near(r, 0)),
    deceiver: reports.filter(r => r.receivedAt === 8 && near(r, Math.PI / 2)),
    flash: reports.filter(r => r.receivedAt < 8) };
}
const close = (actual, expected, message) => assert.ok(Math.abs(actual - expected) < 1e-9, `${message}: ${actual} vs ${expected}`);

test("a blocked jammer, displacer or concealer leaves the clear target at the unjammed baseline", () => {
  const baseline = scene({ effect: "none", occluded: true }).target;
  assert.equal(baseline.length, 1);
  close(baseline[0].sigma, Math.hypot(.004, baseline[0].spread), "baseline sigma");
  assert.equal(baseline[0].noise, 1);
  for (const effect of ["jam", "displace", "conceal"]) {
    const blocked = scene({ effect, occluded: true });
    assert.equal(blocked.deceiver.length, 0, `${effect}: the occluded deceiver's own return stays blocked`);
    assert.deepEqual(blocked.target, baseline, `${effect}: no field effect through the moon`);
  }
});

test("clear-sight controls keep their jam, displacement and concealment", () => {
  const baseline = scene({ effect: "none" }).target[0];
  const jam = scene({ effect: "jam" });
  assert.ok(jam.target[0].snr < baseline.snr / 50);
  assert.equal(jam.target[0].noise, 121);
  close(jam.target[0].sigma, Math.hypot(.004 * Math.sqrt(121), jam.target[0].spread), "jam sigma");
  assert.equal(jam.deceiver.length, 1, "clear jammer is itself seen");
  const displace = scene({ effect: "displace" });
  close(displace.target[0].bearing - baseline.bearing, .075, "displacement");
  assert.ok(scene({ effect: "conceal" }).target[0].snr < baseline.snr / 10);
});

test("active ranging: a blocked jammer cannot prevent burn-through; a clear one still masks the echo", () => {
  const baseline = scene({ effect: "none", occluded: true, active: true, targetX: 300 }).target;
  assert.equal(baseline[0].kind, "track"); assert.ok(baseline[0].ranged);
  assert.deepEqual(scene({ effect: "jam", occluded: true, active: true, targetX: 300 }).target, baseline);
  assert.ok(scene({ effect: "jam", active: true, targetX: 300 }).target.every(row => !row.ranged),
    "clear stand-off jam masks the 300 km echo");
});

test("finite transient exposure uses the same occluded jam field", () => {
  const baseline = scene({ effect: "none", occluded: true, transient: true }).flash;
  assert.equal(baseline.length, 1); assert.equal(baseline[0].noise, 1);
  assert.deepEqual(scene({ effect: "jam", occluded: true, transient: true }).flash, baseline);
  assert.equal(scene({ effect: "jam", transient: true }).flash[0].noise, 121, "clear jammer still jams the flash");
});

test("v20 strategic flash receipts cannot join a steady scout bearing history", () => {
  const { w } = scene({ effect: "none", occluded: true, transient: true });
  w.time = 9;
  S.deliver(w);
  const F = require("../fleet-intelligence.js");
  const contacts = F.receiverContacts(w.ships[0]);
  const flash = contacts.find(q => q.channel === "flash");
  const scout = contacts.find(q => q.channel === "scout");
  assert.ok(flash && scout, "Steady and transient returns from the same direction retain distinct addresses.");
  assert.equal(flash._passiveRays, undefined);
  assert.deepEqual(scout._passiveRays.map(ray => ray.epoch), [8]);
});
