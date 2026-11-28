"use strict";
// Integration mode (strategic vs tactical engine) must be invisible to players.
// This file installs the live replay hooks, so replay frames take the
// privateProjection path that renders own hulls from the world.
const test = require("node:test"), assert = require("node:assert/strict");
const path = require("node:path");
const ROOT = path.resolve(__dirname, "..");
const S = require("../replay-live-hooks.cjs").load(ROOT);
const B = require("../system-battle.js"), { snapshot } = require("../replay-frames.cjs");

function deployed(rulesVersion = 20) {
  const w = S.create(1573, 12, { rulesVersion });
  for (const side of ["a", "b"]) {
    const plan = S.initialPlan(side, w.entryBearings[side], w.arrival);
    plan.speed = 0; plan.ships = plan.ships.slice(0, 1);
    plan.ships[0].modules = { drive: 2, laser: 1, capture: 1, sensor: 1, shield: 1, deceiver: 1, warhead: 1 };
    S.deploy(w, side, plan);
  }
  for (const ship of w.ships) Object.assign(ship, { x: ship.side === "a" ? 100 : 100000, y: 100, vx: 0, vy: 0 });
  w.history = {}; w.moduleHistory = {}; S.remember(w);
  return w;
}

test("own-module fields are identical whether an interval was integrated strategically or tactically", async () => {
  assert.ok(S.__replayRead, "Replay frames use the privateProjection path.");
  const strategic = deployed(), tactical = S.clone(strategic);
  await B.enter(tactical, S, [["a-1"], ["b-1"]]);
  try {
    await S.advance(strategic, 60); await S.advance(tactical, 60);
    assert.equal(strategic.mode, "strategic");
    assert.equal(tactical.mode, "tactical");
    const profile = { metrics: { observeCalls: 0 }, measure: (_, fn) => fn() };
    const before = snapshot(S, strategic, null, profile), after = snapshot(S, tactical, null, profile);
    for (const side of ["a", "b"]) {
      const packets = { strategic: [], tactical: [] };
      const own = frame => frame[side].ships.filter(s => s.side === side);
      assert.ok(own(after).length);
      assert.deepEqual(own(after).map(s => s.inventory), own(before).map(s => s.inventory),
        "Replay perspective own modules carry no engine-specific fields or values.");
      const observed = w => S.observe(w, side).own;
      assert.deepEqual(observed(tactical).map(s => s.inventory), observed(strategic).map(s => s.inventory));
      assert.deepEqual(observed(tactical).map(s => s.fireControl), observed(strategic).map(s => s.fireControl));
      const reports = [strategic, tactical].map(w => S.observe(w, side).turnReport);
      assert.deepEqual(Object.keys(reports[0]).sort(), Object.keys(reports[1]).sort());
      assert.deepEqual(Object.keys(reports[0].ships).sort(), Object.keys(reports[1].ships).sort());
      for (const id of Object.keys(reports[0].ships))
        assert.deepEqual(reports[0].ships[id].fireControl, reports[1].ships[id].fireControl);
      for (const w of [strategic, tactical]) for (const ship of w.ships.filter(s => s.side === side)) {
        packets[w.mode].push(S.Captains.observation(w, S, ship, null, { at: w.time }).own.inventory);
      }
      assert.deepEqual(packets.tactical, packets.strategic, "Captain packets show the same own hardware.");
    }
    // The tactical world still carries the engine clocks it needs to resume.
    assert.ok(tactical.ships.some(s => s.inventory.some(m => "nextSample" in m)));
  } finally { B.discard(tactical); }
});

