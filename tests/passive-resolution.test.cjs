"use strict";
// Rules v20 resolution-limited passive pictures (R82, spec.html#passive-resolution).
const test = require("node:test"), assert = require("node:assert/strict");
const C = require("../combat-model.js"), G = require("../game-model.js");
const Physical = require("../module-physics.js"), Codec = require("../combat-checkpoint.js");

const policy = { ...C.DEFAULTS, maxSpeed: 600, signalPropagation: "instant-v1", rulesVersion: 20 };
const CHI2_2_99 = 9.21;
function gaussian(seed) {
  let s = seed >>> 0;
  const uniform = () => {
    s = (s + 0x6D2B79F5) >>> 0;
    let t = Math.imul(s ^ (s >>> 15), 1 | s);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return (((t ^ (t >>> 14)) >>> 0) + .5) / 4294967296;
  };
  return () => Math.sqrt(-2 * Math.log(uniform())) * Math.cos(2 * Math.PI * uniform());
}
const wrap = a => Math.atan2(Math.sin(a), Math.cos(a));
// Receiver-local bearing tracks as the engine pools them: one track per
// receiver-resolved smear, power-weighted centroid, noisy spread readout.
function tracks({ random, sources, emitters, sigma = .001, at = 4, rays = 8, step = .5 }) {
  const contacts = [];
  for (const [sourceId, x, y, seen] of sources) {
    const rows = [];
    for (let i = 0; i < rays; i++) {
      const epoch = at - (rays - 1) * step + i * step;
      const bearings = (seen ? seen.map(j => emitters[j]) : emitters).map(e => Math.atan2(e.y + e.vy * epoch - y, e.x + e.vx * epoch - x));
      const mean = Math.atan2(bearings.reduce((n, b) => n + Math.sin(b), 0), bearings.reduce((n, b) => n + Math.cos(b), 0));
      const spread = Math.sqrt(bearings.reduce((n, b) => n + wrap(b - mean) ** 2, 0) / bearings.length);
      const readout = Math.abs(spread + random() * sigma / Math.SQRT2), bearingSigma = Math.hypot(sigma, readout);
      rows.push({ kind: "bearing", channel: "scout", sourceId, observationId: i, epoch, receivedAt: epoch, deliveredAt: epoch,
        receiverX: x, receiverY: y, bearing: wrap(mean + random() * bearingSigma), bearingSigma, angularSpread: readout });
    }
    contacts.push({ ...rows.at(-1), id: `${sourceId}:track`, layer: 0, _passiveRays: rows });
  }
  return contacts;
}
function nees(fit, point) {
  const p = fit.covariance, dx = point.x + point.vx * fit.epoch - fit.x, dy = point.y + point.vy * fit.epoch - fit.y;
  const det = p[0][0] * p[1][1] - p[0][1] * p[1][0];
  return (p[1][1] * dx * dx - 2 * p[0][1] * dx * dy + p[0][0] * dy * dy) / det;
}
function monteCarlo({ sources, emitters, trials = 200, seed = 1, rays = 8, step = .5 }) {
  const values = [];
  let localized = 0, partial = 0;
  for (let trial = 0; trial < trials; trial++) {
    const groups = C.passiveCrossFixes(tracks({ random: gaussian(seed + trial), sources, emitters, rays, step }), 4, policy);
    const group = groups.find(g => g.status === "localized");
    if (!group) continue;
    localized++;
    if (group.contacts.length < sources.length) partial++;
    const truth = emitters.length === 1 ? emitters[0] : {
      x: emitters.reduce((n, e) => n + e.x, 0) / emitters.length, y: emitters.reduce((n, e) => n + e.y, 0) / emitters.length,
      vx: emitters.reduce((n, e) => n + e.vx, 0) / emitters.length, vy: emitters.reduce((n, e) => n + e.vy, 0) / emitters.length };
    values.push({ centroid: nees(group.fit, truth), members: emitters.map(e => nees(group.fit, e)), extentSigma: group.extentSigma,
      positionSigma: group.fit.positionSigma });
  }
  const mean = values.reduce((n, v) => n + v.centroid, 0) / values.length;
  const covered = values.filter(v => v.centroid <= CHI2_2_99).length / values.length;
  const members = values.flatMap(v => v.members), memberCovered = members.filter(v => v <= CHI2_2_99).length / members.length;
  return { localized: localized / trials, partial: partial / trials, mean, covered, memberCovered, values };
}
const triangle = [["west", -20000, 0], ["north", 0, 30000], ["south", 5000, -30000]];
const target = { x: 50000, y: 4000, vx: 120, vy: -40 };

test("v20 three-receiver passive fixes are statistically consistent (NEES)", () => {
  const result = monteCarlo({ sources: triangle, emitters: [target] });
  assert.ok(result.localized >= .95, `localized ${result.localized}`);
  // Position NEES for a consistent 2D estimate has mean 2; the maneuver
  // allowance may only make it conservative, never overconfident.
  assert.ok(result.mean <= 2.4 && result.mean >= .5, `mean NEES ${result.mean}`);
  assert.ok(result.covered >= .97, `99% coverage ${result.covered}`);
});

test("v20 two receivers localize a mutually unique pair without a third confirmation", () => {
  const result = monteCarlo({ sources: triangle.slice(0, 2), emitters: [target], trials: 150, seed: 1000 });
  assert.ok(result.localized >= .95, `localized ${result.localized}`);
  assert.ok(result.mean <= 2.4, `mean NEES ${result.mean}`);
  assert.ok(result.covered >= .97, `99% coverage ${result.covered}`);
});

test("v20/v21 strategic scout scans deliver enough real bearings for a passive range", async () => {
  const S = require("../system-model.js");
  for (const rulesVersion of [20, 21]) {
    const w = S.create(1573, 73, { rulesVersion });
    for (const side of ["a", "b"]) {
      const plan = S.initialPlan(side, w.entryBearings[side], w.arrival);
      plan.ships = plan.ships.slice(0, side === "a" ? 2 : 1);
      for (const ship of plan.ships)
        ship.modules = side === "a" ? { drive: 1, sensor: 6, capture: 1 } : { drive: 6, capture: 1 };
      S.deploy(w, side, plan);
    }
    const [south, north, emitter] = w.ships;
    for (const [ship, x, y] of [[south, 100000, 100000], [north, 100000, 124000], [emitter, 118000, 112000]])
      Object.assign(ship, { layer: 2, x, y, vx: 0, vy: 0, flight: { mode: "coast" } });
    for (const ship of [south, north]) ship.systems.sensor = { mode: "fixed", active: false, width: .5,
      heading: Math.atan2(emitter.y - ship.y, emitter.x - ship.x) };
    emitter.flight = { mode: "burn", heading: 0, power: .5, startedAt: 0, duration: 80 };
    w.history = {}; w.moduleHistory = {}; S.remember(w);
    await S.advance(w, 60);
    assert.equal(w.mode, "strategic");
    const own = S.observe(w, "a");
    const scouts = own.contacts.filter(q => q.kind === "bearing" && q.channel === "scout");
    assert.deepEqual(new Set(scouts.map(q => q.sourceId)), new Set([south.id, north.id]));
    const fix = own.contacts.find(q => q.kind === "track" && q.channel === "passive-cross-fix");
    assert.ok(fix, `v${rulesVersion} received bearings from both probes but didn't range the emitter`);
    assert.equal(fix.crossFix.originCount, 2);
    assert.ok(fix.crossFix.rayCount >= 6);
    assert.ok(w.time - fix.measurementEpoch < 8);
    assert.ok(Math.hypot(fix.x - emitter.x, fix.y - emitter.y) < 3 * fix.positionSigma);
    assert.ok(S.observe(w, "b").contacts.every(q => q.channel !== "passive-cross-fix"));
  }
});

