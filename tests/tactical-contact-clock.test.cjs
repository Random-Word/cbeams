"use strict";
const restoreBoundary = require("./helpers/native-boundary.cjs");
const test = require("node:test"), assert = require("node:assert/strict");
const S = require("../system-model.js"), B = require("../system-battle.js");
const Fleet = require("../fleet-intelligence.js");
const { hash } = require("../system-service.cjs");
test("historical immutable receipts do not retain expired derived clock views", async () => {
  const { promisify } = require("node:util"), execFile = promisify(require("node:child_process").execFile);
  const { stdout } = await execFile(process.execPath, ["--expose-gc",
    require("node:path").join(__dirname, "helpers/contact-clock-memory.cjs")], { timeout: 10000 });
  const result = JSON.parse(stdout);
  assert.equal(result.retainedSources, 64);
  assert.equal(result.collectedDerivedViews, 64);
});
test("contact clocks do not share mutable geometry or mix clock origins", () => {
  const Combat = require("../combat-model.js");
  const measurement = Combat.freezeJSON({ epoch: 1, deliveredAt: 2, sensorModuleIds: ["sensor"] });
  const source = { epoch: 4, measurement, provenance: Combat.freezeJSON({ observedAt: 1, arrivedAt: 2 }) };
  const a = S.contactClock(source, 100), b = S.contactClock({ ...source, epoch: 5 }, 100);
  assert.deepEqual(a.measurement, b.measurement);
  assert.deepEqual(a.provenance, b.provenance);
  assert.equal(b.epoch, 105);
  assert.equal(S.contactClock(source, 200).measurement.epoch, 201);
  assert.equal(a.measurement.epoch, 101);
  assert.equal(source.measurement.epoch, 1);
  const mutable = { epoch: 1, deliveredAt: 2 };
  const before = S.contactClock({ measurement: mutable }, 100);
  mutable.epoch = 9;
  assert.equal(S.contactClock({ measurement: mutable }, 100).measurement.epoch, 109);
  assert.equal(before.measurement.epoch, 101);
});
test("one paused frame shares derived metadata without borrowing clocks from another frame", () => {
  const measurement = { epoch: 1, acceptedAt: 2 }, bands = { laser: { epoch: 1, presentEpoch: 1 } };
  const a = { id: "target", ownerId: "a", epoch: 2, measurement, bands };
  const b = { ...a, ownerId: "b" }, frame = { contacts: [a, b] };
  const first = S.frameContactClock(frame, a, 100), second = S.frameContactClock(frame, b, 100);
  assert.equal(first.measurement, second.measurement);
  assert.equal(first.bands, second.bands);
  assert.equal(first.ownerId, "a"); assert.equal(second.ownerId, "b");
  measurement.epoch = 3;
  const next = S.frameContactClock({ contacts: [a] }, a, 100);
  assert.equal(first.measurement.epoch, 101);
  assert.equal(next.measurement.epoch, 103);
  assert.equal(S.frameContactClock(frame, a, 200).measurement.epoch, 203);
});

function fixture({ laser = false } = {}) {
  const w = S.create(1573, 12, { rulesVersion: 21 });
  for (const side of ["a", "b"]) {
    const plan = S.observe(w, side).plan;
    plan.ships = [plan.ships[0]];
    plan.ships[0].modules = { drive: 1, sensor: 1, capture: 1, ...(laser ? { laser: 1 } : {}) };
    plan.speed = 0;
    S.deploy(w, side, plan);
  }
  w.time = 1000.25;
  return w;
}

