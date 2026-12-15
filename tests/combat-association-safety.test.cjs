"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const M = require("../combat-model.js");
const defenses = require("../defense-plans.js");
const attacks = require("../attack-plans.js").ATTACK_PLANS;
const diagonal = (position = 0.01, velocity = 4) => [[position, 0, 0, 0], [0, position, 0, 0], [0, 0, velocity, 0], [0, 0, 0, velocity]];
const fix = (id, x, epoch, scanId, sigma = 0.1) => ({
  observationId: id, scanId, sourceId: scanId.split(":")[0], x, y: 0, epoch, bearing: 0,
  positionSigma: sigma, positionCovariance: [[sigma ** 2, 0], [0, sigma ** 2]],
});
const track = (id, x, evidence = []) => ({
  id, x, y: 0, vx: 0, vy: 0, epoch: 1, covariance: diagonal(), _evidence: evidence,
});
const plain = attacks.find(a => a.id === "plain-baseline");
test("compiled cue lookup preserves ordered aliases and refreshes changed pictures", () => {
  const bearing = { id: "bearing", kind: "bearing", layer: 1, aliases: ["cue"] };
  const otherLayer = { id: "other", kind: "track", layer: 0, aliases: ["cue"] };
  const target = { id: "target", kind: "track", layer: 1, mergedFrom: ["cue"], observerId: "a" };
  const contacts = [bearing, otherLayer, target], receiver = { id: "a", layer: 1 };
  assert.equal(M.firstContactById(contacts, "cue"), bearing);
  assert.equal(M.firstContactById(contacts, "cue", receiver, "track"), target);
  assert.equal(M.firstContactById(contacts, 'fleet:["a","cue"]', receiver, "track"), target);
  target.mergedInto = "replacement";
  const replacement = { id: "replacement", kind: "track", layer: 1, aliases: ["cue"] };
  contacts.push(replacement); M.invalidateDeliveredContacts(contacts);
  assert.equal(M.firstContactById(contacts, "cue", receiver, "track"), replacement);
  replacement.aliases = ["new-cue"]; M.invalidateDeliveredContacts(contacts);
  assert.equal(M.firstContactById(contacts, "new-cue", receiver, "track"), replacement);
  assert.equal(M.firstContactById(contacts, "cue", receiver, "track"), undefined);
});
function match(id, overrides = {}) {
  return M.runScenario(M.createPlanScenario(defenses.find(d => d.id === id), plain,
    { seed: 1573, attackBudgetPoints: 14, ...overrides }));
}

test("distinct same-exposure returns have one-to-one scan-wide assignments", () => {
  const contacts = [track("a", 10, [fix("old-a", 10, 1, "old:a")]), track("b", 13, [fix("old-b", 13, 1, "old:b")])];
  const measurements = [fix("26", 10, 1.45, "sensor:exposure:targeter"), fix("30", 13, 1.4614, "sensor:exposure:targeter")];
  const assign = order => M.associateScanReturns(order, contacts, (q, epoch) => M.propagateTrack(q, epoch, 0, 0, "cv"), 18);
  const result = assign(measurements);
  assert.equal(result.assignments.size, 2);
  assert.equal(new Set([...result.assignments.values()].map(q => q.id)).size, 2);
  assert.deepEqual([...assign([...measurements].reverse()).assignments].map(([id, q]) => [id, q.id]),
    [...result.assignments].map(([id, q]) => [id, q.id]));
});

