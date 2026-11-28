"use strict";
const test = require("node:test"), assert = require("node:assert/strict");
const S = require("../system-model.js"), B = require("../system-battle.js"), C = require("../combat-model.js");
const Play = require("../play-state.js");
const L = require("../spectral-law.js"), Rules = require("../ordinary-rules.js");
const old = Rules.forVersion(20).spectralLaw, law = Rules.forVersion(21).spectralLaw;
const wide = 2 * Math.PI, focus = Math.PI / 4, cue = .7, p = S.SENSOR;
const close = (value, expected, tolerance = 1e-10) => assert.ok(Math.abs(value - expected) <= tolerance, `${value} vs ${expected}`);
const knifeFit = { drive: 3, sensor: 1, deceiver: 1, warhead: 2 };
const cloak = { mode: "fixed", heading: Math.PI, width: focus, effect: "conceal", allocation: "cloak-vessel", signalTargetId: "self" };
const bandList = L.BANDS.slice(0, 7);
function knifeSignals(width, allocation = "cloak-vessel") {
  const task = { ...cloak, allocation, width, count: 1 };
  const tally = new Float64Array(8), rows = [];
  for (const [kind, count] of Object.entries(knifeFit)) {
    const band = L.bandOf(kind), signature = .05 + (kind === "deceiver" ? .3 : 0);
    tally[band] = count * signature;
    for (let n = 0; n < count; n++) rows.push({ groupId: "knife", side: "b", x: 1, y: 0, alive: true,
      signature, band, crossSection: L.moduleCrossSection(1), effects: kind === "deceiver" ? [task] : [] });
  }
  L.allocateGroups(L.workspace(), tally, [], [task], "knife", 10, law);
  return rows;
}
const receiver = { id: "picket", side: "a", x: 0, y: 0 };
function passive(rows, width, n, jam) {
  const aperture = { heading: 0, width }, field = S.spectralField(receiver, aperture, rows, law);
  const rays = rows.map(r => S.spectralRay(r, 0, 1, field, aperture));
  const [ret] = S.Physical.resolveReturns(rays, 3 * p.bearingNoise, Infinity, { linkage: "single" });
  const r = Math.sqrt(ret.power * p.signalScale * L.gain(width) * n / (p.minSNR * (1 + jam)));
  assert.ok(C.sensorResponse({ range: r * .99999, strength: ret.power, count: n, jam, width }, p));
  assert.ok(!C.sensorResponse({ range: r * 1.00001, strength: ret.power, count: n, jam, width }, p));
  return r;
}
function active(width, n, jam) {
  const crossSection = L.hullCrossSection(knifeSignals(focus).map(s => ({ hp: 1 })), law);
  const r = L.activeRange({ crossSection, txWidth: width, transmitters: n, count: n, duty: p.targeterDuty,
    signalScale: p.signalScale, minSNR: p.minSNR, jam }, law);
  for (const f of [.99999, 1.00001]) assert.equal(!!C.sensorResponse({ range: 1, count: n, width,
    duty: p.targeterDuty, jam, active: true, strength: L.echo(crossSection, n * L.illumination(width, r * f, law), r * f, law) }, p), f < 1);
  return r;
}
const noise = (n, range, rxWidth = wide, inWindow = true, jammerWidth = focus, selected = law) =>
  L.jamNoise(L.jamAt(n, range, { jammerWidth, rxWidth, inWindow }), selected);