test("absolute tactical sensing attaches paused histories at zero through restore and detaches on exit", async t => {
  const w = fixture(), entry = w.time, attached = [], attach = S.attachSensingSources;
  t.mock.method(S, "attachSensingSources", (world, sources, origin) => {
    attached.push({ world, sources, origin });
    return attach(world, sources, origin);
  });
  for (const [i, ship] of w.ships.entries())
    Object.assign(ship, { x: 100 + i * 400, y: 100, vx: 0, vy: 0, flight: { mode: "coast" } });
  w.history = {}; w.moduleHistory = {}; S.remember(w);
  let restored;
  try {
    await B.enter(w, S, [["a-1", "b-1"]]);
    await B.advance(w, S, 1);
    restored = await restoreBoundary(w);
    const live = attached.filter(q => q.sources);
    assert.equal(live.length, 2);
    assert.notEqual(live[0].sources, live[1].sources, "restore has its own native history owner");
    for (const q of live) {
      assert.equal(q.origin, 0, "absolute histories must not be shifted by fractional entry time");
      assert.ok(q.sources instanceof Map && q.sources.size > 0);
      assert.ok([...q.sources.values()].every(h => h.endTime >= entry));
    }
  } finally {
    B.discard(w);
    if (restored) B.discard(restored);
  }
  for (const world of [w, restored])
    assert.equal(attached.findLast(q => q.world === world).sources, null);
});

test("tactical contact timestamps use system time without changing elapsed durations or source evidence", () => {
  const w = fixture(), origin = w.time;
  w.time += 30;
  const contact = { id: "local", ownerId: "a-1", sourceId: "a-1", kind: "track",
    layer: 2, x: 100, y: 100, vx: 0, vy: 0, positionSigma: 1, velocitySigma: 1,
    observations: 4, epoch: 30, receivedAt: 20, deliveredAt: 22,
    createdAt: 1, exposureAt: 19, sentAt: 21, transmitAt: 18, extentEpoch: 19.5,
    lastEpoch: 19, lastCuedAt: 23, reportAge: 10, codedDelay: 2, exposureDuration: .5,
    shieldEvidence: { raised: true, observedAt: 19, heading: 0, width: 1 } };
  w.engagement = { originTime: origin, shipIds: ["a-1", "b-1"] };
  w.tacticalFrame = { contacts: [contact] };
  Fleet.advance(w, S, w.tacticalFrame);
  const before = hash(w), observed = S.observe(w, "a").contacts[0];
  for (const key of ["epoch", "receivedAt", "deliveredAt"])
    assert.equal(observed[key], contact[key] + origin, key);
  for (const key of ["createdAt", "exposureAt", "sentAt", "transmitAt", "extentEpoch", "lastEpoch", "lastCuedAt",
    "codedDelay", "exposureDuration"])
    assert.equal(Object.hasOwn(observed, key), false, key);
  assert.equal(observed.shieldEvidence.observedAt, origin + 19);
  assert.equal(observed.reportAge, 10);
  assert.equal(hash(w), before, "observation cannot rewrite the runner's local clock");
  assert.equal(S.observe(w, "b").contacts.length, 0, "clock conversion cannot broaden knowledge");
});

test("retained report age advances after tactical mode without inventing timestamps for navigation estimates", () => {
  const w = fixture();
  Fleet.settleBubbles(w);
  const picture = Fleet.ensure(w.ships.find(ship => ship.id === "a-1"));
  const estimates = [
    { id: "retained", ownerId: "a-1", sourceId: "a-1", kind: "bearing", layer: 2,
      epoch: 900, receivedAt: 901, deliveredAt: 902, reportAge: 2 },
    { id: "navigation", ownerId: "a-1", kind: "bearing", layer: 2, epoch: 999, deliveredAt: 1000 },
  ];
  for (const estimate of estimates) Fleet.setContact(picture, estimate.id, estimate);
  const before = hash(w), contacts = S.observe(w, "a").contacts;
  assert.equal(contacts[0].reportAge, w.time - 901);
  assert.equal(contacts[1].receivedAt, null);
  assert.equal(contacts[1].reportAge, null);
  assert.equal(hash(w), before);
});