for (const rulesVersion of [19, 20]) test(`v${rulesVersion} contact identity, public fields and Kalman uncertainty survive entry, exit and delayed evidence`, async () => {
  const Fleet = require("../fleet-intelligence.js"), Combat = require("../combat-model.js");
  const w = deployed(rulesVersion), ship = w.ships[0];
  for (const hull of w.ships) {
    hull.systems.laser.enabled = false;
    for (const module of hull.inventory.filter(m => m.type === "laser"))
      module.mission = { ...hull.systems.laser };
  }
  const adapter = { ...S, threatPairs: () => [], strikePhysicsShips: () => [] };
  const deliver = (epoch, at, x) => {
    w.time = at;
    w.pendingReports.push({ type: "contact", side: "a", availableAt: at,
      data: { ownerId: ship.id, sourceId: ship.id, kind: "track", layer: ship.layer,
        x, y: 120, positionSigma: 2, epoch, receivedAt: epoch + .1,
        bearing: 0, bearingSigma: .004, receiverX: ship.x, receiverY: ship.y, scanId: `scan-${epoch}` } });
    S.deliver(w);
    S.remember(w);
  };
  deliver(0, .5, 1000); deliver(1, 1.5, 1002); deliver(.75, 2, 1001.5);
  const before = S.observe(w, "a").contacts[0], keys = Object.keys(before).sort();
  assert.match(before.id, /^contact-a-1-\d+$/);
  const posterior = rulesVersion >= 20 ? Fleet.ensure(ship).contacts[before.id] :
    w.intel.a.contacts.find(c => c.id === before.id);
  assert.equal(posterior.observations, 3);
  assert.deepEqual(posterior._evidence.map(m => m.epoch), [0, .75, 1]);
  const check = () => {
    const observed = S.observe(w, "a"), c = observed.contacts.find(c => c.id === before.id);
    assert.ok(c, "entry and exit retain the same addressable hypothesis");
    assert.deepEqual(Object.keys(c).sort(), keys);
    const expected = Combat.propagateTrack(posterior, w.time, S.SENSOR.mu,
      S.SENSOR.assumedAcceleration, S.SENSOR.trackerMode);
    for (const field of ["positionSigma", "velocitySigma", "x", "y", "vx", "vy"])
      assert.ok(Math.abs(c[field] - expected[field]) < 1e-8, `${field}: ${c[field]} vs ${expected[field]}`);
    const packet = S.Captains.observation(w, S, ship, null, { at: w.time });
    const Doctrine = require("../captain-doctrine.cjs");
    const facets = contacts => JSON.parse(JSON.stringify(Doctrine.buildView({ time: w.time, own: ship, contacts }).contacts));
    assert.deepEqual(facets(Fleet.receiverContacts(ship)), facets(packet.contacts),
      "Doctrine reads the same whitelisted facets as the delivered player projection, without a projection copy.");
    assert.deepEqual(Object.keys(packet.contacts[0]).sort(), keys.filter(k => !["fireControl", "weaponEvidence"].includes(k)));
    assert.ok(!Object.keys(c).some(k => k.startsWith("_")));
    assert.equal(observed.own[0].receivedIntel.contacts[c.id]._evidence, undefined);
    return c;
  };
  try {
    await B.enter(w, adapter, [["a-1", "b-1"]]);
    check();
    await B.advance(w, adapter, .5); check();
    await B.advance(w, adapter, 16);
    assert.equal(w.mode, "strategic"); check();
    await B.enter(w, adapter, [["a-1", "b-1"]]);
    await B.advance(w, adapter, .5); check();
    assert.equal(check().measurementEpoch, before.measurementEpoch, "handoff never freshens evidence");
  } finally { B.discard(w); }
});

