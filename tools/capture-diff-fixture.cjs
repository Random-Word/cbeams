"use strict";
const path = require("node:path"), fs = require("node:fs/promises");
const { isDeepStrictEqual } = require("node:util");

function scenario(seed) {
  let state = Math.imul(seed, 0x9e3779b9) >>> 0;
  const index = count => {
    state ^= state << 13; state ^= state >>> 17; state ^= state << 5;
    return (state >>> 0) % count;
  };
  const pick = rows => rows[index(rows.length)];
  const regular = ["steady", "explicit-leg", "explicit-save", "requalify", "cancel", "move", "new-task",
    "lost", "timeout", "move-explicit"][seed % 10];
  const name = seed % 25 === 1 ? "pickup-surface" : seed % 25 === 7 ? "retask-surface" :
    seed % 20 === 2 ? "pickup-save" : seed % 20 === 3 ? seed % 40 === 3 ? "requalify-pin" : "requalify-explicit" : regular;
  const count = pick([1, 2, 3]), pin = pick([false, true]);
  const partial = pick([30, 100, 299, 30 + index(270)]);
  return { name, count, pin, partial, rulesVersion: pick([19, 20]), move: pick(["split", "transfer", "merge"]), local: pick([0, .5]),
    ready: pick([true, false]), save: seed % 4 === 0 || ["explicit-save", "pickup-save"].includes(name) };
}