test("nested scan predictions retain invocation-owned association edges after errors", () => {
  const contacts = [track("a", 10, [fix("old-a", 10, 1, "old:a")]), track("b", 13, [fix("old-b", 13, 1, "old:b")])];
  const measurements = [fix("26", 10, 1.45, "sensor:new"), fix("30", 13, 1.45, "sensor:new")];
  const inner = [1000, 2000, 3000].map((x, i) => track(`inner-${i}`, x, [fix(`inner-old-${i}`, x, 1, `inner:${i}`)]));
  const predict = (q, epoch) => {
    const nested = M.associateScanReturns([fix("inner-new", 3000, 1.45, "inner:new")], inner,
      (s, at) => M.propagateTrack(s, at, 0, 0, "cv"), 18);
    assert.equal(nested.assignments.get("inner-new").id, "inner-2");
    return M.propagateTrack(q, epoch, 0, 0, "cv");
  };
  assert.throws(() => M.associateScanReturns(measurements, contacts, () => { throw Error("FORECAST_FAILED"); }, 18),
    /FORECAST_FAILED/);
  const result = M.associateScanReturns(measurements, contacts, predict, 18);
  assert.deepEqual([...result.assignments].map(([id, q]) => [id, q.id]), [["26", "a"], ["30", "b"]]);
});

test("scan predictions reuse null and ranged forecasts across repeated nonadjacent epochs", () => {
  for (const ranged of [false, true]) {
    const q = track("a", 10, [fix("old", 10, 1, "sensor:old")]), calls = [];
    const measurements = [1.5, 2, 1.5].map((epoch, i) => fix(`new-${i}`, 10, epoch, "sensor:new"));
    const predict = (contact, epoch) => {
      calls.push(epoch);
      return ranged ? M.propagateTrack(contact, epoch, 0, 0, "cv") : null;
    };
    const result = M.associateScanReturns(measurements, [q, q], predict, 18);
    assert.deepEqual(calls, [1.5, 2]);
    assert.equal(result.assignments.size, 1);
    assert.equal([...result.assignments.values()][0], q);
  }
});

test("reachability rejects incompatible fixes without clipping or mutating state", () => {
  const q = track("a", 10, [fix("old", 10, 1, "sensor:old", 0.01)]);
  const before = JSON.stringify(q);
  const gate = M.associationGate(q, fix("bad", 13, 1.01, "sensor:new", 0.01), q, 18);
  assert.equal(gate.allowed, false);
  assert.equal(gate.reason, "outside-speed-bounded-measurement-reach");
  assert.equal(JSON.stringify(q), before);
});

test("diffuse historical tracks cannot steal a precise current track's return", () => {
  const precise = track("maintained", 10, [fix("recent", 10, 1, "s:old")]);
  const diffuse = { ...track("unsupported", 100), covariance: diagonal(1e8, 1e6) };
  const m = fix("next", 10.1, 1.5, "s:new");
  const before = JSON.stringify([precise, diffuse, m]);
  const result = M.associateScanReturns([m], [diffuse, precise],
    (q, epoch) => M.propagateTrack(q, epoch, 0, .2, "cv"), 600);
  assert.equal(result.assignments.get("next").id, precise.id);
  assert.equal(JSON.stringify([precise, diffuse, m]), before);
});

test("unsupported hypotheses retire from association using measurement, not propagated state epochs", () => {
  const old = { ...track("old", 10, [fix("last", 10, 1, "s:old")]), epoch: 500,
    _measurement: { epoch: 1 } };
  const m = fix("new", 10, 182, "s:new");
  const gate = M.associationGate(old, m, { ...old, epoch: m.epoch }, 600);
  assert.equal(gate.reason, "unsupported-hypothesis");
  assert.equal(old._evidence.length, 1, "Retirement must not delete recorded evidence.");
});
test("scan likelihood compares measurement uncertainties on one scale instead of rewarding noisy returns", () => {
  const q = track("maintained", 10, [fix("old", 10, 1, "s:old")]);
  const precise = fix("precise", 10.05, 1, "s:new", .1), noisy = fix("noisy", 10, 1, "s:new", 10);
  for (const measurements of [[precise, noisy], [noisy, precise]]) {
    const result = M.associateScanReturns(measurements, [q], () => q, 600);
    assert.equal(result.assignments.get("precise")?.id, q.id);
    assert.equal(result.assignments.has("noisy"), false);
  }
});

