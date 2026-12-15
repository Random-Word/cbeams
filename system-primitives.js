"use strict";

const Parameters = require("./ordinary-parameters.js");
const Physical = require("./module-physics.js");
const OrdinaryRules = require("./ordinary-rules.js");
const Plans = require("./fair-plans.js");

const TAU = Math.PI * 2;
const SIDES = ["a", "b"];
const ownTrailSeconds = 180;
const INTERRUPTS = Object.freeze({
  physicalQuietSeconds: 60, ownChangeBatchSeconds: 10, deliveryAge: 30, evidenceAge: 180, sigma: 3,
});

const Space = (() => {
  const SCALES = Object.freeze([1, 0.25, 0.0625]), APERTURE = 2000;
  const layer = object => object.layer ?? 0, sameLayer = (a, b) => layer(a) === layer(b), scale = n => SCALES[n];
  const GATEWAYS = Object.freeze(Array.from({ length: 8 }, (_, sector) =>
    [[450000, 1000000], [1500000, 2400000], [3250000, 3450000]].flatMap((radii, ring) => radii.map((radius, lower) => {
      const angle = sector * Math.PI / 4;
      return Object.freeze({
        id: `gate-${lower}-${lower + 1}-${ring}-${sector}`, lower, upper: lower + 1,
        anchor: Object.freeze({ x: radius * Math.cos(angle), y: radius * Math.sin(angle) }),
      });
    }))).flat());
  const endpoint = (node, n) => ({ x: node.anchor.x * scale(n), y: node.anchor.y * scale(n), vx: 0, vy: 0, layer: n });
  const destination = (node, n) => n === node.lower ? node.upper : n === node.upper ? node.lower : null;
  const nodes = () => GATEWAYS;
  const gateways = (n, context) => nodes(context).filter(g => destination(g, n) !== null)
    .map(g => ({ ...g, ...endpoint(g, n), toLayer: destination(g, n), aperture: APERTURE }));
  const mapPosition = (state, toLayer) => {
    const ratio = scale(toLayer) / scale(layer(state));
    return { x: state.x * ratio, y: state.y * ratio, vx: state.vx, vy: state.vy, layer: toLayer };
  };
  return { SCALES, APERTURE, GATEWAYS, nodes, layer, sameLayer, scale, endpoint, destination, gateways, mapPosition };
})();

const RULES = Object.freeze({
  version: OrdinaryRules.DEFAULT_VERSION, relicCount: 3, victoryTarget: 2,
  units: Object.freeze({ distance: "km", time: "s", velocity: "km/s", mass: "module mass units" }),
  timeLimits: Object.freeze([21600, 43200, 86400, 172800]),
  layerScales: Space.SCALES, gatewayAperture: Space.APERTURE,
  budget: 125, gatewayLayout: "radial-interleaved-v1", outerRadius: 4000000, arrivalRadius: 3600000, arrivalLayer: 2,
  arrivalSpeed: 240, maxSpeed: Parameters.maxSpeed, maxArrivalSpeed: Parameters.maxSpeed,
  bodyOrbitPolicy: "hierarchical-kepler-v1", gravityPolicy: "hierarchical-kepler-v1",
  arrivalHalfWidth: Math.PI / 4,
  lightSpeed: Parameters.c, minimumCommanderWindow: Parameters.minimumCommanderWindow, strategicTurn: 900, maxStrategicTurn: 3600,
  engagementRange: 2000, engagementHorizon: 120, captureAltitude: 160, captureSpeed: 8,
  looseCaptureRange: 100, looseCaptureSpeed: 1, captureDwell: 300, excavationDwell: 3600, looseCaptureDwell: 20, orbitAltitude: 80,
  excavationContest: "Opposing eligible active extractors at the same site block unfinished excavation; one eligible side works at unit rate. Departure resumes work; extra modules add capacity, not rate. Tied opposing coupling has no tiebreak.",
  buriedStrength: 50, extractionStrength: 200000000, surveyDwell: 120, surveyResolution: 2000,
  beaconInterval: 15, triangulationBaseline: 20000, assemblyDefaultGroups: 8,
  dockRange: 1, dockSpeed: .1, dockDwell: 10,
  maxFlightLegs: 16, maxFlightHorizon: 86400,
  fixedPlanningWindow: 600, flybyLookahead: 600, maxMidWindowWakes: 3,
  emergencyPower: Object.freeze({
    multiplier: Physical.DRIVE.emergencyMultiplier, heatRate: Physical.DRIVE.heatRate,
    coolingTime: Physical.DRIVE.coolingTime, hazardCoefficient: Physical.DRIVE.hazardCoefficient,
    noisePolicy: Physical.DRIVE.noisePolicy,
  }),
  evasion: Object.freeze({ interval: 6, minBurn: 2, maxBurn: 4, burnStep: .5, noisePolicy: "evasive-jink-v1" }),
});

