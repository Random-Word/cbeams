"use strict";
const { isDeepStrictEqual } = require("node:util");
const { cloneJSON: clone } = require("./json-snapshot.js");
const Commands = require("./play-commands-core.js");
const CaptainSchema = require("./captain-schema.js");
const CaptureGeometry = require("./capture-geometry.js");
const SurfaceAvoidance = require("./surface-avoidance.js");
const SystemCore = require("./system-core.js");
const activeSystem = () => SystemCore.activeSystem();

function planningWorld(packet, own = packet.own, guidance, systemApi) {
  return (systemApi || activeSystem()).planningProjection(packet, { live: own, guidance }).world;
}
function horizon(flight) {
  const legs = flight.mode === "sequence" ? flight.legs : [flight];
  return Math.max(.05, legs.every(l => Number.isFinite(l.duration)) ?
    legs.reduce((sum, l) => sum + l.duration, 0) : 600);
}
function standingPath(packet, { own = packet.own, horizon: span, flight, guidance, forecastSurfaceSafety, system: systemApi } = {}) {
  const S = systemApi || activeSystem(), w = planningWorld(packet, own, guidance, S);
  try {
    return S.preview(w, w.ships[0].side, { groups: [{ shipIds: [own.id], ...(flight ? { flight } : {}) }] },
      { horizon: span, sampleSeconds: 1, mandatorySafety: !flight, forecastSurfaceSafety, localGeometry: true }).paths.find(p => p.id === own.id) ?? null;
  } catch (error) {
    if (error.code !== "INVALID_COMMAND") throw error;
    return null;
  }
}
function check(packet, orders, { own = packet.own, minHorizon = 0, restoreFlightState, remaining,
  geometry = true, projectedWorld } = {}) {
  const capturePatch = own.inventory?.some(m => m.type === "capture" && Object.hasOwn(orders?.moduleMissions || {}, m.id));
  if ((!orders?.flight && !orders?.separations?.length && !capturePatch && !restoreFlightState) || !packet.bodies?.length) return;
  const flights = [remaining || orders.flight || own.flight, ...(orders.separations || []).map(s => s.orders?.flight || orders.flight || own.flight)];
  const legs = flights.flatMap(f => f.mode === "sequence" ? f.legs : [f]);
  const S = activeSystem();
  if (S.Space.layer(own) !== 0 && !legs.some(l => ["translate", "crash-translate"].includes(l.mode) && l.toLayer === 0 ||
      l.mode === "breach-intercept" && (l.toLayer ?? 0) === 0)) return;
  const projection = projectedWorld ?? planningWorld(packet, own, restoreFlightState), side = projection.ships[0].side;
  const w = restoreFlightState ? { ...projection, forecastContinuationId: own.id } : projection;
  const { flight: _, ...otherOrders } = orders;
  const command = CaptainSchema.commandFor(own.id, restoreFlightState ? otherOrders : orders);
  let clearance;
  try {
    clearance = S.assessClearance(w, side, command);
  } catch (error) {
    if (error.code !== "INVALID_COMMAND") throw error;
    throw Object.assign(error, { code: "CAPTAIN_SURFACE_SAFETY", bindingReason: "surface-forecast-unavailable" });
  }
  if (clearance?.clearanceIssues.length) {
    throw Object.assign(new Error("Public-body surface collision predicted."),
      { code: "CAPTAIN_SURFACE_SAFETY", bindingReason: "surface-collision",
        issues: clearance.clearanceIssues });
  }
  if (!geometry) return;
  const span = Math.min(Math.max(minHorizon, ...flights.map(horizon)), S.RULES.maxFlightHorizon);
  try {
    return S.preview(w, side, command, { horizon: span, sampleSeconds: 1, mandatorySafety: false, localGeometry: true })
      .paths.find(p => p.id === own.id);
  } catch (error) {
    if (error.code !== "INVALID_COMMAND") throw error;
    throw Object.assign(error, { code: "CAPTAIN_SURFACE_SAFETY", bindingReason: "surface-forecast-unavailable" });
  }
}
// Forecast the standing flight (unchanged, mid-leg progress kept) from the receiver packet and report its
// minimum public-surface clearance. Surface reflexes defer to a plan this forecast shows clearing the surface.
function surfaceForecast(packet, { own = packet.own, horizon: span, requiredKm, bodyId = null, flight, guidance, impactKinematics = false } = {}) {
  if (flight) guidance = { flight: { ...flight, startedAt: packet.time } };
  const S = activeSystem(), basis = "Receiver-local forecast of the standing flight (own exact state, " +
    "public body ephemerides, delivered contacts at constant velocity); hull radius included.";
  const unavailable = reason => ({ status: "unavailable", reason, requiredKm, basis });
  if (!packet.bodies?.length) return unavailable("no-public-bodies");
  const standing = guidance?.flight ?? own.flight ?? packet.own.flight;
  if (!standing) return unavailable("no-standing-flight");
  let result;
  try {
    const w = planningWorld(packet, own, guidance);
    result = S.preview(w, w.ships[0].side, { groups: [] },
      { horizon: Math.min(Math.max(.05, span), S.RULES.maxFlightHorizon), surfaceClearance: true,
        mandatorySafety: false, localGeometry: true });
  } catch (error) {
    if (!["INVALID_COMMAND", "CAPTAIN_SURFACE_SAFETY"].includes(error.code)) throw error;
    return unavailable(error.issues?.[0]?.code ?? error.code);
  }
  const path = result.paths.find(p => p.id === own.id);
  if (!path?.points?.length) return unavailable("no-forecast-path");
  const start = path.points[0].time, traced = path.surfaceClearance;
  const min = traced ? { clearanceKm: traced.km, at: traced.at, bodyId: traced.bodyId } : null;
  const end = path.points.at(-1).time, covered = +(end - start).toFixed(2);
  const row = { requiredKm, horizonSeconds: covered, basis, assumes: result.assumes,
    ...(min ? { minClearanceKm: +min.clearanceKm.toFixed(2), minClearanceAt: +min.at.toFixed(2), minClearanceBodyId: min.bodyId } : {}),
    ...(impactKinematics && path.heat ? { heat: Object.fromEntries(["peakHeat", "burnoutProbability", "expectedBurnouts", "condition"]
      .filter(key => path.heat[key] !== undefined).map(key => [key, path.heat[key]])) } : {}),
    ...(bodyId ? { alertBodyId: bodyId } : {}) };
  if (SurfaceAvoidance.isImpact(path.failure?.code)) {
    const impactAt = path.failure.time ?? path.failure.at ?? null, impactBodyId = path.failure.bodyId ?? min?.bodyId ?? null;
    const point = path.points.at(-1), body = impactKinematics && packet.bodies.find(b => b.id === impactBodyId);
    const pose = body && Number.isFinite(impactAt) && S.bodyPose(packet.bodies, body.id, impactAt);
    return { ...row, status: path.failure.code === "EXPECTED_SURFACE_LOSS" && (!bodyId || bodyId === impactBodyId ||
      own.systems?.surfaceAvoidance === false) ? "waived" : "impact", impactAt, impactBodyId,
      ...(pose ? { impactSpeedKmS: Math.hypot(point.vx - pose.vx, point.vy - pose.vy) } : {}) };
  }
  if (min && min.clearanceKm < requiredKm) return { ...row, status: "margin" };
  // A non-surface failure or a short forecast leaves later geometry unforecast: not evidence of safety.
  const gameEnd = result.stopReason === "simulated-time-limit";
  if (path.failure || !gameEnd && end < start + span - 1e-6)
    return { ...row, status: "unavailable", reason: path.failure?.code || "forecast-shorter-than-horizon" };
  return { ...row, status: "clear", ...(gameEnd ? { coveredTo: "simulated-time-limit" } : {}) };
}
// An impacting path reaches zero clearance at first contact. Negative chord penetration is a
// forecast-step artifact, not a useful preference for an earlier hit; compare time/speed next.
function compareSurfaceForecasts(a, b) {
  const score = f => [
    f.status === "clear" || f.status === "margin" ? 2 : f.status === "impact" ? 1 : 0,
    f.status === "impact" ? 0 : f.minClearanceKm ?? -Infinity,
    f.status === "impact" ? f.impactAt ?? -Infinity : 0,
    f.status === "impact" ? -(f.impactSpeedKmS ?? Infinity) : 0,
  ];
  const x = score(a), y = score(b);
  for (let i = 0; i < x.length; i++) if (Math.abs(x[i] - y[i]) > 1e-8 || x[i] !== y[i] && (!Number.isFinite(x[i]) || !Number.isFinite(y[i])))
    return x[i] > y[i] ? 1 : -1;
  return 0;
}
// `emergency:false` omits emergency-power candidates where the rules or engine cannot execute them.
function surfaceEscape(packet, { own = packet.own, bodyId, heading, closingSpeed, braking, requiredKm = 0, emergency = true } = {}) {
  const span = 600, options = { own, horizon: span, requiredKm, bodyId, impactKinematics: true };
  const baseline = surfaceForecast(packet, options);
  const duration = Math.min(120, Math.max(5, closingSpeed / Math.max(1e-9, braking) + 3));
  const body = packet.bodies.find(b => b.id === bodyId), S = activeSystem();
  const pose = body && S.bodyPose(packet.bodies, body.id, packet.time);
  const velocityHeading = pose ? Math.atan2(pose.vy - own.vy, pose.vx - own.vx) : heading;
  const courses = [...new Set([0, Math.PI / 8, -Math.PI / 8, Math.PI / 4, -Math.PI / 4,
    3 * Math.PI / 8, -3 * Math.PI / 8, Math.PI / 2, -Math.PI / 2].map(offset => heading + offset).concat(velocityHeading)
    .map(course => Math.atan2(Math.sin(course), Math.cos(course))))];
  let best = null, evaluated = 0;
  for (const emergencyPower of emergency ? [false, true] : [false]) for (const course of courses) {
    const flight = { mode: "burn", heading: course, power: 1, duration, ...(emergencyPower ? { emergencyPower: true } : {}) };
    const forecast = surfaceForecast(packet, { ...options, flight });
    evaluated++;
    if (!["impact", "clear", "margin"].includes(forecast.status) ||
        forecast.status !== "impact" && !forecast.coveredTo && forecast.horizonSeconds < span - 1e-6) continue;
    if (evaluated === 1 && forecast.status === "clear" && compareSurfaceForecasts(forecast, baseline) >= 0)
      return { flight, forecast, baseline, evaluated, improves: compareSurfaceForecasts(forecast, baseline) > 0, bestEffort: false };
    if (!best || compareSurfaceForecasts(forecast, best.forecast) > 0) best = { flight, forecast };
  }
  if (!best) return { baseline, evaluated, reason: "surface-forecast-unavailable" };
  const improves = compareSurfaceForecasts(best.forecast, baseline) > 0;
  // Never replace an already better trajectory with a colliding candidate.
  if (compareSurfaceForecasts(best.forecast, baseline) < 0 ||
      best.forecast.status === "impact" && (baseline.status !== "impact" || !improves))
    return { baseline, evaluated, reason: "standing-flight-is-best-effort" };
  return { ...best, baseline, evaluated, improves, bestEffort: best.forecast.status === "impact" };
}
function sameTimedFlight(own, flight, time) {
  if (!flight || !Number.isFinite(flight.duration) || !Number.isFinite(own.flight?.startedAt) ||
      time >= own.flight.startedAt + flight.duration - 1e-8 ||
      ["failed", "complete"].includes(own.flightProgress?.status)) return false;
  const { startedAt, ...current } = own.flight;
  return isDeepStrictEqual(current, flight);
}
// `validate` rejects a candidate the hull's current hardware cannot fly (thrown with a CAPTAIN_* code and
// bindingReason), so a hold is never offered that command validation would refuse at application.
function recovery(packet, { own = packet.own, reason = "Prior flight failed public-surface clearance.", preferred, validate = () => {} } = {}) {
  const candidates = [preferred].flat().filter(Boolean);
  const bodies = own.layer === 0 ? (packet.bodies || []).filter(b =>
    [b.x, b.y, b.radius].every(Number.isFinite)).sort((a, b) =>
    Math.hypot(own.x - a.x, own.y - a.y) - a.radius -
    (Math.hypot(own.x - b.x, own.y - b.y) - b.radius) || String(a.id).localeCompare(String(b.id))) : [];
  for (const body of bodies.slice(0, 2)) {
    const dx = own.x - body.x, dy = own.y - body.y, r = Math.max(1, Math.hypot(dx, dy));
    const speed = Math.hypot(own.vx - (body.vx || 0), own.vy - (body.vy || 0));
    const margin = Math.max(80, speed * speed / (2 * Math.max(.001, own.acceleration || .1)) + 20);
    for (const scale of [1, 1.5]) {
      const radius = Math.max(r, body.radius + (own.radius || 1) + margin) * scale;
      candidates.push({ mode: "station", bodyId: body.id, offset: { x: dx / r * radius, y: dy / r * radius },
        positionTolerance: 25, velocityTolerance: 1 });
    }
  }
  if (!bodies.length) candidates.push({ mode: "waypoint",
    point: { x: own.x, y: own.y, vx: 0, vy: 0, layer: own.layer }, positionTolerance: 25, velocityTolerance: 1 });
  candidates.push({ mode: "coast" });
  const blocked = [];
  for (const flight of candidates) {
    try {
      const { path } = flightExposure(packet, { mode: "admission", flight, own, validate, minHorizon: 600 });
      return { flight, state: { status: "holding", reason, bodyId: flight.bodyId ?? null,
        forecast: "public-body-clear", horizonSeconds: 600, ...(blocked.length ? { blocked: [...new Set(blocked)] } : {}),
        ...(path?.surfaceClearance ? { clearance: path.surfaceClearance } : {}),
        recovery: "Inspect flight; preview_draft a replacement, validate_draft, then seal_draft. Hold does not rejoin the mission or guarantee combat safety." } };
    } catch (error) {
      if (error.code !== "CAPTAIN_SURFACE_SAFETY" && !(error.bindingReason && String(error.code || "").startsWith("CAPTAIN_"))) throw error;
      blocked.push(error.bindingReason);
    }
  }
  return { flight: { mode: "coast" }, state: { status: "needs-orders", reason,
    forecast: "unavailable", blocked: [...new Set(blocked)],
    recovery: "No forecast-clear hold found. Core surface braking remains active; preview_draft a body-clear replacement and seal it." } };
}
// Completed sequence legs are not flown again. A moving waypoint keeps its original physical target
// when fresh guidance restarts the active leg at the return epoch.
function remainingFlight(saved, time) {
  const root = saved.flight, progress = saved.progress;
  const index = root.mode === "sequence" ? progress?.index ?? 0 : 0;
  const legs = clone(root.mode === "sequence" ? root.legs.slice(index) : [root]);
  const start = root.mode === "sequence" ? progress?.startedAt ?? root.startedAt : root.startedAt;
  if (!legs.length) return { mode: "coast" };
  for (const leg of legs) {
    delete leg.startedAt;
    delete leg.fromLayer;
    delete leg._formation;
    delete leg._group;
    if (leg.onFailure !== undefined) leg.onFailure -= index;
  }
  if (legs[0].mode === "waypoint" && Number.isFinite(start)) {
    legs[0].point.x += legs[0].point.vx * (time - start);
    legs[0].point.y += legs[0].point.vy * (time - start);
  }
  if (Number.isFinite(legs[0].duration) && Number.isFinite(start))
    legs[0].duration = Math.max(.05, legs[0].duration - Math.max(0, time - start));
  return root.mode === "sequence" ? { mode: "sequence", legs } : legs[0];
}
function continuingRoute(saved, time) {
  const { flight, progress } = saved;
  if (flight.mode === "sequence") {
    if (progress?.status === "complete") {
      const last = flight.legs.at(-1);
      return ["orbit", "rendezvous", "waypoint", "station"].includes(last.mode) ? last : { mode: "coast" };
    }
    if (progress?.status === "failed") {
      const fallback = flight.legs[progress.index]?.onFailure;
      return fallback == null ? { mode: "coast" } :
        remainingFlight({ flight, progress: { index: fallback, startedAt: time } }, time);
    }
  }
  return remainingFlight(saved, time);
}
const { captureReadiness } = CaptureGeometry;
function flightExposure(packet, { mode, own = packet.own, flight, orders = { flight }, restoreFlightState,
  validate = () => {}, objective, bounded = false, minHorizon = 0, geometry = true, projectedWorld } = {}) {
  if (!["admission", "continuation", "return"].includes(mode) ||
      mode === "continuation" && !restoreFlightState || mode === "admission" && restoreFlightState)
    throw new TypeError("Flight exposure requires an explicit admission, continuation, or return mode.");
  flight = orders.flight;
  validate(flight, restoreFlightState);
  const remaining = restoreFlightState && continuingRoute(restoreFlightState, packet.time);
  if (mode === "return" && objective === undefined) {
    const route = remaining || flight;
    objective = (route.mode === "sequence" ? route.legs : [route])
      .find(l => l.bodyId && ["capture", "rendezvous", "orbit", "station"].includes(l.mode));
  }
  const capture = mode === "return" && objective && (own.inventory || []).some(m => m.type === "capture" && m.hp > 0 &&
    (objective.mode === "capture" || m.mission?.bodyId === objective.bodyId || m.captureState?.flight?.bodyId === objective.bodyId));
  const path = check(packet, orders, { own, minHorizon: capture ? Math.max(600, minHorizon) : minHorizon,
    restoreFlightState, remaining, geometry, projectedWorld }) ??
    (bounded ? standingPath(packet, { own, guidance: restoreFlightState,
    ...(!restoreFlightState ? { flight } : {}), horizon: horizon(remaining || flight) }) : null);
  const proof = capture ? captureReadiness(path, objective.bodyId) : null;
  if (capture && proof.status !== "validated") {
    const { final, continuity } = proof;
    throw Object.assign(new Error("Body clearance does not establish a capture-eligible return."),
      { code: "CAPTAIN_CAPTURE_RETURN", bindingReason: "capture-return-geometry-not-established",
        issues: [{ code: "CAPTURE_RETURN_GEOMETRY", field: "return.captureGeometry", bodyId: objective.bodyId,
          ...(final ? { residual: { final, continuity } } : {}),
          actual: proof.regainedAt, limit: "capture geometry regained without later loss through forecast end" }] });
  }
  return { path, proof };
}
function returnPlan(packet, { own = packet.own, saved, validate = () => {}, authority, bounded = false } = {}) {
  const S = activeSystem();
  const flight = S.authoredFlight(saved.flight), fresh = remainingFlight(saved, packet.time), attempts = [];
  const candidates = [{ variant: "restore", flight, restore: saved },
    { variant: "restart-guidance", flight: fresh }];
  const legs = fresh.mode === "sequence" ? fresh.legs : [fresh];
  const objective = legs.find(l => l.bodyId && ["capture", "rendezvous", "orbit", "station"].includes(l.mode));
  const friendly = legs.at(-1)?.mode === "rendezvous" && legs.at(-1).shipId;
  if (objective && !legs.some(l => ["translate", "crash-translate", "breach-intercept", "strike"].includes(l.mode)))
    candidates.push({ variant: "orbit-then-objective", requires: ["sequence", "orbit"], flight: { mode: "sequence", legs: [
      { mode: "orbit", bodyId: objective.bodyId, timeout: 600 },
      ...clone(legs.slice(legs.indexOf(objective))).map(l => ({ ...l, timeout: l.timeout ?? 85800 / legs.length }))] } });
  const capture = objective && (own.inventory || []).some(m => m.type === "capture" && m.hp > 0 &&
    (objective.mode === "capture" || m.mission?.bodyId === objective.bodyId || m.captureState?.flight?.bodyId === objective.bodyId));
  if (capture) {
    const body = packet.bodies?.find(b => b.id === objective.bodyId);
    if (body && own.layer === 0) {
      const pose = S.bodyPose(packet.bodies, body.id, packet.time);
      const dx = own.x - pose.x, dy = own.y - pose.y, radius = Math.hypot(dx, dy);
      const stationRadius = body.radius + Math.min(80, (packet.public?.rules?.captureAltitude ?? 160) / 2);
      if (radius > 0) candidates.push({ variant: "capture-station-repair", requires: ["station"], flight: {
        mode: "station", bodyId: body.id, offset: { x: dx * stationRadius / radius, y: dy * stationRadius / radius },
        positionTolerance: 5, velocityTolerance: 1 } });
    }
    const orbit = {
      mode: "orbit", bodyId: objective.bodyId, altitude: Math.min(80, (packet.public?.rules?.captureAltitude ?? 160) / 2),
    };
    const timed = authority?.flightModes?.includes("sequence");
    candidates.push({ variant: "capture-orbit-repair", requires: timed ? ["sequence", "orbit"] : ["orbit"],
      flight: timed ? { mode: "sequence", legs: [{ ...orbit, timeout: 600 }] } : orbit });
  }
  for (const candidate of candidates) {
    try {
      const denied = candidate.requires?.find(mode => authority && !authority.flightModes?.includes(mode));
      if (denied) throw Object.assign(new Error("Return detour exceeds delegated flight authority."),
        { code: "CAPTAIN_AUTHORITY", bindingReason: `flight-authority:${denied}` });
      const { path, proof } = flightExposure(packet, { mode: "return", own, flight: candidate.flight, restoreFlightState: candidate.restore,
        validate, objective: objective ?? null, bounded });
      const reunion = friendly ? Commands.rendezvousForecast(path, friendly, packet.public?.rules,
        { jointHullCoverage: false }) : null;
      const regainedAt = capture ? proof.regainedAt : reunion ? reunion.completedDwellAt :
        path?.captureApproach?.orbitArrival?.epoch ?? null;
      const forecast = { status: "validated", variant: candidate.variant, evaluatedAt: packet.time,
        horizonSeconds: path?.points?.length ? path.points.at(-1).time - packet.time : null,
        objectiveBodyId: objective?.bodyId ?? null, ...(friendly ? { objectiveShipId: friendly, rendezvous: reunion } : {}),
        regain: capture ? "capture-geometry" : friendly ? "friendly-rendezvous-dwell" : "guidance",
        regainedAt, regainSeconds: regainedAt === null ? null : regainedAt - packet.time,
        ...(capture ? { geometryProof: { ...proof,
          qualification: "not established by geometry; saved receiver-local task/evidence still required" } } : {}),
        regainStatus: regainedAt === null ? "not-established-within-horizon" : "forecast",
        contest: own.extraction?.blockedByOpposing ? "delivered-local-interference; continued contest unknown" : "unknown",
        clocks: candidate.variant === "restore" ? "saved" : "fresh-guidance; completed legs omitted; excavation retained, broken coupling restarts",
        assumptions: "Own unchanged surviving hardware, public ephemerides and delivered constant-velocity estimates. Geometry is not qualification, occupancy, future contest or combat survival." };
      forecast.resumes = CaptainSchema.resumeSummary(own,
        candidate.restore || { flight: candidate.flight }, forecast);
      attempts.push({ variant: candidate.variant, status: "clear" });
      return Object.defineProperty({ chosen: candidate, attempts, forecast }, "path", { value: path });
    } catch (error) {
      if (!error.bindingReason && !String(error.code || "").startsWith("CAPTAIN_") && error.code !== "INVALID_COMMAND") throw error;
      const issue = error.issues?.[0];
      attempts.push({ variant: candidate.variant, status: "blocked", reason: error.bindingReason || error.code,
        ...(error.forecastCause ? { cause: error.forecastCause } : {}),
        ...(issue ? { issue: Object.fromEntries(["code", "path", "field", "time", "at", "bodyId", "actual", "limit", "residual",
          "positionError", "velocityError"].filter(k => issue[k] !== undefined).map(k => [k, clone(issue[k])])) } : {}) });
    }
  }
  const body = objective && (packet.bodies || []).find(b => b.id === objective.bodyId);
  const geometry = body && own.layer === 0 ? { bodyId: body.id,
    altitudeKm: +(Math.hypot(own.x - body.x, own.y - body.y) - body.radius).toFixed(1),
    speedResidualKmS: +CaptureGeometry.speedResidual(own, body, body).toFixed(2),
    limits: { altitudeKm: packet.public?.rules?.captureAltitude ?? 160, speedResidualKmS: packet.public?.rules?.captureSpeed ?? 8 } } : null;
  return { chosen: null, attempts, geometry, forecast: { status: "blocked", evaluatedAt: packet.time,
    objectiveBodyId: objective?.bodyId ?? null, regain: capture ? "capture-geometry" : "guidance", regainedAt: null, regainSeconds: null,
    recovery: "Inspect the named hardware/guidance failure; preview_draft a replacement from current own state, validate_draft, then seal_draft. Missing propulsion needs physical repair, not another return retry." } };
}
// Both the escape and its return/continuing hold are forecast from own/public geometry.
function evasionPlan(packet, { heading, duration = 60, power = 1, own = packet.own, headings, validate = () => {}, saved,
  authority, returnDelaySeconds = duration, admit = () => {}, requireThreatRelief = true, closingThreat = false, beamOnly = false,
  budget } = {}) {
  own = { ...own, acceleration: own.acceleration ?? packet.own.acceleration };
  const blocked = [];
  const standing = requireThreatRelief || budget ? standingPath(packet, { own,
    horizon: Math.max(duration + 120, budget?.maxAwaySeconds || 0) }) : null;
  let fallback, budgetFailure, benefitFailure;
  for (const course of headings || [heading, heading + Math.PI / 2, heading - Math.PI / 2, heading + Math.PI]) {
    const burn = { mode: "burn", heading: Math.atan2(Math.sin(course), Math.cos(course)), power, duration };
    try {
      const path = flightExposure(packet, { mode: "admission", flight: burn, own, validate }).path ??
        standingPath(packet, { own, flight: burn, horizon: duration });
      const end = path?.points?.at(-1) || { ...own,
        x: own.x + own.vx * duration + .5 * (own.acceleration || 0) * power * Math.cos(course) * duration ** 2,
        y: own.y + own.vy * duration + .5 * (own.acceleration || 0) * power * Math.sin(course) * duration ** 2,
        vx: own.vx + (own.acceleration || 0) * power * Math.cos(course) * duration,
        vy: own.vy + (own.acceleration || 0) * power * Math.sin(course) * duration };
      const S = activeSystem(), time = packet.time + duration;
      const after = { ...packet, time, bodies: (packet.bodies || []).map(b => ({ ...b, ...S.bodyPose(packet.bodies, b.id, time) })) };
      const endpoint = S.planningEndpoint(own, end);
      let returnPacket = after, returnOwn = endpoint, coast;
      if (saved && returnDelaySeconds > duration) {
        const wait = returnDelaySeconds - duration;
        const coastFlight = { mode: "sequence", legs: [{ mode: "coast", duration: wait }] };
        coast = flightExposure(after, { mode: "admission", flight: coastFlight, own: endpoint }).path ??
          standingPath(after, { own: endpoint, flight: coastFlight, horizon: wait });
        if (!coast?.points?.length) throw Object.assign(new Error("Delayed return geometry is unavailable."),
          { code: "CAPTAIN_SURFACE_SAFETY", bindingReason: "delayed-return-unavailable" });
        returnOwn = S.planningEndpoint(endpoint, coast.points.at(-1));
        returnPacket = { ...after, time: packet.time + returnDelaySeconds, bodies: (packet.bodies || [])
          .map(b => ({ ...b, ...S.bodyPose(packet.bodies, b.id, packet.time + returnDelaySeconds) })) };
      }
      const rejoin = saved && returnPlan(returnPacket, { own: returnOwn, saved, authority, bounded: !!budget, validate: (flight, restore) => {
        const w = planningWorld(returnPacket, returnOwn);
        if (restore) return S.validateMissionContinuation(w, w.ships[0], restore, "flight");
        try { S.validateCommands(w, w.ships[0].side, { groups: [{ shipIds: [own.id], flight }] }, { assess: false }); }
        catch (error) {
          if (error.code !== "INVALID_COMMAND") throw error;
          throw Object.assign(error, { code: "CAPTAIN_INVALID_FLIGHT", bindingReason: error.issues?.[0]?.code || error.code });
        }
      } });
      const hold = recovery(after, { own: endpoint });
      if (hold.state.forecast !== "public-body-clear") continue;
      const flight = { mode: "sequence", legs: [burn, { ...hold.flight, timeout: 86400 - duration }] };
      const { path: clearance } = flightExposure(packet, { mode: "admission", flight, own,
        minHorizon: Math.min(86400, duration + 600) });
      const measured = requireThreatRelief ? saved ? { points: [...(path?.points || []), ...(coast?.points || [])] } :
        clearance ?? standingPath(packet, { own, flight, horizon: duration + 120 }) : null;
      let benefitPath = measured;
      if (requireThreatRelief && rejoin?.chosen && returnDelaySeconds < duration + 120) {
        const restored = rejoin.chosen.restore;
        const tail = rejoin.path ?? standingPath(returnPacket, { own: returnOwn, guidance: restored,
          ...(!restored ? { flight: rejoin.chosen.flight } : {}), horizon: duration + 120 - returnDelaySeconds });
        if (tail?.points?.length) benefitPath = { points: [
          ...(measured?.points || []).filter(p => p.time < returnPacket.time), ...tail.points] };
      }
      const threatRelief = requireThreatRelief ?
        CaptainSchema.escapeRank(burn, packet, benefitPath, standing, { closingThreat, beamOnly }).admission : null;
      if (threatRelief) threatRelief.returnBranch = saved ? "validated return at forecast check; earlier quiet return remains conditional" :
        "continuing public-body hold; no scheduled objective return";
      if (threatRelief && threatRelief.status !== "admitted")
        throw Object.assign(new Error("Escape does not improve the delivered-threat geometry by the stated margin."),
          { code: "CAPTAIN_SURFACE_SAFETY", bindingReason: threatRelief.reason, detail: threatRelief });
      const maneuver = { basis: "Conditional lifecycle; future hardware loss/commands/continued fire are unknown; revalidate at return.",
        departure: { at: packet.time, until: time, flight: burn },
        ...(coast ? { wait: { at: time, until: returnPacket.time, flight: { mode: "coast" } } } : {}),
        exit: { at: returnPacket.time, policy: saved ? "revalidate-saved-flight" : "public-surface-hold",
          flight: clone(rejoin?.chosen?.flight || saved?.flight || hold.flight),
          ...(saved ? { resumes: rejoin?.forecast.resumes || CaptainSchema.resumeSummary(returnOwn, saved, rejoin?.forecast),
            ...(rejoin?.chosen?.restore ? { progress: clone(saved.progress ?? null) } : {}) } : {}),
          fallback: clone(hold.flight), fallbackWhen: "return rejected: revalidate hold; newer flight cancels restoration and retains its own route/clocks" } };
      const plan = { flight, burn, continuation: hold.flight, maneuver,
        ...(rejoin ? { return: rejoin.forecast, returnAttempts: rejoin.attempts } : {}),
        returnCheckAt: packet.time + returnDelaySeconds,
        forecast: { status: "public-body-clear", horizonSeconds: duration + 600, ...(threatRelief ? { threatRelief } : {}),
        assumptions: "Own state and public ephemerides; return rechecked after burn, unchanged surviving hardware, no combat-safety guarantee." } };
      if (budget) {
        plan.objectiveCost = evasionObjectiveCost({ ...packet, own }, plan);
        plan.admission = boundedReturnAdmission({ ...packet, own }, plan, budget, {
          standing, paths: [path, coast, rejoin?.path].filter(Boolean) });
      }
      admit(plan);
      if (!saved || rejoin.chosen) return plan;
      if (rejoin.forecast.regain === "capture-geometry")
        throw Object.assign(new Error("No capture-eligible return was forecast for this escape."),
          { code: "CAPTAIN_SURFACE_SAFETY", bindingReason: "capture-return-not-established" });
      fallback ||= plan;
    } catch (error) {
      if (!["CAPTAIN_SURFACE_SAFETY", "CAPTAIN_EVASION_BUDGET"].includes(error.code)) throw error;
      if (error.code === "CAPTAIN_EVASION_BUDGET") budgetFailure ||= error;
      if (error.detail?.policy === "delivered-escape-benefit-v1") benefitFailure ||= error;
      blocked.push(error.bindingReason);
    }
    function boundedReturnAdmission(packet, plan, limits, { standing, paths }) {
      const reject = (field, actual, limit, reason = field) => {
        throw Object.assign(new Error(`Bounded evade-and-return refused: ${reason}. Standing orders retained.`),
          { code: "CAPTAIN_EVASION_BUDGET", bindingReason: `evasion-budget:${reason}`, field, actual, limit });
      };
      if (plan.return?.status !== "validated") reject("return", null, "validated saved route/site", "return-not-established");
      const cost = plan.objectiveCost, end = cost.returnETA;
      for (const [field, actual] of [["maxBurnSeconds", plan.burn.duration], ["maxPower", plan.burn.power],
        ["maxAwaySeconds", cost.awaySeconds], ...cost.objectives.flatMap(x =>
          [["maxCouplingLossSeconds", x.couplingLostSeconds], ["maxObjectiveDelaySeconds", x.objectiveDelaySecondsUpperBound]])]) {
        if (!Number.isFinite(actual)) reject(field, null, limits[field], "objective-cost-unavailable");
        if (actual > limits[field]) reject(field, actual, limits[field]);
      }
      const points = paths.flatMap(p => p.points || []).filter(p => p.time <= end);
      const reference = standing?.points || [], initial = packet.time;
      const at = (rows, t) => {
        const right = rows.findIndex(p => p.time >= t);
        if (right < 0 || !rows[right] || rows[right].time > t && right === 0) return null;
        if (rows[right].time === t) return { ...rows[right], span: 0 };
        const a = rows[right - 1], b = rows[right];
        if (a.layer !== b.layer) return null;
        const f = (t - a.time) / (b.time - a.time);
        return { x: a.x + f * (b.x - a.x), y: a.y + f * (b.y - a.y), layer: a.layer,
          span: b.time - a.time, coast: a.mode === "coast" && b.mode === "coast" };
      };
      // Requested sample spacing never changes native integration steps. Bound each original chord's
      // interpolation error, including long coast steps, rather than assuming a one-second physics step.
      const allPoints = paths.flatMap(p => p.points || []).sort((a, b) => a.time - b.time);
      for (const rows of [allPoints, reference]) if (rows.some(p =>
        ![p.x, p.y, p.time, p.layer].every(Number.isFinite)))
        reject("maxDisplacementKm", null, limits.maxDisplacementKm, "route-coverage-unavailable");
      const times = [...new Set([initial, end, ...points.map(p => p.time),
        ...reference.filter(p => p.time >= initial && p.time <= end).map(p => p.time)])].sort((a, b) => a - b);
      const acceleration = packet.own.acceleration;
      if (!Number.isFinite(acceleration) || acceleration < 0)
        reject("maxDisplacementKm", null, limits.maxDisplacementKm, "motion-envelope-unavailable");
      const gravity = packet.own.layer === 0 ? (packet.bodies || []).reduce((n, b) => n + b.mu / b.radius ** 2, 0) : 0;
      if (!Number.isFinite(gravity)) reject("maxDisplacementKm", null, limits.maxDisplacementKm, "motion-envelope-unavailable");
      let displacement = 0, last;
      for (const t of times) {
        const own = at(allPoints, t), base = at(reference, t);
        if (!own || !base || own.layer !== base.layer || own.layer !== packet.own.layer)
          reject("maxDisplacementKm", null, limits.maxDisplacementKm, "route-coverage-unavailable");
        const distance = Math.hypot(own.x - base.x, own.y - base.y);
        let envelope = 0;
        if (last) for (const rows of [allPoints, reference]) {
          const mid = at(rows, (t + last.at) / 2);
          if (!mid) reject("maxDisplacementKm", null, limits.maxDisplacementKm, "route-coverage-unavailable");
          envelope += (gravity + (mid.coast ? 0 : 1.5 * acceleration)) * mid.span ** 2 / 8;
        }
        displacement = Math.max(displacement, distance, last ? Math.max(distance, last.distance) + envelope : 0);
        last = { at: t, distance };
      }
      if (displacement > limits.maxDisplacementKm) reject("maxDisplacementKm", displacement, limits.maxDisplacementKm);
      const heats = [...packet.own.inventory.filter(m => m.type === "drive" && m.hp > 0).map(m => m.heat ?? 0),
        ...paths.map(p => p.heat?.peakHeat ?? 0)];
      if (!heats.every(Number.isFinite)) reject("maxHeat", null, limits.maxHeat, "heat-coverage-unavailable");
      const heat = Math.max(0, ...heats);
      if (heat > limits.maxHeat) reject("maxHeat", heat, limits.maxHeat);
      const surfacePaths = paths.filter(p => p.points?.some(point => point.layer === 0));
      const clearances = surfacePaths.map(p => p.surfaceClearance?.km);
      if (clearances.some(c => !Number.isFinite(c))) reject("minClearanceKm", null, limits.minClearanceKm, "clearance-coverage-unavailable");
      const clearance = clearances.length ? Math.min(...clearances) : null;
      if (clearance !== null && clearance < limits.minClearanceKm) reject("minClearanceKm", clearance, limits.minClearanceKm);
      return { status: "admitted", policy: "bounded-evade-return-v1", limits: { ...limits },
        actual: { awaySeconds: cost.awaySeconds, maxDisplacementUpperKm: displacement, peakHeat: heat,
          minClearanceKm: clearance, through: end },
        basis: "Deviation from the undisturbed saved route until forecast return, conservatively bounded across native sample spans. " +
          "Heat/clearance cover complete forecast segments (may overestimate cost). Captures retain excavation and lose unfinished coupling. " +
          "Own unchanged hardware, public terrain and delivered threat estimates only; no survival guarantee. Rechecked at trigger and return." };
    }
  }
  if (fallback) return fallback;
  if (budgetFailure) throw Object.assign(budgetFailure, { blocked });
  if (benefitFailure) throw Object.assign(benefitFailure, { blocked });
  throw Object.assign(new Error("No body-clear evasion with a continuing hold was forecast."),
    { code: "CAPTAIN_SURFACE_SAFETY", bindingReason: "surface-continuation-unavailable", blocked });
}
function evasionObjectiveCost(packet, plan) {
  const work = CaptainSchema.objectiveWork(packet.own, packet.time);
  const regain = plan.return?.regainedAt ?? (!work.length && !plan.return?.objectiveBodyId && !plan.return?.objectiveShipId ? plan.returnCheckAt : null);
  const away = Number.isFinite(regain) ? Math.max(0, regain - packet.time) : null;
  const deadline = packet.public?.timeLimit ?? packet.public?.rules?.simulatedTimeLimit ?? packet.public?.rules?.timeLimit;
  const objectives = work.map(x => {
    const known = [x.excavation, x.requiredExcavation, x.coupling, x.requiredCoupling].every(Number.isFinite);
    const coupling = known ? Math.max(0, x.coupling) : null;
    const remaining = known ? x.remainingWorkSeconds : null;
    const delay = Number.isFinite(away) && coupling !== null ? away + coupling : null;
    const slack = Number.isFinite(deadline) && remaining !== null ? deadline - packet.time - remaining : null;
    return { bodyId: x.bodyId, couplingLostSeconds: coupling, excavationPauseSecondsUpperBound: away,
      contestAttendanceLostSecondsUpperBound: away, objectiveDelaySecondsUpperBound: delay,
      conditionalCompletionAt: remaining === null ? null : packet.time + remaining,
      slackBeforeSeconds: slack, slackAfterSeconds: slack !== null && delay !== null ? slack - delay : null };
  });
  return { returnETA: regain, awaySeconds: away, objectives,
    basis: "Latest forced-return check, then own/public body-clear return forecast. Own work may pause throughout absence; unfinished coupling restarts. Delivered allies may continue independently. Future contest, hardware loss and survival remain unknown." };
}
function withdrawalPlan(packet, flight, spec, { validate = () => {}, admit = () => {}, headings = [flight.heading], pending,
  own = packet.own, closingThreat = false, requireThreatRelief = true } = {}) {
  if (pending && !pending.flight)
    throw Object.assign(new Error("Projected return status lacks the saved flight/progress needed for a new physical forecast."),
      { code: "CAPTAIN_RETURN_PREVIEW", bindingReason: "saved-return-provenance-unavailable" });
  const limits = CaptainSchema.returnLimits(spec);
  const bounded = Object.keys(limits).length > 0, gates = CaptainSchema.returnSpec(spec);
  const startedAt = pending?.startedAt ?? packet.time, elapsed = Math.max(0, packet.time - startedAt);
  const maximum = Math.min((gates?.maxAwaySeconds ?? flight.duration) - elapsed,
    pending?.forceReturnAt === undefined ? Infinity : pending.forceReturnAt - packet.time);
  const ceiling = Math.max(1, Math.min(maximum, (limits.maxPauseSeconds ?? Infinity) - elapsed,
    (limits.maxContestExposureSeconds ?? Infinity) - elapsed, (limits.maxObjectiveDelaySeconds ?? Infinity) - elapsed,
    limits.returnBy === undefined ? Infinity : limits.returnBy - packet.time));
  const delays = bounded ? [...new Set([ceiling, Math.min(ceiling, flight.duration),
    Math.min(ceiling, Math.max(1, flight.duration / 2))])].sort((a, b) => b - a) : [maximum];
  let failure;
  const reject = (field, actual, limit, reason = field) => {
    throw Object.assign(new Error("No selected withdrawal forecast fits the delegated objective limit."),
      { code: "CAPTAIN_EVASION_BUDGET", bindingReason: `return-budget:${reason}`, field: `return.${field}`, actual, limit });
  };
  if (maximum <= 0) reject("forceReturnAt", packet.time, packet.time + maximum, "return-due");
  if (limits.maxCouplingLossSeconds !== undefined)
    for (const work of CaptainSchema.objectiveWork(packet.own, packet.time)) {
      if (!Number.isFinite(work.coupling)) reject("maxCouplingLossSeconds", null, limits.maxCouplingLossSeconds, "objective-cost-unavailable");
      if (work.coupling > limits.maxCouplingLossSeconds)
        reject("maxCouplingLossSeconds", work.coupling, limits.maxCouplingLossSeconds);
    }
  for (const delay of delays) {
    try {
      const plan = evasionPlan(packet, { heading: flight.heading, headings,
        duration: Math.min(flight.duration, delay), power: flight.power, own,
        saved: pending || activeSystem().continuingGuidance(own, { includeWork: false }),
        authority: packet.standingOrders?.authority, validate, returnDelaySeconds: delay, closingThreat, requireThreatRelief, admit(candidate) {
          if (bounded && candidate.return?.status !== "validated")
            reject("returnForecast", null, "validated saved-task return", "return-not-established");
          const cost = evasionObjectiveCost(packet, candidate);
          if (pending) {
            cost.awaySeconds = Number.isFinite(cost.returnETA) ? Math.max(0, cost.returnETA - startedAt) : null;
            const initial = new Map((pending.objectiveCost?.objectives || []).map(x => [x.bodyId, x]));
            cost.objectives = [...new Set([...initial.keys(), ...cost.objectives.map(x => x.bodyId)])].map(bodyId => {
              const current = cost.objectives.find(x => x.bodyId === bodyId), original = initial.get(bodyId), x = original || current;
              const coupling = [original, current].filter(Boolean).every(row => Number.isFinite(row.couplingLostSeconds)) ?
                Math.max(original?.couplingLostSeconds ?? 0, current?.couplingLostSeconds ?? 0) : null;
              const delay = Number.isFinite(cost.awaySeconds) && coupling !== null ? cost.awaySeconds + coupling : null;
              return { ...x, couplingLostSeconds: coupling, excavationPauseSecondsUpperBound: cost.awaySeconds,
                contestAttendanceLostSecondsUpperBound: cost.awaySeconds, objectiveDelaySecondsUpperBound: delay,
                slackAfterSeconds: Number.isFinite(x.slackBeforeSeconds) && delay !== null ? x.slackBeforeSeconds - delay : null };
            });
          }
          candidate.objectiveCost = cost;
          for (const [field, actual] of [["maxPauseSeconds", cost.awaySeconds],
            ["returnBy", cost.returnETA]]) if (limits[field] !== undefined) {
            if (!Number.isFinite(actual)) reject(field, null, limits[field], "return-not-established");
            if (actual > limits[field] + 1e-8) reject(field, actual, limits[field]);
          }
          for (const objective of cost.objectives) for (const [field, actual] of [
            ["maxCouplingLossSeconds", objective.couplingLostSeconds],
            ["maxContestExposureSeconds", objective.contestAttendanceLostSecondsUpperBound],
            ["maxObjectiveDelaySeconds", objective.objectiveDelaySecondsUpperBound]]) if (limits[field] !== undefined) {
            if (!Number.isFinite(actual)) reject(field, null, limits[field], "objective-cost-unavailable");
            if (actual > limits[field] + 1e-8) reject(field, actual, limits[field]);
          }
          if (bounded) candidate.admission = { status: "within-delegated-forecast-budget", limits: { ...limits },
            meaning: "Upper-bound own pause, coupling reset and lost contest attendance; future opposing progress/occupation unknown. Damage or failed guidance can invalidate the admitted return." };
          admit(candidate);
        } });
      plan.returnTiming = { authoredBurnSeconds: flight.duration, effectiveBurnSeconds: plan.burn.duration,
        burnEndsAt: packet.time + plan.burn.duration, forceReturnAt: plan.returnCheckAt,
        objectiveReturnBy: gates?.returnBy ?? null, forecastRegainAt: plan.objectiveCost.returnETA,
        forecastRegainKind: plan.return?.objectiveBodyId ? plan.return.regain : "saved-flight-restoration",
        scope: "Burn end, latest return attempt and forecast saved-task geometry are distinct clocks; quiet/shield gates can return earlier." };
      return plan;
    } catch (error) {
      if (error.code !== "CAPTAIN_EVASION_BUDGET") throw error;
      failure ||= error;
    }
  }
  throw Object.assign(failure, { attemptedReturnDelays: delays });
}
function payloadEvasionPlan(packet, response, { heading, own = packet.own, validate = () => {}, pending, requireThreatRelief = true } = {}) {
  const c = response.payloadDefense, authority = packet.standingOrders?.authority, budget = authority?.evasion;
  let evaluated;
  const reject = (field, actual, limit, reason = field) => { throw Object.assign(new Error("The escape exceeds its delegated forecast budget."),
    { code: "CAPTAIN_EVASION_BUDGET", bindingReason: `evasion-budget:${reason}`, field: `authority.evasion.${field}`, actual, limit,
      ...(evaluated ? { returnForecast: evaluated.return, objectiveCost: evaluated.objectiveCost } : {}) }); };
  if (budget && c.evadeSeconds > budget.maxBurnSeconds) reject("maxBurnSeconds", c.evadeSeconds, budget.maxBurnSeconds);
  if (budget && c.power > budget.maxPower) reject("maxPower", c.power, budget.maxPower);
  if (budget) for (const x of CaptainSchema.objectiveWork(packet.own, packet.time)) {
    if (!Number.isFinite(x.coupling)) reject("maxCouplingLossSeconds", null, budget.maxCouplingLossSeconds, "objective-cost-unavailable");
    if (x.coupling > budget.maxCouplingLossSeconds) reject("maxCouplingLossSeconds", x.coupling, budget.maxCouplingLossSeconds);
  }
  const plan = withdrawalPlan(packet, { heading, duration: c.evadeSeconds, power: c.power }, c.return, {
    validate, pending, own, closingThreat: true, requireThreatRelief,
    headings: [heading, heading + Math.PI / 2, heading - Math.PI / 2, heading + Math.PI], admit(candidate) {
      evaluated = candidate;
      const cost = candidate.objectiveCost;
      if (!budget) return;
      if (cost.awaySeconds === null) reject("maxAwaySeconds", null, budget.maxAwaySeconds, "return-not-established");
      if (cost.awaySeconds > budget.maxAwaySeconds) reject("maxAwaySeconds", cost.awaySeconds, budget.maxAwaySeconds);
      for (const objective of cost.objectives) {
        if (objective.couplingLostSeconds === null || objective.objectiveDelaySecondsUpperBound === null)
          reject("maxObjectiveDelaySeconds", null, budget.maxObjectiveDelaySeconds, "objective-cost-unavailable");
        if (objective.couplingLostSeconds > budget.maxCouplingLossSeconds)
          reject("maxCouplingLossSeconds", objective.couplingLostSeconds, budget.maxCouplingLossSeconds);
        if (objective.objectiveDelaySecondsUpperBound > budget.maxObjectiveDelaySeconds)
          reject("maxObjectiveDelaySeconds", objective.objectiveDelaySecondsUpperBound, budget.maxObjectiveDelaySeconds);
      }
      candidate.admission = { status: "within-delegated-forecast-budget", limits: { ...budget },
        ...(Object.keys(CaptainSchema.returnLimits(c.return)).length ?
          { returnLimits: CaptainSchema.returnLimits(c.return) } : {}),
        meaning: "Admission limits, not a guarantee after damage, new threats or failed guidance; returns recheck current physics." };
    } });
  return plan;
}
module.exports = { planningWorld, check, flightExposure, standingPath, captureReadiness, sameTimedFlight, surfaceForecast, surfaceEscape, compareSurfaceForecasts, recovery, evasionPlan,
  payloadEvasionPlan, withdrawalPlan, evasionObjectiveCost, returnPlan, remainingFlight };