test("v20/v21 passive two-origin fixes feed standard fire and terminal arming across native handoff", async () => {
  const S = require("../system-model.js"), B = require("../system-battle.js"), F = require("../fleet-intelligence.js");
  const I = require("../system-intercept.js"), restore = require("./helpers/native-boundary.cjs");
  const base = 100000, point = { x: base + 75, y: base, vx: 0, vy: 0 };
  for (const rulesVersion of [20, 21]) for (const variant of ["unique", "rival", "duplicate", "coincident"]) {
    const qualified = variant === "unique", label = `v${rulesVersion} ${variant}`;
    const w = S.create(1573, 73, { rulesVersion, signalPropagation: "instant-v1" });
    for (const side of ["a", "b"]) {
      const plan = S.initialPlan(side, w.entryBearings[side], w.arrival);
      plan.speed = 0;
      plan.ships = plan.ships.slice(0, side === "a" ? 2 : 1);
      for (const ship of plan.ships) ship.modules = { drive: 1, laser: 1, warhead: 1, capture: 1 };
      S.deploy(w, side, plan);
    }
    const [ship, probe, enemy] = w.ships;
    Object.assign(ship, { x: base, y: base, vx: 0, vy: 0 });
    Object.assign(probe, { x: base, y: base + (variant === "coincident" ? 0 : 80), vx: 0, vy: 0 });
    Object.assign(enemy, { x: point.x, y: point.y, vx: 0, vy: 0 });
    const nodes = [[ship.id, ship.x, ship.y], [probe.id, probe.x, probe.y]];
    const raySet = (source, emitter, at = 4, rays = 8) =>
      tracks({ random: () => 0, sources: [source], emitters: [emitter], sigma: .00001, at, rays, step: .1 })[0]._passiveRays;
    const queue = (rays, owner, availableAt, prefix = "") => {
      for (const { observationId, ...ray } of rays) {
        const data = { ...ray, ownerId: owner.id, layer: ship.layer, scanId: `${ray.sourceId}-${prefix}${observationId}` };
        F.reportIdentity(w, owner, data);
        w.pendingReports.push({ type: "contact", side: "a", availableAt, data });
      }
    };
    queue(raySet(nodes[0], point), ship, 4);
    if (variant === "duplicate") {
      // Re-delivery keeps the original source and measurement identity.
      w.pendingReports.push(...w.pendingReports.map(row => ({ ...row, data: { ...row.data, ownerId: probe.id } })));
    } else queue(raySet(nodes[1], point), probe, 4);
    if (variant === "rival")
      queue(raySet(nodes[0], { ...point, x: base + 130, y: base + 80 - 130 * 80 / 75 }), ship, 4, "rival");
    w.time = 4; w.history = {}; w.moduleHistory = {}; S.remember(w); S.deliver(w);
    const picture = () => F.receiverContacts(ship).filter(q => !q.supersededBy && !q.mergedInto);
    const fix = picture().find(q => q.kind === "track");
    assert.equal(Boolean(fix), qualified, label);
    if (variant === "rival") assert.ok(picture().some(q => q.crossFix?.status === "ambiguous"), label);
    const target = fix || picture()[0];
    assert.ok(target, label);
    if (qualified) {
      assert.equal(fix.crossFix.originCount, 2);
      assert.equal(fix.channel, "passive-cross-fix");
      assert.ok(fix.covariance.length === 4 && fix.positionSigma > 0);
    }
    const arming = (world, hull, contacts, prior) => {
      const flight = { mode: "strike", contactId: target.id, startedAt: 4, fuseRadius: 12, armRange: 100 };
      hull.interceptPlan = { status: "found", startedAt: 4, completionKind: "fuse-range", execution: prior || {} };
      I.update(hull, flight, world.time, contacts, S.interceptAPI(world));
      const result = hull.interceptPlan.execution;
      delete hull.interceptPlan;
      return result;
    };
    const armed = arming(w, ship, picture());
    assert.equal(armed.arming.armedAt, qualified ? 4 : null, label);
    const native = qualified ? await restore(w) : w;
    try {
      await B.enter(native, S, [[ship.id, enemy.id]]);
      await B.advance(native, S, .5);
      const shot = native.events.find(e => e.type === "combat-fire" && e.shipId === ship.id);
      assert.equal(Boolean(shot), qualified, label);
      if (qualified) assert.equal(shot.contactId, target.id);
      else assert.ok(native.ships[0].fireControl?.targets.some(row => row.withheld["ranged-track-required"]), label);
    } finally { B.discard(native); }
    if (qualified) {
      // A bad innovation holds the admitted prior rather than restamping it.
      const [bad] = raySet(nodes[0], point, 4.5, 1);
      bad.receiverY += 60;
      queue([bad], ship, 4.5, "innovation");
      w.time = 4.5; S.remember(w); S.deliver(w);
      const held = picture().find(q => q.id === target.id);
      assert.equal(held?.crossFix?.suspect, true, label);
      assert.equal(C.contactEvidenceEpoch(held), 4, label);
      const cold = await restore(w);
      const retained = F.receiverContacts(cold.ships[0]).find(q => q.id === target.id);
      assert.equal(retained?.crossFix?.suspect, true, label);
      assert.equal(C.contactEvidenceEpoch(retained), 4, label);
      assert.equal(arming(cold, cold.ships[0], [retained], armed).arming.armedAt, 4, label);
    }
  }
});
function resolvedTracks(sources, targets, sigma = .00001) {
  return sources.flatMap(([id, x, y, seen]) => targets.flatMap((emitter, i) => {
    if (seen && !seen.includes(i)) return [];
    const [q] = tracks({ random: gaussian(1573 + i), sources: [[id, x, y]], emitters: [emitter], sigma });
    q.id = `${id}:target-${i}`;
    q._passiveRays.forEach((r, n) => { r.observationId = 1 + i * 16 + n; });
    return [q];
  }));
}
test("wide-baseline seeding covers a resolved fleet without the source-pair Cartesian multiplier", () => {
  const sources = Array.from({ length: 10 }, (_, i) =>
    [`receiver-${i + 1}`, 200 * Math.cos(i * 2 * Math.PI / 10), 200 * Math.sin(i * 2 * Math.PI / 10)]);
  const targets = Array.from({ length: 14 }, (_, i) => ({ x: 1500, y: (i - 6.5) * 70, vx: 1, vy: -.5 }));
  const contacts = resolvedTracks(sources, targets), receiver = {};
  C.passiveCrossFixes(contacts, 4, policy, receiver);
  const original = Math.cos;
  let calls = 0, groups;
  Math.cos = value => { calls++; return original(value); };
  try { groups = C.passiveCrossFixes(contacts, 4, policy, receiver); } finally { Math.cos = original; }
  const localized = groups.filter(q => q.status === "localized");
  assert.equal(localized.length, targets.length);
  assert.ok(localized.every(q => q.sources === sources.length));
  assert.equal(new Set(localized.flatMap(q => q.contacts)).size, contacts.length, "exclusive nodes, no lost target");
  assert.ok(calls < 6000, `${calls} cosines: seed work must not be C(sources,2) × targets²`);
});
test("fallback baselines cover nodes that the primary and orthogonal receivers do not see", () => {
  const targets = [{ x: 1500, y: -400, vx: 0, vy: 0 }, { x: 1500, y: 400, vx: 0, vy: 0 },
    { x: 1500, y: 0, vx: 0, vy: 0 }];
  const sources = [["west", -500, 0, [0]], ["east", 500, 0, [0]], ["north", 0, 400, [0, 1]],
    ["south", 0, -400, [1]], ["middle", 130, 100, [1]], ["small-a", -60, -80, [2]],
    ["small-b", 100, 150, [2]], ["small-c", -120, 170, [2]]];
  const contacts = resolvedTracks(sources, targets);
  const fixes = C.passiveCrossFixes(contacts, 4, policy).filter(q => q.status === "localized");
  assert.equal(fixes.length, 3);
  assert.ok(fixes.every(q => q.sources >= 3));
  assert.equal(new Set(fixes.flatMap(q => q.contacts)).size, contacts.length);
});

