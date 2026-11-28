"use strict";
const assert = require("node:assert/strict");
const C = require("../../../combat-model.js");
const G = require("../../../game-model.js");
const S = require("../../../system-model.js");
const Codec = require("../../../combat-checkpoint.js");
const { hashJSON } = require("../../../json-hash.cjs");

// These carriers only round-trip the original RNG tuples while editing causal
// fixture inputs. The restored oracle, not the carrier, generates every sample.
function unpack(checkpoint) {
  return Codec.unpack(checkpoint.state, tuple => Object.assign(
    () => { throw new Error("Fixture RNG carrier must never execute."); }, { checkpoint: () => tuple }));
}
function config() {
  const budget = S.COSTS.sensor + S.COSTS.laser;
  const fleet = id => ({ id, name: id, budgetPoints: budget, reportLink: "local",
    units: [{ id, modules: { sensor: 1, laser: 1 }, doctrine: "coast",
      offset: { x: 0, y: 0 }, approachAngle: 0, objective: true }] });
  const c = C.createFairScenario(fleet("a"), fleet("b"), { seed: 1573, duration: 11,
    attackBudgetPoints: budget });
  Object.assign(c, { mu: 0, centralRadius: 0, dt: .05, sampleInterval: .5,
    trackerMode: "cv", bearingAssociation: "scan-rate-v1" });
  for (const [i, body] of c.bodies.entries()) {
    Object.assign(body, { x: 1000 + i * 1000, y: 1000, vx: 0, vy: 0, orders: G.defaultOrders() });
    body.orders.sensor.mode = "off";
    body.orders.laser.enabled = false;
  }
  return c;
}
async function seed(policy = {}, edit = () => {}, overrides = {}) {
  const c = Object.assign(config(), overrides), run = C.createInteractiveRun(c, policy);
  try {
    await run.start();
    const checkpoint = run.checkpoint(), state = unpack(checkpoint);
    const receiverId = state.bodies[0].id, obs = state.observers.get(receiverId);
    edit(state, obs, receiverId);
    for (const q of obs.contacts) {
      const m = q._measurement || q;
      assert.ok(m.epoch <= m.receivedAt && m.receivedAt <= m.deliveredAt && m.deliveredAt <= state.time,
        "Seeded evidence must retain a causal original clock tuple");
    }
    checkpoint.state = Codec.pack(state);
    return { c, checkpoint, receiverId };
  } finally { run.close(); }
}
function bearing(id = "bearing-old", overrides = {}) {
  const q = { id, kind: "bearing", layer: 0, sourceId: "source", observerId: "receiver",
    bearing: 0, bearingSigma: .01, epoch: 0, receivedAt: 0, deliveredAt: 0,
    observations: 1, createdAt: 0, x: null, y: null, vx: 0, vy: 0,
    positionSigma: null, velocitySigma: null, observationId: `original-${id}`, scanId: "old-scan", ...overrides };
  if (!Object.hasOwn(overrides, "epoch")) q.epoch = Math.min(q.epoch, q.deliveredAt);
  if (!Object.hasOwn(overrides, "receivedAt")) q.receivedAt = Math.min(q.epoch, q.deliveredAt);
  return q;
}
function track(id = "track-old", overrides = {}) {
  const q = { ...bearing(id, overrides), kind: "track", x: 1100, y: 1000, vx: 0, vy: 0,
    positionSigma: 1, velocitySigma: 300, ...overrides };
  q._measurement = { v: 1, observationId: q.observationId, epoch: q.epoch,
    receivedAt: q.receivedAt, deliveredAt: q.deliveredAt, acceptedAt: q.deliveredAt };
  return q;
}
function message(receiverId, overrides = {}) {
  return { observationId: "observation-1", scanId: "scan-1", kind: "bearing", sourceId: receiverId,
    receiverId, originReceiverId: receiverId, epoch: 0, receivedAt: 0, deliveredAt: 0,
    layer: 0, bearing: 0, bearingSigma: .01, channel: "scout", receiverX: 1000, receiverY: 1000,
    ...overrides };
}
async function restored(fixture, policy, seconds = .05) {
  const run = C.createInteractiveRun(fixture.c, { ...policy, restoreCheckpoint: fixture.checkpoint });
  try {
    const start = await run.start(), chunk = await run.advance({}, seconds);
    const checkpoint = run.checkpoint();
    return { start, chunk, checkpoint, state: unpack(checkpoint), digest: hashJSON(checkpoint) };
  } finally { run.close(); }
}
function ownContacts(result, id) { return result.chunk.frame.contacts.filter(q => q.ownerId === id); }
function stateSummary(state, id) {
  const obs = state.observers.get(id);
  return { contacts: obs.contacts.map(q => ({ id: q.id, observations: q.observations,
    observationId: q.observationId, epoch: q.epoch, deliveredAt: q.deliveredAt,
    anchorEpoch: q._anchor?.epoch ?? null, evidenceEpochs: (q._evidence || []).map(m => m.epoch) })),
  seen: [...obs.seen.keys()] };
}
function errorCode(fn) {
  try { fn(); assert.fail("Expected a receiver failure"); }
  catch (error) { if (error.code === "ERR_ASSERTION") throw error; return { code: error.code, field: error.field }; }
}
module.exports = { assert, C, G, S, Codec, hashJSON, unpack, config, seed, bearing, track, message, restored,
  ownContacts, stateSummary, errorCode };
