"use strict";
const { activeIntent } = require("./replays.js");
const { privateProjection } = require("./replay-render.cjs");
const { projectFacings } = require("./replay-facings.cjs");
const { ownView: patternView } = require("./pattern-instance.js");
const { ownView: strikeView } = require("./pattern-strike.js");
const { createSampler, discontinuityEvent, recentEvents, visibleEvent, privateReplayEvent, createEffectsCollector } = require("./replay-sampling.cjs");
const { cloneJSON } = require("./json-snapshot.js");
const pick = (value, fields) => Object.fromEntries(fields.filter(k => value[k] !== undefined)
  .map(k => [k, value[k] === null || typeof value[k] !== "object" ? value[k] : cloneJSON(value[k])]));
const shipFields = ["id", "side", "name", "x", "y", "vx", "vy", "layer", "alive", "hp", "mass",
  "acceleration", "modules", "flight", "flightProgress", "extraction", "docking", "carryingRelic",
  "cargoCount", "cargoCapacity", "systems", "shieldBank", "laserBank"];
const moduleFields = ["id", "type", "hp", "maxHp", "alive", "cargo", "mission", "actuationGroup", "charge", "nextFire", "capacity"];
const physicalRelics = (game, w) => game.relics ? game.relics(w) : w.relic ? [w.relic] : [];
const carried = (game, w, ship) => game.carriedRelics ? game.carriedRelics(w, ship) :
  physicalRelics(game, w).filter(r => r.kind === "carried" && r.carrierId === ship.id);
const scores = w => w.objectives?.score ? { ...w.objectives.score } :
  { a: w.phase === "complete" && w.winner === "a" ? 1 : 0, b: w.phase === "complete" && w.winner === "b" ? 1 : 0 };