test("v21 reproduces the isolated §1 range envelopes with production admission and aperture loads", () => {
  for (const [width, broad, narrow] of [[wide, 1435, 8241], [1.6, 766, 5423], [focus, 542, 4063]]) {
    close(passive(knifeSignals(width), wide, 1, 0), broad, 1);
    close(passive(knifeSignals(width), cue, 1, 0), narrow, 1);
  }
  const focused = [
    [1, 6000, 302, 444, 1257, 809], [2, 6000, 233, 390, 1102, 685],
    [1, 2000, 118, 278, 786, 508], [2, 2000, 85, 235, 665, 508],
    [1, 1000, 60, 198, 561, 508], [2, 1000, 49, 179, 508, 508],
  ];
  for (const [n, range, ...expected] of focused) for (const sensors of [1, 2]) {
    const jam = noise(n, range), factor = Math.sqrt(sensors);
    const actual = [passive(knifeSignals(focus), wide, sensors, jam), active(wide, sensors, jam),
      active(cue, sensors, noise(n, range, cue, false)), active(cue, sensors, noise(n, range, cue))];
    actual.forEach((value, i) => close(value, expected[i] * factor, 1.5));
  }
  for (const [n, range, ...expected] of [
    [1, 6000, 1270, 560, 1583], [1, 2000, 767, 435, 1231], [1, 1000, 433, 327, 924], [1, 500, 224, 235, 665],
    [2, 6000, 1151, 533, 1507], [2, 2000, 586, 380, 1076], [2, 1000, 313, 278, 786], [2, 500, 159, 198, 561],
  ]) {
    const jam = noise(n, range, wide, true, wide);
    [passive(knifeSignals(wide), wide, 1, jam), active(wide, 1, jam), active(cue, 1, jam)]
      .forEach((value, i) => close(value, expected[i], 1));
  }
});

test("jamming clips after sum and after own-share subtraction; transmit and receive cones are independent", () => {
  const jammer = (x, y, transmit) => ({ x, y, side: "b", alive: true,
    effects: [{ effect: "jam", count: 1, width: focus, heading: Math.atan2(-y, -x) + transmit }] });
  const rows = [jammer(1000, 0, 0), jammer(0, 1000, 0)];
  const field = S.spectralField(receiver, { width: wide, heading: 0 }, rows, law);
  close(field.jamTotal, 160); close(field.jam, 120);
  const own = [{ jamShare: field.jamShares.get(rows[0]) }];
  assert.deepEqual(L.otherJam(field.jamTotal, own, law), { own: 80, jam: 80 });
  assert.equal(L.otherJam(field.jamTotal, [...own, ...own], law).jam, 0);
  close(S.spectralField(receiver, { width: cue, heading: 0 }, rows, law).jamTotal, 720);
  close(S.spectralField(receiver, { width: cue, heading: 0 }, [jammer(1000, 0, Math.PI)], law).jam, 0);
  for (const width of [wide, cue]) assert.equal(noise(1, 6000, width, false, wide, old), noise(1, 6000, width, false, wide, law));
  close(L.jammedActiveRadius(L.activeK4({ crossSection: 1.26, txWidth: wide }), 80e6, law),
    L.activeRange({ crossSection: 1.26, txWidth: wide, jam: 120 }, law));
});

