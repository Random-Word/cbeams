"use strict";
const Primitives = require("./system-primitives.js");
const Combat = require("./combat-model.js");
const ContactTargeting = require("./contact-targeting.js");
const Parameters = require("./ordinary-parameters.js");
const { syncFlightProgress } = require("./mission-ledger.cjs");
const PatternFlight = require("./pattern-flight.js");
const Bubbles = require("./fleet-contact-bubbles.js");
const Fleet = require("./fleet-intelligence.js");
const EndConditions = require("./end-conditions.js");
const FireControlFeedback = require("./fire-control-feedback.js");
const battles = new WeakMap();
const strikeReceiptTypes = new Set(["kill", "blast", "module-destroyed", "surface-absorbed", "fire", "fire-withheld", "target-unresolved", "engaged-interposer", "shield", "damage", "light-received", "drive-burnout", "warhead-armed", "warhead-fuse-miss"]);
// Read-only live replay observer (replay-live-hooks.cjs); see system-model.js.
const liveReplay = (w, method, ...args) => globalThis[Symbol.for("cbeams.liveReplayHooks")]?.dispatch(w, method, ...args);
function guidanceShip(ship, S, detach = true) {
  const { captain, captainReview, nextFleetReport, receiverIdentityCounters, flightLayers, missionLayers,
    captureLegCompletion, patternSlot, patternDeparture, ...physical } = Fleet.withoutIntel(ship);
  if (detach) physical.inventory = physical.inventory.map(m => {
    const { missionLayers, taskLayers, syncedLaserLayers, ...record } = m;
    return record;
  });
  return detach ? S.clone(physical) : physical;
}
function physicalModule(m) {
  const { captureState, missionOwners, missionLayers, taskLayers, syncedLaserLayers, ...physical } = m;
  return Combat.copyPublication(physical);
}
function importModules(ship, modules) {
  let current = physicalInventories.get(ship);
  if (!current || current.inventory !== ship.inventory || current.modules.size !== ship.inventory.length ||
      ship.inventory.some(m => current.modules.get(m.id) !== m))
    physicalInventories.set(ship, current = { inventory: ship.inventory,
      modules: new Map(ship.inventory.map(m => [m.id, m])) });
  const unchanged = modules.length === ship.inventory.length &&
    modules.every((module, i) => module.id === ship.inventory[i].id);
  const inventory = unchanged ? ship.inventory : [];
  for (const module of modules) {
    const owned = current.modules.get(module.id) || {};
    for (const key of Object.keys(owned)) if (!systemModuleFields.has(key) && !Object.hasOwn(module, key)) delete owned[key];
    for (const key of Object.keys(module)) if (!systemModuleFields.has(key)) owned[key] = module[key];
    if (!unchanged) inventory.push(owned);
  }
  if (!unchanged) {
    current.inventory = inventory;
    current.modules = new Map(inventory.map(m => [m.id, m]));
  }
  return inventory;
}
const physicalInventories = new WeakMap(), systemModuleFields = new Set(
  ["captureState", "missionOwners", "missionLayers", "taskLayers", "syncedLaserLayers"]);