function renderShip(ship) {
  const view = pick(ship, shipFields);
  if (view.systems?.sensor) delete view.systems.sensor.excludeFromFusion;
  return { ...view, inventory: (ship.inventory || []).map(m => pick(m, moduleFields)) };
}
function renderRelic(relic) {
  const channel = value => value && { ...pick(value, ["fix", "identification", "settlement"]),
    bearings: cloneJSON((value.bearings || []).slice(-16)) };
  return { anchored: { ...channel(relic.anchored), fixes: cloneJSON(relic.anchored?.fixes ||
      (relic.fix?.kind === "body" ? [relic.fix] : [])) },
    mobile: { tracks: (relic.mobile?.tracks || (relic.mobile?.fix ? [{ id: "delivered-mobile", ...relic.mobile }] : []))
      .map(t => ({ id: t.id, ...channel(t) })) },
    ownCargo: (relic.ownCargo || (relic.location?.kind === "own-carrier" ? [relic.location] : [])).map(slot => ({ ...slot })),
    signalState: relic.signalState };
}
function privateSnapshot(game, w, side, tacticalFrame, truthShips, profile) {
  const facade = { ...w, __replayRender: true, history: {}, ...(tacticalFrame ? { tacticalFrame } : {}),
    intel: { a: { ...w.intel.a }, b: { ...w.intel.b } } };
  const projected = privateProjection(game, w, side, truthShips, tacticalFrame);
  let obs = projected;
  if (!obs) {
    profile.metrics.observeCalls++;
    obs = profile.measure("observeMs", () => game.observe(facade, side));
  }
  const patternInstances = projected ? patternView(w, side) : obs.patternInstances;
  const strikePlans = w.strikes ? strikeView(w, side) : undefined;
  return { ships: projected ? obs.own : obs.own.map(s => renderShip({ ...s, layer: s.layer ?? 0,
    cargoCount: s.cargoCount ?? carried(game, w, s).length, cargoCapacity: s.cargoCapacity ?? game.moduleCount(s, "capture") })),
    contacts: obs.contacts.map(c => pick(c, ["id", "kind", "x", "y", "vx", "vy",
    "layer", "epoch", "deliveredAt", "receivedAt", "positionSigma", "covariance", "bearing", "bearingSigma", "receiverX", "receiverY",
    "ownerId", "sensorSourceId", "stale", "crossFix", "channel", "observationId", "bands"])),
    ...(obs.publicRelicSites ? { publicRelicSites: obs.publicRelicSites.map(site => ({ ...site })) } : {}),
    ...(obs.clock ? { clock: cloneJSON(obs.clock) } : {}),
    ...(patternInstances?.length ? { patternInstances } : {}),
    ...(strikePlans?.length ? { strikePlans } : {}),
    relic: renderRelic(obs.relic), outcome: cloneJSON(obs.outcome), events: recentEvents(w.events, w.time, side) };
}
function snapshot(game, w, tacticalFrame, profile, acceptedTurn) {
  const common = { time: w.time, turn: acceptedTurn ?? w.turn, phase: w.phase,
    ...(acceptedTurn === undefined ? {} : { acceptedTurn }),
    ...(w.signalPropagation ? { signalPropagation: w.signalPropagation } : {}),
    ...(w.signalStrategy ? { signalStrategy: w.signalStrategy } : {}),
    score: scores(w),
    bodies: w.bodies.map(b => ({ id: b.id, name: b.name, radius: b.radius, ...game.bodyPose(w.bodies, b.id, w.time) })),
  };
  const truthShips = w.ships.map(s => renderShip({ ...s, layer: game.Space ? game.Space.layer(s) : s.layer ?? 0, modules: game.modules(s),
    mass: game.mass(s), acceleration: game.acceleration(s),
    // Engines mark module liveness and idle laser clocks differently by integration
    // mode; derive liveness from hp and report a ready laser as ready now.
    inventory: s.inventory.map(m => ({ ...m, alive: m.hp > 0, ...(Number.isFinite(m.nextFire) ? { nextFire: Math.max(w.time, m.nextFire) } : {}),
      cargo: carried(game, w, s).some(r => r.moduleId === m.id) })),
    carryingRelic: carried(game, w, s).length > 0,
    cargoCount: carried(game, w, s).length, cargoCapacity: game.moduleCount(s, "capture") }));
  const a = privateSnapshot(game, w, "a", tacticalFrame, truthShips, profile), b = privateSnapshot(game, w, "b", tacticalFrame, truthShips, profile);
  for (const view of [a, b]) view.events = view.events.filter(e => (e.time ?? 0) <= w.time).slice(-16);
  return { a: { ...common, ...a }, b: { ...common, ...b },
    truth: { ...common, mode: w.mode, ...(a.publicRelicSites ? { publicRelicSites: a.publicRelicSites } : {}),
      ...(a.clock ? { clock: a.clock } : {}),
      ...((a.patternInstances || b.patternInstances) ? { patternInstances: [...(a.patternInstances || []), ...(b.patternInstances || [])] } : {}),
      ...((a.strikePlans || b.strikePlans) ? { strikePlans: [...(a.strikePlans || []), ...(b.strikePlans || [])] } : {}),
      outcome: a.outcome, ships: truthShips, contacts: [], relics: physicalRelics(game, w).map(r => {
      const pose = game.relicPose(w, w.time, r);
      return { ...pick(r, ["kind", "bodyId", "moduleId", "carrierId"]), ...(pose ? pick(pose, ["x", "y", "layer"]) : {}) };
    }), events: recentEvents(w.events, w.time) } };
}

