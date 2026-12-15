"use strict";
const test = require("node:test"), assert = require("node:assert/strict");
const S = require("../system-model.js"), C = require("../combat-model.js");
const B = require("../system-battle.js"), F = require("../fleet-intelligence.js");
const Play = require("../play-state.js");
const Codec = require("../combat-checkpoint.js");

function rays({ baseline = 20000, parallel = false, offset = 0, target = "one" } = {}) {
  const rows = [];
  for (const [sourceId, x, y] of [["left", -20000, 0], ["above", parallel ? -20000 : 0, baseline]]) {
    for (let i = 0; i < 8; i++) {
      const epoch = i * .5 + (sourceId === "above" ? .13 : 0), tx = 10 * epoch + offset, ty = 3 * epoch;
      rows.push({ kind: "bearing", channel: "scout", sourceId, observationId: `${sourceId}-${target}-${i}`,
        receiverX: x, receiverY: y, epoch, receivedAt: epoch, deliveredAt: epoch + (sourceId === "above" ? .1 : 0),
        bearing: Math.atan2(ty - y, tx - x), bearingSigma: .001,
        spectrum: { snr: [100, 50, 0, 0, 0, 0, 0, 0] } });
    }
  }
  return rows;
}
const policy = { ...C.DEFAULTS, maxSpeed: 600, signalPropagation: "instant-v1" };
test("passive fits reuse numeric collation without changing the ordered numerical fit", () => {
  const evidence = [];
  for (const [sourceId, x, y] of [["array-10", -20000, 0], ["array-2", 0, 20000]])
    for (let i = 0; i < 8; i++) {
      const epoch = i * .5;
      evidence.push({ kind: "bearing", channel: "scout", sourceId, observationId: `${sourceId}-${i}`,
        receiverX: x, receiverY: y, epoch, receivedAt: epoch, deliveredAt: epoch,
        bearing: Math.atan2(3 * epoch - y, 10 * epoch - x), bearingSigma: .001 });
    }
  const original = String.prototype.localeCompare;
  let numericComparisons = 0, fit, groups;
  String.prototype.localeCompare = function (other, locale, options) {
    if (options?.numeric) numericComparisons++;
    return original.call(this, other, locale, options);
  };
  try {
    fit = C.fitPassiveBearings(evidence.reverse(), 4, policy);
    groups = C.passiveCrossFixes(["array-10", "array-2"].map(sourceId => ({
      ...evidence.find(r => r.sourceId === sourceId), id: sourceId,
      _passiveRays: evidence.filter(r => r.sourceId === sourceId),
    })), 4, policy);
  } finally { String.prototype.localeCompare = original; }
  assert.equal(numericComparisons, 0, "Sort comparisons must not recreate ICU numeric collators.");
  // R47: reordered arithmetic need not be bitwise; floats within max(1e-9 abs, 1e-9 rel), residual abs-floored.
  const near = (actual, expected, floor = 1e-9) => assert.ok(Math.abs(actual - expected) <= Math.max(floor, 1e-9 * Math.abs(expected)),
    `${actual} != ${expected}`);
  [fit.x, fit.y, fit.vx, fit.vy, fit.positionSigma, fit.velocitySigma].forEach((value, i) =>
    near(value, [34.99999999999941, 10.499999999985448, 9.999999999999861, 2.999999999993538,
      13.292870220430778, 7.074328465939008][i]));
  near(fit.residual, 8.108467040483807e-26, 1e-18);
  fit.covariance.forEach((row, i) => row.forEach((value, j) => near(value, [
    [176.03882933326253, -0.16805487325332844, 69.73888320565106, -0.06143435331604324],
    [-0.16805487325332846, 176.6577086302881, -0.06143418942315225, 69.96493968980029],
    [69.73888320565106, -0.06143418942315225, 49.94617381557137, -0.025544664342689],
    [-0.061434353316043244, 69.96493968980029, -0.025544664342689, 50.03959464361502],
  ][i][j])));
  assert.deepEqual(groups[0].contacts.map(c => c.id), ["array-2", "array-10"]);
  const { nearestRange, extentSigma, ...resolved } = groups[0].fit;
  assert.deepEqual(resolved, fit);
});
function hypotheses(rows) {
  const result = [];
  for (const sourceId of [...new Set(rows.map(r => r.sourceId))])
    for (const target of [...new Set(rows.filter(r => r.sourceId === sourceId).map(r => r.observationId.split("-")[1]))]) {
      const evidence = rows.filter(r => r.sourceId === sourceId && r.observationId.split("-")[1] === target);
      result.push({ ...evidence.at(-1), id: `${sourceId}-${target}`, _passiveRays: evidence });
    }
  return result;
}
test("numeric evidence ordinals preserve legal mixed-case and long-integer hull IDs", () => {
  const ids = ["a-A", "a-a", "a-9007199254740993", "a-9007199254740992"];
  const positions = [[-20000, 0], [0, 20000], [20000, 0], [0, -20000]];
  const contacts = ids.map((sourceId, index) => {
    const [x, y] = positions[index], evidence = [];
    for (let i = 0; i < 8; i++) {
      const epoch = i * .5;
      evidence.push({ kind: "bearing", channel: "scout", sourceId, observationId: `${sourceId}-${i}`,
        receiverX: x, receiverY: y, epoch, receivedAt: epoch, deliveredAt: epoch,
        bearing: Math.atan2(3 * epoch - y, 10 * epoch - x), bearingSigma: .001 });
    }
    return { ...evidence.at(-1), id: sourceId, _passiveRays: evidence };
  });
  const order = new Intl.Collator("en", { numeric: true });
  const expected = ids.slice().sort(order.compare), groups = C.passiveCrossFixes(contacts, 4, policy);
  assert.equal(groups[0].fit.origins, 4);
  assert.deepEqual(groups[0].contacts.map(q => q.id), expected);
  assert.deepEqual(groups[0].rays.filter(r => r.epoch === 0).map(r => r.sourceId), expected);
});
test("ordered passive merges preserve earliest delivery without aliasing distinct source-receipt pairs", () => {
  const evidence = rays(), left = evidence.filter(r => r.sourceId === "left"),
    right = evidence.filter(r => r.sourceId === "above");
  right.forEach((row, i) => { row.sourceId = "left:part"; row.observationId = `row-${i}`; });
  left[0].observationId = "part:row-0"; left[0].deliveredAt = .5;
  const contacts = [{ id: "left", sourceId: "left", kind: "bearing", _passiveRays: left },
    { id: "right", sourceId: "left:part", kind: "bearing", _passiveRays: right }];
  const expected = C.fitPassiveBearings([...left, ...right], 4, policy);
  assert.ok(expected);
  assert.equal(expected.rays, left.length + right.length);
  const { nearestRange, extentSigma, ...resolved } = C.passiveCrossFixes(contacts, 4, policy, {})[0].fit;
  assert.deepEqual(resolved, expected);
});
function fixture(rulesVersion = 21, armed = false, twoTargets = false) {
  const w = S.create(1573, 73, { scenario: "skirmish-v1", budget: 25, rulesVersion });
  for (const side of ["a", "b"]) {
    const plan = S.observe(w, side).plan, template = plan.ships[0];
    const ships = side === "a" ? [{ drive: 1, capture: 1, sensor: 1, ...(armed ? { laser: 1, deceiver: 1 } : {}) },
      { drive: 1, sensor: 1 }] : Array.from({ length: twoTargets ? 2 : 1 }, () => ({ drive: 1, capture: 1, sensor: 1 }));
    plan.ships = ships.map((modules, i) => ({ ...structuredClone(template), id: `${side}-${i + 1}`,
      name: `${side}-${i + 1}`, offset: i * 10, modules }));
    const spent = plan.ships.reduce((n, ship) => n + Object.entries(ship.modules)
      .reduce((n, [type, count]) => n + S.COSTS[type] * count, 0), 0);
    if (spent < 25) plan.ships.push({ ...structuredClone(template), id: `${side}-reserve`, name: "Reserve",
      offset: 100, modules: { drive: 25 - spent } });
    S.deploy(w, side, plan);
  }
  for (const [i, ship] of w.ships.entries()) {
    Object.assign(ship, { layer: 0, x: 3000000 + i * 3000, y: 0, vx: 10, vy: 0, nextFleetReport: 0 });
    Object.assign(ship.systems.sensor, { mode: "off", active: false });
    ship.systems.laser.enabled = false; ship.systems.shield.enabled = false;
  }
  const [main, probe] = w.ships, enemy = w.ships.find(s => s.side === "b");
  Object.assign(enemy, { x: main.x + 20000, y: 0 });
  Object.assign(probe, { x: enemy.x, y: enemy.y + 20000 });
  for (const ship of [main, probe]) S.applyCommands(w, "a", { groups: [{ shipIds: [ship.id], systems: {
    sensor: { mode: "fixed", active: false, heading: Math.atan2(enemy.y - ship.y, enemy.x - ship.x), width: .05 },
  } }] });
  S.applyCommands(w, "b", { groups: [{ shipIds: [enemy.id],
    flight: { mode: "burn", heading: 0, power: 1, duration: 20 }, systems: {
      sensor: { mode: "fixed", active: true, heading: Math.PI, width: Math.PI * 2 },
    } }] });
  if (twoTargets) {
    const other = w.ships.find(s => s.id === "b-2");
    Object.assign(other, { x: enemy.x + 3000, y: enemy.y + 3000 });
    for (const ship of [main, probe]) S.applyCommands(w, "a", { groups: [{ shipIds: [ship.id], systems: {
      sensor: { mode: "fixed", active: false, heading: Math.atan2(enemy.y - ship.y, enemy.x - ship.x), width: 1 },
    } }] });
    S.applyCommands(w, "b", { groups: [{ shipIds: [other.id],
      flight: { mode: "burn", heading: 0, power: 1, duration: 20 }, systems: {
        sensor: { mode: "fixed", active: true, heading: Math.PI, width: Math.PI * 2 },
      } }] });
  }
  S.remember(w);
  return { w, main, probe, enemy };
}
const fixes = (w, id) => S.observe(w, "a").contacts.filter(c =>
  c.ownerId === id && c.kind === "track" && c.crossFix?.status === "localized");

