"use strict";
require("../dev-flags.cjs").setDevFlags({ metrics: true });
const test = require("node:test"), assert = require("node:assert/strict");
const C = require("../combat-model.js"), S = require("../system-model.js"), B = require("../system-battle.js");
const G = require("../game-model.js"), P = require("../module-physics.js");

function world(distance = 10000, targetModules = { drive: 1, sensor: 1 }) {
  const w = S.create(1573, 12);
  for (const side of ["a", "b"]) {
    const plan = S.initialPlan(side, w.entryBearings[side], w.arrival);
    plan.ships = [plan.ships[0]]; plan.speed = 0;
    plan.ships[0].modules = side === "a" ? { drive: 1, laser: 1, warhead: 1 } : { ...targetModules };
    S.deploy(w, side, plan);
  }
  for (const ship of w.ships) {
    Object.assign(ship, { layer: 1, x: ship.side === "a" ? 0 : distance, y: 100, vx: 0, vy: 0, flight: { mode: "coast" } });
    Object.assign(ship.systems.sensor, { mode: "fixed", active: false, heading: Math.PI, width: .5 });
  }
  w.history = {}; w.moduleHistory = {};
  return w;
}
function exposure(w, times = [0, 30]) {
  for (const time of times) { w.time = time; S.remember(w); }
  w.pendingReports = []; S.sense(w);
  return w.pendingReports.filter(r => r.side === "b" && r.type === "contact");
}
function flash(w, at = 1) {
  const source = w.ships[0], warhead = source.inventory.find(m => m.type === "warhead");
  w.emissionEvents = [P.emission("warhead", source, at, [warhead.id])];
  source.alive = false;
  source.inventory.forEach(m => { m.hp = 0; });
  return w.emissionEvents[0];
}
function config() {
  const fleet = id => ({ id, name: id, budgetPoints: 6, reportLink: "em", units: [{
    id: `${id}-1`, modules: { drive: 1, sensor: 1, laser: 1 }, doctrine: "coast",
    offset: { x: 0, y: 0 }, approachAngle: 0, objective: true,
  }] });
  const c = C.createFairScenario(fleet("a"), fleet("b"), { duration: 8, attackBudgetPoints: 6 });
  Object.assign(c, { moduleGroups: true, mu: 0, centralRadius: 0, c: 100, signalScale: 2e6,
    hitThreshold: 0, bearingNoise: 0, delayNoise: 0, laserPower: 1 });
  c.bodies.forEach((body, i) => {
    P.allocate(body.modules);
    for (const m of body.modules) m.id = `${body.id}:${m.id}`;
    Object.assign(body, { x: 100 + i * 100, y: 100, vx: 0, vy: 0,
      orders: G.defaultOrders(), controller: { type: "coast", cadence: .05, parameters: {} } });
    Object.assign(body.orders.sensor, { mode: "fixed", active: body.team === "friendly", width: Math.PI * 2 });
    body.orders.shield.enabled = false;
    body.orders.laser.enabled = body.team === "friendly";
  });
  return c;
}
test("1.6s/.0625/phase0 laser openings are evaluated across a 600s off-lattice window", async () => {
  const c = config();
  c.duration = 16;
  for (const body of c.bodies) body.controller.cadence = 1;
  c.bodies[0].orders.laser.schedule = { period: 1.6, duty: .0625, phase: 0 };
  const runtime = { startTime: .024118329222, retainContacts: true, frameHistory: false, eventTypes: new Set(["fire"]) };
  const runner = C.createInteractiveRun(c, runtime);
  await runner.start();
  const shots = [];
  let result, restored;
  for (let i = 0; i < 5; i++) {
    result = await runner.advance({}, 120);
    if (restored) assert.deepEqual(await restored.advance({}, 120), result);
    shots.push(...result.events.filter(e => e.type === "fire"));
    if (i === 0) {
      restored = C.createInteractiveRun(c, { ...runtime, restoreCheckpoint: JSON.parse(JSON.stringify(runner.checkpoint())) });
      await restored.start();
    }
  }
  assert.ok(shots.length > 350, `Expected a shot at each supported opening after acquisition; got ${shots.length}.`);
  for (const shot of shots) {
    const cycle = Math.round(shot.time / 1.6);
    assert.ok(Math.abs(shot.time - cycle * 1.6) < 1e-8, `Off-opening shot at ${shot.time}`);
  }
  assert.ok(result.frame.bodies[0].fireControlCounters.targets.some(t => t.evaluated > 70));
  await runner.close(); await restored.close();
});
test("a laser becoming cadence-ready inside a narrow opening gets its remaining full-pulse opportunity", async () => {
  const c = config();
  c.bodies[0].orders.laser.schedule = { period: 1.6, duty: .0625, phase: 0 };
  c.bodies[0].modules.find(m => m.type === "laser").nextFire = 4.81;
  const runner = C.createInteractiveRun(c, { startTime: .024118329222, retainContacts: true });
  await runner.start();
  const result = await runner.advance({}, 8), first = result.events.find(e => e.type === "fire");
  assert.equal(first?.time, 4.81);
  await runner.close();
});
test("actual laser discharges, not enabled/withheld/no-energy orders, add a modest finite passive signal", () => {
  const c = config(), quiet = S.clone(c);
  quiet.bodies[0].orders.laser.enabled = false;
  const firing = C.runScenario(c), coast = C.runScenario(quiet);
  const events = firing.frames.at(-1).emissionEvents;
  assert.ok(firing.summary.shots > 0);
  assert.equal(events.length, firing.summary.shots);
  assert.ok(events.every(e => e.kind === "laser" && e.strength === .15 && Math.abs(e.end - e.time - 1) < 1e-12));
  assert.equal(coast.frames.at(-1).emissionEvents.length, 0);
  const own = c.bodies.find(b => b.team === "enemy").id;
  assert.ok(firing.observations.some(o => o.observerId === own && o.channel === "flash"));
  assert.ok(!coast.observations.some(o => o.observerId === own && o.channel === "flash"));
  for (const override of [{ laserPower: 0 }, { pulseDuration: 0 }, { hitThreshold: 1, assumedTargetRadius: .00001 }]) {
    const withheld = S.clone(c); Object.assign(withheld, override);
    const result = C.runScenario(withheld);
    assert.equal(result.summary.shots, 0);
    assert.equal(result.frames.at(-1).emissionEvents.length, 0);
  }
});
test("direct pulse energy reaches own hardware even with no working sensor, with only a noisy arrival bearing", async t => {
  const c = config(), target = c.bodies.find(b => b.team === "enemy");
  target.modules.find(m => m.type === "sensor").hp = 0;
  target.hullMass = P.structureMass(target.modules); target.radius = P.radius(target.modules); target.signature = P.signature(target.modules);
  const fs = require("node:fs/promises"), path = require("node:path");
  const { createTruthLedger } = require("../truth-ledger-store.cjs"), { query } = require("../truth-ledger.cjs");
  await fs.mkdir(".test-work", { recursive: true });
  const dir = await fs.mkdtemp(path.resolve(".test-work/truth-incidence-"));
  const store = createTruthLedger({ logDir: dir, config: true }), sink = store.open({ matchId: "incidence" });
  t.after(async () => { await store.close(); await fs.rm(dir, { recursive: true, force: true }); });
  const control = C.runScenario(c), result = C.runScenario(c, { onTruthEvent(type, at, details, bodies) {
    sink.combat(at, type, details, bodies);
  } }), received = result.events.filter(e => e.type === "light-received");
  assert.deepEqual(result, control);
  await store.flush();
  const ledger = path.join(dir, "truth", "incidence");
  assert.equal((await query(ledger, "shots")).total, result.events.filter(e => e.type === "fire").length);
  const hits = await query(ledger, "timeline", { kind: "hit", limit: 10000 });
  assert.equal(hits.total, result.events.filter(e => e.type === "hit").length);
  assert.ok(hits.rows.every(hit => received.some(r => r.time === hit.time && r.bodyId === hit.bodyId)));
  assert.ok(received.some(e => e.bodyId === target.id));
  assert.ok(Math.abs(received.reduce((n, e) => n + e.energy, 0) - result.summary.beamEnergyCaptured) < 1e-8);
  assert.ok(received.every(e => e.energy > 0 && e.phenomenon === "directed-energy"));
  assert.ok(received.every(e => e.time > result.events.find(e => e.type === "fire").time));
  // Without a working sensor the only delivered observations are the received beams themselves.
  const beams = result.observations.filter(o => o.observerId === target.id);
  assert.ok(beams.length && beams.every(o => o.channel === "incident-beam" && o.kind === "bearing"));
  for (const e of received) for (const field of ["actorId", "sourceId", "pulseId", "bearing", "heading", "x", "y", "range", "originX", "originY"])
    assert.equal(e[field], undefined, field);
  // The arrival direction points from the struck hull back toward the emitter, within its stated noise.
  const shooter = c.bodies.find(b => b.team !== "enemy"), wrap = a => Math.atan2(Math.sin(a), Math.cos(a));
  const own = received.filter(e => e.bodyId === target.id);
  for (const e of own) {
    const fire = result.events.filter(f => f.type === "fire" && f.actorId === shooter.id && f.time <= e.time).at(-1);
    const frame = result.frames.reduce((best, f) => Math.abs(f.time - e.time) < Math.abs(best.time - e.time) ? f : best);
    const struck = frame.bodies.find(b => b.id === target.id);
    const toward = Math.atan2(fire.originY - struck.y, fire.originX - struck.x);
    assert.ok(e.incidenceBearingSigma > 0 && e.incidenceBearingSigma < .1);
    assert.ok(Math.abs(wrap(e.incidenceBearing - toward)) < 6 * e.incidenceBearingSigma + .05,
      `${e.incidenceBearing} vs ${toward}`);
  }
  const c2 = config(), target2 = c2.bodies.find(b => b.team === "enemy");
  target2.modules.find(m => m.type === "sensor").hp = 0;
  target2.hullMass = P.structureMass(target2.modules); target2.radius = P.radius(target2.modules); target2.signature = P.signature(target2.modules);
  assert.deepEqual(C.runScenario(c2).events.filter(e => e.type === "light-received" && e.bodyId === target.id)
    .map(e => e.incidenceBearing), own.map(e => e.incidenceBearing), "deterministic per seed and pulse");
  assert.ok(new Set(own.map(e => e.incidenceBearing)).size > 1 || own.length === 1, "noise is per pulse, not one shared offset");
});
test("received beam incidence is an ordinary bearing-only observation that creates or refines a receiver contact", () => {
  const wrap = a => Math.atan2(Math.sin(a), Math.cos(a));
  const run = passive => {
    const c = config(), target = c.bodies.find(b => b.team === "enemy");
    Object.assign(target.orders.sensor, { active: false, mode: passive ? "fixed" : "off", heading: Math.PI, width: Math.PI * 2 });
    if (!passive) {
      target.modules.find(m => m.type === "sensor").hp = 0;
      target.hullMass = P.structureMass(target.modules); target.radius = P.radius(target.modules); target.signature = P.signature(target.modules);
    }
    return { c, target, result: C.runScenario(c) };
  };
  const { c, target, result } = run(false), shooter = c.bodies.find(b => b.team !== "enemy");
  const light = result.events.filter(e => e.type === "light-received" && e.bodyId === target.id);
  const beams = result.observations.filter(o => o.receiverId === target.id && o.channel === "incident-beam");
  assert.ok(light.length && beams.length === light.length, `${beams.length} beam observations for ${light.length} receipts`);
  for (const o of beams) {
    const receipt = light.find(e => e.time === o.epoch);
    assert.ok(receipt);
    assert.equal(o.bearing, receipt.incidenceBearing, "the fused bearing is the delivered receipt's incidence");
    assert.equal(o.bearingSigma, receipt.incidenceBearingSigma);
    assert.equal(o.kind, "bearing");
    assert.ok(o.deliveredAt > o.receivedAt && o.receivedAt === o.epoch && o.exposureAt === o.epoch);
    for (const field of ["x", "y", "incomingRange", "positionCovariance", "codedDelay", "actorId", "pulseId", "emitterId", "measuredSNR"])
      assert.equal(o[field], undefined, field);
    assert.ok(![shooter.id, ...shooter.modules.map(m => m.id)].some(id => JSON.stringify(o).includes(`"${id}"`)), "no emitter identity");
  }
  const contacts = result.frames.at(-1).contacts.filter(q => q.observerId === target.id && q.kind === "bearing");
  assert.equal(contacts.length, 1, JSON.stringify(contacts));
  const [beam] = contacts, frame = result.frames.at(-1), struck = frame.bodies.find(b => b.id === target.id);
  const truth = frame.bodies.find(b => b.id === shooter.id);
  assert.equal(beam.channel, "incident-beam");
  assert.equal(beam.observations, beams.length, "successive pulses refine one bearing contact");
  assert.equal(beam.x, null); assert.equal(beam.y, null);
  assert.ok(Math.abs(wrap(beam.bearing - Math.atan2(truth.y - struck.y, truth.x - struck.x))) < 0.15);
  assert.doesNotMatch(JSON.stringify(beam), /incomingRange|emitterId|pulseId/);

  // With a passive sensor already holding the emitter's bearing, the beam joins that delivered contact.
  const passive = run(true), held = passive.result.frames.at(-1).contacts.filter(q => q.observerId === passive.target.id && q.kind === "bearing");
  const joined = passive.result.observations.filter(o => o.receiverId === passive.target.id && o.channel === "incident-beam");
  assert.ok(joined.length);
  assert.ok(passive.result.observations.some(o => o.receiverId === passive.target.id && o.channel === "scout" &&
    o.epoch < joined[0].epoch), "a passive bearing precedes the first hit");
  assert.ok(held.some(q => q.channel === "scout"));
  // Observation IDs are scoped to the receiver's side, so match the cue's receiver too.
  const cues = passive.result.events.filter(e => e.type === "cue" && e.actorId === passive.target.id &&
    joined.some(o => o.observationId === e.observationId));
  assert.ok(cues.length && cues.every(e => held.some(q => q.id === e.contactId)), "beam observations update a delivered bearing without adding range");
  assert.match(cues[0].reason, /unauthenticated, no range or emitter identity/);
});
test("shield absorption retains a hardware light receipt before deflection", () => {
  const result = C.runScenario(C.createScenario("shield-saturation"));
  const shields = result.events.filter(e => e.type === "shield" && e.energy > 0);
  assert.ok(shields.length);
  for (const shield of shields) {
    const light = result.events.find(e => e.type === "light-received" && e.bodyId === shield.bodyId && e.time === shield.time);
    assert.ok(light);
    assert.ok(light.energy >= shield.energy);
    assert.equal(light.actorId, undefined);
  }
});
test("SYSTEM shooter feedback cannot count another hull's actual shield interceptions", async () => {
  const w = world(200, { drive: 1, shield: 1 }), [shooter, target] = w.ships;
  const contact = { id: "local-target", ownerId: shooter.id, kind: "track", layer: 1,
    x: target.x, y: target.y, vx: 0, vy: 0, epoch: 0, measurementEpoch: 0, deliveredAt: 0,
    positionSigma: .001, velocitySigma: .001, observations: 4 };
  w.intel.a.contacts = [contact];
  require("../fleet-intelligence.js").receive(w, shooter, { id: "own-target", kind: "contact", originId: shooter.id,
    sentAt: 0, observedAt: 0, data: contact }, { at: 0 });
  S.applyCommands(w, "a", { groups: [{ shipIds: [shooter.id], systems: { laser: {
    enabled: true, mode: "track", targetId: "local-target", width: Math.PI * 2 } } }] }, { assess: false });
  S.applyCommands(w, "b", { groups: [{ shipIds: [target.id], systems: {
    shield: { enabled: true, mode: "fixed", heading: Math.PI, width: 2.2 },
    sensor: { mode: "off", active: false } } }] }, { assess: false });
  S.remember(w);
  await B.enter(w, S, [[shooter.id, target.id]]);
  await S.advance(w, 60);
  assert.ok(S.observe(w, "b").turnReport.counts["combat-shield"] > 0);
  const own = S.observe(w, "a"), Play = require("../play-state.js"), view = Play.commander(own);
  assert.ok(!own.events.some(e => e.type === "combat-shield" && e.shipId === target.id));
  const fired = Play.fireControl(view, view.own.find(s => s.id === shooter.id), true).targets.filter(t => t.pulsesEmitted > 0);
  assert.ok(fired.length);
  assert.ok(fired.every(t => t.effects.shieldInterceptionTransients === null && t.effects.hullDamageEvidence === null &&
    t.effects.latestShield === null), "a blind shooter gains no shield signature, bank state or interception count from the actual hit");
});
test(`ordinary: own intercepted-light and destroyed-module receipts survive SYSTEM publication privately`, async () => {
  const w = world(200), [shooter, target] = w.ships;
  target.inventory[0].hp = 1;
  w.intel.a.contacts = [{ id: "local-target", ownerId: shooter.id, kind: "track", layer: 1,
    x: target.x, y: target.y, vx: 0, vy: 0, epoch: 0, measurementEpoch: 0, deliveredAt: 0,
    positionSigma: .001, velocitySigma: .001, observations: 4 }];
  require("../fleet-intelligence.js").receive(w, shooter, { id: "own-target", kind: "contact", originId: shooter.id,
    sentAt: 0, observedAt: 0, data: w.intel.a.contacts[0] }, { at: 0 });
  S.applyCommands(w, "a", { groups: [{ shipIds: [shooter.id], systems: { laser: {
    enabled: true, mode: "track", targetId: "local-target", width: Math.PI * 2 } } }] }, { assess: false });
  S.applyCommands(w, "b", { groups: [{ shipIds: [target.id], systems: { sensor: { mode: "off", active: false } } }] }, { assess: false });
  S.remember(w);
  await B.enter(w, S, [[shooter.id, target.id]]);
  try {
    await S.advance(w, 60);
    const own = S.observe(w, "b"), enemy = S.observe(w, "a");
    const received = own.events.filter(e => e.type === "combat-light-received");
    assert.ok(received.length, JSON.stringify(w.events.slice(-8)));
    assert.ok(received.every(e => e.shipId === target.id && e.at > 0 && e.energy > 0));
    assert.equal(own.turnReport.counts["combat-light-received"], received.length);
    assert.equal(own.turnReport.lightReceiptCoverage, "hardware-interception-v1");
    assert.ok(!enemy.events.some(e => e.type === "combat-light-received" && e.shipId === target.id));
    const destroyed = own.events.filter(e => e.type === "combat-module-destroyed");
    assert.ok(destroyed.length);
    const Play = require("../play-state.js"), view = Play.commander(enemy);
    const fire = Play.fireControl(view, view.own.find(s => s.id === shooter.id), true);
    assert.ok(fire.targets.some(t => t.pulsesEmitted > 0));
    for (const row of fire.targets.filter(t => t.pulsesEmitted > 0)) {
      assert.equal(row.effects.shieldInterceptionTransients, null);
      assert.equal(row.effects.hullDamageEvidence, null,
        "actual target damage and destruction receipts never become outgoing hit confirmation");
    }
    assert.ok(!JSON.stringify(fire).includes(target.id), "only the shooter's delivered local target address is exposed");
    assert.ok(destroyed.every(e => target.inventory.some(m => m.id === e.moduleId && m.type === e.moduleType)));
    assert.ok(own.events.filter(e => e.type === "combat-damage").every(e => e.energy > 0));
    assert.doesNotMatch(JSON.stringify([...received, ...destroyed]), /"(actorId|pulseId|sourceId|bearing|originX|originY|range)":/);
    // Delivered arrival direction points back toward the shooter (shooter at -x of the target here).
    assert.ok(received.every(e => Number.isFinite(e.incidenceBearing) && e.incidenceBearingSigma > 0), JSON.stringify(received[0]));
    assert.ok(received.every(e => Math.abs(Math.atan2(Math.sin(e.incidenceBearing - Math.PI), Math.cos(e.incidenceBearing - Math.PI))) < .3));
    assert.match(received[0].basis, /unauthenticated: no range, emitter identity or affiliation/);
  } finally { B.discard(w); }
});
test(`ordinary: a struck hull fuses the received beam as its own private bearing-only contact`, async () => {
  const w = world(200, { drive: 6, sensor: 1 }), [shooter, target] = w.ships;
  w.intel.a.contacts = [{ id: "local-target", ownerId: shooter.id, kind: "track", layer: 1,
    x: target.x, y: target.y, vx: 0, vy: 0, epoch: 0, measurementEpoch: 0, deliveredAt: 0,
    positionSigma: .001, velocitySigma: .001, observations: 4 }];
  require("../fleet-intelligence.js").receive(w, shooter, { id: "own-target", kind: "contact", originId: shooter.id,
    sentAt: 0, observedAt: 0, data: w.intel.a.contacts[0] }, { at: 0 });
  S.applyCommands(w, "a", { groups: [{ shipIds: [shooter.id], systems: { laser: {
    enabled: true, mode: "track", targetId: "local-target", width: Math.PI * 2 } } }] }, { assess: false });
  S.applyCommands(w, "b", { groups: [{ shipIds: [target.id], systems: { sensor: { mode: "off", active: false } } }] }, { assess: false });
  S.remember(w);
  await B.enter(w, S, [[shooter.id, target.id]]);
  try {
    const beams = () => S.observe(w, "b").contacts.filter(q => q.channel === "incident-beam");
    for (let i = 0; i < 20 && !beams().length && w.phase !== "complete"; i++) await S.advance(w, 60);
    const beam = beams();
    assert.equal(beam.length, 1, JSON.stringify(S.observe(w, "b").contacts));
    assert.equal(beam[0].ownerId, target.id); assert.equal(beam[0].kind, "bearing");
    assert.ok(Math.abs(Math.atan2(Math.sin(beam[0].bearing - Math.PI), Math.cos(beam[0].bearing - Math.PI))) < .3);
    assert.ok(!Number.isFinite(beam[0].x) && !Number.isFinite(beam[0].y) && beam[0].incomingRange === undefined);
    assert.ok(!JSON.stringify(beam).includes(shooter.id), "no emitter identity");
    assert.ok(!S.observe(w, "a").contacts.some(q => q.channel === "incident-beam"));
    // The struck hull's captain sees the same receiver-local contact and its own beam receipts.
    const captain = require("../captain-model.js").observation(w, S, target, null);
    const local = captain.contacts.filter(q => q.channel === "incident-beam");
    assert.equal(local.length, 1, JSON.stringify(captain.contacts));
    assert.equal(local[0].bearing, beam[0].bearing);
    assert.ok(captain.own.incomingBeams?.receipts >= 1);
    assert.doesNotMatch(JSON.stringify([local, captain.own.incomingBeams]), /incomingRange|"actorId"|"pulseId"|emitter[A-Z]/);
    assert.ok(!JSON.stringify([local, captain.own.incomingBeams]).includes(shooter.id));
  } finally { B.discard(w); }
});
test("a real discharge creates a finite flash separate from the steady cold return", () => {
  const quiet = world(1000), firing = world(1000), weaker = world(1000);
  for (const w of [quiet, firing, weaker]) w.ships[1].systems.sensor.width = Math.PI * 2;
  const shot = C.runScenario(config()).frames.at(-1).emissionEvents.find(e => e.kind === "laser");
  assert.ok(shot);
  firing.emissionEvents = [{ ...shot, ...P.emission("laser", firing.ships[0], shot.time,
    [firing.ships[0].inventory.find(m => m.type === "laser").id]) }];
  weaker.emissionEvents = [{ ...firing.emissionEvents[0], strength: firing.emissionEvents[0].strength / 2 }];
  const reports = exposure(firing);
  const withFlash = reports.find(r => r.data.channel === "flash");
  assert.ok(withFlash, "the transient is a separate bearing");
  assert.ok(!exposure(quiet).some(r => r.data.channel === "flash"));
  const dimmed = exposure(weaker).find(r => r.data.channel === "flash");
  assert.ok(dimmed);
  assert.equal(dimmed.data.exposureAt, withFlash.data.exposureAt);
  assert.ok(withFlash.data.measuredPower > dimmed.data.measuredPower,
    "the stronger transient raises the pooled power at the same aperture and epoch");
});
test("a dead warhead's one-second flash arrives causally and is retained through a 30-second strategic exposure", () => {
  const w = world(), event = flash(w);
  assert.equal(event.strength, 60);
  assert.equal(exposure(w, [0, 1]).length, 0);
  const reports = exposure(w, [2, 30]);
  assert.equal(reports.length, 1);
  const report = reports[0];
  assert.ok(Math.abs(report.data.exposureAt - (1.5 + 10000 / S.RULES.lightSpeed)) < 1e-7);
  assert.ok(Math.abs(report.data.receivedAt - (2 + 10000 / S.RULES.lightSpeed)) < 1e-7);
  assert.equal(report.data.kind, "bearing");
  assert.equal(report.availableAt, report.data.receivedAt + S.SENSOR.processingLatency);
  assert.ok(report.availableAt > report.data.receivedAt);
  assert.ok(!JSON.stringify(report).includes(w.ships[0].id));
  for (const key of ["moduleIds", "affectedBodyIds", "hp", "targetId", "emitterId", "kindOfEvent"])
    assert.ok(!(key in report.data));
  assert.equal(exposure(w, [31, 60]).length, 0);
});
test("finite flash respects historical cone, layer, threshold, duty and body occlusion", () => {
  for (const kind of ["cone", "layer", "faint", "duty", "occluded"]) {
    const w = world(); flash(w);
    const receiver = w.ships[1];
    if (kind === "cone") receiver.systems.sensor.heading = 0;
    if (kind === "layer") receiver.layer = 2;
    if (kind === "faint") w.emissionEvents[0].strength = 1e-9;
    if (kind === "duty") receiver.systems.sensor.schedule = { period: 10, duty: .05, phase: 0 };
    if (kind === "occluded") {
      w.ships.forEach(s => s.layer = 0); w.emissionEvents[0].layer = 0;
      w.bodies = [{ id: "blocker", kind: "star", radius: 200, orbitRadius: 0, mu: 0 }];
      w.relics = [];
      w.ships[0].x = -5000; w.ships[1].x = 5000;
      w.emissionEvents[0].x = -5000; w.emissionEvents[0].y = 0;
      w.ships.forEach(s => s.y = 0);
    }
    assert.equal(exposure(w).length, 0, kind);
  }
});
test("partial scheduled exposure integrates real overlap even when the transient midpoint is off", () => {
  const full = world(), partial = world(), missed = world();
  flash(full); flash(partial); flash(missed);
  partial.ships[1].systems.sensor.schedule = { period: 10, duty: .025, phase: 1 };
  missed.ships[1].systems.sensor.schedule = { period: 10, duty: .025, phase: 4 };
  const baseline = exposure(full), observed = exposure(partial);
  assert.equal(baseline.length, 1); assert.equal(observed.length, 1);
  const overlap = 1.25 - (1 + 10000 / S.RULES.lightSpeed);
  const ratio = observed[0].data.measuredPower / baseline[0].data.measuredPower;
  assert.ok(Math.abs(10 * Math.log10(ratio / overlap)) < 3, "integrated power follows the illuminated fraction");
  assert.ok(observed[0].data.receivedAt <= 1.25 + 1e-8);
  assert.equal(exposure(missed).length, 0);
});
test("coincident flashes pool before association without disclosing event count or inventory", () => {
  const one = world(), two = world(); flash(one); flash(two);
  one.emissionEvents[0].strength *= 2;
  two.emissionEvents.push({ ...two.emissionEvents[0], id: "private-second-module-event", moduleIds: ["private-module"] });
  assert.equal(P.emission("warhead", one.ships[0], 1, ["w1", "w2"]).strength,
    two.emissionEvents.reduce((n, e) => n + e.strength, 0), "coincident live hardware has the same total flash whether grouped or split");
  const a = exposure(one), b = exposure(two);
  assert.equal(a.length, 1); assert.equal(b.length, 1);
  assert.equal(a[0].data.measuredPower, b[0].data.measuredPower);
  assert.equal(a[0].data.measuredSNR, b[0].data.measuredSNR);
  assert.ok(!JSON.stringify(b).includes("private"));
});
test("past light stays at its emission layer and pose despite source reparenting and translation", () => {
  const w = world(1000), source = w.ships[0], module = source.inventory.find(m => m.type === "laser");
  w.emissionEvents = [P.emission("laser", source, 1, [module.id])];
  const before = S.clone(w.emissionEvents);
  S.applyCommands(w, "a", { reconfigure: [{ kind: "separate", shipId: source.id, moduleIds: [module.id], childId: "a-split" }] });
  const child = w.ships.find(s => s.id === "a-split"); child.layer = 2; child.x = 1e6;
  assert.deepEqual(w.emissionEvents, before);
  const reports = exposure(w).filter(r => r.data.receivedAt < w.time);
  assert.equal(reports.length, 1);
  assert.ok(reports[0].data.measuredPower >= P.EMISSIONS.laserStrength / 1000 ** 2);
});
test("retention keeps distant pending photons and eventually expires the finite source", () => {
  const event = P.emission("warhead", { x: 0, y: 0, vx: 0, vy: 0 }, 0, ["warhead"]);
  assert.equal(P.retainEmissions([event], [{ x: 100000, y: 0 }], 500, 100).length, 1);
  assert.equal(P.retainEmissions([event], [{ x: 100000, y: 0 }], 1005, 100).length, 0);
  assert.equal(C.retardedSample(P.emissionHistory(event), { x: 100000, y: 0 }, 1000.5, 100).signature, 60);
  assert.equal(C.retardedSample(P.emissionHistory(event), { x: 100000, y: 0 }, 1002, 100), null);
});
test("aged SYSTEM own trails drop old poses without changing scheduled flash readouts", () => {
  const w = world(1000), receiver = w.ships[1];
  for (const ship of w.ships) { ship.layer = 2; ship.x += 15000000; }
  const untrimmed = structuredClone(w);
  for (const copy of [w, untrimmed]) {
    copy.ships[1].systems.sensor.schedule = { period: 10, duty: .05, phase: 1 };
    for (let time = 0; time <= 1200; time += 5) {
      copy.time = time;
      if (time === 10) delete copy.ships[1].systems.sensor.schedule;
      S.remember(copy);
      if (copy === w && time % 200 === 0) S.trimSystemHistories(copy);
    }
  }
  assert.ok(w.history[receiver.id].length <= 38, "Only the 180 s trail and its predecessor need geometry.");
  assert.deepEqual(S.observe(w, "b").own[0].trail, S.observe(untrimmed, "b").own[0].trail);
  for (const copy of [w, untrimmed]) {
    flash(copy, 1201);
    copy.ships[1].vx = 40;
    copy.ships[1].x += 200;
    copy.time = 1205;
    S.remember(copy);
    copy.pendingReports = [];
    S.sense(copy);
  }
  assert.ok(untrimmed.pendingReports.some(r => r.side === "b" && r.type === "contact"));
  assert.deepEqual(w.pendingReports, untrimmed.pendingReports);
});
test("SYSTEM trim preserves the oldest unprocessed flash window and delayed source light", () => {
  const w = world(1000), [source, receiver] = w.ships;
  for (const ship of w.ships) { ship.layer = 2; ship.x += 15000000; }
  const drive = source.inventory.find(m => m.type === "drive");
  for (let time = 0; time <= 400; time += 5) {
    w.time = time;
    if (time === 15) flash(w, 16);
    S.remember(w);
  }
  const distant = { x: source.x + 390 * S.RULES.lightSpeed, y: source.y, layer: 2 };
  const untrimmed = structuredClone(w);
  S.trimSystemHistories(w);
  assert.ok(w.history[receiver.id][0].time > 0, "Earlier receiver poses cannot overlap any flash.");
  const sample = C.retardedSample(w.moduleHistory[drive.id], distant, w.time, S.RULES.lightSpeed);
  assert.ok(sample.alive && Math.abs(sample.epoch - 10) < 1e-6);
  for (const copy of [w, untrimmed]) {
    copy.pendingReports = [];
    S.sense(copy);
  }
  assert.ok(untrimmed.pendingReports.some(r => r.side === "b" && r.type === "contact" && r.data.receivedAt < 18));
  assert.deepEqual(w.pendingReports, untrimmed.pendingReports);
});
test("a real swept detonation emits at its actual pose after death, and source replay reproduces the delayed evidence exactly", () => {
  const fleet = (id, units, budgetPoints) => ({ id, name: id, units: units.map(([name, modules], i) => ({
    id: name, modules, doctrine: "coast", offset: { x: 0, y: i * 20 }, approachAngle: 0, objective: i === 0,
  })), budgetPoints, reportLink: "em" });
  const c = C.createFairScenario(fleet("a", [["target", { drive: 1 }], ["receiver", { sensor: 1 }]], 3),
    fleet("b", [["bomb", { drive: 1, warhead: 1 }]], 2), { duration: 14, attackBudgetPoints: 2 });
  Object.assign(c, { moduleGroups: true, mu: 0, centralRadius: 0, c: 100, signalScale: 20000, sampleInterval: .5, blastRadius: 3 });
  for (const body of c.bodies) {
    P.allocate(body.modules);
    for (const m of body.modules) m.id = `${body.id}:${m.id}`;
    Object.assign(body, { x: body.id.endsWith("receiver") ? 1100 : body.team === "enemy" ? 100 : 101,
      y: 100, vx: 0, vy: 0, orders: G.defaultOrders(), controller: { type: "coast", cadence: .05, parameters: {} } });
    Object.assign(body.orders.sensor, { mode: "fixed", active: false, width: Math.PI * 2 });
    body.orders.laser.enabled = false;
    if (body.team === "enemy") {
      body.x = 96; body.vx = 10;
    }
  }
  const run = config => C.runScenario(config, {
    guidanceController: ({ own }) => ({ fx: 0, fy: 0, ...(own.warhead && {
      arming: { shipId: own.id, mode: "immediate", startedAt: -.5, armedAt: 0 },
    }) }),
  });
  const result = run(c), blast = result.events.find(e => e.type === "blast");
  assert.ok(blast); assert.equal(result.summary.detonations, 1);
  const event = result.frames.at(-1).emissionEvents.find(e => e.kind === "warhead");
  assert.equal(event.time, blast.time); assert.equal(event.x, blast.x); assert.equal(event.y, blast.y);
  assert.equal(result.frames.at(-1).bodies.find(b => b.team === "enemy").alive, false);
  const reports = result.observations.filter(o => o.observerId.endsWith("receiver"));
  assert.ok(reports.length > 0);
  assert.ok(reports.every(o => o.receivedAt >= blast.time + 10 && o.receivedAt <= blast.time + 11));
  assert.ok(reports.every(o => o.deliveredAt >= o.receivedAt + c.processingLatency - 1e-8));
  assert.ok(!JSON.stringify(reports).includes("bomb"));
  assert.deepEqual(run(S.clone(c)), result);
  const legacy = S.clone(c); legacy.moduleGroups = false;
  const legacyReports = run(legacy).observations.filter(o => o.observerId.endsWith("receiver"));
  assert.ok(legacyReports.length > 0);
  assert.ok(legacyReports.every(o => o.receivedAt >= blast.time + 10));
  assert.ok(!JSON.stringify(legacyReports).includes("bomb"));
  const inert = S.clone(c);
  const damaged = inert.bodies.find(b => b.team === "enemy");
  damaged.modules.find(m => m.type === "warhead").hp = 0;
  damaged.hullMass = P.structureMass(damaged.modules);
  damaged.radius = P.radius(damaged.modules);
  damaged.signature = P.signature(damaged.modules);
  const quiet = run(inert);
  assert.equal(quiet.summary.detonations, 0);
  assert.equal(quiet.frames.at(-1).emissionEvents.length, 0);
});
test("tactical handoff preserves pending finite light and exact source reconstruction without replaying old exposures", async () => {
  const w = world(); flash(w, 10);
  w.time = 10; S.remember(w);
  // Keep a live engagement source; the pending dead-source flash is independent.
  w.ships[0].alive = true; w.ships[0].inventory.forEach(m => m.hp = m.maxHp);
  await B.enter(w, S, [[w.ships[0].id, w.ships[1].id]]);
  const initial = S.clone(w);
  const live = await B.advance(w, S, .5);
  assert.ok(live);
  assert.ok(w.emissionEvents.some(e => e.kind === "warhead" && e.time === 10));
  const restored = S.clone(initial);
  await B.advance(restored, S, .5);
  assert.deepEqual(restored.emissionEvents, w.emissionEvents);
  assert.deepEqual(restored.tacticalFrame, w.tacticalFrame);
  while (restored.time < 11.5 - 1e-8) {
    const before = restored.time;
    await B.advance(restored, S, 11.5 - restored.time);
    assert.ok(restored.time > before, "advance each accepted interrupt boundary without skipping it");
  }
  restored.mode = "strategic";
  assert.equal(exposure(restored, [12, 30]).length, 0, "light already consumed at tactical exposures is not measured again");
  w.mode = "strategic";
  const reports = exposure(w, [11, 30]);
  assert.equal(reports.length, 1, "midpoint arrival after the accepted tactical boundary remains pending");
  assert.equal(exposure(w, [31, 32]).length, 0, "an old event cannot become fresh corroboration");
});