const COSTS = Object.freeze(Object.fromEntries(Object.entries(Plans.MODULE_COSTS).filter(([key]) => key !== "quantum-endpoint")));
const SENSOR = Parameters;
const { law } = OrdinaryRules;
const FUSE_POLICY = law.defaultFusePolicy;
const DECEPTION_OCCLUSION_POLICY = "public-surface-deception-occlusion-v1";
const matchLaw = () => law;
const isSyncMark = (time, width) => Math.abs(time - Math.round(time / width) * width) < 1e-6;

const flightCatalogues = new WeakMap();
function bodyById(bodies, id) {
  const catalogue = flightCatalogues.get(bodies);
  if (catalogue) return bodies[catalogue.index.get(id)];
  for (const body of bodies) if (body.id === id) return body;
}

function bodyPose(bodies, id, time, out = {}) {
  const catalogue = flightCatalogues.get(bodies), i = catalogue?.index.get(id);
  if (i !== undefined) {
    const p = catalogue.posesAt(time)[i];
    out.x = p.x; out.y = p.y; out.vx = p.vx; out.vy = p.vy;
    return out;
  }
  const body = bodyById(bodies, id);
  if (!body) throw new Error("Unknown celestial body.");
  if (!body.parentId) out.x = out.y = out.vx = out.vy = 0;
  else {
    bodyPose(bodies, body.parentId, time, out);
    const n = TAU / body.period * body.direction, a = body.phase + n * time;
    out.x += body.orbitRadius * Math.cos(a); out.y += body.orbitRadius * Math.sin(a);
    out.vx -= body.orbitRadius * n * Math.sin(a); out.vy += body.orbitRadius * n * Math.cos(a);
  }
  return out;
}

function flightEphemeris(bodies) {
  const index = new Map();
  for (let i = 0; i < bodies.length; i++) if (!index.has(bodies[i].id)) index.set(bodies[i].id, i);
  const parents = bodies.map(body => body.parentId ? index.get(body.parentId) : -1);
  if (parents.includes(undefined)) return bodyPose;
  const rates = bodies.map(body => TAU / body.period * body.direction);
  const order = [], ordered = new Set();
  function visit(i) {
    if (ordered.has(i)) return;
    if (parents[i] !== -1) visit(parents[i]);
    ordered.add(i); order.push(i);
  }
  for (let i = 0; i < bodies.length; i++) visit(i);
  // Private, borrowed poses for the start, midpoint and end of an RK4
  // step, its swept checks and nearby guidance probes. None are published.
  const epochs = Array.from({ length: 8 }, () => ({
    time: NaN, rows: bodies.map(() => ({ x: 0, y: 0, vx: 0, vy: 0 })),
  }));
  let next = 0, latest = epochs[0];
  const posesAt = time => {
    if (latest.time === time) return latest.rows;
    for (const epoch of epochs) if (epoch.time === time) {
      latest = epoch;
      return epoch.rows;
    }
    let slot = epochs[next++ % epochs.length];
    // A swept check borrows two consecutive rows, even on a cache miss.
    if (slot === latest) slot = epochs[next++ % epochs.length];
    latest = slot;
    latest.time = time;
    const rows = latest.rows;
    for (const i of order) {
      if (parents[i] === -1) continue;
      const { phase, orbitRadius } = bodies[i], parent = rows[parents[i]], rate = rates[i];
      const angle = phase + rate * time, c = Math.cos(angle), s = Math.sin(angle), pose = rows[i];
      pose.x = parent.x + orbitRadius * c; pose.y = parent.y + orbitRadius * s;
      pose.vx = parent.vx - orbitRadius * rate * s; pose.vy = parent.vy + orbitRadius * rate * c;
    }
    return rows;
  };
  const poseAt = (source, id, time) => {
    const i = index.get(id);
    if (i === undefined || source !== bodies) return bodyPose(source, id, time);
    return posesAt(time)[i];
  };
  poseAt.posesAt = posesAt;
  // Only the detached forecast owns an invariant body catalogue. Public
  // caller arrays may be reordered, replaced or extended in place.
  flightCatalogues.set(bodies, { index, posesAt });
  return poseAt;
}

