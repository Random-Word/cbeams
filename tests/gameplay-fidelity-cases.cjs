"use strict";

// These are prepared physical inputs, not played matches. No server, provider,
// worker, shortened capture clock, or replacement physics is used.
const clone = value => JSON.parse(JSON.stringify(value));
const FIXTURE_VERSION = 3;
const CONFIG = Object.freeze({
  version: 3, profile: "ordinary-default", seeds: [1573, 73129], placementSeed: 12,
  lightSpeed: 299792.458, motionStep: .05, motionHorizon: 3, motionWidth: .1, motionGuardSteps: 2,
  exposureReadout: 30, emissionAt: 1, distance: 10000,
  units: { distance: "km", time: "s", angle: "rad", acceleration: "km/s²",
    power: "runtime signature/km² (illustrative, not watts)", snr: "dimensionless" },
});
const CASES = Object.freeze([
  { id: "motion-aperture-safe", family: "motion", critical: false, velocityY: 5 },
  { id: "motion-aperture-exit", family: "motion", critical: true, velocityY: 600 },
  { id: "occlusion-clear", family: "occlusion", critical: false, obstacleY: .25 },
  { id: "occlusion-crossing", family: "occlusion", critical: true, obstacleY: .2 },
  { id: "exposure-broad", family: "exposure", critical: false,
    schedule: { period: 10, duty: .5, phase: 1 } },
  { id: "exposure-duty-edge", family: "exposure", critical: true,
    schedule: { period: 10, duty: .025, phase: 1 } },
  { id: "returns-coincident", family: "returns", critical: false, separation: 0 },
  { id: "returns-resolved", family: "returns", critical: true, separation: 20 },
]);
const faults = Object.freeze({
  motion: "freeze-receiver-at-birth",
  occlusion: "freeze-occluder-at-emission",
  exposure: "shift-listening-phase-earlier-quarter-second",
  returns: "quantize-source-separation-to-five-km",
});

function unknown(reason) { return { status: "unknown", reason }; }
function known(value) {
  if (value === undefined || typeof value === "number" && !Number.isFinite(value) ||
      Array.isArray(value) && value.some(v => v === undefined || typeof v === "number" && !Number.isFinite(v)))
    return unknown("Missing or non-finite measurement");
  return { status: "known", value };
}
function requireAPIs({ S, C, P }) {
  for (const [api, names] of [[S, ["create", "initialPlan", "deploy", "remember", "sense", "deliver", "integrate", "mass"]],
    [C, ["sampleHistory", "laserSolutionOcclusion", "wrapAngle"]], [P, ["emission", "emissionExposure", "resolveReturns"]]]) {
    for (const name of names) if (typeof api[name] !== "function")
      throw Object.assign(new Error(`Required ordinary runtime capability unavailable: ${name}`), { code: "FIDELITY_UNSUPPORTED" });
  }
  if (S.RULES.lightSpeed !== CONFIG.lightSpeed || C.DEFAULTS.dt !== CONFIG.motionStep)
    throw Object.assign(new Error("Fixture requires ordinary light speed and .05 s motion cadence; no profile substitution."),
      { code: "FIDELITY_CONFIGURATION" });
}

