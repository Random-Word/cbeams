"use strict";
const test = require("node:test"), assert = require("node:assert/strict");
const S = require("../system-model.js"), C = require("../captain-model.js");
const O = require("../captain-orders.js"), F = require("../fleet-intelligence.js");
const Commands = require("../play-commands.js"), Aid = require("../captain-mutual-aid.cjs");
const B = require("../system-battle.js");
// The journal mixes mutual-aid actions and officer decisions. Supply the
// recorded strategy as the service does, rather than inferring it from rows.
const recordedStrategy = { id: C.algorithms.id, version: C.algorithms.version, builtin: true };

function fixture({ params = {}, rulesVersion = 21, distance = 600, inward = 8, altitude = 1100 } = {}) {
  const w = S.create(1573, 12, { rulesVersion });
  for (const side of ["a", "b"]) {
    const plan = S.initialPlan(side, w.entryBearings[side], w.arrival);
    plan.speed = 0; plan.ships = plan.ships.slice(0, 1);
    plan.ships[0].modules = { drive: 8, laser: 2, sensor: 2, shield: 1, capture: 1 };
    S.deploy(w, side, plan);
  }
  const ship = w.ships[0];
  const drives = ship.inventory.filter(m => m.type === "drive").slice(5);
  const parts = [...drives, ship.inventory.find(m => m.type === "laser"), ship.inventory.find(m => m.type === "sensor")];
  const stranded = S.Topology.split(w, ship, parts.map(m => m.id), "a-stranded");
  for (const drive of drives) drive.hp = 0;
  S.Topology.derive(stranded);
  w.bodies = [{ id: "moon", name: "Test moon", kind: "moon", x: 0, y: 0,
    vx: 0, vy: 0, radius: 1000, mu: 100000 }];
  w.relics = Array.from({ length: 3 }, () => ({ kind: "body", bodyId: "moon", carrierId: null, moduleId: null, history: [] }));
  delete w.relic; w.sites = {}; w.publicStartingSites = ["moon"];
  for (const hull of w.ships) {
    Object.assign(hull, { layer: 0, x: 1000 + altitude, y: hull === ship ? distance : 0, vx: -inward, vy: 0,
      flight: { mode: "coast", startedAt: 0 } });
    hull.systems.sensor.mode = "off"; hull.systems.sensor.active = false;
    hull.systems.laser.enabled = false; hull.systems.shield.enabled = false;
    F.ensure(hull);
  }
  w.ships[1].layer = 2; w.ships[1].x = 1000000;
  ship.vx += .25;
  ship.flight = { mode: "burn", heading: 0, power: 1, duration: 180, startedAt: 0 };
  const program = O.compile({ preset: "mutual-aid", params }, ship);
  C.validateProgram(program); Commands.validate(program, Commands.captain);
  C.assign(ship, program);
  return { w, ship, stranded, parts, program };
}
async function run(w, until, options = {}) {
  while (w.time < until && w.phase === "planning")
    await S.advance(w, Math.max(60, Math.ceil(until - w.time)), options);
}
const reasons = f => f.w.events.filter(e => e.shipId === f.ship.id && e.activity?.id === "mutual-aid")
  .map(e => e.activity.trigger.couldNot).filter(Boolean);

