"use strict";
const test = require("node:test"), assert = require("node:assert/strict");
const P = require("../play-state.js"), G = require("../game-model.js"), C = require("../combat-model.js");
function observation() {
  const systems = G.defaultOrders();
  return { time: 600, phase: "planning", turn: 20, side: "a", rules: { version: 21 },
    commandLimits: { defaultDuration: 60 }, bodies: [{ id: "site", layer: 0, x: 0, y: 0 }],
    publicRelicSites: [{ bodyId: "site" }],
    own: [{ id: "a-1", alive: true, x: 0, y: 0, layer: 0, flight: { mode: "coast" }, systems,
      inventory: [{ id: "laser", type: "laser", hp: 10 }, { id: "shield", type: "shield", hp: 10 }] }],
    contacts: [] };
}
function reports(o) {
  const common = { kind: "track", layer: 0, x: 100, y: 0, vx: 0, vy: 0, epoch: 600, positionSigma: 1,
    velocitySigma: .1, observations: 3, ownerId: "a-1", deliveredAt: 600,
    observationId: "shared", weaponEvidence: { designationEligible: true } };
  o.contacts = Array.from({ length: 113 }, (_, i) => ({ ...common, id: `address-${i}`,
    measurementEpoch: i < 12 ? 600 - i / 2 : i < 43 ? 500 : 100,
    lineage: Array.from({ length: 201 }, (_, j) => ({ observerId: "a-1", trackId: `origin-${j}` })),
    aliases: Array.from({ length: 37 }, (_, j) => `old-${j}`) }));
  o.contacts.push({ ...common, id: "stale-near-site", observationId: "old", measurementEpoch: 0 });
}
function jammedObservation() {
  const o = observation(), ship = o.own[0];
  o.time = 147.5;
  o.rules = { version: 21, sensing: { minSNR: .08, signalScale: 2000000, sensorPower: 10,
    reflection: .20833333333333334, moduleCrossSection: .18, activeReferenceKm: 150,
    maxGain: 8, gainFloorWidth: .05, targeterDuty: .85 } };
  ship.inventory.push({ id: "sensor", type: "sensor", hp: 35 }, { id: "drive", type: "drive", hp: 18 });
  ship.systems.sensor = { mode: "track", targetId: "shooter", active: true, width: Math.PI / 4,
    schedule: { period: 2, duty: 1, phase: 0 } };
  ship.fireControl = { startTime: 135.75, endTime: 147.5, pulsesEmitted: 0, targets: [] };
  const measured = { ownerId: ship.id, sensorSourceId: ship.id, sourceId: ship.id, kind: "bearing",
    layer: 0, bearingSigma: .01, channel: "scout", deliveredAt: 147,
    measurement: { epoch: 146.75, sourceId: ship.id, sensorModuleIds: ["sensor"] } };
  o.contacts = [{ ...measured, id: "shooter", bearing: 0, measuredNoise: 16,
    observationId: "shot", bands: { laser: { state: "present", epoch: 146.75 } } },
  { ...measured, id: "jam-bearing", bearing: .2, measuredNoise: 1, observationId: "jam",
    bands: { deceiver: { state: "present", epoch: 146.75 } } }];
  return o;
}
function g38Observation() {
  const o = observation(), ship = o.own[0];
  Object.assign(o, { time: 144.25, timeRemaining: 1205.75, turn: 6, rules: { version: 21, shieldCapacity: 130 } });
  Object.assign(o.bodies[0], { vx: -29.86, vy: -6.31, radius: 99, mu: 1 });
  const body = o.bodies[0];
  Object.assign(ship, { x: 6000, y: 0, vx: body.vx - 75.52 * Math.cos(2.107),
    vy: body.vy - 75.52 * Math.sin(2.107), mass: 11,
    flight: { mode: "station", bodyId: body.id, offset: { x: 2000, y: 500 } } });
  ship.inventory = [...Array.from({ length: 8 }, (_, i) => ({ id: `drive-${i}`, type: "drive", hp: 18, maxHp: 18 })),
    { id: "shield", type: "shield", hp: 35, shieldCharge: 0 }, { id: "sensor", type: "sensor", hp: 35 },
    { id: "warhead", type: "warhead", hp: 10 }];
  return o;
}
test("G40 coalesced 41/42 lookup supplies exact receiver-valid cues without choosing or merging hypotheses", () => {
  const o = observation(), ship = o.own[0];
  o.time = 127.75; o.side = "b"; ship.id = "b-1";
  ship.inventory.push({ id: "b-1:sensor-1", type: "sensor", hp: 35 });
  o.contacts = [41, 42].map((n, i) => ({ id: `contact-b-1-${n}`, ownerId: ship.id,
    origin: { observerId: ship.id, trackId: `contact-b-1-${n}` },
    lineage: [{ observerId: ship.id, trackId: `contact-b-1-${n === 41 ? 42 : 41}` }],
    mergedFrom: ["contact-b-1-41", "contact-b-1-42"], kind: "track", layer: 0,
    x: 1900, y: i * 2, vx: 0, vy: 0, epoch: 127.75, measurementEpoch: 126.75 + i * .5,
    deliveredAt: 127.6, positionSigma: 2, velocitySigma: .1, observations: 3 }));
  const view = P.commander(o), fleetId = 'fleet:["b-1","contact-b-1-41"]';
  const lookup = P.inspect(view, { kind: "contact", id: fleetId, shipId: ship.id, facet: "lookup" });
  const row = lookup.data.rows[0];
  assert.equal(row.address, null, "A shared fleet alias still must not choose one of two local hypotheses.");
  assert.deepEqual(row.acceptedForms.sort(), ['receiver:["b-1","contact-b-1-41"]', 'receiver:["b-1","contact-b-1-42"]']);
  const Commands = require("../play-commands.js");
  for (const address of row.acceptedForms) {
    const localId = require("../contact-targeting.js").parseReference(address).localId;
    const inspected = P.inspect(view, { kind: "contact", id: address, facet: "full" });
    assert.equal(inspected.data.length, 1); assert.equal(inspected.data[0].id, localId);
    for (const targetId of [address, localId]) {
      const input = Commands.compose({ phase: "orders", command: {} }, { shipId: ship.id,
        patch: { sensorCue: { moduleId: "b-1:sensor-1", targetId } } }, o);
      const result = P.resolveReceiverDesignations(view, input.command);
      assert.deepEqual(result.unresolved, []);
      assert.equal(result.command.groups[0].systems.sensor.targetId, localId);
    }
    assert.equal(P.resolveReceiverContact(view, address, "another-hull").contact, null);
  }
  const unresolved = P.resolveReceiverDesignations(view, { groups: [{ shipIds: [ship.id],
    systems: { sensor: { mode: "track", targetId: fleetId } } }] });
  assert.equal(unresolved.unresolved[0].code, "FLEET_DESIGNATION_AMBIGUOUS");
  assert.deepEqual(unresolved.unresolved[0].acceptedForms, row.acceptedForms);
  assert.match(unresolved.unresolved[0].recovery, /acceptedForms/);
});
test("G38 Lance braking bounds use body-relative velocity and never certify station arrival or a later strike", () => {
  const o = g38Observation(), ship = o.own[0];
  const Commands = require("../play-commands.js");
  const { orders } = require("../order-tool-registry.cjs").planning({ commitFields: {}, duration: Commands.command.properties.duration });
  let r = P.inspect(P.commander(o), { kind: "flight", id: ship.id, facet: "feasibility" },
    { flightRecipe: (at, id, preset) => orders.flightRecipe(at, id, undefined, preset) }).data.rows[0];
  assert.equal(r.frame, "body-relative:site");
  assert.equal(r.braking.relativeSpeedKmS, 75.52);
  assert.equal(r.braking.ratedAccelerationKmS2, .8);
  assert.equal(r.braking.minimumBrakingSeconds, 93.775, "station's .5km/s tolerance is explicit");
  assert.equal(r.braking.minimumBrakingDistanceKm, 3564.388);
  assert.equal(r.assessment, "braking-bound-fits; position/guidance-unproven");
  assert.equal(r.recipe.tool, orders.name);
  assert.equal(orders.decode(r.recipe.arguments).steps[0].patch.flight.mode, "station");
  assert.equal(orders.decode(r.recipe.arguments).steps[0].patch.flight.brakeFirst, true);
  const repacked = structuredClone(ship);
  repacked.mass = 100;
  for (const m of repacked.inventory) m.mass = 1;
  assert.equal(require("../play-commands.js").brakingEstimate(repacked, o.bodies[0]).ratedAccelerationKmS2, .8,
    "complete physical module masses override a pre-transfer hull scalar");
  o.contacts = [{ id: "target", ownerId: ship.id, kind: "track", layer: 0, x: 9000, y: 0,
    vx: 0, vy: 0, epoch: o.time, measurementEpoch: o.time, deliveredAt: o.time, positionSigma: 2 }];
  ship.flight = { mode: "strike", contactId: "target", horizon: 1, armRange: 100 };
  r = P.flightFeasibility(P.commander(o), ship).rows[0];
  assert.equal(r.arming.status, "optimistic-bound-misses-window");
  assert.match(r.arming.assumptions, /fresh delivered range/);
  ship.flight = { mode: "sequence", legs: [{ mode: "burn", heading: 0, power: 1, duration: 10 }, ship.flight] };
  assert.equal(P.flightFeasibility(P.commander(o), ship).rows[0].arming.status, "staged-start-unforecast");
  ship.flight = ship.flight.legs[1]; o.contacts[0].measurementEpoch = o.time - 181;
  assert.equal(P.flightFeasibility(P.commander(o), ship).rows[0].arming.optimisticSecondsToArmRange, null);
});
test("G38 shield urgency measures complete own debits and flags depletion before a compatible intervention, never a survival forecast", () => {
  const o = g38Observation(), ship = o.own[0];
  o.turnReport = { startTime: 130.25, endTime: 144.25, ships: { [ship.id]: { counts: { "combat-shield": 2 } } } };
  o.events = [131, 143].map(at => ({ type: "combat-shield", shipId: ship.id, at, energy: 48 }));
  const view = P.commander(o);
  const context = { draft: { hash: "draft" }, guidedManeuvers: [{ shipId: ship.id, snapshotId: P.snapshot(view),
    draftHash: "draft", goalAt: 393.45, status: "conditional-goal" }] };
  let r = P.shieldUrgency(view, ship, context);
  assert.equal(r.debitRatePerSecond, 6.857);
  assert.equal(r.conditionalSecondsToEmpty, 0);
  assert.equal(r.intervention.secondsFromNow, 249.2);
  assert.equal(r.warning.code, "SHIELD_EMPTY_BEFORE_INTERVENTION");
  assert.match(r.assumptions, /without recharge.*destruction prediction.*Independent banks/);
  ship.inventory.find(m => m.type === "shield").shieldCharge = 10;
  r = P.shieldUrgency(view, ship, context);
  assert.equal(r.status, "depletion-before-intervention");
  assert.ok(r.conditionalSecondsToEmpty < 2);
  o.events.pop();
  assert.equal(P.shieldUrgency(view, ship, context).debitRatePerSecond, null, "truncated receipts are not extrapolated");
  context.draft.hash = "changed";
  assert.equal(P.shieldUrgency(view, ship, context).intervention.at, undefined, "another draft cannot supply the ETA");
  ship.inventory.find(m => m.type === "shield").shieldCharge = 0;
  const brief = P.decisionBriefing(view, context).decisionBrief;
  assert.ok([brief.mustSee, ...(brief.alsoMustSee || [])].some(w => w.code === "SHIELD_RESERVE_EMPTY"));
});
test("G38 crisis is bounded, keeps original threat age and links the effective-control receipt without duplicating writers", () => {
  const o = g38Observation(), ship = o.own[0];
  o.contacts = Array.from({ length: 1000 }, (_, i) => ({ id: `c-${i}`, ownerId: ship.id, kind: "track", layer: 0,
    x: 10000 + i, y: 0, vx: 0, vy: 0, epoch: o.time, measurementEpoch: 20,
    deliveredAt: 144, positionSigma: 3 }));
  const view = P.commander(o), result = P.inspect(view, { kind: "ship", id: ship.id, facet: "crisis" }).data;
  assert.ok(Buffer.byteLength(JSON.stringify(result)) < 12000);
  assert.equal(result.threats.omitted, 997);
  assert.equal(result.threats.rows[0].ageSeconds, 124.25);
  assert.equal(result.effectiveWriters.receipt.facet, "captain-timeline");
  assert.equal(P.inspect(view, result.effectiveWriters.receipt).data[0].purpose, "effective-control-receipt");
  assert.equal(result.effectiveWriters.fields.facet, "effective-orders");
  assert.match(result.route.qualification, /No compatible saved/);
  assert.equal(result.urgency.conditionalSecondsToEmpty, 0);
});
test("G38 experiment facts preserve unknown first ranges and measure realized own-reference separation, with paged detail", () => {
  const o = g38Observation(), ship = o.own[0];
  ship.receivedIntel = { experimentFacts: { firstDetection: { observedAt: 61.1, deliveredAt: 61.45,
    kind: "bearing", estimatedRangeKm: null }, firstRangedFix: { observedAt: 69, deliveredAt: 69.35, estimatedRangeKm: 1900 } } };
  ship.fireLedger = { firstFireAt: 72.75 };
  o.own.push({ id: "reference", layer: 0, x: 5000, y: 0, inventory: [] });
  let view = P.commander(o), args = { kind: "ship", id: ship.id, facet: "experiments", referenceId: "reference" };
  const facts = P.inspect(view, args).data;
  assert.equal(facts.firstDetection.estimatedRangeKm, null);
  assert.equal(facts.firstOwnShot.estimatedRangeKm, null);
  assert.equal(facts.firstOwnShot.at, 72.75);
  assert.equal(facts.separation.rangeKm, 1000);
  const rows = []; args.facet = "experiment-detail";
  do { const page = P.inspect(view, args).data; rows.push(...page.rows); args = page.next; } while (args);
  assert.deepEqual(rows.map(r => r.kind), ["firstDetection", "firstRangedFix", "firstOwnShot", "separation"]);
  assert.throws(() => P.inspect(view, { kind: "ship", id: ship.id, facet: "experiments", referenceId: "hidden-enemy" }),
    e => e.issues?.[0]?.path === "referenceId");
});
test("G37 per-contact acquisition keeps own aperture noise distinct from a relayed bright bearing and unknown echo", () => {
  const o = jammedObservation(), ship = o.own[0];
  o.time = 723.75; ship.systems.sensor.targetId = "relayed";
  o.contacts.splice(1, 1);
  o.contacts[0].measurement.epoch = 649.25; o.contacts[0].deliveredAt = 649.6;
  o.contacts.push({ id: "relayed", ownerId: ship.id, sourceId: "a-probe", sensorSourceId: "a-probe",
    kind: "bearing", layer: 0, channel: "scout", bearing: 0, bearingSigma: .000500009,
    measurement: { epoch: 723.25, sourceId: "a-probe", sensorModuleIds: ["probe-sensor"] },
    deliveredAt: 723.606, measuredSNR: 118.410474, measuredNoise: 1 });
  const before = JSON.stringify(o);
  const read = () => P.inspect(P.commander(o), { kind: "contact", id: "relayed", shipId: ship.id, facet: "acquisition" });
  const result = read(), row = result.data[0];
  assert.equal(row.beam.inBeam, true);
  assert.equal(row.lastOwnActiveAttempt.snr, null, "A relayed passive SNR cannot become own echo SNR.");
  assert.equal(row.receiverNoise.multiple, 16); assert.equal(row.receiverNoise.ageSeconds, 74.5);
  assert.equal(row.receiverNoise.freshness, "stale");
  assert.equal(row.reference.targetRangeKm, null); assert.equal(row.reference.range3SigmaKm, null);
  assert.ok(row.reference.burnThroughKm > 0);
  assert.ok(Math.abs(row.reference.assumedCrossSection - 1.44) < 1e-12);
  assert.equal(JSON.stringify(o), before);
  assert.ok(Buffer.byteLength(JSON.stringify(result)) <= 4096);
  ship.systems.sensor.targetId = "shooter"; o.contacts.at(-1).bearing = .722;
  const missed = read().data[0];
  assert.equal(missed.beam.inBeam, false);
  assert.equal(missed.dominantBlocker, "delivered-estimate-outside-beam");
  assert.deepEqual(missed.recovery[0].correctiveCall.patch.sensorCue, { moduleId: "sensor", targetId: "relayed" });
  o.contacts[0].sourceId = o.contacts[0].sensorSourceId = "foreign";
  assert.equal(read().data[0].receiverNoise.multiple, null, "Another receiver's floor is not this aperture's floor.");
});
test("G37 old bearing 58 has no invented active SNR; a recorded own targeter measurement retains its threshold and epoch", () => {
  const o = jammedObservation(), ship = o.own[0];
  o.time = 903.75; ship.systems.sensor.targetId = "58";
  o.contacts = [{ id: "58", ownerId: ship.id, sourceId: ship.id, sensorSourceId: ship.id, kind: "bearing", layer: 0,
    channel: "scout", bearing: -2.125426524, bearingSigma: .002309401, deliveredAt: 783.6,
    measuredSNR: .2332252866, measuredNoise: 1,
    measurement: { epoch: 783.25, sourceId: ship.id, sensorModuleIds: ["sensor"] } }];
  const read = () => P.inspect(P.commander(o), { kind: "contact", id: "58", shipId: ship.id, facet: "acquisition" }).data[0];
  assert.equal(read().ageSeconds, 120.5);
  assert.equal(read().lastOwnActiveAttempt.snr, null);
  assert.equal(read().reference.targetRangeKm, null);
  o.contacts[0].channel = "targeter"; delete o.contacts[0].measuredSNR;
  o.contacts[0].measurement.epoch = 656.7468;
  assert.equal(read().lastOwnActiveAttempt.status, "echo-recorded-SNR-unavailable");
  assert.equal(read().lastOwnActiveAttempt.snr, null);
  Object.assign(o.contacts[0], { channel: "targeter", measuredSNR: .05, deliveredAt: 903.5 });
  o.contacts[0].measurement.epoch = 903.25;
  const row = read();
  assert.equal(row.lastOwnActiveAttempt.snr, .05);
  assert.equal(row.lastOwnActiveAttempt.threshold, .08);
  assert.equal(row.lastOwnActiveAttempt.observedAt, 903.25);
  assert.equal(row.dominantBlocker, "last-measured-echo-below-threshold");
  o.contacts[0].sourceId = o.contacts[0].sensorSourceId = "a-probe";
  assert.equal(read().lastOwnActiveAttempt.snr, null);
});
test("G37 sensing stagnation counts installed consecutive edits, not polls or relay arrivals, and resets on geometry or range", () => {
  const o = jammedObservation(), ship = o.own[0];
  o.scenario = { id: "skirmish-v2", bodyId: "site", defenderSide: "b", attackerSide: "a",
    excavationDone: 2950, remainingSecureTime: 950, timeLimit: 1350 };
  ship.vx = ship.vy = 0;
  let memory;
  for (let i = 0; i < 4; i++) {
    o.time = 663.75 + 60 * i; ship.systems.sensor.width = .8 + .01 * i;
    o.contacts[0].measurement.epoch = o.time - .5; o.contacts[0].deliveredAt = o.time - .1;
    memory = P.updatePlanningMemory(P.semanticSnapshot(P.commander(o)), memory);
  }
  const count = memory.ships[0].state.sensing.find(r => r.contactId === "shooter").windows;
  assert.equal(count, 3);
  const poll = P.updatePlanningMemory(P.semanticSnapshot(P.commander(o)), memory);
  assert.equal(poll.ships[0].state.sensing[0].windows, 3);
  const brief = P.decisionBriefing(P.commander(o), { current: memory }).decisionBrief;
  const warning = [brief.mustSee, ...(brief.alsoMustSee || [])].find(w => w?.code === "SENSING_STAGNATION");
  assert.equal(warning.objectiveSlackSeconds, 106.25);
  assert.equal(warning.rows[0].windows, 3);
  ship.x = 20; o.time += 60; ship.systems.sensor.width = .9;
  const moved = P.updatePlanningMemory(P.semanticSnapshot(P.commander(o)), memory);
  assert.equal(moved.ships[0].state.sensing[0].windows, 0);
  ship.x = 0;
  const sensor = ship.inventory.find(m => m.type === "sensor");
  ship.systems.sensor.width = .83;
  sensor.mission = { ...ship.systems.sensor, width: .9 };
  const moduleEdit = P.updatePlanningMemory(P.semanticSnapshot(P.commander(o)), memory);
  assert.equal(moduleEdit.ships[0].state.sensing[0].windows, 4);
  ship.flight = { mode: "burn", heading: 0, power: .1, duration: 10 };
  assert.equal(P.updatePlanningMemory(P.semanticSnapshot(P.commander(o)), memory).ships[0].state.sensing[0].windows, 0);
  ship.flight = { mode: "coast" }; ship.systems.deceiver.effect = "jam";
  assert.equal(P.updatePlanningMemory(P.semanticSnapshot(P.commander(o)), memory).ships[0].state.sensing[0].windows, 0);
  ship.systems.deceiver.effect = "none";
  Object.assign(o.contacts[0], { kind: "track", x: 100, y: 0, vx: 0, vy: 0, positionSigma: 1, velocitySigma: .1 });
  o.contacts[0].measurement.epoch = o.time - .5;
  const ranged = P.updatePlanningMemory(P.semanticSnapshot(P.commander(o)), memory);
  assert.equal(ranged.ships[0].state.sensing[0].windows, 0);
});
test("G37 selected forecast rows precede historical failures and expose objective arrival without returning fleet histories", () => {
  const o = observation();
  o.own[0].flightProgress = { status: "failed", failure: { code: "PROPULSION_LOST" } };
  o.own.push({ ...structuredClone(o.own[0]), id: "a-2", flightProgress: { status: "running" } });
  const view = P.commander(o), command = { groups: [{ shipIds: ["a-2"], flight: { mode: "orbit", bodyId: "site" } }] };
  const paths = [{ id: "a-1", failure: { code: "PROPULSION_LOST", time: 149.25 }, points: [] },
    { id: "a-2", status: "running", goalReachedAt: 972.75, points: [] }];
  const coordinationSummary = P.coordinationSummary(view, { paths }, command);
  assert.equal(coordinationSummary.rows[0].shipId, "a-2");
  assert.equal(coordinationSummary.rows[1].historicalFailure, true);
  const summary = P.previewSummary({ previewId: "current", forecast: { coordinationSummary } });
  assert.equal(summary.decisionRoutes[0].arrivalAt, 972.75);
  assert.equal(summary.failures, undefined);
  const selected = P.coordinationSummary(view, { paths }, command, { shipId: "a-2" });
  assert.equal(selected.total, 1); assert.equal(selected.rows[0].shipId, "a-2");
  assert.throws(() => P.coordinationSummary(view, { paths }, command, { shipId: "foreign" }), /retained forecast/);
  const withComparison = P.previewSummary({ ...summary, comparison: { rows: Array.from({ length: 10 },
    (_, i) => ({ name: `choice-${i}`, history: "reference-only".repeat(300) })) } });
  assert.ok(Buffer.byteLength(JSON.stringify(withComparison)) <= 4096);
  assert.deepEqual(withComparison.comparison.details.path, ["comparison"]);
});
test("G37 mixed readiness rows label non-guided estimates and keep a saved guided arrival historical", () => {
  const o = observation(), ship = o.own[0];
  o.time = 843.75; o.scenario = { id: "skirmish-v2", bodyId: "site", defenderSide: "a", attackerSide: "b",
    excavationDone: 2950, remainingSecureTime: 950, timeLimit: 1350 };
  Object.assign(o.bodies[0], { radius: 20, mu: 0, vx: 0, vy: 0 });
  Object.assign(ship, { x: 100, y: 0, vx: 0, vy: 0 });
  ship.inventory.push({ id: "capture", type: "capture", hp: 30 });
  o.own.push({ ...structuredClone(ship), id: "redoubt", x: 2000, vx: 30 });
  const context = { guidedReadiness: [{ shipId: "redoubt", bodyId: "site", eligibleAt: 972.75,
    forecastAt: 723.75, snapshotId: "old", draftHash: "draft" }], draft: { hash: "draft" } };
  const rows = P.decisionBriefing(P.commander(o), context).decisionBrief.objectiveClock.captureEligibility.rows;
  assert.equal(rows.find(r => r.shipId === ship.id).estimateKind, "current-own-geometry");
  const row = rows.find(r => r.shipId === "redoubt");
  assert.match(row.estimateKind, /non-guided/);
  assert.equal(row.guided.eligibleAt, 972.75); assert.equal(row.guided.currentDraft, false);
  assert.equal(row.guided.forecastAt, 723.75);
});
test("G37 acquisition reflex and authorized recovery choices use own measured jam without inventing range", () => {
  const R = require("../captain-reflexes.js"), Orders = require("../captain-orders.js"), Officers = require("../officer-policy.cjs");
  const o = jammedObservation(), own = o.own[0];
  Object.assign(own, { acceleration: .66, layer: 2, vx: 0, vy: 0 });
  o.contacts.forEach(c => c.layer = 2);
  Object.assign(own.systems.sensor, { mode: "auto", targetId: null });
  const program = Orders.compile({ preset: "range-the-shooter",
    authority: { systems: ["sensor"], flightModes: ["burn"] } }, own);
  program.watch = { verbs: ["point", "intercept"], options: [] };
  const packet = { time: o.time, own, contacts: o.contacts, bodies: o.bodies, actions: [],
    public: { rules: o.rules }, standingOrders: program };
  const before = JSON.stringify(packet), diagnostic = R.acquisition(packet);
  assert.equal(diagnostic.status, "jam-blocked");
  assert.equal(diagnostic.homeOnJam[0].rangeKm, null);
  const response = R.plan(program.responses[0], packet);
  assert.equal(response.met, true);
  assert.equal(response.value.source, "delivered-home-on-jam");
  assert.equal(response.value.rangeKm, null);
  assert.equal(response.orders.systems.sensor.heading, .2);
  const options = Officers.catalogue(packet);
  const point = options.find(o => o.target === "home-on-jam:jam-bearing");
  const close = options.find(o => o.target === "jam-close:jam-bearing");
  assert.equal(point.decision.orders.systems.sensor.targetId, "jam-bearing");
  assert.deepEqual(close.decision.orders.flight, { mode: "burn", heading: .2, power: .25, duration: 10 });
  assert.match(close.description, /Interrupts the route.*no automatic return.*known range/);
  assert.equal(JSON.stringify(packet), before);
  program.authority.flightModes = [];
  assert.ok(!Officers.catalogue(packet).some(o => o.target.startsWith("jam-close:")));
  program.authority.flightModes = ["burn"];
  own.inventory.find(m => m.type === "drive").hp = 0;
  assert.ok(!Officers.catalogue(packet).some(o => o.target.startsWith("jam-close:")));
  Object.assign(own.systems.sensor, { mode: "track", targetId: "shooter" });
  assert.ok(Officers.catalogue(packet).some(o => o.target.startsWith("home-on-jam:")));
  assert.equal(R.plan(program.responses[0], packet).orders.systems.sensor.targetId, null);
  packet.contacts = packet.contacts.filter(c => c.id !== "jam-bearing");
  assert.equal(R.plan(program.responses[0], packet).reason, "jam-blocked");
  packet.contacts[0].sensorSourceId = "other-own";
  packet.contacts[0].measurement.sourceId = "other-own";
  assert.equal(R.acquisition(packet), null);
  assert.ok(!Officers.catalogue(packet).some(o => /^(home-on-jam|jam-close):/.test(o.target)));
});
test("G34 capped jamming shortens conditional echo reach in commander and captain summaries", () => {
  const o = jammedObservation();
  const ceiling = require("../ordinary-rules.js").law.spectralLaw.jamCeiling;
  o.contacts[0].measuredNoise = 1 + ceiling;
  const view = P.commander(o), ship = view.own[0];
  const diagnostic = P.inspect(view, { kind: "ship", id: ship.id, facet: "noise" }).data;
  assert.equal(diagnostic.status, "jam-saturated-receiver");
  assert.equal(diagnostic.noiseMultiple, 1 + ceiling);
  assert.equal(diagnostic.rangedLaserSolution, "blocked-no-fresh-qualified-range");
  assert.ok(Math.abs(diagnostic.ranging.thermalOnlyKm / (1 + ceiling) ** .25 - diagnostic.ranging.burnThroughKm) < .15);
  assert.equal(diagnostic.ranging.targetRangeKm, null, "Bearing/home-on-jam cannot invent a range.");
  assert.equal(diagnostic.ranging.targetWithinReference, null);
  assert.equal(diagnostic.sources[0].localId, "jam-bearing");
  assert.equal(diagnostic.sources[0].rangeKm, null);
  assert.ok(diagnostic.actions.some(a => a.action === "reject-off-axis-jam"));
  assert.ok(diagnostic.actions.find(a => a.action === "reject-off-axis-jam").widthRad < .2,
    "Gain saturation at 45 degrees does not forbid a narrower window that rejects an off-axis source.");
  assert.ok(diagnostic.actions.some(a => a.action === "close-to-reference-burn-through"));
  assert.ok(!diagnostic.actions.some(a => a.action === "qualified-payload-estimate"));
  const acquisition = P.inspect(view, { kind: "ship", id: ship.id, facet: "acquisition" });
  assert.match(acquisition.data.bottleneck.line, /jam-saturated-receiver \(121× thermal\)/);
  assert.ok(Buffer.byteLength(JSON.stringify(acquisition)) <= 4096);
  const brief = P.decisionBriefing(view).decisionBrief;
  assert.ok([brief.mustSee, ...(brief.alsoMustSee || [])].some(w => w?.code === "RECEIVER_JAM_NOISE"));
  const packet = { time: o.time, own: ship, contacts: o.contacts, bodies: o.bodies,
    public: { rules: o.rules }, standingOrders: { authority: {} } };
  const captain = P.captain(packet), state = P.situation(captain);
  assert.equal(state.notices.receiverNoise.code, "RECEIVER_JAM_NOISE");
  assert.match(P.briefing(captain).state.notices.receiverNoise.message, /jam-saturated-receiver/);
  assert.equal(P.inspect(captain, { kind: "ship", id: ship.id, facet: "noise" }).data.noiseMultiple, 1 + ceiling);
  const Aid = require("../officer-decision-aid.cjs");
  const aided = Aid.briefing(P.briefing(captain), Aid.build(packet, []));
  assert.deepEqual(aided.state.notices.receiverNoise, state.notices.receiverNoise,
    "Precomputed captain inputs retain the receiver-local must-see warning.");
  assert.deepEqual(aided.authority, packet.standingOrders.authority);
  assert.match(aided.state.notices.receiverNoise.message, /at t=146\.75/);
  const ranged = jammedObservation(), target = ranged.contacts[0];
  Object.assign(target, { kind: "track", x: 2000, y: 0, vx: 0, vy: 0, epoch: 146.75,
    positionSigma: 1, velocitySigma: 0 });
  ranged.own[0].inventory.push({ id: "payload", type: "warhead", hp: 35 });
  const rd = P.receiverNoiseDiagnostic(P.commander(ranged), ranged.own[0]);
  assert.equal(rd.ranging.targetRangeKm, 2000);
  assert.equal(rd.ranging.targetWithinReference, false);
  assert.ok(rd.ranging.referenceEchoSNR < rd.ranging.threshold);
  assert.ok(rd.actions.some(a => a.action === "qualified-payload-estimate"));
});
test("G34 noise diagnostics keep original ages, exclude relayed floors and never infer hidden jammer hardware", () => {
  const o = jammedObservation(), diagnostic = () => P.receiverNoiseDiagnostic(P.commander(o), o.own[0]);
  const before = diagnostic();
  o.hidden = { jammerId: "enemy-secret", range: 2500, modules: 200 };
  assert.deepEqual(diagnostic(), before);
  for (const state of ["weak", "not-detected"]) {
    o.contacts[1].bands.deceiver.state = state;
    assert.deepEqual(diagnostic().sources, [], "Only delivered present-band hypotheses identify a candidate bearing/type.");
  }
  o.contacts[1].bands.deceiver.state = "present";
  o.contacts[1].measurement.epoch = 147.25;
  o.contacts[1].deliveredAt = 147.4;
  o.contacts[1].measuredNoise = 5.7;
  assert.equal(diagnostic().noiseMultiple, 16, "A newer source-subtracted floor does not erase a retained recent ceiling.");
  assert.deepEqual(diagnostic().sources, [], "An older band cannot type a newer unrelated bearing.");
  o.contacts[1].measuredNoise = 1;
  o.contacts[0].sensorSourceId = "other-own";
  o.contacts[0].measurement.sourceId = "other-own";
  assert.equal(diagnostic(), null, "A relayed noise floor is not this receiver's noise.");
  o.contacts[0].sensorSourceId = o.contacts[0].measurement.sourceId = o.own[0].id;
  o.time = 200;
  o.contacts[0].epoch = o.contacts[0].deliveredAt = 199;
  assert.equal(diagnostic(), null, "Re-derivation and late delivery do not freshen the original 146.75 measurement.");
  o.time = 147.5;
  o.contacts[0].epoch = o.contacts[0].measurement.epoch = 147.4;
  o.contacts[0].deliveredAt = 147.5;
  o.contacts[0].channel = "incident-beam";
  assert.equal(diagnostic(), null, "A new incidence bearing does not remeasure an inherited noise scalar.");
});
test("G34 hardware collapse is must-see and lists only surviving actuators despite installed presets", () => {
  const o = jammedObservation(), ship = o.own[0];
  for (const m of ship.inventory) m.hp = 0;
  ship.inventory.push({ id: "capture", type: "capture", hp: 35 });
  ship.captain = { program: { preset: "range-the-shooter", responses: [] } };
  o.own.push({ ...structuredClone(ship), id: "reserve",
    inventory: [{ id: "last-drive", type: "drive", hp: 1.067 }] });
  const view = P.commander(o), warning = P.hardwareCapabilityWarning(view);
  assert.deepEqual(warning.missing, ["sensors", "weapons", "shields"]);
  assert.deepEqual(warning.surviving, { capture: 1, drive: 1 });
  assert.match(warning.message, /NO LIVE SENSORS\/WEAPONS\/SHIELDS/);
  const state = P.decisionBriefing(view);
  assert.ok([state.decisionBrief.mustSee, ...(state.decisionBrief.alsoMustSee || [])]
    .some(w => w?.code === "HARDWARE_CAPABILITY_LOST"));
  assert.match(JSON.stringify(P.situationSummary(P.decisionSituation(view))), /HARDWARE_CAPABILITY_LOST/);
  assert.equal(P.receiverNoiseWarning(view), null, "Old noise cannot suggest tasking destroyed sensors.");
  const d = P.receiverNoiseDiagnostic(view, ship);
  assert.equal(d.status, "no-live-sensor");
  assert.ok(!d.actions.some(a => ["close-to-reference-burn-through", "reject-off-axis-jam"].includes(a.action)));
});
test("G34 receiver noise pages preserve every receiver under the tool budget", () => {
  const o = jammedObservation(), base = structuredClone(o.own[0]), contacts = o.contacts;
  o.own = []; o.contacts = [];
  for (let i = 0; i < 8; i++) {
    const ship = { ...structuredClone(base), id: `own-${i}` };
    o.own.push(ship);
    o.contacts.push(...contacts.map(c => ({ ...structuredClone(c), ownerId: ship.id,
      sourceId: ship.id, sensorSourceId: ship.id, measurement: { ...c.measurement, sourceId: ship.id } })));
  }
  const view = P.commander(o), ids = [];
  let args = { kind: "ship", facet: "noise" };
  while (args) {
    const page = P.inspect(view, args);
    assert.ok(Buffer.byteLength(JSON.stringify(page)) <= 4096);
    ids.push(...page.data.map(row => row.shipId));
    args = page.next;
  }
  assert.deepEqual(ids, o.own.map(s => s.id));
});
test("G34 qualified local aliases disambiguate fleet 75 while historical 73 to 75 mappings stay explicit", () => {
  const o = observation(), original = { observerId: "a-1", trackId: "contact-a-1-75" };
  o.own[0].id = "a-4";
  const base = { ownerId: "a-4", kind: "track", x: 100, y: 0, layer: 0, epoch: 600,
    measurementEpoch: 590, deliveredAt: 599, lineage: [original] };
  o.contacts = [73, 74].map(n => ({ ...base, id: `contact-a-4-${n}`,
    origin: { observerId: "a-4", trackId: `contact-a-4-${n}` }, observationId: `observation-${n}` }));
  const view = P.commander(o);
  assert.equal(P.resolveReceiverContact(view, 'fleet:["a-1","contact-a-1-75"]', "a-4").contact, null);
  const exact = P.inspect(view, { kind: "contact", id: 'receiver:["a-4","contact-a-4-73"]', facet: "full" });
  assert.equal(exact.data[0].id, "contact-a-4-73");
  const retired = P.commander({ ...o, contacts: [{ ...base, id: "contact-a-4-75",
    origin: { observerId: "a-4", trackId: "contact-a-4-73" } }] });
  const lookup = P.contactLookup(retired, "contact-a-4-73", "a-4");
  assert.equal(lookup.requestedId, "contact-a-4-73");
  assert.equal(lookup.rows[0].localId, "contact-a-4-75");
  assert.equal(lookup.rows[0].evidence.ageSeconds, 10);
});
test("G33 retired fleet addresses and receiver-qualified aliases open exact delivered evidence in one call", () => {
  const o = observation();
  o.own.push({ ...structuredClone(o.own[0]), id: "a-2" });
  o.own[0].receivedIntel = { contactAliases: { retired: "live" } };
  const contact = { id: "live", ownerId: "a-1", kind: "track", layer: 0, x: 100, y: 0,
    epoch: 600, measurementEpoch: 570, deliveredAt: 599, observationId: "shared",
    origin: { observerId: "a-1", trackId: "retired" }, positionSigma: 2 };
  o.contacts = [contact, { ...contact, id: "relay", ownerId: "a-2" }];
  const view = P.commander(o), oldFleet = 'fleet:["a-1","retired"]';
  const full = P.inspect(view, { kind: "contact", id: oldFleet, facet: "full" });
  assert.deepEqual(full.data.map(c => [c.id, c.receiverId]).sort(), [["live", "a-1"], ["relay", "a-2"]]);
  assert.equal(full.data[0].measurementEpoch, 570);
  const addresses = P.inspect(view, { kind: "contact", id: oldFleet, facet: "addresses" });
  for (const row of addresses.data) {
    const exact = P.inspect(view, { kind: "contact", id: row.address, facet: "full" });
    assert.equal(exact.data.length, 1);
    assert.equal(exact.data[0].id, row.contactId);
    assert.equal(exact.address.receiverId, row.receiverId);
    assert.equal(P.inspect(view, row.inspect).data[0].id, row.contactId);
  }
  const qualified = 'receiver:["a-1","retired"]';
  assert.equal(P.resolveReceiverContact(view, qualified, "a-1").contact.id, "live");
  assert.equal(P.resolveReceiverContact(view, qualified, "a-2").contact, null);
  assert.throws(() => P.inspect(view, { kind: "contact", id: qualified, shipId: "a-2" }), /conflicts/);
  assert.throws(() => P.inspect(view, { kind: "contact", id: "unknown", facet: "full" }), error =>
    error.status === 400 && error.issues[0].retry.facet === "lookup" &&
      error.issues[0].alternatives.length <= 8);
  const ambiguous = P.commander({ ...o, contacts: [...o.contacts, { ...contact, id: "alternative",
    origin: { observerId: "a-1", trackId: "alternative-origin" }, lineage: [contact.origin] }] });
  assert.throws(() => P.inspect(ambiguous, { kind: "contact", id: oldFleet, shipId: "a-1", facet: "full" }),
    error => error.issues[0].code === "CONTACT_ADDRESS_AMBIGUOUS" && error.issues[0].alternatives.length === 2);
  const unattributed = P.commander({ ...o, contacts: [{ ...contact, id: "unattributed", ownerId: undefined, origin: undefined }] });
  const unknown = P.inspect(unattributed, { kind: "contact", id: "unattributed", facet: "addresses" }).data[0];
  assert.equal(unknown.address, null, "Unknown receiver identity cannot manufacture a qualified address.");
  assert.equal(P.inspect(unattributed, unknown.inspect).data[0].id, "unattributed");
});
test("G33 compact turn deltas prioritize failures before hundreds of measurement updates and retain exact pages", () => {
  const o = observation();
  const baseline = P.semanticSnapshot(P.commander(o));
  o.time++; o.turn++;
  o.own[0].flightProgress = { index: 0, failure: { code: "PROPULSION_LOST", reason: "drive lost", legIndex: 0 } };
  o.contacts = Array.from({ length: 60 }, (_, i) => ({ id: `c-${i}`, ownerId: "a-1",
    kind: "track", x: 100 + i, y: 0, layer: 0, measurementEpoch: o.time, epoch: o.time,
    deliveredAt: o.time, positionSigma: 1 }));
  const view = P.commander(o), context = { baseline };
  const summary = P.inspect(view, { kind: "changes" }, context).data;
  assert.equal(summary.changes[0].field, "failure");
  assert.equal(summary.changes[0].after.code, "PROPULSION_LOST");
  assert.equal(summary.bySubject.contacts, 60);
  assert.ok(summary.omitted > 0);
  assert.equal(summary.next.facet, "full");
  let page = P.inspect(view, summary.next, context), rows = [];
  for (;;) {
    rows.push(...page.data);
    if (!page.next) break;
    page = P.inspect(view, page.next, context);
  }
  assert.equal(rows.length, summary.total);
  assert.equal(rows[0].after.reason, "drive lost", "Exact pages preserve fields omitted from the digest.");
  assert.equal(P.decisionSituation(view, context).changes.digest.changes[0].after.code, "PROPULSION_LOST");
});
test("G33 surface-clear routes retain timeout and propulsion failures even when compact preview rows are omitted", () => {
  const o = observation(), paths = Array.from({ length: 19 }, (_, i) => {
    const id = `a-${i + 1}`;
    if (i) o.own.push({ ...structuredClone(o.own[0]), id });
    return { id, status: "failed", surfaceAssessment: { status: "clear", through: 600 },
      failure: { code: i ? "PROPULSION_LOST" : "STRIKE_TERMINATED", terminalReason: i ? undefined : "timeout",
        time: i ? 149.25 : 558.75, legIndex: 0 }, points: [] };
  });
  const view = P.commander(o), coordinationSummary = P.coordinationSummary(view, { paths });
  const result = P.previewSummary({ forecast: { coordinationSummary } });
  assert.ok(Buffer.byteLength(JSON.stringify(result)) <= 4096);
  assert.equal(result.routeSafety.rows[0].clearance.status, "clear");
  assert.equal(result.routeSafety.rows[0].effectiveness.status, "predicted-failure");
  assert.equal(result.routeSafety.rows[0].effectiveness.failure.terminalReason, "timeout");
  assert.equal(result.failures.total, 19);
  assert.equal(result.failures.rows[0].code, "STRIKE_TERMINATED");
  assert.equal(result.failures.omitted, 17);
  const command = { groups: [{ shipIds: ["a-1"], flight: { mode: "strike", contactId: "target", timeout: 400 } }] };
  const limited = P.routeSafety({ ...view, time: 158.75 }, { id: "a-1", status: "running",
    horizonLimited: true, previewCoverage: { through: 458.75 }, points: [],
    surfaceAssessment: { status: "clear-through-preview", through: 458.75 } }, command);
  assert.equal(limited.clearance.status, "clear-through-preview");
  assert.equal(limited.effectiveness.status, "horizon-limited-goals-unproven");
  assert.equal(limited.effectiveness.through, 458.75);
  assert.equal(limited.effectiveness.deadlineAt, 558.75, "The authored deadline beyond a clear short preview stays visible.");
});
test("R45 an abandoned strike draft cannot warn at the next boundary after sensor-only submission", () => {
  const o = observation(), ship = o.own[0];
  Object.assign(o, { time: 1020, turn: 8, side: "b", rules: { version: 21 } });
  Object.assign(ship, { id: "b-3", flight: { mode: "orbit", bodyId: "site", startedAt: 960 } });
  ship.inventory.push({ id: "drive", type: "drive", hp: 10 }, { id: "payload", type: "warhead", hp: 35 },
    { id: "sensor", type: "sensor", hp: 35 });
  const view = P.commander(o), strike = { groups: [{ shipIds: [ship.id], flight: { mode: "strike", contactId: "draft-target" } }] };
  const draft = { id: "strike-draft", valid: true, snapshotId: P.snapshot(view),
    input: { phase: "orders", turn: o.turn, command: strike } };
  const risk = b => [b.mustSee, ...b.exceptions].find(w => w?.code === "STRIKE_TERMINAL_RISK");
  const sensorOnly = { groups: [{ shipIds: [ship.id], systems: { sensor: { mode: "auto", active: true } } }] };
  const sealed = P.commander({ ...o, submitted: true, ownPending: sensorOnly });
  assert.equal(risk(P.decisionTurnBrief(sealed, { draft, command: sensorOnly }).decisionBrief), undefined);
  const next = P.commander({ ...o, own: [{ ...ship, systems: { ...ship.systems, sensor: sensorOnly.groups[0].systems.sensor } }],
    time: 1140, turn: 9 });
  const context = { draft, acceptedTurn: o.turn, savedPreview: { snapshotId: draft.snapshotId } };
  const b = P.decisionTurnBrief(next, context).decisionBrief;
  assert.equal(b.commitment.stale, true);
  assert.equal(b.commitment.draftId, draft.id);
  assert.equal(b.commitment.valid, false);
  assert.equal(next.own[0].flight.mode, "orbit");
  assert.equal(risk(b), undefined);
  assert.equal(P.decisionSituation(next, context).decisionBrief.payloads.terminalRisks.total, 0);

  const drafted = P.decisionTurnBrief(view, { draft }).decisionBrief;
  assert.equal(risk(drafted).flightSource, "draft");
  assert.match(risk(drafted).message, /Draft strike \(unsealed\)/);
  assert.equal(P.decisionSituation(view, { draft }).decisionBrief.payloads.terminalRisks.rows[0].flightSource, "draft");
  assert.equal(P.inspect(view, { kind: "flight", id: ship.id, facet: "full" }, { draft }).data.terminalReadiness, undefined);
});
test("G33 failed standing strike retains its hardware warning across stale and sensor-only edits", () => {
  const o = observation(), ship = o.own[0];
  ship.flight = { mode: "strike", contactId: "target" };
  ship.inventory.push({ id: "drive", type: "drive", hp: 0 }, { id: "payload", type: "warhead", hp: 35 });
  ship.flightProgress = { status: "failed", failure: { code: "STRIKE_TERMINATED",
    time: 599, terminalReason: "propulsion-lost" } };
  o.contacts = [{ id: "target", ownerId: ship.id, kind: "track", layer: 0, x: 100, y: 0,
    epoch: 600, measurementEpoch: 600, deliveredAt: 600, positionSigma: 1,
    bands: { laser: { state: "present", epoch: 600 } } }];
  const view = P.commander(o), row = P.terminalReadiness(view, view.own[0]);
  assert.equal(row.capability.status, "no-live-propulsion");
  assert.equal(row.executionFailure.terminalReason, "propulsion-lost");
  assert.ok(row.reasons.includes("propulsion-lost"));
  const edit = command => ({ id: "edited", snapshotId: P.snapshot(view), input: { phase: "orders", turn: o.turn, command } });
  const coasting = edit({ groups: [{ shipIds: [ship.id], flight: { mode: "coast" } }] });
  const sensorOnly = { groups: [{ shipIds: [ship.id], systems: { sensor: { mode: "auto", active: true } } }] };
  const sealed = P.commander({ ...o, submitted: true, ownPending: sensorOnly });
  const risk = (v, context) => {
    const brief = P.decisionBriefing(v, context).decisionBrief;
    return [brief.mustSee, ...(brief.alsoMustSee || [])].find(w => w?.code === "STRIKE_TERMINAL_RISK");
  };
  for (const warning of [risk(view, { draft: { ...coasting, snapshotId: "old-boundary" } }),
    risk(view, { draft: edit(sensorOnly) }), risk(sealed, { draft: coasting, command: sensorOnly })]) {
    assert.equal(warning.flightSource, "standing");
    assert.match(warning.message, /Standing strike.*UNAVAILABLE: 0 live drives.*ended propulsion-lost at t=599/);
    assert.doesNotMatch(warning.recovery, /arm:'immediate'/);
  }
  const explicit = { groups: [{ shipIds: [ship.id], flight: structuredClone(ship.flight) }] };
  assert.equal(risk(view, { draft: edit(explicit) }).flightSource, "draft", "An explicit replacement is not standing, even with identical flight fields.");
  const pendingView = P.commander({ ...o, submitted: true, ownPending: explicit });
  const pending = risk(pendingView, { draft: coasting });
  assert.equal(pending.flightSource, "sealed-pending");
  assert.match(pending.message, /not installed/);
  assert.doesNotMatch(pending.message, /ended propulsion-lost/, "The installed failure is not a failure of the pending strike.");
  const inspection = P.inspect(pendingView, { kind: "flight", id: ship.id, facet: "full" }).data.terminalReadiness;
  assert.equal(inspection.flightSource, "standing");
  assert.equal(inspection.executionFailure.terminalReason, "propulsion-lost");
});
test("G33 compact shadow warnings retain the field, winner and next trigger before optional policy detail", () => {
  const o = observation(), O = require("../captain-orders.js"), C = require("../captain-model.js"), ship = o.own[0];
  ship.inventory.push({ id: "eye", type: "sensor", hp: 10 });
  ship.systems.sensor = { mode: "off", active: false, groups: [{ id: "sensor-all", mode: "track",
    moduleIds: ["eye"], targetId: "cue", active: true, width: .3 }] };
  ship.captain = { program: O.compile({ preset: "range-the-shooter" }, ship) };
  const warnings = C.settingWarnings(ship, { systems: { sensor: { mode: "auto", groups: structuredClone(ship.systems.sensor.groups) } } });
  const shadow = warnings.find(w => w.system === "sensor" && w.field === "mode");
  assert.ok(shadow);
  assert.equal(shadow.effective, "track");
  assert.equal(shadow.writer, "group:sensor-all/commander");
  assert.ok(shadow.nextTrigger.some(r => r.when === "bearing-threat"));
  const result = P.validationSummary({ valid: true, warnings: warnings.map(w => ({ ...w, shipId: ship.id })),
    captainPolicy: [{ card: { verbose: "optional ".repeat(10000) } }] });
  const winner = result.byCode.find(w => w.code === "CAPTAIN_SETTING_SHADOWED").winning.find(r => r.field === "sensor.mode");
  assert.equal(winner.value, "track");
  assert.match(winner.owner, /sensor-all/);
  assert.ok(winner.next.some(r => r[1] === "bearing-threat"));
  assert.ok(Buffer.byteLength(JSON.stringify(result)) <= 4096);
});
test("G33 original cue and own-aperture age stay old while a fresh allied relay remains usable", () => {
  const o = observation(), ship = o.own[0]; o.time = 169.25;
  Object.assign(ship, { vx: 0, vy: 0 });
  ship.inventory.push({ id: "eye", type: "sensor", hp: 10 });
  ship.systems.sensor = { mode: "track", targetId: "old-cue", active: true, width: .3 };
  const common = { ownerId: ship.id, kind: "track", layer: 0, x: 100, y: 0, vx: 0, vy: 0,
    positionSigma: 1, velocitySigma: .1, observations: 4 };
  o.contacts = [{ ...common, id: "old-cue", mergedInto: "fresh-relay", epoch: 45.25, measurementEpoch: 45.25, deliveredAt: 46,
    sensorSourceId: ship.id, sensorModuleIds: ["eye"] },
  { ...common, id: "fresh-relay", aliases: ["old-cue"], epoch: 169, measurementEpoch: 169, deliveredAt: 169.25,
    sensorSourceId: "a-2", sensorModuleIds: ["allied-eye"] }];
  const view = P.commander(o), before = JSON.stringify(o), cue = P.sensorCueDiagnostics(view, ship)[0];
  assert.equal(cue.cueOriginalAgeSeconds, 124);
  assert.equal(cue.independentAgeSeconds, 124);
  assert.equal(cue.evidenceAgeSeconds, .25, "Fresh allied evidence remains usable without freshening the original cue.");
  assert.equal(cue.staleIndependentAcquisition, true);
  const warning = P.combatEffectivenessWarnings(view, ship).find(w => w.code === "STALE_INDEPENDENT_ACQUISITION");
  assert.ok(warning?.mustSee);
  const validation = P.validationSummary({ valid: true, warnings: [warning] });
  assert.ok(validation.byCode.some(w => w.code === warning.code));
  assert.equal(JSON.stringify(o), before);
  o.contacts.push({ ...common, id: "own-new", aliases: ["old-cue"], epoch: 169, measurementEpoch: 169,
    deliveredAt: 169.25, sensorSourceId: ship.id, sensorModuleIds: ["eye"] });
  assert.equal(P.sensorCueDiagnostics(P.commander(o), ship)[0].staleIndependentAcquisition, false);
  o.contacts.at(-1).ownerId = "a-foreign";
  assert.equal(P.sensorCueDiagnostics(P.commander(o), ship)[0].staleIndependentAcquisition, true);
});
test("G32 both planning clocks expose the public 650+300 bound and only own conditional capture capability", () => {
  const o = observation(), ship = o.own[0];
  o.rules = { version: 21, excavationDwell: 3600, captureDwell: 300, captureAltitude: 160, captureSpeed: 8 };
  o.scenario = { id: "skirmish-v2", bodyId: "site", defenderSide: "b", attackerSide: "a",
    excavationDone: 2950, timeLimit: 1200 };
  Object.assign(o.bodies[0], { radius: 100, mu: 0, vx: 0, vy: 0 });
  Object.assign(ship, { x: 180, vx: 0, vy: 0, cargoModules: [] });
  ship.inventory.push({ id: "capture", type: "capture", hp: 35 });
  const read = () => P.decisionBriefing(P.commander(o)).decisionBrief;
  for (const time of [0, 300, 800]) {
    o.time = time;
    const clock = read().objectiveClock;
    assert.deepEqual(clock.publicWork, { excavationSeconds: 650, couplingSeconds: 300 });
    assert.equal(clock.defenderLowerBound, 950);
    assert.equal(clock.captureEligibility.earliestEstimatedAt, time);
    assert.equal(clock.captureEligibility.gapSeconds, 950 - time);
    assert.match(clock.line, /activate capture.*only unfinished excavation/);
  }
  const before = read();
  o.hidden = { defenderProgress: 3600, coupling: 299 };
  assert.deepEqual(read(), before, "No hidden progress or defender route enters the clock.");
  ship.inventory.at(-1).hp = 0;
  assert.equal(read().objectiveClock.captureEligibility.status, "infeasible-no-capture-hardware");
  assert.match(JSON.stringify(read().mustSee), /CAPTURE DENIAL UNAVAILABLE/);
  ship.inventory.at(-1).hp = 35; o.side = "b"; ship.id = "b-1"; o.time = 0;
  ship.flight = { mode: "capture", bodyId: "site" };
  ship.extraction = { bodyId: "site", active: true, excavation: 2950, requiredExcavation: 3600,
    coupling: 0, requiredCoupling: 300 };
  const defender = read().objectiveClock;
  assert.equal(defender.earliestIfResumedNow, 950);
  assert.match(defender.line, /650 s excavation \+ 300 s coupling.*secure at t=950/);
  assert.match(defender.opposingDenialEligibility, /^Unknown/);
});
test("G32 integrated objective gaps cannot substitute a mobility reserve for capture-capable denial", () => {
  const o = observation(), ship = o.own[0];
  o.scenario = { id: "skirmish-v2", bodyId: "site", defenderSide: "b", attackerSide: "a",
    excavationDone: 2950, timeLimit: 1200 };
  ship.inventory.push({ id: "capture", type: "capture", hp: 35 });
  o.own.push({ ...structuredClone(ship), id: "reserve", inventory: [{ id: "drive", type: "drive", hp: 35 }] });
  const paths = [ship.id, "reserve"].map((id, i) => ({ id, points: [],
    captureApproach: { bodyId: "site", captureReady: { epoch: i ? 700 : 1000 } } }));
  const view = P.commander(o), rows = P.previewObjective({ paths }, view).rows;
  assert.equal(rows[0].contestEta, 1000); assert.equal(rows[0].slackSeconds, -50);
  assert.equal(rows[0].captureDenial, "route-misses-unpaused-lower-bound");
  assert.equal(rows[1].contestEta, null); assert.equal(rows[1].slackSeconds, null);
  assert.equal(P.routeSafety(view, paths[1]).timing.captureDenial, "no-operational-empty-capture-hardware");
});
test("G32 pre-arm exposure uses only the payload receiver's fresh evidenced laser envelopes", () => {
  const o = observation(), ship = o.own[0]; o.time = 0; o.rules.version = 21;
  Object.assign(ship, { vx: 10, vy: 0, flight: { mode: "strike", contactId: "target" } });
  ship.inventory.push({ id: "payload", type: "warhead", hp: 35 }, { id: "drive", type: "drive", hp: 35 });
  const laser = { state: "present", epoch: 0 };
  const contact = { id: "target", ownerId: ship.id, kind: "track", layer: 0,
    x: 1000, y: 0, vx: 0, vy: 0, epoch: 0, measurementEpoch: 0, deliveredAt: 0,
    positionSigma: 1, velocitySigma: 0, bands: { laser } };
  o.contacts = [contact, { ...contact, id: "foreign", ownerId: "other-hull" },
    { ...contact, id: "unranged-laser", kind: "bearing", x: undefined, y: undefined, bearing: .4 }];
  const path = { id: ship.id, points: [{ time: 0, x: 0, y: 0, vx: 10, vy: 0, layer: 0, segment: 0 },
    { time: 100, x: 1000, y: 0, vx: 10, vy: 0, layer: 0, segment: 0 }],
    strikeForecast: { startedAt: 0, armedAt: 80, closestEstimate: { at: 100.123456, rangeKm: .000123456 } } };
  const raw = structuredClone(path);
  let view = P.commander(o), row = P.terminalReadiness(view, ship, {}, path);
  assert.deepEqual(path, raw, "Compact display precision must not rewrite exact retained forecast samples.");
  assert.equal(row.arming.timeToLatchSeconds, 80);
  assert.equal(row.closestEstimate.rangeKm, 0);
  assert.equal(row.preArmExposure.laserReferenceKm, 2000);
  assert.equal(row.preArmExposure.rangedHypotheses, 1);
  assert.equal(row.preArmExposure.bearingOnlyHypotheses, 1);
  assert.equal(row.preArmExposure.seconds, 80);
  assert.equal(row.preArmExposure.firstExposureAt, 0);
  assert.ok(row.reasons.includes("laser-envelope-before-arming"));
  const warning = P.decisionBriefing(view).decisionBrief;
  assert.match(JSON.stringify([warning.mustSee, warning.alsoMustSee]), /UNARMED LASER EXPOSURE/);
  delete contact.bands;
  view = P.commander(o); row = P.terminalReadiness(view, ship, {}, path);
  assert.equal(row.preArmExposure.rangedHypotheses, 0);
  assert.equal(row.preArmExposure.seconds, null, "Unknown laser range coverage is not zero exposure.");
  path.strikeForecast.armedAt = 0;
  row = P.terminalReadiness(view, ship, {}, path);
  assert.equal(row.preArmExposure.status, "already-armed-at-start");
  assert.equal(row.reasons.includes("laser-envelope-before-arming"), false);
  ship.interceptPlan = { execution: { arming: { shipId: "old-parent", armedAt: 0 } } };
  assert.equal(P.terminalReadiness(view, ship).arming.forecastArmedAt, null, "Another hull's latch cannot transfer.");
});
test("G31 close approach identifies the actual measured representative instead of freshening an older fleet alias", () => {
  const o = observation();
  o.time = 470.25; Object.assign(o.own[0], { vx: 0, vy: 0 });
  o.own.push({ ...structuredClone(o.own[0]), id: "a-2", x: 2000 });
  const common = { kind: "track", layer: 0, x: 120, y: 0, vx: -1, vy: 0, epoch: o.time,
    lineage: [{ observerId: "a-1", trackId: "old" }], velocitySigma: .1 };
  o.contacts = [{ ...common, id: "old", ownerId: "a-1", measurementEpoch: 128.24615809223602,
    deliveredAt: 346.75, positionSigma: 753.297, observationId: "original" },
  { ...common, id: "new", ownerId: "a-2", measurementEpoch: 346.24910023442044,
    deliveredAt: 346.75, positionSigma: .5, observationId: "later-original" }];
  const read = () => {
    const view = P.commander(o), group = P.fleetContacts(view)[0];
    const threat = P.decisionBriefing(view).decisionBrief.threats.timeToThreat;
    assert.equal(threat.contactId, "new");
    assert.equal(threat.receiverId, "a-2");
    assert.ok(Math.abs(threat.observedAt - o.contacts[1].measurementEpoch) < .001);
    assert.equal(threat.positionSigmaKm, .5);
    assert.equal(threat.fleetId, group.id);
    assert.deepEqual(group.representativeEvidence, { contactId: "new", receiverId: "a-2",
      observedAt: o.contacts[1].measurementEpoch });
    assert.ok(Math.abs(P.contactAge(view, view.contacts.find(c => c.id === "old")) -
      (o.time - o.contacts[0].measurementEpoch)) < 1e-8);
    return threat.evidenceAgeSeconds;
  };
  assert.equal(read(), 124);
  o.contacts.forEach(c => { c.deliveredAt = o.time; c.epoch = o.time; });
  assert.equal(read(), 124, "Relay delivery and state extrapolation do not change either original observation.");
  o.time++;
  assert.equal(read(), 125);
});
test("v21 compact commander threat distinguishes an aging nominal pass from a fresh bearing without range", () => {
  const o = observation(), ship = o.own[0];
  o.rules.version = 21;
  o.contacts = [
    { id: "held-track", ownerId: ship.id, kind: "track", layer: 0, x: 1800, y: 12.2, vx: -20, vy: 0,
      epoch: 600, measurementEpoch: 479.3, deliveredAt: 600, positionSigma: 760 },
    { id: "fresh-bearing", ownerId: ship.id, kind: "bearing", layer: 0, bearing: .01, bearingSigma: .002,
      epoch: 599.5, measurementEpoch: 599.5, deliveredAt: 600 },
  ];
  const view = P.commander(o), prompt = P.decisionTurnBrief(view, { initialDecision: false });
  const check = ({ timeToThreat: pass, unranged }) => {
    assert.equal(pass.status, "conditional-ranged-cv");
    assert.equal(pass.contactId, "held-track");
    assert.equal(pass.receiverId, ship.id);
    assert.deepEqual([pass.cpaKm, pass.cpaInSeconds, pass.evidenceAgeSeconds, pass.positionSigmaKm], [12.2, 90, 120.7, 760]);
    assert.match(pass.geometrySupport, /poorly supported: aging measurement; position σ exceeds nominal miss/i);
    assert.equal(unranged.rangeStatus, "bearing-only-no-range");
    assert.equal(unranged.freshestAgeSeconds, .5);
  };
  check(prompt.decisionBrief.threats);
  assert.equal(prompt.decisionBrief.threats.unranged.rows[0].contactId, "fresh-bearing");
  assert.deepEqual(P.payloadHypotheses(view), [], "The pass comes from the generic threat card, not payload typing.");
  assert.deepEqual(P.decisionTurnBrief(P.commander({ ...o, truth: { armed: true, missKm: 0 } }), { initialDecision: false }), prompt);
  assert.ok(Buffer.byteLength(JSON.stringify(P.situationSummary(P.decisionSituation(view)))) < 4096);
  const summary = P.situationSummary(P.decisionSituation(view), 2800);
  assert.equal(summary.decisionBrief.threats.timeToThreat.basis, undefined, "Exercise the compact situation fallback.");
  check(summary.decisionBrief.threats);
});
test("linked bearings and suspect or incomplete tracks are not localized threat evidence", () => {
  const o = observation(), ship = o.own[0];
  const common = { ownerId: ship.id, layer: 0, epoch: 599, measurementEpoch: 599, deliveredAt: 599 };
  const bearing = { ...common, id: "bearing", kind: "bearing", bearing: .01, x: null, y: null };
  const track = { ...common, id: "track", kind: "track", x: 100, y: 1, vx: -20, vy: 0 };
  const localized = { status: "localized" };
  o.contacts = [bearing, track];
  ship.incomingBeams = { groups: [{ bearing: .01, lastAt: 599 }] };
  o.turnReport = { startTime: 540, endTime: 600, counts: {} };
  const check = (c, rated, expected) => {
    const view = P.commander(o), threats = P.decisionBriefing(view).decisionBrief.threats;
    for (const facet of ["summary", "full", "history"]) {
      const row = P.inspect(view, { kind: "contact", id: c.id, facet }).data[0];
      assert.equal(row.crossFix.status, expected, facet);
      if (facet === "full") assert.equal(row.rangeQualification.status, expected);
    }
    if (c.kind === "bearing") assert.equal(threats.unranged.rows[0].crossFix, expected);
    assert.equal(threats.ranged.currentEnemy, Number(rated));
    assert.equal(threats.ranged.currentNearOwn, Number(rated));
    assert.equal(threats.timeToThreat.status, rated ? "conditional-ranged-cv" : "unknown");
    assert.equal(P.underFireWithoutRange(view)?.code, rated ? undefined : "UNDER_FIRE_WITHOUT_RANGE");
  };
  track.crossFix = localized;
  bearing.crossFix = localized;
  check(bearing, true, "linked-track");
  check(track, true, "localized");
  bearing.crossFix = { status: "poor-geometry" };
  check(bearing, true, "poor-geometry");
  bearing.crossFix = { ...localized, suspect: true };
  check(bearing, true, "suspect");
  track.suspect = true;
  check(track, false, "suspect");
  delete track.suspect;
  track.crossFix = { ...localized, suspect: true };
  check(track, false, "suspect");
  Object.assign(track, { x: null, crossFix: localized });
  check(track, false, "linked-track");
  assert.equal(localized.status, "localized", "player projection must not rewrite stored evidence");
});
test("G31 bearing brightness is separate from echo admission and gives a labelled public-model recovery", () => {
  const o = observation(), S = require("../system-model.js");
  o.rules = S.rulesFor({ rulesVersion: 21 });
  Object.assign(o.own[0], { vx: 0, vy: 0 });
  o.own[0].inventory.push({ id: "sensor", type: "sensor", hp: 10 });
  o.own[0].systems.sensor = { mode: "fixed", active: true, heading: 0, width: 2 * Math.PI,
    schedule: { period: 2, duty: 1, phase: 0 } };
  o.contacts = [{ id: "bright", ownerId: "a-1", sourceId: "a-1", kind: "bearing", layer: 0,
    channel: "scout", measuredSNR: 3667830, bearing: 0, bearingSigma: .001, measurementEpoch: 599, epoch: 599, deliveredAt: 599.4,
    bands: { sensor: { state: "present", snr: 120, epoch: 598 } } }];
  const read = () => P.bearingRangeDiagnosis(P.commander(o), o.contacts[0], { includeRanging: true }).ranging;
  const wide = read();
  assert.equal(wide.threshold, .08); assert.equal(wide.actualEchoSNR, null);
  assert.deepEqual(wide.delivered.strongestSpectralBand, { kind: "sensor", snr: 120, observedAt: 598, ageSeconds: 2 });
  assert.equal(wide.delivered.channel, "scout");
  assert.equal(wide.delivered.signalSNR, 3667830, "A bright passive measurement is not a coded ranging return.");
  assert.equal(wide.reference.snrAtDeliveredNominalRange, null, "Bearing-only supplies no invented range.");
  assert.match(wide.recovery, /cue a beam/);
  delete o.contacts[0].channel;
  o.contacts[0].scanId = "a-5:sensor-1:1060.75";
  assert.equal(read().delivered.channel, null, "A native scan timestamp does not identify a channel.");
  o.contacts[0].scanId = "scan:5:a-eye:200:scout";
  o.own[0].systems.sensor.width = .7853981634;
  const narrow = read();
  assert.equal(narrow.delivered.channel, "scout", "Native contacts carry their observation channel in scanId.");
  assert.ok(Math.abs(narrow.reference.rangeKm / wide.reference.rangeKm - Math.sqrt(8)) < .003);
  assert.match(narrow.recovery, /already capped/);
  o.own[0].systems.sensor.active = false;
  assert.equal(read().reference, null);
  assert.match(read().recovery, /Enable an own active aperture/);
  Object.assign(o.contacts[0], { channel: "targeter", measuredSNR: .5 });
  assert.equal(read().actualEchoSNR, .5, "A delivered targeter return does retain its actual original echo SNR.");
});
test("G31 inspection and validation share effective owners and proposed captain cue replacement", () => {
  const o = observation(), ship = o.own[0], Commands = require("../play-commands.js"), Orders = require("../captain-orders.js");
  ship.inventory.push({ id: "sensor", type: "sensor", hp: 10 });
  ship.systems.sensor = { mode: "off", active: false, targetId: null,
    groups: [{ id: "sensor-all", moduleIds: ["sensor"], mode: "track", targetId: "local34", active: true, width: .8 }] };
  ship.systemOwners = { sensor: { groups: { kind: "commander", at: 540 } } };
  ship.inventory[0].mission = { ...ship.systems.laser, enabled: false };
  ship.inventory[0].missionOwners = { enabled: { kind: "commander", at: 540 } };
  ship.inventory[1].mission = { ...ship.systems.shield, strategy: "steady" };
  ship.inventory[1].missionOwners = { strategy: { kind: "reflex", id: "shield-on-fire", at: 580 } };
  ship.systems.shield.strategy = "cycle";
  ship.captain = { program: Orders.compile({ preset: "range-the-shooter" }, ship) };
  const patch = { shipIds: [ship.id], systems: { sensor: { mode: "off", groups: structuredClone(ship.systems.sensor.groups) } } };
  const command = { groups: [patch] }, before = JSON.stringify(o), view = P.commander(o);
  const expected = Commands.effectiveOrderTable(ship, { patch, program: ship.captain.program, time: o.time });
  const sensor = expected.rows.find(r => r.moduleId === "sensor");
  assert.equal(sensor.effective.mode, "track");
  assert.match(sensor.writer, /group:sensor-all\/commander/);
  assert.equal(sensor.shadows["hull.mode"], "off");
  assert.equal(sensor.blocked, undefined);
  const [route] = sensor.conditional[0].writeRoutes;
  assert.equal(route.status, "through-group");
  assert.equal(route.effective.targetId, "local34");
  assert.equal(route.proposed.targetId, null);
  assert.ok(sensor.conditional.some(r => r.id === "range-the-shooter" && r.when === "bearing-threat"));
  const laser = expected.rows.find(r => r.type === "laser"), shield = expected.rows.find(r => r.type === "shield");
  assert.equal(laser.effective.enabled, false); assert.match(laser.writer, /module\/commander/);
  assert.equal(laser.shadows["hull.enabled"], true);
  assert.match(shield.writer.strategy, /reflex:shield-on-fire/);
  assert.equal(shield.shadows["hull.strategy"], "cycle");
  const actual = [];
  for (let next = { kind: "ship", id: ship.id, facet: "effective-orders" }; next;) {
    const page = P.inspect(view, next, { command });
    assert.ok(Buffer.byteLength(JSON.stringify(page)) <= 4096);
    actual.push(...page.data.filter(r => r.record === "module-table").map(({ record, ...r }) => r));
    next = page.next;
  }
  assert.deepEqual(actual, expected.rows);
  const review = P.decisionReview(view, command), full = { valid: true, issues: [], review }, compact = P.validationSummary(full);
  assert.deepEqual(review.ships[0].effectiveOrders.rows, expected.rows);
  assert.ok(compact.byCode.some(r => r.code === "EFFECTIVE_SETTING_SHADOWED"));
  assert.ok(Buffer.byteLength(JSON.stringify(compact)) <= 4096);
  assert.equal(JSON.stringify(o), before);
  const retask = Commands.effectiveOrderTable(ship, { patch: { systems: { sensor: { mode: "off" } } },
    program: ship.captain.program, time: o.time });
  assert.equal(retask.rows.find(r => r.type === "sensor").effective.mode, "off",
    "A whole-system field retasks existing groups through the same merge law as runtime.");
  assert.ok(!retask.notices.some(n => n.code === "EFFECTIVE_SETTING_SHADOWED"));
  ship.systemOwners.sensor.groups = { kind: "preset", source: "captain", id: "range-the-shooter", at: 580 };
  const recued = Commands.effectiveOrderTable(ship, { patch: { systems: { sensor: { targetId: "new-own-cue" } } } });
  assert.equal(recued.rows.find(r => r.type === "sensor").effective.targetId, "new-own-cue");
  assert.equal(recued.rows.find(r => r.type === "sensor").blocked, undefined,
    "A newly authored commander cue does not prevent the next authorized response.");
  ship.captain.responseState = [{ id: "range-the-shooter", readiness: "suspended",
    runtime: { schemaSuspension: { recovery: "Correct the old installed sensor width." } } }];
  assert.ok(Commands.effectiveOrderTable(ship).notices.some(n => n.reason === "schema-suspended"));
  const replacement = Orders.compile({ preset: "range-the-shooter", params: { duration: 5 } }, ship);
  const replaced = Commands.effectiveOrderTable(ship, { patch: { captain: replacement } });
  assert.ok(!replaced.notices.some(n => n.reason === "schema-suspended"),
    "A new program cannot inherit a same-ID suspension from the installed program.");
  assert.equal(replaced.rows.find(r => r.type === "sensor").conditional[0].admission, "recheck-at-trigger");
});
test("G31 weapon adequacy is advisory, uses original receiver evidence, and accepts actually delivered allied range", () => {
  const o = observation(), ship = o.own[0];
  ship.systems.laser = { enabled: true, mode: "auto" };
  const track = { id: "old", kind: "track", ownerId: ship.id, layer: 0, x: 100, y: 0, vx: 0, vy: 0,
    epoch: 600, measurementEpoch: 580, deliveredAt: 600, observations: 3, positionSigma: 1, velocitySigma: .1 };
  const bearing = { id: "bearing", kind: "bearing", ownerId: ship.id, layer: 0, epoch: 599, measurementEpoch: 599,
    deliveredAt: 600, bearing: .4, bearingSigma: .01 };
  o.contacts = [track, bearing, { ...track, id: "other-receiver", ownerId: "a-2", measurementEpoch: 600 }];
  const view = P.commander(o), review = P.decisionReview(view, { continue: [ship.id] }, [], { valid: true });
  const warning = review.warnings.find(w => w.code === "WEAPON_RANGE_INADEQUATE");
  assert.equal(warning.reason, "only-stale-range"); assert.equal(warning.youngestRangeAgeSeconds, 20);
  assert.equal(warning.blocking, false); assert.equal(warning.mustSee, true);
  const summary = P.validationSummary({ valid: true, issues: [], review });
  assert.equal(summary.valid, true); assert.equal(summary.blockers, 0);
  assert.ok(summary.byCode.some(r => r.code === "WEAPON_RANGE_INADEQUATE"));
  o.contacts = [bearing];
  assert.equal(P.combatEffectivenessWarnings(P.commander(o), ship).find(w => w.code === "WEAPON_RANGE_INADEQUATE").reason,
    "bearing-only-or-unqualified-range");
  const allied = { ...track, id: "ally-range", originId: "a-ally", measurementEpoch: 599, deliveredAt: 601 };
  o.contacts.push(allied);
  assert.ok(P.combatEffectivenessWarnings(P.commander(o), ship).some(w => w.code === "WEAPON_RANGE_INADEQUATE"),
    "An undelivered report cannot remove the warning.");
  allied.deliveredAt = 600;
  assert.ok(!P.combatEffectivenessWarnings(P.commander(o), ship).some(w => w.code === "WEAPON_RANGE_INADEQUATE"));
  o.contacts.push(track); ship.systems.laser = { enabled: true, mode: "track", targetId: "old" };
  assert.ok(P.combatEffectivenessWarnings(P.commander(o), ship).some(w => w.code === "WEAPON_RANGE_INADEQUATE"),
    "Fresh but unselected range cannot qualify a stale explicit designation.");
});
test("G29 bearing-only acquisition is must-see before damage even when pulse reporting is unavailable", () => {
  const o = observation();
  o.time = 60; o.rules.version = 21;
  o.own = Array.from({ length: 4 }, (_, i) => {
    const ship = structuredClone(o.own[0]); ship.id = `a-${i + 1}`;
    ship.inventory = [{ id: `${ship.id}:laser`, type: "laser", hp: 10 },
      { id: `${ship.id}:sensor`, type: "sensor", hp: 10 }, { id: `${ship.id}:drive`, type: "drive", hp: 10 }];
    ship.systems.laser = { enabled: true, mode: "auto" };
    ship.systems.sensor = { active: false, groups: [{ id: "range", moduleIds: [`${ship.id}:sensor`],
      mode: "auto", active: true, width: 2 * Math.PI }] };
    ship.effectiveSensors = ship.systems.sensor.groups;
    ship.systemOwners = { sensor: { groups: i === 1 ? { kind: "preset", source: "captain", id: "range-the-shooter", at: 40 } :
      { kind: "commander", at: 0 } } };
    ship.fireControl = { startTime: 0, endTime: 0 };
    return ship;
  });
  o.contacts = o.own.flatMap(ship => Array.from({ length: 68 }, (_, i) => ({ id: `${ship.id}:bearing-${i}`,
    ownerId: ship.id, kind: "bearing", layer: 0, epoch: 45.25, measurementEpoch: 45.25,
    deliveredAt: 45.75, bearing: .4, bearingSigma: .004 })));
  const before = JSON.stringify(o), view = P.commander(o), full = P.decisionSituation(view);
  const notices = brief => [brief.mustSee, ...(brief.alsoMustSee || [])].filter(Boolean);
  for (const brief of [full.decisionBrief, P.situationSummary(full).decisionBrief]) {
    const warning = notices(brief).find(w => w.code === "ACQUISITION_BLOCKED");
    assert.ok(warning); assert.equal(warning.count, 4);
    assert.equal(warning.evidenceScope, "own-local");
    for (const ship of o.own) assert.ok(warning.message.includes(ship.id), "One line for each of the four weapon hulls.");
    assert.match(warning.message, /no-range; measurement at t=45\.25 s \(14\.75 s ago\)/);
    assert.doesNotMatch(warning.message, /active cue|cross-fix|group shadows hull|actual unknown/);
  }
  const diagnostic = P.inspect(view, { kind: "ship", id: "a-1", facet: "acquisition" }).data;
  assert.equal(diagnostic.pulsesLastWindow, null, "Unknown pulse telemetry must not become zero.");
  assert.equal(diagnostic.applies, true);
  assert.equal(diagnostic.bottleneck.sustained, true);
  assert.equal(diagnostic.bottleneck.missingMeasurement, "no-range");
  assert.ok(Buffer.byteLength(JSON.stringify(P.situationSummary(full))) <= 4096);
  assert.equal(JSON.stringify(o), before);
  const [held, dark, relay, bare] = o.own;
  held.captain = { ...held.captain, commanderHold: { since: 55, at: 55, statedAt: 55, purpose: "Silent reserve", reviewAt: 660 } };
  held.flight = { mode: "sequence", startedAt: 30, legs: [{ mode: "coast", duration: 27 }, { mode: "coast" }] };
  held.flightProgress = { index: 1, startedAt: 57, status: "running" };
  dark.systems.sensor.groups[0].mode = "off";
  bare.captain = { ...bare.captain, commanderHoldAt: 55 };
  o.contacts.filter(c => c.ownerId === relay.id).forEach(c => { c.estimateReceiverId = held.id; });
  const postureView = P.commander(o);
  const warning = notices(P.decisionSituation(postureView).decisionBrief).find(w => w.code === "ACQUISITION_BLOCKED");
  assert.deepEqual(warning.shipIds, [relay.id, bare.id]);
  assert.equal(warning.evidenceScope, "relayed");
  assert.deepEqual(warning.evidenceScopes, { [relay.id]: "relayed", [bare.id]: "own-local" });
  for (const id of [held.id, dark.id])
    assert.equal(P.inspect(postureView, { kind: "ship", id, facet: "acquisition" }).data.bottleneck.sustained, true);
  o.contacts.forEach(c => { c.epoch = c.measurementEpoch = 59.5; c.deliveredAt = 60; });
  assert.ok(!notices(P.decisionSituation(P.commander(o)).decisionBrief).some(w => w.code === "ACQUISITION_BLOCKED"),
    "An initial half-second bearing and unknown pulse history do not establish a sustained block.");
});
test("G29 aperture matrix separates applied group writers, own provenance, aliases and fresh relayed fire evidence", () => {
  const o = observation(), ship = o.own[0];
  ship.inventory.push({ id: "sensor", type: "sensor", hp: 10 }, { id: "other-sensor", type: "sensor", hp: 10 });
  ship.systems.sensor = { mode: "off", active: false, groups: [
    { id: "range", moduleIds: ["sensor"], mode: "track", targetId: "old-cue", active: true, width: .8 },
    { id: "search", moduleIds: ["other-sensor"], mode: "fixed", heading: 0, active: true, width: 2 * Math.PI }] };
  ship.effectiveSensors = ship.systems.sensor.groups;
  ship.systemOwners = { sensor: { groups: { kind: "commander", at: 590 } } };
  ship.captain = { program: { responses: [{ id: "range-the-shooter", when: "contact-within-reach", ranging: { duration: 15 } }] } };
  const track = { kind: "track", ownerId: ship.id, layer: 0, x: 1000, y: 0, vx: 0, vy: 0,
    epoch: 600, positionSigma: 10, velocitySigma: .1, deliveredAt: 600 };
  o.contacts = [
    { ...track, id: "own-cue", aliases: ["old-cue"], sourceId: ship.id, measurementEpoch: 595, sensorModuleIds: ["sensor"] },
    { ...track, id: "own-other-aperture", sourceId: ship.id, measurementEpoch: 597, sensorModuleIds: ["other-sensor"] },
    { ...track, id: "relay-40", sourceId: "a-3", originReceiverId: "a-3", aliases: ["fleet-40"], measurementEpoch: 599,
      sensorModuleIds: ["a-3:sensor"], hiddenSourceId: "NEVER-EXPOSE",
      fireControl: { evaluatedAt: 600, standing: { evaluatedAt: 600,
        batteries: [{ moduleIds: ["laser"], eligible: false, reasons: ["hit-probability-floor"] }] } } },
    { ...track, id: "FUTURE", measurementEpoch: 601 },
    { ...track, id: "FOREIGN", ownerId: "other-receiver", measurementEpoch: 600 } ];
  const before = JSON.stringify(o), view = P.commander(o);
  let page = P.inspect(view, { kind: "contact", facet: "apertures", shipId: ship.id });
  const rows = [...page.data];
  assert.ok(Buffer.byteLength(JSON.stringify(page)) <= 4096);
  while (page.next) {
    assert.equal(page.next.shipId, ship.id); assert.equal(page.next.snapshotId, P.snapshot(view));
    page = P.inspect(view, page.next); rows.push(...page.data);
  }
  assert.equal(rows.length, 2);
  const row = rows.find(r => r.moduleId === "sensor");
  assert.equal(row.cue.targetId, "old-cue"); assert.equal(row.cue.localId, "own-cue");
  assert.equal(row.writer.shadowsHull, true); assert.equal(row.writer.explicitGroup, "range");
  assert.deepEqual(row.writer.setBy, ["commander"], "An installed future preset has not written these fields.");
  assert.equal(row.writer.conditionalWriters[0].id, "range-the-shooter");
  assert.equal(row.ownMeasurement.localId, "own-cue"); assert.equal(row.ownMeasurement.age, 5);
  assert.equal(row.ownCueMeasurement.localId, "own-cue");
  assert.equal(row.freshestDelivered.localId, "relay-40"); assert.equal(row.freshestDelivered.age, 1);
  assert.equal(row.freshestDelivered.source, "relayed"); assert.equal(row.freshestDelivered.originId, "a-3");
  assert.deepEqual(row.freshestDelivered.aliases, ["fleet-40"]);
  assert.equal(row.deliveredAssociation, "other-hypothesis", "Geometric similarity never invents an alias or cue refresh.");
  assert.equal(row.fireGate.localId, "relay-40"); assert.equal(row.fireGate.firstGate, "hit-probability-floor");
  assert.equal(row.acquisition.missingMeasurement, "precision-below-fire-threshold");
  assert.doesNotMatch(JSON.stringify(rows), /FUTURE|FOREIGN|NEVER-EXPOSE/);
  assert.equal(JSON.stringify(o), before);
  const filtered = P.inspect(view, { kind: "contact", facet: "apertures", id: "old-cue", shipId: ship.id });
  assert.equal(filtered.total, 1); assert.equal(filtered.data[0].moduleId, "sensor");
  delete ship.systems.sensor.groups;
  ship.systems.sensor = { mode: "auto", active: true };
  ship.effectiveSensors = [{ id: "sensor-all", moduleIds: ["sensor", "other-sensor"], mode: "auto", active: true, width: 1 }];
  const synthetic = P.inspect(P.commander(o), { kind: "contact", facet: "apertures", shipId: ship.id }).data[0];
  assert.equal(synthetic.writer.shadowsHull, undefined, "Synthesized sensor-all is not an authored override group.");
  delete ship.effectiveSensors;
  ship.systems.sensor = { mode: "track", targetId: "old-cue", active: true };
  ship.systemOwners.sensor.heading = { kind: "preset", source: "captain", id: "range-the-shooter", at: 580 };
  const unusedHeading = P.inspect(P.commander(o), { kind: "contact", facet: "apertures", shipId: ship.id }).data[0].writer;
  assert.equal(unusedHeading.fields.heading, "captain/range-the-shooter");
  assert.deepEqual(unusedHeading.setBy, ["commander"], "A leftover preset-owned fixed heading does not write a track cue.");
  assert.deepEqual(unusedHeading.inactiveFields, ["heading"]);
  Object.assign(ship.systems.sensor, { mode: "auto", targetId: null });
  const automatic = P.inspect(P.commander(o), { kind: "contact", facet: "apertures", shipId: ship.id }).data[0];
  assert.equal(automatic.cue.selection, "automatic-acquisition-projection");
  assert.notEqual(automatic.cue.targetId, "old-cue", "An ignored track target is not an authored automatic cue.");
});
test("an empty active search does not warn about acquisition unless the hull is receiving fire or has a designation", () => {
  const o = observation(), ship = o.own[0];
  o.contacts = [];
  ship.inventory.push({ id: "search", type: "sensor", hp: 10 });
  ship.systems.sensor = { mode: "auto", active: true, width: 2 * Math.PI };
  ship.fireControl = { startTime: 540, endTime: 600, pulsesEmitted: 0 };
  const blocker = () => {
    const b = P.decisionTurnBrief(P.commander(o)).decisionBrief;
    return [b.mustSee, ...b.exceptions].find(w => w?.code === "ACQUISITION_BLOCKED");
  };
  assert.equal(blocker(), undefined);
  ship.incomingBeams = { groups: [{ bearing: 0, lastAt: 599 }] };
  assert.match(blocker().message, /no-bearing; received fire at t=599 s \(1 s ago\)/);
  delete ship.incomingBeams;
  ship.systems.laser = { mode: "track", targetId: "undelivered-address", enabled: true };
  assert.match(blocker().message, /target-not-delivered; window ended at t=600 s \(0 s ago\)/);
});