// Both live capture and pinned reconstruction use this exact projection and cadence.
// Only the authoritative world is registered; forecast clones cannot enter it.
function createFrameSampler({ game, world, facingCapture, onFrame, onEvent = () => {}, onEffect = () => {},
  profile = { metrics: { observeCalls: 0, snapshots: 0 }, measure: (_, fn) => fn() }, segment = false }) {
  const sampler = createSampler({ contactsOf: game.__replayRead?.contactsOf });
  const effects = createEffectsCollector(), flights = new Map(), transitionsByShip = new Map();
  const recentDerived = { a: [], b: [], truth: [] };
  let revision = 0, facingFrame, derived = [], count = 0, rolloutTurn;
  function event(value) {
    // Stopped-match archives let viewers switch sides; private doctrine notes stay in player reports.
    if (privateReplayEvent(value)) return;
    if (discontinuityEvent(value)) revision++;
    onEvent(cloneJSON(value), false);
  }
  function derivedEvent(value) {
    derived.push(value); onEvent(value, true);
    for (const side of ["a", "b", "truth"]) if (side === "truth" || visibleEvent(value, side)) {
      recentDerived[side].push(value);
      if (recentDerived[side].length > 16) recentDerived[side].shift();
    }
  }
  function prime(w) {
    world = w;
    sampler.consider(w, true, revision);
    for (const ship of w.ships.filter(s => s.alive && s.inventory.length)) {
      flights.set(ship.id, activeIntent(ship).mode);
      const transitions = ship.flightProgress?.transitions || [];
      transitionsByShip.set(ship.id, { count: transitions.length, lastTime: transitions.at(-1)?.time });
    }
  }
  function sample(w, forced = false, tacticalFrame = null) {
    if (world && world !== w) return;
    if (!world) { world = w; w.events.forEach(event); }
    if (tacticalFrame) facingFrame = tacticalFrame;
    if (facingFrame && w.engagement?.originTime + facingFrame.time !== w.time) facingFrame = null;
    if (tacticalFrame) for (const effect of effects.accept(tacticalFrame, w.ships, w.time)) onEffect(effect);
    const decision = profile.measure("signatureMs", () => sampler.consider(w, forced, revision));
    if (!decision) return;
    if (++count > 100000) throw new Error("Replay exceeds the 100,000-frame safety bound. No frames published.");
    derived = [];
    for (const ship of w.ships.filter(s => s.alive && s.inventory.length)) {
      const mode = activeIntent(ship).mode, previous = flights.get(ship.id);
      if (previous && previous !== mode) derivedEvent({ time: w.time, type: "flight-mode-change",
        side: ship.side, shipId: ship.id, from: previous, to: mode });
      flights.set(ship.id, mode);
      const transitions = ship.flightProgress?.transitions || [], previousTransitions = transitionsByShip.get(ship.id);
      const from = previousTransitions && transitions[previousTransitions.count - 1]?.time === previousTransitions.lastTime ?
        previousTransitions.count : 0;
      for (const transition of transitions.slice(from)) derivedEvent({ time: transition.time, type: "flight-leg-complete",
        side: ship.side, shipId: ship.id, legIndex: transition.index, mode: transition.mode });
      transitionsByShip.set(ship.id, { count: transitions.length, lastTime: transitions.at(-1)?.time });
    }
    if (tacticalFrame && game.Combat?.materializeFrame)
      tacticalFrame = game.Combat.materializeFrame(tacticalFrame);
    profile.metrics.snapshots++;
    // Fixed planning increments an internal window counter, then restores the
    // commander turn at the boundary. Publish the latter throughout execution.
    const acceptedTurn = w.decisionCadence === "fixed-planning" ? rolloutTurn ?? w.turn : undefined;
    const frame = profile.measure("snapshotMs", () => projectFacings(snapshot(game, w, tacticalFrame, profile, acceptedTurn),
      game, w, tacticalFrame || facingFrame, facingCapture));
    for (const side of ["a", "b", "truth"]) {
      if (segment) frame[side]._replayDerived = derived;
      else frame[side].events = [...frame[side].events, ...recentEvents(recentDerived[side], w.time, side)]
        .sort((a, b) => a.time - b.time).slice(-16);
      frame[side].boundary = decision.boundary;
    }
    onFrame(frame);
  }
  return { sample, event, prime, beginAdvance: w => { rolloutTurn = w.turn; },
    clear: () => { rolloutTurn = undefined; effects.clear(); },
    release() {
      world = null; facingFrame = rolloutTurn = undefined; effects.clear(); flights.clear(); transitionsByShip.clear(); derived = [];
      for (const events of Object.values(recentDerived)) events.length = 0;
    },
    clearFacing: () => { facingFrame = null; },
    combat: (chunk, origin) => effects.begin(chunk, origin) };
}
module.exports = { snapshot, scores, pick, createFrameSampler };