test("uncertain ambiguous evidence remains admissible; independent same-epoch sources can fuse", () => {
  const old = fix("old", 10, 1, "local:1", 1), q = track("a", 10, [old]);
  assert.equal(M.associationGate(q, fix("remote", 10.5, 1, "remote:1", 1), q, 18).allowed, true);
  assert.equal(M.associationGate(q, fix("same", 10.5, 1, "local:1", 1), q, 18).reason, "scan-already-assigned");
  const ambiguous = M.associateScanReturns([fix("x", 10, 1.1, "new:1"), fix("y", 10, 1.1, "new:1")],
    [q], () => q, 18);
  assert.equal(ambiguous.assignments.size, 1, "unmatched distinct return must initialize another hypothesis, not update this one twice");
});

test("out-of-order gating checks both neighboring measurement epochs", () => {
  const q = track("a", 10, [fix("first", 10, 1, "s:1"), fix("last", 12, 3, "s:3")]);
  q.vx = 1;
  const predicted = M.propagateTrack(q, 2, 0, 0, "cv");
  assert.equal(M.associationGate(q, fix("late", 11, 2, "s:2"), predicted, 18).allowed, true);
  assert.equal(M.associationGate(q, fix("wrong", 100, 2, "s:2"), predicted, 18).allowed, false);
});

test("spatial association never removes an exact-gate edge, including late and diffuse returns", () => {
  let state = 73129;
  const random = () => ((state = Math.imul(state, 1664525) + 1013904223 >>> 0) + .5) / 4294967296;
  let culled = 0, trials = 0;
  for (let scene = 0; scene < 120; scene++) {
    const speed = [2, 18, 600][scene % 3];
    const contacts = Array.from({ length: 16 }, (_, i) => {
      const epoch = 5 + random(), sigma = i === 0 ? 1e6 : .02 + random() * 3;
      const x = (random() - .5) * 10000, y = (random() - .5) * 10000;
      const old = { ...fix(`old-${i}`, x, epoch, `s${i % 3}:old`, sigma), y };
      const next = { ...old, epoch: epoch + .5, observationId: `second-${i}`, scanId: `s${i % 3}:second` };
      return { ...track(`track-${i}`, x, [old, next]), y, epoch: next.epoch,
        vx: (random() - .5) * speed, vy: (random() - .5) * speed, covariance: diagonal(sigma ** 2, .1) };
    });
    const measurements = Array.from({ length: 6 }, (_, i) => {
      const q = contacts[2 + i], epoch = q.epoch + (scene % 4 === 0 ? -.25 : .05 + .5 * random());
      return { ...fix(String(100 + i), q.x + q.vx * (epoch - q.epoch), epoch, "new:scan", .1 + random()),
        y: q.y + q.vy * (epoch - q.epoch), bearing: random() };
    });
    const exact = new Map(), rejected = new Map(), edges = [];
    const propagate = (q, epoch) => M.propagateTrack(q, epoch, 0, .025, "cv");
    const predict = (q, epoch) => epoch < q.epoch ? null : propagate(q, epoch);
    for (const m of measurements) {
      const failures = [];
      for (const q of contacts) {
        const gate = M.associationGate(q, m, predict(q, m.epoch), speed, propagate);
        if (gate.allowed) edges.push({ m, q, cost: gate.cost, handoff: +!q._evidence.some(r => r.sourceId === m.sourceId) });
        else failures.push({ contactId: q.id, ...gate });
      }
      rejected.set(m.observationId, failures);
    }
    edges.sort((a, b) => a.handoff - b.handoff || a.cost - b.cost || a.m.bearing - b.m.bearing ||
      Number(a.m.observationId) - Number(b.m.observationId) || a.q.id.localeCompare(b.q.id));
    const used = new Set();
    for (const { m, q } of edges) if (!exact.has(m.observationId) && !used.has(q.id)) {
      exact.set(m.observationId, q); used.add(q.id);
    }
    const input = JSON.stringify({ contacts, measurements }), checked = new Set();
    const result = M.associateScanReturns(measurements, contacts, (q, epoch) => {
      checked.add(`${q.id}:${epoch}`); return predict(q, epoch);
    }, speed, propagate, false);
    assert.deepEqual([...result.assignments], [...exact], `scene ${scene}`);
    for (const { m, q } of edges) assert.ok(checked.has(`${q.id}:${m.epoch}`), `lost admissible ${q.id} at ${m.epoch}`);
    culled += contacts.length * measurements.length - checked.size; trials += contacts.length * measurements.length;
    assert.deepEqual(M.associateScanReturns(measurements, contacts, predict, speed, propagate).gates, rejected);
    assert.equal(JSON.stringify({ contacts, measurements }), input);
  }
  assert.ok(culled > 0, `${culled}/${trials} predictions avoided`);
});
test("CV forecast envelopes contain exact admitted innovations throughout the cohort interval", () => {
  let state = 27319;
  const random = () => ((state = Math.imul(state, 1664525) + 1013904223 >>> 0) + .5) / 4294967296;
  let admitted = 0;
  for (let trial = 0; trial < 600; trial++) {
    const a = Array.from({ length: 4 }, () => Array.from({ length: 4 }, () => (random() - .5) * 10));
    const covariance = a.map(row => a.map(other => row.reduce((sum, v, k) => sum + v * other[k], 0)));
    const q = { ...track("q", random() * 10000), y: random() * 10000, vx: random() * 100,
      vy: random() * 100, epoch: 1, covariance };
    const first = 1 + random(), last = first + random() * 10, noise = random();
    const bound = M.associationForecastReach(q, first, last, 0, noise, "cv");
    if (!bound) continue;
    for (const epoch of [first, first + (last - first) * random(), last]) {
      const predicted = M.propagateTrack(q, epoch, 0, noise, "cv");
      const m = { ...fix("m", predicted.x + (random() - .5) * 100, epoch, "s:new", .1 + random() * 10),
        y: predicted.y + (random() - .5) * 100 };
      if (!M.associationGate(q, m, predicted, 600).allowed) continue;
      admitted++;
      const radius = bound.radius + 4 * m.positionSigma;
      assert.ok(Math.hypot(m.x - bound.x, m.y - bound.y) <= radius + 1e-8, `trial ${trial} at ${epoch}`);
    }
    assert.equal(M.associationForecastReach(q, .5, 2), null, "late states retain replay");
    assert.equal(M.associationForecastReach(q, first, last, 1, noise, "gravity"), null, "unbounded gravity stays slow");
  }
  assert.ok(admitted > 0);
});