test("real tactical import retains absolute receipt clocks through a paused native save", async () => {
  const w = fixture(), origin = w.time;
  let guidanceContacts = 0;
  const adapter = { ...S, navigation(ship, flight, bodies, time, contacts, fix) {
    for (const contact of contacts.filter(c => Number.isFinite(c.receivedAt))) {
      guidanceContacts++;
      assert.ok(contact.receivedAt >= origin, "guidance receives system-relative receipt times");
      assert.ok(contact.deliveredAt >= origin, "guidance receives system-relative delivery times");
    }
    return S.navigation(ship, flight, bodies, time, contacts, fix);
  } };
  for (const ship of w.ships) Object.assign(ship, {
    x: ship.side === "a" ? 100 : 300, y: 100, vx: ship.side === "a" ? 0 : -2, vy: 0,
    flight: { mode: "intercept", contactId: "pending-local-track" },
  });
  await B.enter(w, adapter, [["a-1", "b-1"]]);
  assert.equal(w.engagement.clock, "absolute-v1");
  assert.equal(w.engagement.originTime, 0);
  assert.equal(w.engagement.startTime, origin);
  assert.equal(Object.hasOwn(w.engagement.config, "moduleHistories"), false);
  await B.advance(w, adapter, 3);
  const nativeIds = new Set(w.tacticalFrame.contacts.filter(c => c.ownerId === "a-1").map(c => c.id));
  assert.ok(w.intel.a.contacts.every(c => nativeIds.has(c.id)),
    "The tactical native detector is the only ordinary-contact producer, not a second SYSTEM tracker.");
  assert.equal(w.pendingReports.filter(r => r.type === "contact").length, 0);
  assert.ok(guidanceContacts > 0, "guidance consumed real delivered contacts");
  assert.ok(w.tacticalFrame.contacts.length, "the physical runner delivered real contacts");
  for (const contact of w.tacticalFrame.contacts) {
    const side = contact.ownerId.startsWith("a-") ? "a" : "b";
    const imported = w.intel[side].contacts.find(c => c.id === contact.id);
    assert.equal(imported.receivedAt, contact.receivedAt);
    assert.equal(imported.createdAt, contact.createdAt);
    const observed = S.observe(w, side).contacts.find(c => c.id === contact.id);
    assert.equal(observed.receivedAt, imported.receivedAt, "the same contact is not shifted twice");
  }
  const restored = await restoreBoundary(w);
  await B.advance(w, S, 1);
  await B.advance(restored, S, 1);
  assert.equal(hash(restored), hash(w));
});

test("paused settlement borrows one native picture until a real observation escapes", async () => {
  const Combat = require("../combat-model.js"), w = fixture();
  w.rules = { ...w.rules, version: 21 }; w.rulesVersion = 21;
  for (const [i, ship] of w.ships.entries())
    Object.assign(ship, { x: 100 + i * 400, y: 100, vx: 0, vy: 0, flight: { mode: "coast" } });
  w.history = {}; w.moduleHistory = {}; S.remember(w);
  let settlements = 0, retained;
  const adapter = { ...S, afterStep(world, dt, frame) {
    S.afterStep(world, dt, frame);
    const native = Combat.frameSettlement(frame);
    assert.ok(native);
    for (const owner of native.owners) {
      const hull = world.ships.find(s => s.id === owner.id);
      for (const contact of owner.contacts.filter(q => !q.mergedInto))
        assert.equal(hull.receivedIntel.contacts[contact.id], contact, "settlement aliases its owner, not a clone");
    }
    if (native.owners.some(owner => owner.contacts.length)) {
      const ship = world.ships[0], view = Fleet.snapshot(ship);
      assert.ok(view.contacts.every(q => !Object.keys(q).some(k => k.startsWith("_"))));
      retained ||= { view, copy: S.clone(view) };
    }
    settlements++;
  } };
  await B.enter(w, adapter, [["a-1", "b-1"]]);
  await B.advance(w, adapter, 3);
  assert.ok(settlements >= 6);
  assert.ok(retained);
  assert.deepEqual(retained.view, retained.copy, "later native updates cannot rewrite an officer observation");
  assert.ok(w.ships.flatMap(ship => Fleet.snapshot(ship).contacts)
    .every(q => !Object.keys(q).some(k => k.startsWith("_"))), "publications withhold the retained filter state");
});

