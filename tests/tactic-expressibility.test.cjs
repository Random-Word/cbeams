"use strict";
const restoreBoundary = require("./helpers/native-boundary.cjs");
const test = require("node:test"), assert = require("node:assert/strict");
const S = require("../system-model.js"), Commands = require("../play-commands.js");
const F = require("../fleet-intelligence.js"), Play = require("../play-state.js");
const B = require("../system-battle.js");
const Captains = require("../captain-model.js");
const Intercept = require("../system-intercept.js");

function fixture(modules = [{ drive: 2, capture: 1 }, { drive: 1, laser: 1, deceiver: 1, sensor: 1 }], rulesVersion = 19) {
  const w = S.create(1573, 73, { rulesVersion, scenario: "skirmish-v1", budget: 25 });
  for (const side of ["a", "b"]) {
    const plan = S.observe(w, side).plan, template = plan.ships[0];
    plan.ships = (side === "a" ? modules : [{ drive: 1, capture: 1, sensor: 1 }]).map((modules, i) =>
      ({ ...structuredClone(template), id: `${side}-${i + 1}`, name: `${side}-${i + 1}`, offset: i * 10, modules }));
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
  return w;
}
function submit(w, groups, more = {}) {
  const command = { groups, ...more }, addressed = new Set(groups.flatMap(g => g.shipIds));
  command.continue = w.ships.filter(s => s.side === "a" && s.alive && !addressed.has(s.id)).map(s => s.id);
  Commands.validate(command, Commands.command);
  assert.equal(S.validateSubmission(w, "a", command).valid, true);
  S.applyCommands(w, "a", command);
  return command;
}
function track(w, ship, target, more = {}) {
  const c = { id: "target", ownerId: ship.id, kind: "track", layer: 0, x: target.x, y: target.y,
    vx: target.vx, vy: target.vy, epoch: w.time, deliveredAt: w.time, receivedAt: w.time,
    positionSigma: .01, velocitySigma: .001, observations: 10, ...more };
  w.intel.a.contacts.push(c);
  F.receive(w, ship, { id: `own:${ship.id}:${w.time}`, kind: "contact", receiverLocal: true,
    originId: ship.id, sentAt: w.time, observedAt: w.time, data: c }, { at: w.time });
  return c;
}
test("19 cold routes bound receiver joins and optional rehearsals without shortening gravity or fallback coverage", async () => {
  const w = S.create(1573, 73, { rulesVersion: 19, scenario: "skirmish-v1", budget: 80 });
  for (const side of ["a", "b"]) {
    const plan = S.observe(w, side).plan, template = plan.ships[0];
    plan.ships = Array.from({ length: 19 }, (_, i) => ({ ...structuredClone(template),
      id: `${side}-${i + 1}`, name: `Dart ${i + 1}`, offset: i * 10,
      modules: { drive: i ? 1 : 5, warhead: 1, deceiver: 1 } }));
    S.deploy(w, side, plan);
  }
  const own = w.ships.filter(s => s.side === "a");
  for (const [i, ship] of own.entries()) {
    Object.assign(ship, { layer: 0, x: 3000000 + i * 100, y: 3000000, vx: 10, vy: 0 });
    track(w, ship, { x: ship.x + 1000, y: ship.y, vx: 10, vy: 0 }, { id: `target-${ship.id}` });
  }
  const command = { duration: 60, groups: own.map(ship => ({ shipIds: [ship.id],
    flight: { mode: "sequence", legs: [
      { mode: "burn", heading: 0, power: .1, duration: 1 },
      { mode: "coast", until: { contactId: "any-contact", range: 100 }, timeout: 2, onFailure: 3 },
      { mode: "strike", contactId: "gate", timeout: 2, horizon: 2 },
      { mode: "coast", duration: 2 },
    ] } })) };
  const C = require("../combat-model.js"), merge = C.mergeDeliveredContacts;
  const summary = Play.payloadEmissionSummary, safety = Captains.forecastSurfaceSafety;
  let joins = 0, summaries = 0, safetySearches = 0;
  // The combat export is frozen; inject a counter into this test's isolated planning module only.
  const { loadIsolatedSystem } = require("./helpers/load-system.cjs");
  const Planning = loadIsolatedSystem({
    stubs: {
      "./combat-model.js": { ...C, mergeDeliveredContacts: (...args) => { joins++; return merge(...args); } },
    },
    playState: Play,
  });
  Play.payloadEmissionSummary = (...args) => { summaries++; return summary(...args); };
  Captains.forecastSurfaceSafety = (...args) => { safetySearches++; return safety(...args); };
  const before = JSON.stringify(w);
  try {
    for (const operation of ["validate", "preview", "orders"]) {
      joins = 0; summaries = 0; safetySearches = 0;
      const result = operation === "preview" ? await Planning.previewAsync(w, "a", command, { horizon: 30 }) :
        await Planning.validateCommandsAsync(w, "a", command, { requireAll: operation === "orders" });
      assert.ok(joins <= 12 * own.length, `${operation}: ${joins} receiver joins exceed the per-hull bound`);
      assert.equal(summaries, 19, "one shared propagation and emission projection per hull");
      assert.equal(safetySearches, 0, "fleet summary does not recursively rehearse captain diversions");
      assert.ok(result.warnings.some(w => w.code === "CAPTAIN_SAFETY_FORECAST_DEFERRED"));
      if (operation !== "preview") {
        assert.equal(result.routeThreats.length, 19, "advisory exposure reuses the already integrated fleet routes");
        assert.ok(result.routeThreats.every(row => /no enemy fire/.test(row.assumptions)));
        assert.ok(result.routeThreats.every(row => row.laser.firstPossibleExposureAt === null &&
          row.laser.maxPossibleSeconds === null), "No weapon-band evidence is unknown, never protection.");
      }
      if (operation === "preview") for (const path of result.paths) {
        assert.equal(path.captainSafetyCoverage.status, "not-assessed");
        assert.equal(path.fallbacks[0].toLeg, 3);
        assert.equal(path.fallbacks[0].failure.code, "GOAL_TIMEOUT");
        assert.ok(path.surfaceClearance.km > 0);
        assert.ok(Math.abs(path.points.at(-1).time - 30) < 1e-8);
      }
    }
    assert.equal(JSON.stringify(w), before, "planning memoization never changes physical state or receiver stores");
  } finally {
    Play.payloadEmissionSummary = summary;
    Captains.forecastSurfaceSafety = safety;
  }
});
test("forecast contact reuse respects future delivery, receiver isolation and the next invocation", () => {
  const w = fixture([{ drive: 1, warhead: 1, deceiver: 1 }, { drive: 1, warhead: 1, deceiver: 1 }]);
  const own = w.ships.filter(s => s.side === "a").slice(0, 2), first = own[0];
  const future = { id: "future-local", ownerId: first.id, kind: "track", layer: 0,
    x: first.x + 15, y: first.y, vx: 0, vy: 0, epoch: 1, deliveredAt: 1, receivedAt: 1,
    positionSigma: .01, velocitySigma: .001 };
  F.ensure(first).contacts[future.id] = future;
  w.intel.a.contacts.push(future);
  const command = { groups: own.map(ship => ({ shipIds: [ship.id], flight: { mode: "sequence", legs: [
    { mode: "coast", until: { contactId: "any-contact", range: 50 }, timeout: 3, onFailure: 2 },
    { mode: "strike", contactId: "gate", timeout: 2, horizon: 2 },
    { mode: "coast", duration: 1 },
  ] } })) };
  const result = S.preview(w, "a", command, { horizon: 4, mandatorySafety: false });
  const path = result.paths.find(p => p.id === first.id);
  assert.ok(path.transitions.find(t => t.index === 0).time >= 1);
  assert.ok(path.transitions.find(t => t.index === 0).time < 1.051);
  assert.equal(result.paths.find(p => p.id === own[1].id).fallbacks[0].failure.code, "GOAL_TIMEOUT");
  delete first.receivedIntel.contacts[future.id]; w.intel.a.contacts = [];
  const revised = S.preview(w, "a", command, { horizon: 4, mandatorySafety: false });
  assert.equal(revised.paths.find(p => p.id === first.id).fallbacks[0].failure.code, "GOAL_TIMEOUT");
});
test("G26 authored forward fallback executes after a cold acquisition timeout and remains owner-attributed", () => {
  const w = fixture([{ drive: 1, warhead: 1, deceiver: 1 }]), ship = w.ships[0];
  const flight = { mode: "sequence", legs: [
    { mode: "coast", until: { contactId: "any-contact", range: 100 }, timeout: 2, onFailure: 2 },
    { mode: "strike", contactId: "gate", timeout: 2 },
    { mode: "burn", heading: Math.PI / 2, power: 1, duration: 2 },
  ] };
  const command = submit(w, [{ shipIds: [ship.id], flight }]);
  const before = S.clone(w);
  const forecast = S.preview(w, "a", command, { horizon: 5 }), path = forecast.paths.find(p => p.id === ship.id);
  assert.deepEqual(w, before, "forecast does not mutate live state");
  assert.equal(path.failure, null);
  assert.equal(path.fallbacks[0].toLeg, 2);
  assert.equal(path.fallbacks[0].failure.code, "GOAL_TIMEOUT");
  assert.ok(path.payloadEmissions.rows.some(r => r.legIndex === 2 && r.thrustOnSeconds > 0));
  move(w, 5);
  S.afterStep(w, 0);
  assert.equal(ship.flightProgress.status, "complete");
  assert.equal(ship.flightProgress.fallbacks[0].toLeg, 2);
  const receipt = w.events.find(e => e.type === "flight-plan-failed" && e.shipId === ship.id && e.fallback);
  assert.equal(receipt.side, "a");
  assert.equal(receipt.fallback.explicitlyAuthored, true);
  assert.ok(!S.observe(w, "b").events.some(e => e.shipId === ship.id && e.fallback));
  const loop = structuredClone(flight); loop.legs[0].onFailure = 0;
  assert.throws(() => S.validateCommands(before, "a", { groups: [{ shipIds: [ship.id], flight: loop }] }),
    e => e.issues?.some(i => i.code === "FALLBACK_LEG" && i.path.endsWith("onFailure")));
});
test("G26 detection envelopes distinguish cold/boost legs without reading enemy truth", () => {
  const w = fixture([{ drive: 1, warhead: 1, deceiver: 1 }]), ship = w.ships[0];
  const command = { groups: [{ shipIds: [ship.id], flight: { mode: "sequence", legs: [
    { mode: "burn", heading: 0, power: 1, duration: 2 }, { mode: "coast", duration: 3 },
  ] } }] };
  const forecast = S.preview(w, "a", command, { horizon: 5 }), p = forecast.paths.find(p => p.id === ship.id);
  const warm = p.payloadEmissions.rows.find(r => r.mode === "burn"), cold = p.payloadEmissions.rows.find(r => r.mode === "coast");
  assert.ok(warm.detection.passiveRangeKm.wideOneSensor > cold.detection.passiveRangeKm.wideOneSensor * 1.2);
  assert.equal(cold.detection.thrust, "off");
  assert.match(cold.detection.assumptions, /Unknown enemy count/);
  assert.equal(p.payloadEmissions.earliestActualDetectionAt, null);
  const privateWorld = { ...w, ships: w.ships.map(s => s.side === "a" ? s : {
    id: s.id, side: s.side, get inventory() { throw Error("hidden fit"); }, get x() { throw Error("hidden pose"); },
  }) };
  const view = Play.commander({ time: 0, own: privateWorld.ships.filter(s => s.side === "a"), bodies: w.bodies, contacts: [], rules: w.rules });
  assert.ok(Play.payloadEmissionSummary(view, ship, [{ legIndex: 0, mode: "coast", thrustOnSeconds: 0, thrustOffSeconds: 5,
    from: { time: 0, x: ship.x, y: ship.y, layer: 0 }, through: { time: 5, x: ship.x, y: ship.y, layer: 0 } }]).rows.length);
  const audit = Play.coordinationSummary(Play.commander(S.observe(w, "a")), forecast, command);
  assert.equal(audit.rows.find(r => r.shipId === ship.id).capability.captureModules, 0);
  assert.equal(audit.rows.find(r => r.shipId === ship.id).capability.originalGoalCertified, false,
    "no impact/failure is not proof of goal arrival");
  assert.ok(audit.rows.find(r => r.shipId === ship.id).clearance);
});
test("G26 a safe gate interval does not certify the ballistic drift after failed acquisition", () => {
  const w = fixture([{ drive: 1, warhead: 1, deceiver: 1 }]), ship = w.ships[0], body = w.bodies.find(b => b.kind === "moon");
  const pose = S.bodyPose(w.bodies, body.id, w.time);
  Object.assign(ship, { x: pose.x + body.radius + 201.2, y: pose.y, vx: pose.vx - 30, vy: pose.vy });
  const command = { groups: [{ shipIds: [ship.id], flight: { mode: "sequence", legs: [
    { mode: "coast", until: { contactId: "any-contact", range: 100 }, timeout: 2 },
    { mode: "strike", contactId: "gate", timeout: 10 },
  ] } }] };
  assert.throws(() => S.validateCommands(w, "a", command), error =>
    error.issues?.some(issue => issue.code === "PREDICTED_SURFACE_IMPACT" && issue.time > 2 && /onFailure/.test(issue.recovery)));
  const forecast = S.preview(w, "a", command, { horizon: 15 }), p = forecast.paths.find(p => p.id === ship.id);
  assert.equal(p.failure.code, "PREDICTED_SURFACE_IMPACT");
  assert.equal(p.failure.bodyId, body.id);
  assert.ok(p.failure.time > 2);
  assert.match(p.failure.recovery, /onFailure/);
});
test("G26 intermittent guided payload burns warn once per leg; workers retain emission forecasts without payload alarms", () => {
  const w = fixture([{ drive: 1, warhead: 1, deceiver: 1 }]), ship = w.ships[0], view = Play.commander(S.observe(w, "a"));
  const segments = [20, 0, 20].map((on, i) => ({ mode: "orbit", legIndex: 0,
    thrustOnSeconds: on, thrustOffSeconds: on ? 0 : 5,
    from: { time: i * 20, x: ship.x, y: ship.y, layer: 0 },
    through: { time: i * 20 + (on || 5), x: ship.x + 1, y: ship.y, layer: 0 } }));
  const warnings = Play.payloadEmissionSummary(view, ship, segments).rows.flatMap(r => r.exposureWarning ? [r.exposureWarning] : []);
  assert.equal(warnings.length, 1); assert.equal(warnings[0].thrustOnSeconds, 40);
  const worker = { ...ship, inventory: ship.inventory.filter(m => m.type !== "warhead") };
  const rows = Play.payloadEmissionSummary(view, worker, segments).rows;
  assert.ok(rows.every(r => !r.exposureWarning && r.detection));
});
test("G26 a strike without acquired range can take its authored timeout fallback", () => {
  const w = fixture([{ drive: 1, warhead: 1, deceiver: 1 }]), ship = w.ships[0];
  const command = { groups: [{ shipIds: [ship.id], flight: { mode: "sequence", legs: [
    { mode: "strike", contactId: "nearest-contact", timeout: 2, onFailure: 1 },
    { mode: "burn", heading: 0, power: .5, duration: 2 },
  ] } }] };
  const checked = S.validateCommands(w, "a", command);
  assert.ok(checked.warnings.some(w => w.code === "ROUTE_FALLBACK_FORECAST"));
  const path = S.preview(w, "a", command, { horizon: 5 }).paths.find(p => p.id === ship.id);
  assert.equal(path.failure, null); assert.equal(path.fallbacks[0].toLeg, 1);
  assert.ok(path.payloadEmissions.rows.some(r => r.legIndex === 1 && r.thrustOnSeconds > 0));
});
function move(w, seconds) {
  const end = w.time + seconds;
  while (w.time < end - 1e-8) {
    const dt = S.stepSize(w, end - w.time);
    S.moveShips(w, dt); w.time += dt; F.advance(w, S);
    for (const ship of w.ships) {
      const leg = ship.flight.mode === "sequence" ? ship.flight.legs[ship.flightProgress?.index ?? 0] : ship.flight;
      if (leg?.mode === "strike" || leg?.mode === "intercept" && leg.profile)
        Intercept.update(ship, leg, w.time, S.guidanceContacts(w, ship), S);
    }
  }
}

test("picket holds a moving friendly offset across turns, keeps fixed concealment, and never docks", () => {
  const w = fixture(), [lead, picket] = w.ships;
  submit(w, [{ shipIds: [picket.id], flight: { mode: "station", shipId: lead.id, offset: { x: 3000, y: 0 } },
    systems: { sensor: { mode: "fixed", active: false, heading: 0, width: .5 },
      deceiver: { mode: "fixed", heading: 0, width: .2, effect: "conceal", signalTargetId: "self",
        concealBands: ["sensor", "laser", "deceiver"] },
      laser: { enabled: true, mode: "auto", priority: "time-to-impact" } } }]);
  const started = picket.flight.startedAt;
  for (let turn = 0; turn < 4; turn++) {
    move(w, 60);
    submit(w, [{ shipIds: [picket.id], systems: { sensor: { active: false } } }]);
    assert.ok(Math.hypot(picket.x - lead.x - 3000, picket.y - lead.y) < 10);
    assert.equal(picket.flight.startedAt, started);
    assert.equal(picket.docking, undefined);
  }
  S.remember(w);
  const module = picket.inventory.find(m => m.type === "deceiver");
  const g = w.moduleHistory[module.id].at(-1).effects[0];
  assert.equal(g.heading, 0); assert.equal(g.width, .2); assert.equal(g.effect, "conceal");
  assert.equal(picket.flightProgress.status, "station-keeping");
  const view = Play.commander(S.observe(w, "a")), mission = Play.mission(view, view.own.find(s => s.id === picket.id));
  assert.deepEqual(mission.activeFlight.offset, { x: 3000, y: 0 });
  assert.ok(mission.geometry.range < 10, "projection measures the assigned station, not the lead's center");
});

test("station acquires body/contact-relative off-angle positions and holds after sequence completion", () => {
  const w = fixture(), probe = w.ships[1], enemy = w.ships.find(s => s.side === "b");
  Object.assign(enemy, { x: probe.x, y: probe.y - 20000, vx: 10, vy: 0 });
  track(w, probe, enemy);
  submit(w, [{ shipIds: [probe.id], flight: { mode: "sequence", legs: [
    { mode: "station", contactId: "target", offset: { x: 0, y: 20000 }, maxAgeSeconds: 180, timeout: 60 },
  ] } }]);
  move(w, 60);
  assert.equal(probe.flightProgress.status, "complete");
  assert.equal(S.activeFlight(probe, probe.flight, w.bodies, w.time, w.intel.a.contacts).mode, "station");
  assert.ok(Math.hypot(probe.x - enemy.x, probe.y - enemy.y - 20000) < 10);
  S.activeFlight(probe, probe.flight, w.bodies, 181, []);
  assert.equal(probe.flightProgress.stationStatus, "waiting-for-navigation");
  const body = w.bodies.find(b => b.id === w.relic.bodyId), pose = S.bodyPose(w.bodies, body.id, w.time);
  Object.assign(probe, { x: pose.x + 20000, y: pose.y, vx: pose.vx, vy: pose.vy });
  submit(w, [{ shipIds: [probe.id], flight: { mode: "station", bodyId: body.id, offset: { x: 20000, y: 0 } } }]);
  move(w, 120);
  const after = S.bodyPose(w.bodies, body.id, w.time);
  assert.ok(Math.hypot(probe.x - after.x - 20000, probe.y - after.y) < 10);
});

test("picket follows a friendly circular orbit across four planning intervals using delayed navigation", () => {
  const w = fixture(), [lead, picket] = w.ships, body = w.bodies.find(b => b.id === "planet-1");
  const pose = S.bodyPose(w.bodies, body.id, 0), radius = body.radius + 400;
  Object.assign(lead, { x: pose.x + radius, y: pose.y, vx: pose.vx, vy: pose.vy + Math.sqrt(body.mu / radius) });
  Object.assign(picket, { x: lead.x + 3000, y: lead.y, vx: lead.vx, vy: lead.vy });
  move(w, 1);
  submit(w, [
    { shipIds: [lead.id], flight: { mode: "orbit", bodyId: body.id, altitude: 400, direction: 1 } },
    { shipIds: [picket.id], flight: { mode: "station", shipId: lead.id, offset: { x: 3000, y: 0 }, positionTolerance: 25 } },
  ]);
  for (let turn = 0; turn < 4; turn++) {
    move(w, 60);
    assert.ok(Math.hypot(picket.x - lead.x - 3000, picket.y - lead.y) < 25);
    assert.equal(picket.flightProgress.status, "station-keeping", JSON.stringify(picket.flightProgress.goal));
  }
});

test("station rejects ambiguous references and loses thrust, not privacy, when local navigation expires", () => {
  const w = fixture(), [lead, picket] = w.ships;
  const station = { mode: "station", shipId: lead.id, offset: { x: 3000, y: 0 }, maxAgeSeconds: 10 };
  assert.throws(() => submit(w, [{ shipIds: [picket.id], flight: { ...station, contactId: "hidden" } }]),
    e => e.issues.some(i => i.code === "STATION_TARGET"));
  submit(w, [{ shipIds: [picket.id], flight: station }]);
  assert.deepEqual(S.navigation(picket, picket.flight, w.bodies, 0, []), { x: 0, y: 0 });
  F.receive(w, picket, { id: "nav", kind: "friendly", originId: lead.id, sentAt: 0, observedAt: 0,
    data: { id: lead.id, x: lead.x, y: lead.y, vx: lead.vx, vy: lead.vy, epoch: 0, layer: 0 } }, { at: 0 });
  lead.x += 99999;
  assert.deepEqual(S.navigation(picket, picket.flight, w.bodies, 11, []), { x: 0, y: 0 });
  assert.equal(picket.flightProgress.status, "waiting-for-navigation");
});

test("cold payload separation and range-gated strike share one typed command and retain the gate across turns", () => {
  const w = fixture([{ drive: 3, capture: 1, warhead: 1, deceiver: 1 }, { drive: 1, deceiver: 1 }]);
  const [carrier, escort] = w.ships, enemy = w.ships.find(s => s.side === "b");
  Object.assign(carrier, { vx: 20 }); Object.assign(enemy, { x: carrier.x + 2000, vx: 0 });
  track(w, carrier, enemy);
  const moduleIds = ["drive", "warhead", "deceiver"].map(type => carrier.inventory.find(m => m.type === type).id);
  submit(w, [
    { shipIds: ["a-wave"], flight: { mode: "sequence", legs: [
      { mode: "coast", until: { contactId: "target", range: 1000 }, timeout: 120 },
      { mode: "strike", contactId: "target", timeout: 120 },
    ] }, systems: { deceiver: { mode: "track", targetId: "target", width: .15, effect: "conceal",
      signalTargetId: "self", concealBands: ["drive", "warhead", "deceiver"] } } },
    { shipIds: [escort.id], systems: { deceiver: { mode: "fixed", heading: Math.PI, width: .6, effect: "jam" } } },
  ], { reconfigure: [{ kind: "separate", shipId: carrier.id, moduleIds, childId: "a-wave" }] });
  const payload = w.ships.find(s => s.id === "a-wave");
  const velocity = payload.vx;
  assert.deepEqual(S.navigation(payload, payload.flight, w.bodies, w.time, w.intel.a.contacts), { x: 0, y: 0 });
  move(w, 40);
  assert.equal(payload.flightProgress.index, 0);
  assert.ok(Math.abs(payload.vx - velocity) < .1, "coast has gravity but no drive thrust");
  S.remember(w);
  const driveId = payload.inventory.find(m => m.type === "drive").id;
  assert.equal(w.moduleHistory[driveId].at(-1).signature, S.Spectral.LAW.coldSignature);
  const jammer = w.moduleHistory[escort.inventory.find(m => m.type === "deceiver").id].at(-1);
  assert.ok(S.spectralField(enemy, { heading: 0, width: 2 * Math.PI }, [jammer]).jam > 0);
  const offAxis = S.spectralField(enemy, {
    heading: Math.atan2(payload.y - enemy.y, payload.x - enemy.x), width: .3 }, [jammer]);
  const onAxis = S.spectralField(enemy, {
    heading: Math.atan2(jammer.y - enemy.y, jammer.x - enemy.x), width: .3 }, [jammer]);
  assert.ok(offAxis.jam > 0, "off-axis jam still raises the sidelobe noise floor");
  assert.ok(onAxis.jamTotal > offAxis.jamTotal, "the receiver window weights incident jam before its noise cap");
  assert.equal(offAxis.jam, onAxis.jam, "this nearby jammer saturates both windows despite sidelobe rejection");
  submit(w, [{ shipIds: [escort.id], systems: { deceiver: { heading: 2.9 } } }]);
  move(w, 20);
  assert.equal(payload.flightProgress.index, 1);
  assert.equal(payload.flightProgress.transitions[0].mode, "coast");
  assert.ok(payload.flightProgress.transitions[0].time > 49 && payload.flightProgress.transitions[0].time < 51);
  assert.ok(payload.vx > velocity, "strike applies actual terminal homing force");
  S.remember(w);
  assert.ok(w.moduleHistory[driveId].at(-1).signature > S.Spectral.LAW.coldSignature);
  assert.equal(escort.systems.deceiver.effect, "jam");
});
test("contact-free gates wait for fresh receiver-local enemy range and bind once, not to a closer foreign estimate", () => {
  const w = fixture([{ drive: 1, warhead: 1, deceiver: 1 }, { drive: 1 }]), ship = w.ships[0];
  const flight = { mode: "sequence", legs: [
    { mode: "coast", until: { contactId: "any-contact", range: 1500 }, timeout: 60 },
    { mode: "strike", contactId: "gate", horizon: 60, timeout: 60 },
  ] };
  submit(w, [{ shipIds: [ship.id], flight }]);
  const observation = S.observe(w, "a");
  assert.equal(observation.contacts.length, 0);
  assert.deepEqual(S.navigation(ship, ship.flight, w.bodies, 0, []), { x: 0, y: 0 });
  const estimate = { id: "own-range", ownerId: ship.id, kind: "track", layer: 0,
    x: ship.x + 1000, y: ship.y, vx: 0, vy: 0, epoch: 0, deliveredAt: 0,
    positionSigma: .01, velocitySigma: .001 };
  const gate = ship.flight.legs[0];
  for (const bad of [
    { kind: "bearing" }, { epoch: -181 }, { epoch: 1 }, { deliveredAt: 1 }, { layer: 1 },
    { ownerId: w.ships[1].id },
  ]) assert.equal(S.flightGoal(ship, gate, w.bodies, 0, [{ ...estimate, ...bad }]).reached, false);
  assert.equal(S.flightGoal(ship, gate, w.bodies, 0, [estimate]).reached, true);
  const foreign = { ...estimate, id: "foreign", ownerId: w.ships[1].id, x: ship.x + 100 };
  S.navigation(ship, ship.flight, w.bodies, 0, [foreign, estimate]);
  assert.equal(ship.flightProgress.index, 1);
  assert.equal(ship.flightProgress.gateTarget.contactId, estimate.id);
  assert.equal(ship.flightProgress.targetBinding.contactId, estimate.id);
  assert.equal(ship.flightProgress.transitions[0].contactId, estimate.id);
  assert.equal(ship.flight.legs[1].contactId, "gate", "authored intent stays separate from the binding receipt");
  S.navigation(ship, ship.flight, w.bodies, 1, [estimate, { ...estimate, id: "closer", x: ship.x + 50 }]);
  assert.equal(ship.flightProgress.targetBindings.length, 1);
  assert.equal(ship.flightProgress.targetBinding.contactId, estimate.id);
  assert.equal(S.strikeContactId(ship, S.activeFlight(ship, ship.flight, w.bodies, 1, [estimate])), estimate.id);
});
test("v21 split strike defers selector refresh before a read-only forecast binds at nominal leg entry", () => {
  const w = fixture([{ drive: 2, warhead: 1, sensor: 1 }, { drive: 1, sensor: 1 }], 21);
  const [parent] = w.ships, childId = "a-dart-1";
  const target = track(w, parent, { x: parent.x + 180, y: parent.y, vx: 0, vy: 0 }, { id: "contact-a-1-1" });
  const moduleIds = ["drive", "warhead", "sensor"].map(type => parent.inventory.find(m => m.type === type).id);
  const command = contactId => ({ duration: 60, reconfigure: [{ kind: "separate", shipId: parent.id, moduleIds, childId }],
    groups: [{ shipIds: [childId], flight: { mode: "sequence", legs: [
      { mode: "coast", duration: 2 },
      { mode: "strike", contactId, timeout: 60, horizon: 60, onFailure: 2 },
      { mode: "burn", heading: Math.PI / 2, power: .2, duration: 1 },
    ] } }] });
  const warning = result => result.warnings?.find(w => w.shipId === childId && w.legIndex === 1 &&
    w.code === "CONTACT_GUIDANCE_REFRESH_UNSUPPORTED");
  const proposed = command("nearest-contact"), before = JSON.stringify(w);
  const validation = S.validateCommands(w, "a", proposed);
  assert.equal(validation.valid, true);
  assert.equal(warning(validation), undefined, "unbound is not a negative aperture finding");
  const precise = warning(S.validateCommands(w, "a", command(target.id), { assess: false }));
  assert.equal(precise.blocking, false);
  assert.equal(precise.receivers.find(r => r.shipId === childId).sensors[0].status, "off");
  const forecast = S.preview(w, "a", proposed, { horizon: 20 });
  const [binding] = forecast.paths.find(p => p.id === childId).targetBindings;
  assert.deepEqual([binding.selector, binding.legIndex, binding.contactId, binding.startedAt, binding.observedAt, binding.deliveredAt],
    ["nearest-contact", 1, target.id, w.time + 2, target.epoch, target.deliveredAt]);
  assert.equal(proposed.groups[0].flight.legs[1].contactId, "nearest-contact");
  assert.equal(JSON.stringify(w), before, "preview's binding is not installed and does not freshen received evidence");
});
test("public-body gates use moving ephemerides and explicit surface/centre distances, without contact evidence", () => {
  const w = fixture([{ drive: 1, warhead: 1, deceiver: 1 }]), ship = w.ships[0];
  const body = w.bodies.find(b => b.id === "planet-4-moon-1"), pose = S.bodyPose(w.bodies, body.id, 120);
  Object.assign(ship, { x: pose.x + body.radius + 500, y: pose.y, vx: 0, vy: 0 });
  const gate = { mode: "coast", until: { bodyId: body.id, range: 501 }, timeout: 600 };
  assert.equal(S.flightGoal(ship, gate, w.bodies, 120, []).reached, true);
  assert.equal(S.flightGoal(ship, { ...gate, until: { ...gate.until, reference: "center" } },
    w.bodies, 120, []).reached, false);
  assert.equal(S.flightGoal({ ...ship, layer: 1 }, gate, w.bodies, 120, []).reached, false);
  assert.throws(() => S.validateCommands(w, "a", { groups: [{ shipIds: [ship.id], flight: { mode: "sequence",
    legs: [gate, { mode: "strike", contactId: "gate", timeout: 60 }] } }] }),
  error => error.issues.some(i => i.code === "STRIKE_GATE_REQUIRED"));
  const checked = S.validateCommands(w, "a", { groups: [{ shipIds: [ship.id], flight: { mode: "sequence",
    legs: [gate, { mode: "strike", contactId: "nearest-contact", timeout: 60 }] } }] }, { assess: false });
  assert.equal(checked.valid, true);
  assert.throws(() => S.validateCommands(w, "a", { groups: [{ shipIds: [ship.id], flight: { mode: "sequence",
    legs: [{ ...gate, until: { bodyId: body.id, range: 1 }, timeout: .05 },
      { mode: "strike", contactId: "nearest-contact", timeout: 60 }] } }] }),
  error => error.issues.some(i => i.code === "PREDICTED_GOAL_TIMEOUT" && /ballistic_aim/.test(i.recovery)));
  submit(w, [{ shipIds: [ship.id], flight: { mode: "strike", contactId: "nearest-contact", horizon: 60 } }]);
  assert.deepEqual(S.navigation(ship, ship.flight, w.bodies, 0, []), { x: 0, y: 0 });
  assert.doesNotThrow(() => Play.geometry(Play.commander(S.observe(w, "a")), ship));
  const delivered = track(w, ship, { x: ship.x + 1000, y: ship.y, vx: 0, vy: 0 });
  S.navigation(ship, ship.flight, w.bodies, 0, w.intel.a.contacts);
  assert.equal(ship.flightProgress.targetBinding.selector, "nearest-contact");
  assert.equal(ship.flightProgress.targetBinding.contactId, delivered.id);
});
test("G24 public-moon ballistic aim forecasts gravity/clearance, then a cold no-contact coast binds newly delivered range", () => {
  const w = fixture([{ drive: 1, warhead: 1, deceiver: 1 }]), ship = w.ships[0];
  const body = w.bodies.find(b => b.id === "planet-4-moon-1"), pose = S.bodyPose(w.bodies, body.id, 80);
  Object.assign(ship, { x: pose.x - 240 * 80, y: pose.y + body.radius + 1000 - 100, vx: 240, vy: 0 });
  const request = { shipId: ship.id, bodyId: body.id, arriveAt: 80, burnSeconds: 15,
    offsetKm: 1000, offsetBearingRad: Math.PI / 2, toleranceKm: .01 };
  const before = S.clone(w), aimed = S.ballisticAim(w, "a", request);
  assert.equal(aimed.status, "solved");
  assert.deepEqual(Object.keys(aimed.proposal).sort(), ["boost", "coast"], "A ballistic plot does not propose a strike.");
  assert.deepEqual(w, before);
  const privateWorld = { ...w, ships: w.ships.map(s => s.side === "a" ? s : {
    id: s.id, side: s.side, get x() { throw new Error("hidden pose"); },
    get inventory() { throw new Error("hidden fit"); },
  }) };
  assert.deepEqual(S.ballisticAim(privateWorld, "a", request), aimed);
  assert.ok(aimed.arrivalMissKm < 1 && aimed.surfaceClearance.km > 990);
  assert.ok(aimed.proposal.boost.power <= 1);
  const vacuum = S.ballisticAim({ ...w, bodies: w.bodies.map(b => ({ ...b, mu: 0 })) }, "a", request);
  assert.ok(Math.abs(vacuum.proposal.boost.heading - aimed.proposal.boost.heading) > 1e-7,
    "the proposal compensates for real public gravity, not a kinematic map sketch");
  const blockedWorld = S.clone(w); blockedWorld.ships[0].y -= 1000;
  const blocked = S.ballisticAim(blockedWorld, "a", { ...request, offsetKm: 0 });
  assert.equal(blocked.status, "surface-blocked"); assert.equal(blocked.proposal, undefined);
  assert.ok(blocked.impact); assert.match(blocked.recovery, /standoff/);
  assert.equal(S.ballisticAim(w, "a", { ...request, maxPower: .01 }).status, "no-solution-in-search");
  assert.ok(Buffer.byteLength(JSON.stringify(aimed)) < 4096);
  const flight = { mode: "sequence", legs: [aimed.proposal.boost,
    { mode: "coast", until: { bodyId: body.id, range: 1800 }, timeout: 65 },
    { mode: "coast", until: { contactId: "any-contact", range: 1200 }, timeout: 60 },
    { mode: "strike", contactId: "gate", horizon: 120, timeout: 120 }] };
  const command = submit(w, [{ shipIds: [ship.id], flight }]);
  const forecast = S.preview(w, "a", command, { horizon: 90 }), path = forecast.paths.find(p => p.id === ship.id);
  assert.ok(path.payloadEmissions.rows.filter(r => r.mode === "coast").every(r => r.thrustOnSeconds === 0));
  assert.ok(!path.failure);
  assert.equal(path.payloadEmissions.unreachedLegs.at(-1).mode, "strike");
  move(w, 80);
  assert.equal(ship.flightProgress.index, 2);
  assert.ok(Math.hypot(ship.x - aimed.target.x, ship.y - aimed.target.y) < 1,
    "normal physical ship advancement agrees with the gravity-aware arrival proposal");
  assert.deepEqual(S.navigation(ship, ship.flight, w.bodies, w.time, []), { x: 0, y: 0 });
  const delivered = track(w, ship, { x: ship.x + 500, y: ship.y, vx: 0, vy: 0 });
  const force = S.navigation(ship, ship.flight, w.bodies, w.time, w.intel.a.contacts);
  assert.equal(ship.flightProgress.index, 3);
  assert.equal(ship.flightProgress.targetBinding.contactId, delivered.id);
  assert.equal(ship.flightProgress.targetBinding.at, w.time);
  assert.ok(Math.hypot(force.x, force.y) > 0, "only the terminal phase starts guidance thrust");
  const view = Play.commander(S.observe(w, "a")), own = view.own.find(s => s.id === ship.id);
  assert.equal(Play.terminalReadiness(view, own).targetBinding.contactId, delivered.id);
});
test("G24 burn/coast/orbit payload preview exposes sustained guided burns in the compact review", () => {
  const w = fixture([{ drive: 1, warhead: 1, deceiver: 1 }]), ship = w.ships[0];
  const command = { groups: [{ shipIds: [ship.id], flight: { mode: "sequence", legs: [
    { mode: "burn", heading: 0, power: 1, duration: 15 }, { mode: "coast", duration: 45 },
    { mode: "orbit", bodyId: "planet-4-moon-1", altitude: 400, timeout: 600 },
  ] } }] };
  const forecast = S.preview(w, "a", command, { horizon: 100 }), path = forecast.paths.find(p => p.id === ship.id);
  const orbit = path.payloadEmissions.rows.find(r => r.mode === "orbit");
  assert.ok(orbit.thrustOnSeconds >= 30);
  assert.equal(orbit.exposureWarning.code, "POWERED_PAYLOAD_APPROACH");
  assert.match(orbit.exposureWarning.message, /drives burn for \d+s/);
  assert.match(orbit.exposureWarning.evidence, /unknown/);
  const compact = Play.compactAgentPreview(forecast), summary = Play.previewSummary({ forecast: compact });
  assert.ok(summary.warnings.rows.some(w => w.code === "POWERED_PAYLOAD_APPROACH" && /not a cold coast/.test(w.message)));
  assert.equal(path.payloadEmissions.rows.find(r => r.mode === "coast").exposureWarning, undefined);
});
test("G23 a complete boost/coast/terminal plot forecasts actual cold drive bands and target-facing concealment", () => {
  const w = fixture([{ drive: 1, warhead: 1, deceiver: 1 }]), ship = w.ships[0], enemy = w.ships.find(s => s.side === "b");
  Object.assign(ship, { vx: 30 }); Object.assign(enemy, { x: ship.x + 1800, y: ship.y, vx: 0 });
  track(w, ship, enemy);
  const command = { groups: [{ shipIds: [ship.id], flight: { mode: "sequence", legs: [
    { mode: "burn", heading: 0, power: 1, duration: 2 },
    { mode: "coast", until: { contactId: "target", range: 300, maneuverDeltaV: 1 }, timeout: 80 },
    { mode: "strike", contactId: "target", horizon: 60, timeout: 60 },
  ] }, systems: { deceiver: { mode: "track", targetId: "target", width: .15, effect: "conceal",
    signalTargetId: "self", concealBands: ["drive", "warhead", "deceiver"] } } }] };
  Commands.validate(command, Commands.command);
  assert.equal(S.validateCommands(w, "a", command).valid, true);
  const before = S.clone(w), preview = S.preview(w, "a", command, { horizon: 80 });
  assert.deepEqual(w, before);
  const path = preview.paths.find(p => p.id === ship.id), rows = path.payloadEmissions.rows;
  const coast = rows.find(row => row.legIndex === 1), strike = rows.find(row => row.legIndex === 2 && row.mode === "strike");
  assert.equal(coast.thrustOnSeconds, 0); assert.ok(coast.thrustOffSeconds > 40);
  assert.ok(strike.thrustOnSeconds > 0);
  assert.equal(coast.ownBands.find(row => row.band === "drive").activity, "cold-baseline");
  assert.match(coast.ownBands.find(row => row.band === "deceiver").activity, /configured-activity/);
  assert.equal(coast.concealment[0].through.rows[0].coverage, "within");
  assert.equal(coast.concealment[0].through.rows[0].contactId, "target");
  const compact = Play.compactAgentPreview(preview);
  assert.equal(compact.paths.find(p => p.id === ship.id).payloadEmissions.sampleAccess.facet, "emissions");
});
test("G23 maneuver-triggered cold coast requires a newer original measurement and known velocity uncertainty", () => {
  for (const uncertainty of [.01, null]) {
    const w = fixture([{ drive: 1, warhead: 1, deceiver: 1 }]), ship = w.ships[0], enemy = w.ships.find(s => s.side === "b");
    Object.assign(enemy, { x: ship.x + 10000, vx: 0 });
    track(w, ship, enemy, { velocitySigma: uncertainty });
    submit(w, [{ shipIds: [ship.id], flight: { mode: "sequence", legs: [
      { mode: "coast", until: { contactId: "target", range: 100, maneuverDeltaV: 1 }, timeout: 60 },
      { mode: "strike", contactId: "target", timeout: 60 },
    ] } }]);
    S.activeFlight(ship, ship.flight, w.bodies, w.time, w.intel.a.contacts);
    w.time = 10;
    track(w, ship, enemy, { velocitySigma: uncertainty, vx: 5, measurementEpoch: 0 });
    assert.equal(S.activeFlight(ship, ship.flight, w.bodies, w.time, w.intel.a.contacts).mode, "coast",
      "A later relay/state epoch does not become a fresh maneuver measurement.");
    w.time = 20;
    track(w, ship, enemy, { velocitySigma: uncertainty, vx: 1.02, measurementEpoch: 20 });
    assert.equal(S.activeFlight(ship, ship.flight, w.bodies, w.time, w.intel.a.contacts).mode, "coast",
      "A new estimate within combined 3sigma of the threshold does not open the gate.");
    w.time = 30;
    track(w, ship, enemy, { velocitySigma: uncertainty, vx: 5, measurementEpoch: 30 });
    assert.equal(S.activeFlight(ship, ship.flight, w.bodies, w.time, w.intel.a.contacts).mode,
      uncertainty === null ? "coast" : "strike");
  }
});

test("range gates wait for receiver-local fresh ranged evidence and timeout without starting strike", () => {
  for (const kind of ["bearing", "remote-only", "stale", "wrong-layer", "future"]) {
    const w = fixture([{ drive: 1, capture: 1, warhead: 1 }]), ship = w.ships[0], enemy = w.ships.find(s => s.side === "b");
    Object.assign(enemy, { x: ship.x + (["wrong-layer", "future"].includes(kind) ? 1000 : 100), vx: 10 });
    const c = track(w, ship, enemy, kind === "bearing" ? { kind: "bearing" } : {});
    if (kind === "remote-only") {
      c.ownerId = "a-reserve";
      ship.receivedIntel.contacts = {};
    }
    if (kind === "stale") { c.epoch = c.measurementEpoch = -200; ship.receivedIntel.contacts = { target: { ...c } }; }
    submit(w, [{ shipIds: [ship.id], flight: { mode: "sequence", legs: [
      { mode: "coast", until: { contactId: "target", range: 200 }, timeout: 2 },
      { mode: "strike", contactId: "target", timeout: 30 },
    ] } }]);
    if (kind === "wrong-layer" || kind === "future") {
      Object.assign(c, { x: ship.x + 100 }, kind === "wrong-layer" ? { layer: 1 } : { epoch: 10, deliveredAt: 10, measurementEpoch: 10 });
      ship.receivedIntel.contacts = { target: { ...c } };
      assert.deepEqual(S.navigation(ship, ship.flight, w.bodies, 3, [c]), { x: 0, y: 0 });
    } else move(w, 3);
    assert.equal(ship.flightProgress.status, "failed", kind);
    assert.equal(ship.flightProgress.failure.code, "GOAL_TIMEOUT");
    assert.equal(ship.flightProgress.index, 0);
    assert.equal(ship.interceptPlan, undefined);
  }
});

test("picket auto-engages an incoming delivered contact and concealment tracks its bearing", async () => {
  const w = fixture(), picket = w.ships[1], enemy = w.ships.find(s => s.side === "b");
  Object.assign(enemy, { x: picket.x + 500, y: picket.y + 100, vx: -1 });
  track(w, picket, enemy);
  submit(w, [{ shipIds: [picket.id], systems: {
    laser: { enabled: true, mode: "auto", priority: "time-to-impact", width: Math.PI * 2 },
    deceiver: { mode: "track", targetId: "target", width: .2, effect: "conceal", signalTargetId: "self",
      concealBands: ["sensor", "laser", "deceiver"] },
  } }]);
  S.remember(w);
  const d = picket.inventory.find(m => m.type === "deceiver");
  const emitted = w.moduleHistory[d.id].at(-1);
  assert.ok(Math.abs(emitted.effects[0].heading - Math.atan2(100, 500)) < 1e-8);
  const receiver = { side: "b", x: enemy.x, y: enemy.y }, aperture = { heading: Math.atan2(-100, -500), width: .4 };
  const field = S.spectralField(receiver, aperture, [emitted]);
  assert.ok(field.targets.get(picket.id).T[S.Spectral.bandOf("laser")] < 1);
  const unprotected = S.spectralField({ ...receiver, y: enemy.y + 1000 }, aperture, [emitted]);
  assert.equal(unprotected.targets.has(picket.id), false);
  await B.enter(w, S, [[picket.id, enemy.id]]);
  await B.advance(w, S, 2);
  assert.ok(w.events.some(e => e.type === "combat-fire" && e.shipId === picket.id));
});

test("hunter explicitly approaches its delivered target while keeping concealment pointed at that contact", () => {
  const w = fixture(), hunter = w.ships[1], enemy = w.ships.find(s => s.side === "b");
  Object.assign(enemy, { x: hunter.x + 3000, y: 800, vx: 10 });
  const c = track(w, hunter, enemy);
  submit(w, [{ shipIds: [hunter.id], flight: { mode: "intercept", profile: "least-time",
    contactId: c.id, range: 1000, horizon: 300 },
    systems: { laser: { enabled: true, mode: "track", targetId: c.id },
      deceiver: { mode: "track", targetId: c.id, width: .2, effect: "conceal", signalTargetId: "self",
        concealBands: ["drive", "laser", "deceiver"] } } }]);
  move(w, 150);
  assert.equal(hunter.interceptPlan.execution.complete, true);
  assert.equal(hunter.interceptPlan.execution.terminalReason, "entered-weapon-range");
  assert.equal(hunter.systems.laser.targetId, c.id);
  S.remember(w);
  const emitted = w.moduleHistory[hunter.inventory.find(m => m.type === "deceiver").id].at(-1);
  assert.equal(emitted.effects[0].effect, "conceal");
  assert.ok(Number.isFinite(emitted.effects[0].heading));
});

test("off-angle passive reports relay and cross-fix a receiver-local ranged track in v18", async t => {
  const w = fixture([{ drive: 1, capture: 1, sensor: 1 }, { drive: 1, sensor: 1 }]);
  const [main, probe] = w.ships, enemy = w.ships.find(s => s.side === "b");
  Object.assign(enemy, { x: main.x + 20000, y: 0 });
  Object.assign(probe, { x: enemy.x, y: enemy.y + 20000 });
  for (const ship of [main, probe]) submit(w, [{ shipIds: [ship.id], systems: {
    sensor: { mode: "fixed", active: false, heading: Math.atan2(enemy.y - ship.y, enemy.x - ship.x), width: .05 },
  } }]);
  S.applyCommands(w, "b", { groups: [{ shipIds: [enemy.id],
    flight: { mode: "burn", heading: 0, power: 1, duration: 20 }, systems: {
    sensor: { mode: "fixed", active: true, heading: Math.PI, width: Math.PI * 2 },
  } }] });
  S.remember(w);
  await B.enter(w, S, [[main.id, enemy.id], [probe.id, enemy.id]]);
  await B.advance(w, S, 60);
  F.advance(w, S, w.tacticalFrame);
  const contacts = S.observe(w, "a").contacts.filter(c => c.ownerId === main.id);
  assert.ok(contacts.length, "main receives detections");
  assert.ok(contacts.some(c => c.origin?.observerId === probe.id ||
    c.sourceId === probe.id || c.lineage?.some(o => o.observerId === probe.id)),
  JSON.stringify({ contacts: w.tacticalFrame.contacts.map(c => ({ id: c.id, ownerId: c.ownerId, kind: c.kind, sourceId: c.sourceId, origin: c.origin, lineage: c.lineage })),
    sensors: w.tacticalFrame.bodies.filter(b => [probe.id, enemy.id].includes(b.id)).map(b => ({ id: b.id, x: b.x, y: b.y, sensor: b.orders.sensor })) }));
  t.diagnostic(JSON.stringify({ ranged: contacts.filter(c => c.kind === "track").length,
    bearingOnly: contacts.filter(c => c.kind === "bearing").length }));
  const projected = Play.commander(S.observe(w, "a"));
  assert.ok(projected.contacts.length > 0);
  assert.ok(contacts.some(c => c.kind === "track" && c.crossFix?.status === "localized"));
  const fix = contacts.find(c => c.kind === "track" && c.crossFix?.status === "localized");
  const errorKm = Math.hypot(fix.x - enemy.x, fix.y - enemy.y);
  assert.ok(errorKm <= 3 * fix.positionSigma);
  t.diagnostic(JSON.stringify({ errorKm, sigmaKm: fix.positionSigma, errorOverSigma: errorKm / fix.positionSigma, at: w.time }));
});

test("captain station authority and a deterministic picket response sustain station without resetting clocks", async () => {
  const w = fixture(), [lead, picket] = w.ships;
  const station = { mode: "station", shipId: lead.id, offset: { x: 3000, y: 0 } };
  const program = { ...Captains.standingOrders(), orders: "Hold the assigned offset and engage incoming contacts.",
    authority: { flightModes: ["station", "coast"], systems: ["laser", "sensor", "deceiver"] },
    responses: [{ id: "picket", when: "orders", description: "Maintain the assigned screen.",
      orders: { flight: station, systems: { laser: { enabled: true, mode: "auto", priority: "time-to-impact" } } } }] };
  submit(w, [{ shipIds: [picket.id], captain: program }]);
  const runtime = Captains.createRuntime();
  F.advance(w, S); move(w, 1);
  await Captains.review(w, S, runtime);
  assert.equal(picket.flight.mode, "station", JSON.stringify({ friendly: picket.receivedIntel.friendly, last: picket.captain.lastDecision, events: w.events.slice(-4) }));
  move(w, 60);
  const revision = picket.flightRevision;
  await Captains.review(w, S, runtime);
  assert.equal(picket.flightRevision, revision);
  assert.ok(Math.hypot(picket.x - lead.x - 3000, picket.y - lead.y) < 10);
  const packet = { ...Captains.observation(w, S, picket), standingOrders: program };
  const task = { kind: "propose", orders: { flight: { mode: "station", contactId: "target", offset: { x: 0, y: 20000 } } } };
  assert.doesNotThrow(() => Captains.authorize(task, packet));
  assert.throws(() => Captains.authorize({ kind: "propose", orders: { flight: {
    mode: "strike", contactId: "target" } } }, packet), { code: "CAPTAIN_AUTHORITY" });
});

test("native tactical guidance follows only its selected delivered friendly navigation after a nonzero-time boundary", async () => {
  const w = fixture(), [lead, picket] = w.ships, enemy = w.ships.find(s => s.side === "b");
  move(w, 60);
  picket.x += 200;
  submit(w, [{ shipIds: [picket.id], flight: { mode: "station", shipId: lead.id, offset: { x: 3000, y: 0 } } }]);
  S.remember(w);
  await B.enter(w, S, [[picket.id, enemy.id]]);
  await B.advance(w, S, 60);
  const restored = await restoreBoundary(w);
  await B.advance(w, S, 60);
  await B.advance(restored, S, 60);
  assert.deepEqual(restored.ships, w.ships, "restored native guidance retains the station and its receiver navigation");
  assert.ok(Math.hypot(picket.x - lead.x - 3000, picket.y - lead.y) < 10,
    JSON.stringify({ lead: [lead.x, lead.y], picket: [picket.x, picket.y], progress: picket.flightProgress }));
  assert.equal(picket.flightProgress.status, "station-keeping");
});

for (const fuseRadius of [undefined, 4]) test(`separated cold payload uses ${fuseRadius === undefined ?
  "the default v18 closest-approach trigger" : "an explicit 4 km fuse radius"} in a production rollout`, async () => {
  const w = fixture([{ drive: 2, capture: 1, warhead: 1, deceiver: 1, sensor: 1 }]);
  const parent = w.ships[0], enemy = w.ships.find(s => s.side === "b");
  // Isolate closest approach beyond 6 km; distinguish the explicit 4 km radius from that backstop.
  const targetOffset = fuseRadius === undefined ? 8 : 5;
  parent.vx = 30;
  Object.assign(enemy, { x: parent.x + 600, y: parent.y + targetOffset, vx: 10, vy: 0 });
  track(w, parent, { ...enemy, y: parent.y });
  const moduleIds = ["drive", "warhead", "deceiver"].map(type => parent.inventory.find(m => m.type === type).id);
  submit(w, [{ shipIds: ["a-dart"], flight: { mode: "sequence", legs: [
    { mode: "coast", until: { contactId: "target", range: 200 }, timeout: 45 },
    { mode: "strike", contactId: "target", horizon: 60, timeout: 60,
      ...(fuseRadius === undefined ? {} : { fuseRadius }) },
  ] }, systems: { deceiver: { mode: "track", targetId: "target", width: .3, effect: "conceal", signalTargetId: "self",
    concealBands: ["drive", "warhead", "deceiver"] } } }],
  { reconfigure: [{ kind: "separate", shipId: parent.id, childId: "a-dart", moduleIds }] });
  await S.advance(w, 60);
  const dart = w.ships.find(s => s.id === "a-dart");
  assert.equal(S.observe(w, "a").rules.fusePolicy, "strike-armed-v1");
  assert.equal(dart.interceptPlan.fuseMode, fuseRadius === undefined ? "closest-approach" : "fixed-radius");
  assert.ok(dart.flightProgress.transitions.some(t => t.mode === "coast" && t.time > 19 && t.time < 21));
  assert.equal(dart.interceptPlan.execution.terminalReason,
    fuseRadius === undefined ? "detonation-commanded" : "reached-fuse-range");
  assert.equal(w.events.some(e => e.type === "combat-blast"), fuseRadius === undefined,
    "closest approach detonates despite an 8 km offset; a sensed 4 km fuse does not trigger at 5 km");
  assert.equal(dart.alive, fuseRadius !== undefined);
  assert.equal(enemy.alive, fuseRadius !== undefined);
});

for (const tactic of ["probe", "hunter", "payload"]) test(`captain prepared ${tactic} orders execute through ordinary authority and safety`, async () => {
  const w = fixture([{ drive: 1, capture: 1 }, { drive: 1, sensor: 1, deceiver: 1, laser: 1, warhead: 1 }]);
  const ship = w.ships[1];
  track(w, ship, { x: ship.x + (tactic === "payload" ? 1000 : 3000), y: ship.y, vx: ship.vx, vy: 0 });
  const flight = tactic === "probe" ?
    { mode: "station", contactId: "target", offset: { x: 0, y: 20000 } } : tactic === "hunter" ?
      { mode: "intercept", contactId: "target", profile: "least-time", range: 1000, horizon: 180 } :
      { mode: "sequence", legs: [
        { mode: "coast", until: { contactId: "target", range: 4000 }, timeout: 60 },
        { mode: "strike", contactId: "target", horizon: 180, timeout: 180 },
      ] };
  const program = { ...Captains.standingOrders(), orders: `${tactic} task`,
    authority: { flightModes: tactic === "payload" ? ["sequence", "coast", "strike"] : [flight.mode],
      systems: ["deceiver"], communicate: false, separate: false, moduleMissions: false, amendOrders: false },
    responses: [{ id: tactic, when: "orders", description: `${tactic} response`, orders: { flight,
      systems: { deceiver: { mode: "track", targetId: "target", width: .3, effect: "conceal", signalTargetId: "self" } } } }] };
  submit(w, [{ shipIds: [ship.id], captain: program }]);
  move(w, 1);
  await Captains.review(w, S, Captains.createRuntime());
  assert.equal(ship.flight.mode, flight.mode, JSON.stringify(ship.captain.lastDecision));
  move(w, 60);
  if (tactic === "probe") assert.ok(ship.y > 50);
  else assert.ok(ship.vx > 10, "the captain's installed guidance changes the hull's motion");
  assert.equal(ship.systems.deceiver.targetId, "target");
});

test("unknown fuse options and malformed radii/gates fail explicitly", () => {
  Commands.validate({ mode: "strike", contactId: "target", fuseRadius: 4 }, Commands.flight);
  assert.throws(() => Commands.validate({ mode: "strike", contactId: "target", fuseRadius: 13 }, Commands.flight),
    e => e.issues.some(i => i.path === "input.fuseRadius"));
  assert.throws(() => Commands.validate({ mode: "strike", contactId: "target", trigger: "closest-approach" }, Commands.flight),
    e => e.issues.some(i => i.path === "input.trigger"));
  assert.throws(() => Commands.validate({ mode: "sequence", legs: [
    { mode: "coast", until: { contactId: "target", range: 100 } },
  ] }, Commands.flight), e => e.issues.some(i => i.path === "input.legs[0].timeout"));
});