test("determinant-floor innovations retain the measurement-neighbor broad phase", () => {
  const p = 1e-12, old = fix("old", 0, 0, "s:old", 1e-6);
  const q = { ...track("q", 0, [old]), epoch: 0, covariance: diagonal(p, p) };
  const m = fix("new", .0001, .001, "s:new", 1e-6);
  const predicted = M.propagateTrack(q, m.epoch, 0, .025, "cv");
  assert.equal(M.associationGate(q, m, predicted, 600).allowed, true);
  assert.equal(M.associationForecastReach(q, m.epoch, m.epoch, 0, .025, "cv"), null);
});

test("CV forecast bounds retain cancellation error across covariance scales", () => {
  let checked = 0;
  for (const exponent of [-8, 0, 8, 16, 24]) for (const age of [.1, 1.7, 180]) {
    const size = 10 ** exponent, speed = size / age, epsilon = Number.EPSILON * size * size;
    const state = { x: 0, y: 0, vx: 0, vy: 0, epoch: 0, covariance: [
      [size * size + epsilon, 0, -size * speed, 0],
      [0, size * size + epsilon, 0, -size * speed],
      [-size * speed, 0, speed * speed + epsilon / (age * age), 0],
      [0, -size * speed, 0, speed * speed + epsilon / (age * age)],
    ] };
    const first = age * .999, last = age * 1.001;
    const envelope = M.associationForecastReach(state, first, last, 0, .025, "cv");
    if (!envelope) continue;
    for (let step = 0; step <= 20; step++) {
      const epoch = first + (last - first) * step / 20;
      const predicted = M.propagateTrack(state, epoch, 0, .025, "cv");
      assert.ok(envelope.radius >= 4 * predicted.positionSigma,
        `Scale ${exponent}, epoch ${epoch}: ${envelope.radius} < ${4 * predicted.positionSigma}`);
      checked++;
    }
  }
  assert.ok(checked > 0);
  assert.equal(M.associationForecastReach({ x: 0, y: 0, vx: 0, vy: 0, epoch: 0,
    covariance: [null, null, null, null] }, 1, 2), null);
  assert.equal(M.associationForecastReach({ x: 0, y: 0, vx: 0, vy: 0, epoch: 0,
    covariance: new Array(4) }, 1, 2), null);
});