test("an unchanged native fit keeps an unexpired boundary cue across changing frame epochs", async () => {
  const Doctrine = require("../captain-doctrine.cjs"), w = fixture();
  w.rules = { ...w.rules, version: 21 }; w.rulesVersion = 21;
  for (const [i, ship] of w.ships.entries())
    Object.assign(ship, { x: 100 + i * 120, y: 100, vx: i ? -1 : 0, vy: 0, flight: { mode: "coast" } });
  const own = w.ships[0];
  own.systems.sensor = { ...own.systems.sensor, active: true, mode: "fixed", heading: 0, width: .3 };
  w.history = {}; w.moduleHistory = {}; S.remember(w);
  let prior, compared = 0;
  const adapter = { ...S, afterStep(world, dt, frame) {
    S.afterStep(world, dt, frame);
    const contact = Fleet.receiverContacts(own).find(c => c.kind === "track");
    if (!contact) return;
    const time = frame.time, estimate = Doctrine.patternEstimateStamp(contact);
    const observedAt = Fleet.observationEpoch(contact);
    if (prior?.id === contact.id && prior.observationId === contact.observationId &&
        prior.observedAt === observedAt && prior.epoch < contact.epoch) {
      const { pattern } = Doctrine.buildView({ time, own: { ...own, layer: contact.layer }, contacts: [contact],
        pattern: { directive: prior.directive } });
      if (JSON.stringify(estimate) === JSON.stringify(prior.directive.estimate)) {
        assert.equal(pattern.directive?.boundaryKm, -5);
        compared++;
      }
    }
    prior = { id: contact.id, observationId: contact.observationId, observedAt, epoch: contact.epoch,
      directive: { contactId: contact.id, observationId: contact.observationId,
        observedAt, estimate, boundaryKm: -5, deliveredAt: time, expiresAt: time + 20 } };
  } };
  try {
    await B.enter(w, adapter, [["a-1", "b-1"]]);
    await B.advance(w, adapter, 4);
    assert.ok(compared > 0, "observed a real native track projected at multiple frame epochs without a refit");
  } finally { B.discard(w); }
});

test("scalar settlements publish the full native geometry and causal evidence at fractional epochs", async () => {
  const Combat = require("../combat-model.js"), w = fixture();
  w.rules = { ...w.rules, version: 21 }; w.rulesVersion = 21;
  for (const [i, ship] of w.ships.entries())
    Object.assign(ship, { x: 100 + i * 400, y: 100, vx: i ? -2 : 0, vy: 0, flight: { mode: "coast" } });
  w.history = {}; w.moduleHistory = {}; S.remember(w);
  let compared = 0;
  const adapter = { ...S, afterStep(world, dt, frame) {
    S.afterStep(world, dt, frame);
    const full = Combat.materializeFrame(frame).contacts;
    for (const side of ["a", "b"]) for (const actual of S.observe(world, side).contacts) {
      const expected = full.find(q => q.ownerId === actual.ownerId && q.id === actual.id);
      assert.ok(expected);
      const projected = Fleet.playerContact(expected, world.time);
      for (const key of Object.keys(projected))
        assert.deepEqual(actual[key], projected[key], key);
      for (const key of ["x", "y", "vx", "vy", "positionSigma", "velocitySigma"])
        if (Number.isFinite(expected[key]))
          assert.ok(Math.abs(actual[key] - expected[key]) < 1e-10, key);
      if (expected.covariance) for (let row = 0; row < 4; row++) for (let col = 0; col < 4; col++)
        assert.ok(Math.abs(actual.covariance[row][col] - expected.covariance[row][col]) < 1e-10);
      assert.ok(!Object.keys(actual).some(k => k.startsWith("_")), "a live observation cannot leak native internals");
      compared++;
    }
  } };
  await B.enter(w, adapter, [["a-1", "b-1"]]);
  await B.advance(w, adapter, 4);
  assert.ok(compared > 8, "real delivered contacts were checked across multiple settlements");
});