test("cohorts weight real emissions, share loads before transmission, and retain old photons", () => {
  const w = L.workspace(), bands = Float64Array.from([.15, .05, .35, .55, .35, .05, .1, 0]);
  const a = { ...cloak, count: 1 }, b = { ...cloak, count: 1 };
  const manual = { ...cloak, allocation: "manual", concealBands: ["shield"], count: 1 };
  L.allocateGroups(w, bands, [], [a, b, manual], "knife", 10, law);
  const cold = a.autoLoads;
  assert.equal(cold, b.autoLoads); close(cold.reduce((x, y) => x + y), 16);
  const field = L.fieldTarget();
  for (const task of [a, b, manual]) L.addConcealTask(field, task, law);
  L.finishTarget(field, cue, law);
  close(field.T[L.BAND.shield], L.transmission(cold[L.BAND.shield] + 8, cue, law));
  L.allocateGroups(w, bands, [], [a, b, manual], "knife", 10, law);
  assert.equal(a.autoLoads, cold);
  bands[0] += 18;
  L.allocateGroups(w, bands, [], [a, b, manual], "knife", 10, law);
  const hot = a.autoLoads;
  assert.ok(hot[0] > cold[0] && hot[L.BAND.warhead] < cold[L.BAND.warhead]);
  assert.notEqual(hot, cold);
  b.allocation = a.allocation = "hide-identity";
  L.allocateGroups(w, bands, [], [a, b, manual], "knife", 10, law);
  close(a.autoLoads[0], 0);
  const identity = loads => [2, 3, 5, 6].reduce((sum, i) => sum + bands[i] * L.transmission(loads[i] + (i === 3 ? 8 : 0), wide, law), 0);
  assert.ok(identity(a.autoLoads) < identity(hot));
  const sensor = { active: true, width: focus, heading: 0, count: 1 };
  a.allocation = "cloak-vessel"; b.heading = 0; b.allocation = a.allocation;
  L.allocateGroups(w, bands, [sensor], [a, b], "knife", 10, law);
  assert.ok(b.autoLoads[L.BAND.sensor] > a.autoLoads[L.BAND.sensor]);
  close(a.autoLoads.reduce((x, y) => x + y), 8); close(b.autoLoads.reduce((x, y) => x + y), 8);
  close(cold.reduce((x, y) => x + y), 16);
  bands.fill(0); bands[L.BAND.drive] = .15;
  b.allocation = "hide-identity"; a.heading = b.heading;
  L.allocateGroups(w, bands, [], [a, b], "knife", 10, law);
  assert.deepEqual(b.autoLoads, a.autoLoads); // No live identity-tier emitter.
  bands.fill(0);
  L.allocateGroups(w, bands, [], [a, b], "knife", 10, law);
  assert.equal(a.autoLoads, null); assert.equal(b.autoLoads, null);
});

function world(version = 21, seed = 1573, support = false) {
  const w = S.create(seed, 12, { rulesVersion: version });
  for (const side of ["a", "b"]) {
    const plan = S.observe(w, side).plan; plan.speed = 0;
    const fit = side === "a" ? { drive: 3, sensor: 1, laser: 1 } : knifeFit;
    plan.ships = [{ ...plan.ships[0], modules: fit }];
    if (side === "b" && support) plan.ships.push({ ...plan.ships[0], id: "b-support", name: "Support", offset: 100,
      modules: { drive: 1, deceiver: 2 } });
    S.deploy(w, side, plan);
  }
  w.history = {}; w.moduleHistory = {};
  for (const ship of w.ships) {
    Object.assign(ship, { layer: 0, x: 4e6, y: 0, vx: 0, vy: 0, flight: { mode: "coast", startedAt: 0 } });
    Object.assign(ship.systems.sensor, { mode: "fixed", width: wide, heading: 0, active: false });
  }
  return w;
}

test("v21 emission preview uses the match cap and includes an active automatic sweep", () => {
  const w = world(), knife = w.ships[1], bodyId = w.bodies.find(b => b.kind === "moon").id;
  Object.assign(knife.systems.deceiver, cloak);
  const point = { time: 0, x: knife.x, y: knife.y, layer: 0 };
  const segment = { legIndex: 0, mode: "coast", from: point, through: { ...point, time: 1 },
    thrustOnSeconds: 0, thrustOffSeconds: 1 };
  function preview(mode, active) {
    Object.assign(knife.systems.sensor, { mode, active, width: focus, heading: Math.PI });
    const view = Play.commander(S.observe(w, "b"));
    const ship = { ...view.own.find(h => h.id === knife.id), flight: { mode: "waypoint", bodyId } };
    return Play.payloadEmissionSummary(view, ship, [segment], () => ({ x: knife.x - 100, y: knife.y })).rows[0].detection;
  }
  const sweep = preview("auto", true), fixed = preview("fixed", true), cold = preview("auto", false);
  assert.equal(sweep.jamCeiling, 120);
  assert.deepEqual(sweep.concealedWideEndpointKm, fixed.concealedWideEndpointKm);
  assert.ok(sweep.concealedWideEndpointKm[0].from > cold.concealedWideEndpointKm[0].from);
});