test("native perpendicular 20,000 km passive relay cross-fixes, guides a hunter, and stays private", async t => {
  const { w, main, probe, enemy } = fixture(21, true);
  await B.enter(w, S, [[main.id, enemy.id], [probe.id, enemy.id]]);
  let firstDetection = null, firstFix = null;
  for (let i = 0; i < 20 && firstFix === null; i++) {
    await B.advance(w, S, .5);
    const contacts = S.observe(w, "a").contacts.filter(c => c.ownerId === main.id);
    if (contacts.length && firstDetection === null) firstDetection = w.time;
    if (fixes(w, main.id).length) firstFix = w.time;
  }
  F.advance(w, S, w.tacticalFrame);
  const contact = fixes(w, main.id)[0];
  assert.ok(contact, JSON.stringify(S.observe(w, "a").contacts));
  const error = Math.hypot(contact.x - enemy.x, contact.y - enemy.y);
  assert.ok(error <= 3 * contact.positionSigma, `error=${error}, sigma=${contact.positionSigma}`);
  assert.equal(contact.provenance.kind, "passive-cross-fix");
  assert.ok(contact.crossFix.rayCount >= 6);
  assert.ok(contact.crossFix.baselineKm > 28000);
  assert.ok(contact.covariance.length === 4);
  for (const reviewOnly of [false, true]) {
    const local = F.snapshot(main, { reviewOnly }).contacts.find(c => c.id === contact.id);
    assert.deepEqual(local.crossFix, contact.crossFix);
    assert.equal(local.provenance.kind, "passive-cross-fix");
    const relay = F.contact(local);
    assert.equal(Object.hasOwn(relay, "crossFix"), false);
    assert.equal(Object.hasOwn(relay, "provenance"), false);
  }
  for (const ray of S.observe(w, "a").contacts.filter(c => c.ownerId === main.id && c.kind === "bearing")) {
    const retained = F.snapshot(main).contacts.find(c => c.id === ray.id);
    assert.equal(retained?.kind, "bearing", "derived fixes must not alias or overwrite their supporting rays");
    assert.notEqual(retained.provenance.kind, "passive-cross-fix");
  }
  const radioBefore = JSON.stringify(w.fleetRadio), receiverBefore = JSON.stringify(probe.receivedIntel);
  for (const data of [contact, F.contact(contact), F.snapshot(main).contacts.find(c => c.id === contact.id)])
    F.transmit(w, S, main, "contact", data, [probe.id]);
  assert.equal(JSON.stringify(w.fleetRadio), radioBefore, "derived cross-fixes must not be rebroadcast");
  assert.equal(F.receive(w, probe, { id: "foreign-cross-fix", kind: "contact", originId: main.id,
    observedAt: contact.epoch, sentAt: w.time, data: contact }, { at: w.time }), false);
  assert.equal(JSON.stringify(probe.receivedIntel), receiverBefore, "foreign cross-fixes cannot overwrite local evidence");
  t.diagnostic(JSON.stringify({ errorKm: error, sigmaKm: contact.positionSigma, errorOverSigma: error / contact.positionSigma,
    firstDetection, firstFix, timeToFixSeconds: firstFix - firstDetection }));
  const own = S.observe(w, "a"), projection = Play.commander(own);
  assert.ok(projection.contacts.some(c => c.crossFix?.status === "localized"), JSON.stringify(projection.contacts));
  assert.ok(JSON.stringify(Play.situation(projection)).includes("baselineKm"));
  const inspection = Play.inspect(projection, { kind: "contact", id: contact.id, facet: "full" });
  assert.ok(JSON.stringify(inspection).includes("passive-cross-fix"));
  const captain = Play.captain({ time: w.time, own: own.own.find(s => s.id === main.id),
    contacts: own.contacts.filter(c => c.ownerId === main.id), public: { rules: own.rules } });
  assert.ok(JSON.stringify(Play.inspect(captain, { kind: "contact", id: contact.id, facet: "full" })).includes("baselineKm"));
  assert.ok(JSON.stringify(Play.situation(projection, { board: true })).includes("baselineKm"));
  if (process.env.PASSIVE_CROSS_FIX_ARTIFACTS) {
    const fs = require("node:fs"), path = require("node:path"), dir = path.resolve(process.env.PASSIVE_CROSS_FIX_ARTIFACTS);
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, "observation.json"), JSON.stringify({ ...own,
      matchId: "11111111-1111-4111-8111-111111111111", buildId: "passive-fixture" }));
  }
  for (const view of [own.contacts, projection]) {
    const text = JSON.stringify(view);
    for (const id of [enemy.id, ...enemy.inventory.map(m => m.id)])
      assert.equal(text.includes(`"${id}"`), false, `target physical identity leaked: ${id}`);
  }
  // The opponent knows its own hardware, but cannot learn the receiving fleet's physical IDs.
  const opposing = S.observe(w, "b");
  for (const view of [opposing, Play.commander(opposing)]) {
    const text = JSON.stringify(view);
    for (const ship of w.ships.filter(s => s.side === "a"))
      for (const id of [ship.id, ...ship.inventory.map(m => m.id)])
        assert.equal(text.includes(`"${id}"`), false, `opposing projection leaked physical identity: ${id}`);
  }
  const command = { groups: [{ shipIds: [main.id], flight: { mode: "intercept", contactId: contact.id },
    systems: { laser: { enabled: true, mode: "track", targetId: contact.id },
      deceiver: { mode: "track", targetId: contact.id, width: .2, effect: "conceal", signalTargetId: "self",
        concealBands: ["drive", "laser", "sensor"] } } }],
    continue: w.ships.filter(s => s.side === "a" && s.id !== main.id).map(s => s.id) };
  assert.equal(S.validateSubmission(w, "a", command).valid, true);
  S.applyCommands(w, "a", command);
  const before = { vx: main.vx, vy: main.vy };
  await S.advance(w, 60);
  assert.ok(Math.hypot(main.vx - before.vx, main.vy - before.vy) > .1, "hunter must execute contact-addressed guidance");
  assert.equal(main.flight.contactId, contact.id);
  assert.equal(main.systems.laser.targetId, contact.id);
  assert.equal(main.systems.deceiver.targetId, contact.id);
});