test("v20 pooled formation fixes cover every member through the published extent", () => {
  // 30 km apart at ~60,000 km: well under k·σ for every receiver, so each sees one smear.
  const emitters = [{ ...target, y: target.y - 15 }, { ...target, y: target.y + 15 }];
  const result = monteCarlo({ sources: triangle, emitters, seed: 5000 });
  assert.ok(result.localized >= .95, `localized ${result.localized}`);
  assert.ok(result.mean <= 2.4, `centroid NEES ${result.mean}`);
  assert.ok(result.memberCovered >= .97, `member 99% coverage ${result.memberCovered}`);
  // A wider formation still smeared at every receiver is covered by a larger extent.
  const wide = [{ ...target, x: target.x - 60, y: target.y - 60 }, { ...target, x: target.x + 60, y: target.y + 60 }];
  const spread = monteCarlo({ sources: triangle, emitters: wide, seed: 9000, trials: 100 });
  assert.ok(spread.memberCovered >= .97, `wide member coverage ${spread.memberCovered}`);
  const median = list => list.slice().sort((a, b) => a - b)[list.length >> 1];
  assert.ok(median(spread.values.map(v => v.positionSigma)) > median(result.values.map(v => v.positionSigma)));
});

test("v20 formation fixes cover the formation when close receivers pool different partitions of it", () => {
  // Receivers a few hundred kilometres apart, a formation ~25,000 km out. Two receivers each
  // resolve a different lone hull while the third pools all three; dense short tracks average
  // the noise away but not that partition offset, which the closely spaced crossing turns
  // into hundreds of kilometres of depth error.
  const sources = [["a", 0, 0, [0]], ["b", 300, 400, [2]], ["c", -200, -500, [0, 1, 2]]];
  const at = { x: 25000, y: 3000, vx: 0, vy: 0 };
  const emitters = [{ ...at, x: at.x - 60, y: at.y - 40 }, { ...at, y: at.y + 50 }, { ...at, x: at.x + 70, y: at.y - 20 }];
  const result = monteCarlo({ sources, emitters, seed: 13000, trials: 150, rays: 40, step: .05 });
  assert.ok(result.localized >= .9, `localized ${result.localized}`);
  assert.ok(result.covered >= .97, `power-centroid 99% coverage ${result.covered}`);
  assert.ok(result.mean <= 2.4, `power-centroid NEES ${result.mean}`);
});

test("single-linkage resolution pools chains and splits only at gaps wider than the resolution", () => {
  const ray = bearing => ({ power: 1, bearing });
  const groups = Physical.resolveReturns([ray(0), ray(.008), ray(.016), ray(.05)], .01, Infinity, { linkage: "single" });
  assert.deepEqual(groups.map(g => g.rays.length).sort(), [1, 3]);
  const chain = groups.find(g => g.rays.length === 3);
  assert.ok(Math.abs(chain.bearing - .008) < 1e-12);
  assert.ok(Math.abs(chain.angularSpread - Math.sqrt(2 * .008 ** 2 / 3)) < 1e-12);
  // Wraparound: the chain across ±π is still one smear.
  const wrapped = Physical.resolveReturns([ray(Math.PI - .004), ray(-Math.PI + .004), ray(1)], .01, Infinity, { linkage: "single" });
  assert.deepEqual(wrapped.map(g => g.rays.length).sort(), [1, 2]);
});

// End-to-end engine scenes: one passive omni receiver and coasting emitters.
function scene({ range, spacing = 0, members = 2, single = false, rulesVersion = 20, enemyPrefix = null }) {
  const fleet = (id, modules) => ({ id, name: id, budgetPoints: 30, reportLink: "em",
    units: [{ id, modules, doctrine: "coast", offset: { x: 0, y: 0 }, approachAngle: 0, objective: true }] });
  const c = C.createFairScenario(fleet("a", { sensor: 1 }), fleet("b", { drive: single ? members : 1 }),
    { duration: 60, attackBudgetPoints: members });
  Object.assign(c, { rulesVersion, spectralLaw: "discrete-kind-v1", moduleGroups: true, mu: 0, centralRadius: 0,
    dt: .05, sampleInterval: .5, c: 299792.458, maxSpeed: 600, signalScale: 1e9, hitThreshold: 0, laserPower: .001, delayNoise: 0, bearingAssociation: "scan-rate-v1" });
  const [receiver, ...targets] = c.bodies;
  assert.equal(targets.length, single ? 1 : members);
  if (enemyPrefix) targets.forEach((h, i) => { h.id = h.name = `${enemyPrefix}${i}`; });
  for (const h of c.bodies) Object.assign(h, { vx: 0, vy: 0, controller: { type: "coast", cadence: .05, parameters: {} }, orders: G.defaultOrders() });
  Object.assign(receiver, { x: 4000000, y: 0 });
  Object.assign(receiver.orders.sensor, { mode: "fixed", width: Math.PI * 2, active: false });
  receiver.orders.laser.enabled = false;
  targets.forEach((h, i) => {
    Object.assign(h, { x: 4000000 + range, y: (i - (targets.length - 1) / 2) * spacing });
    Object.assign(h.orders.sensor, { enabled: false, mode: "off" }); h.orders.laser.enabled = false;
  });
  c.bodies.forEach((body, i) => body.modules.forEach((m, j) => { m.id = `h${i}-${m.type}-${j}`; m.coldSignature = .05; }));
  for (const body of c.bodies) {
    Physical.allocate(body.modules);
    Object.assign(body, { hullMass: Physical.structureMass(body.modules), radius: Physical.radius(body.modules),
      signature: Physical.signature(body.modules) });
  }
  return c;
}
async function observe(c, seconds) {
  const run = C.createInteractiveRun(c, { retainContacts: true });
  try {
    await run.start(); await run.advance({}, seconds);
    const state = Codec.unpack(run.checkpoint().state, v => ({ checkpoint: () => v }));
    return state.observers.get(c.bodies[0].id).contacts.filter(q => !q.mergedInto);
  } finally { run.close(); }
}
const livePassive = (contacts, channel = "scout") => contacts.filter(q => q.kind === "bearing" && q.channel === channel);

test("v20 formation splits at the range predicted by its spacing and the receiver resolution", async () => {
  const spacing = 60, probe = livePassive(await observe(scene({ range: 3000, spacing }), 2));
  const resolution = probe[0].angularResolution;
  assert.ok(resolution > 0 && resolution < .05, `resolution ${resolution}`);
  const split = spacing / (2 * Math.tan(resolution / 2));
  const near = livePassive(await observe(scene({ range: .9 * split, spacing }), 2));
  const far = livePassive(await observe(scene({ range: 1.1 * split, spacing }), 2));
  assert.equal(near.length, 2, `two tracks inside ${split.toFixed(0)} km`);
  assert.equal(far.length, 1, `one smear beyond ${split.toFixed(0)} km`);
  assert.ok(far[0].angularSpread > 0 && far[0].bearingSigma > 0);
});