function templateConfig(seed) {
  function fleet(side) {
    return { id: side, name: side, units: [{ id: `${side}-template`, modules: { drive: 1 },
      offset: { x: 0, y: 0 }, approachAngle: 0, doctrine: "coast", objective: true }], budgetPoints: 1, reportLink: "em" };
  }
  const a = fleet("a"), b = fleet("b");
  return Combat.createFairScenario(a, b, { seed, duration: 120, attackBudgetPoints: b.budgetPoints, sampleInterval: 0.5 });
}
const WARHEAD_CONFIG = Object.freeze({ proximityRange: Parameters.proximityRange, proximityArmingDelay: Parameters.proximityArmingDelay });
function laserConfig(config) {
  return Object.fromEntries(["laserPower", "pulseDuration", "laserCadence"]
    .map(key => [key, config?.[key] ?? Parameters[key]]));
}
function groupSpec(ship, S, templates, origin) {
  const team = ship.side === "a" ? "friendly" : "enemy";
  const body = S.clone(templates.find(body => body.team === team));
  Object.assign(body, { id: ship.id, hullMass: ship.hullMass, signature: ship.signature, radius: ship.radius,
    layer: S.Space.layer(ship), layerSegment: ship.layerSegment ?? 0, x: ship.x, y: ship.y, vx: ship.vx, vy: ship.vy, heading: ship.heading ?? 0,
    alive: ship.alive !== false, modules: ship.inventory.map(physicalModule),
    receiverIdentityCounters: S.clone(ship.receiverIdentityCounters ?? { contacts: 0, observations: 0, scans: 0 }),
    orders: S.clone(ship.systems), controller: { type: "coast", cadence: 0.05, parameters: {} },
    initialNextFire: ship.laserNextFire - origin,
    initialShield: { capacity: ship.shieldBank, lastHit: ship.shieldLastHit - origin }, objective: false });
  body.orders.navigation = { mode: "coast", heading: 0, power: 1, duration: 120, targetId: null };
  delete body.deceptionTargetId;
  body.deceptionMode = body.orders.deceiver.effect;
  if (body.modules.some(module => module.type === "deceiver")) body.deceptionTargetId =
    body.orders.deceiver.signalTargetId === "self" ? body.id : body.orders.deceiver.signalTargetId;
  return body;
}
function entryModuleHistories(w, S) {
  return Object.fromEntries(Object.entries(w.moduleHistory || {}).map(([id, history]) => [id, history.map(point => {
    const p = S.clone(point);
    return { ...p, team: p.side === "a" ? "friendly" : "enemy",
      deceptionGroups: (p.effects || []).map((g, i) => ({ ...g,
        ...(g.autoLoads ? { autoLoads: point.effects[i].autoLoads } : {}),
        targetId: g.signalTargetId === "self" ? p.groupId : g.signalTargetId })) };
  })]));
}
function makeConfig(w, S, { seedModuleHistories = true } = {}) {
  const config = templateConfig(w.seed), budget = S.rulesFor(w).budget;
  if (w.signalPropagation) config.signalPropagation = w.signalPropagation;
  if (w.signalStrategy) config.signalStrategy = w.signalStrategy;
  Object.assign(config, S.SENSOR, {
    seed: w.seed, hazardSeed: S.hazardSeed(w), duration: 300, dt: 0.05, sampleInterval: 0.5,
    weaponsFreeAt: 0, ownShieldBlocksFire: true, moduleGroups: true });
  config.bearingAssociation = "scan-rate-v1";
  const rulesVersion = w.rules?.version ?? w.rulesVersion;
  const radio = w.fleetRadio ||= { pending: [], published: {} };
  radio.originIds ||= [];
  for (const id of w.ships.map(h => h.id).sort()) if (!radio.originIds.includes(id)) radio.originIds.push(id);
  config.observationOriginIds = radio.originIds;
  config.rulesVersion = rulesVersion;
  {
    Fleet.settleBubbles(w);
    config.contactBubbles = Bubbles.copy({ ...w.contactBubbles, groups: [] });
    config.bubbleEpoch = 0;
  }
  config.spectralLaw = S.matchLaw().spectralLaw.id;
  config.fusePolicy = S.matchLaw().defaultFusePolicy;
  const templates = S.clone(config.bodies); config.bodies = [];
  const pictures = new Set();
  config.contactSeeds = [];
  for (const ship of w.ships.filter(s => s.alive)) {
    const picture = Fleet.contactsOf(ship);
    if (!picture || pictures.has(picture)) continue;
    pictures.add(picture);
    config.contactSeeds.push({ receiverId: ship.id,
      contacts: S.receiverCombatContacts(ship, w.intel[ship.side].contacts, w.time)
        .filter(q => !q.mergedInto && !q.supersededBy && (q.measurement || q._measurement)) });
  }
  config.pendingMeasurements = w.pendingReports.filter(r => r.type === "contact" &&
    w.ships.some(s => s.alive && s.id === r.data.ownerId)).map(r => {
    const { id, ...measurement } = r.data;
    Fleet.reportIdentity(w, w.ships.find(s => s.id === measurement.ownerId), measurement);
    return { ...measurement, receiverId: measurement.ownerId, deliveredAt: r.availableAt,
      channel: measurement.channel ?? (measurement.kind === "track" ? "targeter" : "scout") };
  });
  for (const side of ["a", "b"]) {
    const ships = w.ships.filter(s => s.alive && s.side === side);
    ships.forEach(ship => config.bodies.push(groupSpec(ship, S, templates, 0)));
  }
  for (const [team, side] of [["friendly", "defender"], ["enemy", "attacker"]]) {
    const bodies = config.bodies.filter(b => b.team === team);
    const spentPoints = bodies.reduce((n, b) => n + b.modules.reduce((q, m) => q + S.COSTS[m.type], 0), 0);
    config.resourceLedger[side] = { budgetPoints: budget, spentPoints, unspentPoints: budget - spentPoints,
      bodies: bodies.map(b => ({ id: b.id, hullMass: b.hullMass, moduleMass: b.modules.reduce((n, m) => n + m.mass, 0) })) };
  }
  config.emissionEvents = (w.emissionEvents || []).map(e => ({ ...S.clone(e),
    team: e.side === "a" ? "friendly" : "enemy" }));
  config.engagementOrders = {};
  const detached = S.clone(config);
  if (seedModuleHistories) detached.moduleHistories = entryModuleHistories(w, S);
  return detached;
}
function physicalOrders(orders) {
  const copy = Combat.copyPublication(orders);
  copy.navigation = { mode: "coast", heading: 0, power: 1, duration: 120, targetId: null };
  return copy;
}
async function buildRunner(w, S, runnerCheckpoint = w.engagement.runnerCheckpoint, install = true) {
  if (!runnerCheckpoint && w.time > w.engagement.startTime + 1e-8)
    throw Object.assign(new Error("A complete paused native save is required; input-log reconstruction is developer-only."),
      { code: "SAVE_RUNNER_MISSING" });
  const engagement = w.engagement, control = {
    flights: runnerCheckpoint?.control?.flights || flights(w, S), trace: {} };
  const working = new Map();
  control.captureEmission = id => working.get(id) || 0;
  control.refreshCapture = () => {
    working.clear();
    for (const ship of w.ships) {
      let n = 0;
      for (const m of ship.inventory) if (m.type === "capture" && m.hp > 0 && m.captureState?.extraction?.active) n++;
      if (n) for (const m of ship.inventory)
        if (m.type === "capture" && m.hp > 0 && m.captureState?.extraction?.active)
          working.set(m.id, S.RULES.extractionStrength / n);
    }
  };
  control.refreshCapture();
  const origin = engagement.originTime;
  function transition(body, from, localTime, crashOnly = false, emissions, fromTime) {
    const policy = control.flights[body.id], time = engagement.originTime + localTime;
    if (policy.hold || policy.station) return null;
    const spool = policy.progress?.breachSpool;
    const ship = { ...body, inventory: body.modules, flight: policy.flight,
      friendlyArrival: policy.ship?.friendlyArrival, cargoGuidance: policy.cargoGuidance,
      flightProgress: policy.progress, interceptPlan: policy.interceptPlan, carryingRelic: policy.carryingRelic,
      translationFailure: policy.translationFailure,
      captureReceipts: policy.captureReceipts, captureLegCompletion: policy.captureLegCompletion, flightRevision: policy.flightRevision };
    const result = S.transitionShip(ship, from, time, w.bodies, policy.contacts, policy.fix, crashOnly,
      emissions, fromTime + origin, origin);
    policy.progress = ship.flightProgress;
    policy.interceptPlan = ship.interceptPlan;
    body.translationFailure = policy.translationFailure = ship.translationFailure;
    if (policy.progress && (result || spool !== policy.progress.breachSpool)) {
      body.nextGuidance = localTime;
      (control.trace[body.id] ||= []).push({ time, progress: S.clone(policy.progress) });
    }
    if (!result) return null;
    Object.assign(body, { x: ship.x, y: ship.y, vx: ship.vx, vy: ship.vy,
      alive: ship.alive, hullMass: ship.hullMass, signature: ship.signature, radius: ship.radius,
      layer: ship.layer, layerSegment: ship.layerSegment, lastTranslation: result });
    return result;
  }
  const poseAt = S.publicEphemeris(w.bodies), obstacleEpochs = new Map();
  const gravityCeiling = w.bodies.reduce((sum, b) => sum + (b.mu ? Math.abs(b.mu) / b.radius ** 2 : 0), 0);
  const thrustCeiling = S.Physical.driveForceLimit(1, true);
  const publicObstacles = (start, end, layer = 0) => {
    if (layer !== 0) return [];
    let epoch = obstacleEpochs.get(start);
    if (!epoch) {
      if (obstacleEpochs.size >= 32) obstacleEpochs.delete(obstacleEpochs.keys().next().value);
      obstacleEpochs.set(start, epoch = new Map());
    }
    if (!epoch.has(end)) {
      if (epoch.size >= 32) epoch.delete(epoch.keys().next().value);
      epoch.set(end, w.bodies.map(b => ({ id: b.id, layer: 0, radius: b.radius,
        from: poseAt(w.bodies, b.id, engagement.originTime + start), to: poseAt(w.bodies, b.id, engagement.originTime + end) })));
    }
    return epoch.get(end);
  };
  const guidanceContext = { ...S,
    law: S.matchLaw(),
    receiverLocalContacts: true,
    guidanceCadence: .05,
    SENSOR: { ...S.SENSOR, ...laserConfig(engagement.config),
      proximityRange: S.SENSOR.proximityRange, blastRadius: engagement.config.blastRadius,
      fusePolicy: engagement.config.fusePolicy ?? null } };
  const stationTarget = {}, stationForce = {}, stationPose = {};
  function guidedFlight(body) {
    const policy = control.flights[body.id];
    if (policy?.hold) return policy.hold;
    return policy?.flight?.mode === "sequence" ?
      policy.flight.legs[policy.progress?.index ?? 0] : policy?.flight;
  }
  const bubbleContactReads = new WeakMap();
  const emptyBubbleContacts = ContactTargeting.markBubbleScoped(Object.freeze([]));
  function deliveredContacts(body, contacts, at, revision, autoOnly = false) {
    const policy = control.flights[body.id], source = policy?.contacts || [];
    let scope = bubbleContactReads.get(source);
    if (!scope) bubbleContactReads.set(source, scope = { union: null, autoByLayer: new Map() });
    let union = scope.union;
    const cacheHit = union && union.native === contacts && at >= union.at && at + engagement.originTime < union.until &&
      (!revision || union.token === revision && union.revision === revision.revision);
    let list, quarantined = false;
    if (cacheHit) {
      list = union.contacts;
    } else {
      const byId = new Map();
      let until = Infinity;
      const originAt = at + engagement.originTime;
      for (let i = 0; i < source.length; i++) {
        const q = source[i];
        if (!(q.deliveredAt <= originAt)) {
          if (q.deliveredAt > originAt) until = Math.min(until, q.deliveredAt);
          continue;
        }
        quarantined ||= !!q._fusionExcluded;
        if (!q.supersededBy) byId.set(q.id, q);
      }
      for (let i = 0; i < contacts.length; i++) {
        const q = contacts[i];
        if (q.mergedInto || q.supersededBy) { byId.delete(q.id); continue; }
        quarantined ||= !!q._fusionExcluded;
        const old = byId.get(q.id);
        if (!old || !!q._fusionExcluded !== !!old._fusionExcluded ||
            Combat.contactEvidenceEpoch(q) >= Combat.contactEvidenceEpoch(old)) byId.set(q.id, q);
      }
      list = ContactTargeting.markBubbleScoped([...byId.values()]);
      if (revision) {
        scope.union = union = { token: revision, revision: revision.revision, native: contacts, at, until,
          contacts: list, local: quarantined ? new Map() : null };
        scope.autoByLayer.clear();
      }
    }
    if (autoOnly) {
      const layer = body.layer ?? 0;
      const cached = revision && scope.autoByLayer.get(layer);
      if (cached && at < cached.until) return cached.contacts;
      let found, until = Infinity;
      for (let i = 0; i < list.length; i++) {
        const q = list[i];
        const start = ContactTargeting.autoTrackStart(q, layer);
        if (start > at) until = Math.min(until, start);
        else if (ContactTargeting.preferAutoTrack(q, found, layer, at)) found = q;
      }
      const res = found ? ContactTargeting.markBubbleScoped([found]) : emptyBubbleContacts;
      // The pointing gate rechecks expiry; once the freshest row expires so have all older rows.
      if (revision) scope.autoByLayer.set(layer, { contacts: res, until });
      return res;
    }
    if (!cacheHit && !revision) return quarantined ?
      ContactTargeting.markBubbleScoped(list.filter(q => Fleet.passiveVisible(body, q))) : list;
    if (!union?.local) return list;
    if (!union.local.has(body.id))
      union.local.set(body.id, ContactTargeting.markBubbleScoped(list.filter(q => Fleet.passiveVisible(body, q))));
    return union.local.get(body.id);
  }
  const initialShipById = new Map((engagement.initialShips || []).map(s => [s.id, s]));
  let reconstructing = !!runnerCheckpoint;
  const runner = Combat.createInteractiveRun(runnerCheckpoint || engagement.config.moduleHistories ? engagement.config :
    { ...engagement.config, moduleHistories: entryModuleHistories(w, S) }, {
    startTime: engagement.startTime, systemCoordinates: true,
    ...(S.timeLimitFor?.(w) == null ? {} : { terminalAt: S.timeLimitFor(w) - engagement.originTime }),
    ...(runnerCheckpoint && Number.isFinite(engagement.physicalTerminalAt) ?
      { terminalAt: engagement.physicalTerminalAt - origin } : {}),
    restoreCheckpoint: runnerCheckpoint?.runner,
    captureEmission: control.captureEmission,
    beamRange: S.RULES.engagementRange, retainContacts: true, eventTypes: strikeReceiptTypes, frameHistory: false,
    retainContact: (body, contact) => Combat.contactIsTarget(contact, control.flights[body.id]?.flight),
    publishDiagnostics: false, scopedFrames: true, settlementFrames: true, onOperatorAlarm: alarm => S.operatorAlarm?.(w, alarm),
    truthEnabled: () => !reconstructing && !!S.truthObserver?.(w),
    onTruthEvent(type, at, details, bodies) {
      if (!reconstructing) S.truthObserver?.(w)?.combat(origin + at, type, { ...details, timeOrigin: origin }, bodies);
    },
    terminalOnPhysical(bodies, time) {
      if (reconstructing) return engagement.physicalTerminalAt === origin + time;
      const byId = new Map(bodies.map(body => [body.id, body]));
      const ships = w.ships.map(ship => {
        const body = byId.get(ship.id);
        return body ? { ...ship, ...body, side: ship.side, inventory: body.modules } : ship;
      });
      // This detached verdict only fences physics. SYSTEM publishes the outcome
      // after its complete same-epoch cargo/capture settlement, never mid-cohort.
      const candidate = { ...w, ships, phase: "planning", events: [],
        casualtyLedger: w.casualtyLedger && { ...w.casualtyLedger, modules:
          Object.fromEntries(Object.entries(w.casualtyLedger.modules).map(([id, entry]) => [id, { ...entry }])) } };
      const terminal = EndConditions.adjudicate(candidate, S.COSTS, origin + time);
      if (terminal) engagement.physicalTerminalAt = origin + time;
      return terminal;
    },
    deliveredContacts,
    guidanceUsesOwnedModules: true,
    guidanceAcceptsBubbleContacts: true,
    guidanceUsesContacts: body => {
      const flight = guidedFlight(body);
      return !flight || S.navigationUsesContacts(flight);
    },
    guidanceFriendlyTarget(body) {
      const flight = guidedFlight(body);
      return flight?.mode === "station" ? flight.shipId : undefined;
    },
    guidanceStation(body, parent, time) {
      const policy = control.flights[body.id], flight = policy?.hold || policy?.flight;
      if (flight?.mode !== "station" || !flight.shipId || policy.docking) return false;
      S.friendlyStationForce(body, body.modules, parent, flight, w.bodies, origin + time, 0,
        policy.station ? S.bodyPose : poseAt, stationTarget, stationForce, stationPose, policy.station);
      body.controlForce.fx = stationForce.x;
      body.controlForce.fy = stationForce.y;
      if (flight.emergencyPower && (stationForce.x || stationForce.y)) body.controlEmergency = true;
      else delete body.controlEmergency;
      return true;
    },
    pointingTarget(body, id, time) {
      const pose = S.Space.layer(body) === 0 ? S.publicBodyTarget(w.bodies, id, engagement.originTime + time) : null;
      return pose && { ...pose, epoch: time };
    },
    integrateBody: (state, dt, time, force, mass, maxSpeed) => S.integrate(w.bodies, state, engagement.originTime + time, dt, force, mass, maxSpeed, poseAt),
    fireReachOwnSpeedBound(body) {
      // Unit module mass bounds any remaining/regrouped drive acceleration.
      // SYSTEM clamps endpoint velocity; cover intermediate gravity/thrust velocities too.
      return Math.max(engagement.config.maxSpeed, Math.hypot(body.vx, body.vy)) +
        (engagement.config.dt || .05) * (gravityCeiling + thrustCeiling);
    },
    obstacles: publicObstacles,
    targetingObstacles: (start, end, layer, beam) =>
      S.publicBeamObstacles(w.bodies, origin + start, origin + end, layer, beam, poseAt),
    guidanceController(packet) {
      const policy = control.flights[packet.own.id], source = initialShipById.get(packet.own.id) || policy.ship;
      const systems = policy.systems || source.systems;
      const baseShip = { ...source, ...packet.own, systems, flightProgress: policy.progress,
        friendlyArrival: policy.ship?.friendlyArrival, cargoGuidance: policy.cargoGuidance,
        interceptPlan: policy.interceptPlan, carryingRelic: policy.carryingRelic,
        captureReceipts: policy.captureReceipts,
        captureLegCompletion: policy.captureLegCompletion,
        flightRevision: policy.flightRevision,
        docking: policy.docking,
        inventory: packet.own.inventory };
      const ship = packet.defended ? Fleet.withFriendly(baseShip, packet.defended) : baseShip;
      const flight = policy.hold || policy.flight, time = engagement.originTime + packet.time;
      const contacts = [];
      if (S.navigationUsesContacts(flight)) {
        const local = ContactTargeting.isBubbleScoped(packet.tracks) ?
          packet.tracks : deliveredContacts(packet.own, packet.tracks, packet.time);
        const leg = guidedFlight(packet.own);
        for (let i = 0; i < local.length; i++) if (S.Space.sameLayer(ship, local[i]) ||
          leg?.mode === "breach-intercept" && S.Space.layer(local[i]) === leg.toLayer) contacts.push(local[i]);
        const contactIds = new Set();
        for (let i = 0; i < contacts.length; i++) contactIds.add(contacts[i].id);
        for (let i = 0; i < policy.contacts.length; i++) {
          const old = policy.contacts[i];
          if (time - old.epoch < 180 && !contactIds.has(old.id)) {
            contacts.push(old); contactIds.add(old.id);
          }
        }
        ContactTargeting.markBubbleScoped(contacts);
      }
      const before = policy.progress ? `${policy.progress.index}:${policy.progress.status}` : "";
      const force = S.navigation(ship, flight, w.bodies, time, contacts, policy.fix, guidanceContext);
      policy.interceptPlan = ship.interceptPlan;
      policy.progress = ship.flightProgress;
      if (policy.progress && before !== `${policy.progress.index}:${policy.progress.status}`)
        (control.trace[ship.id] ||= []).push({ time, progress: S.clone(policy.progress) });
      const fuse = S.commandedFuse?.(ship, flight, time, guidanceContext);
      const armingEvidence = fuse?.arming?.pendingEvidence;
      // Receipt-only handoff. Its measurement epoch stays in SYSTEM time, unlike the native fuse clocks.
      if (armingEvidence) delete fuse.arming.pendingEvidence;
      const command = { fx: force.x, fy: force.y, mode: `system-${flight.mode}`, ...(force.emergencyPower ? { emergencyPower: true } : {}),
        arming: fuse?.arming ? { ...fuse.arming, startedAt: fuse.arming.startedAt - engagement.originTime,
          armedAt: fuse.arming.armedAt - engagement.originTime } : null,
        ...(fuse?.fuseRadius !== undefined ? { fuseRadius: fuse.fuseRadius } : {}),
        ...(fuse?.at !== undefined ? { fuse: { at: Math.min(packet.time + packet.controller.cadence,
          Math.max(packet.time, fuse.at - engagement.originTime)), estimatedMiss: fuse.estimatedMiss } } : {}) };
      if (armingEvidence) command.armingEvidence = armingEvidence;
      return command;
    },
    transitionBody: (body, from, time, emissions, fromTime) => transition(body, from, time, false, emissions, fromTime),
    breachPartialMotion: (body, from, time, emissions, fromTime) => {
      if (control.flights[body.id]?.progress?.breachSpool) transition(body, from, time, false, emissions, fromTime);
    },
    immediateTransitionBody: (body, time) => transition(body, body, time, true),
    transitionDeadline: body => {
      const spool = control.flights[body.id]?.progress?.breachSpool;
      return spool ? spool.startedAt + S.Physical.BREACH_SPOOL_SECONDS - origin : Infinity;
    },
  });
  const chunk = await runner.start();
  if (runnerCheckpoint) {
    const base = runnerCheckpoint;
    if (base.version !== 2 || !base.control || base.time !== engagement.originTime + chunk.time)
      throw new Error("Invalid tactical runner checkpoint boundary.");
    control.flights = base.control.flights;
    control.trace = base.control.trace || {};
  }
  reconstructing = false;
  const battle = { runner, control, chunk, topologyRevision: w.engagement.runnerTopologyRevision || 0, system: S };
  if (install) {
    battles.set(w, battle);
    S.attachSensingSources(w, runner.readSensingSources(), engagement.clock === "absolute-v1" ? 0 : origin);
  }
  return battle;
}
function flights(w, S) {
  // Guidance reads contacts without mutating them. One detached side snapshot
  // avoids copying the same delivered history into every hull at each epoch.
  const bubbleContacts = new Map();
  return Object.fromEntries(w.ships.map(s => {
    const picture = Fleet.contactsOf(s);
    if (!bubbleContacts.has(picture))
      bubbleContacts.set(picture, Object.values(picture || {}).filter(q => !q.mergedInto && !q.supersededBy));
    const local = bubbleContacts.get(picture);
    const cargoGuidance = S.cargoGuidance(s, w.time);
    return [s.id, { flight: s.flight, fix: w.intel[s.side].fix,
    contactEpoch: w.time,
    ...(cargoGuidance ? { cargoGuidance } : {}), contacts: local, progress: s.flightProgress ? S.clone(s.flightProgress) : null,
    systems: s.systems, inventory: s.inventory,
    interceptPlan: s.interceptPlan ? S.clone(s.interceptPlan) : null,
    carryingRelic: !!S.carriedRelic(w, s), captureReceipts: S.clone(s.captureReceipts || []), translationFailure: s.translationFailure,
    captureLegCompletion: s.captureLegCompletion,
    flightRevision: s.flightRevision ?? 0, docking: s.docking ? S.clone(s.docking) : null,
    hold: PatternFlight.waiting(s), station: PatternFlight.installedStation(s, s.flight), ship: guidanceShip(s, S, false) }];
  }));
}
async function enter(w, S, pairs) {
  const seeds = new Set(pairs.flat()), involved = w.ships.filter(s => s.alive && (seeds.has(s.id) ||
    w.ships.some(p => seeds.has(p.id) && S.Space.sameLayer(p, s) && Math.hypot(p.x - s.x, p.y - s.y) < 150000)));
  w.engagement = { originTime: 0, startTime: w.time, clock: "absolute-v1", shipIds: involved.map(s => s.id),
    config: makeConfig(w, S, { seedModuleHistories: false }),
    initialShips: w.ships.map(s => guidanceShip(s, S)) };
  w.mode = "tactical"; w.quietSince = null;
  S.record(w, "tactical-interrupt", { truthOnly: true, reason: "Fine integration entered." });
  const battle = await buildRunner(w, S);
  w.pendingReports = w.pendingReports.filter(r => r.type !== "contact");
  w.tacticalFrame = S.clone(Combat.materializeFrame(battle.chunk.frame));
}
function ordersFor(ships, S, origin) {
  return Object.fromEntries(ships.filter(s => s.alive && s.inventory.length).map(s => [s.id, {
    ...physicalOrders(s.systems),
    moduleMissions: Object.fromEntries(s.inventory.filter(m => m.mission).map(m => [m.id, m.mission])),
    moduleSyncMissions: Object.fromEntries(s.inventory.filter(m => m.syncedLaserMission)
      .map(m => [m.id, m.syncedLaserMission])),
  }]));
}
function acceptFrameContacts(w, S, frame, origin) {
  const published = Combat.lastFrameContacts(frame);
  for (const side of ["a", "b"]) {
    const own = new Set(w.ships.filter(s => s.side === side).map(s => s.id));
    const contacts = w.intel[side].contacts, firstById = new Map();
    contacts.forEach(q => { if (!firstById.has(q.id)) firstById.set(q.id, q); });
    for (const c of published.filter(c => own.has(c.ownerId))) {
      const contact = { ...S.frameContactClock(frame, c, origin), ...Combat.contactEstimator(c) };
      const old = firstById.get(c.id);
      if (old) Object.assign(old, contact);
      else {
        const owned = { ...contact };
        contacts.push(owned); firstById.set(contact.id, owned);
      }
    }
  }
}
async function advance(w, S, seconds, captains, continuation) {
  const start = continuation?.start ?? { time: w.time, mode: w.mode };
  let before = continuation?.before ?? S.decisionState(w);
  let causes = [];
  const pendingInterrupts = continuation?.pendingInterrupts ?? [];
  const battle = battles.get(w) || await buildRunner(w, S), origin = w.engagement.originTime;
  const orders = ordersFor(w.ships, S, origin);
  let pendingOrders = {};
  battle.control.flights = flights(w, S); battle.control.trace = {};
  const startTime = w.time;
  const simulated = new Set(w.ships.filter(s => s.inventory.length).map(b => b.id));
  let currentFrame = battle.chunk.frame;
  const events = [], publishedLight = new WeakSet();
  // Stop the physical runner at the same evidence boundary as the system world.
  // Running the entire requested turn first discarded future state on an early
  // decision, forcing an increasingly expensive full engagement replay next turn.
  const end = S.executionEnd ? S.executionEnd(w, seconds) : startTime + seconds;
  while (w.time < Math.min(end, S.nextPlanningStop?.(w) ?? Infinity) - 1e-8 && !causes.length) {
    await new Promise(resolve => setImmediate(resolve));
    const stepStart = w.time;
    const latticeOrigin = w.engagement.startTime;
    const nextDecision = latticeOrigin + (Math.floor((w.time - latticeOrigin) * 2 + 1e-8) + 1) / 2;
    const planningStop = Math.min(S.nextPlanningStop?.(w) ?? Infinity, S.nextPlanningTick?.(w) ?? Infinity);
    const requestedStep = S.scoringStep(w, Math.min(nextDecision, end, planningStop) - w.time);
    // Docking/site boundaries use absolute time, but the runner grid starts
    // at this engagement's (possibly fractional) origin. Never advance early.
    const dt = w.engagement.config.dt;
    const gridSeconds = Math.max(dt, Math.ceil(requestedStep / dt - 1e-7) * dt);
    const terminalAt = S.timeLimitFor?.(w);
    let decisionSeconds = terminalAt == null ? gridSeconds : Math.min(gridSeconds, terminalAt - w.time);
    const applyAt = Math.min(...w.ships.map(ship => Math.min(ship.captain?.pending?.applyAt ?? Infinity,
      S.Captains.responseDeadline(ship, w.time, w)))
      .filter(at => at > w.time + 1e-8));
    const exactPause = Math.min(applyAt, planningStop);
    const scheduledCommand = exactPause < w.time + decisionSeconds;
    if (scheduledCommand) decisionSeconds = exactPause - w.time;
    let topology;
    if ((w.topologyRevision || 0) !== battle.topologyRevision) {
      topology = w.ships.filter(s => s.inventory.length).map(s => {
        S.Topology.saveResources(s); S.Topology.derive(s);
        return { id: s.id, team: s.side === "a" ? "friendly" : "enemy", kind: "ship", alive: s.alive,
          hullMass: s.hullMass, signature: s.signature, radius: s.radius, layer: s.layer, layerSegment: s.layerSegment || 0,
          x: s.x, y: s.y, vx: s.vx, vy: s.vy, heading: s.heading ?? 0, modules: s.inventory.map(physicalModule),
          orders: physicalOrders(s.systems), controller: { type: "coast", cadence: .05, parameters: {} },
          receiverIdentityCounters: S.clone(s.receiverIdentityCounters ?? { contacts: 0, observations: 0, scans: 0 }),
          initialShield: { capacity: s.shieldBank, lastHit: s.shieldLastHit - origin }, burns: [] };
      });
      battle.topologyRevision = w.topologyRevision || 0;
      w.engagement.runnerTopologyRevision = battle.topologyRevision;
      for (const s of w.ships.filter(s => s.inventory.length)) simulated.add(s.id);
    }
    // SYSTEM owns docking geometry; borrow its refreshed same-epoch view while
    // native guidance runs, including an in-turn rescue installed after entry.
    for (const ship of w.ships) {
      const policy = battle.control.flights[ship.id];
      if (!policy) continue;
      policy.docking = ship.docking || null;
      policy.hold = PatternFlight.waiting(ship);
      policy.station = PatternFlight.installedStation(ship, ship.flight);
    }
    battle.control.refreshCapture?.();
    const chunk = await battle.runner.advance(w.time === startTime ? orders : pendingOrders,
      decisionSeconds, topology, scheduledCommand ? { scheduledCommand: true } : undefined);
    pendingOrders = {};
    battle.chunk = chunk;
    liveReplay(w, "combat", chunk, origin);
    // Only consumable gameplay events become SYSTEM receipts.
    for (const event of chunk.events) if (strikeReceiptTypes.has(event.type)) events.push(event);
    const light = chunk.events.filter(event => event.type === "light-received").sort((a, b) => a.time - b.time);
    let lightIndex = 0;
    let shipById = new Map();
    for (let i = 0; i < w.ships.length; i++) shipById.set(w.ships[i].id, w.ships[i]);
    let cachedShipCount = w.ships.length;
    for (const frame of chunk.frames) {
      const next = origin + frame.time, dt = next - w.time;
      if (dt <= 1e-8 && w.engagement.physicalTerminalAt !== next) continue;
      if (w.ships.length !== cachedShipCount) {
        shipById = new Map();
        for (let i = 0; i < w.ships.length; i++) shipById.set(w.ships[i].id, w.ships[i]);
        cachedShipCount = w.ships.length;
      }
      S.moveShips(w, dt, simulated);
      const rawEmissions = frame.emissionEvents;
      if (rawEmissions && rawEmissions.length) {
        w.emissionEvents = rawEmissions.map(e => ({ ...S.clone(e), time: e.time + origin, end: e.end + origin,
          side: e.team === "friendly" ? "a" : "b" }));
      } else {
        w.emissionEvents = [];
      }
      const exposure = w.emissionExposureThrough ||= {};
      for (let i = 0; i < w.ships.length; i++) exposure[w.ships[i].id] = next;
      for (let bi = 0; bi < frame.bodies.length; bi++) {
        const body = frame.bodies[bi];
        const ship = shipById.get(body.id);
        FireControlFeedback.accept(w, ship, body.fireControlCounters, origin, next);
        const previousLayer = S.Space.layer(ship), previousFailure = ship.translationFailure;
        Object.assign(ship, { layer: body.layer ?? 0, layerSegment: body.layerSegment ?? 0,
          lastTranslation: body.lastTranslation ?? ship.lastTranslation, translationFailure: body.translationFailure,
          impactBodyId: body.impactBodyId,
          x: body.x, y: body.y, vx: body.vx, vy: body.vy, alive: body.alive,
          hullMass: body.hullMass, signature: body.signature, radius: body.radius,
          inventory: importModules(ship, body.modules),
          ...(body.receiverIdentityCounters ? { receiverIdentityCounters: S.clone(body.receiverIdentityCounters) } : {}),
          laserNextFire: (body.laserNextFire ?? frame.time) + origin,
          shieldBank: body.shield?.capacity || 0, shieldLastHit: (body.shield?.lastHit ?? -1e9) + origin });
        if (body.targetingDiagnostics?.length) ship.targetingDiagnostics = S.clone(body.targetingDiagnostics);
        else delete ship.targetingDiagnostics;
        if (ship.translationFailure && previousFailure?.time === ship.translationFailure.time)
          ship.translationFailure.reported = previousFailure.reported;
        if (previousLayer !== ship.layer && body.lastTranslation) {
          (w.history[ship.id] ||= []).push({ ...(w.history[ship.id].at(-1) || {}), ...body.lastTranslation.before, time: body.lastTranslation.time });
          S.rememberTranslationDamage(w, ship, body.lastTranslation);
          S.record(w, "translation", { side: ship.side, shipId: ship.id, ...body.lastTranslation, at: body.lastTranslation.time });
        }
        const policy = battle.control.flights[ship.id], history = battle.control.trace[ship.id] || [];
        const progress = !policy.station && !policy.hold &&
          (history.findLast(p => p.time <= next + 1e-8)?.progress || policy.progress);
        if (progress) {
          const previous = ship.flightProgress;
          const previousKey = previous?.failure && S.flightFailureKey(ship);
          ship.flightProgress = S.clone(progress);
          if (previous?.reported && S.sameFlightFailure(previousKey, S.flightFailureKey(ship)))
            ship.flightProgress.reported = true;
          const fallbacks = ship.flightProgress.fallbacks, priorFallbacks = previous?.fallbacks;
          // A native snapshot can predate SYSTEM's acknowledgments of these route transitions.
          if (fallbacks && priorFallbacks && (policy.flightRevision ?? 0) === (ship.flightRevision ?? 0)) {
            const count = Math.min(fallbacks.length, priorFallbacks.length);
            for (let i = 0; i < count; i++) {
              const row = fallbacks[i], prior = priorFallbacks[i];
              if (prior.reported && row.fromLeg === prior.fromLeg && row.toLeg === prior.toLeg && row.at === prior.at)
                row.reported = true;
            }
          }
          if (ship.flightLayers) syncFlightProgress(ship);
        }
        if (policy.interceptPlan)
          ship.interceptPlan = S.clone(policy.interceptPlan);
      }
      // Sensor pointing, guidance and reviews read delivered contacts at every
      // frame, so a long advance must not lag behind a partitioned one.
      if (!Combat.frameSettlement(frame)) acceptFrameContacts(w, S, frame, origin);
      S.afterStep(w, dt, frame);
      if (!w.strikes) liveReplay(w, "sample", w, false, frame);
      while (lightIndex < light.length && origin + light[lightIndex].time <= w.time) {
        const event = light[lightIndex++];
        receiveLight(w, S, event, origin);
        publishedLight.add(event);
      }
      if (captains?.beforeExecutionReview) await captains.beforeExecutionReview();
      const captainChanges = captains ? await S.Captains.review(w, S, captains, frame, { fleetSettled: true }) : [];
      const strikeChanges = w.strikes && S.settleStrikePlans(w, latticeOrigin);
      if (w.strikes) liveReplay(w, "sample", w, false, frame);
      const changedSet = captainChanges.length || strikeChanges?.length ? new Set(captainChanges) : null;
      if (strikeChanges?.length) {
        for (const id of strikeChanges) if (!changedSet.has(id)) { changedSet.add(id); captainChanges.push(id); }
      }
      if (captainChanges.length) {
        const changedShips = [];
        for (let i = 0; i < w.ships.length; i++) if (changedSet.has(w.ships[i].id)) changedShips.push(w.ships[i]);
        Object.assign(pendingOrders, ordersFor(changedShips, S, origin));
        for (const id of captainChanges) battle.control.trace[id] = [];
      }
      let missingFlights = null;
      let breachPictures;
      for (let i = 0; i < w.ships.length; i++) {
        const ship = w.ships[i];
        let policy = battle.control.flights[ship.id];
        if (!policy) {
          missingFlights ||= flights(w, S);
          policy = battle.control.flights[ship.id] = missingFlights[ship.id];
        }
        const hold = PatternFlight.waiting(ship);
        const pickedUp = ship.captureLegCompletion && policy.captureLegCompletion !== ship.captureLegCompletion;
        const index = ship.flightProgress?.index, leg = ship.flight.legs?.[index];
        const pending = policy.progress?.index, priorLeg = policy.flight?.legs?.[pending];
        const formationSettled = index > 0 && leg?.mode === "formation" && leg._formation &&
          !policy.flight?.legs?.[index]?._formation ||
          pending > 0 && priorLeg?.mode === "formation" && !priorLeg._formation &&
          (index !== pending || ship.flightProgress.status === "failed");
        if ((changedSet && changedSet.has(ship.id)) ||
            policy.flightRevision !== ship.flightRevision || policy.hold !== hold || formationSettled) {
          policy.flight = S.clone(ship.flight);
          policy.progress = ship.flightProgress ? S.clone(ship.flightProgress) : null;
          policy.flightRevision = ship.flightRevision;
          policy.translationFailure = ship.translationFailure;
          policy.hold = hold;
          if (formationSettled) (battle.control.trace[ship.id] ||= []).push({ time: w.time, progress: S.clone(ship.flightProgress) });
        } else if (pickedUp && ship.flightProgress) {
          policy.progress = S.clone(ship.flightProgress);
          (battle.control.trace[ship.id] ||= []).push({ time: w.time, progress: S.clone(ship.flightProgress) });
        }
        const activeOrder = ship.flight.mode === "sequence" ? ship.flight.legs[ship.flightProgress?.index ?? 0] : ship.flight;
        if (activeOrder?.mode === "breach-intercept" && !ship.flightProgress?.breachTerminal) {
          breachPictures ||= new Map();
          const picture = Fleet.contactsOf(ship);
          if (!breachPictures.has(picture))
            breachPictures.set(picture, Object.values(picture || {}).filter(q => !q.mergedInto && !q.supersededBy));
          policy.contacts = breachPictures.get(picture);
        }
        policy.cargoGuidance = S.cargoGuidance(ship, w.time, policy.cargoGuidance);
        policy.carryingRelic = !!S.carriedRelic(w, ship);
        const receipts = ship.captureReceipts;
        const rLen = receipts ? receipts.length : 0;
        const rLast = rLen ? receipts[rLen - 1] : null;
        if (policy._captureReceiptsLen !== rLen || policy._captureReceiptsLast !== rLast) {
          policy.captureReceipts = rLen ? S.clone(receipts) : [];
          policy._captureReceiptsLen = rLen;
          policy._captureReceiptsLast = rLast;
        }
        policy.captureLegCompletion = ship.captureLegCompletion;
        if (policy._interceptPlanSrc !== ship.interceptPlan) {
          policy.interceptPlan = ship.interceptPlan ? S.clone(ship.interceptPlan) : null;
          policy._interceptPlanSrc = ship.interceptPlan;
        }
      }
      currentFrame = frame;
      const ownLossReceipts = [];
      for (let ei = 0; ei < chunk.events.length; ei++) {
        const ev = chunk.events[ei];
        if (ev.type === "kill" && origin + ev.time > stepStart && origin + ev.time <= w.time) {
          const owner = shipById.get(ev.bodyId);
          if (owner) ownLossReceipts.push({ side: owner.side, shipId: owner.id, at: origin + ev.time, cause: ev.cause });
        }
      }
      const after = S.decisionState(w);
      causes = S.decisionPoints(w, before, ownLossReceipts, after);
      before = after;
      if (w.phase === "complete") causes.push({ reason: "match-complete", message: "The match reached a terminal outcome." });
      causes = S.batchOwnInterrupts(w, causes, start.time, seconds, pendingInterrupts);
      if (causes.length) break;
    }
    if (w.time <= stepStart && w.phase !== "complete" || Math.abs(origin + chunk.frame.time - w.time) > 1e-8)
      throw new Error(`Tactical runner missed the system decision boundary (world ${w.time}, runner ${origin + chunk.frame.time}); no transition may be accepted. Restore the last accepted state and retry the unsealed command.`);
  }
  Fleet.publishTacticalPictures(w, currentFrame);
  const publishedFrame = Combat.materializeFrame(currentFrame);
  acceptFrameContacts(w, S, publishedFrame, origin);
  w.tacticalFrame = S.clone(publishedFrame);
  for (const event of events.filter(e => origin + e.time <= w.time)) {
    if (event.type === "light-received") {
      if (!publishedLight.has(event)) receiveLight(w, S, event, origin);
      continue;
    }
    if (event.type === "warhead-armed") {
      const owner = w.ships.find(s => s.id === event.actorId);
      if (owner) S.record(w, "warhead-armed", { side: owner.side, shipId: owner.id,
        at: origin + event.time, mode: event.mode, contactId: event.contactId },
        event.armingEvidence && { armingEvidence: event.armingEvidence });
      continue;
    }
    if (event.type === "warhead-fuse-miss") {
      const owner = w.ships.find(s => s.id === event.actorId);
      if (owner) S.record(w, event.type, { side: owner.side, shipId: owner.id, at: origin + event.time,
        estimatedMissKm: event.estimatedMiss, reason: event.reason });
      continue;
    }
    if (event.type === "drive-burnout") {
      const owner = w.ships.find(s => s.id === event.bodyId);
      // Owner-only hardware receipt; opponents receive only emission changes.
      if (owner) S.record(w, "drive-burnout", { time: origin + event.time,
        side: owner.side, shipId: owner.id, moduleId: event.moduleId, heat: event.heat });
      continue;
    }
    const affected = ["kill", "module-destroyed", "surface-absorbed", "damage"].includes(event.type);
    const owner = w.ships.find(s => s.id === (affected ? event.bodyId : event.actorId));
    const solution = event.solution && S.clone(event.solution);
    if (Number.isFinite(solution?.blocker?.evidenceEpoch)) solution.blocker.evidenceEpoch += origin;
    if (Number.isFinite(solution?.relation?.at)) solution.relation.at += origin;
    if (Number.isFinite(solution?.relation?.knowledgeEpoch)) solution.relation.knowledgeEpoch += origin;
    if (owner) S.record(w, `combat-${event.type}`, { side: owner.side, shipId: owner.id,
      at: origin + event.time, ...(event.type === "fire" ? { contactId: event.contactId,
        estimatedRangeKm: [event.predictedX, event.predictedY, event.originX, event.originY].every(Number.isFinite) ?
          Math.hypot(event.predictedX - event.originX, event.predictedY - event.originY) : null,
        evidenceEpoch: origin + event.evidenceEpoch, trackAge: event.trackAge,
        trackSource: event.trackSource, relayLatency: event.relayLatency,
        predictedSigma: event.predictedSigma, hitProbability: event.hitProbability,
        ...(event.engagement ? { engagement: S.clone(event.engagement) } : {}),
        ...(event.targetResolution ? { targetResolution: S.clone(event.targetResolution) } : {}) } : {}),
      ...(event.type === "fire-withheld" ? { contactId: event.contactId, firePolicy: event.firePolicy, reason: event.reason,
        ...(solution ? { solution } : {}) } : {}),
      ...(event.type === "engaged-interposer" ? { reason: event.reason, targetId: event.targetId, interposerId: event.interposerId } : {}),
      ...(event.type === "target-unresolved" ? { code: event.code, system: event.system, id: event.id,
        targetId: event.targetId, fallback: event.fallback, recovery: event.recovery,
        reason: `${event.system} ${event.id}: target ${event.targetId} unresolved; ${event.fallback}. ${event.recovery}` } : {}),
      ...(["damage", "shield"].includes(event.type) ? { energy: event.energy } : {}),
      ...(event.type === "shield" ? { heading: event.heading, width: event.width } : {}),
      ...(event.type === "module-destroyed" ? { moduleId: event.moduleId, moduleType: event.module } : {}),
      ...(event.type === "kill" ? {
        ...(["surface", "laser", "blast", "drive-burnout"].includes(event.cause) ? { cause: event.cause } : {}),
        ...(event.cause === "surface" && w.bodies.some(b => b.id === event.obstacleId) ? { surfaceBodyId: event.obstacleId } : {}),
      } : {}),
      ...(event.type === "fire" && event.firePolicy === "eliminate" ? {
        firePolicy: event.firePolicy, aimPattern: event.aimPattern, aimSample: event.aimSample, aimOffset: event.aimOffset,
        aimSequenceIndex: event.aimSequenceIndex, aimNormalizedRadius: event.aimNormalizedRadius, aimAngle: event.aimAngle,
        aimAttempts: event.aimAttempts,
        evidenceEpoch: origin + event.evidenceEpoch, trackAge: event.trackAge, predictedSigma: event.predictedSigma,
        hitProbability: event.hitProbability, probabilityBasis: event.probabilityBasis, shotIndex: event.shotIndex,
        emitterLaserModuleIds: event.emitterLaserModuleIds } : {}),
      ...(event.bodyId && w.ships.some(s => s.id === event.bodyId && s.side === owner.side) ? { ownBodyId: event.bodyId } : {}) });
  }
  if (!S.threatPairs(w).length && !S.strikePhysicsShips(w).length) {
    if (w.quietSince === null) w.quietSince = w.time;
    if (w.time - w.quietSince >= 15) {
      battle.runner.close(); battles.delete(w); w.engagement = null; w.tacticalFrame = null;
      S.attachSensingSources(w, null);
      w.mode = "strategic"; S.record(w, "strategic-resumed", { truthOnly: true, reason: "No recent delivered reachable encounter remains." });
    }
  } else {
    w.quietSince = null;
    const pairs = S.threatPairs(w), ids = new Set(pairs.flat());
    w.engagement.shipIds = [...new Set([...w.engagement.shipIds, ...ids])];
  }
  return S.finishAdvance(w, start, continuation?.seconds ?? seconds, causes);
}
function receiveLight(w, S, event, origin) {
  const owner = w.ships.find(ship => ship.id === event.bodyId);
  if (!owner) return;
  S.record(w, "combat-light-received", { side: owner.side, shipId: owner.id, ownBodyId: owner.id, at: origin + event.time,
    energy: event.energy, phenomenon: event.phenomenon,
    ...(Number.isFinite(event.incidenceBearing) ? { incidenceBearing: event.incidenceBearing,
      incidenceBearingSigma: event.incidenceBearingSigma } : {}),
    basis: "Energy intercepted by own hardware before shields. incidenceBearing is the noisy world-frame direction the light arrived from (toward its emitter, ±incidenceBearingSigma rad); unauthenticated: no range, emitter identity or affiliation. The receiver also fuses it as an own bearing-only contact (source incident-beam)." });
}
async function checkpoint(w, S) {
  if (!["planning", "complete"].includes(w.phase) || w.mode !== "tactical" || !w.engagement) throw new Error("Expected an accepted tactical boundary.");
  const battle = battles.get(w) || await buildRunner(w, S);
  const { flights, trace } = battle.control;
  const control = { trace, flights: w.patterns ? Object.fromEntries(
    Object.entries(flights).map(([id, { station, hold, ...flight }]) => [id, flight])) : flights };
  return { version: 2, time: w.time, control,
    runner: await battle.runner.checkpointAsync() };
}
async function exportRuntime(w, S) {
  const battle = battles.get(w);
  if (!battle)
    throw Object.assign(new Error("No live paused tactical runner is available."),
      { code: "SAVE_RUNNER_UNAVAILABLE" });
  if (w.engagement.originTime + battle.chunk.time !== w.time)
    throw Object.assign(new Error("The physical runner is not at the accepted world epoch."), { code: "SAVE_RUNNER_BOUNDARY" });
  return checkpoint(w, S);
}
async function exportRuntimeIdle(w, S, options = {}) {
  options.signal?.throwIfAborted();
  return exportRuntime(w, S);
}
async function restoreRuntime(w, S, checkpoint) {
  const fail = (code, message) => Object.assign(new Error(message), { code });
  if (!["planning", "complete"].includes(w.phase) || w.mode !== "tactical" || !w.engagement ||
      checkpoint?.version !== 2 || !checkpoint.runner || checkpoint.time !== w.time)
    throw fail("SAVE_RUNNER_BOUNDARY", "Native save requires an exact accepted tactical boundary.");
  const battle = await buildRunner(w, S, checkpoint, false);
  if (checkpoint.time !== w.engagement.originTime + battle.chunk.time) {
    battle.runner.close();
    throw fail("SAVE_RUNNER_BOUNDARY", "Restored physical runtime differs from the accepted boundary.");
  }
  for (const ship of w.ships) {
    const policy = battle.control.flights[ship.id];
    if (!policy) continue;
    policy.hold = PatternFlight.waiting(ship);
    policy.station = PatternFlight.installedStation(ship, ship.flight);
    policy.captureLegCompletion = ship.captureLegCompletion;
    policy.cargoGuidance = S.cargoGuidance(ship, w.time, policy.cargoGuidance);
    if ((policy.flightRevision ?? 0) === (ship.flightRevision ?? 0)) continue;
    policy.flight = ship.flight;
    policy.progress = ship.flightProgress ?? null;
    policy.flightRevision = ship.flightRevision;
    policy.translationFailure = ship.translationFailure;
    policy.interceptPlan = ship.interceptPlan ?? null;
    policy.docking = ship.docking ?? null;
  }
  if (Object.hasOwn(w.engagement.config, "moduleHistories")) {
    const { moduleHistories, ...config } = w.engagement.config;
    w.engagement.config = config;
  }
  battles.get(w)?.runner.close();
  battles.set(w, battle);
  S.attachSensingSources(w, battle.runner.readSensingSources(), w.engagement.clock === "absolute-v1" ? 0 : w.engagement.originTime);
  return { version: 2, time: w.time };
}
// A version-2 runner checkpoint carries the factored module histories, and a
// restored runner never re-reads the entry config's copy; omit it from the save.
function saveView(w, native) {
  const config = w.engagement?.config;
  if (native?.runner?.version !== 2 || !config || !Object.hasOwn(config, "moduleHistories")) return w;
  const { moduleHistories, ...rest } = config;
  return { ...w, engagement: { ...w.engagement, config: rest } };
}
function discard(w) {
  const battle = battles.get(w);
  battle?.runner.close(); battles.delete(w);
  (battle?.system || Primitives).attachSensingSources(w, null);
}
async function warmup(w, S, seconds) {
  await enter(w, S, w.ships.map(ship => [ship.id]));
  await advance(w, S, seconds);
  w.turn = 1;
  delete w.lastAdvance;
}
module.exports = { enter, advance, makeConfig, laserConfig, WARHEAD_CONFIG,
  checkpoint, exportRuntime, exportRuntimeIdle, restoreRuntime, discard, saveView, warmup };