test("mutual-aid forecasts a physical 600km rendezvous, dwell, merged mass and surviving flight", async t => {
  const f = fixture({ params: { maxDetourKm: 5000 } });
  const packet = C.observation(f.w, S, f.ship);
  packet.standingOrders = f.program;
  const plan = Aid.forecast(packet, { from: f.stranded.id, aid: { mass: S.mass(f.stranded) } },
    f.program.responses[0].mutualAid);
  const impact = require("../captain-safety.js").surfaceForecast(C.observation(f.w, S, f.stranded),
    { horizon: 180, requiredKm: 0 });
  assert.equal(plan.feasible, true, JSON.stringify(plan));
  assert.ok(plan.seconds < 110, JSON.stringify(plan));
  const initial = structuredClone(f.w), entries = [];
  await run(f.w, 180, { record: async rows => {
    for (const row of rows) if (row.act?.kind === "dock") assert.equal(f.ship.docking, undefined, "record before actuation");
    entries.push(...rows);
  } });
  assert.equal(f.stranded.mergedInto, f.ship.id);
  assert.equal(f.ship.alive, true);
  assert.equal(f.stranded.inventory.length, 0);
  assert.equal(f.ship.flight.startedAt, 0, "rescue does not restart the saved burn clock");
  const dockedAt = f.w.events.find(e => e.type === "groups-merged").time;
  assert.ok(dockedAt < impact.impactAt, "before the unrescued public-surface impact");
  assert.equal(S.acceleration(f.ship), .5);
  assert.deepEqual(f.ship.inventory.map(m => m.id).sort(), initial.ships.filter(s => s.side === "a")
    .flatMap(s => s.inventory.map(m => m.id)).sort());
  const replay = structuredClone(initial);
  await run(replay, 180, { entries, replay: true, recordedStrategy });
  assert.deepEqual(replay, f.w);
  t.diagnostic(JSON.stringify({ separationKm: 600, relativeSpeedKmS: .25, unrescuedImpactAt: impact.impactAt,
    forecastDockAt: plan.completedAt, actualDockAt: dockedAt, forecastMinClearanceKm: plan.minClearanceKm,
    ratedAccelerationBefore: plan.ratedAcceleration, after: S.acceleration(f.ship), aliveThrough: f.w.time }));
});

test("infeasible moon rescue reports couldNot without pretending every trajectory impossible", async () => {
  const f = fixture({ altitude: 300, params: { maxDetourKm: 5000 } });
  await run(f.w, 60);
  assert.ok(reasons(f).includes("infeasible-before-public-surface-impact"), reasons(f).join(","));
  assert.ok(!f.ship.docking?.rescue);
  assert.equal(f.stranded.mergedInto, undefined);
  assert.ok(f.ship.captain.trace.entries.some(e => e.status === "blocked" && /impact/.test(e.reason)));
});

test("active capture is protected unless abandonCapture is explicitly delegated", async () => {
  for (const abandonCapture of [false, true]) {
    const f = fixture({ altitude: 1800, params: { abandonCapture, maxDetourKm: 5000 } });
    f.ship.flight = { mode: "capture", bodyId: "moon", startedAt: 0 };
    const capture = f.ship.inventory.find(m => m.type === "capture");
    capture.captureState = { originId: f.ship.id, extraction: { bodyId: "moon", active: true,
      excavation: 1800, coupling: 0, complete: false } };
    await run(f.w, 180);
    if (!abandonCapture) {
      assert.ok(reasons(f).includes("capture-departure-not-permitted"));
      assert.equal(f.stranded.mergedInto, undefined);
      assert.equal(f.ship.flight.mode, "capture");
    } else assert.equal(f.stranded.mergedInto, f.ship.id, reasons(f).join(","));
  }
});

test("a stranded captain awards only the earliest feasible delivered offer; ties use ID", async () => {
  for (const backupDistance of [600, 400]) {
    const f = fixture({ altitude: 1600, params: { maxDetourKm: 5000 } });
    const backup = S.clone(f.ship); backup.id = "a-backup";
    backup.y = backupDistance;
    backup.inventory.forEach((m, i) => { m.id = `a-backup-${i}`; });
    delete backup.captain; delete backup.captainReview; delete backup.receivedIntel;
    F.ensure(backup); C.assign(backup, O.compile({ preset: "mutual-aid", params: { maxDetourKm: 5000 } }, backup));
    f.w.ships.push(backup);
    const entries = [];
    await run(f.w, 180, { record: async rows => entries.push(...rows) });
    const starts = entries.filter(e => e.act?.kind === "dock");
    assert.equal(starts.length, 1);
    const winner = backupDistance === 600 ? f.ship : backup;
    assert.equal(starts[0].shipId, winner.id, "earlier completion beats ID; identical forecasts break ties by ID");
    assert.equal(f.stranded.mergedInto, winner.id);
    assert.ok(!backup.docking && !f.ship.docking);
  }
});