test("warning-local parity maintains plausible tracks and actually fires from delivered evidence", () => {
  const result = match("warning-local");
  const shots = result.events.filter(e => e.type === "fire" && e.actorId === "picket-1");
  assert.ok(shots.length > 0);
  const detections = result.events.filter(e => e.type === "detect" && e.actorId === "picket-1");
  assert.ok(detections.every(e => Math.hypot(e.vx, e.vy) <= result.scenario.maxSpeed + 4 * e.velocitySigma));
  assert.ok(Math.max(...detections.map(e => Math.hypot(e.vx, e.vy))) < 18);
  const scanContacts = new Map();
  for (const e of detections) {
    const ids = scanContacts.get(e.scanId) || new Set();
    assert.ok(!ids.has(e.contactId), "one local active return per contact per exposure");
    ids.add(e.contactId); scanContacts.set(e.scanId, ids);
  }
  for (const shot of shots) assert.ok(detections.some(e => e.contactId === shot.contactId && e.time <= shot.time));
});

test("targeter dwell is acquisition-aware and held bearing propagates between fixes", () => {
  const result = match("warning-local", { duration: 14, sampleInterval: 0.05 });
  const cues = result.events.filter(e => e.type === "targeter-cue" && e.actorId === "picket-1");
  assert.ok(cues.length > 0);
  assert.ok(cues.every(e => e.dwell >= 2 * result.scenario.sensorCadence && e.holdUntil > e.time));
  for (let i = 1; i < cues.length; i++) assert.ok(cues[i].time >= cues[i - 1].holdUntil - 1e-8 ||
    cues[i].handoverFrom === cues[i - 1].contactId ||
    !result.frames.find(f => f.time >= cues[i].time).contacts.some(q => q.id === cues[i - 1].contactId),
  "fresh held track should not be cycled every exposure");
  const frames = result.frames.filter(f => f.contacts.some(q => q.kind === "track" && q.observerId === "picket-1" && q.observations >= 3));
  assert.ok(frames.some((frame, i) => i && Math.abs(frame.windows.find(w => w.observerId === "picket-1" && w.kind === "targeter").heading -
    frames[i - 1].windows.find(w => w.observerId === "picket-1" && w.kind === "targeter").heading) > 1e-8));
});

test("centralized parity inhibits unsafe lines without friendly hit or private kill feedback", () => {
  const result = match("centralized");
  assert.equal(result.events.filter(e => ["hit", "beam-tail"].includes(e.type) && e.bodyId.startsWith("patrol")).length, 0);
  assert.ok(result.events.some(e => e.type === "fire-inhibited"));
  assert.ok(result.events.filter(e => e.type === "fire-inhibited").every(e =>
    e.obstructions.every(o => o.knowledgeEpoch <= e.time &&
      result.scenario.bodies.some(b => b.id === o.friendlyId && b.team === "friendly"))));
});

test("friendly swept-path gate predicts motion, not just static line occupancy", () => {
  const c = { c: 80, mu: 0, beamWaist: 0.05, beamDivergence: 0.0001 };
  const shooter = { id: "own", x: 0, y: 0 };
  assert.ok(M.friendlyBeamObstructions(shooter, 0, [{ id: "friend", x: 80, y: 10, vx: 0, vy: -10, radius: 1, epoch: 0 }], c).length);
  assert.equal(M.friendlyBeamObstructions(shooter, 0, [{ id: "friend", x: 80, y: 10, vx: 0, vy: 10, radius: 1, epoch: 0 }], c).length, 0);
});