test("v20 one hull and a co-located formation produce identical receiver reports", async () => {
  // Complete reports, observation IDs included: neither the opposing hull count
  // nor opposing IDs sorting ahead of the receiver may change any ID.
  const one = await observe(scene({ range: 2000, single: true }), 4);
  const formation = await observe(scene({ range: 2000 }), 4);
  assert.deepEqual(formation, one);
  const ahead = await observe(scene({ range: 2000, members: 3, enemyPrefix: "0-enemy-" }), 4);
  const ids = contacts => contacts.flatMap(q => [q.observationId, ...(q._passiveRays || []).map(r => r.observationId)]);
  assert.ok(ids(one).length > 0);
  assert.deepEqual(ids(ahead), ids(one));
  const spreads = one[0]._passiveRays.map(r => r.angularSpread);
  assert.ok(spreads.every(s => s > 0), "A point emitter's spread readout is noisy, not exactly zero.");
  assert.ok(new Set(spreads).size === spreads.length);
});

test("v20 transient flashes pool apart from module bearings and never enter passive fixes", async () => {
  const c = scene({ range: 2000, members: 1 });
  c.emissionEvents = [Physical.emission("warhead", c.bodies[1], 1, [])];
  const contacts = await observe(c, 2.2);
  const flashes = livePassive(contacts, "flash"), modules = livePassive(contacts);
  assert.equal(flashes.length, 1);
  assert.equal(modules.length, 1);
  assert.notEqual(flashes[0].id, modules[0].id);
  assert.ok(modules[0]._passiveRays.every(r => r.channel === "scout"));
  assert.ok(!flashes[0]._passiveRays?.some(r => r.channel === "scout"));
  // Without the flash, the module track is unchanged in count and channel.
  const quiet = livePassive(await observe(scene({ range: 2000, members: 1 }), 2.2));
  assert.equal(quiet.length, 1);
  assert.equal(quiet[0]._passiveRays.length, modules[0]._passiveRays.length);
});

test("v20 maneuver allowance is the public catalogue maximum, independent of configured process noise", () => {
  const drive = Physical.DRIVE;
  assert.equal(C.PASSIVE_RESOLUTION.acceleration, drive.emergencyMultiplier * drive.ratedForce);
  const contacts = tracks({ random: gaussian(77), sources: triangle, emitters: [target] });
  const rays = contacts.flatMap(q => q._passiveRays);
  const fit = (rulesVersion, assumedAcceleration) =>
    C.fitPassiveBearings(rays, 4, { ...policy, rulesVersion, assumedAcceleration }).covariance;
  assert.deepEqual(fit(20, 3), fit(20, 0));
  assert.ok(fit(19, 3)[0][0] > fit(19, 0)[0][0]);
});

function appendTracks(contacts, emitters, at, random, sigma = .001) {
  contacts.forEach((q, i) => {
    const [next] = tracks({ random, sources: [[q.sourceId, q.receiverX, q.receiverY]],
      emitters: [emitters[i] || emitters[0]], at, rays: 1, sigma });
    const r = { ...next._passiveRays[0], observationId: Math.round(at * 2) + 20 };
    q._passiveRays = [...q._passiveRays.filter(r => at - r.epoch <= 8), r];
    Object.assign(q, r);
  });
}
test("gated recursive pictures assimilate only new rays and survive a detached save", () => {
  const contacts = tracks({ random: gaussian(80), sources: triangle, emitters: [target] }), receiver = {};
  const original = C.passiveCrossFixes(contacts, 4, policy, receiver);
  const owner = contacts.find(q => q._passiveEstimator), deadline = owner._passiveEstimator.revalidateAt;
  const restored = structuredClone(contacts);
  appendTracks(contacts, [target], 4.5, gaussian(81));
  appendTracks(restored, [target], 4.5, gaussian(81));
  const updated = C.passiveCrossFixes(contacts, 4.5, policy, receiver);
  const resumed = C.passiveCrossFixes(restored, 4.5, policy, {});
  assert.deepEqual(updated.map(g => g.fit), resumed.map(g => g.fit));
  assert.equal(owner._passiveEstimator.revalidateAt, deadline, "new evidence does not restart the revalidation clock");
  assert.equal(owner._passiveEstimator.centroid.epoch, 4.5);
  assert.ok(nees(updated[0].fit, target) < CHI2_2_99);
  assert.equal(updated[0].rays.length, original[0].rays.length + 3);
  assert.ok(updated[0].rays.every((r, i, rows) => !i || r.epoch >= rows[i - 1].epoch));
  updated[0].fit.covariance[0][0] = -1;
  assert.ok(C.passiveCrossFixes(contacts, 4.5, policy, receiver)[0].fit.covariance[0][0] > 0);
  const prior = C.passiveCrossFixes(contacts, 4.5, policy, receiver)[0].fit;
  appendTracks(contacts, [target], 5, gaussian(82));
  contacts[0]._passiveRays.at(-1).bearing += .3;
  const rejected = C.passiveCrossFixes(contacts, 5, policy, receiver);
  assert.equal(rejected[0].suspect, true);
  assert.equal(rejected[0].pendingRays, 3);
  assert.equal(rejected[0].rays.at(-1).epoch, 4.5, "pending gate failures do not freshen assimilated evidence");
  assert.equal(rejected[0].fit.x, prior.x + prior.vx * .5);
  assert.equal(rejected[0].fit.y, prior.y + prior.vy * .5);
  const dt = .5, p = prior.covariance, acceleration2 = C.PASSIVE_RESOLUTION.acceleration ** 2;
  const expectedVariance = p[0][0] + dt * (p[2][0] + p[0][2]) + dt * dt * p[2][2] + acceleration2 * dt ** 4 / 4;
  assert.ok(Math.abs(rejected[0].fit.covariance[0][0] - expectedVariance) <= expectedVariance * 1e-12,
    "the held prior gains only the ordinary CV/catalogue process covariance");
  const suspectSave = structuredClone(contacts);
  appendTracks(contacts, [target], 5.5, gaussian(83));
  appendTracks(suspectSave, [target], 5.5, gaussian(83));
  const held = C.passiveCrossFixes(contacts, 5.5, policy, receiver);
  const resumedHeld = C.passiveCrossFixes(suspectSave, 5.5, policy, {});
  assert.deepEqual(held.map(g => [g.fit, g.suspect, g.pendingRays, g.rays]),
    resumedHeld.map(g => [g.fit, g.suspect, g.pendingRays, g.rays]));
  assert.equal(held[0].pendingRays, 6);
  assert.equal(held[0].fit.x, prior.x + prior.vx);
  assert.ok(contacts.every(q => q._passiveRays.some(r => r.epoch === 5)));
  const searched = C.passiveCrossFixes(contacts, 6, policy, receiver);
  assert.deepEqual(searched.map(g => [g.status, g.fit]), C.passiveCrossFixes(contacts, 6, policy).map(g => [g.status, g.fit]));
  assert.ok(searched.every(g => !g.suspect));
});