test("native duplicate relay survives checkpoint restore without new precision or freshness", async () => {
  const { w, main, probe, enemy } = fixture();
  await B.enter(w, S, [[main.id, enemy.id], [probe.id, enemy.id]]);
  await B.advance(w, S, 3);
  const contact = fixes(w, main.id)[0];
  assert.ok(contact);
  const saved = await B.exportRuntime(w, S);
  const quiet = duplicate => {
    const state = Codec.unpack(saved.runner.state, v => {
      const random = () => .5; random.checkpoint = () => v; return random;
    });
    const obs = state.observers.get(main.id), q = obs.contacts.find(q => q.id === contact.id);
    const old = obs.contacts.flatMap(q => q._passiveRays || []).find(r => r.sourceId === probe.id);
    assert.ok(old && obs.seen.has(old.observationId));
    for (const body of state.bodies) {
      body.orders.sensor.mode = "off";
      body.orders.navigation.mode = "coast";
      body.controller = { type: "coast", cadence: .5, parameters: {} };
      for (const part of body.modules) if (part.type === "sensor" && part.mission) part.mission.mode = "off";
    }
    state.pending = duplicate ? [{ ...old, transport: "em", sentAt: state.time,
      deliveredAt: state.time + .05, sendX: probe.x, sendY: probe.y }] : [];
    return { checkpoint: { ...saved.runner, state: Codec.pack(state) },
      last: { epoch: q._measurement.epoch, deliveredAt: q.deliveredAt, observations: q.observations } };
  };
  const plain = quiet(false), duplicate = quiet(true);
  const restore = checkpoint => C.createInteractiveRun(checkpoint.config, { restoreCheckpoint: checkpoint,
    retainContacts: checkpoint.policy.retainContacts, beamRange: checkpoint.policy.beamRange,
    eventTypes: checkpoint.policy.eventTypes && new Set(checkpoint.policy.eventTypes),
    publishDiagnostics: checkpoint.publishDiagnostics, frameHistory: checkpoint.frameHistory });
  const run = restore(plain.checkpoint), repeat = restore(duplicate.checkpoint);
  try {
    await run.start(); await repeat.start();
    const a = await run.advance({}, .5), b = await repeat.advance({}, .5);
    assert.deepEqual(b.frame.contacts, a.frame.contacts);
    const after = b.frame.contacts.find(q => q.ownerId === main.id && q.id === contact.id);
    assert.equal(after.measurementEpoch, plain.last.epoch);
    assert.equal(after.deliveredAt, plain.last.deliveredAt);
    assert.equal(after.observations, plain.last.observations);
    assert.ok(after.positionSigma > contact.positionSigma);
  } finally { run.close(); repeat.close(); }
});