async function run(root, seed, directory, roundTrip = false) {
  const S = require(path.join(root, "system-model.js")), Store = require(path.join(root, "boundary-store.cjs"));
  const config = scenario(seed), { name, count, pin, partial } = config;
  if (name === "pickup-surface" || name === "retask-surface") {
    const surface = surfaceScenario(S, require(path.join(root, "captain-safety.js")), seed, config.rulesVersion,
      name === "retask-surface", require(path.join(root, "fleet-intelligence.js")));
    return { config, steps: [{ step: "surface", at: name === "pickup-surface" ? 300 : 299, values: surface }] };
  }
  let w = S.create(1573, 12, { rulesVersion: config.rulesVersion });
  for (const side of ["a", "b"]) {
    const plan = S.initialPlan(side, w.entryBearings[side], w.arrival);
    plan.ships = plan.ships.slice(0, side === "a" ? 2 : 1);
    plan.ships[0].modules = { drive: 2, capture: count };
    if (side === "a") plan.ships[1].modules = { drive: 2 };
    plan.speed = 0;
    S.deploy(w, side, plan);
  }
  const bodyId = w.relics[0].bodyId, body = w.bodies.find(b => b.id === bodyId);
  const first = w.ships[0].inventory.find(m => m.type === "capture").id;
  const task = { mode: "capture", bodyId };
  const flight = { ...task, ...(pin ? { moduleId: first } : {}) };
  const sequence = { mode: "sequence", legs: [{ ...flight, timeout: 900 },
    { mode: "escape", heading: 0, duration: 2 }, { mode: "coast", duration: 10 }] };
  const own = () => w.ships.find(s => s.id === "a-1");
  const ally = () => w.ships.find(s => s.id === "a-2");
  const align = (at = w.time) => {
    const p = S.bodyPose(w.bodies, bodyId, at);
    for (const ship of w.ships.filter(s => s.side === "a"))
      Object.assign(ship, { layer: 0, x: p.x + body.radius + 100, y: p.y, vx: p.vx, vy: p.vy });
  };
  const evidence = status => {
    const intel = w.intel.a;
    intel.bodyEvidence = status === "lost" ? {} : { [bodyId]: { bodyId, status, epoch: w.time } };
    intel.candidates = status === "inconsistent" ? [{ bodyId, status, updatedAt: w.time }] : [];
    intel.fix = status === "surveyed" ? { kind: "body", bodyId, epoch: w.time } : null;
    const Fleet = require(path.join(root, "fleet-intelligence.js"));
    Fleet.settleBubbles(w);
    for (const ship of w.ships) if (ship.side === "a")
      Fleet.ensure(ship).survey = { bodyEvidence: intel.bodyEvidence, candidates: intel.candidates, fix: intel.fix };
  };
  const command = group => S.applyCommands(w, "a", { groups: [{ shipIds: [own().id], ...group }] }, { assess: false, diagnostics: false });
  const advance = (dt, offset = 0) => {
    w.time += dt;
    align(w.time + offset);
    S.capture(w, dt, { at: w.time + offset });
    if (name === "timeout" && w.time > 900) {
      const ship = own();
      S.activeFlight(ship, ship.flight, w.bodies, w.time, w.intel.a.contacts, w.intel.a.fix);
      if (ship.flightProgress?.failure?.code !== "GOAL_TIMEOUT") throw new Error("Missing pickup did not take the timeout path.");
    }
  };
  const steps = [];
  function observe(step) {
    const rows = new Map(S.observe(w, "a").own.map(ship => [ship.id, ship]));
    const ships = w.ships.filter(s => s.side === "a" && s.inventory.length).sort((a, b) => a.id.localeCompare(b.id));
    const ordered = values => Object.fromEntries(values.sort(([a], [b]) => a.localeCompare(b)));
    steps.push({ step, at: w.time, values: {
      excavation: w.sites[bodyId].excavation,
      coupling: ordered(ships.flatMap(s => s.inventory.filter(m => m.type === "capture")
        .map(m => [m.id, m.captureState?.extraction?.coupling ?? 0]))),
      pickup: ordered(ships.map(s => [s.id, s.extraction?.status ?? null])),
      readiness: ordered(ships.map(s => [s.id, rows.get(s.id)?.operationReadiness?.stage ?? null])),
      cargo: w.relics.map(r => [r.kind, r.moduleId ?? null, r.kind === "carried" ? S.cargoOwner(w, r)?.id : null]),
      leg: ordered(ships.map(s => {
        const probe = { ...s, ...(s.flightProgress ? { flightProgress: structuredClone(s.flightProgress) } : {}) };
        const active = S.activeFlight(probe, probe.flight, w.bodies, w.time, w.intel.a.contacts, w.intel.a.fix, true);
        return [s.id, [active.mode, probe.flightProgress?.index ?? 0]];
      })),
      timeout: ordered(ships.map(s => [s.id, s.flightProgress?.failure?.code ?? null])),
    } });
  }
  const save = async () => {
    if (roundTrip) {
      const ref = await Store.writeSave(directory, { world: w, native: null }, seed);
      try { w = (await Store.restoreSave(directory, ref)).world; }
      finally { await fs.unlink(path.join(directory, ref.file)); }
    }
    observe("checkpoint");
  };
  w.sites[bodyId] = { excavation: config.ready && name !== "timeout" && !name.startsWith("requalify-") ||
    ["explicit-leg", "pickup-save"].includes(name) ? S.RULES.excavationDwell : 0 };
  align();
  evidence("surveyed");
  if (name === "explicit-leg") {
    command({ moduleMissions: { [first]: task } });
    command({ flight: { mode: "coast" } }); // Hull revision cannot coincide with the task revision.
    command({ flight: sequence });
  } else if (["explicit-save", "requalify-explicit", "requalify-pin"].includes(name)) {
    command({ flight: name === "requalify-pin" ? task : flight });
    advance(0);
    command({ moduleMissions: { [first]: task } });
  } else if (name === "move-explicit") command({ moduleMissions: { [first]: task } });
  else command({ flight: name === "timeout" ? sequence : flight });
  advance(0); observe("first");
  advance(partial); observe("working");
  if (name.startsWith("requalify")) {
    w.time++; evidence("inconsistent"); advance(0); observe("inconsistent");
    w.time++; evidence("surveyed"); observe("latched");
    command({ flight: name === "requalify-pin" ? { ...task, moduleId: first } : flight }); advance(0); observe("reissue");
    advance(name === "requalify" ? 0.5 : 8); observe("resumed");
  } else if (name === "lost") {
    evidence("lost"); advance(2); observe("lost");
    evidence("surveyed"); advance(1); observe("restored-evidence");
  } else if (name === "cancel") {
    command({ moduleMissions: { [first]: null } }); advance(1); observe("cancel");
  } else if (name === "move" || name === "move-explicit") {
    const at = w.time + config.local;
    align(at);
    if (config.move === "split") S.Topology.split(w, own(), [first], "a-detached", undefined, { at });
    else if (config.move === "transfer") S.Topology.transfer(w, own(), ally(), [first], { at });
    else S.Topology.merge(w, own(), ally(), { at });
    w.time = at;
    advance(0); observe("move");
  } else if (name === "new-task") {
    command({ flight }); advance(0); observe("reissue");
  }
  const limit = name === "timeout" ? 901 : 300;
  if (name === "pickup-save") {
    advance(limit - w.time); observe("pickup");
    if (w.relics[0].moduleId !== first) throw new Error("Save fixture did not pick up its target.");
    await save();
    advance(1); observe("next-tick");
    advance(29); observe("coast");
    return { config, steps };
  }
  if (config.save) await save();
  if (w.time < limit) { advance(limit - w.time); observe("limit"); }
  advance(2); observe("after");
  return { config, steps };
}