test("only v21 admits seven distinct bands and automatic concealment in hull, group, and exact-module settings", () => {
  for (const v of [20, 21]) {
    const w = world(v), ship = w.ships.find(s => s.side === "b");
    const id = ship.inventory.find(m => m.type === "deceiver").id;
    const group = patch => ({ groups: [{ shipIds: [ship.id], ...patch }] });
    const settings = { effect: "conceal", concealBands: bandList.slice(0, 4), projectBands: bandList.slice(4) };
    const wrapped = [
      group({ systems: { deceiver: settings } }),
      group({ systems: { deceiver: cloak } }),
      group({ systems: { deceiver: { groups: [{ ...cloak, id: "cloak", name: "Cloak", moduleIds: [id] }] } } }),
      group({ moduleMissions: { [id]: cloak } }),
    ];
    for (const command of wrapped) {
      if (v === 21) assert.doesNotThrow(() => S.validateCommands(w, "b", command, { assess: false }));
      else assert.throws(() => S.validateCommands(w, "b", command, { assess: false }), { code: "INVALID_COMMAND" });
    }
    if (v !== 21) continue;
    S.applyCommands(w, "b", wrapped[0], { assess: false });
    assert.throws(() => S.validateCommands(w, "b", wrapped[1], { assess: false }),
      error => error.issues.some(r => r.field === "concealBands"));
    const exact = group({ moduleMissions: { [id]: { ...cloak, concealBands: null, projectBands: null } } });
    S.applyCommands(w, "b", exact, { assess: false });
    assert.equal(ship.systems.deceiver.groups.find(g => g.moduleIds.includes(id)).allocation, "cloak-vessel");
    assert.throws(() => S.validateCommands(w, "b", group({ systems: { deceiver: { ...cloak, signalTargetId: "b-ally" } } }), { assess: false }));
  }
});

test("SYSTEM source history preserves a working capture allocation and off-switch photons across save", () => {
  const w = world(), knife = w.ships.find(s => s.side === "b");
  Object.assign(knife.systems.deceiver, cloak);
  const [id] = knife.inventory.filter(m => m.type === "deceiver").map(m => m.id);
  S.remember(w);
  const cold = w.moduleHistory[id].at(-1).effects[0].autoLoads;
  const capture = { id: "capture-study", type: "capture", hp: 35, coldSignature: .05,
    captureState: { extraction: { active: true, bodyId: w.bodies.at(-1).id } } };
  knife.inventory.push(capture); w.time = 1; S.remember(w);
  const working = w.moduleHistory[id].at(-1).effects[0].autoLoads;
  assert.ok(working[L.BAND.capture] > 7.9);
  assert.equal(cold[L.BAND.capture], 0);
  knife.systems.deceiver.effect = "none"; w.time = 2; S.remember(w);
  const restored = S.clone(w);
  assert.deepEqual(restored.moduleHistory[id][1].effects[0].autoLoads, working);
  assert.equal(restored.moduleHistory[id][2].effects[0].autoLoads, undefined);
  assert.equal(restored.moduleHistory[id][1].effects[0].effect, "conceal");
});

test("native checkpoint retains shared cohort loads at a retarded epoch after shutoff", async () => {
  const w = world(), [rx, knife] = w.ships;
  knife.x = rx.x + 20000;
  Object.assign(knife.systems.deceiver, cloak);
  const moduleId = knife.inventory.find(m => m.type === "deceiver").id, cfg = B.makeConfig(w, S);
  let run = C.createInteractiveRun(cfg);
  try {
    await run.start(); await run.advance({}, 1);
    const orders = structuredClone(knife.systems); orders.deceiver = { ...cloak, effect: "none" };
    delete orders.deceiver.allocation;
    await run.advance({ [knife.id]: orders }, .05);
    const arriving = runner => runner.readSensingSources().get(moduleId).retardedSample({ ...rx, layer: 0 }, 1.05, p.c);
    const before = arriving(run);
    assert.ok(before.epoch < 1 && before.deceptionGroups[0].autoLoads[L.BAND.drive] > 0);
    const saved = await run.checkpointAsync();
    run.close(); run = C.createInteractiveRun(cfg, { restoreCheckpoint: saved });
    await run.start();
    assert.deepEqual(arriving(run).deceptionGroups, before.deceptionGroups);
    await run.advance({}, .1);
    const local = run.readSensingSources().get(moduleId).retardedSample({ ...rx, layer: 0 }, 1.15, p.c);
    assert.equal(local.deceptionGroups[0].effect, "none");
    assert.equal(local.deceptionGroups[0].autoLoads, undefined);
  } finally { run.close(); }
});