test("EM and quantum relay preserve scan identity, source provenance, dedup and chronological replay", () => {
  for (const link of ["em", "quantum"]) {
    const result = match("warning-local", { duration: 12, noDefense: true });
    const scenario = M.createPlanScenario({ ...defenses.find(d => d.id === "warning-local"),
      config: { ...defenses.find(d => d.id === "warning-local").config, reportLink: link } },
    plain, { seed: 1573, attackBudgetPoints: 14, duration: 12, noDefense: true });
    const relayed = M.runScenario(scenario);
    const originals = new Map(relayed.observations.filter(o => !o.transport).map(o => [o.observationId, o]));
    const delivered = relayed.observations.filter(o => o.transport);
    assert.ok(delivered.length);
    for (const o of delivered) {
      const original = originals.get(o.observationId);
      assert.equal(o.scanId, original.scanId); assert.equal(o.sourceId, original.sourceId);
      assert.ok(o.controllerAt >= o.receivedAt);
      assert.equal(Object.hasOwn(o, "truthBodyId"), false);
    }
    assert.equal(new Set(relayed.observations.map(o => `${o.receiverId}:${o.observationId}`)).size, relayed.observations.length);
    assert.ok(relayed.events.filter(e => e.type === "detect").every(e => Math.hypot(e.vx, e.vy) <= scenario.maxSpeed + 4 * e.velocitySigma));
    assert.ok(result.observations.length);
  }
});

test("inverse-width shield gain changes bank cost, never creates photon energy or protects uncovered arcs", () => {
  const narrow = M.shieldDeflection(40, 10, 1.1), reference = M.shieldDeflection(40, 10, 2.2), wide = M.shieldDeflection(40, 10, 4.4);
  assert.deepEqual([narrow.absorbed, reference.absorbed, wide.absorbed], [20, 10, 5]);
  for (const width of [0.001, 0.05, 1.1, 2.2, 2 * Math.PI]) {
    const d = M.shieldDeflection(40, 10, width);
    assert.ok(d.absorbed <= 40 && d.bankCost <= 10);
    assert.equal(d.absorbed + d.excess, 40);
    assert.equal(M.shieldDeflection(40, 10, width, false).absorbed, 0);
  }
});

test("active apparent-size conversion propagates uncertainty and censors unresolved or truncated silhouettes", () => {
  const resolved = M.apparentExtentMeasurement(0.04, 0.005, 100, 0.2, 0.7);
  assert.equal(resolved.extentResolved, true);
  assert.ok(Math.abs(resolved.observedExtent - 100 * Math.sin(0.02)) < 1e-12);
  assert.ok(resolved.extentSigma > 0);
  for (const measurement of [M.apparentExtentMeasurement(0.01, 0.005, 100, 0.2, 0.7),
    M.apparentExtentMeasurement(0.8, 0.005, 100, 0.2, 0.7)]) {
    assert.equal(measurement.extentResolved, false);
    assert.equal(measurement.observedExtent, null);
    assert.equal(measurement.extentSigma, null);
  }
});

test("fair size evidence is active-only, noisy and delivered before private controller use", () => {
  const plans = require("../fair-plans.js"), helper = require("../fair-combat.js");
  const config = M.createFairScenario(plans.DEFENSE_PLANS[0], plans.ATTACK_PLANS[0], { seed: 19, budgetRatio: 1, duration: 8 });
  const packets = [];
  const result = M.runScenario(config, { guidanceController: packet => { packets.push(packet); return helper.commandFor(packet); } });
  const active = result.observations.filter(o => o.kind === "track");
  assert.ok(active.length);
  assert.ok(active.every(o => Number.isFinite(o.angularExtent) && o.angularExtentSigma > 0 && o.extentEpoch === o.epoch));
  assert.ok(active.some(o => o.extentResolved && o.extentSigma > 0));
  assert.ok(result.observations.filter(o => o.kind === "bearing").every(o => !Object.hasOwn(o, "observedExtent")));
  for (const packet of packets) for (const contact of packet.tracks) {
    assert.equal(Object.hasOwn(contact, "radius"), false);
    assert.equal(Object.hasOwn(contact, "truthBodyId"), false);
    if (Number.isFinite(contact.observedExtent)) {
      assert.ok(contact.extentSigma > 0);
      assert.ok(result.observations.some(o => o.kind === "track" && o.extentEpoch === contact.extentEpoch &&
        o.observedExtent === contact.observedExtent && o.controllerAt <= packet.time));
    }
  }
});