test("periodic R82 revalidation splits a formerly common picture without new node IDs", () => {
  const sources = [...triangle, ["east", 20000, 20000], ["southwest", -20000, -20000], ["far-south", 0, -40000]];
  const contacts = tracks({ random: gaussian(200), sources, emitters: [target], sigma: .0001 }), receiver = {};
  const first = C.passiveCrossFixes(contacts, 4, policy, receiver);
  assert.equal(first.filter(g => g.status === "localized").length, 1);
  const targets = [{ ...target, x: target.x - 1000, y: target.y - 1000 },
    { ...target, x: target.x + 1000, y: target.y + 1000 }];
  const latest = sources.map((source, i) => tracks({ random: gaussian(201 + i), sources: [source],
    emitters: [targets[i < 3 ? 0 : 1]], at: 12, sigma: .0001 })[0]);
  contacts.forEach((q, i) => {
    q._passiveRays = latest[i]._passiveRays.map((r, j) => ({ ...r, observationId: 100 + j }));
    Object.assign(q, q._passiveRays.at(-1));
  });
  const split = C.passiveCrossFixes(contacts, 12, policy, receiver);
  assert.equal(split.filter(g => g.status === "localized").length, 2);
  assert.ok(split.every(g => g.sources === 3 && g.contacts.every(q => contacts.includes(q))));
  assert.deepEqual(split.map(g => g.fit), C.passiveCrossFixes(contacts, 12, policy).map(g => g.fit));
});

test("suspect-prior checkpoints retain assimilated evidence after the raw fit window advances", () => {
  const contacts = tracks({ random: gaussian(210), sources: triangle, emitters: [target],
    sigma: .001, at: 8, rays: 16 }), receiver = {};
  C.passiveCrossFixes(contacts, 8, policy, receiver);
  appendTracks(contacts, [target], 8.5, gaussian(211));
  contacts[0]._passiveRays.at(-1).bearing += .3;
  const suspect = C.passiveCrossFixes(contacts, 8.5, policy, receiver);
  assert.equal(suspect[0].suspect, true);
  const firstEpoch = suspect[0].rays[0].epoch;
  appendTracks(contacts, [target], 9.5, gaussian(212));
  assert.ok(contacts.every(q => q._passiveRays[0].epoch > firstEpoch));
  const restored = Codec.unpack(Codec.pack({ contacts }), v => ({ checkpoint: () => v })).contacts;
  const warm = C.passiveCrossFixes(contacts, 9.5, policy, receiver);
  const cold = C.passiveCrossFixes(restored, 9.5, policy, {});
  const projection = groups => groups.map(g => [g.fit, g.suspect, g.pendingRays,
    g.rays.map(r => [r.sourceId, r.observationId, r.epoch])]);
  assert.deepEqual(projection(warm), projection(cold));
  assert.equal(cold[0].rays[0].epoch, firstEpoch);
  const searched = C.passiveCrossFixes(restored, 10, policy, {});
  assert.deepEqual(searched.map(g => [g.status, g.fit]), C.passiveCrossFixes(restored, 10, policy).map(g => [g.status, g.fit]));
});

test("a genuinely new node reopens an established picture before the grid deadline", () => {
  const contacts = tracks({ random: gaussian(300), sources: triangle, emitters: [target], sigma: .00001 });
  C.passiveCrossFixes(contacts, 4, policy, {});
  const saved = structuredClone(contacts);
  const newcomers = tracks({ random: gaussian(301), sources: triangle,
    emitters: [{ ...target, y: target.y + 30 }], sigma: .00001, at: 5, rays: 3 });
  newcomers.forEach(q => {
    q.id += ":new";
    q._passiveRays.forEach(r => { r.observationId += 100; });
  });
  const all = [...saved, ...newcomers], updated = C.passiveCrossFixes(all, 5, policy, {});
  assert.deepEqual(updated.map(g => g.fit), C.passiveCrossFixes(all, 5, policy).map(g => g.fit),
    "new nodes must not wait behind an established recursive group");
});

test("owned picture reuse respects source, merger and layer changes without new rays", () => {
  const contacts = resolvedTracks(triangle, [target]), receiver = {};
  C.passiveCrossFixes(contacts, 4, policy, receiver, true);
  const changed = contacts[0];
  changed.sourceId += ":renamed";
  C.passiveCrossFixes(contacts, 4, policy, receiver, true);
  let state = contacts.find(q => q._passiveEstimator)._passiveEstimator;
  assert.ok(state.sources.includes(changed.sourceId));
  changed.mergedFrom = ["retired-track"];
  C.passiveCrossFixes(contacts, 4, policy, receiver, true);
  state = contacts.find(q => q._passiveEstimator)._passiveEstimator;
  assert.equal(state.merges[state.members.indexOf(changed.id)], changed.mergedFrom.length);
  changed.layer = 1;
  const updated = C.passiveCrossFixes(contacts, 4, policy, receiver, true);
  assert.ok(updated.every(g => g.contacts.every(q => q.layer === g.contacts[0].layer)));
  assert.deepEqual(updated.map(g => g.fit), C.passiveCrossFixes(contacts, 4, policy).map(g => g.fit));
});

test("an off-schedule gate failure holds the prior until the absolute-grid revalidation deadline", () => {
  const contacts = tracks({ random: gaussian(400), sources: triangle, emitters: [target] }), receiver = {};
  C.passiveCrossFixes(contacts, 4, policy, receiver);
  const state = contacts.find(q => q._passiveEstimator)._passiveEstimator, deadline = state.revalidateAt;
  appendTracks(contacts, [target], 4.5, gaussian(401));
  const r = contacts.find(q => q.sourceId === "north")._passiveRays.at(-1), fit = state.centroid, p = fit.covariance;
  const dt = r.epoch - fit.epoch, dx = fit.x + fit.vx * dt - r.receiverX, dy = fit.y + fit.vy * dt - r.receiverY;
  const range = Math.hypot(dx, dy), nx = -dy / range, ny = dx / range;
  const noise = (C.PASSIVE_RESOLUTION.acceleration * dt * dt / 2) ** 2;
  const xx = p[0][0] + dt * (p[0][2] + p[2][0]) + dt * dt * p[2][2] + noise;
  const xy = p[0][1] + dt * (p[0][3] + p[2][1]) + dt * dt * p[2][3];
  const yy = p[1][1] + dt * (p[1][3] + p[3][1]) + dt * dt * p[3][3] + noise;
  const variance = nx * nx * xx + 2 * nx * ny * xy + ny * ny * yy + (range * r.bearingSigma) ** 2;
  r.bearing = Math.atan2(dy, dx) + 3.1 * Math.sqrt(variance) / range;
  const updated = C.passiveCrossFixes(contacts, 4.5, policy, receiver);
  assert.equal(updated[0].sources, triangle.length);
  assert.equal(updated[0].suspect, true);
  assert.equal(contacts.find(q => q._passiveEstimator)._passiveEstimator.revalidateAt, deadline,
    "a gate failure must not move the next scheduled search off the absolute grid");
});