test("inert core reviews consume scalar settlement evidence without creating Fleet snapshots", async t => {
  const w = fixture();
  w.rules = { ...w.rules, version: 21 }; w.rulesVersion = 21;
  for (const [i, ship] of w.ships.entries())
    Object.assign(ship, { x: 100 + i * 400, y: 100, vx: 0, vy: 0, flight: { mode: "coast" } });
  w.history = {}; w.moduleHistory = {}; S.remember(w);
  const runtime = S.Captains.createRuntime();
  try {
    await B.enter(w, S, [["a-1", "b-1"]]);
    t.mock.method(Fleet, "snapshot", () => assert.fail("An inert core review materialized its full picture."));
    await B.advance(w, S, 3, runtime);
    assert.ok(w.ships.every(ship => ship.captainReview?.time >= 1000.25));
    assert.equal(runtime.entries.length, 0);
    assert.ok(w.ships.some(ship => Object.keys(ship.receivedIntel.contacts).length));
  } finally { B.discard(w); }
});

test("native contact publication reuses only its paused frame and detaches escaped observations", async () => {
  const Combat = require("../combat-model.js"), w = fixture();
  const freeze = value => {
    if (!value || typeof value !== "object" || Object.isFrozen(value)) return;
    Object.values(value).forEach(freeze); Object.freeze(value);
  };
  w.rules = { ...w.rules, version: 21 }; w.rulesVersion = 21;
  for (const [i, ship] of w.ships.entries())
    Object.assign(ship, { x: 100 + i * 400, y: 100, vx: i ? -2 : 0, vy: 0, flight: { mode: "coast" } });
  w.history = {}; w.moduleHistory = {}; S.remember(w);
  let compared = 0, prior;
  const adapter = { ...S, afterStep(world, dt, frame) {
    const settlement = Combat.frameSettlement(frame), project = settlement.project;
    let calls = 0;
    settlement.project = (...args) => { calls++; return project(...args); };
    S.afterStep(world, dt, frame);
    const ship = world.ships[0], first = Fleet.snapshot(ship);
    if (!first.contacts.length) return;
    const initialCalls = calls, second = Fleet.snapshot(ship);
    assert.ok(initialCalls > 0, "a new frame must project its current native contacts");
    assert.equal(calls, initialCalls, "another observation of this frame must not repeat projection");
    const expected = S.clone(second);
    assert.equal(second.contacts, first.contacts, "one frozen publication per paused frame");
    if (first.contacts[0].covariance) assert.throws(() => { first.contacts[0].covariance[0][0] += 10000; }, TypeError);
    assert.throws(() => { first.contacts[0].receivedAt = -1; }, TypeError);
    freeze(second);
    assert.deepEqual(Fleet.snapshot(ship), expected);
    if (prior) assert.deepEqual(prior.view, prior.copy, "later physics cannot rewrite an escaped observation");
    prior = { view: second, copy: expected };
    compared++;
  } };
  try {
    await B.enter(w, adapter, [["a-1", "b-1"]]);
    await B.advance(w, adapter, 4);
    assert.ok(compared > 3);
  } finally { B.discard(w); }
});

test("scalar native reviews preserve full-view core and watch decisions at every settlement", async t => {
  const Combat = require("../combat-model.js"), C = S.Captains;
  for (const { watched, lostResponse } of [{ watched: false }, { watched: true },
    { watched: true, lostResponse: true }]) {
    const w = fixture();
    w.rules = { ...w.rules, version: 21 }; w.rulesVersion = 21;
    for (const [i, ship] of w.ships.entries()) {
      Object.assign(ship, { x: 100 + i * 400, y: 100, vx: 0, vy: 0, flight: { mode: "coast" } });
      if (watched) C.assign(ship, { ...C.standingOrders(), watch: { options: [],
        wakeWhen: [{ id: "close", condition: { type: "contact-within", rangeKm: 1000 } }],
        decisionSeconds: 30 }, ...(lostResponse ? { responses: [{ id: "sensor-after-damage", when: "damage",
          description: "Use the sensor after damage.", orders: { systems: { sensor: { active: true } } } }] } : {}) });
    }
    w.history = {}; w.moduleHistory = {}; S.remember(w);
    const reference = S.clone(w), options = watched ? { strategy: { ...C.algorithms } } : {};
    const fast = C.createRuntime(options), full = C.createRuntime(options);
    const candidate = { ...S, afterStep(world, dt, frame) {
      S.afterStep(world, dt, frame);
      if (lostResponse && world.time >= 1001.25)
        for (const ship of world.ships) ship.inventory.find(m => m.type === "sensor").hp = 0;
    } };
    const adapter = { ...candidate, Captains: { ...C, async review(...args) {
      const mock = t.mock.method(Combat, "frameSettlement", () => null);
      try { return await C.review(...args); } finally { mock.mock.restore(); }
    } } };
    try {
      await B.enter(w, candidate, [["a-1", "b-1"]]);
      await B.enter(reference, adapter, [["a-1", "b-1"]]);
      for (let i = 0; i < 8; i++) {
        await B.advance(w, candidate, .5, fast);
        await B.advance(reference, adapter, .5, full);
        for (const side of ["a", "b"]) assert.deepEqual(S.observe(w, side), S.observe(reference, side));
        for (let i = 0; i < w.ships.length; i++)
          assert.deepEqual(w.ships[i].captainReview, reference.ships[i].captainReview);
        assert.deepEqual(fast.entries, full.entries, "officer packets retain their exact request hashes");
      }
    } finally { B.discard(w); B.discard(reference); }
  }
});