function surfaceScenario(S, Safety, seed, rulesVersion, retask = false, Fleet = require("../fleet-intelligence.js")) {
  const w = S.create(1573, 12, { rulesVersion });
  for (const side of ["a", "b"]) {
    const plan = S.initialPlan(side, w.entryBearings[side], w.arrival);
    plan.ships = plan.ships.slice(0, 1);
    plan.ships[0].modules = { drive: 2, capture: 1 };
    plan.speed = 0;
    S.deploy(w, side, plan);
  }
  const ship = w.ships[0], bodyId = w.relics[0].bodyId;
  w.relics = [w.relics[0]];
  w.bodies = [{ id: bodyId, name: "Test surface", kind: "star", radius: 1000, mu: 0 }];
  Object.assign(ship, { layer: 0, x: 1100, y: 0, vx: 0, vy: 0 });
  Object.assign(w.intel.a, { bodyEvidence: { [bodyId]: { bodyId, status: "surveyed", epoch: 0 } },
    fix: { kind: "body", bodyId, epoch: 0 } });
  Fleet.ensure(ship).survey = { bodyEvidence: w.intel.a.bodyEvidence, fix: w.intel.a.fix };
  w.sites[bodyId] = { excavation: S.RULES.excavationDwell };
  S.applyCommands(w, "a", { groups: [{ shipIds: [ship.id], flight: { mode: "capture", bodyId } }] }, { assess: false });
  const moduleId = ship.inventory.find(m => m.type === "capture").id;
  const assign = target => S.applyCommands(w, "a", { groups: [{ shipIds: [ship.id],
    moduleMissions: { [moduleId]: { mode: "capture", bodyId: target } } }] }, { assess: false });
  if (retask) assign(bodyId);
  S.capture(w, 0); w.time = 299; S.capture(w, 299);
  ship.vx = retask ? -1.383 : -[1, 1.3, 1.383, 1.5, 2][Math.floor(seed / 25) % 5];
  if (retask) {
    const other = "other-surveyed";
    w.bodies.push({ id: other, name: other, kind: "planet", parentId: bodyId, radius: 1000, mu: 0,
      orbitRadius: 100000, period: 100000, phase: 0, direction: 1 });
    w.intel.a.bodyEvidence[other] = { bodyId: other, status: "surveyed", epoch: w.time };
    assign(other);
  }
  const options = { surfaceClearance: true, mandatorySafety: false, sampleSeconds: 1 };
  const forecast = state => S.preview(state, "a", { groups: [] }, { ...options, horizon: 901 - state.time })
    .paths.find(path => path.id === ship.id);
  const before = forecast(w);
  if (!retask) {
    S.moveShips(w, 1); S.afterStep(w, 1);
    if (w.relics[0].kind !== "carried" || before.milestones.pickupAt !== w.time)
      throw new Error("Flight should pick up at the forecast 300 s boundary.");
  }
  const packet = S.Captains.observation(w, S, ship);
  const captain = Safety.surfaceForecast(packet, { horizon: 901 - w.time, requiredKm: 0 });
  const captainPath = forecast(Safety.planningWorld(packet));
  const preview = forecast(w);
  const execution = [{ time: w.time, x: ship.x }];
  while (ship.alive && w.time < 901) {
    const dt = S.stepSize(w, 901 - w.time);
    S.moveShips(w, dt); S.afterStep(w, dt);
    execution.push({ time: w.time, x: ship.x });
  }
  const impact = w.events.find(e => e.type === "surface-impact" && e.shipId === ship.id);
  if (retask ? impact || !ship.alive || w.time !== 901 || w.relics[0].kind === "carried" :
    !impact || impact.bodyId !== bodyId) throw new Error("Unexpected standing execution after the forecast.");
  const xAt = (points, time) => {
    const after = points.findIndex(p => p.time >= time);
    if (after < 1) return null;
    const [a, b] = [points[after - 1], points[after]];
    return a.x + (b.x - a.x) * (time - a.time) / (b.time - a.time);
  };
  const epochs = retask ? [330, 350, 901] : [330, 350], samples = epochs.map(time => xAt(execution, time));
  const compare = (path, predictedAt, predictedBody, status = path.failure ? "impact" : "clear") => {
    const positions = epochs.map(time => xAt(path.points, time));
    const impactMatches = impact && predictedBody === bodyId && Number.isFinite(predictedAt) && Math.abs(predictedAt - impact.time) < 1e-6;
    // The preview uses a coarser integration grid; the retask case continues thrusting.
    const trajectoryMatches = positions.every((x, i) => x !== null && Math.abs(x - samples[i]) <
      (retask ? i === 2 ? .001 : 2 : 1e-6));
    if (retask && status === "clear" && predictedAt == null && !path.milestones.pickupAt && trajectoryMatches) return "match";
    if (retask && status === "clear" && predictedAt == null && path.milestones.pickupAt === 300 && trajectoryMatches)
      return "phantom-pickup-only";
    if (retask && status === "impact" && Math.abs(predictedAt - 397.83) < .02 && predictedBody === bodyId &&
        path.milestones.pickupAt === 300 && !trajectoryMatches) return "phantom-pickup-impact";
    if (status === "impact" && impactMatches && trajectoryMatches) return "match";
    if (!retask && status === "clear" && predictedAt == null && !path.failure && !trajectoryMatches)
      return "missed-impact-and-trajectory";
    return { status, predictedAt, predictedBody, positions, pickupAt: path.milestones.pickupAt ?? null };
  };
  return {
    execution: { at: impact?.time ?? null, bodyId: impact?.bodyId ?? null, samples },
    ahead: compare(before, before.failure?.time, before.failure?.bodyId),
    preview: compare(preview, preview.failure?.time, preview.failure?.bodyId),
    captain: compare(captainPath, captain.impactAt, captain.impactBodyId, captain.status),
  };
}