test("navigation is not distress; zero-drive telemetry uses delayed ordinary friendly radio and never leaks to the opponent", async () => {
  const f = fixture({ distance: 2 * S.RULES.lightSpeed }), rt = Object.assign(C.createRuntime(), { turn: 0 });
  await C.review(f.w, S, rt);
  assert.ok(reasons(f).includes("no-legitimate-distress"));
  assert.equal(f.ship.receivedIntel.messages.some(m => m.aid?.kind === "distress"), false);
  assert.ok(f.w.fleetRadio.pending.some(m => m.kind === "message" && m.data.aid?.kind === "distress"));
  assert.equal(f.w.ships[1].receivedIntel.messages.some(m => m.aid), false);
  const nav = C.observation(f.w, S, f.ship).intelligence.friendly.find(p => p.id === f.stranded.id);
  assert.equal(nav.inventory, undefined); assert.equal(nav.drives, undefined);
  assert.equal(f.ship.docking, undefined);
});

test("rescue params, narrow authority, detour and deadline budgets are real commander choices", async () => {
  const f = fixture();
  for (const params of [{ maxPower: 0 }, { maxAwaySeconds: Infinity }, { abandonCapture: "yes" }, { surprise: true }])
    assert.throws(() => O.compile({ preset: "mutual-aid", params }, f.ship), { code: "CAPTAIN_PROGRAM" });
  const packet = { ...C.observation(f.w, S, f.ship), standingOrders: f.program };
  const report = { from: f.stranded.id, aid: { mass: S.mass(f.stranded) } };
  const config = f.program.responses[0].mutualAid;
  assert.equal(Aid.forecast(packet, report, { ...config, maxDetourKm: 100 }).reason, "outside-detour-budget");
  assert.equal(Aid.forecast(packet, report, { ...config, maxAwaySeconds: 30 }).feasible, false);
  assert.equal(Aid.forecast(packet, report, { ...config, maxPower: .1 }).feasible, false);
  assert.equal(Aid.forecast(packet, report, { ...config, minClearanceKm: 1000 }).feasible, false);
  assert.throws(() => O.compile({ preset: "mutual-aid", authority: { flightModes: ["coast"], systems: [] } }, f.ship),
    { code: "CAPTAIN_PROGRAM" });
});

test("a merged hull does not falsely resume a prior flight that fails at its combined mass", () => {
  const f = fixture();
  for (const hull of [f.ship, f.stranded]) Object.assign(hull, { x: 1150, y: 0, vx: -8, vy: 0 });
  f.ship.flight = { mode: "burn", heading: Math.PI, power: 1, duration: 180, startedAt: 0 };
  S.Topology.merge(f.w, f.stranded, f.ship);
  Aid.complete(f.w, S, f.ship, { config: f.program.responses[0].mutualAid });
  assert.equal(f.ship.flight.mode, "station");
  assert.equal(f.ship.flightOwner.id, "mutual-aid");
  assert.equal(f.ship.captain.flightRecovery.forecast, "public-body-clear");
  const result = f.w.events.findLast(e => e.activity?.id === "mutual-aid");
  assert.equal(result.activity.trigger.resumed, false);
  assert.equal(result.activity.trigger.fallback.flight.mode, "station");
});