test("a native ranged estimate survives sharing an original observation with a bearing", async () => {
  const w = S.create(1573, 24, { rulesVersion: 21 });
  for (const side of ["a", "b"]) {
    const plan = S.observe(w, side).plan, template = plan.ships[0];
    plan.speed = 0;
    plan.ships = Array.from({ length: 3 }, (_, i) => ({ ...S.clone(template),
      id: `${side}-${i + 1}`, offset: (template.offset || 0) + i * 20,
      modules: { drive: 3, sensor: 1, capture: 1 } }));
    S.deploy(w, side, plan);
  }
  for (const [i, ship] of w.ships.entries()) {
    Object.assign(ship, { layer: 2, x: ship.side === "a" ? 100 + (i === 1 ? 100 : 0) : 2100,
      y: 100 + (i === 2 ? 100 : 0), vx: 0, vy: 0, flight: { mode: "coast" } });
    Object.assign(ship.systems.sensor, { mode: "fixed", width: Math.PI * 2, heading: 0,
      active: true, schedule: { period: 2, duty: 1, phase: 0 } });
    for (const module of ship.inventory) if (module.type === "sensor") module.mission = S.clone(ship.systems.sensor);
  }
  w.history = {}; w.moduleHistory = {}; S.remember(w);
  await B.enter(w, S, [["a-1", "b-1"]]);
  await B.advance(w, S, 12, S.Captains.createRuntime());
  const native = w.tacticalFrame.contacts.filter(q => q.ownerId === "a-1");
  const ranged = native.find(q => q.kind === "track" && q.channel === "passive-cross-fix");
  assert.ok(ranged, "the native receiver derived a ranged estimate from delivered originals");
  assert.ok(native.some(q => q.kind === "bearing" && q.observationId === ranged.observationId),
    "both representations intentionally share an original observation");
  assert.ok(S.observe(w, "a").contacts.some(q => q.id === ranged.id && q.kind === "track" && q.covariance),
    "original-receipt deduplication cannot remove the delivered derived estimate");
});

