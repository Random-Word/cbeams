/*
 * JSON scenario construction and pure, observation-only terminal doctrines.
 * The backend supplies canonical defaults and calls commandFor at each declared
 * order boundary. truthDebug is auditing data, never a guidance input.
 * Browser load order: fair-plans.js, fair-combat.js, then the backend/UI consumer.
 * Node: CombatModel.createFairScenario(def,attack,options); runScenario(config)
 * dispatches commandFor automatically once the backend hook is installed.
 * Direct createScenario(def,attack,options,baselineConfig) is also available.
 * No-defense controls disable friendly weapons only, not sensors or guidance.
 * A course miss or absent acquisition is retained, not "invalidated" into a hit.
 */
(function (root, factory) {
  "use strict";
  const node = typeof module === "object" && module.exports;
  const plans = node ? require("./fair-plans.js") : root.FairPlans;
  const kinematics = node ? require("./orbital-kinematics.js") : root.CbeamsOrbitalKinematics;
  const api = factory(plans, kinematics);
  if (typeof module === "object" && module.exports) module.exports = api;
  else root.FairCombat = api;
})(typeof globalThis !== "undefined" ? globalThis : this, function (Plans, Kinematics) {
  "use strict";
  if (!Plans) throw new Error("Load fair-plans.js before fair-combat.js.");
  if (!Kinematics) throw new Error("Load orbital-kinematics.js before fair-combat.js.");
  const TAU = 2 * Math.PI;
  const clone = value => {
    if (value === null || typeof value !== "object") return value;
    if (Array.isArray(value)) return value.map(clone);
    const out = {};
    for (const k of Object.keys(value)) if (value[k] !== undefined) out[k] = clone(value[k]);
    return out;
  };
  const finite = value => Number.isFinite(value);
  const clamp = (value, lo, hi) => Math.max(lo, Math.min(hi, value));
  const wrap = angle => Math.atan2(Math.sin(angle), Math.cos(angle));
  const PUBLIC_PRIOR = Object.freeze({
    center: Object.freeze({ x: 220, y: 0 }),
    halfExtent: Object.freeze({ x: 18, y: 18 }),
    arrivalTime: 42, timeHalfWidth: 12,
    approachAxis: Math.atan2(-100, 160), approachHalfWidth: 0.8,
    launchDistance: Math.hypot(160, -100),
  });
  function random(seed) {
    let state = seed >>> 0;
    return () => {
      state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
      return state / 4294967296;
    };
  }
  function seedValue(value, fallback) {
    const n = value === undefined ? fallback : value;
    if (!Number.isInteger(n) || n < 0 || n > 4294967295) throw new Error("Seeds must be uint32.");
    return n;
  }
  function publicPrior(value) {
    const p = clone(value || PUBLIC_PRIOR);
    for (const key of ["x", "y"]) if (!finite(p.center && p.center[key]) || !finite(p.halfExtent && p.halfExtent[key]) || p.halfExtent[key] <= 0 || p.halfExtent[key] > 30) throw new Error("Invalid coarse region.");
    if (!finite(p.arrivalTime) || p.arrivalTime < 20 || p.arrivalTime > 90 ||
      !finite(p.timeHalfWidth) || p.timeHalfWidth < 0 ||
      !finite(p.approachAxis) || !finite(p.approachHalfWidth) || p.approachHalfWidth <= 0 || p.approachHalfWidth > Math.PI ||
      !finite(p.launchDistance) || p.launchDistance < 150 || p.launchDistance > 300) throw new Error("Invalid public prior.");
    return p;
  }
  function hardware(type, index) {
    const profile = Plans.MODULE_PHYSICS[type];
    if (!profile) throw new Error(`Unsupported physical module: ${type}`);
    const { hp, mass } = profile;
    return { id: `${type}-${index + 1}`, type, hp, maxHp: hp, mass, alive: true };
  }
  function makeBody(id, unit, team, pose, heading) {
    Plans.vehicleCost(unit);
    const counts = Plans.moduleCounts(unit.modules);
    const modules = [];
    for (const [type, count] of Object.entries(counts)) if (type !== "hull" && type !== "quantum-endpoint") {
      for (let i = 0; i < count; i++) modules.push(hardware(type, i));
    }
    const body = {
      id, kind: unit.objective ? "ship" : counts.warhead && !counts.laser ? "missile" : counts.laser ? "ship" : "decoy",
      role: unit.objective ? "protected objective" : unit.placement || "coarse-region guided attacker",
      objective: !!unit.objective,
      team, ...pose, radius: 1.2, hullMass: Plans.MODULE_PHYSICS.hull.mass,
      signature: 0.3, alive: true,
      modules, burns: [], sensorHeading: unit.sensorHeading === undefined ? heading : unit.sensorHeading,
      sensorWidth: unit.sensorWidth === undefined ? TAU : unit.sensorWidth,
      shieldHeading: unit.shieldHeading === undefined ? heading : unit.shieldHeading,
      deceptionHeading: unit.deceptionHeading === undefined ? heading : unit.deceptionHeading,
      deceptionMode: unit.deceptionMode || "none",
      quantumEndpointCount: counts["quantum-endpoint"] || 0,
    };
    if (unit.deceptionTarget !== undefined && (typeof unit.deceptionTarget !== "string" || !unit.deceptionTarget ||
      !counts.deceiver)) throw new Error("A signal assignment requires an allied unit ID and a purchased deceiver.");
    if (counts.deceiver) body.deceptionTargetId = !unit.deceptionTarget || unit.deceptionTarget === "self" ? id : unit.deceptionTarget;
    const doctrine = unit.doctrine || (counts.drive && (counts.sensor || counts.warhead) ? "guided" : "coast");
    if (!["guided", "coast", "evasive"].includes(doctrine)) throw new Error("Unsupported local doctrine.");
    body.controller = { type: doctrine, cadence: 0.5, maneuver: unit.maneuver || "none", parameters: clone(unit.parameters || {}) };
    if (unit.standingOrder) body.controller.standingOrder = clone(unit.standingOrder);
    if (![body.sensorHeading, body.shieldHeading, body.deceptionHeading].every(finite) || !finite(body.sensorWidth) || body.sensorWidth <= 0 || body.sensorWidth > TAU) throw new Error("Invalid fixed hardware direction or search width.");
    if (!["none", "conceal", "displace", "jam"].includes(body.deceptionMode)) throw new Error("Unsupported per-body deception mode.");
    if (unit.payloads) {
      if (!Array.isArray(unit.payloads) || unit.payloads.length > 4) throw new Error("At most four attached payloads per carrier.");
      const ids = new Set();
      body.payloads = unit.payloads.map(payload => {
        if (!payload.id || ids.has(payload.id)) throw new Error("Payload IDs must be locally unique.");
        ids.add(payload.id);
        const payloadBody = makeBody(`${id}:payload:${payload.id}`, { ...payload, payloads: undefined }, team, pose, heading);
        const standingOrder = clone(payload.standingOrder || unit.standingOrder || { trigger: "delivered-contact", priority: "first", doctrine: "guided" });
        validateStandingOrder(standingOrder);
        const mountAngle = payload.mountAngle === undefined ? 0 : payload.mountAngle;
        if (!finite(mountAngle)) throw new Error("Payload mount angle must be finite.");
        return { body: payloadBody, standingOrder, mountAngle };
      });
    }
    return body;
  }
  function attachedMass(body) {
    return body.hullMass + body.modules.reduce((sum, module) => sum + module.mass, 0) +
      (body.payloads || []).reduce((sum, payload) => sum + attachedMass(payload.body), 0);
  }
  function ledger(bodies, purchases, budgetPoints) {
    const rows = bodies.map((body, i) => ({
      id: body.id, kind: body.kind, installed: Plans.moduleCounts(purchases[i].modules),
      points: Plans.vehicleCost(purchases[i]),
      attachedMass: attachedMass(body),
      maxDriveForce: (Plans.moduleCounts(purchases[i].modules).drive || 0) * Plans.CONTRACT.driveForcePerModule,
      payloads: (body.payloads || []).map((payload, j) => ({
        id: payload.body.id, installed: Plans.moduleCounts(purchases[i].payloads[j].modules),
        points: Plans.vehicleCost(purchases[i].payloads[j]), attachedMass: attachedMass(payload.body),
        standingOrder: clone(payload.standingOrder),
      })),
    }));
    const spentPoints = rows.reduce((sum, row) => sum + row.points, 0);
    return { bodies: rows, spentPoints, budgetPoints, unspentPoints: budgetPoints - spentPoints, provisional: true, emRadioIncludedInHull: true };
  }
  function createScenario(defensePlan, attackPlan, options = {}, baselineConfig = {}) {
    const defense = typeof defensePlan === "string" ? Plans.DEFENSE_PLANS.find(p => p.id === defensePlan) : defensePlan;
    const attack = typeof attackPlan === "string" ? Plans.ATTACK_PLANS.find(p => p.id === attackPlan) : attackPlan;
    let pattern = attack && (attack.units || attack.vehicles);
    if (!defense || !Array.isArray(defense.units) || !defense.units.length || !defense.units.some(unit => unit.objective) ||
      !attack || !Array.isArray(pattern) || !pattern.length) throw new Error("Valid defense and attack manifests are required.");
    if (defense.units.length > 8 || pattern.length > 24) throw new Error("Manifest exceeds bounded formation limits.");
    const seed = seedValue(options.seed, 1573);
    const truthSeed = seedValue(options.truthSeed, (seed ^ 0xA53C9E71) >>> 0);
    const prior = publicPrior(options.prior);
    const truth = random(truthSeed);
    const fleet = {
      x: prior.center.x + (truth() * 2 - 1) * prior.halfExtent.x,
      y: prior.center.y + (truth() * 2 - 1) * prior.halfExtent.y,
    };
    const nominalSpeed = Math.sqrt((baselineConfig.mu === undefined ? 900 : baselineConfig.mu) / Math.hypot(fleet.x, fleet.y));
    const fleetHeading = Math.atan2(fleet.y, fleet.x) + Math.PI / 2 + (truth() * 2 - 1) * 0.35;
    const fleetSpeed = nominalSpeed * (0.85 + truth() * 0.3);
    fleet.vx = Math.cos(fleetHeading) * fleetSpeed; fleet.vy = Math.sin(fleetHeading) * fleetSpeed;
    const axis = prior.approachAxis, ux = Math.cos(axis), uy = Math.sin(axis);
    const offsets = { fleet: [0, 0], wing: [-uy * 9, ux * 9], escort: [-uy * 24, ux * 24], interceptor: [-uy * 30, ux * 30], picket: [ux * 72, uy * 72] };
    const friendly = defense.units.map(unit => {
      const offset = unit.offset ? [unit.offset.x, unit.offset.y] : offsets[unit.placement];
      if (!offset) throw new Error("Unsupported deployment placement.");
      if (!offset.every(finite) || Math.hypot(...offset) > 100) throw new Error("Deployment offset must be finite and within 100 units of own fleet.");
      return makeBody(`fair:defense:${defense.id}:${unit.id}`, unit, "friendly", { ...fleet, x: fleet.x + offset[0], y: fleet.y + offset[1] }, axis);
    });
    const defenseBudget = defense.budgetPoints;
    const defenderLedger = ledger(friendly, defense.units, defenseBudget);
    if (!Number.isSafeInteger(defenseBudget) || defenderLedger.spentPoints > defenseBudget) throw new Error("Defense manifest exceeds its stated budget.");
    const budgetPoints = options.attackBudgetPoints === undefined ? Plans.budgetFor(defense, options.budgetRatio === undefined ? 0.5 : options.budgetRatio) : options.attackBudgetPoints;
    if (!Number.isSafeInteger(budgetPoints) || budgetPoints < 0 || budgetPoints > 1000000) throw new Error("Attack budget must be a bounded nonnegative integer.");
    const funded = attack.budgetPlans && attack.budgetPlans[budgetPoints];
    if (attack.budgetPlans) {
      if (!funded || !Array.isArray(funded.vehicles) || !funded.vehicles.length ||
        funded.vehicles.length > Plans.CONTRACT.maxAttackers) throw new Error(`No complete authored attack plan for ${budgetPoints} points.`);
      pattern = funded.vehicles;
      if (pattern.reduce((sum, unit) => sum + Plans.vehicleCost(unit), 0) > budgetPoints) throw new Error("Authored attack manifest exceeds its budget.");
      if (new Set(pattern.map(unit => unit.id)).size !== pattern.length) throw new Error("Authored attack unit IDs must be unique.");
    }
    const enemy = [], purchases = [];
    const freePattern = pattern.every(vehicle => Plans.vehicleCost(vehicle) === 0);
    let remaining = budgetPoints;
    while (enemy.length < Plans.CONTRACT.maxAttackers) {
      if ((funded || freePattern) && enemy.length === pattern.length) break;
      const vehicle = pattern[enemy.length % pattern.length], cost = Plans.vehicleCost(vehicle);
      if (cost === 0 && !freePattern && !funded) throw new Error("Free bookkeeping bodies cannot be repeated within a paid pattern.");
      if (cost > remaining) break;
      const spread = (enemy.length % 2 ? 1 : -1) * Math.ceil(enemy.length / 2) * 0.025;
      const offset = (vehicle.approachAngle === undefined ? 0 : vehicle.approachAngle) + spread;
      if (!finite(offset)) throw new Error("Approach offset must be finite.");
      if (Math.abs(offset) > prior.approachHalfWidth) {
        if (funded) throw new Error("Authored attack deployment exceeds the public approach sector.");
        break;
      }
      const angle = axis + offset;
      const x = prior.center.x + Math.cos(angle) * prior.launchDistance, y = prior.center.y + Math.sin(angle) * prior.launchDistance;
      const pose = { x, y, vx: (prior.center.x - x) / prior.arrivalTime, vy: (prior.center.y - y) / prior.arrivalTime };
      enemy.push(makeBody(`fair:attack:${attack.id}:${enemy.length + 1}`, vehicle, "enemy", pose, wrap(angle + Math.PI)));
      purchases.push(vehicle); remaining -= cost;
    }
    const bodies = [...friendly, ...enemy];
    for (const [teamBodies, units] of [[friendly, defense.units], [enemy, purchases]]) {
      for (const body of teamBodies.flatMap(b => [b, ...(b.payloads || []).map(p => p.body)])) {
        if (body.deceptionTargetId === undefined || body.deceptionTargetId === body.id) continue;
        const matches = teamBodies.filter((candidate, i) => candidate.id === body.deceptionTargetId || units[i].id === body.deceptionTargetId);
        if (matches.length !== 1) throw new Error("Deception target must identify exactly one deployed allied vessel.");
        if (body.deceptionMode === "jam") throw new Error("Jamming emits noise; use conceal or displace for an allied signal assignment.");
        body.deceptionTargetId = matches[0].id;
      }
    }
    const eventualBodies = bodies.length + bodies.reduce((sum, b) => sum + (b.payloads || []).length, 0);
    if (eventualBodies > 32) throw new Error("Active hulls plus purchased payloads exceed engine body capacity.");
    const maxSpeed = baselineConfig.maxSpeed === undefined ? 18 : baselineConfig.maxSpeed;
    const centralRadius = baselineConfig.centralRadius === undefined ? 24 : baselineConfig.centralRadius;
    for (let i = 0; i < bodies.length; i++) {
      const body = bodies[i];
      if (Math.hypot(body.x, body.y) <= centralRadius + body.radius || Math.hypot(body.vx, body.vy) >= maxSpeed) throw new Error("Unsafe initial geometry or speed; no truth-based course adjustment is permitted.");
      for (const other of bodies.slice(i + 1)) if (Math.hypot(body.x - other.x, body.y - other.y) <= body.radius + other.radius) throw new Error("Initial body overlap.");
    }
    const guidancePolicies = {};
    for (let i = 0; i < friendly.length; i++) {
      const unit = defense.units[i];
      friendly[i].controller.prior = clone(prior);
      Object.assign(friendly[i].controller.parameters, { phase: i * Math.PI, evadeInterval: 5, evadeDuration: 0.8 });
      guidancePolicies[friendly[i].id] = {
        doctrine: friendly[i].controller.type, prior: clone(prior), cadence: 0.5, driveForcePerModule: Plans.driveRatedForce(),
        parameters: clone(friendly[i].controller.parameters),
      };
    }
    for (let i = 0; i < enemy.length; i++) {
      enemy[i].controller.prior = clone(prior);
      Object.assign(enemy[i].controller.parameters, { maneuver: purchases[i].maneuver || "none", jinkPhase: i * Math.PI });
      guidancePolicies[enemy[i].id] = {
        doctrine: enemy[i].controller.type, prior: clone(prior), cadence: 0.5, driveForcePerModule: Plans.driveRatedForce(),
        parameters: clone(enemy[i].controller.parameters),
      };
    }
    for (const body of bodies) for (const payload of body.payloads || []) payload.body.controller.prior = clone(prior);
    const attackerLedger = ledger(enemy, purchases, budgetPoints);
    Object.assign(attackerLedger, {
      vehicleCount: enemy.length, requestedRatio: defenseBudget ? budgetPoints / defenseBudget : null,
      realizedRatio: defenderLedger.spentPoints ? attackerLedger.spentPoints / defenderLedger.spentPoints : null,
      packPoints: pattern.reduce((sum, v) => sum + Plans.vehicleCost(v), 0),
      truncation: funded || freePattern ? null : enemy.length === 24 ? "body cap" : remaining < Plans.vehicleCost(pattern[enemy.length % pattern.length]) ? "first unaffordable purchase" : "public approach width",
    });
    const reportLinkByTeam = options.reportLinkByTeam || { friendly: defense.reportLink || "local", enemy: attack.reportLink || "local" };
    for (const team of ["friendly", "enemy"]) {
      if (!["local", "em", "quantum"].includes(reportLinkByTeam[team])) throw new Error("Unsupported team report link.");
      if (reportLinkByTeam[team] === "quantum" && bodies.filter(b => b.team === team).reduce((sum, b) => sum + b.quantumEndpointCount, 0) < 2) throw new Error("Quantum reporting requires two paid active endpoints.");
    }
    const ownEphemerides = team => bodies.filter(b => b.team === team).map(b => ({ id: b.id, x: b.x, y: b.y, vx: b.vx, vy: b.vy, epoch: 0, radius: b.radius }));
    const knowledge = clone(Plans.KNOWLEDGE_ASSUMPTIONS);
    knowledge.communications = `Friendly: ${reportLinkByTeam.friendly}; enemy: ${reportLinkByTeam.enemy}. Links carry delivered reports, not live remote poses or future burns. Quantum requires two actual paid endpoints.`;
    if (options.rulesVersion >= 19) {
      knowledge.runtimeInformation = "Own hardware/state, exact current same-side hull kinematics/ended state and locally delivered sensor estimates; allied module health is not shared.";
      knowledge.communications = `Friendly: ${reportLinkByTeam.friendly}; enemy: ${reportLinkByTeam.enemy}. Allied navigation is exact without radio. Enemy contact reports retain their link delay, paths and jamming; future burns remain unknown. Quantum requires two paid endpoints.`;
    }
    const config = {
      ...clone(baselineConfig), seed, id: `fair:${defense.id}:${attack.id}`,
      name: `${defense.name} / ${attack.name}`, bodies, fairMode: true, missions: [],
      ...(options.rulesVersion === undefined ? {} : { rulesVersion: options.rulesVersion }),
      duration: options.duration === undefined ? 70 : options.duration,
      dt: options.dt === undefined ? 0.05 : options.dt,
      sampleInterval: options.sampleInterval === undefined ? 0.5 : options.sampleInterval,
      noDefense: options.noDefense === undefined ? false : options.noDefense,
      proximityRange: options.proximityRange === undefined ? 6 : options.proximityRange,
      proximityArmingDelay: options.proximityArmingDelay === undefined ? 0.5 : options.proximityArmingDelay,
      priority: options.policyOverride || "time-to-impact",
      layout: "fleet-only", trackerMode: "gravity", reportLink: "local",
      attackerMode: "coast", thrustScale: 1, laserPower: 50, assumedAcceleration: 0.2,
      guidancePolicies, reportLinkByTeam: clone(reportLinkByTeam),
      shareSensorReportsByTeam: { friendly: defense.shareSensorReports !== false, enemy: attack.shareSensorReports !== false },
      friendlyKnowledgeByTeam: { friendly: ownEphemerides("friendly"), enemy: ownEphemerides("enemy") },
      resourceLedger: { defender: defenderLedger, attacker: attackerLedger },
      fairStudy: {
        contractVersion: Plans.CONTRACT.version, defenseId: defense.id, attackId: attack.id,
        procurement: { authored: !!funded, description: funded ? funded.description : attack.description, vehicles: clone(purchases) },
        publicPrior: clone(prior), knowledge,
        truthDebug: { truthSeed, initialFleetPose: { ...fleet }, fleetHeading, fleetSpeed },
        initialAttackMotion: "Public coarse center minus public launch position, divided by arrival-time prior; no interception solver or true velocity.",
        approachComparison: "Fixed public-axis defense, on-axis versus uncertain flank; same defense pose for matched seed.",
        noDefenseControl: "Disable friendly lasers and payload weapon launches only; paid sensing, deception, shields and maneuver persist.",
        geometryValidity: "Safe initial separation only; no guaranteed intercept, no rejection for acquisition or course failure.",
        teamNeutralPhysics: clone(Plans.MODULE_PHYSICS),
        payloadLifecycle: "Only attached functional modules cost points; vessel containers are free bookkeeping. Attached mass transfers on separation with exact inherited carrier velocity, no free launch impulse. Contact fuse is live on release; integral proximity detector arms after the configured delay.",
        proximityFuse: "Integral 360-degree warhead detector with local friendly identification, short range only, no seeker tracks. Conservative round-trip light delay; blast can harm allies. Range zero disables proximity for controlled comparisons.",
      },
    };
    if (!finite(config.duration) || config.duration <= 0 || config.duration > 120 || !finite(config.dt) || config.dt <= 0 || config.dt > 0.25 ||
      !finite(config.sampleInterval) || config.sampleInterval <= 0 || typeof config.noDefense !== "boolean" ||
      Math.ceil(config.duration / config.dt) > 40000 || Math.ceil(config.duration / config.sampleInterval) + 1 > 1500) throw new Error("Invalid bounded experiment controls.");
    return config;
  }
  function forceLimit(own) {
    return own && finite(own.maxDriveForce) && own.maxDriveForce > 0 ? Math.min(100, own.maxDriveForce) : 0;
  }
  function boundedForce(fx, fy, limit) {
    if (!finite(fx) || !finite(fy) || !(limit > 0)) return { fx: 0, fy: 0 };
    const norm = Math.hypot(fx, fy), scale = norm > limit ? limit / norm : 1;
    return { fx: fx * scale, fy: fy * scale };
  }
  function rangedEstimate(track, time) {
    if (!track || !finite(track.x) || !finite(track.y) || !finite(track.epoch) || track.epoch > time ||
      !finite(track.receivedAt) || track.receivedAt > time) return false;
    if (finite(track.deliveredAt) && track.deliveredAt > time) return false;
    // The engine's Gaussian x/y estimate is ranged. Explicit bearing-only flags
    // always take precedence; a bearing observation is never projected to range.
    if (track.ranged === false || track.bearingOnly === true || track.measurementType === "bearing" || track.kind === "bearing") return false;
    return true;
  }
  function rangedTrack(track, time) {
    return rangedEstimate(track, time) && time - track.receivedAt <= 10;
  }
  function validateStandingOrder(order) {
    if (!order || order.trigger !== "delivered-contact" ||
      !["first", "grouped", "larger"].includes(order.priority)) throw new Error("Unsupported delivered-contact standing order.");
  }
  function estimateAt(track, time) {
    const age = clamp(time - track.epoch, 0, 20);
    return {
      x: track.x + (finite(track.vx) ? track.vx : 0) * age,
      y: track.y + (finite(track.vy) ? track.vy : 0) * age,
    };
  }
  function chooseContact(packet, preferences = {}) {
    const time = packet && packet.time;
    if (!finite(time)) return null;
    const tracks = (packet.tracks || []).filter(track => rangedTrack(track, time));
    if (!tracks.length) return null;
    const earliest = (a, b) => (finite(a.createdAt) ? a.createdAt : a.receivedAt) -
      (finite(b.createdAt) ? b.createdAt : b.receivedAt) || String(a.id).localeCompare(String(b.id));
    tracks.sort(earliest);
    const priority = preferences.priority || "first";
    if (priority === "grouped") {
      const radius = finite(preferences.groupRadius) ? clamp(preferences.groupRadius, 1, 100) : 20;
      const scores = new Map();
      for (const track of tracks) {
        const a = estimateAt(track, time);
        let score = 0;
        for (const neighbor of tracks) {
          const b = estimateAt(neighbor, time);
          const uncertainty = Math.max(0, finite(track.positionSigma) ? track.positionSigma : 0) +
            Math.max(0, finite(neighbor.positionSigma) ? neighbor.positionSigma : 0);
          // Broad uncertain beliefs are not counted as certain compact groups.
          if (Math.hypot(a.x - b.x, a.y - b.y) + uncertainty <= radius) score++;
        }
        scores.set(track, score);
      }
      tracks.sort((a, b) => scores.get(b) - scores.get(a) || earliest(a, b));
      return { track: tracks[0], selectionMeaning: "Grouped delivered-position beliefs; uncertainty widens separation." };
    }
    if (priority === "larger") {
      const proxy = track => {
        if (finite(track.observedExtent)) return Math.max(0, track.observedExtent - (finite(track.extentSigma) ? track.extentSigma : 0));
        if (finite(track.sizeProxy)) return Math.max(0, track.sizeProxy - (finite(track.sizeProxySigma) ? track.sizeProxySigma : 0));
        return null;
      };
      const observed = tracks.filter(track => proxy(track) !== null);
      if (observed.length) {
        observed.sort((a, b) => proxy(b) - proxy(a) || earliest(a, b));
        return { track: observed[0], selectionMeaning: "Larger measured extent or weak sensor-return size proxy, never true hull size." };
      }
      return { track: tracks[0], selectionMeaning: "Larger unavailable: explicit earliest-contact fallback (no size inferred from truth)." };
    }
    return { track: tracks[0], selectionMeaning: "Earliest delivered ranged contact." };
  }
  function selectLaunchContact(packet, order) {
    if (!order) return null;
    validateStandingOrder(order);
    const selection = chooseContact(packet, order);
    if (!selection || !order.reserveId) return null;
    return { trackId: selection.track.id, reserveId: order.reserveId };
  }
  function predictMotion(state, duration, mu, acceleration = { x: 0, y: 0 }, maxSpeed = Infinity, avoidRadius = 0) {
    if (!Kinematics || typeof Kinematics.integrateStep !== "function") throw new Error("Guidance requires the shared orbital integrator.");
    let predicted = { x: state.x, y: state.y, vx: state.vx, vy: state.vy };
    for (let elapsed = 0; elapsed < duration - 1e-9;) {
      const dt = Math.min(1, duration - elapsed);
      const next = Kinematics.integrateStep(predicted, dt, mu, acceleration, 1, maxSpeed);
      if (avoidRadius > 0) {
        const crossing = Kinematics.sweptCircle(predicted, next, { x: 0, y: 0 }, { x: 0, y: 0 }, avoidRadius);
        if (crossing !== null) return { ...next, blocked: true, collisionAfter: elapsed + dt * crossing };
      }
      predicted = next;
      elapsed += dt;
    }
    return predicted;
  }
  function planIntercept(own, target, maxAcceleration, physics = {}, defended = null) {
    const mu = finite(physics.mu) ? physics.mu : 0, maxSpeed = finite(physics.maxSpeed) ? physics.maxSpeed : Infinity;
    const samples = [];
    const avoidRadius = (physics.centralRadius || 0) + (own.radius || 0);
    let free = own, goal = target, guard = defended, closestGuard = Infinity, deadline = 120, entry = null;
    for (let t = 1; t <= 120; t++) {
      const previousGoal = goal, previousGuard = guard;
      free = predictMotion(free, 1, mu, undefined, maxSpeed);
      goal = predictMotion(goal, 1, mu, undefined, maxSpeed);
      if (guard) {
        guard = predictMotion(guard, 1, mu, undefined, maxSpeed);
        const distance = Math.hypot(goal.x - guard.x, goal.y - guard.y);
        if (distance < closestGuard) { closestGuard = distance; deadline = t; }
        const hit = Kinematics.sweptCircle(previousGoal, goal, previousGuard, guard, (physics.blastRadius || 0) + (defended.radius || 0));
        if (entry === null && hit !== null) entry = t - 1 + hit;
      }
      samples.push({ time: t, free, goal });
    }
    if (guard && entry !== null) deadline = entry;
    const permitted = samples.filter(s => s.time <= deadline);
    let best = { ax: 0, ay: 0, timeToGo: 0, reachable: false, predictedMiss: Math.hypot(target.x - own.x, target.y - own.y), protectedDeadline: guard ? deadline : null };
    for (const sample of permitted) {
      const { time, free, goal } = sample, scale = 2 / (time * time);
      let ax = (goal.x - free.x) * scale, ay = (goal.y - free.y) * scale;
      const needed = Math.hypot(ax, ay), reachMiss = Math.max(0, (needed - maxAcceleration) / scale);
      if (reachMiss < best.predictedMiss) {
        const bound = needed > maxAcceleration ? maxAcceleration / needed : 1;
        best = { ax: ax * bound, ay: ay * bound, timeToGo: time, reachable: false,
          predictedMiss: reachMiss, protectedDeadline: guard ? deadline : null };
      }
      if (needed > maxAcceleration) continue;
      // Refine the constant burn against the same nonlinear gravity used by the simulator.
      let blocked = false;
      for (let i = 0; i < 3; i++) {
        const predicted = predictMotion(own, time, mu, { x: ax, y: ay }, maxSpeed, avoidRadius);
        if (predicted.blocked) { blocked = true; break; }
        ax += (goal.x - predicted.x) * scale;
        ay += (goal.y - predicted.y) * scale;
      }
      if (blocked || Math.hypot(ax, ay) > maxAcceleration) continue;
      const predicted = predictMotion(own, time, mu, { x: ax, y: ay }, maxSpeed, avoidRadius);
      if (predicted.blocked) continue;
      const miss = Math.hypot(goal.x - predicted.x, goal.y - predicted.y);
      if (miss <= 0.25) return { ax, ay, timeToGo: time, reachable: true, predictedMiss: miss,
        protectedDeadline: guard ? deadline : null };
    }
    const predicted = predictMotion(own, best.timeToGo, mu, { x: best.ax, y: best.ay }, maxSpeed);
    const goalAtBest = predictMotion(target, best.timeToGo, mu, undefined, maxSpeed);
    best.predictedMiss = Math.hypot(predicted.x - goalAtBest.x, predicted.y - goalAtBest.y);
    return best;
  }
  function avoidCentralBody(own, command, physics) {
    if (!(physics.centralRadius > 0) || !(forceLimit(own) > 0)) return command;
    const horizon = Math.max(15, Math.min(120, command.timeToGo || 60));
    const radius = physics.centralRadius + (own.radius || 0) + 2;
    const mu = finite(physics.mu) ? physics.mu : 0;
    const forecast = force => predictMotion(own, horizon, mu,
      { x: force.fx / own.mass, y: force.fy / own.mass }, physics.maxSpeed, radius);
    const requested = forecast(command);
    if (!requested.blocked) return command;
    const r = Math.hypot(own.x, own.y), moving = Math.hypot(own.vx, own.vy) > 1e-9;
    const vx = moving ? own.vx : -own.y / r, vy = moving ? own.vy : own.x / r;
    const speed = Math.hypot(vx, vy), limit = forceLimit(own);
    const alternatives = [
      { fx: -vy / speed * limit, fy: vx / speed * limit },
      { fx: vy / speed * limit, fy: -vx / speed * limit },
      { fx: own.x / r * limit, fy: own.y / r * limit },
    ].map(force => ({ force, prediction: forecast(force) }));
    alternatives.sort((a, b) => Number(!!a.prediction.blocked) - Number(!!b.prediction.blocked) ||
      (a.prediction.blocked ? b.prediction.collisionAfter - a.prediction.collisionAfter :
        Math.hypot(a.force.fx - command.fx, a.force.fy - command.fy) - Math.hypot(b.force.fx - command.fx, b.force.fy - command.fy)));
    const best = alternatives[0];
    if (best.prediction.blocked && best.prediction.collisionAfter <= requested.collisionAfter) return {
      ...command, interceptFeasible: false, mode: "unavoidable-surface-risk",
    };
    return { ...command, ...best.force, interceptFeasible: false, mode: "central-body-avoidance",
      selectionReason: best.prediction.blocked ? "No tested burn clears the surface; delay collision with bounded thrust." :
        "Predicted surface crossing: choose a bounded clearing burn before resuming interception." };
  }
  function selectGuidanceTarget(packet, preferences, defended) {
    const physics = packet.physics || {}, mu = finite(physics.mu) ? physics.mu : 0;
    const own = packet.own, peers = (packet.peers || []).filter(p => finite(p.sentAt) && finite(p.deliveredAt) &&
      p.deliveredAt <= packet.time && p.sentAt <= packet.time && packet.time - p.sentAt <= 10);
    const candidates = [];
    for (const track of packet.tracks || []) {
      if (!chooseContact({ ...packet, tracks: [track] }, preferences)) continue;
      const target = predictMotion({ ...track, vx: finite(track.vx) ? track.vx : 0, vy: finite(track.vy) ? track.vy : 0 },
        Math.min(20, Math.max(0, packet.time - track.epoch)), mu);
      const plan = planIntercept(own, target, forceLimit(own) / own.mass, physics, defended);
      let claimed = 0, betterPositioned = 0;
      for (const peer of peers) {
        if (!peer.own || !(peer.own.mass > 0) || !(peer.own.maxDriveForce > 0)) continue;
        const peerTarget = peer.target && estimateAt(peer.target, packet.time);
        const gate = Math.min(12, Math.max(2, 3 * Math.hypot(track.positionSigma || 0, peer.target && peer.target.positionSigma || 0)));
        const sameTarget = peerTarget && Math.hypot(peerTarget.x - target.x, peerTarget.y - target.y) <= gate;
        const committed = finite(peer.interceptAt) && peer.interceptAt > packet.time && peer.target;
        if (committed && !sameTarget) continue;
        if (committed) claimed++;
        const force = peer.force || { fx: 0, fy: 0 };
        const peerOwn = predictMotion(peer.own, packet.time - peer.sentAt, mu,
          { x: force.fx / peer.own.mass, y: force.fy / peer.own.mass }, physics.maxSpeed);
        let peerTime = committed ? peer.interceptAt - packet.time : Infinity;
        if (!committed) {
          const a = peer.own.maxDriveForce / peer.own.mass;
          for (let t = 1; t <= 120; t++) {
            if (Math.hypot(target.x - peerOwn.x + (target.vx - peerOwn.vx) * t,
              target.y - peerOwn.y + (target.vy - peerOwn.vy) * t) <= 0.5 * a * t * t) { peerTime = t; break; }
          }
        }
        if (peerTime < plan.timeToGo - 0.5 || Math.abs(peerTime - plan.timeToGo) <= 0.5 &&
          String(peer.sourceId).localeCompare(String(own.id)) < 0) betterPositioned++;
      }
      candidates.push({ track, target, plan, claimed, betterPositioned });
    }
    candidates.sort((a, b) => Number(b.plan.reachable) - Number(a.plan.reachable) ||
      a.claimed - b.claimed || a.betterPositioned - b.betterPositioned ||
      (a.plan.reachable ? a.plan.timeToGo - b.plan.timeToGo : a.plan.predictedMiss - b.plan.predictedMiss) ||
      String(a.track.id).localeCompare(String(b.track.id)));
    const locked = candidates.find(c => c.track.id === packet.lockedTrackId);
    if (locked && locked.plan.reachable) {
      const easier = candidates.find(c => c !== locked && c.plan.reachable && !c.claimed && !c.betterPositioned &&
        c.plan.timeToGo + 1 < locked.plan.timeToGo);
      return { ...(easier || locked), reason: easier ? "Earlier unclaimed intercept; no delivered peer estimate has a better opportunity." :
        "Retain feasible target commitment." };
    }
    return candidates.length ? { ...candidates[0], reason: locked ? "Previous intercept is no longer feasible; select best delivered alternative." :
      "Acquire from delivered estimates, accounting for peer commitments and maneuver capability." } : null;
  }
  function guidanceCommand(packet) {
    const own = packet && packet.own, time = packet && packet.time;
    if (!own || !["x", "y", "vx", "vy", "mass"].every(k => finite(own[k])) || !(own.mass > 0) || !finite(time)) return { fx: 0, fy: 0 };
    const controller = packet.controller || {};
    const limit = forceLimit(own), parameters = packet.parameters || controller.parameters || {};
    if (parameters.guidanceTargetId) packet = { ...packet, tracks: (packet.tracks || []).filter(q => q.id === parameters.guidanceTargetId) };
    const doctrine = packet.doctrine || controller.type || "guided";
    if (!limit || doctrine === "coast") return { fx: 0, fy: 0, mode: "coast" };
    if (doctrine === "evasive") return defenderCommand(packet);
    const physics = packet.physics || {}, mu = finite(physics.mu) ? physics.mu : 0;
    const defended = packet.defended ? { ...packet.defended,
      ...predictMotion(packet.defended, Math.max(0, time - packet.defended.epoch), mu) } : null;
    const preferences = { priority: parameters.priority || "first" };
    const explicit = parameters.guidanceTargetId && (packet.tracks || []).find(q =>
      q.id === parameters.guidanceTargetId && rangedEstimate(q, time));
    const selected = parameters.guidanceTargetId ? explicit && { track: explicit,
      reason: "Player-designated contact: pursue its last reported trajectory, without automatic retargeting." } :
      own.warhead ? selectGuidanceTarget(packet, preferences, defended) : chooseContact(packet, preferences);
    if (!selected) return avoidCentralBody(own, { fx: 0, fy: 0, mode: "coarse-prior-coast" }, physics);
    const track = selected.track, age = Math.max(0, time - track.epoch);
    const target = selected.target || predictMotion({ ...track, vx: finite(track.vx) ? track.vx : 0, vy: finite(track.vy) ? track.vy : 0 }, age, mu);
    const maxAcceleration = limit / own.mass, plan = selected.plan || planIntercept(own, target, maxAcceleration, physics, defended);
    const dx = target.x - own.x, dy = target.y - own.y, distance = Math.hypot(dx, dy);
    let { ax, ay } = plan;
    if ((parameters.maneuver || controller.maneuver) === "jink" && distance > 25 && time % 5 < 0.5) {
      const side = Math.sin(time + (parameters.jinkPhase || 0)) < 0 ? -1 : 1;
      ax += -dy / Math.max(1, distance) * maxAcceleration * 0.2 * side;
      ay += dx / Math.max(1, distance) * maxAcceleration * 0.2 * side;
    }
    return avoidCentralBody(own, { ...boundedForce(ax * own.mass, ay * own.mass, limit),
      mode: plan.reachable ? "delivered-ranged-guidance" : "best-effort-unreachable-intercept",
      trackId: track.id, timeToGo: plan.timeToGo, interceptFeasible: plan.reachable,
      reportAge: time - track.receivedAt, lastKnown: time - track.receivedAt > 10,
      predictedMiss: plan.predictedMiss, protectedDeadline: plan.protectedDeadline, selectionReason: selected.reason }, physics);
  }
  function defenderCommand(packet) {
    const own = packet && packet.own, time = packet && packet.time;
    if (!own || !finite(own.x) || !finite(own.y) || !finite(time)) return { fx: 0, fy: 0 };
    const p = packet.parameters || packet.controller && packet.controller.parameters || {}, interval = finite(p.evadeInterval) && p.evadeInterval > 0 ? p.evadeInterval : 5;
    const duration = finite(p.evadeDuration) ? clamp(p.evadeDuration, 0, interval) : 0.8;
    if (((time % interval) + interval) % interval >= duration) return { fx: 0, fy: 0 };
    const radius = Math.hypot(own.x, own.y), side = Math.sin(Math.floor(time / interval) * Math.PI + (p.phase || 0) + 0.1) < 0 ? -1 : 1;
    if (radius < 1) return { fx: 0, fy: 0 };
    const force = forceLimit(own);
    return boundedForce(own.x / radius * force * side, own.y / radius * force * side, force);
  }
  function commandFor(packet) {
    const command = guidanceCommand(packet);
    if (!packet || !finite(packet.time) || !packet.own) return command;
    const controller = packet.controller || {};
    const payloads = (packet.payloads || []).filter(payload => payload.available);
    for (const payload of payloads) {
      const order = payload.standingOrder || controller.standingOrder;
      if (!order) continue;
      const launch = selectLaunchContact(packet, { ...order, reserveId: payload.id });
      if (launch) {
        const selection = chooseContact(packet, order);
        return { ...command, launch, launchSelectionMeaning: selection.selectionMeaning };
      }
    }
    return command;
  }
  return Object.freeze({
    VERSION: "fair-terminal-2", PUBLIC_PRIOR, createScenario, buildScenario: createScenario,
    guidanceCommand, commandFor, defenderCommand, chooseContact, selectLaunchContact, planIntercept,
    MODULE_PHYSICS: Plans.MODULE_PHYSICS,
  });
});