test("native tactical rescue records ordinary topology and remains exact after a paused native save", async () => {
  const f = fixture({ altitude: 1600, params: { maxDetourKm: 5000 } });
  S.remember(f.w);
  await B.enter(f.w, S, [[f.ship.id, f.stranded.id]]);
  const initial = structuredClone(f.w), entries = [], options = { record: async rows => entries.push(...rows) };
  await run(f.w, 60, options);
  const restored = await require("./helpers/native-boundary.cjs")(f.w);
  const resumedEntries = [];
  const start = entries.length;
  await run(f.w, 180, options);
  await run(restored, 180, { record: async rows => resumedEntries.push(...rows) });
  assert.deepEqual(resumedEntries, entries.slice(start));
  assert.equal(f.w.ships.find(s => s.id === f.stranded.id).mergedInto, f.ship.id,
    JSON.stringify(f.w.events.filter(e => e.activity?.id === "mutual-aid").map(e => [e.time, e.shipId, e.activity.reason])));
  assert.ok(f.w.events.some(e => e.type === "groups-merged" && e.rescuerId === f.ship.id));
  assert.deepEqual(restored, f.w);
  await run(initial, 60, { entries, replay: true, recordedStrategy });
  await run(initial, 180, { entries, replay: true, recordedStrategy });
  assert.deepEqual(initial, f.w, "native recorded decisions and topology replay provider-free");
});

test("rescue retains loaded hardware, damage, firing clocks and module missions through ordinary topology", async () => {
  const f = fixture({ altitude: 1600, params: { maxDetourKm: 5000 } });
  const capture = f.ship.inventory.find(m => m.type === "capture");
  S.Topology.transfer(f.w, f.ship, f.stranded, [capture.id]);
  Object.assign(f.w.relics[0], { kind: "carried", bodyId: null, moduleId: capture.id, carrierId: f.stranded.id });
  const gun = f.parts.find(m => m.type === "laser"), sensor = f.parts.find(m => m.type === "sensor");
  gun.nextFire = 500; gun.mission = { enabled: false, mode: "auto" };
  sensor.hp = .5; sensor.mission = { mode: "off", active: false };
  const damagedIds = f.parts.filter(m => !m.hp).map(m => m.id);
  await run(f.w, 180);
  assert.equal(f.stranded.mergedInto, f.ship.id);
  assert.equal(f.ship.inventory.find(m => m.id === gun.id).nextFire, 500);
  assert.equal(f.ship.inventory.find(m => m.id === gun.id).mission.enabled, false);
  assert.equal(f.ship.inventory.find(m => m.id === sensor.id).hp, .5);
  assert.ok(damagedIds.every(id => f.ship.inventory.find(m => m.id === id)?.hp === 0));
  assert.equal(S.carriedRelics(f.w, f.ship)[0].moduleId, capture.id);
});

test("mutual-aid supports current v20 friendly bubbles without sharing allied health", async () => {
  const f = fixture({ rulesVersion: 21, altitude: 1600, params: { maxDetourKm: 5000 } });
  await run(f.w, 180, { recordProvider() { assert.fail("Mutual aid is deterministic builtin work."); } });
  assert.equal(f.stranded.mergedInto, f.ship.id);
  assert.ok(f.ship.alive);
  assert.equal(f.w.ships[1].receivedIntel.messages.some(m => m.aid), false);
});

test("mutual-aid records a whole cohort before applying and aborts departure on a newer commander flight", async () => {
  const f = fixture({ altitude: 1600, params: { maxDetourKm: 5000 } });
  const runtime = Object.assign(C.createRuntime(), { turn: 0 });
  const prepared = await C.review(f.w, S, runtime, undefined, { deferApply: true });
  assert.equal(f.stranded.captainReview?.reactions?.mutualAid?.request, undefined);
  assert.ok(!f.w.fleetRadio?.pending?.some(m => m.data.aid));
  C.applyReview(f.w, S, prepared);
  assert.ok(f.stranded.captainReview.reactions.mutualAid.request);
  await run(f.w, 60);
  assert.equal(f.ship.docking?.kind, "mutual-aid");
  S.applyCommands(f.w, "a", { groups: [{ shipIds: [f.ship.id], flight: { mode: "coast" } }] }, { assess: false });
  await run(f.w, 120);
  assert.equal(f.ship.docking, undefined);
  assert.equal(f.stranded.mergedInto, undefined);
  assert.ok(reasons(f).includes("rescue-superseded-unavailable-or-away-budget"));
});