function inputFixture(S, kind, seed = null, Fleet = require("../fleet-intelligence.js"), modules = { drive: 2, capture: 2 }) {
  const bubble = kind === "hysteresis" || kind === "off-grid", collision = kind === "scope-id";
  const w = S.create(1573 + (seed ?? 0), 12, { rulesVersion: bubble || Math.floor((seed ?? 0) / 17) % 2 === 0 ? 20 : 19,
    decisionCadence: bubble ? "fixed-planning" : "standard", objectiveVisibility: "hidden-v1" });
  for (const side of ["a", "b"]) {
    const plan = S.initialPlan(side, w.entryBearings[side], w.arrival);
    plan.ships = plan.ships.slice(0, side === "a" && (bubble || collision) ? 2 : 1);
    for (const row of plan.ships) row.modules = { ...modules };
    plan.speed = 0;
    S.deploy(w, side, plan);
  }
  const [ship, wing] = w.ships, inventory = ship.inventory.filter(m => m.type === "capture");
  if (bubble) {
    Object.assign(ship, { layer: 2, x: 0, y: 0, vx: 0, vy: 0 });
    Object.assign(wing, { layer: 2, x: 149000, y: 0, vx: 0, vy: 0 });
    w.time = 1; Fleet.settleBubbles(w);
    wing.x = kind === "off-grid" ? 179999.9 : 160000 + (seed ?? 0) % 5000;
    w.time = kind === "off-grid" ? 3 : 2; Fleet.settleBubbles(w);
    Fleet.setContact(Fleet.ensure(wing), "flyby", { id: "flyby", kind: "track", layer: 2, ownerId: wing.id,
      x: wing.x + 1000, y: 0, vx: -100, vy: 0, epoch: w.time, deliveredAt: w.time,
      observations: 4, positionSigma: 1, velocitySigma: .1 });
    if (kind === "off-grid") { wing.x = 180000.1; w.time = 3.1; }
    return { w, ship, wing };
  }
  const publicSites = kind === "public-sites", scored = kind === "scored";
  w.bodies = [{ id: "site-1", name: "Site 1", kind: "star", radius: 1000, mu: 0 },
    { id: "site-2", name: "Site 2", kind: "planet", parentId: "site-1", radius: 1000, mu: 0,
      orbitRadius: 100000, period: 1e15, phase: 0, direction: 1 }];
  const centre = S.bodyPose(w.bodies, "site-2", 0);
  Object.assign(ship, { layer: 0, x: centre.x + 1080, y: centre.y, vx: 0, vy: 0 });
  const track = { id: "cargo-a-1", kind: "cargo", layer: 0, ownerId: ship.id,
    x: ship.x + 15, y: ship.y, vx: 0, vy: 0, epoch: 0, deliveredAt: 0, positionSigma: 1, velocitySigma: .01 };
  const loose = { kind: "drifting", pose: { x: track.x, y: track.y, vx: 0, vy: 0 } };
  const extracted = { kind: "extracted", extractedAt: 0, extractedBy: "b" };
  w.relics = publicSites ? [{ kind: "body", bodyId: "site-2" }, loose] :
    scored ? [{ kind: "carried", moduleId: inventory[0].id, carrierId: ship.id },
      { ...extracted, extractedBy: "a" }, { ...extracted }] : [loose, { ...extracted }, { ...extracted }];
  w.objectives.score = publicSites ? { a: 0, b: 0 } : scored ? { a: 1, b: 1 } : { a: 0, b: 2 };
  if (collision) {
    Object.assign(wing, { layer: 0, x: ship.x + 240000, y: ship.y, vx: 0, vy: 0 });
    w.relics[1] = { kind: "drifting", pose: { x: wing.x + 15, y: wing.y, vx: 0, vy: 0 } };
    w.objectives.score.b = 1;
  }
  if (publicSites) {
    w.objectives.total = 2;
    w.publicStartingSites = w.bodies.map(body => ({ bodyId: body.id }));
    if (seed !== null) Object.assign(w.rules, { excavationDwell: 12 + seed % 9, captureDwell: 7 });
  }
  const surveyFor = fix => ({ mobile: { bearings: [], tracks: [{ id: fix.id, fix: { ...fix, kind: "mobile" },
    lastReceivedAt: 0 }] } });
  const survey = surveyFor(track);
  if (collision) Fleet.settleBubbles(w);
  Fleet.ensure(ship).survey = survey;
  if (collision) Fleet.ensure(wing).survey = surveyFor({ ...track, ownerId: wing.id, x: wing.x + 15, y: wing.y });
  w.intel.a.mobile = survey.mobile;
  if (kind !== "survey-only") w.intel.a.contacts.push(track);
  const flight = publicSites ? { mode: "capture", bodyId: "site-2" } : { mode: "capture", cargoId: track.id };
  const command = { groups: [{ shipIds: [ship.id], ...(scored || collision || kind === "survey-only" ?
    { moduleMissions: { [inventory[1].id]: flight } } : { flight }) }] };
  if (collision) command.groups.push({ shipIds: [wing.id], moduleMissions: {
    [wing.inventory.find(m => m.type === "capture").id]: flight } });
  return { w, ship, wing, command, track };
}