function disableReadouts(w) {
  for (const hull of w.ships) {
    hull.systems.sensor.mode = "off"; hull.systems.laser.enabled = false;
    for (const module of hull.inventory)
      if (["sensor", "laser"].includes(module.type)) module.mission = { ...hull.systems[module.type] };
  }
}
for (const rulesVersion of [19, 20]) test(`v${rulesVersion} delivered passive localization is identical before and after a handoff`, async () => {
  const Fleet = require("../fleet-intelligence.js"), strategic = deployed(rulesVersion);
  disableReadouts(strategic);
  const ship = strategic.ships[0], epoch = 4;
  const spectrum = require("../spectral-law.js").spectrumEvidence({ snr: [100, 50, 0, 0, 0, 0, 0, 0], present: 3 });
  for (let i = 0; i < 8; i++) for (const [sourceId, x, y] of [[ship.id, -20000, 0], ["a-probe", 0, 20000]]) {
    const at = i * .5;
    strategic.pendingReports.push({ type: "contact", side: "a", availableAt: epoch,
      data: { ownerId: ship.id, sourceId, kind: "bearing", channel: "scout", layer: ship.layer,
        epoch: at, receivedAt: at, receiverX: x, receiverY: y, scanId: `${sourceId}-${i}`,
        bearing: Math.atan2(120 + 3 * at - y, 1000 + 10 * at - x), bearingSigma: .001,
        angularResolution: .003, angularSpread: 0, spectrum } });
  }
  for (const [sourceId, x, y] of [[ship.id, -20000, 0], ["a-probe", 0, 20000]])
    strategic.pendingReports.push({ type: "contact", side: "a", availableAt: 5,
      data: { ownerId: ship.id, sourceId, kind: "bearing", channel: "scout", layer: ship.layer,
        epoch: 5, receivedAt: 5, receiverX: x, receiverY: y, scanId: `${sourceId}-increment`,
        bearing: Math.atan2(135 - y, 1050 - x), bearingSigma: .001,
        angularResolution: .003, angularSpread: 0, spectrum } });
  strategic.time = epoch; S.remember(strategic);
  const tactical = S.clone(strategic), adapter = { ...S, threatPairs: () => [], strikePhysicsShips: () => [] };
  const selected = w => S.observe(w, "a").contacts.filter(q => q.crossFix?.status === "localized")
    .map(q => Object.fromEntries(["id", "kind", "x", "y", "vx", "vy", "epoch", "positionSigma",
      "velocitySigma", "measurementEpoch", "bands", "crossFix"].map(k => [k, q[k]])));
  try {
    S.deliver(strategic);
    await B.enter(tactical, adapter, [["a-1", "b-1"]]);
    await B.advance(tactical, adapter, .5);
    strategic.time = tactical.time;
    const derived = selected(strategic).filter(q => q.kind === "track");
    assert.equal(derived.length, 1, "Strategic delivery must publish the same independently addressed ranged fix.");
    assert.ok(derived[0].bands);
    assert.deepEqual(selected(tactical), selected(strategic));
    const Doctrine = require("../captain-doctrine.cjs");
    const doctrine = w => JSON.parse(JSON.stringify(Doctrine.buildView({
      time: w.time, own: w.ships[0], contacts: Fleet.receiverContacts(w.ships[0]),
    }).contacts));
    assert.deepEqual(doctrine(tactical), doctrine(strategic), "Doctrine includes identical bearing and ranged facets.");
    strategic.time = 5.5; S.deliver(strategic);
    await B.advance(tactical, adapter, 1);
    assert.deepEqual(selected(tactical), selected(strategic), "Incremental fits stay current between two-second revalidations.");
    const refreshed = selected(strategic).find(q => q.kind === "track");
    assert.equal(refreshed.measurementEpoch, 5);
    await B.enter(strategic, adapter, [["a-1", "b-1"]]);
    await B.advance(strategic, adapter, .5);
    await B.advance(strategic, adapter, 16);
    assert.equal(strategic.mode, "strategic");
    const retained = Fleet.receiverContacts(ship).find(q => q.id === derived[0].id);
    assert.ok(retained?._crossFix);
    assert.equal(S.observe(strategic, "a").contacts.find(q => q.id === retained.id).measurementEpoch,
      refreshed.measurementEpoch, "Handoff does not freshen the passive evidence.");
    for (let i = 0; i < 8; i++) for (const [sourceId, x, y] of [[ship.id, -20000, 0], ["a-probe", 0, 20000]]) {
      const at = strategic.time - 3.5 + i * .5;
      strategic.pendingReports.push({ type: "contact", side: "a", availableAt: strategic.time,
        data: { ownerId: ship.id, sourceId, kind: "bearing", channel: "scout", layer: ship.layer,
          epoch: at, receivedAt: at, receiverX: x, receiverY: y, scanId: `${sourceId}-new-${i}`,
          bearing: Math.atan2(120 + 3 * at - y, 1000 + 10 * at - x), bearingSigma: .001,
          angularResolution: .003, angularSpread: 0 } });
    }
    S.deliver(strategic);
    const updated = S.observe(strategic, "a").contacts.find(q => q.id === retained.id);
    assert.equal(updated.measurementEpoch, strategic.time, "New bearings replace native publication clocks.");
  } finally { B.discard(strategic); B.discard(tactical); }
});