function motion(runtime, definition, seed, fault) {
  const { S, C } = runtime, prepared = makeWorld(runtime, definition, seed), { w, receiver } = prepared;
  let pose = { layer: 1, x: CONFIG.distance, y: 0, vx: 0, vy: definition.velocityY };
  const initial = clone(pose), mass = S.mass(receiver), historyEpochs = [];
  receiver.systems.sensor.width = CONFIG.motionWidth;
  const before = { systems: clone(receiver.systems), inventory: clone(receiver.inventory) };
  for (let step = 0; step <= CONFIG.motionHorizon / CONFIG.motionStep; step++) {
    if (step) pose = S.integrate([], pose, (step - 1) * CONFIG.motionStep, CONFIG.motionStep,
      { x: 0, y: 0 }, mass);
    Object.assign(receiver, fault ? { ...initial, vx: 0, vy: 0 } : pose);
    w.time = step * CONFIG.motionStep;
    historyEpochs.push(w.time);
    S.remember(w);
  }
  const result = finishExposure(runtime, prepared, seed, w.time, historyEpochs, before);
  result.inputs.receiver = { ...result.inputs.receiver, ...initial, poseEpoch: 0 };
  result.inputs.motion = { initial, force: { x: 0, y: 0 }, mass, dt: CONFIG.motionStep,
    horizon: CONFIG.motionHorizon, maxSpeed: S.RULES.maxSpeed };
  const history = w.history[receiver.id];
  result.details.motionHistory = history.map(({ time, layer, x, y, vx, vy }) => ({ time, layer, x, y, vx, vy }));
  result.details.receiverFinal = { time: w.time, ...pose, ...(fault ? { ...initial, vx: 0, vy: 0 } : {}) };
  const padding = CONFIG.motionGuardSteps * CONFIG.motionStep, event = result.inputs.emissions[0];
  const samples = result.details.arrivalWindows.flatMap(a => a.windows).flatMap(window =>
    [window.start - padding, window.start, window.end, window.end + padding]).map(time => {
      const p = C.sampleHistory(history, time);
      const offset = Math.abs(C.wrapAngle(Math.atan2(event.y - p.y, event.x - p.x) - receiver.systems.sensor.heading));
      return { time, x: p.x, y: p.y, angularOffset: offset, signedInset: CONFIG.motionWidth / 2 - offset };
    });
  result.details.motionAudit = { scope: "Fixture geometry audit only; never controller knowledge or a replacement detection equation",
    paddingSeconds: padding, samples, minimumSignedInsetRadians: Math.min(...samples.map(s => s.signedInset)),
    maximumSignedInsetRadians: Math.max(...samples.map(s => s.signedInset)) };
  result.work.integrationSteps = historyEpochs.length - 1;
  result.scope = "Actual private bearing presence/absence after a one-second flash and transverse coast through a fixed .1 rad aperture. Prepared .05 s motion frames; one 3 s readout, NOT normal scheduler/flight-guidance execution.";
  result.path = "system-model.integrate/remember → finite exposure/passiveRay/aperture gate → sensorResponse → deliver";
  return result;
}

function occlusion(runtime, definition, fault) {
  const { S, C } = runtime, c = CONFIG.lightSpeed;
  const observer = { id: "own-receiver", layer: 0, x: 0, y: 0, vx: 0, vy: 0 };
  const target = { id: "local-track", ownerId: observer.id, layer: 0, kind: "track",
    x: 400, y: 0, vx: 0, vy: 0, epoch: 0, deliveredAt: 0, positionSigma: .1 };
  const intercept = { x: 400, y: 0, range: 400, delay: 400 / c, heading: 0 };
  const body = { id: "public-moving-body", layer: 0, x: 200, y: definition.obstacleY,
    radius: .04, vx: 0, vy: -.2 / (200 / c) };
  const rules = { ...S.SENSOR, mu: 0, centralRadius: 0 };
  const calls = [];
  const obstacles = (start, end) => {
    const at = t => ({ x: body.x, y: body.y + body.vy * (fault ? 0 : t) });
    const result = [{ id: body.id, layer: body.layer, radius: body.radius, from: at(start), to: at(end) }];
    calls.push({ start, end, obstacles: clone(result) });
    return result;
  };
  const visibility = C.laserSolutionOcclusion(observer, target, intercept, 0, rules, { obstacles });
  return {
    inputs: { observer, target, intercept, body, rules, horizon: intercept.delay, dt: rules.dt },
    details: { visibility, calls },
    receipts: [visibility],
    work: { visibilityCalls: 1, sweptObstacleIntervals: calls.length },
    path: "combat-model.laserSolutionOcclusion → sweptCircle (public moving geometry)",
    scope: "Allowed/withheld by occlusion ONLY, not guaranteed fire eligibility",
  };
}