test("persistent unconfirmed evidence does not restart an otherwise identical recursive picture", () => {
  const reference = tracks({ random: gaussian(700), sources: triangle, emitters: [target], sigma: .000001 });
  const contacts = structuredClone(reference);
  const [extra] = tracks({ random: gaussian(701), sources: [triangle[0]],
    emitters: [{ ...target, y: target.y + 120 }], sigma: .003 });
  extra.id += ":unconfirmed";
  extra._passiveRays.forEach(r => { r.observationId += 10000; });
  contacts.push(extra);
  const a = {}, b = {}, first = C.passiveCrossFixes(reference, 4, policy, a);
  const withExtra = C.passiveCrossFixes(contacts, 4, policy, b);
  assert.deepEqual(withExtra.map(g => g.fit), first.map(g => g.fit));
  appendTracks(reference, [target], 4.5, gaussian(702), .000001);
  appendTracks(contacts.slice(0, 3), [target], 4.5, gaussian(702), .000001);
  appendTracks([extra], [{ ...target, y: target.y + 120 }], 4.5, gaussian(703), .003);
  extra._passiveRays.at(-1).observationId += 10000;
  const updated = C.passiveCrossFixes(contacts, 4.5, policy, b);
  assert.deepEqual(updated.map(g => g.fit), C.passiveCrossFixes(reference, 4.5, policy, a).map(g => g.fit),
    "an unconfirmed, nonmaterial challenger must not replace a valid member update with a full batch");
});

test("a spectral challenger receives the batch R82 reassessment on the next absolute-grid search", () => {
  const sources = [["a", 0, 300], ["b", 0, 0], ["c", 0, 0]];
  const point = { x: 10000, y: 1000, vx: 0, vy: 0 }, other = { ...point, x: 20000, y: 2000 };
  const band = index => ({ snr: Array.from({ length: 8 }, (_, i) => i === index ? 100 : 0) });
  const contacts = sources.map((source, i) => tracks({ random: () => 0, sources: [source],
    emitters: [point], sigma: i ? .00001 : .005 })[0]);
  const [extra] = tracks({ random: () => 0, sources: [sources[0]], emitters: [other], sigma: .00001 });
  extra.id += ":rival";
  extra._passiveRays.forEach(r => { r.observationId += 1000; r.spectrum = band(1); });
  contacts.forEach(q => q._passiveRays.forEach(r => { r.spectrum = band(0); }));
  contacts.push(extra);
  const receiver = {}, first = C.passiveCrossFixes(contacts, 4, policy, receiver);
  assert.equal(first[0].status, "localized");
  assert.ok(contacts.find(q => q._passiveEstimator)._passiveEstimator.revalidateAt > 4.5);
  contacts.slice(0, 3).forEach((q, i) => {
    appendTracks([q], [point], 4.5, () => 0, i ? .00001 : .005);
    q._passiveRays.at(-1).spectrum = band(0);
  });
  appendTracks([extra], [other], 4.5, () => 0, .00001);
  extra._passiveRays.at(-1).observationId += 1000;
  extra._passiveRays.at(-1).spectrum = band(0);
  const updated = C.passiveCrossFixes(contacts, 4.5, policy, receiver);
  assert.equal(updated.filter(g => g.status === "localized").length, 1);
  const searched = C.passiveCrossFixes(contacts, 6, policy, receiver);
  assert.deepEqual(searched.map(g => [g.status, g.fit]), C.passiveCrossFixes(contacts, 6, policy).map(g => [g.status, g.fit]));
});

test("a spectral challenger revokes two-receiver uniqueness at the scheduled search", () => {
  const point = { ...target, vx: 0, vy: 0 };
  const band = index => ({ snr: Array.from({ length: 8 }, (_, i) => i === index ? 100 : 0) });
  const contacts = tracks({ random: () => 0, sources: triangle.slice(0, 2), emitters: [point], sigma: .00001 });
  const [extra] = tracks({ random: () => 0, sources: [triangle[0]], emitters: [point], sigma: .003 });
  extra.id += ":rival";
  extra._passiveRays.forEach(r => { r.observationId += 1000; r.spectrum = band(1); });
  contacts.forEach(q => q._passiveRays.forEach(r => { r.spectrum = band(0); }));
  contacts.push(extra);
  const receiver = {}, first = C.passiveCrossFixes(contacts, 4, policy, receiver);
  assert.equal(first[0].status, "localized");
  contacts.slice(0, 2).forEach(q => {
    appendTracks([q], [point], 4.5, () => 0, .00001);
    q._passiveRays.at(-1).spectrum = band(0);
  });
  appendTracks([extra], [point], 4.5, () => 0, .003);
  extra._passiveRays.at(-1).observationId += 1000;
  extra._passiveRays.at(-1).spectrum = band(0);
  const updated = C.passiveCrossFixes(contacts, 4.5, policy, receiver);
  assert.equal(updated.filter(g => g.status === "localized").length, 1);
  const searched = C.passiveCrossFixes(contacts, 6, policy, receiver);
  assert.ok(searched.every(g => g.status !== "localized"));
  assert.deepEqual(searched.map(g => [g.status, g.fit]), C.passiveCrossFixes(contacts, 6, policy).map(g => [g.status, g.fit]));
});

test("newly compatible leftovers enter the exclusive assignment on the next grid search", () => {
  const point = { ...target, vx: 0, vy: 0 };
  const band = index => ({ snr: Array.from({ length: 8 }, (_, i) => i === index ? 100 : 0) });
  const contacts = tracks({ random: () => 0, sources: triangle, emitters: [point], sigma: .000001 });
  const extras = triangle.slice(0, 2).map((source, i) => {
    const [q] = tracks({ random: () => 0, sources: [source], emitters: [point], sigma: .003 });
    q.id += ":leftover";
    q._passiveRays.forEach(r => { r.observationId += 1000; r.spectrum = band(i + 1); });
    return q;
  });
  contacts.forEach(q => q._passiveRays.forEach(r => { r.spectrum = band(0); }));
  contacts.push(...extras);
  const receiver = {}, first = C.passiveCrossFixes(contacts, 4, policy, receiver);
  assert.equal(first.filter(g => g.status === "localized").length, 1);
  contacts.slice(0, 3).forEach(q => {
    appendTracks([q], [point], 4.5, () => 0, .000001);
    q._passiveRays.at(-1).spectrum = band(0);
  });
  extras.forEach(q => {
    appendTracks([q], [point], 4.5, () => 0, .003);
    q._passiveRays.at(-1).observationId += 1000;
    q._passiveRays.at(-1).spectrum = band(0);
  });
  C.passiveCrossFixes(contacts, 4.5, policy, receiver);
  const updated = C.passiveCrossFixes(contacts, 6, policy, receiver);
  assert.deepEqual(updated.map(g => [g.status, g.fit]), C.passiveCrossFixes(contacts, 6, policy).map(g => [g.status, g.fit]));
});

test("unlocalized evidence waits on the absolute grid across a save; a genuinely new node bypasses it", () => {
  const points = [{ x: 50000, y: -2000, vx: 0, vy: 0 }, { x: 50000, y: 2000, vx: 0, vy: 0 }];
  const contacts = triangle.slice(0, 2).flatMap(source => points.map((point, i) => {
    const [q] = tracks({ random: () => 0, sources: [source], emitters: [point], at: 4.1, sigma: .003 });
    q.id += ":" + i;
    q._passiveRays.forEach(r => { r.observationId += 1000 * i; });
    return q;
  }));
  const receiver = {}, initial = C.passiveCrossFixes(contacts, 4.1, policy, receiver);
  assert.ok(initial.every(g => g.status === "ambiguous"));
  const restored = structuredClone(contacts);
  for (const rows of [contacts, restored]) rows.forEach((q, i) => {
    appendTracks([q], [points[i % 2]], 4.6, () => 0, .000001);
    q._passiveRays.at(-1).observationId += 1000 * (i % 2);
  });
  const squareRoot = Math.sqrt;
  let calls = 0, updated, resumed;
  Math.sqrt = v => { calls++; return squareRoot(v); };
  try {
    updated = C.passiveCrossFixes(contacts, 4.6, policy, receiver);
    resumed = C.passiveCrossFixes(restored, 4.6, policy, {});
  } finally { Math.sqrt = squareRoot; }
  assert.equal(calls, 0, "unlocalized precision changes do not trigger an off-grid search");
  const projection = groups => groups.map(g => [g.status, g.alternatives, g.contacts.map(q => q.id),
    g.rays.map(r => [r.sourceId, r.observationId, r.epoch])]);
  assert.deepEqual(projection(updated), projection(resumed));
  assert.ok(updated.every(g => g.rays.at(-1).epoch === 4.6));
  const [newNode] = tracks({ random: () => 0, sources: [triangle[2]], emitters: [points[0]], at: 4.7, sigma: .000001 });
  contacts.push(newNode);
  const immediate = C.passiveCrossFixes(contacts, 4.7, policy, receiver);
  assert.deepEqual(immediate.map(g => [g.status, g.fit]), C.passiveCrossFixes(contacts, 4.7, policy).map(g => [g.status, g.fit]));
});