test("native automatic concealment contributes nothing during a closed duty window", async () => {
  const w = world(), knife = w.ships[1];
  knife.systems.deceiver = { ...cloak, schedule: { period: 2, duty: .25, phase: 0 } };
  const moduleId = knife.inventory.find(m => m.type === "deceiver").id;
  const run = C.createInteractiveRun(B.makeConfig(w, S));
  try {
    await run.start(); await run.advance({}, .75);
    const history = run.readSensingSources().get(moduleId);
    assert.ok(history.stateAt(.25).state.deceptionGroups[0].autoLoads?.[L.BAND.deceiver] > 0);
    const paused = history.stateAt(.75).state;
    assert.equal(paused.deceptionGroups.length, 0);
    close(paused.signature, law.coldSignature);
  } finally { run.close(); }
});

async function pass(seed, posture) {
  const w = world(21, seed, true);
  const [rx, knife, support] = w.ships;
  const aperture = posture === "wide" ? wide : cue;
  const start = 2200, speed = 40, passage = start / speed;
  Object.assign(knife, { x: rx.x + start, y: 1.7, vx: -speed });
  Object.assign(knife.systems.deceiver, cloak);
  Object.assign(rx.systems.sensor, { width: aperture, active: true });
  Object.assign(support, { x: rx.x - 785, y: 95 });
  const aim = Math.atan2(rx.y - support.y, rx.x - support.x);
  Object.assign(support.systems.deceiver, { mode: "fixed", heading: aim + (posture === "off-axis" ? Math.PI : 0),
    effect: posture === "clear" ? "none" : "jam", width: focus, signalTargetId: "self" });
  const run = C.createInteractiveRun(B.makeConfig(w, S), { retainContacts: true });
  try {
    await run.start();
    const r = await run.advance({}, passage);
    const echo = r.observations.find(row => row.observerId === rx.id && row.kind === "track" && row.x > rx.x);
    const shots = r.shotEvaluations.filter(row => row.observerId === rx.id && row.x > rx.x);
    const pulses = r.events.filter(row => row.type === "fire" && row.actorId === rx.id).length;
    const warheads = r.frame.bodies.find(b => b.id === knife.id).modules.filter(m => m.type === "warhead" && m.hp > 0).length;
    return { firstRangeAt: echo?.controllerAt ?? null, firstRangeKm: echo ? Math.round(echo.incomingRange) : null,
      firstEligibleAt: shots[0]?.firedAt ?? null, pulses, warheads };
  } finally { run.close(); }
}

test("isolated default-fire games: wide focused jam, cued focused jam, and off-axis clear", async t => {
  for (const posture of ["wide", "cued", "off-axis"]) {
    const rows = [];
    for (const seed of [1573, 1574, 1575]) rows.push(await pass(seed, posture));
    t.diagnostic(`${posture}: ${JSON.stringify(rows)}; closest passage at t=55`);
    assert.ok(rows.every(r => r.firstRangeAt !== null && Number.isFinite(r.firstRangeKm) && r.firstRangeKm > 0));
    if (posture === "wide") assert.ok(rows.every(r => r.warheads === 2));
    if (posture === "off-axis") {
      const clear = await pass(1573, "clear");
      assert.equal(rows[0].firstRangeAt, clear.firstRangeAt);
      assert.equal(rows[0].firstRangeKm, clear.firstRangeKm);
      assert.equal(rows[0].firstEligibleAt, clear.firstEligibleAt);
    }
  }
});
