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
    [450000, 1500000, 3250000].flatMap((radius, ring) => [0, 1].map(lower => {
      const angle = sector * Math.PI / 4 + lower * Math.PI / 8;
      radius += lower * (ring === 2 ? -20000 : 20000);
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
  units: { distance: "km", time: "s", velocity: "km/s", mass: "module mass units" },
  timeLimits: Object.freeze([21600, 43200, 86400, 172800]),
  layerScales: Space.SCALES, gatewayAperture: Space.APERTURE,
  budget: 125, gatewayLayout: "intercalated-v2", outerRadius: 4000000, arrivalRadius: 3600000, arrivalLayer: 2,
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
  fixedPlanningWindow: 600, flybyLookahead: 600,
  emergencyPower: Object.freeze({
    multiplier: Physical.DRIVE.emergencyMultiplier, heatRate: Physical.DRIVE.heatRate,
    coolingTime: Physical.DRIVE.coolingTime, hazardCoefficient: Physical.DRIVE.hazardCoefficient,
    noisePolicy: Physical.DRIVE.noisePolicy,
  }),
  evasion: Object.freeze({ interval: 6, minBurn: 2, maxBurn: 4, burnStep: .5, noisePolicy: "evasive-jink-v1" }),
});

const COSTS = Object.freeze(Object.fromEntries(Object.entries(Plans.MODULE_COSTS).filter(([key]) => key !== "quantum-endpoint")));
const SENSOR = Parameters;
const SPECTRAL_RULES_VERSION = 18;
const FUSE_POLICY = "strike-armed-v1";
const DECEPTION_OCCLUSION_POLICY = "public-surface-deception-occlusion-v1";

function storedRulesVersion(w) { return w?.rules?.version ?? w?.rulesVersion ?? 0; }
function matchLaw(w) { return OrdinaryRules.forVersion(storedRulesVersion(w)) ?? OrdinaryRules.legacy; }
function spectral(w) { return storedRulesVersion(w) >= SPECTRAL_RULES_VERSION; }
function fusePolicy(w) { return spectral(w) ? w.rules?.fusePolicy ?? "closest-approach-v1" : null; }
function deceptionOcclusion(w) { return spectral(w) ? w.rules?.deceptionOcclusionPolicy ?? null : null; }

function bodyById(bodies, id) {
  for (const body of bodies) if (body.id === id) return body;
}

function bodyPose(bodies, id, time, out = {}) {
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

function authoredFlight({ startedAt, fromLayer, _formation, _group, ...flight }) {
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
  SPECTRAL_RULES_VERSION, FUSE_POLICY, DECEPTION_OCCLUSION_POLICY,
  storedRulesVersion, matchLaw, spectral, fusePolicy, deceptionOcclusion,
  bodyById, bodyPose, publicEphemeris, sensingEphemerides, sensingSources,
  sensingBodyPose, attachSensingSources, authoredFlight, continuingGuidance,
};