test("a previously seen node retains its source-change trigger while outside the latest picture", () => {
  const contacts = tracks({ random: () => 0, sources: triangle, emitters: [target], sigma: .000001 }), receiver = {};
  C.passiveCrossFixes(contacts, 4, policy, receiver);
  contacts[0].kind = "track";
  C.passiveCrossFixes(contacts, 6, policy, receiver);
  const restored = structuredClone(contacts);
  for (const [rows, owner] of [[contacts, receiver], [restored, {}]]) {
    rows[0].kind = "bearing";
    rows[0].sourceId += ":changed";
    const updated = C.passiveCrossFixes(rows, 6.5, policy, owner);
    assert.deepEqual(updated.map(g => [g.status, g.contacts.map(q => q.id), g.fit]),
      C.passiveCrossFixes(rows, 6.5, policy).map(g => [g.status, g.contacts.map(q => q.id), g.fit]));
  }
});

function recoveryScene(otherPicture = false) {
  const point = { ...target, vx: 0, vy: 0 }, other = { ...point, y: point.y + 10000 };
  const band = index => ({ snr: Array.from({ length: 8 }, (_, i) => i === index ? 100 : 0) });
  const contacts = tracks({ random: () => 0, sources: triangle.slice(0, 2), emitters: [point], sigma: .00001 });
  const [rival] = tracks({ random: () => 0, sources: [triangle[0]], emitters: [point], sigma: .003 });
  rival.id += ":rival";
  rival._passiveRays.forEach(r => { r.observationId += 1000; r.spectrum = band(1); });
  contacts.forEach(q => q._passiveRays.forEach(r => { r.spectrum = band(0); }));
  const others = otherPicture ? tracks({ random: () => 0, sources: triangle, emitters: [other], sigma: .00001 }) : [];
  others.forEach(q => {
    q.id += ":other";
    q._passiveRays.forEach(r => { r.observationId += 2000; r.spectrum = band(2); });
  });
  contacts.push(rival, ...others);
  const append = (at, rivalBand) => contacts.forEach(q => {
    const isOther = others.includes(q);
    appendTracks([q], [isOther ? other : point], at, () => 0, q === rival ? .003 : .00001);
    const r = q._passiveRays.at(-1);
    r.observationId += q === rival ? 1000 : isOther ? 2000 : 0;
    r.spectrum = band(q === rival ? rivalBand : isOther ? 2 : 0);
  });
  return { contacts, rival, others, band, append };
}
const localizedPictures = groups => groups.filter(g => g.status === "localized").length;

test("an established passive fit retires when its entire ray window expires between grid searches", () => {
  const contacts = tracks({ random: () => 0, sources: triangle, emitters: [target],
    at: 5.9, step: .05, sigma: .000001 }), receiver = {};
  assert.equal(localizedPictures(C.passiveCrossFixes(contacts, 5.9, policy, receiver)), 1);
  assert.equal(localizedPictures(C.passiveCrossFixes(contacts, 13.5, policy, receiver)), 1);
  const cold = structuredClone(contacts), evidence = contacts.map(q => q._passiveRays.slice());
  assert.deepEqual(C.passiveCrossFixes(contacts, 13.95, policy, receiver), []);
  assert.deepEqual(C.passiveCrossFixes(cold, 13.95, policy, {}), []);
  assert.deepEqual(C.passiveCrossFixes(contacts, 13.96, policy, receiver), []);
  assert.deepEqual(contacts.map(q => q._passiveRays), evidence, "source evidence is not discarded");
  assert.equal(contacts.find(q => q._passiveSchedule)._passiveSchedule.next, 14);
  assert.ok(contacts.every(q => !q._passiveEstimator), "expired fits cannot restore as current localization");
});

for (const activeSources of [1, 2]) test(`cached passive geometry survives expiry of all but ${activeSources} source windows`, () => {
  const point = { ...target, vx: 0, vy: 0 };
  const contacts = tracks({ random: () => 0, sources: triangle, emitters: [point],
    at: 5.9, step: .05, sigma: .000001 }), receiver = {};
  assert.equal(localizedPictures(C.passiveCrossFixes(contacts, 5.9, policy, receiver)), 1);
  for (const at of [6.4, 6.9, 7.4]) appendTracks(contacts.slice(0, activeSources), [point], at, () => 0, .000001);
  const [prior] = C.passiveCrossFixes(contacts, 13.5, policy, receiver);
  assert.equal(prior.status, "localized");
  const restored = Codec.unpack(Codec.pack({ contacts }), v => ({ checkpoint: () => v })).contacts;
  const evidence = structuredClone(contacts.map(q => q._passiveRays));
  const warm = C.passiveCrossFixes(contacts, 13.95, policy, receiver);
  const cold = C.passiveCrossFixes(restored, 13.95, policy, {});
  const projection = groups => groups.map(({ fit, rays, status, sources }) => ({ fit, rays, status, sources }));
  assert.deepEqual(projection(cold), projection(warm), "a save must preserve assimilation watermarks after member expiry");
  assert.equal(warm.length, 1, "the established recursive prior survives until the scheduled revalidation");
  assert.equal(warm[0].status, activeSources === 1 ? "poor-geometry" : "localized");
  const [{ fit, rays }] = warm;
  assert.equal(fit.origins, activeSources, "formation geometry counts only sources with retained rays");
  assert.ok([fit.nearestRange, fit.extentSigma, fit.positionSigma, fit.velocitySigma,
    ...fit.covariance.flat()].every(Number.isFinite));
  assert.ok(rays.every(r => r.epoch >= 6.4), "expired measurements cannot freshen the fit");
  assert.equal(fit.epoch, prior.fit.epoch, "retiring a member adds no observation");
  assert.deepEqual(contacts.map(q => q._passiveRays), evidence);
  assert.equal(contacts.find(q => q._passiveSchedule)._passiveSchedule.next, 14);
  assert.deepEqual(projection(C.passiveCrossFixes(contacts, 13.96, policy, receiver)), projection(warm));
  const after = Codec.unpack(Codec.pack({ contacts }), v => ({ checkpoint: () => v })).contacts;
  assert.deepEqual(projection(C.passiveCrossFixes(after, 13.96, policy, {})), projection(warm));
  appendTracks([contacts[activeSources]], [point], 13.97, () => 0, .000001);
  appendTracks([after[activeSources]], [point], 13.97, () => 0, .000001);
  const updated = C.passiveCrossFixes(contacts, 13.97, policy, receiver);
  assert.deepEqual(projection(C.passiveCrossFixes(after, 13.97, policy, {})), projection(updated));
  assert.equal(updated[0].fit.origins, activeSources + 1);
  assert.equal(updated[0].fit.epoch, 13.97, "a returning source assimilates only its new report");
  const searched = C.passiveCrossFixes(contacts, 14, policy, receiver);
  assert.deepEqual(searched.map(g => [g.status, g.fit]), C.passiveCrossFixes(contacts, 14, policy).map(g => [g.status, g.fit]));
});