test("near-parallel rays cannot provide a confident range", () => {
  const fix = C.fitPassiveBearings(rays({ baseline: .01, parallel: true }), 4, policy);
  assert.ok(!fix || fix.status !== "localized" || fix.positionSigma > 10000, JSON.stringify(fix));
});

test("duplicate relays cannot tighten covariance or freshen the observation", () => {
  const evidence = rays(), original = C.fitPassiveBearings(evidence, 4, policy);
  assert.ok(original);
  const duplicate = evidence.map(r => ({ ...r, deliveredAt: 5.5, sentAt: 5, transport: "em" }));
  const repeated = C.fitPassiveBearings([...evidence, ...duplicate, ...duplicate], 6, policy);
  assert.deepEqual(repeated, original);
  const aged = C.propagateTrack(original, 6, 0, .025, "cv");
  assert.ok(aged.positionSigma > original.positionSigma);
});

test("unequal light-time and observation epochs fit motion, not simultaneous source positions", () => {
  const velocity = { x: 120, y: -35 }, evidence = [];
  for (const [sourceId, x, y] of [["near", -20000, 0], ["far", 0, 200000]]) for (let i = 0; i < 8; i++) {
    const emittedAt = i * .5, tx = velocity.x * emittedAt, ty = velocity.y * emittedAt;
    const receivedAt = emittedAt + Math.hypot(tx - x, ty - y) / 300000;
    evidence.push({ kind: "bearing", channel: "scout", sourceId, observationId: `${sourceId}-${i}`,
      receiverX: x, receiverY: y, epoch: receivedAt, receivedAt, deliveredAt: receivedAt + .2,
      bearing: Math.atan2(ty - y, tx - x), bearingSigma: .001 });
  }
  const sin = Math.sin, cos = Math.cos;
  let sinCalls = 0, cosCalls = 0, fix;
  Math.sin = angle => { sinCalls++; return sin(angle); };
  Math.cos = angle => { cosCalls++; return cos(angle); };
  try {
    fix = C.fitPassiveBearings(evidence, 5, { ...policy, c: 300000, signalPropagation: "retarded-v1" });
  } finally { Math.sin = sin; Math.cos = cos; }
  assert.equal(sinCalls, evidence.length, "A fit computes invariant ray geometry once, not once per CV iteration.");
  assert.equal(cosCalls, evidence.length);
  assert.ok(fix?.status === "localized", JSON.stringify(fix));
  assert.ok(Math.hypot(fix.x - velocity.x * fix.epoch, fix.y - velocity.y * fix.epoch) < 1e-4);
  assert.ok(Math.hypot(fix.vx - velocity.x, fix.vy - velocity.y) < 1e-4);
});