test("deployed payload summary follows its live hull, not the empty carrier attachment", () => {
  const plans = require("../fair-plans.js");
  const config = M.createFairScenario(plans.DEFENSE_PLANS.find(d => d.id === "fair-seeker-escort"),
    plans.ATTACK_PLANS.find(a => a.id === "fair-plain"), { seed: 19, duration: 12 });
  const result = M.runScenario(config);
  assert.ok(result.summary.payloadLaunches > 0);
  const deployed = result.summary.payloadOutcomes.filter(p => p.deployed);
  assert.ok(deployed.length);
  for (const payload of deployed) {
    const liveOutcome = result.summary.bodyOutcomes.find(b => b.bodyId === payload.bodyId);
    assert.ok(liveOutcome);
    assert.equal(payload.warheadRemaining, liveOutcome.armedRemaining);
    assert.equal(payload.attachedMass, 0);
  }
});

test("Gaussian skirt capture is negligible without consuming the entire finite pulse", () => {
  const mod = (type, hp = 10000) => ({ id: type, type, hp, maxHp: hp, mass: 1, alive: true });
  const body = (id, team, x, y, radius, modules, signature = 10) => ({
    id, kind: "ship", role: id, team, x, y, vx: 0, vy: 0, radius, hullMass: 2,
    signature, alive: true, formationId: null, burns: [], modules,
  });
  const c = M.createScenario("missile-defense", {
    duration: 6, mu: 0, centralRadius: 0, beamWaist: 1, beamDivergence: 0.0001,
    bearingNoise: 0, delayNoise: 0, hitThreshold: 0,
    trackerMode: "gravity", bodies: [
      body("gun", "friendly", 100, 100, 1, [mod("sensor"), mod("laser")]),
      body("skirt", "enemy", 120, 103, 0.2, [mod("drive")], 0),
      body("target", "enemy", 150, 100, 1, [mod("drive")]),
    ],
  });
  const result = M.runScenario(c), interactions = result.events.filter(e => ["hit", "beam-tail"].includes(e.type));
  const tail = interactions.find(e => e.bodyId === "skirt");
  assert.ok(tail && tail.energy < 0.05 && tail.remainingEnergy > 1);
  assert.ok(interactions.some(e => e.bodyId === "target" && e.pulseId === tail.pulseId && e.energy > 1));
  assert.equal(new Set(interactions.map(e => `${e.pulseId}:${e.bodyId}`)).size, interactions.length);
  const s = result.summary;
  assert.ok(Math.abs(s.energyJ - s.beamEnergyCaptured - s.beamEnergyEscaped - s.beamEnergyDiscarded - s.beamEnergyInFlight) < 1e-7);
  assert.ok(s.damageEnergy + s.deflectedEnergy <= s.beamEnergyCaptured + 1e-7);
});