test("an empty grid picture retries only new rays and recovers within half a second across a save", () => {
  const fixture = recoveryScene(), { contacts, rival, band, append } = fixture, receiver = {};
  assert.equal(localizedPictures(C.passiveCrossFixes(contacts, 4, policy, receiver)), 1);
  append(6, 0);
  assert.equal(localizedPictures(C.passiveCrossFixes(contacts, 6, policy, receiver)), 0);
  const restored = Codec.unpack(Codec.pack({ contacts }), v => ({ checkpoint: () => v })).contacts;
  // Better spectral evidence alone is not a new measurement or a recovery trigger.
  rival._passiveRays.at(-1).spectrum = band(1);
  assert.equal(localizedPictures(C.passiveCrossFixes(contacts, 6.25, policy, receiver)), 0);
  assert.equal(localizedPictures(C.passiveCrossFixes(contacts, 6.25, policy)), 1);
  append(6.5, 1);
  const restoredRival = restored.find(q => q.id === rival.id);
  const late = { ...restoredRival._passiveRays[0], observationId: 9000, deliveredAt: 6.5, spectrum: band(1) };
  // A newly delivered old-epoch ray must count even if the latest measurement stays unchanged.
  restoredRival._passiveRays.splice(1, 0, late);
  restoredRival._passiveRays.at(-1).spectrum = band(1);
  const warm = C.passiveCrossFixes(contacts, 6.5, policy, receiver);
  const cold = C.passiveCrossFixes(restored, 6.5, policy, {});
  assert.equal(localizedPictures(warm), 1);
  assert.equal(localizedPictures(cold), 1);
  assert.deepEqual(warm.map(g => [g.status, g.fit]), C.passiveCrossFixes(contacts, 6.5, policy).map(g => [g.status, g.fit]));
  assert.equal(contacts.find(q => q._passiveSchedule)._passiveSchedule.next, 8, "recovery does not shift the grid");
});

test("partial membership loss waits for the grid while another picture remains localized in that layer", () => {
  const { contacts, append } = recoveryScene(true), receiver = {};
  assert.equal(localizedPictures(C.passiveCrossFixes(contacts, 4, policy, receiver)), 2);
  append(6, 0);
  assert.equal(localizedPictures(C.passiveCrossFixes(contacts, 6, policy, receiver)), 1);
  append(6.5, 1);
  assert.equal(localizedPictures(C.passiveCrossFixes(contacts, 6.5, policy, receiver)), 1);
  assert.equal(localizedPictures(C.passiveCrossFixes(contacts, 6.5, policy)), 2);
  assert.equal(localizedPictures(C.passiveCrossFixes(contacts, 8, policy, receiver)), 2);
});

test("an empty layer recovers even if the owner retains a picture in another layer", () => {
  const { contacts, others, append } = recoveryScene(true), receiver = {};
  others.forEach(q => { q.layer = 1; });
  assert.equal(localizedPictures(C.passiveCrossFixes(contacts, 4, policy, receiver)), 2);
  append(6, 0);
  assert.equal(localizedPictures(C.passiveCrossFixes(contacts, 6, policy, receiver)), 1);
  append(6.5, 1);
  assert.equal(localizedPictures(C.passiveCrossFixes(contacts, 6.5, policy, receiver)), 2);
});

test("the recovery cap survives another empty revalidation and a save in the same owner cycle", () => {
  const { contacts, append } = recoveryScene(), receiver = {};
  assert.equal(localizedPictures(C.passiveCrossFixes(contacts, 4, policy, receiver)), 1);
  append(6, 0);
  assert.equal(localizedPictures(C.passiveCrossFixes(contacts, 6, policy, receiver)), 0);
  append(6.5, 1);
  assert.equal(localizedPictures(C.passiveCrossFixes(contacts, 6.5, policy, receiver)), 1);
  append(7, 0);
  contacts[0].mergedFrom = ["retired-member"];
  assert.equal(localizedPictures(C.passiveCrossFixes(contacts, 7, policy, receiver)), 0);
  const restored = Codec.unpack(Codec.pack({ contacts }), v => ({ checkpoint: () => v })).contacts;
  for (const [rows, owner] of [[contacts, receiver], [restored, {}]]) {
    const rival = rows.find(q => q.id.endsWith(":rival"));
    appendTracks([rival], [{ ...target, vx: 0, vy: 0 }], 7.5, () => 0, .003);
    rival._passiveRays.at(-1).observationId += 1000;
    rival._passiveRays.at(-1).spectrum = { snr: [0, 100, 0, 0, 0, 0, 0, 0] };
    assert.equal(localizedPictures(C.passiveCrossFixes(rows, 7.5, policy, owner)), 0, "no second extra search this cycle");
    assert.equal(localizedPictures(C.passiveCrossFixes(rows, 7.5, policy)), 1);
    assert.equal(localizedPictures(C.passiveCrossFixes(rows, 8, policy, owner)), 1, "the scheduled grid still runs");
  }
});

test("the used recovery allowance survives a save with no eligible bearing nodes", () => {
  const { contacts, append } = recoveryScene(), receiver = {};
  C.passiveCrossFixes(contacts, 4, policy, receiver);
  append(6, 0);
  C.passiveCrossFixes(contacts, 6, policy, receiver);
  append(6.5, 1);
  assert.equal(localizedPictures(C.passiveCrossFixes(contacts, 6.5, policy, receiver)), 1);
  contacts.forEach(q => { q.kind = "track"; });
  contacts[0].mergedFrom = ["retired-member"];
  assert.equal(C.passiveCrossFixes(contacts, 6.75, policy, receiver).length, 0);
  const restored = Codec.unpack(Codec.pack({ contacts }), v => ({ checkpoint: () => v })).contacts;
  restored.forEach(q => { q.kind = "bearing"; });
  const cold = {};
  assert.equal(localizedPictures(C.passiveCrossFixes(restored, 6.8, policy, cold)), 1);
  restored.forEach(q => {
    appendTracks([q], [{ ...target, vx: 0, vy: 0 }], 7, () => 0, q.id.endsWith(":rival") ? .003 : .00001);
    const r = q._passiveRays.at(-1);
    if (q.id.endsWith(":rival")) r.observationId += 1000;
    r.spectrum = { snr: [100, 0, 0, 0, 0, 0, 0, 0] };
  });
  restored[0].mergedFrom.push("another-retired-member");
  assert.equal(localizedPictures(C.passiveCrossFixes(restored, 7, policy, cold)), 0);
  const rival = restored.find(q => q.id.endsWith(":rival"));
  appendTracks([rival], [{ ...target, vx: 0, vy: 0 }], 7.5, () => 0, .003);
  rival._passiveRays.at(-1).observationId += 1000;
  rival._passiveRays.at(-1).spectrum = { snr: [0, 100, 0, 0, 0, 0, 0, 0] };
  assert.equal(localizedPictures(C.passiveCrossFixes(restored, 7.5, policy, cold)), 0);
  assert.equal(localizedPictures(C.passiveCrossFixes(restored, 7.5, policy)), 1);
});