function makeWorld({ S, P }, definition, seed) {
  const w = S.create(seed, CONFIG.placementSeed);
  if (w.engineProfile !== undefined || w.enginePolicy !== undefined || w.mode !== "strategic")
    throw Object.assign(new Error("Fixture requires the actual ordinary legacy strategic path."),
      { code: "FIDELITY_UNSUPPORTED" });
  for (const side of ["a", "b"]) {
    const plan = S.initialPlan(side, w.entryBearings[side], w.arrival);
    plan.ships = [plan.ships[0]]; plan.speed = 0;
    plan.ships[0].modules = side === "a" ? { drive: 1, warhead: 2 } : { drive: 1, sensor: 1 };
    S.deploy(w, side, plan);
  }
  w.bodies = []; w.relics = [];
  const source = w.ships.find(s => s.side === "a"), receiver = w.ships.find(s => s.side === "b");
  for (const ship of w.ships) {
    Object.assign(ship, { layer: 1, x: ship.side === "a" ? 0 : CONFIG.distance, y: 0,
      vx: 0, vy: 0, flight: { mode: "coast" } });
    Object.assign(ship.systems.sensor, { mode: "fixed", active: false, heading: Math.PI, width: .5 });
  }
  if (definition.schedule) receiver.systems.sensor.schedule = clone(definition.schedule);
  const warheads = source.inventory.filter(m => m.type === "warhead");
  w.emissionEvents = [P.emission("warhead", source, CONFIG.emissionAt, [warheads[0].id])];
  if (definition.family === "returns") {
    w.emissionEvents.push(P.emission("warhead", { ...source, id: "private-separated-source", y: definition.separation },
      CONFIG.emissionAt, [warheads[1].id]));
  }
  source.alive = false;
  for (const m of source.inventory) m.hp = 0;
  w.history = {}; w.moduleHistory = {}; w.pendingReports = [];
  return { w, source, receiver };
}

function exposure(runtime, definition, seed, fault, readout = CONFIG.exposureReadout) {
  const { S } = runtime, prepared = makeWorld(runtime, definition, seed), { w, receiver } = prepared;
  if (fault === faults.returns) w.emissionEvents[1].y = 5;
  if (fault === faults.exposure) receiver.systems.sensor.schedule.phase -= .25;
  const before = { systems: clone(receiver.systems), inventory: clone(receiver.inventory) };
  for (const time of [0, readout]) { w.time = time; S.remember(w); }
  return finishExposure(runtime, prepared, seed, readout, [0, readout], before);
}

function finishExposure(runtime, { w, source, receiver }, seed, readout, historyEpochs, before) {
  const { S, P } = runtime, emissions = clone(w.emissionEvents);
  const systemsBefore = before.systems, inventoryBefore = before.inventory;
  const arrivalWindows = emissions.map(e => ({
    eventId: e.id, windows: P.emissionExposure(e, w.history[receiver.id], 0, readout,
      CONFIG.lightSpeed, runtime.C.sampleHistory),
  }));
  S.sense(w);
  const reports = clone(w.pendingReports.filter(r => r.side === "b" && r.type === "contact"));
  S.deliver(w);
  const contacts = clone(w.intel.b.contacts), receiverState = clone(receiver.receiverIntelligence ?? null);
  return {
    inputs: { seed, deployment: { a: { drive: 1, warhead: 2 }, b: { drive: 1, sensor: 1 } },
      source: { x: source.x, y: source.y, layer: source.layer, alive: false },
      receiver: { x: receiver.x, y: receiver.y, layer: receiver.layer, systems: systemsBefore },
      emissions, readout, historyEpochs, lightSpeed: S.RULES.lightSpeed,
      processingLatency: S.SENSOR.processingLatency, minSNR: S.SENSOR.minSNR, publicBodies: [],
      scope: "Prepared physical one-second emissions; no claim that weapons fired in this fixture" },
    details: { reports, contacts, receiverState, arrivalWindows, systemsBefore, systemsAfter: clone(receiver.systems),
      inventoryBefore, inventoryAfter: clone(receiver.inventory), pendingAfter: clone(w.pendingReports) },
    receipts: contacts,
    work: { senseCalls: 1, deliverCalls: 1, rememberCalls: historyEpochs.length, preparedEmissions: emissions.length,
      qualifiedReports: reports.length, emissionExposureCalls: emissions.length,
      internalRayCount: unknown("No production instrumentation added") },
    path: "system-model.remember/sense → finite exposure/passiveRay → module-physics.resolveReturns → sensorResponse → deliver",
    scope: "Ordinary sensing at a single accepted readout, not retroactive delivery at availability. Two static pose samples only: no continuous motion frames or normal scheduler execution.",
  };
}