function publicEphemeris(bodies) {
  const epochs = new Map(), byId = new Map(bodies.map(body => [body.id, body]));
  let latestTime, latestPoses;
  return function cachedPose(source, id, time) {
    let poses = time === latestTime ? latestPoses : epochs.get(time);
    if (!poses) {
      if (epochs.size >= 32) epochs.delete(epochs.keys().next().value);
      epochs.set(time, poses = new Map());
    }
    latestTime = time; latestPoses = poses;
    let pose = poses.get(id);
    if (!pose) {
      const body = byId.get(id);
      if (!body) throw new Error("Unknown celestial body.");
      if (!body.parentId) pose = { x: 0, y: 0, vx: 0, vy: 0 };
      else {
        const parent = cachedPose(bodies, body.parentId, time), n = TAU / body.period * body.direction, a = body.phase + n * time;
        pose = {
          x: parent.x + body.orbitRadius * Math.cos(a), y: parent.y + body.orbitRadius * Math.sin(a),
          vx: parent.vx - body.orbitRadius * n * Math.sin(a), vy: parent.vy + body.orbitRadius * n * Math.cos(a),
        };
      }
      poses.set(id, pose);
    }
    return pose;
  };
}

const sensingEphemerides = new WeakMap(), sensingSources = new WeakMap();
function sensingBodyPose(w, id, time) {
  let poseAt = sensingEphemerides.get(w.bodies);
  if (!poseAt) sensingEphemerides.set(w.bodies, poseAt = publicEphemeris(w.bodies));
  return poseAt(w.bodies, id, time);
}
function attachSensingSources(w, histories, origin = 0) {
  if (histories) sensingSources.set(w, { histories, origin });
  else sensingSources.delete(w);
}

function authoredFlight({ startedAt, fromLayer, _formation, _formationMembers, _group, ...flight }) {
  if (flight.mode === "sequence") flight.legs = flight.legs.map(authoredFlight);
  return flight;
}

function continuingGuidance(ship, { includeWork = true } = {}) {
  const {
    flight, flightProgress: progress, interceptPlan, translationFailure, friendlyArrival, captureTarget,
    captureCancellations, captureBinding, captureSince, captureProgress, looseCaptureTarget, extraction, captureLegCompletion,
  } = ship;
  return {
    flight, progress, interceptPlan, translationFailure, friendlyArrival, captureTarget, captureCancellations,
    ...(includeWork && { captureWork: { captureBinding, captureSince, captureProgress, looseCaptureTarget, extraction, captureLegCompletion } }),
  };
}

module.exports = {
  TAU, SIDES, ownTrailSeconds, INTERRUPTS, Space, RULES, COSTS, SENSOR,
  FUSE_POLICY, DECEPTION_OCCLUSION_POLICY,
  matchLaw, isSyncMark,
  bodyById, bodyPose, flightEphemeris, publicEphemeris, sensingEphemerides, sensingSources,
  sensingBodyPose, attachSensingSources, authoredFlight, continuingGuidance,
};