test("two same-spectrum targets with multiple feasible intersections remain ambiguous", t => {
  const contacts = hypotheses([...rays(), ...rays({ offset: 3000, target: "two" })]);
  const result = C.passiveCrossFixes(contacts, 4, policy);
  assert.ok(result.some(g => g.status === "ambiguous"), JSON.stringify(result));
  assert.ok(result.every(g => g.status !== "localized"));
  t.diagnostic(JSON.stringify(result.map(g => ({ status: g.status, alternatives: g.alternatives }))));
});
test("native multi-target ambiguity is delivered to commander situations without a confident wrong range", async t => {
  const { w, main, probe } = fixture(21, false, true), enemies = w.ships.filter(s => ["b-1", "b-2"].includes(s.id));
  await B.enter(w, S, [main, probe].flatMap(a => enemies.map(b => [a.id, b.id])));
  await B.advance(w, S, 6);
  const contacts = S.observe(w, "a").contacts.filter(c => c.ownerId === main.id);
  const ambiguous = contacts.filter(c => c.crossFix?.status === "ambiguous");
  assert.ok(ambiguous.length, JSON.stringify(contacts));
  assert.ok(!contacts.some(c => c.kind === "track" && c.crossFix?.status === "localized"), JSON.stringify(contacts));
  const view = Play.commander(S.observe(w, "a"));
  assert.ok(JSON.stringify(Play.situation(view)).includes("ambiguous"));
  const diagnostic = Play.passiveRangeQualification(view, view.contacts.find(c => c.id === ambiguous[0].id && c.ownerId === main.id));
  assert.equal(diagnostic.memberCoverage, "complete");
  assert.equal(diagnostic.hypothesesByOrigin.length, 2);
  assert.ok(diagnostic.rayAgeSeconds.every(Number.isFinite));
  assert.ok(ambiguous[0].crossFix.members.every(id => contacts.some(c => c.id === id)));
  t.diagnostic(JSON.stringify({ ambiguousBearings: ambiguous.length,
    alternatives: ambiguous[0].crossFix.alternatives }));
});
test("passive diagnostic ray clocks use the SYSTEM epoch of a nonzero-origin encounter", async () => {
  const { w, main, probe, enemy } = fixture(21, true);
  w.time = 120;
  S.applyCommands(w, "b", { groups: [{ shipIds: [enemy.id], flight: { mode: "burn", heading: 0, power: 1, duration: 20 } }] });
  S.remember(w);
  await B.enter(w, S, [[main.id, enemy.id], [probe.id, enemy.id]]);
  await B.advance(w, S, 6);
  const observation = S.observe(w, "a"), contact = observation.contacts.find(c => c.ownerId === main.id && c.crossFix);
  assert.ok(contact); assert.ok(contact.crossFix.firstRayEpoch >= 120);
  assert.ok(contact.crossFix.lastRayEpoch <= observation.time);
  const ages = Play.passiveRangeQualification(Play.commander(observation), contact).rayAgeSeconds;
  assert.ok(ages.every(age => age >= 0 && age <= 6));
});