for (const age of [12, 20]) test(`a first ranged return ${age}s old has the same source-epoch admission in both modes`, async () => {
  const strategic = deployed();
  disableReadouts(strategic);
  strategic.time = 20;
  const ship = strategic.ships[0], epoch = strategic.time - age;
  strategic.pendingReports.push({ type: "contact", side: "a", availableAt: strategic.time,
    data: { ownerId: ship.id, sourceId: ship.id, kind: "track", channel: "targeter", layer: ship.layer,
      x: 1000, y: 120, positionSigma: 2, epoch, receivedAt: epoch, scanId: "delayed-first",
      receiverX: ship.x, receiverY: ship.y, bearing: 0, bearingSigma: .004 } });
  S.remember(strategic);
  const tactical = S.clone(strategic);
  try {
    S.deliver(strategic);
    await B.enter(tactical, S, [["a-1", "b-1"]]);
    await B.advance(tactical, S, .5);
    strategic.time = tactical.time;
    const fields = w => S.observe(w, "a").contacts.map(q => Object.fromEntries(
      ["id", "kind", "x", "y", "vx", "vy", "epoch", "positionSigma", "velocitySigma", "measurementEpoch"]
        .map(k => [k, q[k]])));
    assert.equal(fields(strategic).length, 1);
    assert.deepEqual(fields(tactical), fields(strategic));
    assert.equal(fields(tactical)[0].measurementEpoch, epoch, "Late delivery never makes evidence current.");
  } finally { B.discard(tactical); }
});