test("captain reviews retain causal measurements at fractional laser openings, including after restore", async () => {
  const Captains = require("../captain-model.js");
  const w = fixture({ laser: true });
  w.time = .75;
  for (const [i, ship] of w.ships.entries()) {
    Object.assign(ship, { layer: 2, x: 100 + i * 500, y: 100, vx: 0, vy: 0, flight: { mode: "coast" } });
    S.applyCommands(w, ship.side, { groups: [{ shipIds: [ship.id], systems: {
      sensor: { mode: "fixed", heading: 0, width: Math.PI * 2, active: true },
      laser: { enabled: i === 0, mode: "fixed", heading: Math.PI / 2, width: .1,
        schedule: { period: 2.3, duty: .1, phase: .6 } },
    } }] }, { assess: false });
    Captains.assign(ship, { ...Captains.standingOrders(), reviewSeconds: 5 });
  }
  const runtime = () => Object.assign(Captains.createRuntime(), { turn: 0 });
  w.history = {}; w.moduleHistory = {}; S.remember(w);
  await B.enter(w, S, [["a-1", "b-1"]]);
  const checkpointAt = w.time + 100;
  while (w.time < checkpointAt - 1e-8) await B.advance(w, S, checkpointAt - w.time, runtime());
  const cached = S.clone(w);
  await S.restoreRuntime(cached, await S.exportRuntime(w));
  for (const world of [w, cached]) {
    await B.advance(world, S, 4, runtime());
    const observations = world.ships.flatMap(ship => Object.values(ship.receivedIntel.contacts));
    const delayed = observations.filter(o => o.measurement?.epoch >= 103.75);
    assert.ok(delayed.length > 0, "the deferred originals must be delivered, not dropped");
    for (const { measurement: m } of observations.filter(o => o.measurement)) {
      assert.ok(m.epoch <= m.receivedAt && m.receivedAt <= m.deliveredAt &&
        m.deliveredAt <= m.acceptedAt && m.acceptedAt <= world.time, JSON.stringify(m));
    }
    assert.ok(delayed.every(o => o.measurement.acceptedAt >= 104.1));
  }
  assert.equal(hash(cached), hash(w), "runtime restoration preserves causal admission");
});

test("receiver evidence identities survive leaving and reentering tactical mode and boundary reconstruction", async () => {
  const w = fixture();
  for (const ship of w.ships) {
    Object.assign(ship, { x: ship.side === "a" ? 100 : 300, y: 100, vx: 0, vy: 0 });
    Object.assign(ship.systems.sensor, { mode: "fixed", width: Math.PI * 2, active: false });
  }
  const pairs = [["a-1", "b-1"]];
  const adapter = { ...S, threatPairs: () => [], strikePhysicsShips: () => [] };
  const advance = (world, seconds) => B.advance(world, adapter, seconds, S.Captains.createRuntime());
  await B.enter(w, adapter, pairs);
  await advance(w, 2);
  await advance(w, 16);
  assert.equal(w.mode, "strategic", "the quiet engagement closes through the ordinary transition");
  assert.equal(w.engagement, null);
  const original = new Map(w.ships.map(ship => [ship.id, {
    seen: S.clone(ship.receivedIntel.seen),
    contacts: new Set(Object.keys(ship.receivedIntel.contacts)),
  }]));
  assert.ok([...original.values()].every(value =>
    Object.keys(value.seen).some(key => Number.isSafeInteger(Number(key)))));
  const boundary = S.clone(w), reentryAt = w.time;
  for (const world of [w, boundary]) {
    await B.enter(world, adapter, pairs);
    await advance(world, 2);
    for (const ship of world.ships) {
      const before = original.get(ship.id);
      for (const [id, receipt] of Object.entries(before.seen))
        assert.deepEqual(ship.receivedIntel.seen[id], receipt, "old intrinsic tuples stay exact");
      const fresh = Object.entries(ship.receivedIntel.seen)
        .filter(([id]) => Number.isSafeInteger(Number(id)) && !Object.hasOwn(before.seen, id));
      assert.ok(fresh.length > 0, "new measurements are admitted, not silently discarded as duplicates");
      assert.ok(Object.values(ship.receivedIntel.contacts)
        .some(contact => fresh.some(([id]) => Number(id) === contact.observationId) &&
          contact.measurement.epoch >= reentryAt));
      assert.ok(world.tacticalFrame.contacts.filter(c => c.ownerId === ship.id)
        .some(c => before.contacts.has(c.id)), "reentry keeps the receiver's existing hypotheses");
      assert.equal(Object.hasOwn(S.observe(world, ship.side).own.find(s => s.id === ship.id),
        "receiverIdentityCounters"), false, "internal identity allocation is not player evidence");
    }
  }
  assert.equal(hash(boundary), hash(w), "cold boundary reconstruction mints the same new evidence");
  const cached = S.clone(w);
  await S.restoreRuntime(cached, await S.exportRuntime(w));
  await advance(w, 1);
  await advance(cached, 1);
  assert.equal(hash(cached), hash(w), "runtime checkpoint restoration retains the counter frontier");
});