test("new native ambiguity revokes an existing cross-fix contact without changing its address", async () => {
  const { w, main, probe, enemy } = fixture(21, false, true);
  const other = w.ships.find(s => s.id === "b-2");
  S.applyCommands(w, "b", { groups: [{ shipIds: [other.id], flight: { mode: "coast" },
    systems: { sensor: { mode: "off", active: false } } }] });
  await B.enter(w, S, [main, probe].flatMap(a => [enemy, other].map(b => [a.id, b.id])));
  await B.advance(w, S, 3);
  const contact = fixes(w, main.id)[0];
  assert.ok(contact, "the first target must initially have an unambiguous cross-fix");
  S.applyCommands(w, "b", { groups: [{ shipIds: [other.id],
    flight: { mode: "burn", heading: 0, power: 1, duration: 20 },
    systems: { sensor: { mode: "fixed", active: true, heading: Math.PI, width: Math.PI * 2 } } }] });
  await B.advance(w, S, 4);
  const revoked = S.observe(w, "a").contacts.find(c => c.ownerId === main.id && c.id === contact.id);
  assert.equal(revoked?.crossFix?.status, "ambiguous");
  assert.equal(revoked.kind, "bearing");
  assert.equal(revoked.positionSigma, null);
  assert.equal(revoked.x, null); assert.equal(revoked.y, null);
  assert.equal(Object.hasOwn(revoked, "pos"), false);
  assert.equal(fixes(w, main.id).length, 0);
});

