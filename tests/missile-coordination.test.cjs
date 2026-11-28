"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const M = require("../combat-model.js");
const Fair = require("../fair-combat.js");
const P = require("../fair-plans.js");

const track = (id, x) => ({ id, kind: "track", ranged: true, x, y: 0, vx: 0, vy: 0,
  epoch: 1, receivedAt: 1, deliveredAt: 1, createdAt: 0.5, positionSigma: 0.1 });
function packet(overrides = {}) {
  return { own: { id: "own", warhead: true, x: 0, y: 0, vx: 0, vy: 0, mass: 18, maxDriveForce: 2.4 },
    time: 1, physics: { mu: 0, maxSpeed: 18 }, controller: { type: "guided" },
    tracks: [track("A", 50), track("B", 48)], lockedTrackId: "A", peers: [], ...overrides };
}
function peer(target, overrides = {}) {
  return { sourceId: "peer", sentAt: 0.5, deliveredAt: 0.8, interceptAt: 5,
    own: { id: "peer", x: target.x - 2, y: 0, vx: 0, vy: 0, mass: 18, maxDriveForce: 2.4 },
    force: { fx: 0, fy: 0 }, target: { ...target, id: "different-local-contact-id" }, ...overrides };
}

test("missiles retain feasible locks rather than chase small fluctuations in apparent opportunity", () => {
  const command = Fair.commandFor(packet());
  assert.equal(command.trackId, "A");
  assert.match(command.selectionReason, /Retain feasible/);
  assert.equal(command.interceptFeasible, true);
});

test("a substantially earlier opportunity is taken only if no delivered peer has a better claim", () => {
  const tracks = [track("A", 50), track("B", 10)];
  assert.equal(Fair.commandFor(packet({ tracks })).trackId, "B");
  const occupied = Fair.commandFor(packet({ tracks, peers: [peer(tracks[1])] }));
  assert.equal(occupied.trackId, "A", "geometric target matching works across different local contact IDs");
  const unavailable = peer(tracks[1], { deliveredAt: 2 });
  assert.equal(Fair.commandFor(packet({ tracks, peers: [unavailable] })).trackId, "B");
  const expired = peer(tracks[1], { sentAt: -20, deliveredAt: -19 });
  assert.equal(Fair.commandFor(packet({ tracks, peers: [expired] })).trackId, "B");
});

test("infeasible commitment permits retargeting, and initial allocation avoids an already covered target", () => {
  const tracks = [track("A", 10000), track("B", 50)];
  const command = Fair.commandFor(packet({ tracks }));
  assert.equal(command.trackId, "B");
  assert.match(command.selectionReason, /no longer feasible/);
  const initial = [track("A", 50), track("B", 10)];
  assert.equal(Fair.commandFor(packet({ lockedTrackId: null, tracks: initial, peers: [peer(initial[1])] })).trackId, "A");
});

test("missile commitments arrive over actual EM propagation and processing, never as shared truth", () => {
  const attack = { id: "network-test", reportLink: "em", shareSensorReports: false,
    vehicles: [{ id: "seeker", modules: { hull: 1, drive: 1, sensor: 1, warhead: 1 } }] };
  const config = M.createFairScenario(P.DEFENSE_PLANS[0], attack, { attackBudgetPoints: 10, duration: 8 });
  let deliveredPackets = 0;
  const result = M.runScenario(config, { guidanceController: packet => {
    for (const message of packet.peers) {
      assert.ok(message.deliveredAt <= packet.time);
      assert.ok(message.deliveredAt >= message.sentAt + config.processingLatency);
      assert.equal(Object.hasOwn(message, "truthBodyId"), false);
      assert.equal(Object.hasOwn(message, "bodies"), false);
      assert.equal(message.own.team, packet.own.team);
      deliveredPackets++;
    }
    return Fair.commandFor(packet);
  } });
  assert.ok(deliveredPackets > 0);
  assert.ok(result.events.some(e => e.type === "coordination-delivered" && e.deliveredAt > e.sentAt + config.processingLatency));
  const local = M.createFairScenario(P.DEFENSE_PLANS[0], attack, { attackBudgetPoints: 10, duration: 3,
    reportLinkByTeam: { friendly: "local", enemy: "local" } });
  assert.equal(M.runScenario(local).events.some(e => e.type.startsWith("coordination-")), false);
});