function execute(runtime, definition, seed, fault = null) {
  requireAPIs(runtime);
  if (fault && fault !== faults[definition.family]) throw new Error(`Unsupported TEST-ONLY fault ${fault}`);
  const result = definition.family === "motion" ? motion(runtime, definition, seed, fault) :
    definition.family === "occlusion" ? occlusion(runtime, definition, fault) : exposure(runtime, definition, seed, fault);
  const record = { id: definition.id, seed, profile: CONFIG.profile, family: definition.family,
    noise: definition.family !== "occlusion" ? "runtime seeded draw when admitted; two fixed seeds, not a balance study" : "not used",
    intervention: fault ? { testOnly: true, fault, scope: "Fixture input perturbation only; production unchanged" } : null, ...result };
  record.metrics = extractOutcome(record).metrics;
  return record;
}

// Extract only from actual returned evidence, never trust saved pass flags or
// copied scalar metrics when comparing an external candidate artifact.
function extractOutcome(record) {
  if (record.family === "occlusion") {
    const v = record.details.visibility;
    return { decisions: { occlusionGateClear: v.status === "clear", withheldReason: v.reason ?? null,
      blocker: v.blocker ? { kind: v.blocker.kind, id: v.blocker.id } : null },
    metrics: { occlusionGateClear: known(v.status === "clear"), withheldReason: known(v.reason ?? null),
      blockingDelay: v.blocker ? known(v.blocker.delay) : unknown("Clear gate; no blocking encounter"),
      firstDeliveredBearing: unknown("Starts with a delivered track; no sensing"),
      shots: unknown("Occlusion gate only, not complete firing eligibility"), hits: unknown("No pulse execution") } };
  }
  const { reports, contacts, arrivalWindows } = record.details;
  const arrivals = arrivalWindows.flatMap(a => a.windows);
  return { decisions: { deliveredBearingCount: contacts.length,
    actionableAtReadout: contacts.some(c => c.kind === "bearing" && c.deliveredAt <= record.inputs.readout),
    bearingOnly: contacts.every(c => c.kind === "bearing") },
  metrics: {
    firstPhysicalArrival: arrivals.length ? known(Math.min(...arrivals.map(w => w.start))) : unknown("No finite arrival window"),
    deliveredBearingCount: known(contacts.length),
    firstDeliveredBearing: contacts.length ? known(Math.min(...contacts.map(c => c.deliveredAt))) : unknown("No delivered bearing"),
    firstProcessedAvailability: reports.length ? known(Math.min(...reports.map(r => r.availableAt))) : unknown("No qualified report"),
    lastPhotonReception: reports.length ? known(Math.max(...reports.map(r => r.data.receivedAt))) : unknown("No qualified report"),
    receivedPower: reports.length && reports.every(r => Number.isFinite(r.data.measuredPower)) ?
      known(reports.reduce((n, r) => n + r.data.measuredPower, 0)) : unknown("No finite report power measured"),
    receivedSNR: reports.length ? known(reports.map(r => r.data.measuredSNR)) : unknown("No qualified report"),
    bearingSigma: reports.length ? known(reports.map(r => r.data.bearingSigma)) : unknown("No qualified report"),
    bearings: contacts.length ? known(contacts.map(c => c.bearing)) : unknown("No delivered bearing"),
    ...(record.family === "motion" ? {
      apertureMinimumSignedInset: known(record.details.motionAudit.minimumSignedInsetRadians),
      apertureMaximumSignedInset: known(record.details.motionAudit.maximumSignedInsetRadians),
    } : {}),
    preAssociationReturnCount: unknown("Not instrumented; no claim about internal ray counts"),
    shots: unknown("Prepared emissions, not firing execution"), hits: unknown("No pulse execution"),
  } };
}