test("undelivered rays do not cross-fix and spectral contradictions keep hypotheses separate", () => {
  const evidence = rays();
  assert.equal(C.fitPassiveBearings(evidence.map(r => ({ ...r, deliveredAt: 30 })), 4, policy), null);
  const contacts = hypotheses(evidence);
  contacts[1]._passiveRays = contacts[1]._passiveRays.map(r =>
    ({ ...r, spectrum: { snr: [0, 0, 0, 100, 50, 0, 0, 0] } }));
  assert.deepEqual(C.passiveCrossFixes(contacts, 4, policy), []);
});

function bipartiteBearings(perSide) {
  const contacts = [];
  for (const [sourceId, x, y] of [["left", -20000, 0], ["above", 0, 20000]])
    for (let k = 0; k < perSide; k++) {
      const offset = k * 3000, evidence = Array.from({ length: 16 }, (_, i) => ({
        sourceId, epoch: i * .5, receivedAt: i * .5, deliveredAt: i * .5, kind: "bearing", channel: "scout",
        observationId: `${sourceId}:${offset}:${i}`, receiverX: x, receiverY: y,
        bearing: Math.atan2(3 * i * .5 - y, offset + 10 * i * .5 - x), bearingSigma: .001,
        spectrum: { snr: [100, 50, 0, 0, 0, 0, 0, 0] } }));
      contacts.push({ ...evidence.at(-1), id: `${sourceId}:${offset}`, ownerId: "own", _passiveRays: evidence });
    }
  return contacts;
}