// Incident g8: coherent displacement deception rotates every return about the
// receiving source, so nearby relaying sources report self-consistent ghosts
// a kilometre apart along their precise range axis. Joining them blended a
// posterior that fit neither source and spawned a hypothesis per scan until
// the live-contact safety limit threw.
function displacedReturnTracker(sources, { rounds = 24, gap = null } = {}) {
  const maxSpeed = 600, bias = 0.075, propagate = (q, epoch) => M.propagateTrack(q, epoch, 0, 1, "cv");
  const tracks = [];
  let created = 0;
  for (let k = 0; k < rounds; k++) {
    if (gap && k >= gap[0] && k < gap[1]) continue;
    sources.forEach((source, i) => {
      const epoch = 0.5 * k + 0.001 * i, tx = 5000 - 40 * epoch, ty = -3 * epoch;
      const dx = tx - source.x, dy = ty - source.y, range = Math.hypot(dx, dy);
      const ux = dx / range, uy = dy / range;
      const x = source.x + Math.cos(bias) * dx - Math.sin(bias) * dy, y = source.y + Math.sin(bias) * dx + Math.cos(bias) * dy;
      const along = 0.08 ** 2, across = 8 ** 2;
      const m = { observationId: `${source.id}:${k}`, scanId: `${source.id}:${k}`, sourceId: source.id, x, y, epoch,
        bearing: Math.atan2(dy, dx), positionSigma: 8,
        positionCovariance: [[along * ux * ux + across * uy * uy, (along - across) * ux * uy],
          [(along - across) * ux * uy, along * uy * uy + across * ux * ux]] };
      const result = M.associateScanReturns([m], tracks, (q, at) => q.epoch <= at ? propagate(q, at) : null, maxSpeed, propagate);
      const best = result.assignments.get(m.observationId);
      if (best) {
        Object.assign(best, M.updateTrack(propagate(best, epoch), m), { epoch, _evidence: [...best._evidence, m] });
      } else {
        const r = m.positionCovariance;
        tracks.push({ id: `track-${++created}`, x, y, vx: 0, vy: 0, epoch, _evidence: [m],
          covariance: [[r[0][0], r[0][1], 0, 0], [r[1][0], r[1][1], 0, 0], [0, 0, (maxSpeed / 2) ** 2, 0], [0, 0, 0, (maxSpeed / 2) ** 2]] });
      }
    });
  }
  return tracks;
}
test("per-source displaced returns keep one stable hypothesis per source instead of fragmenting each scan", () => {
  const sources = [{ id: "b-1", x: 0, y: 0 }, { id: "b-2", x: 0, y: 15 }, { id: "b-3", x: 0, y: -12 }];
  for (const options of [{}, { gap: [6, 19] }]) {
    const tracks = displacedReturnTracker(sources, options);
    assert.ok(tracks.length <= sources.length, `${tracks.length} hypotheses for one deceived target seen by ${sources.length} sources`);
    for (const q of tracks) {
      assert.ok(Math.hypot(q.vx, q.vy) < 100, `${q.id} velocity ${Math.hypot(q.vx, q.vy)} from blended per-source offsets`);
      assert.ok(q._evidence.length > 1);
    }
  }
});
test("undeceived returns from several sources still fuse into one hypothesis", () => {
  const sources = [{ id: "b-1", x: 0, y: 0 }, { id: "b-2", x: 0, y: 15 }, { id: "b-3", x: 0, y: -12 }];
  const maxSpeed = 600, propagate = (q, epoch) => M.propagateTrack(q, epoch, 0, 1, "cv");
  const tracks = [];
  for (let k = 0; k < 16; k++) sources.forEach((source, i) => {
    const epoch = 0.5 * k + 0.001 * i, x = 5000 - 40 * epoch, y = -3 * epoch;
    const m = { observationId: `${source.id}:${k}`, scanId: `${source.id}:${k}`, sourceId: source.id, x, y, epoch, bearing: 0,
      positionSigma: 8, positionCovariance: [[0.08 ** 2, 0], [0, 8 ** 2]] };
    const best = M.associateScanReturns([m], tracks, (q, at) => q.epoch <= at ? propagate(q, at) : null, maxSpeed, propagate)
      .assignments.get(m.observationId);
    if (best) Object.assign(best, M.updateTrack(propagate(best, epoch), m), { epoch, _evidence: [...best._evidence, m] });
    else tracks.push({ id: `track-${tracks.length + 1}`, x, y, vx: 0, vy: 0, epoch, _evidence: [m],
      covariance: [[0.08 ** 2, 0, 0, 0], [0, 64, 0, 0], [0, 0, 300 ** 2, 0], [0, 0, 0, 300 ** 2]] });
  });
  assert.equal(tracks.length, 1);
  assert.deepEqual(new Set(tracks[0]._evidence.map(m => m.sourceId)), new Set(sources.map(s => s.id)));
});