function assess(record) {
  const def = CASES.find(c => c.id === record.id), checks = [];
  const check = (id, pass, explanation) => checks.push({ id, pass: !!pass, explanation });
  if (!def) return [{ id: "known-case", pass: false, explanation: `Unknown case ${record.id}` }];
  check("fixture-family", record.family === def.family, "A candidate cannot relabel the exercised capability.");
  if (def.family === "occlusion") {
    check("occlusion-decision", record.details.visibility.status === (def.critical ? "no-solution" : "clear"),
      "Public moving body crosses the ray in flight even though the emission/reception endpoint rays are clear.");
    check("withheld-reason", !def.critical || record.details.visibility.reason === "target-occluded",
      "The consequential case must explicitly withhold for occlusion.");
    const { blocker } = record.details.visibility;
    check("receiver-local-public-blocker", def.critical ? blocker?.kind === "public-body" &&
      blocker.id === record.inputs.body.id && blocker.delay > 0 && blocker.delay < record.inputs.horizon :
      !blocker && !record.details.visibility.reason,
    "Only the prepared public interposer may explain withholding, and only during pulse flight.");
  } else {
    const { reports, contacts } = record.details;
    const expected = def.id === "returns-resolved" ? 2 : def.family === "motion" && def.critical ? 0 : 1;
    check("delivered-bearing-opportunity", contacts.length === expected && reports.length === expected,
      `Expected ${expected} real private bearing(s), not true hull identities or guaranteed legal shots.`);
    check("qualified-bearing", reports.every(r => Number.isFinite(r.data.measuredSNR) &&
      r.data.measuredSNR >= record.inputs.minSNR && Number.isFinite(r.data.bearingSigma) && r.data.bearingSigma > 0 &&
      Number.isFinite(r.data.bearing) && Math.abs(Math.atan2(
        Math.sin(r.data.bearing - record.inputs.receiver.systems.sensor.heading),
        Math.cos(r.data.bearing - record.inputs.receiver.systems.sensor.heading))) <=
          record.inputs.receiver.systems.sensor.width / 2 + 3 * r.data.bearingSigma),
    "Delivered evidence must qualify and point into the listening aperture; bearings are not firing solutions.");
    check("causal-delivery", reports.every(r => r.data.receivedAt >= CONFIG.emissionAt + CONFIG.distance / CONFIG.lightSpeed &&
      r.data.exposureAt <= r.data.receivedAt && r.availableAt >= r.data.receivedAt + record.inputs.processingLatency - 1e-12) &&
      contacts.every(c => c.deliveredAt === record.inputs.readout && c.receivedAt <= c.deliveredAt &&
        reports.some(r => r.data.exposureId === c.exposureId && r.availableAt <= c.deliveredAt)),
    "Exposure, last reception, processing availability and actual delivery remain distinct.");
    check("private-bearing-only", [...reports.map(r => r.data), ...contacts].every(e => e.kind === "bearing" &&
      !["moduleIds", "emitterId", "groupId", "targetId", "x", "y", "vx", "vy"].some(k => k in e)) &&
      !JSON.stringify([reports, contacts]).includes("private-separated-source"),
    "No hidden source identity, physical pose, authenticated firing receipt or future outcome.");
    check("standing-orders-preserved", JSON.stringify(record.details.systemsBefore) === JSON.stringify(record.details.systemsAfter),
      "Readout/delivery does not retask the receiver.");
    check("receiver-resources-preserved", JSON.stringify(record.details.inventoryBefore) === JSON.stringify(record.details.inventoryAfter),
      "Readout/delivery preserves the exact physical receiver inventory/resources.");
    if (def.family === "motion") {
      const m = record.inputs.motion;
      check("supported-coast", Math.hypot(m.initial.vx, m.initial.vy) <= m.maxSpeed && m.initial.layer === 1 &&
        m.force.x === 0 && m.force.y === 0 && m.dt === CONFIG.motionStep && m.horizon === CONFIG.motionHorizon &&
        record.details.motionHistory.length === CONFIG.motionHorizon / CONFIG.motionStep + 1,
      "Supported 5/600 km/s transverse coasts use real .05 s integration and remembered motion frames.");
      check("physical-arrival-without-invented-detection", record.details.arrivalWindows.some(a => a.windows.length),
        "A missed bearing is an actual sensing/aperture consequence, not missing physical arrivals.");
    }
  }
  return checks;
}

module.exports = { FIXTURE_VERSION, CONFIG, CASES, faults, execute, assess, extractOutcome, requireAPIs, makeWorld, exposure };