test("G29 acquisition recovery respects surviving hardware, pulse windows and current fire gates", () => {
  const o = observation(), ship = o.own[0];
  o.rules.version = 21;
  ship.inventory.push({ id: "dead-sensor", type: "sensor", hp: 0 });
  ship.fireControl = { startTime: 540, endTime: 600, pulsesEmitted: 0 };
  const matrix = () => P.inspect(P.commander(o), { kind: "contact", facet: "apertures", shipId: ship.id }).data[0];
  let row = matrix();
  assert.equal(row.moduleId, null); assert.equal(row.acquisition.missingMeasurement, "no-bearing");
  assert.equal(row.acquisition.sustained, true);
  assert.deepEqual(row.acquisition.actions.map(a => a.action), ["no-operational-sensor"]);
  o.contacts = [{ id: "bearing", ownerId: ship.id, kind: "bearing", layer: 0, epoch: 585, measurementEpoch: 585,
    deliveredAt: 599, bearing: .5, bearingSigma: .01 }];
  ship.inventory.push({ id: "sensor1", type: "sensor", hp: 10 }, { id: "sensor2", type: "sensor", hp: 10 },
    { id: "drive1", type: "drive", hp: 10 }, { id: "burnt-drive", type: "drive", hp: 10, burnt: true });
  ship.systems.sensor = { mode: "auto", active: false };
  row = matrix();
  assert.deepEqual(row.acquisition.actions.map(a => a.action), ["active-cue"]);
  assert.equal(row.acquisition.actions[0].targetId, "bearing");
  assert.equal(row.acquisition.actions[0].edit, "systems.sensor");
  ship.inventory.find(m => m.id === "burnt-drive").burnt = false;
  assert.ok(matrix().acquisition.actions.some(a => a.action === "detach-sensor-and-drive"));
  o.contacts = [{ id: "old-range", ownerId: ship.id, kind: "track", layer: 0, epoch: 590,
    measurementEpoch: 590, deliveredAt: 600, x: 1000, y: 0, positionSigma: 1 }];
  assert.equal(matrix().acquisition.missingMeasurement, "stale-range");
  o.contacts[0].epoch = o.contacts[0].measurementEpoch = 600;
  o.contacts[0].fireControl = { evaluatedAt: 600, standing: { evaluatedAt: 600,
    batteries: [{ moduleIds: ["laser"], eligible: true, reasons: [] }] } };
  assert.equal(matrix().acquisition.status, "eligible");
  assert.equal(matrix().acquisition.sustained, false);
  assert.deepEqual(matrix().acquisition.actions, []);
  o.contacts[0].fireControl = { evaluatedAt: 600, eligible: true, reasons: [] };
  assert.equal(matrix().fireGate.status, "unavailable", "A conditional retarget is not a current standing gate.");
  ship.systems.laser = { mode: "track", targetId: "undelivered-address", enabled: true };
  const unresolved = matrix().acquisition;
  assert.equal(unresolved.missingMeasurement, "target-not-delivered");
  assert.deepEqual(unresolved.actions.map(a => a.action), ["resolve-target-address"]);
  const bearing = { id: "bearing-address", ownerId: ship.id, kind: "bearing", layer: 0,
    epoch: 585, measurementEpoch: 585, deliveredAt: 600, bearing: .5, bearingSigma: .01,
    fireControl: { evaluatedAt: 600, eligible: false, reasons: ["ranged-track-required"], standing: { evaluatedAt: 600,
      batteries: [{ moduleIds: ["laser"], eligible: true, reasons: [], engagedContactId: "old-range" }] } } };
  o.contacts.push(bearing);
  ship.systems.laser.targetId = bearing.id;
  const actual = matrix();
  assert.equal(actual.acquisition.status, "eligible", "A current standing solution may engage a different delivered target.");
  assert.equal(actual.fireGate.addressedLocalId, bearing.id);
  assert.equal(actual.fireGate.localId, "old-range");
  assert.equal(actual.fireGate.firstGate, null, "The addressed bearing's conditional rejection is not the engaged target's gate.");
  ship.systems.laser = { mode: "auto", enabled: true };
  o.contacts = [{ ...bearing, fireControl: undefined }];
  ship.systems.sensor = { groups: [
    { id: "search", moduleIds: ["sensor1"], mode: "fixed", heading: 0, active: true, width: 2 * Math.PI },
    { id: "range", moduleIds: ["sensor2"], mode: "auto", active: true, width: 2 * Math.PI,
      focusWidth: 2, schedule: { period: 2, duty: 0, phase: .25 } }] };
  const offered = matrix().acquisition.actions[0];
  assert.equal(offered.moduleId, "sensor2", "Use the ranging aperture without replacing a separate wide search.");
  assert.equal(offered.groupId, "range");
  assert.equal(offered.fields.schedule.duty, 1, "An active-cue recovery must open an authored zero-duty schedule.");
  assert.equal(offered.fields.schedule.phase, .25);
  assert.equal(offered.fields.focusWidth, offered.fields.width, "A narrowed complete group must retain a valid focus width.");
});
test("G28 compact picture groups thousands of independent estimates without changing targeting or raw pages", () => {
  const o = observation();
  o.contacts = Array.from({ length: 4570 }, (_, i) => ({ id: `hypothesis-${i}`, ownerId: "a-1", kind: "track",
    layer: 0, x: (i % 3) * 10000, y: 0, vx: 0, vy: 0, epoch: 600, measurementEpoch: 600 - i % 5,
    deliveredAt: 600, positionSigma: 1, velocitySigma: .1, observationId: `independent-${i}`, hiddenSourceId: "DO-NOT-READ" }));
  const before = JSON.stringify(o), view = P.commander(o), picture = P.trackPicture(view);
  assert.equal(picture.total, 3);
  assert.equal(picture.receiverHypotheses, 4570);
  assert.equal(picture.rows.reduce((n, r) => n + r.likelySameObject.receiverHypotheses, 0), 4570);
  assert.ok(picture.rows.every(r => r.likelySameObject.fused === false && r.likelySameObject.distinctHullCount === "unknown"));
  assert.ok(picture.rows.every(r => r.uncertainty.positionSigmaKm === 1 && r.evidenceAgeSeconds === 0));
  assert.ok(Buffer.byteLength(JSON.stringify(P.inspect(view, { kind: "contact", facet: "picture" }))) <= 4096);
  assert.equal(P.inspect(view, { kind: "contact", facet: "lookup" }).total, 3);
  assert.equal(P.inspect(view, { kind: "contact", facet: "summary" }).total, 3);
  const memberPage = P.inspect(view, picture.rows[0].members);
  assert.equal(memberPage.total, picture.rows[0].likelySameObject.reports);
  const last = P.inspect(view, { kind: "contact", facet: "full", cursor: 4569, snapshotId: P.snapshot(view) });
  assert.equal(last.total, 4570);
  assert.equal(last.data.length, 1);
  const target = P.resolveReceiverContact(view, "hypothesis-4569", "a-1");
  assert.equal(target.contact.id, "hypothesis-4569", "Display correlation never installs a target alias.");
  assert.equal(JSON.stringify(o), before);
  assert.doesNotMatch(JSON.stringify(picture), /DO-NOT-READ/);
});
test("G28 picture preserves resolved scans, layer/parallax boundaries and non-transitive uncertainty", () => {
  const o = observation(), track = (id, x, extra = {}) => ({ id, ownerId: "a-1", kind: "track", layer: 0,
    x, y: 0, vx: 0, vy: 0, epoch: 600, measurementEpoch: 600, deliveredAt: 600,
    positionSigma: 1, velocitySigma: .1, observationId: id, ...extra });
  o.contacts = [track("a", 0), track("b", 3), track("c", 6)];
  assert.equal(P.trackPicture(P.commander(o)).total, 2, "Overlapping chains cannot bridge incompatible endpoint estimates.");
  o.contacts = [track("a", 0, { scanId: "scan" }), track("b", 0, { scanId: "scan" }),
    track("other-layer", 0, { layer: 1 }), track("unknown-sigma", 0, { velocitySigma: null }),
    track("not-yet-delivered", 0, { deliveredAt: 601 })];
  assert.equal(P.trackPicture(P.commander(o)).total, 4);
  o.contacts = [track("resolved-a", 0, { resolvedWith: ["resolved-b"] }), track("resolved-b", 0)];
  assert.equal(P.trackPicture(P.commander(o)).total, 2, "Delivered explicit resolution outranks geometric overlap.");
  o.contacts = [0, 1, 2].map((n) => ({ id: `bearing-${n}`, ownerId: "a-1", kind: "bearing", layer: 0,
    epoch: 600, measurementEpoch: 600, deliveredAt: 600, receiverX: n === 2 ? 10 : 0, receiverY: 0,
    bearing: n === 1 ? -Math.PI + .001 : Math.PI - .001, bearingSigma: .01 }));
  const picture = P.trackPicture(P.commander(o));
  assert.equal(picture.total, 2, "Wraparound angles correlate only at the same delivered receiver pose.");
  assert.ok(picture.rows.every(r => r.uncertainty.rangeKm === null));
  o.contacts = Array.from({ length: 100 }, (_, i) => track(`separate-${i}`, i * 100));
  const bounded = P.trackPicture(P.commander(o));
  assert.equal(bounded.total, 100);
  assert.ok(bounded.unassessedAssociations > 0, "Untested associations are explicit and preserve their rows.");
});
test("bearing geometry compares the delivered ray with public sites at measurement, not the current map", () => {
  const o = observation();
  o.rules.captureAltitude = 160;
  o.bodies = [{ id: "star", x: 0, y: 0 }, { id: "site", radius: 100, parentId: "star",
    orbitRadius: 5000, phase: 0, direction: 1, period: 500, x: 1545, y: 4755 }];
  const ray = { id: "ray", ownerId: "a-1", kind: "bearing", layer: 0, measurementEpoch: 500, epoch: 590,
    deliveredAt: 599, receiverX: 1000, receiverY: 220, bearing: 0, bearingSigma: .01 };
  o.contacts = [ray];
  const view = P.commander(o), row = P.trackPicture(view).rows[0];
  assert.equal(row.uncertainty.rangeKm, null);
  assert.equal(row.siteRay.at, 500);
  assert.deepEqual(row.siteRay.sites, [{ bodyId: "site", centerMissKm: 220 }]);
  assert.deepEqual(P.fleetContacts(view)[0].siteRay, row.siteRay);
  for (const patch of [{ layer: 1 }, { bearing: Math.PI }, { receiverY: 261 }, { receiverX: 5000 },
    { deliveredAt: 601 }, { stale: true }, { measurementEpoch: 600 }, { receiverX: undefined }])
    assert.equal(P.bearingSiteCue(view, { ...ray, ...patch }), undefined, JSON.stringify(patch));
  assert.equal(P.bearingSiteCue({ ...view, publicRelicSites: [] }, ray), undefined);
});
test("G28 readiness and legality retain known laser/payload exposure without claiming survival", () => {
  const o = observation(), ship = o.own[0];
  Object.assign(o, { time: 162.75, rules: { version: 21, engagementRange: 2000, blastRadius: 12 } });
  ship.flight = { mode: "capture", bodyId: "site" };
  o.contacts = [{ id: "delivered-threat", ownerId: ship.id, kind: "track", layer: 0, epoch: 162.75,
    measurementEpoch: 162, deliveredAt: 162.75, x: 1000, y: 0, vx: 0, vy: 0,
    positionSigma: 1, velocitySigma: 0, bands: { laser: { state: "present", epoch: 162 }, warhead: { state: "weak", epoch: 162 } } }];
  const path = { id: ship.id, captureApproach: { bodyId: "site", captureReady: { epoch: 436.045, geometryMet: true } },
    points: [{ time: 162.75, x: 0, y: 0, layer: 0, segment: 0, mode: "capture" },
      { time: 436.045, x: 1000, y: 0, layer: 0, segment: 0, mode: "capture" }] };
  const view = P.commander(o), before = JSON.stringify(o);
  path.exposure = P.routeExposure(view, path);
  const preview = { start: 162.75, end: 436.045, paths: [path] };
  const row = P.coordinationSummary(view, preview).rows[0];
  assert.equal(row.arrivalAt, 436.045);
  assert.match(row.assumptions, /Uncontested.*no enemy fire.*not survival/);
  assert.equal(row.threats.laser.referenceReachKm, 2000);
  assert.equal(row.threats.payload.referenceBlastRadiusKm, 12);
  assert.equal(row.threats.laser.firstPossibleExposureAt, 162.75);
  assert.equal(row.threats.laser.maxNominalSeconds, 273.295);
  assert.ok(row.threats.payload.firstPossibleExposureAt < row.arrivalAt);
  const compact = P.compactAgentPreview(preview, { view });
  assert.match(compact.paths[0].arrivalForecast.assumptions, /no enemy fire/);
  assert.equal(compact.paths[0].arrivalForecast.threats.laser.referenceReachKm, 2000);
  const validation = P.validationSummary({ valid: true, forecast: [{ ...path, shipId: ship.id }] });
  assert.equal(validation.valid, true);
  assert.match(validation.threats.assumptions, /not survival or protection/);
  assert.equal(validation.threats.rows[0][2], 162.75);
  assert.ok(Buffer.byteLength(JSON.stringify(validation)) < 4096);
  assert.equal(JSON.stringify(o), before);
  o.contacts[0].bands.laser.epoch = 163;
  o.contacts[0].bands.warhead.state = "not-detected";
  const unknown = P.routeThreatSummary({ id: ship.id, exposure: P.routeExposure(P.commander(o), path) });
  assert.equal(unknown.laser.rangedHypotheses, 0, "Future bands are not delivered threat evidence.");
  assert.equal(unknown.payload.maxPossibleSeconds, null, "Not-detected never certifies absence.");
  Object.assign(o.contacts[0], { kind: "bearing", bearing: 0, bearingSigma: .1 });
  o.contacts[0].bands.laser.epoch = 162;
  const bearing = P.routeThreatSummary({ id: ship.id, exposure: P.routeExposure(P.commander(o), path) });
  assert.equal(bearing.laser.bearingOnlyHypotheses, 1);
  assert.equal(bearing.laser.firstPossibleExposureAt, null, "Known emission without range supplies no exposure time.");
  assert.match(P.routeThreatSummary({ id: ship.id }).status, /not-assessed/);
});
test("strike laser screen distinguishes planning-start inclusion from a crossing just after it", () => {
  const o = observation(), ship = o.own[0], time = 780;
  Object.assign(o, { time, rules: { version: 21, engagementRange: 2000, blastRadius: 12 },
    contacts: [{ id: "delivered-laser", ownerId: ship.id, kind: "track", layer: 0,
      epoch: time, measurementEpoch: time, deliveredAt: time, x: 2000, y: 0, vx: 0, vy: 0,
      positionSigma: 1, velocitySigma: 0, bands: { laser: { state: "present", epoch: time } } }] });
  const view = P.commander(o);
  const point = (time, x) => ({ time, x, y: 0, layer: 0, segment: 0 });
  const screen = points => P.strikeDefensiveExposure(view, { id: ship.id, points }, { startedAt: 865 });
  const atBoundary = screen([point(time, 0), point(865, 1)]);
  assert.equal(atBoundary.firstExposureAt, time);
  const later = screen([point(time, -.00025), point(time + 1, .99975), point(865, 1)]);
  assert.ok(later.firstExposureAt > time && later.firstExposureAt < time + .001);
  assert.equal(later.firstPossibleExposureAt, time);
  const missingStart = screen([point(time + .5, 1), point(865, 1)]);
  assert.equal(missingStart.firstExposureAt, time + .5);
  assert.equal(missingStart.unassessedSeconds, .5);
});
test("G23 payload exposure keeps off-axis, duty gaps, stale uncertainty and foreign evidence distinct", () => {
  const o = observation(), ship = o.own[0]; o.rules.version = 21;
  ship.inventory = ["drive", "warhead", "deceiver"].map(type => ({ id: type, type, hp: 35 }));
  ship.systems.deceiver = { mode: "fixed", heading: 0, width: .15, effect: "conceal", signalTargetId: "self",
    concealBands: ["drive", "warhead", "deceiver"], schedule: { period: 10, duty: .5, phase: 0 } };
  o.contacts = [{ id: "off-axis", ownerId: ship.id, kind: "track", layer: 0, x: 0, y: 100,
    vx: 0, vy: 0, epoch: 600, measurementEpoch: 599, deliveredAt: 600, positionSigma: .1, velocitySigma: .001 },
  { id: "SECRET-OTHER-RECEIVER", ownerId: "a-2", kind: "track", layer: 0, x: 100, y: 0,
    vx: 0, vy: 0, epoch: 600, deliveredAt: 600, positionSigma: 0, velocitySigma: 0 }];
  const segments = [{ legIndex: 0, mode: "coast", from: { time: 600, x: 0, y: 0, layer: 0 },
    through: { time: 606, x: 0, y: 0, layer: 0 }, thrustOnSeconds: 0, thrustOffSeconds: 6, peakForce: 0 }];
  let summary = P.payloadEmissionSummary(P.commander(o), ship, segments);
  assert.equal(summary.rows[0].concealment[0].from.rows[0].coverage, "outside");
  assert.equal(summary.rows[0].concealment[0].through.rows[0].coverage, "inactive");
  assert.equal(summary.rows[0].concealment[0].through.rows[0].originalEvidenceAgeSeconds, 7);
  assert.doesNotMatch(JSON.stringify(summary), /SECRET-OTHER-RECEIVER/);
  delete o.contacts[0].velocitySigma;
  summary = P.payloadEmissionSummary(P.commander(o), ship, segments);
  assert.equal(summary.rows[0].concealment[0].from.rows[0].coverage, "unknown");
  assert.match(summary.basis, /active echoes cannot be concealed/);
  assert.ok(Buffer.byteLength(JSON.stringify(summary)) < 4096);
});
test("G20 own blast receipts explain losses without inventing laser fire or an opposing weapon identity", () => {
  const o = observation(), ship = o.own[0];
  ship.alive = false; ship.inventory.forEach(m => { m.hp = 0; });
  o.turnReport = { startTime: 540, endTime: 600, hardwareLoss: [{
    shipIdAtStart: ship.id, moduleId: "laser", before: 10, after: 0, hpLost: 10 }] };
  o.events = [{ type: "combat-kill", shipId: ship.id, at: 580, cause: "blast", actorId: "SECRET-EMITTER" },
    { type: "combat-kill", shipId: ship.id, at: 601, cause: "laser" }];
  o.contacts = [{ id: "unranged", kind: "bearing", ownerId: ship.id, bearing: 0, layer: 0,
    epoch: 599, deliveredAt: 599, sourceId: "passive" }];
  const view = P.commander(o), damage = P.ownDamageSummary(view);
  assert.deepEqual(damage.ships[0].causes, ["blast"]); assert.match(damage.ships[0].source, /blast/);
  const warning = P.underFireWithoutRange(view);
  assert.equal(warning.code, "OWN_BLAST_LOSS_WITHOUT_RANGE");
  assert.match(warning.message, /No current receiver-local range: a-1/);
  assert.doesNotMatch(JSON.stringify(damage) + JSON.stringify(warning), /SECRET-EMITTER|range-the-shooter/);
  o.contacts.push({ ...o.contacts[0], id: "ranged", kind: "track", ownerId: "a-2", x: 100, y: 0 });
  assert.equal(P.underFireWithoutRange(P.commander(o)).code, "OWN_BLAST_LOSS_WITHOUT_RANGE");
  o.contacts[1].ownerId = ship.id;
  const ranged = P.underFireWithoutRange(P.commander(o));
  assert.equal(ranged.code, "OWN_BLAST_LOSS");
  assert.match(ranged.message, /Own blast losses: a-1; latest receipt at t=580 s \(20 s ago\)/);
  assert.doesNotMatch(ranged.message, /No current receiver-local range/);
  o.events[0].cause = "laser";
  assert.match(P.ownDamageSummary(P.commander(o)).ships[0].source, /laser/);
  delete o.events[0].cause; o.contacts = [];
  assert.equal(P.ownDamageSummary(P.commander(o)).ships[0].causeBasis, "unknown");
  assert.equal(P.underFireWithoutRange(P.commander(o)), null);
});
test("G20 clear public route retains seconds-away residual blast exposure and original delivered uncertainty", () => {
  const o = observation(); o.rules.version = 21; o.rules.blastRadius = 12;
  Object.assign(o.own[0], { vx: 0, vy: 0, radius: 1 });
  o.contacts = [{ id: "approach154", ownerId: "a-1", kind: "track", layer: 0, x: 26, y: 3.6, vx: -10, vy: 0,
    epoch: 600, measurementEpoch: 599, deliveredAt: 599.5, positionSigma: 3.1, velocitySigma: 0 }];
  const path = { id: "a-1", points: [{ time: 600, layer: 0, segment: 0, x: 0, y: 0, legIndex: 0, mode: "burn" },
    { time: 608, layer: 0, segment: 0, x: 0, y: -2, legIndex: 0, mode: "burn" }] };
  const result = P.coordinationSummary(P.commander(o), { paths: [path], end: 608 }, {});
  const blast = result.rows[0].blastClosePass;
  assert.equal(blast.status, "conditional-nominal-close-pass");
  assert.ok(blast.firstAt < 602 && blast.nominalSeconds > 0);
  assert.ok(blast.closestApproachKm > 3.6 && blast.closestApproachKm < 5);
  assert.ok(blast.possibleSeconds >= blast.nominalSeconds);
  assert.equal(result.blastRisk.hulls, 1);
  const compact = P.previewSummary({ previewId: "test", forecast: { coordinationSummary: result } });
  assert.equal(compact.coordination[0].coordination.blastRisk.hulls, 1);
  assert.match(blast.meaning, /clear public-surface route is not blast-safe/);
  assert.deepEqual(P.coordinationSummary(P.commander({ ...o, hiddenWorld: { enemy: "secret" } }), { paths: [path], end: 608 }, {}), result);
  o.contacts[0].deliveredAt = 601;
  assert.equal(P.coordinationSummary(P.commander(o), { paths: [path], end: 608 }, {}).rows[0].blastClosePass.nominalSeconds, null);
  o.contacts[0].deliveredAt = 599.5; o.contacts[0].y = 20;
  assert.equal(P.coordinationSummary(P.commander(o), { paths: [path], end: 608 }, {}).rows[0].blastClosePass.status,
    "conditional-uncertainty-close-pass");
});
test("G20 compact lookup resolves retired receiver addresses, labels dead receivers and pages a large hypothesis set", () => {
  const o = observation(), origin = { observerId: "dead-own", trackId: "old-target" };
  o.own.push({ id: "dead-own", alive: false, layer: 0, inventory: [] });
  o.contacts = [{ id: "live-local", ownerId: "a-1", origin, kind: "track", layer: 0,
    epoch: 600, measurementEpoch: 599, deliveredAt: 600, x: 10, y: 0, vx: 0, vy: 0, observationId: "relayed" }];
  const id = `fleet:${JSON.stringify(["dead-own", "old-target"])}`, view = P.commander(o);
  const lookup = P.inspect(view, { kind: "contact", id, shipId: "a-1", facet: "lookup" }).data;
  assert.equal(lookup.rows[0].localId, "live-local"); assert.equal(lookup.rows[0].evidence.ageSeconds, 1);
  assert.match(lookup.meaning, /not authenticated enemy hulls/);
  assert.equal(P.inspect(view, { kind: "contact", id: "missing", facet: "lookup" }).data.total, 0);
  for (let i = 0; i < 1100; i++) o.contacts.push({ ...o.contacts[0], id: `h${i}`, origin: { observerId: "a-1", trackId: `h${i}` }, observationId: `o${i}` });
  const page = P.inspect(P.commander(o), { kind: "contact", facet: "lookup" });
  assert.equal(page.total, 48); assert.ok(page.next);
  assert.ok(page.indexCoverage.totalReports > 1000);
  assert.equal(page.indexCoverage.omittedReports, page.indexCoverage.totalReports - 48);
  const exact = P.inspect(P.commander(o), { kind: "contact", facet: "full", cursor: 1100 });
  assert.equal(exact.total, 1101); assert.equal(exact.data.length, 1);
  assert.ok(Buffer.byteLength(JSON.stringify(page)) < 4096);
});
test("G17 jam screen status uses own periodic clocks and receiver-delivered geometry, not enemy truth", () => {
  const o = observation(), ship = o.own[0]; o.rules.version = 21;
  Object.assign(ship, { vx: 0, vy: 0 });
  ship.inventory.push({ id: "jam", type: "deceiver", hp: 35 });
  ship.systems.deceiver = { mode: "fixed", heading: 0, width: .35, effect: "conceal" };
  o.own.push({ id: "dart", alive: true, x: 0, y: 0, vx: 10, vy: 0, layer: 0,
    inventory: [{ id: "warhead", type: "warhead", hp: 35 }], flight: { mode: "strike", contactId: "target" }, systems: {} });
  o.contacts = [{ id: "target", ownerId: ship.id, kind: "track", layer: 0, x: 10000, y: 0, vx: 0, vy: 0,
    epoch: 599, measurementEpoch: 598, deliveredAt: 599, positionSigma: 1, velocitySigma: .1 }];
  let view = P.commander(o);
  assert.deepEqual(P.jammingWarnings(view, null), P.jammingWarnings(view));
  assert.equal(P.jammingWarnings(view)[0].code, "JAM_SCREEN_NOT_SCHEDULED");
  const brief = P.situationSummary(P.decisionSituation(view));
  assert.match(JSON.stringify(brief.decisionBrief), /JAM_SCREEN_NOT_SCHEDULED/);
  const command = { groups: [{ shipIds: [ship.id], systems: { deceiver: { effect: "jam",
    schedule: { period: 60, duty: .5, phase: 605 } } } }] };
  assert.deepEqual(P.jammingWarnings(view, command), []);
  let jam = P.jammingSummary(view, view.own[0], command);
  assert.equal(jam.onNow, false); assert.equal(jam.groups[0].nextOnAt, 605);
  assert.deepEqual(jam.projectedNoise[0].noiseFloor, [1, 1]);
  o.time = 605; view = P.commander(o);
  jam = P.jammingSummary(view, view.own[0], command);
  assert.equal(jam.onNow, true);
  assert.equal(jam.projectedNoise[0].evidenceAgeSeconds, 7);
  assert.ok(Math.abs(jam.projectedNoise[0].noiseFloor[0] - 1.8) < 1e-9);
  assert.ok(Math.abs(jam.projectedNoise[0].noiseFloor[1] - 7.4) < 1e-9);
  o.opponent = { sensors: 900, shieldCharge: "SECRET" };
  assert.deepEqual(P.jammingSummary(P.commander(o), P.commander(o).own[0], command), jam);
  const off = structuredClone(command); off.groups[0].systems.deceiver.schedule.duty = 0;
  assert.equal(P.jammingWarnings(view, off).length, 1);
  ship.inventory.find(m => m.id === "jam").hp = 0;
  assert.deepEqual(P.jammingWarnings(P.commander(o)), []);
});
test("G17 contact audit preserves current gates, original age, priority and cue ownership in bounded exact pages", () => {
  const o = observation(), ship = o.own[0];
  ship.inventory.push({ id: "sensor", type: "sensor", hp: 35 });
  ship.systems.sensor = { mode: "track", targetId: "old", active: true, heading: 0, width: .35 };
  ship.systemOwners = { sensor: { targetId: { kind: "captain", at: 590 } } };
  ship.systems.laser = { mode: "track", targetIds: ["old"], enabled: true, firePolicy: "standard" };
  const probability = { value: .000313, basis: "delivered-position-covariance", evaluatedAt: 600, evidenceEpoch: 599 };
  o.contacts = [{ id: "fresh", aliases: ["old"], ownerId: ship.id, kind: "track", layer: 0, x: 1000, y: 0, vx: 0, vy: 0,
    epoch: 600, measurementEpoch: 599, deliveredAt: 599.9, positionSigma: 20, velocitySigma: .1,
    fireControl: { evaluatedAt: 600, standing: { evaluatedAt: 600, batteries: [{ moduleIds: ["laser"], eligible: false,
      reasons: ["hit-probability-floor"], laneClearance: "clear", standardProbability: probability }] } } }];
  const row = P.inspect(P.commander(o), { kind: "contact", id: "old", shipId: ship.id, facet: "audit" }).data.rows[0];
  assert.equal(row.localId, "fresh"); assert.equal(row.priority, 1);
  assert.equal(row.evidence.age, 1); assert.equal(row.evidence.observedAt, 599);
  assert.equal(row.firstGate, "hit-probability-floor"); assert.deepEqual(row.probability, probability);
  assert.equal(row.probabilityProvenance.evaluatedAt, 600);
  assert.equal(row.cues[0].owner.kind, "captain"); assert.equal(row.lane.result, "clear");
  ship.systems.laser.targetIds = ["another-contact"];
  o.contacts[0].fireControl.standing.batteries[0].eligible = true;
  o.contacts[0].fireControl.standing.batteries[0].reasons = [];
  const excluded = P.inspect(P.commander(o), { kind: "contact", id: "old", shipId: ship.id, facet: "audit" }).data.rows[0];
  assert.equal(excluded.firstGate, "not-in-priority-list");
  assert.equal(excluded.current, "blocked");
  ship.systems.laser.targetIds = ["old"];
  Object.assign(ship.systems.sensor, { mode: "auto", targetId: null });
  assert.equal(P.inspect(P.commander(o), { kind: "contact", facet: "audit" }).data.rows[0].cues[0].selection,
    "automatic-acquisition-projection");
  o.contacts[0].fireControl.standing.evaluatedAt = 599;
  assert.equal(P.inspect(P.commander(o), { kind: "contact", facet: "audit" }).data.rows[0].probability, null);
  const many = observation(); reports(many); const view = P.commander(many), ids = [];
  let page = P.inspect(view, { kind: "contact", facet: "audit" });
  do {
    assert.ok(Buffer.byteLength(JSON.stringify(page)) <= 4096);
    ids.push(...page.data.rows.map(r => r.localId));
    page = page.next ? P.inspect(view, page.next) : null;
  } while (page);
  assert.equal(new Set(ids).size, 113);
});
test("G18 coordination reports final-goal spread and all-leg exposure without equating range relief with cover", () => {
  const o = observation(), first = o.own[0];
  first.x = first.y = first.vx = first.vy = 0;
  const second = structuredClone(first); second.id = "a-2"; o.own.push(second);
  o.contacts = [{ id: "delivered", ownerId: first.id, kind: "track", layer: 0, x: 1000, y: 0, vx: 0, vy: 0,
    measurementEpoch: 600, stateEpoch: 600, deliveredAt: 600, positionSigma: 1, velocitySigma: .1 }];
  const points = [0, 1000, 4000, 6000].map((x, i) => ({ time: 600 + 20 * i, x, y: 0, vx: 50, vy: 0,
    layer: 0, segment: 0, legIndex: i < 2 ? 0 : 1, mode: i < 2 ? "capture" : "coast" }));
  const forecast = { start: 600, end: 660, paths: [first, second].map((s, i) => ({
    id: s.id, points, captureApproach: { captureReady: { epoch: 620 + 20 * i } } })) };
  const command = { groups: [{ shipIds: [first.id, second.id], flight: { mode: "capture", bodyId: "public-site" } }] };
  const result = P.coordinationSummary(P.commander(o), forecast, command);
  assert.equal(result.arrivalGroups[0].arrivalSpreadSeconds, 20);
  assert.equal(result.rows[0].etaSeconds, 20);
  assert.ok(result.rows[0].exposure.nominalSeconds > 33 && result.rows[0].exposure.nominalSeconds < 34);
  assert.ok(result.rows[0].exposure.firstRangeReliefAt > 633);
  assert.ok(result.rows[0].exposure.outsideNominalSeconds > 26);
  assert.match(result.rows[0].bodyScreening, /unassessed/);
  assert.match(result.rows[0].arrivalBasis, /continuous attendance not certified/);
  assert.deepEqual(P.coordinationSummary(P.commander({ ...o, enemyTruth: { id: "unseen", charge: 999,
    x: 0, y: 0, futureHits: ["forbidden"] } }), forecast, command), result);
  o.contacts = [];
  assert.equal(P.coordinationSummary(P.commander(o), forecast, command).rows[0].exposure.nominalSeconds, null);
});
test("G18 payload coordination separates integrated range entry from a cold CV reference", () => {
  const o = observation(), first = o.own[0];
  first.x = first.y = first.vy = 0; first.vx = 20;
  first.inventory.push({ id: "warhead1", type: "warhead", hp: 35 });
  const second = structuredClone(first); second.id = "a-2"; second.inventory = second.inventory.map(m => ({ ...m, id: "second-" + m.id }));
  o.own.push(second);
  o.contacts = [first, second].map((s, i) => ({ id: "target-" + i, aliases: ["enemy"], ownerId: s.id,
    kind: "track", layer: 0, x: 1000, y: 0, vx: 0, vy: 0, measurementEpoch: 600, stateEpoch: 600,
    deliveredAt: 600, positionSigma: 1, velocitySigma: .1, observationId: "same-delivered-origin" }));
  const forecast = { start: 600, end: 660, paths: [first, second].map((s, i) => ({ id: s.id, points: [
    { time: 600, x: 0, y: 0, vx: 20, vy: 0, layer: 0, segment: 0, mode: "strike" },
    { time: 660, x: i ? 1000 : 1200, y: 0, vx: 20, vy: 0, layer: 0, segment: 0, mode: "strike" },
  ] })) };
  const result = P.coordinationSummary(P.commander(o), forecast, { groups: [first, second].map((s, i) => ({
    shipIds: [s.id], flight: { mode: "strike", contactId: "target-" + i } })) });
  assert.equal(result.rows[0].fleetTargetId, result.rows[1].fleetTargetId);
  assert.equal(result.payloadArrivalTogether[0].integratedRoute.spreadSeconds, 9);
  assert.equal(result.payloadArrivalTogether[0].integratedRoute.withinTolerance, false);
  assert.equal(result.payloadArrivalTogether[0].coldCoastReference.withinTolerance, true);
  assert.equal(result.rows[0].arrivalAt, null, "Range entry is not strike completion.");
  assert.equal(result.rows[0].rangeEntryAt, 645);
  for (let i = 2; i < 9; i++) {
    const s = structuredClone(first); s.id = "a-" + (i + 1);
    s.inventory = s.inventory.map(m => ({ ...m, id: s.id + "-" + m.id }));
    o.own.push(s);
    o.contacts.push({ ...o.contacts[0], id: "target-" + i, ownerId: s.id });
    forecast.paths.push({ ...forecast.paths[0], id: s.id });
  }
  const large = P.coordinationSummary(P.commander(o), forecast, { groups: o.own.map((s, i) => ({
    shipIds: [s.id], flight: { mode: "strike", contactId: "target-" + i } })) });
  assert.equal(large.payloadArrivalTogether[0].integratedRoute.total, 9);
  assert.equal(large.payloadArrivalTogether[0].integratedRoute.withinTolerance, null);
  assert.equal(large.payloadArrivalTogether[0].omittedShips, 1);
});
test("G18 oversized alternative summaries retain coordination and omission counts without mutating forecasts", () => {
  const o = observation(), view = P.commander(o), command = { groups: [{ shipIds: ["a-1"],
    flight: { mode: "capture", bodyId: "public-site" } }] };
  const forecast = { start: 600, end: 660, assumes: "relic-present", paths: Array.from({ length: 32 }, (_, i) => ({
    id: "a-" + (i + 1), failure: { code: "GOAL_TIMEOUT", time: 640, legIndex: 0 },
    points: [{ time: 600, x: 0, y: 0, layer: 0 }, { time: 660, x: 100, y: 0, layer: 0 }],
  })) };
  const value = { previewId: "known", snapshotId: "snapshot", pathAccess: { tool: "inspect_preview", previewId: "known" },
    alternatives: ["one", "two", "three", "four"].map(name => ({ name, forecast: P.compactAgentPreview(forecast, { view, command }) })) };
  const before = structuredClone(value), summary = P.previewSummary(value);
  assert.ok(Buffer.byteLength(JSON.stringify(summary)) < 4096);
  assert.equal(summary.previewId, "known");
  assert.equal(summary.coordination[0].coordination.total, 32);
  assert.ok(summary.coordination[0].coordination.omittedFailures >= 24);
  assert.equal(summary.assumes, "relic-present");
  assert.deepEqual(value, before);
});
test("G17 effective owner diff distinguishes intentional groups and captain amendments, with grouped restoration", () => {
  const Commands = require("../play-commands.js"), o = observation(), ship = o.own[0];
  ship.inventory.push({ id: "sensor", type: "sensor", hp: 35 });
  ship.systems.sensor = { mode: "fixed", heading: 0, width: 2, groups: [{
    id: "intentional", name: "Intentional", moduleIds: ["sensor"], mode: "fixed", heading: 1, width: .35,
  }] };
  ship.systemOwners = { sensor: { groups: { kind: "commander", at: 590 } } };
  let fields = Commands.effectiveOrderDiff(ship).find(r => r.moduleId === "sensor").fields;
  assert.equal(fields.find(f => f.path === "heading").ownershipClass, "intentional-commander-group");
  ship.captain = { fleetDirective: { systems: structuredClone(ship.systems) }, program: { responses: [] }, responseState: [
    { id: "cue", restoration: { modules: { sensor: { heading: { value: 0, owner: { kind: "commander" },
      expectedValue: 1, expectedOwner: { kind: "captain", at: 600 }, restorable: true } } } } },
  ] };
  ship.inventory.at(-1).missionOwners = { heading: { kind: "captain", at: 600 } };
  fields = Commands.effectiveOrderDiff(ship).find(r => r.moduleId === "sensor").fields;
  assert.equal(fields.find(f => f.path === "heading").ownershipClass, "captain-amendment");
  let page = P.inspect(P.commander(o), { kind: "orders", id: ship.id, facet: "effective-orders" }), restored;
  do { restored ||= page.data.find(r => r.record === "restoration"); page = page.next ? P.inspect(P.commander(o), page.next) : null; } while (page);
  assert.equal(restored.fields[0].state, "eligible-if-unchanged");
  ship.systems.sensor.groups[0].heading = 2;
  ship.systemOwners.sensor.groups.at = 601;
  page = P.inspect(P.commander(o), { kind: "orders", id: ship.id, facet: "schedules" });
  restored = undefined;
  do { restored ||= page.data.find(r => r.record === "restoration"); page = page.next ? P.inspect(P.commander(o), page.next) : null; } while (page);
  assert.equal(restored.fields[0].state, "keeps-current-field");
});
test("G17 selected payload approach separates integrated and cold reference arrivals, and unknown arrivals cannot pass together", () => {
  const o = observation(); o.time = 0; o.bodies[0].x = 1000; o.bodies[0].vx = 0; o.bodies[0].vy = 0;
  Object.assign(o.own[0], { vx: 10, vy: 0 });
  o.own.push({ ...structuredClone(o.own[0]), id: "a-2", x: -100 });
  const forecast = { horizon: 120, end: 120, paths: o.own.map(s => ({ id: s.id, points: [
    { time: 0, x: s.x, y: 0, layer: 0, segment: 0, mode: "coast" },
    { time: 120, x: s.x + 1200, y: 0, layer: 0, segment: 0, mode: "coast" },
  ] })) };
  const options = { shipIds: ["a-1", "a-2"], bodyId: "site", rangeKm: 100, toleranceSeconds: 5 };
  const plot = P.payloadApproach(P.commander(o), forecast, options);
  assert.deepEqual(plot.rows.map(r => r.coastReference.entryAt), [90, 100]);
  assert.deepEqual(plot.rows.map(r => r.route.entryAt), [90, 100]);
  assert.equal(plot.arrivalTogether.integratedRoute.spreadSeconds, 10);
  assert.equal(plot.arrivalTogether.integratedRoute.withinTolerance, false);
  o.bodies[0].radius = 200;
  assert.equal(P.payloadApproach(P.commander(o), forecast, options).rows[0].coastReference.entryAt, 70);
  delete o.bodies[0].radius;
  o.own[1].layer = 1;
  forecast.paths[1].points = [{ time: 0, x: -100, y: 0, layer: 1, segment: 0, mode: "translate" },
    { time: 60, x: 500, y: 0, layer: 0, segment: 1, mode: "coast" },
    { time: 120, x: 1100, y: 0, layer: 0, segment: 1, mode: "coast" }];
  const translated = P.payloadApproach(P.commander(o), forecast, options);
  assert.equal(translated.rows[1].route.entryAt, 100);
  assert.equal(translated.rows[1].coastReference.entryAt, null);
  assert.equal(translated.rows[1].coastReference.relativeSpeedKmS, null);
  forecast.paths[1].failure = { time: 95 };
  const failed = P.payloadApproach(P.commander(o), forecast, options);
  assert.equal(failed.rows[1].route.entryAt, null);
  assert.equal(failed.arrivalTogether.integratedRoute.withinTolerance, null);
  const unranged = P.payloadApproach(P.commander(o), forecast, { ...options, bodyId: undefined, contactId: "unseen" });
  assert.ok(unranged.rows.every(r => r.status === "unavailable"));
  assert.equal(unranged.arrivalTogether.coldCoastReference.withinTolerance, null);
});
test("G17 protected contest qualifies geometry with own hardware and full-route exposure, never private securing or survival", () => {
  const o = observation(); o.scenario = { id: "skirmish-v2", bodyId: "site", defenderSide: "b", attackerSide: "a",
    excavationDone: 2950, remainingSecureTime: 950, timeLimit: 1200 };
  o.own[0].inventory.push({ id: "capture", type: "capture", hp: 35 });
  const forecast = { paths: [{ id: "a-1", captureApproach: { bodyId: "site", captureReady: { epoch: 1056 } },
    exposure: { start: 600, through: 1100, anyContactExposedSeconds: 240, anyContactPossibleExposedSeconds: 260,
      unassessedWithinSeconds: 0, omittedContacts: 0 } }] };
  let row = P.previewObjective(forecast, P.commander(o)).rows[0];
  assert.equal(row.earliestDefenderSecure, 950);
  assert.equal(row.protectedContest.status, "after-securing-lower-bound");
  assert.equal(row.protectedContest.fullRouteExposure.anyContactExposedSeconds, 240);
  assert.match(row.protectedContest.survival, /^unknown/);
  delete forecast.paths[0].exposure;
  forecast.end = 1200;
  forecast.paths[0].points = [{ time: 600, x: 0, y: 0, layer: 0, segment: 0 },
    { time: 1100, x: 10, y: 0, layer: 0, segment: 0 }];
  const unknown = P.previewObjective(forecast, P.commander(o)).rows[0].protectedContest.fullRouteExposure;
  assert.match(unknown.status, /other threats unknown/);
  assert.equal(unknown.unassessedAfterSeconds, 100);
  o.own[0].inventory.at(-1).hp = 0;
  row = P.previewObjective(forecast, P.commander(o)).rows[0];
  assert.equal(row.protectedContest.eligibleGeometryAt, null);
  assert.equal(row.protectedContest.status, "no-live-capture-hardware");
  o.ownSiteReadings = { site: { excavation: 3600, at: 600 } };
  assert.equal(P.previewObjective(forecast, P.commander(o)).rows[0].earliestDefenderSecure, null);
});
test("compact validation names every G15 unresolved receiver/designation before optional forecasts", () => {
  const designation = 'fleet:["a-1","contact-a-1-42"]';
  const warnings = ["a-2", "a-4", "a-5"].map(shipId => ({ code: "LASER_TARGET_UNRESOLVED", shipId,
    targetIds: [designation], acceptableContactIds: Array.from({ length: 64 }, (_, i) => `${shipId}-contact-${i}`),
    message: "No delivered track for this target.", recovery: "Choose a receiver-local track." }));
  const summary = P.validationSummary({ valid: true, warnings,
    captainPolicy: Array.from({ length: 10 }, () => ({ card: { explanation: "optional ".repeat(300) } })) });
  assert.deepEqual(summary.unresolvedTargets.rows, warnings.map(w => [w.shipId, designation]));
  assert.equal(summary.unresolvedTargets.omitted, 0);
  assert.ok(Buffer.byteLength(JSON.stringify(summary)) <= 4096);
});
test("full commander board summarizes hundreds of contact changes and keeps exact baseline pages", () => {
  const o = observation(); o.time = 300;
  const baseline = P.semanticSnapshot(P.commander(o));
  o.time = 360;
  o.contacts = Array.from({ length: 267 }, (_, i) => ({ id: `new-${i}`, ownerId: "a-1", kind: "track", layer: 0,
    x: 100 + i, y: i, vx: 0, vy: 0, epoch: 359, measurementEpoch: 359, deliveredAt: 360,
    observations: 5, positionSigma: 1, velocitySigma: .1 }));
  const view = P.commander(o), context = { baseline, current: P.semanticSnapshot(view) };
  const board = P.inspect(view, { kind: "board", facet: "full" }, context);
  assert.ok(board.data.changes.total >= 267);
  assert.ok(board.data.changes.items.length <= 4);
  assert.equal(board.data.changes.omitted, board.data.changes.total - board.data.changes.items.length);
  assert.ok(Buffer.byteLength(JSON.stringify(board)) < 16384);
  let page = P.inspect(view, board.data.changes.inspect, context), all = [];
  do {
    assert.ok(Buffer.byteLength(JSON.stringify(page)) <= 16384);
    all.push(...page.data); page = page.next ? P.inspect(view, page.next, context) : null;
  } while (page);
  assert.equal(all.filter(row => row.subject === "contacts").length, board.data.changes.bySubject.contacts);
  assert.ok(all.some(row => row.id === "new-266" && row.after), "last exact before/after row stays accessible");
  let threats = P.inspect(view, board.data.sites[0].threatPages, context), count = 0;
  do {
    assert.ok(Buffer.byteLength(JSON.stringify(threats)) < 16384);
    count += threats.data.length; threats = threats.next ? P.inspect(view, threats.next, context) : null;
  } while (threats);
  assert.equal(count, 267);
});
test("G15 rescue combines closest sampled distance and speed, transfer boundary and both hulls' scoped survival", () => {
  const o = observation(), source = o.own[0]; o.time = 360;
  Object.assign(source, { vx: 17.14249958971752, vy: 24.552847711381943 });
  const target = { ...source, id: "a-pod", x: 7543.8944330985, vx: 18.006426607165, vy: 35.83105961396182 };
  o.own.push(target); o.truth = { enemy: "never-expose", shieldCharge: 130 };
  const command = { duration: 60, groups: [{ shipIds: [source.id], flight: { mode: "rendezvous", shipId: target.id } }] };
  const forecast = { end: 540, paths: [{ id: source.id, docking: { kind: "rendezvous", targetId: target.id, status: "failed" },
    dockingHistory: [{ time: 360, targetId: target.id, before: { distance: 7543.8944330985, speed: 11.311252521757707 } },
      { time: 470, targetId: target.id, distance: 873.6465246900134, relativeSpeed: 64.07117567620098 },
      { time: 480, targetId: target.id, distance: .2, relativeSpeed: .01 }],
    failure: { code: "PREDICTED_SURFACE_IMPACT", time: 490.2607584247106 },
    exposure: { exposedSeconds: 3, possibleExposedSeconds: 8, through: 490 }, points: [{ time: 360 }, { time: 490 }] },
    { id: target.id, failure: { code: "PREDICTED_SURFACE_IMPACT", time: 478.25 }, points: [{ time: 360 }, { time: 540 }] }] };
  const view = P.commander(o), row = P.rescueReadiness(view, command, forecast)[0];
  assert.equal(row.closestApproach.at, 470); assert.equal(row.closestApproach.distanceKm, 873.647);
  assert.equal(row.closestApproach.relativeSpeedKmS, 64.071);
  assert.deepEqual(row.closestApproach.limits, { distanceKm: 1, relativeSpeedKmS: .1 });
  assert.equal(row.closestApproach.distanceGate, "not-met"); assert.equal(row.closestApproach.speedGate, "not-met");
  assert.equal(row.closestApproach.firstSampledMatchAt, null, "post-impact samples cannot establish matching");
  assert.equal(row.transfer.status, "not-forecast"); assert.equal(row.transfer.beforePredictedImpact, null);
  assert.equal(row.survival.opportunityThrough, 478.25); assert.equal(row.survival.combatSurvival, "unknown");
  assert.equal(row.survival.hulls.length, 2);
  assert.equal(row.survival.hulls[0].deliveredThreatExposureSeconds, 3);
  assert.equal(JSON.stringify(row).includes("never-expose"), false);
  forecast.paths[0].dockingHistory[1].distance = .25;
  const close = P.rescueReadiness(view, command, forecast)[0];
  assert.equal(close.closestApproach.distanceGate, "met"); assert.equal(close.closestApproach.speedGate, "not-met");
  assert.equal(close.earliestTransferAt, null, "near pass at 64km/s does not couple");
});
test("G36 rescue proximity is not coupling, and merged thrust does not clear a predicted impact", () => {
  const o = observation(); o.time = 273.25;
  const source = o.own[0];
  Object.assign(source, { id: "a-rescue", x: .192, vx: 0, vy: 0,
    inventory: Array.from({ length: 3 }, (_, i) => ({ id: `drive-${i}`, type: "drive", hp: 18, mass: 1 })) });
  const target = { ...structuredClone(source), id: "a-4", x: 0,
    inventory: [{ id: "capture", type: "capture", hp: 30, mass: 1 }] };
  o.own.push(target); o.truth = { deathAt: 289.9, enemy: "hidden" };
  const command = { duration: 60, reconfigure: [{ kind: "dock", shipId: source.id, targetId: target.id }] };
  const forecast = { end: 333.25, paths: [{ id: source.id,
    docking: { kind: "dock", targetId: target.id, status: "merged", completedAt: 283.25 },
    dockingHistory: [{ targetId: target.id, time: 273.25, distance: .192, relativeSpeed: 0 }],
    points: [{ time: 273.25 }, { time: 283.25 }] },
  { id: target.id, points: [{ time: 273.25 }, { time: 289.1 }],
    failure: { code: "PREDICTED_SURFACE_IMPACT", time: 289.1 },
    exposure: { contacts: [{ possibleFirstInsideAt: 273.25 }] } }] };
  const row = P.rescueReadiness(P.commander(o), command, forecast)[0];
  assert.equal(row.current.status, "unassociated");
  assert.equal(row.chain.gates.proximityAt, 273.25);
  assert.equal(row.chain.gates.couplingCompleteAt, 283.25);
  assert.equal(row.chain.gates.operationalAt, 283.25);
  assert.equal(row.chain.operational.secondsFromNow, 10);
  assert.equal(row.chain.postMerge.liveDrives, 3);
  assert.equal(row.chain.postMerge.ratedAccelerationKmS2, .825);
  assert.equal(row.chain.postMerge.escape.status, "predicted-surface-impact");
  assert.equal(row.chain.postMerge.escape.impactAt, 289.1, "Use the draft's forecast, not the later actual death.");
  assert.deepEqual(row.chain.risk, ["exposed-before-operational", "post-merge-impact"]);
  const compact = P.previewSummary({ previewId: "rescue", forecast: P.compactAgentPreview({
    ...forecast, rescueReadiness: [row] }, { command }) });
  assert.equal(compact.mustSee.code, "RESCUE_CHAIN_RISK");
  assert.ok(compact.mustSee.rows[0].risk.includes("post-merge-impact"));
  assert.ok(Buffer.byteLength(JSON.stringify(compact)) < 4096);
  assert.equal(JSON.stringify(row).includes("hidden"), false);
  assert.equal(JSON.stringify(row).includes("289.9"), false);
});
test("G36 delayed rescue keeps partial transfer and escape unassessed and does not invert omitted match clocks", () => {
  const o = observation(); o.time = 273.25;
  o.scenario = { id: "skirmish-v2", bodyId: "site", attackerSide: "a", defenderSide: "b",
    excavationDone: 2950, remainingSecureTime: 950, timeLimit: 1350 };
  const source = o.own[0], target = { ...structuredClone(source), id: "a-2", x: 2659.985 };
  target.inventory = [{ id: "capture", type: "capture", hp: 30, mass: 1 }];
  Object.assign(source, { vx: 39.475, vy: 0, flight: { mode: "rendezvous", shipId: target.id } });
  target.vx = target.vy = 0; o.own.push(target);
  const path = { id: source.id, docking: { kind: "rendezvous", targetId: target.id, status: "local-fleet", completedAt: 630.5 },
    dockingHistory: [{ targetId: target.id, time: 812.5, distance: .1, relativeSpeed: .01 }],
    points: [{ time: 273.25 }, { time: 900 }], exposure: { contacts: [{ firstInsideAt: 273.25 }] } };
  const forecast = { end: 900, paths: [path, { id: target.id, points: [{ time: 273.25 }, { time: 900 }] }] };
  let row = P.rescueReadiness(P.commander(o), { duration: 60 }, forecast)[0];
  assert.equal(row.chain.gates.associationAt, 630.5);
  assert.equal(row.chain.gates.proximityAt, null, "A retained sample after association is not the first proximity epoch.");
  assert.equal(row.chain.gates.matchedByAt, 620.5);
  assert.equal(row.chain.gates.operationalAt, null, "Association never queues a partial transfer.");
  assert.equal(row.chain.gates.optimisticOperationalAt, 630.5);
  assert.equal(row.chain.postMerge.escape.status, "unassessed-post-merge-route");
  assert.ok(row.chain.risk.includes("exposed-before-operational"));
  assert.equal(row.chain.exposure.combatSurvival, "unknown");
  path.docking.completedAt = 730.5;
  row = P.rescueReadiness(P.commander(o), { duration: 60 }, forecast)[0];
  assert.equal(row.chain.objective.deadlineAt, 650, "Capture denial must precede excavation, not just securing.");
  assert.ok(row.chain.objective.slackSeconds < 0);
  assert.ok(row.chain.risk.includes("misses-objective-clock"));
});
test("G35 coupled named transfer combines receiver propulsion, integrated eligibility and excavation slack", () => {
  const o = observation(); o.time = 444;
  o.scenario = { id: "skirmish-v2", bodyId: "site", attackerSide: "a", defenderSide: "b",
    excavationDone: 2950, remainingSecureTime: 950, timeLimit: 1350 };
  const source = o.own[0]; source.id = "a-5"; source.x = .164332; source.vx = source.vy = 0;
  source.inventory = [{ id: "capture", type: "capture", hp: 10, mass: 1 }, { id: "shield", type: "shield", hp: 10, mass: 1 }];
  const target = { ...structuredClone(source), id: "a-4", x: 0,
    inventory: Array.from({ length: 3 }, (_, i) => ({ id: `drive-${i}`, type: "drive", hp: 18, mass: 1 })) };
  source.localFleet = { members: [{ shipId: target.id, sameFleet: true, dwell: 30.5 }] };
  o.own.push(target);
  const command = { reconfigure: [{ kind: "dock", shipId: source.id, targetId: target.id, moduleIds: ["capture", "shield"] }] };
  const forecast = { end: 650, paths: [{ id: source.id, points: [{ time: 444 }, { time: 650 }] },
    { id: target.id, points: [{ time: 444 }, { time: 650 }],
      captureApproach: { bodyId: "site", captureReady: { epoch: 576.208 }, continuity: { firstLoss: null } } }] };
  const row = P.rescueReadiness(P.commander(o), command, forecast)[0];
  assert.equal(row.chain.gates.operationalAt, 444);
  assert.equal(row.chain.postMerge.mass, 5);
  assert.equal(row.chain.postMerge.ratedAccelerationKmS2, .66);
  assert.equal(row.chain.objective.eligibilityAt, 576.208);
  assert.equal(row.chain.objective.slackSeconds, 73.792);
  assert.equal(row.chain.postMerge.escape.status, "sampled-route; escape-not-guaranteed");
  delete forecast.paths[1].points; delete forecast.paths[1].captureApproach;
  assert.equal(P.rescueReadiness(P.commander(o), command, forecast)[0].chain.postMerge.escape.status, "unassessed-post-merge-route");
});
test("G36 stale aperture cues offer an explicit receiver-local re-cue preserving independent groups and original ages", () => {
  const o = observation(), ship = o.own[0];
  o.time = 354.25;
  Object.assign(ship, { x: -559918.6153261004, y: 2707183.7810022323, vx: -27.35007666418692, vy: 1.9976968441914391 });
  ship.inventory.push(...[1, 2].map(n => ({ id: `sensor-${n}`, type: "sensor", hp: 35 })));
  ship.systems.sensor = { groups: [1, 2].map(n => ({ id: `probe-${n}`, name: `Probe ${n}`, moduleIds: [`sensor-${n}`],
    mode: "track", targetId: "local-72", heading: 0, active: true, width: Math.PI / 4, policy: "precision",
    focusWidth: Math.PI / 4, schedule: { period: 2, duty: 1, phase: 0 } })) };
  const common = { ownerId: ship.id, kind: "track", layer: 0, epoch: 354.25, deliveredAt: 354.25 };
  o.contacts = [{ ...common, id: "local-72", x: -560977.5494745172, y: 2707221.6748348163,
    vx: -30.210456612738064, vy: -8.290638035594437, positionSigma: 12.722040001086528,
    velocitySigma: .9588972587446697, measurement: { epoch: 333.7466547126378, sourceId: ship.id, sensorModuleIds: ["sensor-1"] } },
  { ...common, id: "local-73", x: -560624.278500739, y: 2707549.217012618, vx: -29.934735534710168,
    vy: -7.034506115217498, positionSigma: .9626803692853677, velocitySigma: .6965037041557477,
    measurement: { epoch: 353.74734644576637, sourceId: ship.id, sensorModuleIds: ["sensor-2"] } }];
  o.truth = { replacementId: "unseen", actualIdentity: "hidden" };
  const before = JSON.stringify(o), view = P.commander(o);
  const read = () => P.inspect(P.commander(o), { kind: "ship", id: ship.id, facet: "sensing" }).data.rows[0];
  const cue = read(), fresh = cue.fresherEvidence;
  assert.equal(fresh.contactId, "local-73"); assert.ok(Math.abs(fresh.evidenceAgeSeconds - .502654) < .000001);
  assert.match(fresh.basis, /near-cued-sector; identity-unconfirmed/);
  assert.equal(fresh.currentApertureCoverage, "outside-or-partial-current-window");
  const { tool, ...args } = fresh.correctiveCall;
  assert.equal(tool, "draft_edit"); assert.equal(args.snapshotId, P.snapshot(view));
  const Commands = require("../play-commands.js");
  const composed = Commands.compose({ phase: "orders", command: {} }, args,
    { phase: "planning", own: o.own, bodies: o.bodies, rules: o.rules });
  const groups = composed.command.groups[0].systems.sensor.groups;
  assert.equal(groups[0].targetId, "local-73"); assert.deepEqual(groups[0].schedule, ship.systems.sensor.groups[0].schedule);
  assert.deepEqual(groups[1], ship.systems.sensor.groups[1], "An explicit group edit retains the other probe's cue.");
  const brief = P.decisionBriefing(view).decisionBrief;
  assert.ok([brief.mustSee, ...(brief.alsoMustSee || [])].some(w => w?.code === "SENSOR_CUE_STALE"));
  assert.equal(JSON.stringify(o), before, "A warning does not retask an aperture.");
  o.contacts[1].measurement.epoch = 200;
  assert.equal(read().fresherEvidence, null, "A fresh relay arrival cannot refresh old evidence.");
  o.contacts[1].measurement.epoch = 353.74734644576637; o.contacts[1].y = -10000; o.contacts[1].x = 0;
  assert.equal(read().fresherEvidence, null, "An unrelated off-aperture track is not a replacement.");
});
test("validation separates legality from observed tactical risks and leaves missing work unknown; rules recover by named topic", () => {
  const empty = P.validationSummary({ valid: true, issues: [], warnings: [] });
  assert.equal(empty.legality, "valid-not-safe");
  assert.deepEqual(empty.tacticalRisk, { status: "unassessed" });
  const view = P.commander(observation()), review = P.decisionReview(view, {});
  review.sealReview.objective = { slackSeconds: -20 };
  const result = P.validationSummary({ valid: true, issues: [], review,
    warnings: [{ code: "PREDICTED_SURFACE_IMPACT", shipId: "a-1", time: 289.1 }],
    forecast: [{ shipId: "a-1", captureApproach: { continuity: { firstLoss: { epoch: 280 } } } }],
    routeThreats: [{ shipId: "a-1", status: "conditional-reference-screen", laser: { maxPossibleSeconds: 30 } }] });
  assert.equal(result.blockers, 0); assert.equal(result.tacticalRisk.forecastImpacts, 1);
  assert.equal(result.tacticalRisk.geometryLosses, 1); assert.equal(result.tacticalRisk.objectiveSlackSeconds, -20);
  assert.equal(result.tacticalRisk.deliveredExposure, "inside-delivered-threat-envelope");
  assert.ok(Buffer.byteLength(JSON.stringify(result)) <= 4096);
  assert.equal(P.rules(view, "reconfigure").text, P.rules(view, "regroup").text);
  assert.match(P.rules(view, "regroup").text, /not queued or simulated/);
  assert.throws(() => P.inspect(view, { kind: "rules", id: "not-a-topic", facet: "full" }), e =>
    /Valid topics:.*regroup, reconfigure/.test(e.message) && e.issues[0].path === "topic" &&
    e.issues[0].correctiveCall.tool === "get_rules");
});
test("cue preview/status separates capped gain and measured uncertainty from detection, noise and fresh own-aperture evidence", () => {
  const o = observation(), ship = o.own[0];
  o.time = 720; o.rules = { version: 21, sensing: require("../system-model.js").rulesFor({ rulesVersion: 21 }).sensing };
  ship.inventory.push({ id: "sensor", type: "sensor", hp: 35 });
  ship.systems.sensor = { groups: [{ id: "precision", moduleIds: ["sensor"], mode: "track", targetId: "bearing3",
    active: true, heading: 0, width: .15, schedule: { period: 2, duty: 1, phase: 0 } }] };
  ship.effectiveSensors = ship.systems.sensor.groups;
  ship.systemOwners = { sensor: { groups: { kind: "commander", at: 660 } } };
  const c = { id: "bearing3", kind: "bearing", ownerId: ship.id, sourceId: ship.id, layer: 0, bearing: .7214724437,
    bearingSigma: .00141421356, epoch: 634.75, measurementEpoch: 634.75, deliveredAt: 635.1,
    measuredSNR: .08046493084, measuredPower: 5.029058177e-9, measuredNoise: 1,
    sensorModuleIds: ["sensor"], bands: { deceiver: { state: "not-detected", epoch: 634.75 } } };
  o.contacts = [c]; o.truth = { targets: [{ id: "hidden-jammer", x: 5000, alive: false }] };
  const before = JSON.stringify(o), read = () => P.inspect(P.commander(o), { kind: "ship", id: ship.id, facet: "sensing" }).data.rows[0];
  const row = read();
  assert.equal(row.status, "own-aperture-refresh-unconfirmed");
  assert.equal(row.scope, "this-physical-aperture-and-authored-cue");
  assert.equal(row.aperture.headingRad, .721472, "track aiming follows the delivered bearing, not the stored heading");
  assert.equal(row.aperture.gain, 8); assert.equal(row.aperture.gainCapped, true);
  assert.equal(row.coverage.status, "covers-3sigma"); assert.ok(row.coverage.sigmaRad3 > .004);
  assert.equal(row.coverage.rangeKm, null); assert.match(row.coverage.unmodelled, /parallax/);
  assert.ok(Math.abs(row.snr.expected - .08046493) < 1e-7); assert.equal(row.snr.threshold, .08);
  assert.equal(row.snr.activeEcho.expected, null); assert.equal(row.snr.activeEcho.expectedPerLiveModuleNoJam, null);
  assert.ok(row.likelyCauses.includes("last-received-flux-near-or-below-threshold"));
  assert.ok(row.likelyCauses.includes("stale-bearing-parallax-unknown"));
  assert.equal(JSON.stringify(row).includes("hidden-jammer"), false);
  assert.equal(JSON.stringify(row.likelyCauses).includes("conceal"), false, "not-detected bands never prove concealment");
  assert.equal(P.decisionSituation(P.commander(o)).sensorCues.rows[0].status, "own-aperture-refresh-unconfirmed");
  assert.equal(JSON.stringify(o), before);
  const command = { groups: [{ shipIds: [ship.id], systems: { sensor: { groups: [{
    ...ship.systems.sensor.groups[0], width: .5 }] } } }] };
  const draft = P.decisionReview(P.commander(o), command).ships[0].sensorCues[0];
  assert.equal(draft.status, "proposed-cue"); assert.equal(draft.aperture.widthRad, .5); assert.equal(draft.aperture.gain, 8);
  assert.equal(draft.snr.expected, row.snr.expected);
  c.deliveredAt = 719; assert.equal(read().status, "own-aperture-refresh-unconfirmed", "a relay arrival does not freshen measurement age");
  c.measurementEpoch = c.epoch = 660;
  assert.equal(read().status, "own-aperture-refresh-unconfirmed", "the predecessor boundary measurement predates settings applied at that epoch");
  c.measurementEpoch = c.epoch = 710; c.sensorModuleIds = ["another-aperture"];
  assert.equal(read().status, "own-aperture-refresh-unconfirmed", "another sensor's return is not this aperture's refresh");
  c.sourceId = "allied-receiver"; c.deliveredAt = 719;
  assert.equal(read().evidenceAgeSeconds, 10, "fresh associated/relayed evidence remains distinct from own-aperture provenance");
  assert.equal(read().lastMeasurementAt, 710);
  assert.match(read().unknownCauses, /Fresh associated or relayed/);
  c.sourceId = ship.id;
  c.sensorModuleIds = ["sensor"]; assert.equal(read().status, "cued-hypothesis-detected");
  delete c.measuredNoise; assert.equal(read().snr.expected, null, "missing noise cannot become zero jam");
  ship.systems.sensor.groups[0].schedule.duty = 0;
  const off = read(); assert.equal(off.aperture.active, false); assert.ok(off.likelyCauses.includes("off"));
});
test("G18 a public-body cue is navigation, not an unconfirmed contact detection", () => {
  const o = observation(), ship = o.own[0];
  ship.inventory.push({ id: "sensor", type: "sensor", hp: 35 });
  ship.systems.sensor = { mode: "track", targetId: "site", active: true, width: .4 };
  ship.systemOwners = { sensor: { targetId: { kind: "commander", at: 0 } } };
  const row = P.inspect(P.commander(o), { kind: "ship", id: ship.id, facet: "sensing" }).data.rows[0];
  assert.equal(row.status, "public-body-cue");
  assert.equal(row.scope, "public-body-navigation");
  assert.equal(row.lastMeasurementAt, null);
  assert.deepEqual(row.likelyCauses, []);
  assert.equal(P.decisionSituation(P.commander(o)).sensorCues, undefined);
});
test("cue covariance coverage and lossless sensing pages stay receiver-local and bounded", () => {
  const o = observation(), ship = o.own[0];
  o.rules.sensing = require("../system-model.js").rulesFor({ rulesVersion: 21 }).sensing;
  ship.inventory.push(...Array.from({ length: 33 }, (_, i) => ({ id: `sensor-${i}`, type: "sensor", hp: 35 })));
  ship.systems.sensor = { groups: Array.from({ length: 33 }, (_, i) => ({ id: `cue-${i}`, moduleIds: [`sensor-${i}`],
    mode: "track", targetId: "ranged", active: true, width: .15, schedule: { period: 2, duty: 1, phase: 0 } })) };
  ship.systemOwners = { sensor: { groups: { kind: "commander", at: 580 } } };
  o.contacts = [{ id: "ranged", kind: "track", ownerId: ship.id, layer: 0, x: 1000, y: 0, vx: 0, vy: 0,
    epoch: 590, measurementEpoch: 590, deliveredAt: 591, positionSigma: 100, velocitySigma: 2 }];
  const ids = [], view = P.commander(o);
  let page = P.inspect(view, { kind: "ship", id: ship.id, facet: "sensing" });
  do {
    assert.ok(Buffer.byteLength(JSON.stringify(page)) < 16384);
    for (const row of page.data.rows) {
      ids.push(row.moduleId); assert.equal(row.coverage.status, "partial-or-missed");
      assert.ok(row.likelyCauses.includes("aperture-does-not-cover-3sigma"));
      assert.ok(row.snr.activeEcho.expectedPerLiveModuleNoJam > 0);
      assert.equal(row.snr.activeEcho.expected, null);
    }
    page = page.next ? P.inspect(view, page.next) : null;
  } while (page);
  assert.equal(new Set(ids).size, 33);
  o.contacts[0].covariance = [[10000, 0, 0, 0], [0, 10000, 0, 0], [0, 0, 4, 0], [0, 0, 0, 4]];
  const covarianceRow = P.inspect(P.commander(o), { kind: "ship", id: ship.id, facet: "sensing" }).data.rows[0];
  assert.deepEqual(covarianceRow.estimate.covariance, o.contacts[0].covariance);
  assert.ok(Math.abs(covarianceRow.coverage.sigmaRad3 - Math.asin(3 * Math.sqrt(10400) / 1000)) < 1e-6);
  assert.match(covarianceRow.coverage.basis, /CV covariance/);
  delete o.contacts[0].covariance;
  delete o.contacts[0].velocitySigma;
  assert.equal(P.inspect(P.commander(o), { kind: "ship", id: ship.id, facet: "sensing" }).data.rows[0].coverage.status, "unknown");
  o.contacts[0].covariance = [[1000000, 0, 0, 0], [0, 1000000, 0, 0], [0, 0, 4, 0], [0, 0, 0, 4]];
  ship.systems.sensor.groups[0].width = 2 * Math.PI;
  const circle = P.inspect(P.commander(o), { kind: "ship", id: ship.id, facet: "sensing" }).data.rows[0];
  assert.equal(circle.coverage.status, "covers-3sigma", "rounding cannot shrink a full-circle aperture");
  assert.equal(circle.aperture.gain, 1);
});
test("G16 sensing includes live uncued, automatic, passive and off sensors without inventing detections", () => {
  const o = observation(), ship = o.own[0];
  ship.inventory.push(...["wide", "automatic", "passive", "off"].map(id => ({ id, type: "sensor", hp: 35 })),
    { id: "destroyed", type: "sensor", hp: 0 });
  ship.systems.sensor = { mode: "sweep", active: true, width: 2 * Math.PI,
    schedule: { period: 2, duty: 1, phase: 0 } };
  ship.inventory.find(m => m.id === "automatic").mission = { ...ship.systems.sensor, mode: "auto" };
  ship.inventory.find(m => m.id === "passive").mission = { ...ship.systems.sensor, active: false };
  ship.inventory.find(m => m.id === "off").mission = { ...ship.systems.sensor, mode: "off" };
  ship.effectiveSensors = ship.inventory.filter(m => m.type === "sensor" && m.hp > 0)
    .map(m => ({ ...(m.mission || ship.systems.sensor), moduleIds: [m.id] }));
  ship.systemOwners = { sensor: { mode: { kind: "commander", at: 540 } } };
  const c = { id: "bearing", ownerId: ship.id, kind: "bearing", bearing: .2, bearingSigma: .01, layer: 0,
    measurementEpoch: 590, epoch: 590, deliveredAt: 591, sourceId: ship.id, sensorModuleIds: ["wide"] };
  o.contacts = [c, { ...c, id: "future", measurementEpoch: 599, deliveredAt: 601 },
    { ...c, id: "foreign", ownerId: "a-other", measurementEpoch: 599 },
    { ...c, id: "relay", sourceId: "a-other", measurementEpoch: 599 }];
  o.truth = { target: "hidden-target", sensorReturns: 300 };
  const before = JSON.stringify(o), page = P.inspect(P.commander(o), { kind: "ship", id: ship.id, facet: "sensing" });
  assert.equal(page.data.total, 4); assert.equal(page.data.explicitCues, 0);
  const rows = Object.fromEntries(page.data.rows.map(row => [row.moduleId, row]));
  assert.equal(rows.wide.activity, "active"); assert.equal(rows.wide.lastMeasurementAt, 590);
  assert.equal(rows.wide.evidenceAgeSeconds, 10); assert.equal(rows.wide.owners.mode.kind, "commander");
  assert.equal(rows.automatic.mode, "auto"); assert.equal(rows.automatic.lastMeasurementAt, null);
  assert.equal(rows.passive.activity, "passive-only"); assert.equal(rows.off.activity, "off");
  assert.equal(JSON.stringify(page).includes("hidden-target"), false);
  assert.equal(JSON.stringify(o), before);
});
test("rescue readiness distinguishes a pre-impact coupling ETA from a later transfer boundary", () => {
  const o = observation(), source = o.own[0];
  o.time = 360; Object.assign(source, { vx: 0, vy: 0 });
  const target = { ...source, id: "a-2", x: .25, inventory: [{ id: "drive-2", type: "drive", hp: 35 }] };
  o.own.push(target);
  const command = { duration: 60, groups: [{ shipIds: [source.id], flight: { mode: "rendezvous", shipId: target.id } }] };
  const forecast = { end: 480, paths: [{ id: source.id,
    docking: { targetId: target.id, status: "local-fleet", completedAt: 370 } },
  { id: target.id, failure: { code: "PREDICTED_SURFACE_IMPACT", time: 416.35 } }] };
  const row = P.rescueReadiness(P.commander(o), command, forecast)[0];
  assert.equal(row.earliestTransferAt, 370); assert.equal(row.surfaceImpactAt, 416.35);
  assert.equal(row.beatsExposure, true);
  assert.equal(row.boundaryTransferBeforeExposure, false, "readiness during execution is not an automatic transfer");
  const compact = P.compactAgentPreview({ ...forecast, rescueReadiness: [row] }, { command });
  assert.equal(compact.rescueReadiness.rows[0].boundaryTransferBeforeExposure, false);
  assert.equal(row.current.status, "unassociated");
  assert.equal(P.rescueReadiness(P.commander(o), command)[0].earliestTransferAt, null, "same pose does not prove coupling history");
});
test("rendezvous conditions read own coupling dwell or identify geometry that prevents it", () => {
  const o = observation(), ship = o.own[0];
  const target = { ...structuredClone(ship), id: "a-2", x: .5, vx: 0, vy: 0 };
  o.own.push(target);
  Object.assign(o.rules, { dockRange: 1, dockSpeed: .1, dockDwell: 12 });
  Object.assign(ship, { vx: 0, vy: 0, flight: { mode: "rendezvous", shipId: target.id } });
  const inspect = (kind, facet) => P.inspect(P.commander(o), { kind, id: ship.id, ...(facet ? { facet } : {}) }).data;
  const dwell = () => inspect("ship", "conditions").remaining.filter(r => r.field === "dwell")
    .map(({ status, actual, required }) => [status, actual, required]);
  assert.deepEqual(dwell(), [["unknown", null, 12]]);

  ship.localFleet = { members: [{ shipId: target.id, sameFleet: true, dwell: 353.15, ready: true }] };
  assert.equal(inspect("flight").goal.dwell, 353.15);
  assert.deepEqual(dwell(), [], "completed dwell is not a remaining condition");

  ship.localFleet.members[0].dwell = null;
  target.localFleet = { members: [{ shipId: ship.id, sameFleet: true, dwell: 5.25 }] };
  assert.deepEqual(dwell(), [["unmet", 5.25, 12]]);
  delete target.localFleet;
  target.x = 2;
  assert.deepEqual(dwell(), [["unmet", 0, 12]]);
  Object.assign(target, { x: .5, vx: .2 });
  assert.deepEqual(dwell(), [["unmet", 0, 12]]);
  target.layer = 1;
  assert.deepEqual(dwell(), [["unknown", null, 12]]);
});
test("G29 one rendezvous proof separates matching, completed dwell, association and objective loss", () => {
  const o = observation(), source = o.own[0];
  o.time = 200;
  const target = { ...source, id: "a-2", x: source.x + 20 };
  o.own.push(target);
  source.flight = { mode: "rendezvous", shipId: target.id };
  const path = { id: source.id, docking: { kind: "rendezvous", targetId: target.id, status: "local-fleet", completedAt: 270.25 },
    dockingHistory: [{ targetId: target.id, time: 260.25, distance: .2, relativeSpeed: .03 }] };
  const forecast = { end: 600, paths: [path, { id: target.id,
    captureApproach: { bodyId: "known-site", continuity: { firstLoss: { epoch: 559 } } } }] };
  const view = P.commander(o), rescue = P.rescueReadiness(view, { duration: 60 }, forecast)[0];
  const row = P.coordinationSummary(view, forecast).rows.find(r => r.shipId === source.id);
  assert.equal(row.arrivalAt, 270.25);
  assert.equal(row.etaSeconds, 70.25);
  assert.deepEqual(row.rendezvous, rescue.rendezvous);
  assert.equal(rescue.rendezvous.firstSampledMatchAt, 260.25);
  assert.equal(rescue.transfer.nextRequestedBoundaryAt, 270.25);
  assert.deepEqual(rescue.objectiveGeometryLosses, [{ shipId: target.id, bodyId: "known-site", at: 559, beforeAssociation: false }]);
  path.docking.status = "matched";
  assert.equal(P.coordinationSummary(view, forecast).rows[0].arrivalAt, 270.25);
  assert.equal(P.rescueReadiness(view, {}, forecast)[0].earliestTransferAt, null);
  path.docking.status = "coupling"; delete path.docking.completedAt;
  path.goalReachedAt = 260.25;
  assert.equal(P.coordinationSummary(view, forecast).rows[0].arrivalAt, null, "A match alone cannot impersonate completed dwell.");
  path.docking.status = "local-fleet"; path.docking.completedAt = 270.25;
  path.failure = { code: "PREDICTED_SURFACE_IMPACT", time: 265 };
  assert.equal(P.rescueReadiness(view, {}, forecast)[0].rendezvous.completedDwellAt, null);
  assert.equal(P.coordinationSummary(view, forecast).rows[0].arrivalAt, null);
});
test("terminal readiness exposes aged range, sigma withholding, physical triggers and lossless live sensor support", () => {
  const o = observation(), ship = o.own[0]; o.time = 840; o.rules.version = 21;
  Object.assign(ship, { vx: 0, vy: 0, flight: { mode: "strike", contactId: "target-31", fuseMaxSigma: 3 } });
  ship.inventory.push({ id: "warhead", type: "warhead", hp: 35 },
    ...Array.from({ length: 9 }, (_, i) => ({ id: `sensor-${i}`, type: "sensor", hp: 35 })),
    { id: "dead-sensor", type: "sensor", hp: 0 });
  ship.systems.sensor = { mode: "fixed", active: true, heading: 1, width: Math.PI / 4 };
  o.contacts = [{ id: "target-31", ownerId: ship.id, kind: "track", layer: 0,
    x: 1250.81, y: 0, vx: 0, vy: 0, epoch: 840, stateEpoch: 840, measurementEpoch: 709.7481789459214,
    deliveredAt: 710, positionSigma: 176.34906977028166, velocitySigma: 2.303225988620016,
    covariance: [[176.34906977028166 ** 2, 0, 0, 0], [0, 176.34906977028166 ** 2, 0, 0],
      [0, 0, 2.303225988620016 ** 2, 0], [0, 0, 0, 2.303225988620016 ** 2]] }];
  o.truth = { targets: [{ id: "secret-opponent", armed: true }] };
  const before = JSON.stringify(o), view = P.commander(o);
  const path = { strikeForecast: { legIndex: null, armedAt: 870 },
    mandatorySafety: { status: "diversion-predicted", at: 860, bodyId: "site", forecast: { impactAt: 885.9 } } };
  const row = P.terminalReadiness(view, ship, {}, path);
  assert.equal(row.assessment, "forecast");
  assert.equal(row.flightSource, "standing", "A forecast of a standing order is still only a forecast.");
  assert.equal(row.evidence.ageSeconds, 130.252); assert.equal(row.evidence.positionSigmaKm, 176.349);
  assert.equal(row.evidence.predictiveGate, "withheld-if-unchanged");
  assert.equal(row.terrain.at, 860); assert.equal(row.arming.forecastArmedAt, 870);
  assert.match(row.arming.condition, /age\/sigma gates do not prevent arming/);
  assert.match(row.physicalTriggers, /another opposing return.*regardless of contactId or fuseMaxSigma/);
  assert.ok(row.rangingSupport.rows.every(r => r.proposed.widthRad > Math.PI / 4));
  assert.ok(row.rangingSupport.rows.every(r => Math.abs(r.proposed.widthRad - .923424) < .001),
    "current covariance must not receive a second original-age uncertainty increment");
  const ids = [], pages = [];
  let page = P.inspect(view, { kind: "flight", id: ship.id, facet: "full" });
  do {
    assert.ok(Buffer.byteLength(JSON.stringify(page)) < 16384);
    ids.push(...page.data.terminalReadiness.rangingSupport.rows.map(r => r.moduleId)); pages.push(page);
    page = page.next ? P.inspect(view, page.next) : null;
  } while (page);
  assert.equal(new Set(ids).size, 9); assert.ok(pages.length > 1);
  assert.equal(JSON.stringify(row).includes("secret-opponent"), false);
  assert.equal(JSON.stringify(o), before);
  const review = P.decisionReview(view, { continue: [ship.id] });
  const strikeRisk = r => r.ships[0].warnings.find(w => w.code === "STRIKE_TERMINAL_RISK");
  assert.equal(strikeRisk(review).flightSource, "standing");
  const proposed = P.decisionReview(view, { groups: [{ shipIds: [ship.id], flight: { ...ship.flight, fuseMaxSigma: 1 } }] });
  assert.equal(proposed.ships[0].terminalReadiness.flightSource, "proposed");
  assert.match(strikeRisk(proposed).message, /Proposed strike \(not installed\)/);
  const summary = P.validationSummary({ valid: true, review, warnings: [strikeRisk(proposed)], issues: [] });
  assert.ok(Buffer.byteLength(JSON.stringify(summary)) <= 4096);
  assert.deepEqual(summary.byCode.filter(r => r.code === "STRIKE_TERMINAL_RISK").map(r => r.flightSource).sort(), ["proposed", "standing"]);
  o.contacts[0].ownerId = "foreign-receiver";
  assert.equal(P.terminalReadiness(P.commander(o), ship).evidence.kind, null);
  o.contacts[0].ownerId = ship.id; o.contacts[0].measurementEpoch = 841;
  assert.equal(P.terminalReadiness(P.commander(o), ship).localId, null);
});
test("full flight separates bounded own strike receipts from held geometry and current arming", () => {
  const o = observation(), ship = o.own[0], id = ship.id;
  const armingEvidence = { localContactId: "resolved-local", observedAt: 512.125, rangeKm: 99.8125, rangeLimitKm: 100 };
  o.rules = { version: 21, blastRadius: 12, fusePolicy: "strike-armed-v1" };
  Object.assign(ship, { vx: 0, vy: 0, flight: { mode: "strike", contactId: "local", fuseMaxAge: 5 },
    interceptPlan: { execution: { targetAge: 6, positionSigma: 30,
      arming: { shipId: id, armedAt: 541.123456789 },
      fuse: { detonateAt: 552, estimatedMiss: 2 },
      predictedPass: { estimatedClosestApproachAt: 600, estimatedMiss: 7, withheld: true, fuseMaxAge: 5 },
      fuseWithheld: { at: 599.5, reason: "fuse-withheld-age", targetAge: 6, fuseMaxAge: 5 } } } });
  o.turnReport = { startTime: 540, endTime: 600, omittedNotices: 3,
    ships: { [id]: { counts: { "warhead-armed": 2, "combat-blast": 1, "flight-plan-failed": 1, "combat-module-destroyed": 98 } } },
    notices: [
      { side: "a", shipId: id, type: "flight-plan-failed", time: 580.4567891, code: "LEG_TIMEOUT", legIndex: 1 },
      { side: "a", shipId: id, type: "combat-blast", time: 600, at: 565.345678901, contactId: "secret-trigger",
        trigger: "secret-fuse", enemy: "secret-opponent" },
      { side: "a", shipId: id, type: "warhead-armed", time: 600, at: 541.123456789, mode: "terminal", contactId: "local",
        armingEvidence: { ...armingEvidence, enemyId: "secret-enemy-id", x: "secret-coordinate" } },
      ...Array.from({ length: 94 }, (_, i) => ({ side: "a", shipId: id, type: "combat-module-destroyed",
        at: 567 + i / 100, moduleId: `own-module-${i}`, moduleType: "drive" })),
      { side: "b", shipId: id, type: "combat-blast", at: 598, contactId: "secret-opponent" },
      { side: "a", shipId: "a-2", type: "warhead-armed", at: 597, contactId: "secret-other-receiver" },
      { side: "a", shipId: id, type: "warhead-armed", at: 596, contactId: "secret-truth", truthOnly: true },
      { side: "a", shipId: id, type: "warhead-armed", at: 539.9, time: 600, contactId: "secret-stale" },
      { side: "a", shipId: id, type: "warhead-fuse-miss", time: 600 },
    ] };
  o.events = [{ side: "a", shipId: id, type: "strike-plan-status", status: "aborted", reason: "commander-abort",
    time: 540, instanceId: 8, slotKey: "own-slot" },
  { side: "a", shipId: id, type: "strike-plan-status", status: "deviated", reason: "flight-superseded",
    time: 590.432109876, instanceId: 9, slotKey: "own-slot" }];
  o.turnReport.notices.push(o.events[1]);
  const full = () => P.inspect(P.commander(o), { kind: "flight", id, facet: "full" });
  const page = full(), { strikeExecution: result, terminalReadiness: terminal } = page.data;
  assert.ok(Buffer.byteLength(JSON.stringify(page)) < 16384, "full flight fits the commander inspect payload limit");
  assert.ok(Buffer.byteLength(JSON.stringify(result)) < 2048, "receipt projection stays compact despite a full report ring");
  assert.equal(result.status, "recorded");
  assert.equal(result.fuseEvidence, "unavailable");
  assert.deepEqual(result.events, [
    { type: "warhead-armed", at: 541.123456789, mode: "terminal", contactId: "local", armingEvidence },
    { type: "combat-blast", at: 565.345678901 },
    { type: "combat-module-destroyed", at: 567.93, moduleId: "own-module-93", moduleType: "drive" },
    { type: "flight-plan-failed", at: 580.4567891, code: "LEG_TIMEOUT", legIndex: 1 },
  ]);
  assert.equal(result.omitted, 98);
  assert.equal(result.reportNoticesOmitted, 3);
  assert.deepEqual(result.strikePlanChanges.events.map(e => [e.reason, e.at]), [
    ["commander-abort", 540], ["flight-superseded", 590.432109876],
  ]);
  assert.doesNotMatch(JSON.stringify(page), /secret-/);
  assert.match(result.meaning, /not fuse trigger evidence/);
  const generic = P.inspect(P.commander(o), { kind: "events", facet: "report", eventTypes: ["warhead-armed"] });
  assert.doesNotMatch(JSON.stringify(generic), /armingEvidence|resolved-local/);
  assert.equal(terminal.arming.armedAt, 541.123456789);
  assert.equal(terminal.arming.forecastArmedAt, null);
  assert.equal(terminal.estimatedPass.estimatedClosestApproachAt, 600);
  assert.equal(terminal.estimatedPass.triggered, false);
  assert.equal(terminal.estimatedPass.fuseWithheld.reason, "fuse-withheld-age");
  ship.flight = { mode: "coast" };
  assert.equal(full().data.terminalReadiness, undefined);
  assert.equal(full().data.strikeExecution.status, "recorded", "own receipts survive an order change");
  ship.alive = false;
  const view = P.commander(o), { mustSee, exceptions } = P.decisionTurnBrief(view).decisionBrief;
  const notice = [mustSee, ...exceptions].find(w => w?.code === "OWN_STRIKE_RECEIPTS");
  const [row] = notice.rows;
  assert.deepEqual(notice.window, [540, 600]);
  assert.equal(notice.fuseEvidence, "unavailable");
  assert.equal(row.shipId, id);
  assert.deepEqual(row.events, result.events.slice(0, 2), "planning copies the exact receipts, even for a dead hull");
  assert.deepEqual(row.inspect, { tool: "inspect", arguments: { kind: "flight", id, facet: "full", snapshotId: P.snapshot(view) } });
  assert.deepEqual(P.inspect(view, row.inspect.arguments).data.strikeExecution.events, result.events);
  assert.doesNotMatch(JSON.stringify(notice), /secret-/);
  const latch = o.turnReport.notices.find(e => e.armingEvidence);
  for (const patch of [{ localContactId: "x".repeat(129) }, { observedAt: latch.at + 1 },
    { rangeKm: Infinity }, { rangeKm: armingEvidence.rangeLimitKm + 1 }]) {
    latch.armingEvidence = { ...armingEvidence, ...patch };
    assert.equal(full().data.strikeExecution.events[0].armingEvidence, undefined);
  }
  latch.armingEvidence = armingEvidence;
  latch.mode = "immediate";
  assert.equal(full().data.strikeExecution.events[0].armingEvidence, undefined);
  latch.mode = "terminal";
  delete latch.armingEvidence;
  assert.equal(full().data.strikeExecution.events[0].armingEvidence, undefined, "older receipts remain readable");
  o.time = 601;
  assert.equal(full().data.strikeExecution.status, "unavailable", "do not substitute a stale report");
  o.time = 600;
  o.turnReport.notices = []; o.events = [];
  assert.equal(full().data.strikeExecution.status, "records-omitted");
  o.turnReport.ships = {};
  assert.equal(full().data.strikeExecution.status, "no-record");
  delete o.turnReport;
  assert.equal(full().data.strikeExecution.status, "unavailable");
});
test("post-transfer coverage and review use surviving hardware/tasks rather than the emptied source", () => {
  const o = observation(), receiver = o.own[0], Commands = require("../play-commands.js");
  receiver.systems.sensor = { mode: "off" };
  const source = { ...structuredClone(receiver), id: "a-5", inventory: [
    { id: "capture-5", type: "capture", hp: 18, cargo: true },
    { id: "sensor-5", type: "sensor", hp: 35 },
    { id: "drive-dead", type: "drive", hp: 0 }],
    systems: { sensor: { mode: "track", targetId: "local", width: .15, active: true } } };
  source.localFleet = { members: [{ shipId: receiver.id, sameFleet: true, ready: true, dwell: 10 }] };
  o.own.push(source);
  const command = { reconfigure: [{ kind: "dock", shipId: source.id, targetId: receiver.id,
    moduleIds: ["capture-5", "sensor-5"] }], groups: [{ shipIds: [receiver.id], systems: { laser: { enabled: false } } }],
    hold: [source.id] };
  const before = JSON.stringify(o), coverage = Commands.orderCoverage(o.own, command, o.time);
  assert.equal(coverage.total, 1); assert.equal(coverage.addressed, 1); assert.deepEqual(coverage.held, []);
  assert.deepEqual(coverage.postReconfiguration.invalidAddresses, [source.id]);
  const hulls = new Map(coverage.postReconfiguration.hulls.map(h => [h.shipId, h]));
  assert.equal(hulls.get(source.id).commandable, false);
  assert.equal(hulls.get(receiver.id).capabilities.capture, 1); assert.equal(hulls.get(receiver.id).capabilities.sensor, 1);
  const projected = Commands.projectTopology(o.own, command), target = projected.find(s => s.id === receiver.id);
  assert.equal(target.cargoCount, 1);
  assert.equal(target.effectiveSensors.find(g => g.moduleIds.includes("sensor-5")).targetId, "local", "sensor task follows transferred hardware");
  const issue = { shipId: source.id, code: "HULL_EMPTIED_BY_RECONFIGURATION", path: "hold[0]" };
  const review = P.decisionReview(P.commander(o), command, [issue]);
  assert.equal(review.ships.some(s => s.shipId === source.id), false);
  assert.deepEqual(review.globalBlockers, [issue], "a removed hull's blocker still must be seen");
  assert.equal(review.ships[0].sensorCues[0].moduleId, "sensor-5");
  assert.equal(JSON.stringify(o), before);
});
test("contact fire-control pages consolidate fleet/local evidence without history or foreign receiver borrowing", () => {
  const o = observation(), ship = o.own[0];
  ship.inventory.push({ id: "sensor", type: "sensor", hp: 10 });
  ship.systems.sensor = { active: true, mode: "fixed", heading: 0, width: .3 };
  ship.systems.laser = { enabled: true, mode: "auto", maxEvidenceAge: 15, firePolicy: "standard" };
  const gate = { eligible: false, reasons: ["hit-probability-floor"], moduleIds: ["laser"], laneClearance: "clear" };
  const contact = { id: "61", ownerId: ship.id, kind: "track", layer: 0, x: 1000, y: 0, vx: 0, vy: 0,
    epoch: 600, measurementEpoch: 599, deliveredAt: 599.9, positionSigma: 20, velocitySigma: .1,
    observationId: "shared-61", aliases: ["53"], origin: { observerId: ship.id, trackId: "61" },
    fireControl: { evaluatedAt: 600, eligible: false, reasons: gate.reasons, batteries: [gate],
      standing: { evaluatedAt: 600, eligible: false, reasons: gate.reasons, batteries: [gate] } } };
  const ally = { ...structuredClone(ship), id: "a-2",
    inventory: [{ id: "ally-laser", type: "laser", hp: 10 }], systems: { laser: { enabled: true, mode: "auto" } } };
  o.own.push(ally);
  o.contacts = [contact, { ...contact, id: "64", ownerId: ally.id, aliases: [], fireControl: {
    evaluatedAt: 599, eligible: true, reasons: [], standing: { evaluatedAt: 599, eligible: true, batteries: [{ ...gate, moduleIds: ["ally-laser"], eligible: true }] } } }];
  const view = P.commander(o), result = P.inspect(view, { kind: "contact", id: 'fleet:["a-1","61"]', facet: "fire-control" });
  assert.deepEqual(result.data.rows.map(r => [r.receiverId, r.localId]), [["a-1", "61"], ["a-2", "64"]]);
  assert.equal(result.data.rows[0].current.status, "blocked");
  assert.equal(result.data.rows[1].current.status, "unavailable", "prior-boundary forecasts cannot become current gates");
  assert.equal(result.data.rows[0].evidence.range, "constant-velocity-extrapolated");
  assert.ok(Math.abs(result.data.rows[0].evidence.deliveryAgeSeconds - .1) < 1e-8);
  const receiver = P.captain({ time: o.time, own: ship, contacts: [contact], public: { rules: o.rules } });
  assert.equal(P.inspect(receiver, { kind: "contact", facet: "fire-control" }).data.rows.length, 1);
  const another = structuredClone(o);
  another.contacts[0].fireControl.standing.batteries[0] = { ...gate, eligible: true, reasons: [], engagedContactId: "another-local-track" };
  delete another.contacts[0].velocitySigma;
  const other = P.inspect(P.commander(another), { kind: "contact", id: "61", shipId: ship.id, facet: "fire-control" }).data.rows[0];
  assert.equal(other.current.status, "engaging-other-contact", "an alternate allocation is not a shot on this row's contact");
  assert.equal(other.evidence.sigmaKm, null, "missing uncertainty never becomes zero");
  assert.equal(other.aperture.uncertaintyAvailable, false);
  assert.deepEqual(other.aperture.covering, []);
  another.own[0].receivedIntel = { contactAliases: { "chain-53": "chain-55", "chain-55": "61" } };
  const chained = P.inspect(P.commander(another), { kind: "contact", id: "chain-53", shipId: ship.id, facet: "fire-control" }).data.rows[0];
  assert.equal(chained.localId, "61");
  assert.deepEqual(chained.addressResolution.history.map(edge => [edge.from, edge.into]), [["chain-53", "chain-55"], ["chain-55", "61"]]);
  const many = observation();
  reports(many);
  const paged = P.commander(many), ids = [], store = new (require("../officer-context.cjs").ResultStore)();
  let page = P.inspect(paged, { kind: "contact", facet: "fire-control" });
  do {
    assert.ok(Buffer.byteLength(JSON.stringify(page)) <= 16384);
    assert.ok(page.data.rows.length <= 8);
    assert.equal(store.publish(page, 16384).compacted, undefined);
    ids.push(...page.data.rows.map(r => r.localId));
    page = page.next ? P.inspect(paged, page.next) : null;
  } while (page);
  assert.equal(ids.length, 113);
  assert.equal(new Set(ids).size, 113);
  assert.equal(store.stats().pagedResults, 0);
});
test("brief blockers ignore prior/unversioned forecasts and keep old rejection tracks behind inspection", () => {
  const o = observation(), ship = o.own[0];
  ship.systems.laser = { enabled: true, mode: "auto" };
  o.contacts = [{ id: "current", ownerId: ship.id, kind: "track", layer: 0, x: 100, y: 0, vx: 0, vy: 0,
    epoch: 600, measurementEpoch: 600, deliveredAt: 600, fireControl: { eligible: false, reasons: ["target-occluded"],
      blocker: { id: "old-obstacle", kind: "public-body" } } }];
  ship.fireControl = { startTime: 540, endTime: 600, pulsesEmitted: 0, targets: [{ contactId: "retired-track",
    evaluated: 5, eligible: 0, withheld: { "target-occluded": 5 }, blocker: { kind: "public-body", id: "old-obstacle" } }] };
  const brief = P.decisionBriefing(P.commander(o));
  assert.equal(brief.decisionBrief.weapons.currentBlockers, 0);
  assert.doesNotMatch(JSON.stringify(brief.state.combat), /old-obstacle|retired-track/);
  const history = P.inspect(P.commander(o), { kind: "ship", id: ship.id, facet: "fire-control-detail" });
  assert.equal(history.data.targets[0].contactId, "retired-track");
  assert.equal(history.data.targets[0].blocker.id, "old-obstacle");
});
test("bearing recovery distinguishes inactive hardware, passive fixes and standing strike intent", () => {
  const o = observation(), ship = o.own[0];
  o.rules.version = 21;
  ship.inventory.push({ id: "ranger", type: "sensor", hp: 10 });
  ship.systems.sensor = { mode: "off", active: false };
  const bearing = { id: "own-bearing", ownerId: ship.id, kind: "bearing", layer: 0, bearing: .4,
    measurementEpoch: o.time, epoch: o.time, deliveredAt: o.time, receiverX: 0, receiverY: 0,
    fireControl: { eligible: false, reasons: ["ranged-track-required"], evaluatedAt: o.time } };
  o.contacts = [bearing];
  o.own.push({ ...structuredClone(ship), id: "ally", inventory: [{ id: "ally-sensor", type: "sensor", hp: 10 }] });
  const before = JSON.stringify(o), view = P.commander(o), recovery = P.bearingRangeDiagnosis(view, bearing).recoveries.join(" ");
  assert.match(recovery, /Installed sensors on a-1: ranger; active ranging off\/passive/);
  assert.match(recovery, /hulls:\["a-1"\].*action:'sensor'.*mode:'track',targetId:"own-bearing",active:true/);
  assert.match(recovery, /Allied operational sensors.*ally/);
  assert.match(recovery, /rays from separated probes can fix range/);
  assert.match(recovery, /ambiguity revokes the fix/);
  assert.match(recovery, /standing strike intent.*not bearing-only homing/);
  assert.doesNotMatch(recovery, /more passive bearings never|Only active|No installed operational sensor on a-1/);
  assert.equal(JSON.stringify(o), before);
  const captain = P.captain({ time: o.time, own: ship, contacts: [bearing], public: { rules: o.rules } });
  const local = P.bearingRangeDiagnosis(captain, bearing).recoveries.join(" ");
  assert.match(local, /stage_actions.*within delegated authority/);
  assert.doesNotMatch(local, /Use orders changes|ally-sensor|Allied operational sensors.*ally/);
  ship.systems.sensor.groups = [{ id: "group", moduleIds: ["ranger"] }];
  assert.match(P.bearingRangeDiagnosis(P.commander(o), bearing).recoveries.join(" "),
    /inspect.*schedules.*sensor action in orders.*settings.groups.*retain complete groups/);
  o.rules.version = 21; ship.systems.laser.enabled = false;
  ship.flight = { mode: "strike", contactId: bearing.id };
  ship.inventory.push({ id: "warhead", type: "warhead", hp: 10 });
  const pending = P.decisionBriefing(P.commander(o)).decisionBrief.weapons;
  assert.ok(pending.currentBlockers.rows.some(b => b.weapon === "strike" && b.reason === "bearing-only-no-range"));
  assert.match(pending.rangeRecovery.options.join(" "), /rays from separated probes can fix range/);
});
test("commander decision brief promotes loss, frozen excavation, margin trend and completed missions before detail", () => {
  const o = observation(), ship = o.own[0];
  o.rules.version = 21;
  o.scenario = { id: "skirmish-v2", bodyId: "site", defenderSide: "a", timeLimit: 650,
    excavationDone: 2950, remainingSecureTime: 950 };
  o.ownSiteReadings = { site: { at: 600, excavation: 3290, shipId: ship.id, contestSince: 540,
    contestSeconds: 0, contestShips: [ship.id] } };
  ship.flightProgress = { status: "complete" };
  ship.inventory.push({ id: "payload", type: "warhead", hp: 10 }, { id: "ranger", type: "sensor", hp: 10 });
  ship.systems.sensor.active = false;
  o.turnReport = { startTime: 540, endTime: 600, counts: {}, ships: {},
    hardwareLoss: [{ shipIdAtStart: ship.id, moduleId: "shield", before: 10, after: 0, hpLost: 10 }] };
  o.rollout = { requestedDuration: 60, agreedDuration: 60, actualDuration: 60,
    deferred: Array.from({ length: 80 }, (_, i) => ({ reason: "own-damage", shipId: ship.id, at: 541 + i / 2,
      message: "Exact delivered incident detail." })) };
  const view = P.commander(o), prompt = P.decisionBriefing(view), brief = prompt.decisionBrief;
  assert.equal(Object.keys(prompt)[1], "decisionBrief");
  assert.equal(brief.own.hpLost, 10);
  assert.equal(brief.own.modulesDestroyed, 1);
  assert.equal(brief.own.hullsRemaining, 1);
  assert.match(brief.objective.securing.state, /frozen, not progressing/);
  assert.equal(brief.objective.securing.beforeLimit, false);
  assert.equal(brief.objective.securing.marginChangeSeconds, -60);
  assert.equal(brief.missionsNeedingReview.rows[0].status, "complete-coasting");
  assert.equal(brief.payloads.notInStrike, 1);
  assert.match(brief.payloads.options, /sequence with a timed coast before strike/);
  assert.match(brief.weapons.rangeRecovery.options[0], /active ranging off\/passive.*action:'sensor'/);
  assert.match(brief.choice, /System-only edits preserve flight clocks.*continue_orders seals unchanged intent/);
  assert.equal(prompt.state.window.deferred.length, 3);
  assert.ok(prompt.state.window.omittedDeferred >= 77);
  assert.equal(P.decisionSituation(view).window.deferred.length, 8);
  assert.equal(P.inspect(view, { kind: "events", facet: "report" }).data.rollout.deferred.length, 80);
  assert.ok(Buffer.byteLength(JSON.stringify(prompt)) < 12000);
  assert.ok(Buffer.byteLength(JSON.stringify(P.situationSummary(P.decisionSituation(view)))) < 4096);
  assert.deepEqual(P.decisionBriefing(P.commander({ ...o, world: { enemyExtractor: "secret" }, opponentOrders: "secret" })), prompt);
});
test("G42 brief reports delivered bearing-only enemy evidence, idle hulls and concrete options without hidden truth", () => {
  const o = observation();
  o.rules.version = 21;
  const probe = id => ({ id, alive: true, x: id === "a-2" ? 5000 : -5000, y: 0, vx: 0, vy: 0, layer: 0,
    flight: { mode: "coast" }, systems: G.defaultOrders(),
    inventory: [{ id: `${id}-eye`, type: "sensor", hp: 10 }, { id: `${id}-drive`, type: "drive", hp: 10 }] });
  o.own.push(probe("a-2"), probe("a-3"));
  o.contacts = [{ id: "track-b-1", ownerId: "a-2", kind: "bearing", layer: 0, bearing: 1.2, bearingSigma: .01,
    measurementEpoch: 525.25, epoch: 525.25, deliveredAt: 526, receiverX: 5000, receiverY: 0, status: "current",
    bands: { sensor: { state: "present" } } }];
  const view = P.commander(o), prompt = P.decisionBriefing(view), brief = prompt.decisionBrief;
  assert.equal(brief.mustSee.code, "OWN_HULLS_WITHOUT_TASK");
  assert.ok(brief.alsoMustSee.some(w => w.code === "CAPTAIN_BRIEFING_MISSING"));
  assert.deepEqual(Object.keys(brief).filter(key => !["mustSee", "alsoMustSee"].includes(key)).slice(0, 4), ["window", "own", "threats", "idleHulls"]);
  assert.equal(brief.threats.ranged.currentEnemy, 0);
  const unranged = brief.threats.unranged;
  assert.equal(unranged.count, 1);
  assert.deepEqual(unranged.kinds, { passiveEmission: 1, receivedDirectedEnergy: 0, activeSensorBand: 1 });
  assert.deepEqual([unranged.rows[0].receiverId, unranged.rows[0].contactId, unranged.rows[0].bearing,
    unranged.rows[0].ageSeconds, unranged.rows[0].status], ["a-2", "track-b-1", 1.2, 74.8, "aging"]);
  assert.match(brief.threats.meaning, /not absence/);
  assert.equal(brief.threats.timeToThreat.status, "unknown");
  const options = brief.threats.options;
  const orders = require("../order-tool-registry.cjs").planning({ commitFields: {} }).orders;
  const decode = prefix => orders.decode(JSON.parse(options.find(s => s.startsWith(prefix)).match(/orders\((\{.*\})\)/)[1]));
  assert.deepEqual(decode("Cue:").steps, [{ shipId: "a-2",
    patch: { systems: { sensor: { mode: "track", targetId: "track-b-1", active: true } } } }]);
  assert.match(options.find(s => s.startsWith("Cross-fix:")), /separate passive probes \["a-3"\].*orders\(/);
  assert.ok(decode("Captain:").programs.every(p => p.preset === "range-the-shooter"));
  assert.equal(brief.idleHulls.count, 3);
  assert.deepEqual(brief.idleHulls.groups.find(g => g.kit === "drive1 sensor1").shipIds, ["a-2", "a-3"]);
  assert.match(brief.idleHulls.meaning, /keeps them idle; that is a choice/);
  assert.match(brief.choice, /does not resolve the conditions above or task idle hulls/);
  assert.deepEqual(P.decisionBriefing(P.commander({ ...o, world: { ships: [{ id: "b-1", x: 1, y: 1 }] }, opponentOrders: "secret" })), prompt);
  // Present measurement age labels every facet, restating a relayed packet's stored "current".
  const full = P.inspect(view, { kind: "contact", id: "track-b-1", facet: "full" }).data[0];
  assert.deepEqual({ ...full, status: "current" }, o.contacts[0], "other delivered fields stay exact");
  assert.equal(full.status, "aging");
  assert.equal(P.inspect(view, { kind: "contact", id: "track-b-1", facet: "history" }).data[0].status, "aging");
  const local = P.inspect(view, { kind: "contact", id: unranged.rows[0].id, facet: "full", shipId: "a-2" }).data[0];
  assert.deepEqual(local.resolution, { code: "CONTACT_ALIAS_RESOLVED", from: unranged.rows[0].id, to: "track-b-1", receiverId: "a-2" });
  assert.equal(local.status, "aging");
  assert.throws(() => P.inspect(view, { kind: "contact", id: "track-b-1", shipId: "a-3" }), e =>
    e.issues[0].code === "CONTACT_ADDRESS_UNAVAILABLE" && e.issues[0].acceptedForms.length === 0);
  assert.throws(() => P.inspect(view, { kind: "contact", id: "track-b-1", shipId: "b-1" }), e =>
    e.issues[0].path === "shipId" && e.issues[0].alternatives.includes("a-2"));
});
test("unranged hints do not aim another hull at a raw bearing", () => {
  const o = observation(), [observer] = o.own;
  const probe = { ...observer, id: "a-probe", x: 1000000, inventory: [
    { id: "probe-eye", type: "sensor", hp: 10 }, { id: "probe-drive", type: "drive", hp: 10 },
  ] };
  o.own.push(probe, { ...probe, id: "a-fold-probe", layer: 2,
    inventory: probe.inventory.map(m => ({ ...m, id: `fold-${m.id}` })) });
  const hint = () => P.decisionBriefing(P.commander(o)).decisionBrief.threats.options;
  const bearing = { id: "bearing", ownerId: observer.id, kind: "bearing", layer: 0, bearing: .8,
    epoch: 599, measurementEpoch: 599, deliveredAt: 599 };
  o.contacts = [bearing];
  assert.match(hint().join(" "), /Bearing measured at a-1;.*Cross-fix:/);
  assert.ok(!hint().some(s => s.startsWith("Cue:")));
  assert.doesNotMatch(hint().find(s => s.startsWith("Cross-fix:")), /a-fold-probe/);

  o.contacts = [{ ...bearing, ownerId: "a-probe", measurement: { originReceiverId: observer.id } }];
  assert.match(hint().join(" "), /Bearing measured at a-1;.*Cross-fix:/);
  assert.ok(!hint().some(s => s.startsWith("Cue:")), "Relaying the bearing does not move its origin.");
});
test("under-fire without range timestamps delivered incidents without proposing sensor orders", () => {
  const o = observation(), ship = o.own[0];
  o.rules.version = 21;
  ship.inventory.push({ id: "sensor", type: "sensor", hp: 10 });
  o.contacts = [{ id: "incident", kind: "bearing", ownerId: ship.id, layer: 0, bearing: -2.17,
    epoch: 599, measurementEpoch: 599, deliveredAt: 599, sourceId: "incident-beam" }];
  o.turnReport = { startTime: 540, endTime: 600, hardwareLoss: [
    { shipIdAtStart: ship.id, moduleId: "shield", before: 10, after: 8, hpLost: 2 }], counts: {} };
  ship.incomingBeams = { groups: [{ bearing: -2.17, lastAt: 599, receipts: 1 }] };
  const prompt = P.decisionBriefing(P.commander(o)), warning = prompt.decisionBrief.mustSee;
  assert.equal(Object.keys(prompt.decisionBrief)[0], "mustSee");
  assert.equal(warning.code, "UNDER_FIRE_WITHOUT_RANGE"); assert.equal(warning.blocking, false);
  assert.match(warning.message, /received fire at t=599 s \(1 s ago\); no same-layer ranged track/);
  assert.match(warning.message, /0 own hulls lost, 1 damaged/);
  assert.match(warning.message, /No friendly hull within .*opposing strength unknown/);
  assert.deepEqual([warning.receivedAt, warning.ageSeconds, warning.receivedBearing], [599, 1, -2.17]);
  assert.deepEqual(warning.inspect, { kind: "contact", facet: "picture", shipId: ship.id });
  assert.equal(warning.correctiveCall, undefined);
  assert.equal(warning.options, undefined);
  assert.deepEqual(P.decisionBriefing(P.commander({ ...o, opponentOrders: "hidden", world: { enemy: "hidden" } })), prompt);
  assert.equal(P.situationSummary(P.decisionSituation(P.commander(o))).decisionBrief.mustSee.code, warning.code);
  o.own.push({ ...ship, id: "a-2", x: 100, layer: 1, incomingBeams: undefined });
  assert.match(P.underFireWithoutRange(P.commander(o)).message, /No friendly hull/);
  o.own[1].layer = ship.layer;
  assert.doesNotMatch(P.underFireWithoutRange(P.commander(o)).message, /No friendly hull/);
  o.own.pop();
  o.contacts.push({ id: "ranged", ownerId: ship.id, kind: "track", layer: 0, x: 100, y: 0, vx: 0, vy: 0,
    epoch: 599, measurementEpoch: 599, deliveredAt: 599 });
  assert.equal(P.underFireWithoutRange(P.commander(o)), null);
  const range = o.contacts.at(-1), receiver = { ...ship, id: "a-2", contactPictureOwnerId: ship.id };
  o.own.push(receiver);
  delete ship.incomingBeams;
  assert.equal(P.underFireWithoutRange(P.commander(o)), null, "the publishing hull's track is also delivered to its bubble member");
  delete receiver.contactPictureOwnerId;
  assert.equal(P.underFireWithoutRange(P.commander(o)).receiverId, receiver.id, "range in a different bubble does not qualify");
  receiver.contactPictureOwnerId = ship.id;
  range.epoch = range.measurementEpoch = 585;
  o.turnReport.counts["combat-fire"] = 14;
  const aged = P.underFireWithoutRange(P.commander(o));
  assert.match(aged.message, /a-2: received fire at t=599 s \(1 s ago\).*at this boundary/);
  assert.match(aged.message, /14 own laser pulses/);
  ship.incomingBeams = receiver.incomingBeams;
  o.own.pop();
  delete o.turnReport.counts["combat-fire"];
  o.contacts.pop();
  ship.incomingBeams.groups[0].lastAt = 601;
  assert.equal(P.underFireWithoutRange(P.commander(o)), null, "future incident never warns");
  ship.incomingBeams.groups[0].lastAt = 530;
  assert.equal(P.underFireWithoutRange(P.commander(o)), null, "old incident never warns");
  delete ship.incomingBeams;
  assert.notEqual(P.decisionBriefing(P.commander(o)).decisionBrief.mustSee?.code, "UNDER_FIRE_WITHOUT_RANGE",
    "mere damage does not identify incoming fire");
  ship.alive = false; ship.inventory.forEach(m => m.hp = 0);
  assert.equal(P.underFireWithoutRange(P.commander(o)).code, warning.code, "own losses plus delivered bearings still warn");
  o.events = [...(o.events || []), { type: "surface-impact", shipId: ship.id, at: 580, bodyId: "moon" }];
  assert.equal(P.underFireWithoutRange(P.commander(o)), null, "C2G3 a delivered own surface impact explains the loss; no fire warning");
  ship.incomingBeams = { groups: [{ bearing: -2.17, lastAt: 599, receipts: 1 }] };
  assert.match(P.underFireWithoutRange(P.commander(o)).message, /Own losses also have non-fire receipts: a-1/,
    "a real delivered beam still warns but cites the surface-impact loss");
  delete ship.incomingBeams;
  o.events.push({ type: "combat-light-received", shipId: ship.id, at: 596.5 });
  const withoutBearing = P.underFireWithoutRange(P.commander(o));
  assert.equal(withoutBearing.receivedAt, 596.5);
  assert.equal(withoutBearing.ageSeconds, 3.5);
  assert.equal(withoutBearing.receivedBearing, undefined);
});
test("G42 strike guidance resolves a fleet ID naming another receiver's address before warning it is unavailable", () => {
  const o = observation(), support = o.own[0];
  Object.assign(support, { vx: 0, vy: 0 });
  support.inventory.push({ id: "ranger", type: "sensor", hp: 10 });
  support.systems.sensor = { mode: "fixed", heading: 0, width: 2 * Math.PI, active: true };
  const origin = { observerId: support.id, trackId: "original-fix" };
  const target = { id: "payload-target", ownerId: "a-2", kind: "track", layer: 0, x: 1000, y: 0,
    vx: 0, vy: 0, epoch: 600, measurementEpoch: 600, deliveredAt: 600, positionSigma: 1, velocitySigma: .1, origin };
  o.contacts = [target];
  support.receivedIntel = { contacts: { "support-track": { ...target, id: "support-track", ownerId: support.id } } };
  o.own.push({ id: "a-2", alive: true, x: 100, y: 0, vx: 0, vy: 0, layer: 0,
    inventory: [{ id: "warhead", type: "warhead", hp: 10 }], systems: G.defaultOrders(),
    flight: { mode: "strike", contactId: `fleet:${JSON.stringify([support.id, "support-track"])}`, horizon: 60 } });
  const warning = P.guidanceWarnings(P.commander(o)).find(w => w.code === "CONTACT_GUIDANCE_REFRESH_UNSUPPORTED");
  assert.ok(!warning || warning.receivers.every(r => r.sensors.every(s => s.status !== "no-delivered-target")),
    JSON.stringify(warning?.receivers));
});
test("effective-order diff losslessly pages module owners, retained stagger phases and exact changed response writes", () => {
  const o = observation(), ship = o.own[0], Orders = require("../captain-orders.js"), Commands = require("../play-commands.js");
  ship.inventory = Array.from({ length: 20 }, (_, i) => ({ id: `shield-${i}`, type: "shield", hp: 10,
    mission: { enabled: true, strategy: "scheduled", schedule: { period: 2, duty: .5, phase: i / 20 } },
    missionOwners: { schedule: { kind: "commander", at: 0 } } }));
  ship.inventory.push({ id: "laser", type: "laser", hp: 10 });
  const old = { id: "anchor", when: "incoming-beams", description: "Protect",
    orders: { systems: { laser: { enabled: false }, shield: { strategy: "steady" } } } };
  ship.captain = { program: Orders.compile({ responses: [old] }, ship) };
  const program = Orders.compile({ responses: [{ ...old, orders: { systems: { laser: { enabled: false } } } }] }, ship);
  const command = { groups: [{ shipIds: [ship.id], captain: program }] }, view = P.commander(o), before = JSON.stringify(o);
  const expected = Commands.effectiveOrderDiff(ship, { patch: command.groups[0], program, time: 600 }), actual = [];
  let next = { kind: "officers", id: ship.id, facet: "effective-orders" }, pages = 0;
  while (next) { const page = P.inspect(view, next, { command }); actual.push(...page.data); next = page.next; pages++;
    assert.ok(Buffer.byteLength(JSON.stringify(page)) <= 4096); }
  assert.ok(pages > 1);
  assert.equal(actual[0].record, "overview");
  assert.equal(actual[0].status, "draft-not-installed");
  assert.deepEqual(actual.filter(r => r.record === "module-table").map(({ record, ...r }) => r),
    Commands.effectiveOrderTable(ship, { patch: command.groups[0], program, time: 600 }).rows);
  assert.deepEqual(actual.filter(r => !["overview", "module-table"].includes(r.record)),
    expected.filter(r => !["hull", "module"].includes(r.record)));
  assert.equal(actual.filter(r => r.record === "module-table").length, 21);
  const staggered = actual.find(r => r.moduleId === "shield-7" && r.record === "module-table");
  assert.equal(staggered.effective.schedule.phase, .35);
  assert.equal(staggered.shadows["hull.schedule"].phase, 0);
  assert.match(staggered.writer, /module\/commander/);
  const writes = actual.filter(r => r.record === "response-write");
  assert.deepEqual(writes.map(r => r.moduleId), ["laser"]);
  assert.ok(actual.some(r => r.record === "program-change" && r.operation === "remove" && r.path.endsWith("shield.strategy")));
  assert.equal(JSON.stringify(o), before);
});
test("C2 G7 effective-order diff renders cover and escape departures without a missing captain-orders binding", () => {
  const o = observation(), ship = o.own[0], Orders = require("../captain-orders.js"), Commands = require("../play-commands.js");
  ship.inventory.push({ id: "drive", type: "drive", hp: 10 });
  for (const params of [{}, { resume: true }]) {
    ship.captain = { program: Orders.compile({ preset: "evade-and-shield", params }, ship) };
    const rows = Commands.effectiveOrderDiff(ship);
    const response = rows.find(r => r.record === "response");
    assert.ok(response.dynamic.cover && response.dynamic.escape);
    assert.match(response.postTrigger, /Departure: /);
    const view = P.commander(o), paged = [];
    for (let next = { kind: "officers", id: ship.id, facet: "effective-orders" }; next;) {
      const page = P.inspect(view, next); paged.push(...page.data); next = page.next; }
    assert.ok(paged.some(r => r.record === "response" && r.responseId === response.responseId));
  }
});
test("C2 G4 unified effective-order overview: task, owners, restoration clocks and last captain action for every hull", () => {
  const o = observation(), ship = o.own[0], Orders = require("../captain-orders.js");
  ship.inventory.push({ id: "drive", type: "drive", hp: 10 }, { id: "grab", type: "capture", hp: 10 });
  ship.captain = { program: Orders.compile({ responses: [{ id: "evade", when: "incoming-beams", description: "Jink",
    orders: {}, evasion: { power: .5, duration: 40, cooldown: 120, maxCount: 2, allowFlightChange: true } }] }, ship),
    responseState: [{ id: "evade", when: "incoming-beams", state: "burning", runtime: { at: 590 }, rearm: "after cooldown",
      evasion: { state: "burning", count: 1, maxCount: 2, restoreAt: 630, cooldownEndsAt: 710 } }] };
  Object.assign(o.bodies[0], { radius: 100, vx: 0, vy: 0 });
  Object.assign(ship, { x: 150, vx: 0, vy: 0, flight: { mode: "capture", bodyId: "site" }, flightOwner: { kind: "captain", id: "evade", at: 590 },
    extraction: { bodyId: "site", status: "paused", reason: "outside-operating-conditions" } });
  o.turnReport = { startTime: 540, endTime: 600, captainActivity: { [ship.id]: { omitted: 0,
    entries: [{ at: 590, id: "evade", status: "fired", applied: "evasive burn 40 s" }] } } };
  const before = JSON.stringify(o), view = P.commander(o);
  const page = P.inspect(view, { kind: "officers", id: ship.id, facet: "effective-orders" });
  const overview = page.data[0];
  assert.equal(overview.record, "overview");
  assert.equal(overview.status, "standing");
  assert.match(overview.task, /capture/);
  assert.ok(overview.owners.some(l => /^flight: captain:evade/.test(l)), JSON.stringify(overview.owners));
  assert.match(overview.restoration[0], /evade incoming-beams: burning fired t=590; restores prior flight t=630/);
  assert.match(overview.lastCaptain.fired[0], /t=590 evade → evasive burn 40 s fired/);
  assert.equal(overview.captureAttention[0].reason, "outside-operating-conditions");
  assert.ok(Buffer.byteLength(JSON.stringify(page)) <= 4096);
  const paused = P.captureAttention(view, ship)[0];
  assert.match(paused.recovery, /Owners: flight: captain:evade.*capture: flight capture leg \(captain:evade\)/);
  assert.match(paused.recovery, /inspect\(\{kind:'officers',id:'a-1',facet:'effective-orders'\}\)/);
  assert.equal(JSON.stringify(o), before);
  ship.captain.responseState = []; o.turnReport.captainActivity = {};
  const quiet = P.inspect(P.commander(o), { kind: "officers", id: ship.id, facet: "effective-orders" }).data[0];
  assert.equal(quiet.lastCaptain, "no own captain activity this window");
  assert.equal(quiet.restoration, undefined);
  ship.captain.responseState = Array.from({ length: 12 }, (_, i) => ({ id: `r${i}`, when: "damage", state: "fired-awaiting-revert",
    runtime: { at: 500 + i, lastSkip: { at: 590, reason: "x".repeat(400) } }, recovery: "y".repeat(400), rearm: "z".repeat(300) }));
  o.turnReport.captainActivity = { [ship.id]: { omitted: 30, entries: Array.from({ length: 8 }, (_, i) =>
    ({ at: 560 + i, id: `r${i}`, status: i % 2 ? "fired" : "failed", error: "e".repeat(500), applied: "a".repeat(300) })) } };
  const crowded = P.inspect(P.commander(o), { kind: "officers", id: ship.id, facet: "effective-orders" });
  assert.equal(crowded.data[0].record, "overview");
  assert.ok(crowded.data[0].omittedRestoration > 0);
  assert.ok(Buffer.byteLength(JSON.stringify(crowded)) <= 4096, Buffer.byteLength(JSON.stringify(crowded)));
});
test("fourteen-hull routine decision avoids repeated static captain and contact prose within publication budget", () => {
  const o = observation(), original = o.own[0], Orders = require("../captain-orders.js");
  o.own = Array.from({ length: 14 }, (_, i) => {
    const ship = structuredClone(original); ship.id = `a-${i + 1}`;
    ship.inventory.forEach(m => { m.id = `${ship.id}:${m.type}`; });
    ship.captain = { program: Orders.compile({ preset: "hold-site" }, ship) };
    return ship;
  });
  reports(o);
  const value = P.decisionSituation(P.commander(o));
  assert.ok(Buffer.byteLength(JSON.stringify(value)) <= 16384);
  assert.equal(value.ownHulls.total, 14);
  assert.equal(value.ownHulls.rows.length + value.ownHulls.omitted, 14);
  assert.equal(value.captains, undefined);
  assert.equal(value.orderStatus, undefined);
  assert.ok(value.contacts.rows.every(r => r.weaponEvidence.every(e => !e.nextObtainableEvidence)));
});
test("friendly-beam obstruction names lateral clearance, preview and the capture-safe clear-fire-lane option", () => {
  const o = observation(), ship = o.own[0];
  ship.systems.laser = { enabled: true, mode: "auto" };
  o.contacts = [{ id: "received", ownerId: ship.id, kind: "track", layer: 0, x: 500, y: 0,
    vx: 0, vy: 0, epoch: o.time, measurementEpoch: o.time, deliveredAt: o.time, positionSigma: 1, velocitySigma: .1, observations: 3,
    fireControl: { evaluatedAt: o.time, eligible: false, reasons: ["friendly-beam-obstruction"],
      friendlyObstruction: { blocker: { id: "own-blocker", kind: "friendly-hull" },
        recovery: "Move own-blocker laterally by at least 2 km; preview_draft laneClearance." } } }];
  const blocker = P.fireControl(P.commander(o), ship, true).blocker;
  assert.equal(blocker.reason, "friendly-beam-obstruction");
  assert.match(blocker.recovery, /own-blocker.*2 km.*preview_draft.*laneClearance/);
  assert.match(blocker.recovery, /preset:'clear-fire-lane'.*burn authority.*active capture stays held/);
});
test("G32 contact guidance warns on body-cued or drifting apertures and accepts receiver-delivered allied contact cues", () => {
  const o = observation(), support = o.own[0];
  Object.assign(support, { vx: 0, vy: 0 });
  support.inventory.push({ id: "ranger", type: "sensor", hp: 10 });
  support.systems.sensor = { mode: "track", targetId: "site", active: true, heading: 0, width: .2 };
  o.bodies[0].x = 0; o.bodies[0].y = 1000;
  const origin = { observerId: support.id, trackId: "original-fix" };
  const target = { id: "payload-target", ownerId: "a-2", kind: "track", layer: 0, x: 1000, y: 0,
    vx: 0, vy: 4, epoch: 600, measurementEpoch: 600, deliveredAt: 600, positionSigma: 1, velocitySigma: .1, origin };
  o.contacts = [target];
  support.receivedIntel = { contacts: { "support-track": { ...target, id: "support-track", ownerId: support.id } } };
  const payload = { id: "a-2", alive: true, x: 100, y: 0, vx: 0, vy: 0, layer: 0,
    inventory: [{ id: "warhead", type: "warhead", hp: 10 }], systems: G.defaultOrders(),
    flight: { mode: "strike", contactId: target.id, horizon: 60 } };
  o.own.push(payload);
  const warnings = command => P.guidanceWarnings(P.commander(o), command);
  const unsupported = command => warnings(command).find(w => w.code === "CONTACT_GUIDANCE_REFRESH_UNSUPPORTED");
  const before = JSON.stringify(o), first = unsupported();
  assert.equal(first.shipId, payload.id);
  const bodyCue = first.receivers.find(r => r.shipId === support.id).sensors[0];
  assert.equal(bodyCue.status, "aperture-misses-estimate");
  assert.equal(bodyCue.firstFailedSample.cause, "pointing-offset");
  assert.match(first.recovery, /a-1 sensor ranger.*support-track/);
  assert.deepEqual(first.correctiveEdit, { shipId: support.id, field: "systems.sensor",
    fields: { mode: "track", targetId: "support-track", active: true, width: 2 * Math.PI } });
  const fix = { groups: [{ shipIds: [support.id], systems: { sensor: { mode: "track", targetId: "support-track", width: .2 } } }] };
  assert.equal(unsupported(fix), undefined, "a supporting ally uses its own delivered alias, including relays");
  assert.ok(unsupported({ groups: [{ shipIds: [support.id], systems: { sensor: { mode: "fixed", heading: 0, width: .2 } } }] }),
    "covering the target now is insufficient when its delivered motion leaves the aperture");
  assert.equal(JSON.stringify(o), before);
  const privateView = P.captain({ time: 600, own: payload, contacts: [target], public: { rules: {} } });
  const localWarning = P.guidanceWarnings(privateView)[0];
  assert.deepEqual(localWarning.receivers.map(r => r.shipId), [payload.id], "a captain never inspects allied hardware or private stores");
  const unavailable = JSON.parse(JSON.stringify(support.receivedIntel)); support.receivedIntel.contacts = {};
  assert.ok(unsupported(fix), "another receiver's target alone cannot be borrowed by the ranger");
  support.receivedIntel = unavailable;
  const program = require("../captain-orders.js").compile({ responses: [{
    id: "low-bank", when: "shield-low", shieldBelow: .3, description: "Protect",
    orders: { systems: { sensor: { active: false }, laser: { enabled: false } } },
  }] }, support);
  fix.groups[0].captain = program;
  const disabled = warnings(fix).find(w => w.code === "CAPTAIN_GUIDANCE_SUPPORT_DISABLED");
  assert.equal(disabled.responseId, "low-bank");
  assert.deepEqual(new Set(disabled.moduleIds), new Set(["ranger", "laser"]));
  assert.equal(disabled.followers[0].shipId, payload.id);
  assert.match(disabled.recovery, /preserve active contact-cued sensor modules/);
  payload.flight = { mode: "sequence", legs: [{ mode: "coast", until: { contactId: target.id, range: 10 }, timeout: 120 }] };
  assert.equal(unsupported().horizonSeconds, 120, "range gates also need planned refresh");
  payload.flight.legs.unshift({ mode: "coast", duration: 10 });
  assert.equal(unsupported().legIndex, 1, "standing future legs are audited, not only the active leg");
  payload.flightProgress = { index: 1 };
  assert.equal(unsupported().legIndex, 1);
  payload.flightProgress = { index: 2, status: "complete" };
  assert.equal(unsupported(), undefined, "completed contact gates no longer need refresh");
  delete payload.flightProgress;
  assert.equal(unsupported({ groups: [{ shipIds: [support.id],
    systems: { sensor: { mode: "fixed", heading: Math.PI, width: 2 * Math.PI } } }] }), undefined,
  "an all-round aperture includes uncertainty even across the angular seam");
  support.systems.sensor.groups = [{ ...support.systems.sensor, id: "ranging-group", moduleIds: ["ranger"] }];
  const groupWarning = unsupported();
  assert.match(groupWarning.correctiveEdit.field, /groups\[id=ranging-group\]/);
  assert.match(groupWarning.recovery, /preserve other groups/);
  assert.equal(unsupported(fix), undefined, "whole-system contact cue updates explicit group pointing");
  assert.deepEqual(new Set(warnings(fix).find(w => w.code === "CAPTAIN_GUIDANCE_SUPPORT_DISABLED").moduleIds), new Set(["laser", "ranger"]),
    "whole-system sensor disabling also disables grouped receivers");
});
test("matching local sensor cue can fit now but miss future 3sigma; crowded validation keeps the explanation", () => {
  const o = observation(), hull = o.own[0], code = "CONTACT_GUIDANCE_REFRESH_UNSUPPORTED";
  hull.inventory.push({ id: "ranger", type: "sensor", hp: 10 });
  hull.flight = { mode: "strike", contactId: "contact-a-1-1", horizon: 60 };
  hull.systems.sensor = { mode: "track", targetId: hull.flight.contactId, active: true, width: .7 };
  const target = { id: hull.flight.contactId, ownerId: hull.id, kind: "track", layer: 0, x: 1000, y: 0,
    vx: 0, vy: 0, epoch: 599, measurementEpoch: 598, deliveredAt: 599, positionSigma: 1, velocitySigma: 3,
    origin: { observerId: hull.id, trackId: hull.flight.contactId } };
  o.contacts = [target];
  const assess = (duration = 60) => P.guidanceWarnings(P.commander(o), { duration });
  const sample = () => assess()[0].receivers.find(r => r.shipId === hull.id).sensors[0].firstFailedSample;
  hull.flight.horizon = 1;
  assert.deepEqual(assess(1), [], "the same cue covers the interval around the current fix");
  hull.flight.horizon = 60;
  const first = sample();
  assert.deepEqual(first, { cause: "3sigma-uncertainty", secondsFromBoundary: 45, widthRad: .7, requiredWidthRad: .8054 });
  hull.systems.sensor.width = 2 * Math.PI;
  assert.deepEqual(assess(), [], "an all-round aperture passes this geometry check");
  hull.systems.sensor = { mode: "fixed", heading: .3, active: true, width: .7 };
  assert.equal(sample().cause, "combined-pointing-and-3sigma");
  delete hull.systems.sensor.heading;
  assert.deepEqual(sample(), { cause: "heading-unavailable", secondsFromBoundary: 0, widthRad: .7 });
  hull.systems.sensor = { mode: "track", targetId: target.id, active: true, width: .7 };
  target.x = hull.x;
  assert.deepEqual(sample(), { cause: "bearing-geometry-unavailable", secondsFromBoundary: 0, widthRad: .7 });
  target.x = 1000;

  for (let i = 2; i <= 8; i++) {
    const ship = structuredClone(hull);
    ship.id = `a-reserve-${i}`;
    ship.systems.sensor = { mode: "fixed", heading: Math.PI, active: true, width: .7 };
    const local = { ...target, ownerId: ship.id, id: `relay-${i}` };
    if (i === 2) ship.flight.contactId = local.id;
    else ship.flight = { mode: "coast" };
    o.own.unshift(ship);
    o.contacts.push(local);
  }
  const apertureWarnings = assess();
  const ids = o.own.map(s => s.id), noise = "Forecast did not establish future effects. ".repeat(20);
  const otherCodes = ["STRIKE_TERMINAL_RISK", "NO_ELIGIBLE_TARGET", "LOW_ENERGY"];
  const warnings = [...ids.flatMap(shipId => otherCodes.map(code => ({ code, shipId, message: noise }))), ...apertureWarnings];
  const issues = [{ code: "BODY_LAYER", shipId: ids[0], message: "Public body lies in another frame." }];
  const full = { valid: false, draftId: "test-draft", snapshotId: "test-boundary", warnings, issues,
    captainPolicy: ids.map(id => ({ shipId: id, card: noise })),
    forecast: ids.map(shipId => ({ shipId, status: "partial" })),
    review: { ships: ids.map(shipId => ({ shipId, change: "edited", flight: "replaced", warnings: [] })) } };
  const compact = P.validationSummary(full), row = compact.guidanceRefresh;
  assert.ok(Buffer.byteLength(JSON.stringify(compact)) <= 4096);
  assert.equal(compact.blockers, 1);
  assert.equal(compact.issues[0]?.code, "BODY_LAYER");
  assert.ok(otherCodes.every(code => compact.byCode.some(r => r.code === code)));
  assert.deepEqual(compact.byCode.find(r => r.code === code).shipIds, [hull.id, "a-reserve-2"]);
  assert.equal(row.blocking, false);
  assert.deepEqual(row.delivered, { receiverId: hull.id, contactId: target.id, kind: "track", observedAt: 598 });
  assert.deepEqual(row.aperture, { moduleId: "ranger", cue: target.id, ...first });
  assert.equal(row.omittedWarnings, 1);
  assert.equal(row.omittedReceivers, 7);
  assert.match(row.basis, /sampled constant velocity, not the planned trajectory/);
  assert.match(row.review, /detail:true.*cue.*widening.*does not guarantee/);
  assert.equal(row.correctiveCall, undefined);
  assert.equal(compact.warnings.length + compact.omitted.warningRows, warnings.length);
});
test("guidance refresh defers dynamic selectors without a matching current receiver binding", () => {
  const o = observation(), ship = o.own[0];
  ship.inventory.push({ id: "ranger", type: "sensor", hp: 10 });
  ship.systems.sensor = { mode: "fixed", heading: Math.PI, width: .3, active: true };
  const target = { id: "delivered", ownerId: ship.id, kind: "track", layer: 0, x: 1000, y: 0,
    vx: 0, vy: 0, epoch: 599, measurementEpoch: 598, deliveredAt: 599, positionSigma: 1 };
  const other = { ...target, id: "closer-but-not-bound", x: 100, y: 0 };
  const ally = { ...ship, id: "a-2", inventory: [{ id: "ally-ranger", type: "sensor", hp: 10 }] };
  o.own.push(ally);
  const allyOnly = { ...target, id: "ally-only", ownerId: ally.id };
  o.contacts = [other, target, allyOnly];
  const warnings = (command, view = P.commander(o)) => P.guidanceWarnings(view, command)
    .filter(w => w.code === "CONTACT_GUIDANCE_REFRESH_UNSUPPORTED");
  const replaceWith = flight => ({ groups: [{ shipIds: [ship.id], flight }] });
  for (const selector of ["nearest-contact", "gate"]) {
    const coast = selector === "gate" ? { mode: "coast", until: { contactId: "any-contact", range: 1200 }, timeout: 60 } :
      { mode: "coast", duration: 10 };
    const strike = { mode: "strike", contactId: selector, timeout: 60 };
    ship.flight = { mode: "sequence", legs: [coast, strike, { ...strike }] };
    const binding = { selector, legIndex: 1, startedAt: 590, at: 591, contactId: target.id, observedAt: 588, deliveredAt: 589 };
    const progress = { index: 1, status: "running", startedAt: 590, targetBinding: binding };
    for (const changed of [{ targetBinding: null }, { targetBinding: { ...binding, selector: "other-selector" } },
      { targetBinding: { ...binding, startedAt: 580 } }, { targetBinding: { ...binding, legIndex: 2 } },
      { targetBinding: { ...binding, contactId: allyOnly.id } }, { index: 0 }]) {
      ship.flightProgress = { ...progress, ...changed };
      assert.deepEqual(warnings(), [], "an unbound, stale, future-leg or foreign binding is not evidence");
    }
    ship.flightProgress = progress;
    const before = structuredClone(o);
    assert.deepEqual(warnings(replaceWith(ship.flight)), [], "newly proposed flight cannot re-use the installed binding");
    const [bound] = warnings();
    assert.equal(warnings().length, 1, "the current binding does not apply to a later identical selector");
    assert.deepEqual([bound.contactId, bound.legIndex, bound.blocking], [target.id, 1, false]);
    assert.equal(bound.receivers.find(r => r.shipId === ship.id).sensors[0].status, "aperture-misses-estimate");
    const captain = P.captain({ time: o.time, own: ship, contacts: [other, target], public: { rules: o.rules } });
    const [local] = warnings({}, captain);
    assert.deepEqual(local.receivers.map(r => [r.shipId, r.contactId]), [[ship.id, target.id]]);
    assert.deepEqual(o, before, "private assessment changes neither the flight state nor original evidence epochs");
  }
});
test("short-window decisions lead with own damage/leg/capture deltas and relevance-ranked contacts without losing exact evidence", () => {
  const o = observation(), ship = o.own[0];
  ship.flight = { mode: "sequence", legs: [{ mode: "burn", heading: 0, power: 1, duration: 5 }, { mode: "coast", duration: 5 }] };
  ship.flightProgress = { index: 0, status: "running" };
  ship.inventory.push({ id: "capture", type: "capture", hp: 10,
    captureState: { flight: { mode: "capture", bodyId: "site" },
      extraction: { bodyId: "site", status: "excavating", excavation: 100, requiredExcavation: 3600, coupling: 0 } } });
  o.contacts = Array.from({ length: 1700 }, (_, i) => ({ id: `old-${i}`, ownerId: ship.id,
    kind: "bearing", layer: 0, bearing: .1, epoch: 0, measurementEpoch: 0, deliveredAt: 605 }));
  const target = { id: "prior-near", ownerId: ship.id, kind: "track", layer: 0, x: 50, y: 0, vx: 0, vy: 0,
    epoch: o.time, measurementEpoch: o.time, deliveredAt: o.time, observations: 3, positionSigma: 1 };
  o.contacts.push(target);
  const baseline = P.semanticSnapshot(P.commander(o));
  o.time += 5; o.turn++;
  ship.flightProgress = { index: 1, status: "complete", transitions: [{ time: o.time, mode: "coast" }] };
  ship.inventory[0].hp = 6;
  ship.inventory[2].captureState.extraction.excavation += 5;
  o.turnReport = { startTime: 600, endTime: 605, counts: { "combat-fire": 2 },
    hardwareLoss: [{ shipIdAtStart: ship.id, moduleId: "laser", before: 10, after: 6, hpLost: 4 }], ships: {} };
  o.rollout = { requestedDuration: 60, agreedDuration: 5, actualDuration: 5, interrupted: false, requests: { b: 777 },
    causes: [{ reason: "other-side-decision", message: "Other side reached a decision point.", privateDuration: 777 }] };
  o.contacts = o.contacts.filter(c => c.id !== target.id);
  o.contacts.push({ ...target, id: "far-enemy", x: 50000, epoch: o.time, measurementEpoch: o.time },
    { ...target, id: "new-near", epoch: o.time, measurementEpoch: o.time });
  const view = P.commander(o), before = JSON.stringify(o);
  const prompt = P.decisionBriefing(view, { baseline }), state = P.decisionSituation(view, { baseline });
  assert.equal(state.schema, "commander-decision/1");
  assert.equal(state.changes.damage.hpLost, 4);
  assert.equal(state.changes.flight.rows[0].after.status, "complete-coasting");
  assert.equal(state.changes.capture.rows[0].delta.excavation, 5);
  assert.equal(state.changes.contacts.newRelevant.rows[0].id, "new-near");
  assert.match(state.changes.contacts.interpretation, /Partial retained indexes/);
  assert.equal(state.contacts.rows[0].id.includes("new-near"), true);
  assert.equal(state.contacts.receiverHypotheses, 1702);
  assert.equal(state.contacts.freshNearOwn, 1);
  assert.equal(state.contacts.freshRangedAssociated, 2);
  assert.ok(state.contacts.stale >= 1700);
  assert.equal(state.window.actualDuration, 5);
  assert.equal(state.window.requestedDuration, 60);
  assert.equal(state.window.causes[0].reason, "other-side-decision");
  assert.equal(state.window.requests, undefined);
  assert.equal(state.window.causes[0].privateDuration, undefined);
  assert.equal(prompt.lifecycle, undefined, "Standing help is not repeated on each short decision.");
  assert.ok(!["idle-no-task", "no-order"].includes(state.ownHulls.rows[0][state.ownHulls.columns.indexOf("task")]),
    "Module extraction remains real work.");
  assert.equal(JSON.stringify(o), before);
  assert.ok(Buffer.byteLength(JSON.stringify(prompt)) < 12000);
  assert.equal(P.inspect(view, { kind: "contact", id: "old-1699", facet: "full" }).data[0].id, "old-1699");
  assert.equal(P.decisionSituation(view).changes.status, "unavailable");
  assert.equal(P.decisionSituation(view, { baseline: { ...baseline, schemaVersion: 1 } }).changes.status, "unavailable");
  assert.equal(P.decisionSituation(view, { baseline: { ...baseline, identity: { side: "b" } } }).changes.status, "unavailable");
  const summary = P.situationSummary(state);
  assert.equal(summary.changes.damage.hpLost, 4);
  assert.equal(summary.window.actualDuration, 5);
});
test("large-fleet compact decisions preserve terminal outcome, failures, attention and paging summaries", () => {
  const o = observation(), template = o.own[0];
  o.own = Array.from({ length: 96 }, (_, i) => ({ ...template, id: `a-${i}`, flight: { mode: "coast" },
    captain: { attention: "review", lastDecision: { status: "unresolved" } },
    flightProgress: { failure: { code: "GUIDANCE_TIMEOUT", message: "Goal tolerance unmet.", recovery: "Inspect residuals before a new plot." } },
    inventory: template.inventory.map(m => ({ ...m, id: `${m.id}-${i}` })) }));
  o.phase = "complete"; o.outcome = { winner: "a", reason: "capture-hardware-destroyed",
    message: "Opposing capture hardware is gone.", materielDestroyed: { a: 122, b: 13 } };
  const view = P.commander(o), compact = P.decisionSituation(view), prompt = P.decisionBriefing(view).state;
  assert.equal(Object.keys(compact)[0], "result");
  assert.equal(prompt.result.result, "won");
  assert.equal(prompt.notices.flightFailures.total, 96);
  assert.equal(prompt.notices.officerAttention.total, 96);
  assert.equal(prompt.orderStatus.rows.length + prompt.orderStatus.omitted, 96);
  assert.ok(Buffer.byteLength(JSON.stringify(prompt)) < 12000);
  const summary = P.situationSummary(compact);
  assert.equal(summary.result.result, "won");
  assert.equal(summary.notices.failedFlightCount, 96);
  assert.ok(Buffer.byteLength(JSON.stringify(summary)) < 4096);
  const hidden = { ...o, world: { opposingHp: 1 }, opponentRequest: 999, private: { targetDestroyed: true } };
  assert.deepEqual(P.decisionBriefing(P.commander(hidden)).state, prompt);
});
test("routine evidence is fresh and grouped, with one fresh eligible address per receiver and lossless named history pages", () => {
  const o = observation(); reports(o);
  const before = JSON.stringify(o), view = P.commander(o), page = P.inspect(view, { kind: "contact" });
  assert.equal(page.total, 1);
  const group = page.data[0];
  assert.equal(group.receiverHypotheses, 113);
  assert.deepEqual(group.hypothesisAges, { current: 12, aging: 31, stale: 70, unknown: 0 });
  assert.deepEqual(group.ageRangeSeconds, [0, 500]);
  assert.deepEqual(group.designationTargets, [["a-1", "address-0"]]);
  assert.equal(group.designationAddressCount, 113);
  assert.ok(Buffer.byteLength(JSON.stringify(page)) < 4096);
  const collect = args => {
    const result = [];
    while (args) { const p = P.inspect(view, args); result.push(...p.data); args = p.next; }
    return result;
  };
  assert.equal(collect(group.addresses).length, 113);
  const lineage = collect({ kind: "contact", id: "address-0", facet: "lineage" });
  assert.equal(lineage.length, 238);
  assert.deepEqual(lineage.filter(l => l.collection === "lineage").map(l => l.value), o.contacts[0].lineage);
  const exact = collect(group.details);
  assert.equal(exact.length, 113); assert.deepEqual(exact[0].lineage, o.contacts[0].lineage);
  assert.equal(P.inspect(view, page.history).data[0].id.includes("stale-near-site"), true);
  const state = P.situation(view), board = P.situationBoard(view);
  assert.equal(state.contactPicture.stale, 1);
  assert.equal(state.spatial.nearOwnCount, 12, "Historical CV projections are not current threats.");
  assert.equal(board.sites[0].enemyEvidenceCount, 1, "Site intelligence counts grouped fresh reports, not hulls.");
  assert.equal(P.inspect(view, { kind: "evidence", facet: "contacts" }).data.length, 1);
  assert.equal(JSON.stringify(o), before);
});
test("stale and newly relayed old reports cannot become current objective threats or routine captain targets", () => {
  const o = observation(); reports(o);
  o.contacts.forEach(c => { c.measurementEpoch = 0; c.epoch = 600; c.deliveredAt = 600; });
  const state = P.situation(P.commander(o));
  assert.equal(state.contacts.length, 0); assert.equal(state.spatial.nearOwnCount, 0);
  assert.equal(P.situationBoard(P.commander(o)).sites[0].enemyEvidenceCount, 0);
  const packet = { ...o, own: o.own[0], intelligence: {} }, receiver = P.captain(packet);
  assert.equal(P.inspect(receiver, { kind: "contact" }).data.length, 0);
  assert.equal(P.situation(receiver).contacts.length, 0);
  assert.equal(P.situation(receiver).contactHistory.stale, 114);
  assert.equal(P.inspect(receiver, { kind: "contact", id: "address-0", facet: "full" }).data[0].lineage.length, 201);
});
test("G31 concise contacts retain 14.75-second bearings as aging, without freshening relayed or stale evidence", () => {
  const o = observation();
  o.time = 120;
  o.contacts = [
    { id: "bearing", kind: "bearing", ownerId: "a-1", sourceId: "a-1", layer: 0,
      epoch: 105.25, measurementEpoch: 105.25, deliveredAt: 105.75, bearing: .4, bearingSigma: .004 },
    { id: "relayed-old", kind: "bearing", ownerId: "a-1", layer: 0,
      epoch: 120, measurementEpoch: -100, deliveredAt: 120, bearing: .7 },
  ];
  const before = JSON.stringify(o), view = P.commander(o), page = P.inspect(view, { kind: "contact" });
  assert.equal(page.total, 1);
  assert.equal(page.counts.current, 0);
  assert.equal(page.counts.aging, 1);
  assert.equal(page.counts.stale, 1);
  assert.equal(page.data[0].status, "aging");
  assert.equal(page.data[0].measurementEpoch, 105.25);
  assert.equal(page.data[0].evidenceAge, 14.75);
  assert.equal(page.data[0].wedge.range, null);
  assert.equal(page.data[0].designationTargets.length, 0);
  for (const summary of [P.decisionSituation(view).contacts, P.decisionBriefing(view).state.contacts,
    P.situationSummary(P.decisionSituation(view)).contacts]) {
    assert.equal(summary.rows[0].status, "aging");
    assert.equal(summary.rows[0].evidenceAge, 14.75);
    assert.equal(summary.rows[0].measurementEpoch, 105.25);
    assert.equal(summary.current, 0);
    assert.equal(summary.freshNearOwn, 0);
  }
  assert.equal(P.situation(view).contacts[0].status, "aging");
  assert.equal(P.inspect(view, { kind: "contact", id: "relayed-old", facet: "full" }).data[0].measurementEpoch, -100);
  assert.equal(JSON.stringify(o), before);
});
test("G31 contact groups is an alias for the existing grouped summary and unsupported facets name a corrective call", () => {
  const o = observation(); reports(o);
  const view = P.commander(o), summary = P.inspect(view, { kind: "contact", facet: "summary" });
  const groups = P.inspect(view, { kind: "contact", facet: "groups" });
  assert.deepEqual(groups.data, summary.data);
  assert.deepEqual(groups.counts, summary.counts);
  assert.deepEqual(groups.facetAlias, { requested: "groups", used: "summary" });
  assert.throws(() => P.inspect(view, { kind: "contact", facet: "resources" }), error => {
    assert.ok(error.issues[0].alternatives.includes("summary"));
    assert.match(error.issues[0].recovery, /inspect.*"kind":"contact".*"facet":"summary"/);
    return true;
  });
});
test("shield schedule compatibility spans the rollout, ignores steady's stored duty, and respects offset/linked schedules", () => {
  const o = observation(), ship = o.own[0];
  const warning = command => P.shieldFireWarnings(P.commander(o), command)[0];
  ship.systems.laser.schedule = { period: 2, duty: .5, phase: 0 };
  ship.systems.shield.schedule = { period: 2, duty: 0, phase: 0 };
  assert.equal(warning().compatibility, "persistent");
  assert.equal(warning().compatibleFraction, 0);
  ship.systems.shield.strategy = "cycle";
  ship.systems.shield.schedule = { period: 2, duty: .5, phase: 1 };
  assert.equal(warning(), undefined, "Opposite duty intervals have no overlap.");
  ship.systems.shield.schedule.phase = .5;
  assert.equal(warning().compatibility, "partial");
  assert.equal(warning().compatibleFraction, .5);
  assert.equal(warning({ duration: .25 }), undefined, "Only the requested rollout is evaluated.");
  ship.systems.shield.strategy = "sync-open";
  ship.systems.shield.syncSystem = "laser";
  assert.equal(C.shieldRaisedAt({ orders: ship.systems, modules: ship.inventory }, 601.5), true);
  assert.equal(warning(), undefined, "A laser-linked sync-open shield opens for every own pulse.");
  ship.inventory[0].mission = { ...ship.systems.laser, schedule: { period: 2, duty: .5, phase: 1 } };
  assert.equal(warning(), undefined, "Exact laser timing still emits through the linked opening.");
  ship.systems.laser.enabled = false;
  assert.equal(warning().compatibility, "persistent", "A disabled linked hull laser keeps the shield raised against exact-module fire.");
  ship.systems.laser.enabled = true;
  ship.inventory[0].mission = null;
  ship.systems.laser.schedule.duty = 0;
  assert.equal(warning(), undefined);
});
test("multiple shield banks use union obstruction, partial windows have evaluation units, and fixed off-arcs stay clear", () => {
  const o = observation(), ship = o.own[0];
  Object.assign(ship.systems.laser, { mode: "fixed", heading: 0, width: .2 });
  Object.assign(ship.systems.shield, { mode: "fixed", heading: Math.PI, width: .2 });
  assert.deepEqual(P.shieldFireWarnings(P.commander(o)), []);
  ship.systems.shield.heading = 0; ship.systems.shield.strategy = "cycle";
  ship.systems.shield.schedule = { period: 2, duty: .5, phase: 0 };
  assert.equal(P.shieldFireWarnings(P.commander(o))[0].compatibleFraction, .5);
  ship.inventory.push({ id: "shield-2", type: "shield", hp: 10,
    mission: { ...ship.systems.shield, schedule: { period: 2, duty: .5, phase: 1 } } });
  assert.equal(P.shieldFireWarnings(P.commander(o))[0].compatibleFraction, 0);
  ship.fireControl = { targets: [{ contactId: "local", evaluated: 4693, eligible: 0, pulsesEmitted: 0,
    withheld: { "own-active-shield": 4693 } }] };
  const target = P.fireControl(P.commander(o), ship).targets[0];
  assert.match(target.alerts[0], /4693 rejected evaluations; 0 emitted pulses/);
  assert.doesNotMatch(target.alerts[0], /shots/);
  const combat = P.situationBoard(P.commander(o)).combat;
  assert.equal(combat.ownShieldRejectedEvaluations, undefined);
  assert.equal(combat.fireStatus.pulsesEmitted, 0);
  assert.equal(combat.fireStatus.firing, 0);
  assert.deepEqual(combat.fireStatus.noEligibleTarget, ["a-1"]);
  assert.equal(combat.fireStatus.windowRejection, "own-active-shield");
  assert.equal(combat.hulls[0].ownShieldBlocking, true);
});

// Keep the pre-optimization algorithm independent of the production join/cache.
// Load it into the same projection module to compare complete public rows/order.
function referenceFleetPicture(view) {
  if (fleetPictures.has(view)) return fleetPictures.get(view);
  const parents = view.contacts.map((_, i) => i), identities = new Map();
  const clusters = view.contacts.map(c => [c]);
  const age = c => contactAge(view, c);
  const state = c => contactState(view, c);
  const find = i => {
    while (parents[i] !== i) { parents[i] = parents[parents[i]]; i = parents[i]; }
    return i;
  };
  const compatible = (a, b) => {
    if (a.kind !== b.kind || a.layer !== b.layer) return false;
    const scan = c => c.measurement?.scanId ?? c.scanId;
    if (scan(a) !== undefined && scan(a) === scan(b) && a.observationId !== undefined &&
        b.observationId !== undefined && a.observationId !== b.observationId) return false;
    if (a.kind === "bearing") return a.sourceId === b.sourceId;
    if (![a, b].every(c => [c.x, c.y, c.vx, c.vy, c.epoch, c.positionSigma, c.velocitySigma].every(finite)))
      return ["x", "y", "vx", "vy", "epoch"].every(k => a[k] === b[k]);
    const dt = c => view.time - c.epoch;
    const sigma = c => c.positionSigma + Math.abs(dt(c)) * c.velocitySigma;
    return Math.hypot(a.x + a.vx * dt(a) - b.x - b.vx * dt(b),
      a.y + a.vy * dt(a) - b.y - b.vy * dt(b)) <= 4 * (sigma(a) + sigma(b)) &&
      Math.hypot(a.vx - b.vx, a.vy - b.vy) <= 4 * (a.velocitySigma + b.velocitySigma);
  };
  const join = (i, j) => {
    const a = find(i), b = find(j);
    if (a === b) return;
    const liveA = clusters[a].filter(c => state(c) === "current");
    const liveB = clusters[b].filter(c => state(c) === "current");
    if (!liveA.every(x => liveB.every(y => compatible(x, y)))) return;
    parents[a] = b;
    for (const contact of clusters[a]) clusters[b].push(contact);
    clusters[a] = [];
  };
  view.contacts.forEach((c, i) => {
    const keys = [c.observationId, ...(c.evidenceIds || [])].filter(id => id !== undefined && id !== null)
      .map(id => JSON.stringify([c.kind, "observation", id]));
    for (const origin of [c.origin, ...(c.lineageOrigins || c.lineage || [])].filter(Boolean))
      keys.push(JSON.stringify([c.kind, "origin", origin.observerId, origin.trackId]));
    for (const key of keys) {
      for (const prior of identities.get(key) || []) join(i, prior);
      if (!identities.has(key)) identities.set(key, []);
      identities.get(key).push(i);
    }
  });
  const grouped = new Map();
  view.contacts.forEach((c, i) => {
    const key = find(i);
    if (!grouped.has(key)) grouped.set(key, []);
    grouped.get(key).push(c);
  });
  const own = new Map(view.own.map(s => [s.id, s]));
  const rows = [...grouped.values()].map(members => {
    members.sort((a, b) => (age(a) ?? Infinity) - (age(b) ?? Infinity) ||
      (a.positionSigma ?? Infinity) - (b.positionSigma ?? Infinity) || String(a.id).localeCompare(String(b.id)));
    const best = members[0], addresses = members.map(c => [c.ownerId ?? c.receiverId ?? null, c.id])
      .sort((a, b) => JSON.stringify(a).localeCompare(JSON.stringify(b)));
    const receivers = [...new Set(addresses.map(a => a[0]).filter(Boolean))];
    const eligible = members.filter(c => own.get(c.ownerId)?.alive !== false && own.has(c.ownerId) &&
      c.weaponEvidence?.designationEligible === true).map(c => [c.ownerId, c.id]);
    const freshEligible = members.filter(c => state(c) === "current" && own.get(c.ownerId)?.alive !== false &&
      own.has(c.ownerId) && c.weaponEvidence?.designationEligible === true);
    const freshByReceiver = new Map();
    for (const c of freshEligible) if (!freshByReceiver.has(c.ownerId)) freshByReceiver.set(c.ownerId, [c.ownerId, c.id]);
    const hypothesisAges = { current: 0, aging: 0, stale: 0, unknown: 0 };
    for (const c of members) hypothesisAges[state(c)]++;
    const ages = members.map(age).filter(finite);
    const recent = members.filter(c => state(c) === "current" && [c.x, c.y, c.vx, c.vy, c.epoch].every(finite));
    const project = c => [c.x + c.vx * (view.time - c.epoch), c.y + c.vy * (view.time - c.epoch)];
    const [x, y] = recent.length ? project(recent[0]) : [];
    const spread = recent.length ? Math.max(...recent.map(c => {
      const [cx, cy] = project(c); return Math.hypot(cx - x, cy - y);
    })) : null;
    return { id: `fleet:${JSON.stringify(addresses[0])}`, representative: best, members, receivers, estimateSpreadKm: spread,
      weaponEvidence: receiverWeaponEvidence(view, members),
      designationTargets: [...freshByReceiver.values()], designationAddressCount: eligible.length, hypothesisAges,
      ageRangeSeconds: ages.length ? [Math.min(...ages), Math.max(...ages)] : null,
      status: state(best), evidenceAge: age(best),
      receiverHypotheses: members.length, association: members.length > 1 ? "shared-delivered-evidence" : "single-receiver-report" };
  });
  const distance = c => {
    if (c.kind === "bearing" || ![c.x, c.y, c.vx, c.vy, c.epoch].every(finite)) return Infinity;
    const dt = view.time - c.epoch, x = c.x + c.vx * dt, y = c.y + c.vy * dt;
    const sites = view.bodies.filter(b => view.publicRelicSites.some(s => s.bodyId === b.id));
    return Math.min(Infinity, ...[...view.own.filter(s => s.alive !== false), ...sites]
      .filter(o => o.layer === c.layer && finite(o.x) && finite(o.y)).map(o => Math.hypot(o.x - x, o.y - y)));
  };
  const rank = { current: 0, aging: 1, unknown: 2, stale: 3 };
  rows.sort((a, b) => rank[a.status] - rank[b.status] ||
    Number(b.representative.kind === "track") - Number(a.representative.kind === "track") ||
    Math.floor((a.evidenceAge ?? Infinity) / 5) - Math.floor((b.evidenceAge ?? Infinity) / 5) ||
    distance(a.representative) - distance(b.representative) ||
    (a.representative.positionSigma ?? Infinity) - (b.representative.positionSigma ?? Infinity) || a.id.localeCompare(b.id));
  const counts = { receiverHypotheses: view.contacts.length, fleetReports: rows.length, current: 0, aging: 0, stale: 0, unknown: 0 };
  for (const row of rows) counts[row.status]++;
  const result = { rows, counts };
  fleetPictures.set(view, result);
  return result;
}
function referenceProjection() {
  const fs = require("node:fs"), Module = require("node:module"), filename = require.resolve("../play-state-core.js");
  const source = fs.readFileSync(filename, "utf8");
  const legacy = source.replace(/  function fleetPicture\(view\) \{[\s\S]*?(?=  function fleetContactRow\()/,
    referenceFleetPicture.toString().replace("referenceFleetPicture", "fleetPicture") + "\n")
    .replace(/    const fleetTargets = new Map\(\);\n/, "")
    .replace(/        if \(!fleetTargets.has\(id\)\) \{[\s\S]*?        return fleetTargets.get\(id\).get\(c.ownerId\)\?\.has\(c.id\);/,
      `        return fleetPicture(view).rows.find(g => g.id === id)?.members.some(m =>
          m.ownerId === c.ownerId && m.id === c.id);`)
    .replace(/    let retainedBytes = bytes\(current\);[\s\S]*?(?=    current.omitted =)/,
      `    for (const key of ["contacts", "evidence", "events", "ships", "survey"]) {
      while (bytes(current) > 250000 && current[key].length) current[key].pop();
    }\n`);
  assert.notEqual(legacy, source);
  assert.ok(!legacy.includes("const fleetTargets = new Map()"));
  assert.ok(!legacy.includes("retainedBytes"));
  const loaded = new Module(filename, module);
  loaded.filename = filename; loaded.paths = module.paths;
  loaded._compile(legacy, filename);
  return loaded.exports;
}
function crowdedObservation() {
  const o = observation();
  o.own = Array.from({ length: 4 }, (_, i) => ({ ...o.own[0], id: `a-${i + 1}`,
    alive: i !== 3, x: i * 100, inventory: o.own[0].inventory.map(m => ({ ...m, id: `${m.id}-${i}` })) }));
  const origin = { observerId: "source", trackId: "old-support" };
  const base = { kind: "track", layer: 0, x: 0, y: 0, vx: 0, vy: 0, epoch: 600,
    measurementEpoch: 600, positionSigma: 1, velocitySigma: .1, deliveredAt: 600, ownerId: "a-1", observations: 3, origin,
    evidenceIds: ["support", "support"], lineageOrigins: [origin, origin],
    weaponEvidence: { designationEligible: true } };
  o.contacts = [0, 7, 14].map((x, i) => ({ ...base, id: `chain-${i}`, x, observationId: `chain-${i}`,
    origin: { observerId: "source", trackId: `chain-${i}` } }));
  o.contacts.push(...Array.from({ length: 864 }, (_, i) => ({ ...base, id: `copy-${i}`,
    origin: { observerId: `source-${i % 4}`, trackId: `copy-${i}` },
    ownerId: `a-${i % 4 + 1}`, observationId: `observation-${i % 13}`, x: i % 3 * 10000,
    measurementEpoch: i % 10 < 6 ? 600 - i % 5 : i % 10 < 8 ? 500 : 100,
    ...(i % 18 === 0 ? { kind: "bearing", sourceId: `source-${i % 4}`, bearing: .1, bearingSigma: .01 } : {}),
    ...(i % 19 === 0 ? { layer: 1 } : {}),
    ...(i % 23 === 0 ? { scanId: "one-scan", x: 0 } : {}),
    ...(i % 29 === 0 ? { vx: 10 } : {}),
    ...(i % 31 === 0 ? { measurementEpoch: undefined, epoch: undefined } : {}),
    ...(i % 37 === 0 ? { positionSigma: undefined } : {}),
  })));
  return o;
}
test("crowded shared-lineage pictures preserve complete-link partitions, exact public rows and counts within 2 seconds", t => {
  const o = crowdedObservation(), before = JSON.stringify(o), start = performance.now(), view = P.commander(o);
  const actual = { contacts: P.fleetContacts(view), situation: P.situation(view),
    briefing: P.briefing(view), evidence: P.inspect(view, { kind: "evidence", facet: "contacts" }) };
  const projectionMs = performance.now() - start;
  assert.ok(projectionMs < 2000, `At least 800 delivered copies must remain usable in a prompt: ${projectionMs} ms.`);
  assert.equal(view.contacts.length, 867);
  t.diagnostic(JSON.stringify({ contacts: view.contacts.length, projectionMs, scope: "new projections; legacy comparison outside timed guard" }));
  const legacy = referenceProjection(), oldView = legacy.commander(o);
  assert.equal(JSON.stringify(actual.contacts), JSON.stringify(legacy.fleetContacts(oldView)));
  assert.equal(JSON.stringify(actual.situation), JSON.stringify(legacy.situation(oldView)));
  assert.equal(JSON.stringify(actual.briefing), JSON.stringify(legacy.briefing(oldView)));
  assert.equal(JSON.stringify(actual.evidence), JSON.stringify(legacy.inspect(oldView, { kind: "evidence", facet: "contacts" })));
  const first = actual.contacts.find(g => g.members.some(c => c.id === "chain-0"));
  assert.ok(first.members.some(c => c.id === "chain-1"));
  assert.ok(!first.members.some(c => c.id === "chain-2"), "Complete-link must reject a transitive geometric bridge.");
  assert.equal(JSON.stringify(o), before);
});
test("root compaction preserves prior encounter order as interleaved identities merge and refuse", () => {
  const legacy = referenceProjection(), source = crowdedObservation();
  for (let shift = 0; shift < 12; shift++) {
    const o = { ...source, contacts: [...source.contacts.slice(shift, 95), ...source.contacts.slice(0, shift)].reverse() };
    const view = P.commander(o), oldView = legacy.commander(o);
    assert.equal(JSON.stringify(P.fleetContacts(view)), JSON.stringify(legacy.fleetContacts(oldView)));
    assert.equal(JSON.stringify(P.situation(view)), JSON.stringify(legacy.situation(oldView)));
  }
});
test("fleet-designation warnings keep exact receiver addresses while reusing the immutable picture", () => {
  const o = crowdedObservation(), legacy = referenceProjection();
  o.contacts = o.contacts.slice(0, 100);
  for (const ship of o.own) {
    const track = o.contacts.find(c => c.ownerId === ship.id && c.kind === "track" && c.layer === ship.layer && c.measurementEpoch === 500);
    assert.ok(track);
    ship.systems = { ...ship.systems, laser: { ...ship.systems.laser,
      enabled: true, mode: "track", targetIds: [`fleet:${JSON.stringify([track.origin.observerId, track.origin.trackId])}`],
      firePolicy: "eliminate" } };
  }
  const view = P.commander(o), oldView = legacy.commander(o);
  assert.equal(JSON.stringify(P.situation(view)), JSON.stringify(legacy.situation(oldView)));
  assert.equal(JSON.stringify(P.briefing(view)), JSON.stringify(legacy.briefing(oldView)));
  for (const ship of view.own) {
    const actual = P.fireControl(view, ship), expected = legacy.fireControl(oldView, ship);
    assert.ok(actual.warnings.some(w => w.code === "STALE_FIRE_EVIDENCE" && w.shipId === ship.id));
    assert.equal(JSON.stringify(actual), JSON.stringify(expected));
  }
});
test("semantic byte accounting preserves legacy suffix clipping across collections, Unicode and escaped IDs", () => {
  const legacy = referenceProjection();
  for (const padding of [0, 130000]) {
    const o = observation(), label = '航"\\\n'.repeat(200);
    o.contacts = Array.from({ length: 128 }, (_, i) => ({ id: `${i}:${label}`, ownerId: "a-1",
      kind: "track", layer: 0, epoch: 600, x: i, y: 0, vx: 0, vy: 0 }));
    o.own[0].flight = { mode: "coast", note: "é".repeat(padding) };
    o.own[0].receivedIntel = { messages: Array.from({ length: 128 }, (_, i) => ({ id: `${i}:${label}`, text: "own delivered message" })) };
    const view = P.commander(o);
    const result = P.semanticSnapshot(view);
    assert.ok(result.omitted.contacts > 0);
    assert.ok(result.omitted.evidence > 0);
    assert.equal(JSON.stringify(result), JSON.stringify(legacy.semanticSnapshot(legacy.commander(o))));
  }
});
test("background save pending is not blocking, but a failed transition is", () => {
  const o = { ...observation(), saved: false };
  const warnings = () => {
    const { mustSee, exceptions } = P.decisionTurnBrief(P.commander(o)).decisionBrief;
    return [mustSee, ...exceptions].filter(Boolean);
  };
  assert.ok(!warnings().some(warning => warning.blocking || warning.code === "SAVE_PENDING"));
  assert.equal(P.commander(o).source.saved, false);
  o.transitionFailure = { code: "TRANSITION_FAILED", message: "Save failed.", recovery: "Wait for operator recovery." };
  assert.deepEqual(warnings().find(warning => warning.blocking), {
    ...o.transitionFailure, blocking: true, inspect: { tool: "inspect", kind: "events", facet: "report" },
  });
});
test("captain attention clears when the result is superseded, but inspection retains it", () => {
  const o = observation(), ship = o.own[0];
  const result = { time: 580, turn: 19, commandRevision: 4, error: { code: "CAPTAIN_RESPONSE" } };
  ship.captain = { commandRevision: 4, lastDecision: result, attention: "review", decisions: [result] };
  o.turnReport = { startTime: 540, endTime: 600, captainAttention: {
    [ship.id]: { lastAt: result.time, commandRevision: 4, error: result.error.code },
  } };
  const view = () => P.commander(o);
  const check = (status, active) => {
    assert.equal(!!P.decisionSituation(view()).notices.officerAttention?.total, active);
    assert.equal(!!P.situation(view()).attention.totals.officer, active);
    assert.equal(!!P.mission(view(), ship).officerAttention, active);
    const { data } = P.inspect(view(), { kind: "officers", id: ship.id, facet: "summary" });
    assert.equal(!!data.failure, active);
    assert.equal(data.last.status, status);
    assert.equal(data.recent[0].status, status);
  };
  for (const status of ["unresolved", "fallback", "partial"]) {
    result.status = status;
    if (status !== "unresolved") delete result.error;
    check(status, true); // SYSTEM publishes turn 20 after executing turn 19.
    ship.captain.commandRevision++;
    check(status, false);
    ship.captain.commandRevision--;
  }
  delete o.turnReport.captainAttention;
  o.turn++;
  o.time = 660;
  o.turnReport = { from: 600, to: 660 };
  check("partial", false);
  delete result.turn;
  check("partial", false);
  result.time = 610;
  check("partial", true);
  result.turn = o.turn;
  check("partial", true);
  delete result.commandRevision;
  ship.captain.fleetDirective = { issuedAt: 620 };
  check("partial", false);
});
test("a loaded hull estimates powered radial escape, with ballistic fallback only without acceleration", () => {
  const o = observation(), ship = o.own[0];
  o.rules = { ...o.rules, outerRadius: 4000000, maxSpeed: 600 };
  o.objectives = { target: 2, total: 3, score: { a: 0, b: 0 } };
  o.timeLimit = 86400;
  Object.assign(ship, { cargoCount: 1, x: 400000, vx: 27, vy: 0, acceleration: .66 });
  const view = () => P.commander(o);
  const escape = () => P.captureTimelines(view(), ship)[0].escape;
  const accelerateFor = (600 - 27) / .66;
  const powered = accelerateFor + (3600000 - (27 * accelerateFor + .33 * accelerateFor ** 2)) / 600;
  assert.ok(Math.abs(escape() - powered) < 1e-8);
  const clock = P.decisionTurnBrief(view()).decisionBrief.objectiveClock;
  assert.ok(clock.line.includes(`own earliest extraction estimate t=${Math.round((o.time + powered) * 100) / 100}`));
  Object.assign(ship, { x: 3999900, vx: undefined });
  assert.ok(Math.abs(escape() - Math.sqrt(200 / .66)) < 1e-8, "Short escapes can end before reaching the cap.");
  ship.vx = 601;
  assert.equal(escape(), 100 / 600);
  Object.assign(ship, { vx: 27, acceleration: 0 });
  assert.equal(escape(), 100 / 27);
});
test("G14 regression: captain failures earlier in the turn stay must-see with code, size and recovery", () => {
  const o = observation(), ship = o.own[0];
  ship.captain = { revision: 2, program: { orders: "Hold.", reviewSeconds: 5, responses: [], fallback: "continue",
    authority: { flightModes: [], systems: ["laser"], moduleMissions: false },
    watch: { options: [{ id: "a", label: "Enable", chooseWhen: "Fire authorized.", change: { systems: { laser: { enabled: true } } } },
      { id: "b", label: "Disable", chooseWhen: "Fire not authorized.", change: { systems: { laser: { enabled: false } } } }],
      wakeWhen: [{ id: "w", condition: { type: "incoming-beams" } }] } },
  lastDecision: { time: 600, status: "decided", decision: { kind: "continue" } } };
  o.turnReport = { startTime: 0, endTime: 600, counts: { "captain-attention": 110 },
    notices: Array.from({ length: 100 }, (_, i) => ({ time: 500 + i, type: "captain-decision", shipId: "a-1" })),
    captainAttention: { "a-1": { count: 110, firstAt: 5, lastAt: 595, status: "fallback", error: "CAPTAIN_INPUT_LIMIT",
      inputBytes: 98368, limitBytes: 24575 } } };
  const view = P.commander(o), compact = P.decisionSituation(view);
  const row = compact.notices.officerAttention.rows[0];
  assert.equal(compact.notices.officerAttention.total, 1);
  assert.deepEqual([row.shipId, row.error, row.count, row.inputBytes, row.limitBytes], ["a-1", "CAPTAIN_INPUT_LIMIT", 110, 98368, 24575]);
  assert.match(row.recovery, /prepared responses/);
  const summary = P.situationSummary(compact);
  assert.deepEqual(summary.notices.officerAttention, [{ shipId: "a-1", error: "CAPTAIN_INPUT_LIMIT", status: "fallback", count: 110 }]);
  const status = compact.ownHulls;
  assert.equal(status.rows[0][status.columns.indexOf("captain")], "Contact watch (MD-1 + Luna); watch 2opt 1wake /5s");
  assert.equal(compact.orderStatus, undefined);
  const officers = P.inspect(view, { kind: "officers", id: "a-1", facet: "summary" });
  assert.match(officers.data.policy, /Contact watch \(MD-1 \+ Luna\); watch 2 options, 1 wake; Decision1 reviews on material changes, then every 5s/);
  assert.match(officers.data.policy, /while an ongoing trigger remains live and an option or wake is eligible/);
  assert.doesNotMatch(JSON.stringify(officers), /continue\/wake-captain always offered/);
});
test("G14 regression: hulls near fresh contacts without a captain watch get a compact delegation hint", () => {
  const o = observation(), ship = o.own[0];
  const view = P.commander(o), base = P.decisionSituation(view);
  assert.equal(base.contacts.nearUnwatched, undefined, "No hint without nearby fresh contacts.");
  o.contacts = [{ id: "c-near", kind: "ship", layer: ship.layer, x: ship.x + 50, y: ship.y, vx: 0, vy: 0, epoch: o.time,
    status: "current", positionSigma: 5 }];
  const near = P.decisionSituation(P.commander(o)).contacts.nearUnwatched;
  assert.ok(near?.shipIds.includes(ship.id), JSON.stringify(P.decisionSituation(P.commander(o)).contacts));
  assert.match(near.hint, /set_captain_orders/);
  ship.captain = { revision: 1, program: { orders: "Hold.", reviewSeconds: 5, responses: [], fallback: "continue",
    authority: { flightModes: [], systems: [] }, watch: { options: [], wakeWhen: [] } } };
  assert.equal(P.decisionSituation(P.commander(o)).contacts.nearUnwatched?.shipIds.includes(ship.id), undefined,
    "a watch with built-in choices is active even with zero authored options");
  ship.captain.program.watch.wakeWhen = [{ id: "beams", condition: { type: "incoming-beams" } }];
  assert.equal((P.decisionSituation(P.commander(o)).contacts.nearUnwatched?.shipIds || []).includes(ship.id), false);
});
test("explicit laser lists that exclude a fresh closing payload raise a must-see warning, never a silent retarget", () => {
  const o = observation(), ship = o.own[0];
  o.rules.version = 21;
  ship.systems.laser = { ...ship.systems.laser, enabled: true, mode: "track", targetId: "listed", targetIds: ["listed"] };
  const payload = { id: "pay", ownerId: ship.id, kind: "track", layer: 0, x: 400, y: 0, vx: -10, vy: 0,
    epoch: 598, measurementEpoch: 598, deliveredAt: 599, observations: 6,
    positionSigma: 1, velocitySigma: .1, bands: { warhead: { state: "present", confidence: .9, snr: 8, epoch: 598 } } };
  o.contacts = [payload];
  const before = JSON.stringify(o), brief = P.decisionBriefing(P.commander(o)).decisionBrief, warning = brief.mustSee;
  assert.equal(JSON.stringify(o), before, "projection does not mutate orders");
  assert.equal(warning.code, "LASER_TARGETS_EXCLUDE_URGENT_THREAT"); assert.equal(warning.blocking, false);
  assert.deepEqual(warning.rows[0], { shipId: "a-1", contactId: "pay", tcaSeconds: 38, missKm: 0, rangeKm: 380,
    evidenceAgeSeconds: 2, positionSigmaKm: 1 });
  assert.deepEqual(warning.correctiveCall.arguments.patch.systems.laser.targetIds, ["listed", "pay"]);
  assert.match(warning.options, /urgentThreatFallback:true/);
  assert.deepEqual(P.decisionBriefing(P.commander({ ...o, world: { ships: [{ id: "b-9", x: 1, y: 0 }] } })).decisionBrief, brief, "hidden truth is ignored");
  for (const [change, why] of [[c => delete c.bands, "no payload band"], [c => c.vx = 10, "opening"],
    [c => c.deliveredAt = 601, "not yet delivered"], [c => c.ownerId = "a-elsewhere", "another receiver"]]) {
    o.contacts = [structuredClone(payload)]; change(o.contacts[0]);
    assert.notEqual(P.decisionBriefing(P.commander(o)).decisionBrief.mustSee?.code, "LASER_TARGETS_EXCLUDE_URGENT_THREAT", why);
  }
  o.contacts = [payload];
  const O = require("../captain-orders.js");
  for (const fallback of [false, true]) {
    ship.captain = { program: O.compile({ preset: "payload-defense", params: { urgentThreatFallback: fallback } }, ship) };
    const card = P.inspect(P.commander(o), { kind: "officers", id: "a-1", facet: "policy" }).data;
    assert.equal(card.mustSee?.code, fallback ? "URGENT_THREAT_FALLBACK_ARMED" : undefined);
    assert.equal(P.decisionBriefing(P.commander(o)).decisionBrief.mustSee?.code, "POSSIBLE_INCOMING_PAYLOAD");
  }
  delete ship.captain;
  ship.systems.laser.targetIds = ["listed", "pay"];
  assert.equal(P.decisionBriefing(P.commander(o)).decisionBrief.mustSee.code, "POSSIBLE_INCOMING_PAYLOAD",
    "Listing a target or enabling a laser fallback does not certify blast survival");
});
test("G10 delivered drive/shield and weak warhead flag conditional own exposure before the late warhead identification", () => {
  const o = observation(); o.time = 540; o.turn = 9; o.rules.version = 21;
  const prototype = o.own[0];
  o.own = [
    ["a-2", -1491493.3885654476, 2226765.95911396, -25.571186753285588, -16.759288312143347],
    ["a-3", -1491418.7067034605, 2226635.5867903535, -28.6267981741879, -14.247401078517564],
    ["a-5", -1491599.0789098463, 2226948.2858517095, -24.966288763751233, -17.79565276441337],
  ].map(([id, x, y, vx, vy]) => ({ ...structuredClone(prototype), id, x, y, vx, vy }));
  o.own.push({ ...structuredClone(o.own[0]), id: "a-4", alive: false });
  const c = { id: "contact-a-2-46", ownerId: "a-2", sourceId: "a-5", kind: "track", layer: 0,
    x: -1492220.0089844766, y: 2227947.670002692, vx: -6.183924036351932, vy: -48.82511323706383,
    epoch: 540, stateEpoch: 540, measurementEpoch: 539.2459843148906, deliveredAt: 539.65,
    positionSigma: .9656866175435401, velocitySigma: .3980785362709545, covariance: [[.6816852561542276, .40657522392642814, .20987554236453596, .11275616063339489],
      [.40657522392642814, .27361792010080654, .11228485638646207, .09737988409442394],
      [.20987554236453596, .11228485638646207, .12787745846965876, .0495291977475729],
      [.11275616063339489, .09737988409442394, .0495291977475729, .0782698355770663]],
    bands: { drive: { state: "present", confidence: 1, snr: 49.2, epoch: 539.25 },
      shield: { state: "present", confidence: 1, snr: 13, epoch: 539.25 },
      warhead: { state: "weak", confidence: .0853, snr: 1.63, epoch: 539.25 } } };
  o.contacts = [c]; o.truth = { targetName: "Veil Two", arming: "immediate", casualtyAt: 569.05 };
  const before = JSON.stringify(o), view = P.commander(o), risks = P.payloadHypotheses(view);
  assert.equal(risks.length, 1); assert.equal(risks[0].status, "possible-incoming-payload");
  assert.deepEqual(risks[0].exposed.map(h => h.shipId), ["a-5", "a-2", "a-3"]);
  const beta = risks[0].exposed.find(h => h.shipId === "a-2");
  assert.equal(beta.tcaSeconds, 37); assert.equal(beta.closestApproachKm, 10.4);
  assert.equal(beta.closingKmS, 37.5); assert.equal(beta.sigmaAtCPAKm, 15.5);
  assert.equal(beta.timingSigmaSeconds, .4);
  assert.match(risks[0].assumption, /unknown manoeuvres.*not bounded/);
  assert.match(risks[0].assumption, /Drive bands do not measure acceleration/);
  const command = { duration: 60, continue: ["a-2", "a-3", "a-5"] };
  const review = P.decisionReview(view, command, [], { valid: true });
  const result = P.validationSummary({ valid: true, issues: [], review, draftId: "d", snapshotId: P.snapshot(view) });
  assert.equal(result.blockers, 0); assert.equal(result.valid, true); assert.equal(result.commitOccurred, false);
  assert.equal(result.sealReview.commandValidity, "valid-command-not-safe");
  assert.equal(result.sealReview.commitment, "not-sealed"); assert.equal(result.sealReview.coverage.unaddressed, 0);
  assert.equal(result.sealReview.payloadHypotheses.closest.evidenceAgeSeconds, .8);
  assert.ok(result.byCode.some(w => w.code === "POSSIBLE_INCOMING_PAYLOAD" && w.count === 3));
  assert.ok(Buffer.byteLength(JSON.stringify(result)) < 4096);
  const situation = P.decisionSituation(view, { decisionLifecycle: { decisionStarted: true }, draft: { input: { command }, valid: true, snapshotId: P.snapshot(view) } });
  const flags = [situation.decisionBrief.mustSee, ...(situation.decisionBrief.alsoMustSee || [])];
  assert.match(flags.find(w => w?.code === "POSSIBLE_INCOMING_PAYLOAD").message, /sigma [\d.]+km at pass; measurement age 0\.8s/);
  assert.ok(Buffer.byteLength(JSON.stringify(P.situationSummary(situation))) < 4096);
  const page = P.inspect(view, { kind: "contact", id: c.id, shipId: "a-2", facet: "payload-risk" });
  assert.equal(page.total, 3); assert.deepEqual(page.data.map(r => r.exposed.shipId), ["a-5", "a-2", "a-3"]);
  assert.equal(JSON.stringify([page, result]).includes("Veil Two"), false);
  assert.equal(JSON.stringify([page, result]).includes("569.05"), false);
  assert.equal(JSON.stringify(o), before);
  assert.deepEqual(P.payloadHypotheses(P.commander({ ...o, truth: null })), risks);
  for (const change of [c => c.measurementEpoch = 509, c => c.measurementEpoch = 541,
    c => c.stateEpoch = 541, c => c.deliveredAt = 541, c => c.ownerId = "foreign",
    c => { for (const b of Object.values(c.bands)) b.epoch = 509; }, c => c.vy = 50]) {
    const copy = structuredClone(o); change(copy.contacts[0]); assert.equal(P.payloadHypotheses(P.commander(copy)).length, 0);
  }
  const noSigma = structuredClone(o); delete noSigma.contacts[0].covariance; delete noSigma.contacts[0].velocitySigma;
  assert.equal(P.payloadHypotheses(P.commander(noSigma))[0].exposed[0].sigmaAtCPAKm, null);
  const bearing = structuredClone(o); Object.assign(bearing.contacts[0], { kind: "bearing", bearing: 1, x: null, y: null });
  const unknown = P.payloadHypotheses(P.commander(bearing))[0];
  assert.equal(unknown.status, "payload-like-unranged"); assert.deepEqual(unknown.exposed, []);
  assert.match(unknown.exposure, /unknown/);
});
test("payload exposure pages retain every exceptional hull and the compact validation retains conditional objective risk", () => {
  const o = observation(); o.rules.version = 21;
  const first = o.own[0];
  o.own = Array.from({ length: 80 }, (_, i) => ({ ...structuredClone(first), id: `a-${i}`, x: i % 10, y: i % 4, vx: 0, vy: 0,
    inventory: [{ id: `drive-${i}`, type: "drive", hp: 10 }] }));
  o.contacts = [{ id: "incoming", ownerId: "a-0", kind: "track", layer: 0, x: 400, y: 0, vx: -10, vy: 0,
    measurementEpoch: 600, epoch: 600, deliveredAt: 600, positionSigma: 1, velocitySigma: .1,
    bands: { warhead: { state: "present", confidence: .8, epoch: 600 } } }];
  o.scenario = { id: "skirmish-v2", bodyId: "site", defenderSide: "a", timeLimit: 650, excavationDone: 3300 };
  const view = P.commander(o), seen = [];
  let args = { kind: "contact", id: "incoming", facet: "payload-risk" };
  do {
    const page = P.inspect(view, args); seen.push(...page.data.map(r => r.exposed.shipId));
    assert.ok(Buffer.byteLength(JSON.stringify(page)) < 16384); args = page.next;
  } while (args);
  assert.equal(new Set(seen).size, 80);
  const command = { duration: 60, continue: o.own.map(s => s.id) }, review = P.decisionReview(view, command, [], { valid: true });
  const summary = P.validationSummary({ valid: true, issues: [], review, draftId: "d", snapshotId: P.snapshot(view) });
  assert.equal(summary.sealReview.objective.level, "impossible");
  assert.match(review.sealReview.objective.conditional, /uninterrupted capture/);
  assert.equal(summary.sealReview.payloadHypotheses.exposedHulls, 80);
  assert.equal(summary.sealReview.payloadHypotheses.omittedExposureRows, 79);
  assert.ok(summary.omitted.warningRows > 0); assert.ok(Buffer.byteLength(JSON.stringify(summary)) < 4096);
  assert.equal(P.decisionSituation(P.commander({ ...o, submitted: true })).decisionBrief.sealReview.commitment, "sealed");
  assert.throws(() => P.inspect(view, { kind: "contact", id: "incoming", shipId: "foreign", facet: "payload-risk" }), e => e.code === "INVALID_COMMAND");
});
test("seal review counts ordered post-reconfiguration hardware once after a partial return transfer", () => {
  const o = observation();
  o.own[0].inventory = [{ id: "drive", type: "drive", hp: 10 }, { id: "sensor", type: "sensor", hp: 10 },
    { id: "capture", type: "capture", hp: 10 }];
  const command = { continue: ["a-1", "child"], reconfigure: [
    { kind: "separate", shipId: "a-1", childId: "child", moduleIds: ["sensor", "capture"] },
    { kind: "dock", shipId: "child", targetId: "a-1", moduleIds: ["sensor"] },
  ] };
  const review = P.decisionReview(P.commander(o), command, [], { valid: true });
  assert.equal(review.coverage.total, 2);
  assert.deepEqual(review.sealReview.coverage, { total: 2, addressed: 2, unaddressed: 0 });
});
test("plan hazards are compact and bounded: surface, contact approach, friendly beam and own blast geometry", () => {
  const o = observation(), ship = o.own[0];
  o.own.push({ ...structuredClone(ship), id: "a-2", x: 5, y: 0,
    inventory: [{ id: "a-2:drive", type: "drive", hp: 10 }, { id: "a-2:warhead", type: "warhead", hp: 10 }] });
  o.contacts = [{ id: "t", ownerId: "a-1", kind: "track", layer: 0, x: 300, y: 10, vx: -5, vy: 0, epoch: 600, measurementEpoch: 600,
    deliveredAt: 600, observations: 4 }, { id: "t", ownerId: "a-2", kind: "track", layer: 0, x: 300, y: 10, vx: -5, vy: 0,
    epoch: 600, measurementEpoch: 600, deliveredAt: 600, observations: 4 }];
  const command = { duration: 120, groups: [{ shipIds: ["a-2"], flight: { mode: "strike", contactId: "t" } }] };
  const full = { valid: true, warnings: [
    ...Array.from({ length: 6 }, (_, i) => ({ code: "FRIENDLY_BEAM_OBSTRUCTION", shipId: "a-1", blockerId: `b${i}`, lane: "clears", clearAt: 610 + i })),
    { code: "CAPTAIN_EVASION_SURFACE_RISK", shipId: "a-1", bodyId: "site" }] };
  const hazards = P.planHazards(P.commander(o), command, full);
  assert.equal(hazards.friendlyBeam.length, 4); assert.equal(hazards.omitted, 2);
  assert.deepEqual(hazards.surface, [{ shipId: "a-1", code: "CAPTAIN_EVASION_SURFACE_RISK", bodyId: "site" }]);
  assert.deepEqual(hazards.contacts.map(r => [r.shipId, r.contactId, r.cpaKm]), [["a-2", "t", 10], ["a-1", "t", 10]]);
  assert.ok(hazards.blast.some(r => r.where === "now" && r.friendId === "a-1"));
  assert.ok(hazards.blast.some(r => r.where === "target" && r.friendId === "a-1" && r.distanceKm === 10));
  assert.equal(hazards.blastRadiusKm, 12);
  assert.ok(Buffer.byteLength(JSON.stringify(hazards)) < 2048);
  const summary = P.validationSummary({ ...full, hazards });
  assert.deepEqual(summary.hazards, hazards);
  assert.equal(P.planHazards(P.commander({ ...o, contacts: [] }), {}, { valid: true }), null);
});