function forecastInvariant(S, Safety, seed) {
  const kind = ["public-sites", "survey-only"][seed % 2];
  const { w, ship, command } = inputFixture(S, kind, seed);
  if (kind === "survey-only") w.rules.looseCaptureDwell = 4 + seed % 21;
  if (kind === "public-sites" && seed % 4 === 0) {
    const [group] = command.groups;
    group.flight = { mode: "sequence", legs: [
      { ...group.flight, timeout: 80 },
      { mode: "burn", heading: Math.PI, power: .5 + (seed % 50) / 100, duration: 15 },
    ] };
  }
  const end = 90, empty = { groups: [] }, options = { horizon: end, mandatorySafety: false };
  S.applyCommands(w, "a", command, { assess: false });
  const observation = () => S.Captains.observation(w, S, ship);
  const before = observation();
  const forecast = state => {
    const report = S.preview(state, "a", empty, options);
    if (report.assumes !== "relic-present") throw Error("missing relic-present assumption");
    const path = report.paths.find(row => row.id === ship.id);
    return { pickups: path.milestones.pickups.map(row => [row.at, row.assumes]),
      impact: path.surfaceAssessment.hazard?.time ?? null };
  };
  const commander = forecast(w), captain = forecast(Safety.planningWorld(before));
  const detached = isDeepStrictEqual(before, observation());
  while (w.time < end && ship.alive) {
    const dt = S.stepSize(w, end - w.time);
    S.moveShips(w, dt); S.afterStep(w, dt);
  }
  const execution = { pickups: (ship.captureReceipts ?? []).map(row => [row.at, "relic-present"]),
    impact: w.events.find(row => row.type === "surface-impact" && row.shipId === ship.id)?.time ?? null };
  const matches = forecast => isDeepStrictEqual(forecast.pickups, execution.pickups) &&
    (forecast.impact === execution.impact || forecast.impact != null && execution.impact != null &&
      Math.abs(forecast.impact - execution.impact) <= .05);
  return { kind, ...(detached && execution.pickups.length && matches(commander) && matches(captain) ? {} :
    { failure: { detached, commander, captain, execution } }) };
}

module.exports = { scenario, run, surfaceScenario, forecastInvariant, inputFixture };