for (const rulesVersion of [19, 20]) test(`v${rulesVersion} pending measurements refresh seeded contacts across handoffs and rebuilds`, async () => {
  const Combat = require("../combat-model.js"), w = deployed(rulesVersion), ship = w.ships[0];
  for (const hull of w.ships) {
    hull.systems.sensor.mode = "off"; hull.systems.laser.enabled = false;
    for (const module of hull.inventory)
      if (["sensor", "laser"].includes(module.type)) module.mission = { ...hull.systems[module.type] };
  }
  const adapter = { ...S, threatPairs: () => [], strikePhysicsShips: () => [] };
  const measurements = [0, .25, .75].map(epoch => ({ ownerId: ship.id, sourceId: ship.id,
    channel: "targeter", kind: "track", layer: ship.layer, x: 1000 + 2 * epoch, y: 120,
    positionSigma: 2, epoch, receivedAt: epoch, scanId: `pending-${epoch}`,
    receiverX: ship.x, receiverY: ship.y, bearingSigma: .004, measuredPower: 2 + epoch,
    measuredSNR: 1 + epoch, sensorModuleIds: ship.inventory.filter(m => m.type === "sensor").map(m => m.id) }));
  for (const data of measurements) w.pendingReports.push({ type: "contact", side: "a",
    availableAt: data.epoch, data });
  S.deliver(w);
  const id = S.observe(w, "a").contacts[0].id, expected = {};
  for (const m of measurements) {
    const result = Combat.estimateTrack(expected, m, S.SENSOR);
    Object.assign(expected, result.state, { _evidence: result.evidence });
    if (result.anchor) expected._anchor = result.anchor;
  }
  let rebuilt;
  try {
    await B.enter(w, adapter, [["a-1", "b-1"]]);
    assert.equal(w.pendingReports.filter(r => r.type === "contact").length, 0);
    rebuilt = S.clone(w);
    for (const world of [w, rebuilt]) {
      await B.advance(world, adapter, 1.5);
      const c = S.observe(world, "a").contacts.find(c => c.id === id);
      assert.equal(c.observations, 3);
      assert.equal(c.measurementEpoch, .75, "native updates replace the seed's measurement clock");
      assert.equal(c.measuredPower, 2.75); assert.equal(c.measuredSNR, 1.75);
      assert.deepEqual(c.sensorModuleIds, measurements[0].sensorModuleIds);
      const received = S.observe(world, "a").own[0].receivedIntel.contacts[id];
      assert.equal(received.measuredPower, c.measuredPower);
      assert.deepEqual(received.sensorModuleIds, c.sensorModuleIds);
      const predicted = Combat.propagateTrack(expected, world.time, S.SENSOR.mu,
        S.SENSOR.assumedAcceleration, S.SENSOR.trackerMode);
      assert.ok(Math.abs(c.velocitySigma - predicted.velocitySigma) < 1e-8);
      const stored = world.intel.a.contacts.find(c => c.id === id);
      assert.equal(new Set(stored._evidence.map(m => m.observationId)).size, 3);
      await B.advance(world, adapter, 16);
      assert.equal(world.mode, "strategic");
      const epoch = world.time;
      world.pendingReports.push({ type: "contact", side: "a", availableAt: epoch,
        data: { ...measurements[0], epoch, receivedAt: epoch, x: 1000 + 2 * epoch, scanId: `after-${epoch}` } });
      S.deliver(world);
      const after = S.observe(world, "a").contacts.find(c => c.id === id);
      assert.equal(after.observations, 4, "exit retains the native filter's evidence");
      assert.equal(after.measurementEpoch, epoch);
    }
    assert.deepEqual(S.observe(rebuilt, "a"), S.observe(w, "a"));
  } finally { B.discard(w); if (rebuilt) B.discard(rebuilt); }
});

test("opponent-only entry cannot reveal aim-evaluation diagnostics", () => {
  const w = deployed(), before = S.observe(w, "a");
  w.ships[0].fireControl = { startTime: 0, endTime: 0, targets: [{ contactId: "unusable",
    pulsesEmitted: 0, evaluated: 400, eligible: 0, withheld: { "ranged-track-required": 400 } }],
    moduleTargetCoverage: { revision: 1 }, omittedEvaluations: 3 };
  const after = S.observe(w, "a");
  assert.deepEqual(after, before);
  const packet = S.Captains.observation(w, S, w.ships[0]);
  assert.deepEqual(packet.own.fireControl, before.own[0].fireControl);
});

test("replay frame times and boundaries ignore integration changes", () => {
  const { createSampler, discontinuityEvent } = require("../replay-sampling.cjs");
  const times = modes => {
    const sample = createSampler(), w = { ships: [], phase: "planning" }, result = [];
    for (let time = 0; time <= 30; time += .5) {
      Object.assign(w, { time, mode: modes(time) });
      if (sample.consider(w)) result.push(time);
    }
    return result;
  };
  assert.deepEqual(times(() => "strategic"), [0, 5, 10, 15, 20, 25, 30]);
  assert.deepEqual(times(t => t < 2 || t > 18 ? "strategic" : "tactical"), times(() => "strategic"));
  for (const type of ["tactical-interrupt", "strategic-resumed"])
    assert.equal(discontinuityEvent({ type }), false);
});
