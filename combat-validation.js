/*
 * Scenario builders, plan studies, and config/order validation. Extracted from combat-model.js.
 */
(function (root, factory) {
  "use strict";
  const api = factory();
  if (typeof module === "object" && module.exports) module.exports = api;
  else root.CombatValidation = api;
})(typeof globalThis !== "undefined" ? globalThis : this, function () {
  "use strict";
  function create(deps) {
    const {
      ATTACK_BUDGET, DEFAULTS, FAIR_MODULE_PHYSICS, FIRE_POLICIES, LIMITS, MODULE_CATALOG,
      PLAN_CONTRACT, PRESETS, TAU, clamp, clone, experimentDefaults, integrateStep, limitSpeed,
      quoteText, rng, spectralLawApi, sweptCircle, wrapAngle,
      Physical, FairCombatMod, OrdinaryRules, SignalStrategyMod,
    } = deps;
    if (!Physical || !FairCombatMod || !OrdinaryRules || !SignalStrategyMod) {
      throw new Error("CombatValidation requires Physical, FairCombatMod, OrdinaryRules, and SignalStrategyMod.");
    }
  function module(type, hp, mass) { return { id: type, type, hp, maxHp: hp, mass, alive: true }; }
  function ship(id, x, y, c) {
    const v = Math.sqrt(c.mu / Math.hypot(x, y)), a = Math.atan2(y, x);
    return { id, kind: "ship", role: "orbital patrol", team: "friendly", x, y, vx: -v * Math.sin(a), vy: v * Math.cos(a), radius: 3.5, hullMass: 25, alive: true, signature: 1,
      modules: [module("sensor", 35, 6), module("laser", 50, 10), module("drive", 50, 15)], burns: [] };
  }
  function plannedCourse(start, target, impact, c) {
    function advance(s, t) { let n = { ...s }; for (let q = 0; q < t - 1e-9; q += 0.1) n = integrateStep(n, Math.min(0.1, t - q), c.mu); return n; }
    const goal = advance(target, impact), s = { ...start, vx: (goal.x - start.x) / impact, vy: (goal.y - start.y) / impact };
    for (let i = 0; i < 7; i++) { const end = advance(s, impact); s.vx += (goal.x - end.x) / impact; s.vy += (goal.y - end.y) / impact; }
    return s;
  }
  function burnForce(body, time, c) {
    const force = { x: 0, y: 0 };
    if (body.fairControlled && body.alive && body.controlForce) {
      const drives = body.modules.filter(m => m.type === "drive" && !m.payloadId && m.hp > 0).length;
      const magnitude = Math.hypot(body.controlForce.fx, body.controlForce.fy);
      const scale = magnitude > 0 ? Math.min(1, Math.min(LIMITS.maxThrust, Physical.driveForceLimit(drives, body.controlEmergency === true)) / magnitude) : 0;
      force.x = body.controlForce.fx * scale; force.y = body.controlForce.fy * scale;
      return force;
    }
    for (const burn of body.burns || []) if (time >= burn.start - 1e-9 && time < burn.end - 1e-9) {
      force.x += burn.fx * c.thrustScale; force.y += burn.fy * c.thrustScale;
    }
    const magnitude = Math.hypot(force.x, force.y);
    if (magnitude > LIMITS.maxThrust) { force.x *= LIMITS.maxThrust / magnitude; force.y *= LIMITS.maxThrust / magnitude; }
    return force;
  }
  function advanceProgram(body, duration, c, step = 0.025) {
    let s = { ...body }, t = 0;
    const mass = body.hullMass + body.modules.reduce((n, m) => n + m.mass, 0);
    while (t < duration - 1e-9) {
      let h = Math.min(step, duration - t);
      for (const burn of body.burns || []) for (const boundary of [burn.start, burn.end]) if (boundary > t + 1e-9) h = Math.min(h, boundary - t);
      const previous = s;
      s = integrateStep(s, h, c.mu, burnForce(body, t, c), mass, c.maxSpeed);
      if (sweptCircle(previous, s, { x: 0, y: 0 }, { x: 0, y: 0 }, c.centralRadius + body.radius) !== null) s.centralCrossing = true;
      t += h;
    }
    return s;
  }
  function experimentBodies(c) {
    const fleet = ship("patrol-1", 220, 0, c), second = ship("patrol-2", 220, 8, c);
    const missile = { id: "warhead-1", kind: "missile", role: "mission-solved preplanned interceptor", team: "enemy",
      x: 380, y: -100, vx: 0, vy: 0, radius: 1.2, hullMass: 2, signature: c.coldSignature,
      alive: true, modules: [module("drive", 18, 6), module("warhead", 24, 4)], burns: [] };
    if (c.experimentShield) missile.modules.unshift(module("shield", 35, c.shieldMass));
    const heading = Math.atan2(fleet.y - missile.y, fleet.x - missile.x), random = rng(c.seed);
    if (c.attackerMode === "jink") for (let start = 3, i = 0; start < 39; start += c.jinkInterval, i++) {
      const direction = (i % 2 ? -1 : 1) * (0.8 + 0.2 * Math.tanh(random()));
      missile.burns.push({ start, end: Math.min(40, start + c.jinkDuration),
        fx: -Math.sin(heading) * c.jinkForce * direction, fy: Math.cos(heading) * c.jinkForce * direction });
    }
    const impactAt = 42, goal = advanceProgram(fleet, impactAt, c);
    missile.vx = (goal.x - missile.x) / impactAt; missile.vy = (goal.y - missile.y) / impactAt;
    for (let iteration = 0; iteration < 10; iteration++) {
      const end = advanceProgram(missile, impactAt, c), ex = goal.x - end.x, ey = goal.y - end.y;
      if (Math.hypot(ex, ey) < 1e-7) break;
      const epsilon = 1e-4, dx = advanceProgram({ ...missile, vx: missile.vx + epsilon }, impactAt, c);
      const dy = advanceProgram({ ...missile, vy: missile.vy + epsilon }, impactAt, c);
      const a = (dx.x - end.x) / epsilon, b = (dy.x - end.x) / epsilon, d = (dx.y - end.y) / epsilon, e = (dy.y - end.y) / epsilon;
      const det = a * e - b * d;
      if (Math.abs(det) < 1e-8) break;
      missile.vx += (e * ex - b * ey) / det; missile.vy += (a * ey - d * ex) / det;
    }
    limitSpeed(missile, c.maxSpeed);
    missile.shieldHeading = Math.atan2(missile.vy, missile.vx);
    const end = advanceProgram(missile, impactAt, c), missDistance = Math.hypot(end.x - goal.x, end.y - goal.y);
    c.mission = { targetId: fleet.id, impactAt, goal: { x: goal.x, y: goal.y }, missDistance,
      feasible: missDistance < 0.01 && !end.centralCrossing && !goal.centralCrossing,
      centralCrossing: !!end.centralCrossing, declaredLaunch: { x: missile.x, y: missile.y, vx: missile.vx, vy: missile.vy },
      burnSchedule: clone(missile.burns), noDefenseImpact: missDistance < fleet.radius + missile.radius && !end.centralCrossing && !goal.centralCrossing };
    const outward = Math.atan2(missile.y - fleet.y, missile.x - fleet.x);
    fleet.sensorHeading = outward; second.sensorHeading = outward;
    if (c.layout !== "fleet-only") {
      const x = fleet.x + (missile.x - fleet.x) * c.picketLead - Math.sin(outward) * c.picketOffset;
      const y = fleet.y + (missile.y - fleet.y) * c.picketLead + Math.cos(outward) * c.picketOffset;
      Object.assign(second, ship("picket-1", x, y, c), { role: "detached orbital picket",
        sensorHeading: outward + (c.layout === "rear-picket" ? Math.PI : 0), sensorWidth: c.picketWidth });
      if (c.layout === "sensor-relay") {
        const laser = second.modules.find(m => m.type === "laser");
        second.modules = second.modules.filter(m => m !== laser);
        fleet.modules.push({ ...laser, id: "laser-relocated" });
        second.role = "detached sensor-only relay";
      }
    }
    c.budgetLedger = [fleet, second].map(b => ({ nodeId: b.id,
      sensors: b.modules.filter(m => m.type === "sensor").length, lasers: b.modules.filter(m => m.type === "laser").length,
      drives: b.modules.filter(m => m.type === "drive").length,
      hullMass: b.hullMass, moduleMass: b.modules.reduce((sum, m) => sum + m.mass, 0),
      assignedLaserPower: b.modules.filter(m => m.type === "laser").length * c.laserPower,
      assignedSensorPower: b.modules.filter(m => m.type === "sensor").length * c.sensorPower }));
    return [fleet, second, missile];
  }
  function createScenario(id = "missile-defense", overrides = {}) {
    const p = PRESETS.find(x => x.id === id);
    if (!p) throw new Error(`Unknown scenario: ${id}`);
    const c = { ...DEFAULTS, ...p.defaults, ...clone(overrides), id, presetId: id, name: p.name };
    if (!Object.prototype.hasOwnProperty.call(overrides, "sampleInterval")) c.sampleInterval = Math.max(DEFAULTS.sampleInterval, c.duration / (LIMITS.maxFrames - 1));
    if (!c.bodies && c.layout !== "legacy") c.bodies = experimentBodies(c);
    if (!c.bodies) {
      const defender = ship("patrol-1", 220, 0, c);
      c.bodies = [defender];
      if (id === "moving-formation") c.bodies.push(ship("patrol-2", 232, 6, c), ship("patrol-3", 208, -6, c));
      const count = id === "decoy-salvo" ? 5 : id === "moving-formation" ? 3 : 1;
      for (let i = 0; i < count; i++) {
        const covert = id === "covert-pass", decoy = id === "decoy-salvo" && i < 4;
        const start = { x: covert ? 300 : 380 + i * 7, y: covert ? -140 : -100 + i * 26 };
        const s = covert ? { ...start, vx: -1.3, vy: 3.5 } : plannedCourse(start, defender, 42 + i * 3, c);
        const b = { id: `${decoy ? "decoy" : covert ? "intruder" : "warhead"}-${i + 1}`, kind: decoy ? "decoy" : covert ? "ship" : "missile",
          role: covert ? "covert pass" : decoy ? "unarmed emitting decoy" : "preplanned interceptor", team: "enemy", ...s, radius: covert ? 3 : 1.2, hullMass: covert ? 15 : 2,
          alive: true, signature: covert ? 0.6 : 1.4, shieldHeading: Math.atan2(defender.y - s.y, defender.x - s.x),
          modules: [module("drive", 18, 6)], burns: [] };
        if (!covert && !decoy) b.modules.push(module("warhead", 24, 4));
        if (covert || id === "sneak-attack" || id === "decoy-salvo") b.modules.push(module("deceiver", 20, 3));
        if (id === "shield-saturation") {
          b.modules.unshift(module("shield", 35, c.shieldMass));
          b.burns = [{ start: 3, end: 8, fx: -2, fy: 0 }];
        }
        c.bodies.push(b);
      }
    }
    c.durationS = c.duration; c.dtS = c.dt;
    validateConfig(c);
    return c;
  }
  function pointLedger(bodies, quantum = false) {
    const nodes = bodies.map(b => {
      const installed = { hull: 1 };
      for (const m of b.modules) installed[m.type] = (installed[m.type] || 0) + 1;
      if (quantum) installed["quantum-endpoint"] = 1;
      const points = Object.entries(installed).reduce((sum, [type, count]) => sum + MODULE_CATALOG[type].points * count, 0);
      return { nodeId: b.id, installed, points, hullMass: b.hullMass,
        moduleMass: b.modules.reduce((sum, m) => sum + m.mass, 0) };
    });
    return { nodes, spentPoints: nodes.reduce((sum, n) => sum + n.points, 0),
      totalMass: nodes.reduce((sum, n) => sum + n.hullMass + n.moduleMass, 0),
      catalog: clone(MODULE_CATALOG), provisional: true, emRadioIncludedInHull: true };
  }
  function validatePlanVehicle(v) {
    if (!v || typeof v.id !== "string" || !v.id.length || v.id.length > 100) throw new Error("Vehicle IDs must be nonempty bounded strings.");
    if (typeof v.armed !== "boolean" || typeof v.shield !== "boolean") throw new Error("Vehicle armed and shield must be boolean.");
    if (!["none", "conceal", "displace", "jam"].includes(v.deceptionMode) || !["coast", "jink"].includes(v.maneuver)) throw new Error("Unsupported vehicle deception or maneuver.");
    for (const key of ["approachAngle", "shieldFacingOffset", "deceptionFacingOffset"]) {
      if (!Number.isFinite(v[key]) || Math.abs(v[key]) > Math.PI) throw new Error(`${key} must be radians in [-π,π].`);
    }
    if (!Number.isFinite(v.impactTime) || v.impactTime < 10 || v.impactTime > LIMITS.maxDuration) throw new Error("Vehicle impactTime must be in [10,300].");
    const allowed = new Set(["id", "armed", "shield", "deceptionMode", "approachAngle", "impactTime", "maneuver", "shieldFacingOffset", "deceptionFacingOffset"]);
    for (const key of Object.keys(v)) if (!allowed.has(key)) throw new Error(`Unsupported vehicle field: ${key}`);
    return MODULE_CATALOG.hull.points + MODULE_CATALOG.drive.points + (v.armed ? MODULE_CATALOG.warhead.points : 0) +
      (v.shield ? MODULE_CATALOG.shield.points : 0) + (v.deceptionMode !== "none" ? MODULE_CATALOG.deceiver.points : 0);
  }
  function solvePlanMission(body, target, impactAt, c) {
    const goal = advanceProgram(target, impactAt, c);
    body.vx = (goal.x - body.x) / impactAt; body.vy = (goal.y - body.y) / impactAt;
    for (let iteration = 0; iteration < 14; iteration++) {
      const end = advanceProgram(body, impactAt, c), ex = goal.x - end.x, ey = goal.y - end.y;
      if (Math.hypot(ex, ey) < 1e-7) break;
      const epsilon = 1e-4, dx = advanceProgram({ ...body, vx: body.vx + epsilon }, impactAt, c);
      const dy = advanceProgram({ ...body, vy: body.vy + epsilon }, impactAt, c);
      const a = (dx.x - end.x) / epsilon, b = (dy.x - end.x) / epsilon;
      const d = (dx.y - end.y) / epsilon, e = (dy.y - end.y) / epsilon, det = a * e - b * d;
      if (Math.abs(det) < 1e-8) break;
      body.vx += clamp((e * ex - b * ey) / det, -c.maxSpeed, c.maxSpeed);
      body.vy += clamp((a * ey - d * ex) / det, -c.maxSpeed, c.maxSpeed);
    }
    if (Math.hypot(body.vx, body.vy) > c.maxSpeed) throw new Error(`Vehicle ${body.id}: launch requires excessive speed.`);
    const end = advanceProgram(body, impactAt, c), missDistance = Math.hypot(end.x - goal.x, end.y - goal.y);
    return { bodyId: body.id, targetId: target.id, impactAt, goal: { x: goal.x, y: goal.y }, missDistance,
      feasible: missDistance < 0.01 && !end.centralCrossing && !goal.centralCrossing,
      centralCrossing: !!end.centralCrossing, declaredLaunch: { x: body.x, y: body.y, vx: body.vx, vy: body.vy },
      burnSchedule: clone(body.burns), noDefenseImpact: false };
  }
  // Construction-time truth audit only. Its output is not delivered to controllers.
  function auditPlanApproaches(c) {
    const friendly = c.bodies.filter(b => b.team === "friendly"), attackers = c.bodies.filter(b => b.team === "enemy");
    let states = new Map(c.bodies.map(b => [b.id, { ...b, mass: b.hullMass + b.modules.reduce((sum, m) => sum + m.mass, 0) }]));
    for (const mission of c.missions) Object.assign(mission, { firstCollision: null, minimumFriendlyDistance: Infinity });
    const horizon = Math.max(...c.missions.map(m => m.impactAt));
    for (let t = 0; t < horizon - 1e-9;) {
      let h = Math.min(c.dt, 0.05, horizon - t);
      for (const mission of c.missions) if (mission.impactAt > t + 1e-9) h = Math.min(h, mission.impactAt - t);
      for (const b of attackers) for (const burn of b.burns) for (const boundary of [burn.start, burn.end]) {
        if (boundary > t + 1e-9) h = Math.min(h, boundary - t);
      }
      const next = new Map(c.bodies.map(b => {
        const s = states.get(b.id);
        return [b.id, integrateStep(s, h, c.mu, burnForce(b, t, c), s.mass, c.maxSpeed)];
      }));
      for (let i = 0; i < attackers.length; i++) {
        const b = attackers[i], mission = c.missions[i], a = states.get(b.id), z = next.get(b.id);
        if (t >= mission.impactAt - 1e-9) continue;
        if (sweptCircle(a, z, { x: 0, y: 0 }, { x: 0, y: 0 }, c.centralRadius + b.radius) !== null) mission.centralCrossing = true;
        for (const f of friendly) {
          const fa = states.get(f.id), fz = next.get(f.id);
          mission.minimumFriendlyDistance = Math.min(mission.minimumFriendlyDistance, Math.hypot(z.x - fz.x, z.y - fz.y));
          const fraction = sweptCircle(a, z, fa, fz, b.radius + f.radius);
          if (fraction !== null && (!mission.firstCollision || t + h * fraction < mission.firstCollision.time)) {
            mission.firstCollision = { bodyId: f.id, time: t + h * fraction, armed: b.modules.some(m => m.type === "warhead") };
          }
        }
      }
      states = next; t += h;
    }
    for (const mission of c.missions) {
      mission.feasible = mission.feasible && !mission.centralCrossing;
      mission.noDefenseImpact = mission.feasible && !!mission.firstCollision && mission.firstCollision.armed;
      mission.approachViable = mission.feasible && !!mission.firstCollision;
    }
    return c.missions;
  }
  function createPlanScenario(defensePlan, attackPlan, options = {}) {
    for (const [label, plan] of [["Defense", defensePlan], ["Attack", attackPlan]]) {
      if (!plan || typeof plan.id !== "string" || !plan.id.length || plan.id.length > 100) throw new Error(`${label} plan requires a bounded nonempty ID.`);
    }
    const config = defensePlan.config || {}, allowedConfig = new Set([
      "layout", "reportLink", "trackerMode", "priority", "scoutWidth", "scoutDuty", "targeterWidth", "targeterDuty",
      "sensorCadence", "processingLatency", "minSNR", "hitThreshold",
      "assumedTargetRadius", "assumedAcceleration", "picketLead", "picketOffset", "picketWidth", "replayLag",
      "duration", "dt", "sampleInterval",
    ]);
    for (const key of Object.keys(config)) {
      if (allowedConfig.has(key)) continue;
      // A planner may restate fixed baseline values, but cannot change study physics.
      const baseline = { ...DEFAULTS, ...experimentDefaults };
      if (!(key in baseline) || config[key] !== baseline[key]) throw new Error(`Defense field ${key} changes fixed study physics or is unsupported.`);
    }
    for (const key of Object.keys(options)) if (!["seed", "policyOverride", "noDefense", "duration", "dt", "sampleInterval", "attackBudgetPoints"].includes(key)) throw new Error(`Unsupported plan option: ${key}`);
    if (!Array.isArray(attackPlan.vehicles) || !attackPlan.vehicles.length || attackPlan.vehicles.length > PLAN_CONTRACT.maxAttackers) throw new Error("Attack requires 1..24 vehicle templates.");
    const ids = new Set();
    const packPoints = attackPlan.vehicles.reduce((sum, v) => {
      const cost = validatePlanVehicle(v);
      if (ids.has(v.id)) throw new Error("Vehicle template IDs must be unique."); ids.add(v.id);
      return sum + cost;
    }, 0);
    const explicitBudget = options.attackBudgetPoints !== undefined ? options.attackBudgetPoints : attackPlan.budgetPoints;
    const budgetPoints = explicitBudget === undefined ? ATTACK_BUDGET : explicitBudget;
    if (!Number.isSafeInteger(budgetPoints) || budgetPoints < 0 || budgetPoints > 1000000) throw new Error("Attack budget must be a nonnegative bounded integer.");
    if (explicitBudget === undefined && packPoints > budgetPoints) throw new Error("Attack exceeds default budget; provide budgetPoints for a scalable study.");
    const expanded = [];
    let remaining = budgetPoints;
    while (expanded.length < (explicitBudget === undefined ? attackPlan.vehicles.length : PLAN_CONTRACT.maxAttackers)) {
      const index = expanded.length % attackPlan.vehicles.length, cost = validatePlanVehicle(attackPlan.vehicles[index]);
      if (cost > remaining) break;
      expanded.push({ index, repeat: Math.floor(expanded.length / attackPlan.vehicles.length) });
      remaining -= cost;
    }
    const overrides = { ...config, seed: options.seed === undefined ? DEFAULTS.seed : options.seed,
      duration: options.duration === undefined ? config.duration === undefined ? Math.max(60, ...attackPlan.vehicles.map(v => Math.min(LIMITS.maxDuration, v.impactTime + 8))) : config.duration : options.duration,
      noDefense: options.noDefense === undefined ? false : options.noDefense };
    for (const key of ["dt", "sampleInterval"]) if (options[key] !== undefined) overrides[key] = options[key];
    if (options.policyOverride !== undefined) overrides.priority = options.policyOverride;
    if (overrides.layout === "legacy") throw new Error("Plan studies require an equal-budget nonlegacy layout.");
    const c = createScenario("picket-baseline", overrides);
    const friendly = c.bodies.filter(b => b.team === "friendly"), fleet = friendly[0];
    c.bodies = [...friendly]; c.missions = [];
    const occupied = [], baseAngle = Math.atan2(-100, 160);
    for (const { repeat, index } of expanded) {
      const v = attackPlan.vehicles[index];
      let angle = baseAngle + v.approachAngle, adjustment = 0, tries = 0;
      while (occupied.some(other => Math.abs(wrapAngle(angle - other)) < PLAN_CONTRACT.packAngleSpacing - 1e-9)) {
        adjustment = (tries % 2 ? -1 : 1) * (Math.floor(tries / 2) + 1) * PLAN_CONTRACT.packAngleSpacing;
        angle = baseAngle + v.approachAngle + adjustment;
        if (++tries > 200) throw new Error("Cannot separate vehicle launch geometry.");
      }
      occupied.push(angle);
      const body = { id: `attack:${attackPlan.id.length}:${attackPlan.id}:${v.id.length}:${v.id}:${repeat + 1}`, templateId: v.id, packIndex: repeat,
        kind: v.armed ? "missile" : "decoy", role: v.armed ? "plan interceptor" : "plan unarmed decoy", team: "enemy",
        x: fleet.x + PLAN_CONTRACT.launchDistance * Math.cos(angle), y: fleet.y + PLAN_CONTRACT.launchDistance * Math.sin(angle),
        vx: 0, vy: 0, radius: 1.2, hullMass: 2, signature: c.coldSignature, alive: true,
        modules: [module("drive", 18, 6)], burns: [], deceptionMode: v.deceptionMode };
      if (v.armed) body.modules.push(module("warhead", 24, 4));
      if (v.deceptionMode !== "none") body.modules.push(module("deceiver", 20, 3));
      if (v.shield) body.modules.unshift(module("shield", 35, c.shieldMass));
      const inward = angle + Math.PI, random = rng((c.seed ^ Math.imul(index + 1, 0x9E3779B1) ^ Math.imul(repeat + 1, 0x85EBCA6B)) >>> 0);
      body.shieldHeading = wrapAngle(inward + v.shieldFacingOffset);
      body.deceptionHeading = wrapAngle(inward + v.deceptionFacingOffset);
      if (v.maneuver === "jink") for (let start = 3, i = 0; start < v.impactTime - 3; start += c.jinkInterval, i++) {
        const direction = (i % 2 ? -1 : 1) * (0.8 + 0.2 * Math.tanh(random()));
        body.burns.push({ start, end: Math.min(v.impactTime - 2, start + c.jinkDuration),
          fx: -Math.sin(inward) * c.jinkForce * direction, fy: Math.cos(inward) * c.jinkForce * direction });
      }
      for (const f of friendly) if (Math.hypot(body.x - f.x, body.y - f.y) <= body.radius + f.radius) throw new Error("Attacker cannot start inside a fleet or picket.");
      if (Math.hypot(body.x, body.y) <= c.centralRadius + body.radius) throw new Error("Attacker cannot start inside the central body.");
      const mission = solvePlanMission(body, fleet, v.impactTime, c);
      mission.templateId = v.id; mission.packIndex = repeat; mission.launchAngleAdjustment = adjustment;
      c.missions.push(mission); c.bodies.push(body);
    }
    for (let i = 0; i < friendly.length; i++) {
      const b = friendly[i];
      if (Math.hypot(b.x, b.y) <= c.centralRadius + b.radius) throw new Error("Friendly launch intersects central body.");
      for (const other of friendly.slice(i + 1)) if (Math.hypot(b.x - other.x, b.y - other.y) <= b.radius + other.radius) throw new Error("Friendly units cannot start overlapped.");
    }
    if (c.missions.length) auditPlanApproaches(c);
    c.mission = { targetId: fleet.id, impactAt: c.missions.length ? Math.max(...c.missions.map(m => m.impactAt)) : 0,
      feasible: c.missions.every(m => m.feasible), noDefenseImpact: c.missions.some(m => m.noDefenseImpact),
      missions: clone(c.missions), declaredApproachBearing: baseAngle };
    const defender = pointLedger(friendly, c.reportLink === "quantum"), attacker = pointLedger(c.bodies.filter(b => b.team === "enemy"));
    Object.assign(defender, { budgetPoints: defender.spentPoints, unspentPoints: 0, metadata: clone(defensePlan.budget || null) });
    Object.assign(attacker, { budgetPoints, unspentPoints: budgetPoints - attacker.spentPoints,
      packPoints, packs: Math.floor(expanded.length / attackPlan.vehicles.length),
      partialPackVehicles: expanded.length % attackPlan.vehicles.length,
      vehicleCount: c.bodies.length - friendly.length,
      capped: expanded.length === PLAN_CONTRACT.maxAttackers && remaining >= validatePlanVehicle(attackPlan.vehicles[expanded.length % attackPlan.vehicles.length]),
      realizedRatio: attacker.spentPoints / defender.spentPoints, requestedRatio: budgetPoints / defender.spentPoints });
    c.resourceLedger = { defender, attacker };
    c.planStudy = { defenseId: defensePlan.id, attackId: attackPlan.id, policy: c.priority, attackSeed: c.seed,
      description: attackPlan.description || "", hypothesis: attackPlan.hypothesis || "", contract: clone(PLAN_CONTRACT) };
    c.id = `plan:${defensePlan.id.length}:${defensePlan.id}:${attackPlan.id.length}:${attackPlan.id}`;
    c.name = `${defensePlan.name || defensePlan.id} / ${attackPlan.name || attackPlan.id}`;
    validateConfig(c);
    return c;
  }
  function fairHelpers() {
    const helper = FairCombatMod || globalThis.FairCombat;
    if (!helper) throw new Error("Load fair-plans.js and fair-combat.js before constructing or running fair scenarios.");
    return helper;
  }
  function createFairScenario(defensePlan, attackPlan, options = {}) {
    const c = fairHelpers().createScenario(defensePlan, attackPlan, options, { ...DEFAULTS, ...experimentDefaults });
    c.durationS = c.duration; c.dtS = c.dt;
    validateConfig(c);
    return c;
  }
  function validateConfig(c, { systemCoordinates = false } = {}) {
    if (c.rulesVersion !== undefined && !OrdinaryRules.forVersion(c.rulesVersion))
      throw new Error(OrdinaryRules.versionError);
    if (c.signalStrategy !== undefined) {
      const strategy = (SignalStrategyMod || globalThis.SignalStrategy).resolve(c);
      if (strategy.propagation === "instant-v1" && c.signalPropagation !== "instant-v1")
        throw new Error("An instant strategy requires signalPropagation:instant-v1 in the canonical config.");
    }
    if (c.signalPropagation !== undefined && !["finite-v1", "instant-v1"].includes(c.signalPropagation))
      throw new Error("signalPropagation must be finite-v1 or instant-v1.");
    const { law } = OrdinaryRules, spectralId = law.spectralLaw.id;
    if (c.spectralLaw !== undefined && (c.spectralLaw !== spectralId || c.moduleGroups !== true))
      throw new Error(`spectralLaw must be ${spectralId} and requires moduleGroups:true.`);
    const fusePolicies = OrdinaryRules.FUSE_POLICIES;
    if (c.fusePolicy !== undefined && !fusePolicies.includes(c.fusePolicy))
      throw new Error(`fusePolicy must be ${fusePolicies.join(" or ")}.`);
    for (const key of ["laserCapacity", "laserRecharge"])
      if (key in c) throw new Error(`${key} is no longer supported; laser fire uses pulse energy and cadence, not stored charge.`);
    for (const body of (c.bodies || []).flatMap(b => [b, ...(b.payloads || []).map(p => p.body)])) {
      if ("laserBank" in body || "initialLaserBank" in body || (body.modules || []).some(m => "laserCharge" in m))
        throw new Error("Laser reserve state is no longer supported; use the saved match's pinned engine for historical state.");
    }
    if (c.weaponsFreeAt !== undefined && (!Number.isFinite(c.weaponsFreeAt) || c.weaponsFreeAt < 0 || c.weaponsFreeAt > c.duration)) throw new Error("Invalid weapons-free time.");
    if (c.ownShieldBlocksFire !== undefined && typeof c.ownShieldBlocksFire !== "boolean") throw new Error("Invalid outgoing-shield rule.");
    for (const body of (c.bodies || []).flatMap(b => [b, ...(b.payloads || []).map(p => p.body)])) if (body.orders) {
      validateOrders(body.orders, law?.spectralLaw); validateTaskGroups(body);
      for (const group of taskGroups(body, "deceiver")) {
        if (group.signalTargetId !== "self" && !c.bodies.some(b => b.id === group.signalTargetId && b.team === body.team))
          throw new Error("Signal assignment requires a deployed allied vessel.");
        if ((group.effect === "jam" || group.effect === "project") && group.signalTargetId !== "self" && group.signalTargetId !== body.id)
          throw new Error("Jam and project emit from their own modules, not an assigned vessel.");
      }
    }
    for (const key of Object.keys(DEFAULTS)) {
      if (typeof DEFAULTS[key] === "number" && (!Number.isFinite(c[key]) || Math.abs(c[key]) > 1e9)) throw new Error(`${key} must be finite and bounded.`);
    }
    for (const key of ["dt", "duration", "sampleInterval", "c", "maxSpeed", "sensorCadence", "laserCadence", "assumedTargetRadius", "scoutWidth", "targeterWidth", "shieldWidth", "deceptionWidth"]) if (!(c[key] > 0)) throw new Error(`${key} must be positive.`);
    if (c.dt > 0.25) throw new Error("Integration step cannot exceed 0.25.");
    if (typeof c.noDefense !== "boolean" || typeof c.experimentShield !== "boolean") throw new Error("Boolean controls must be boolean.");
    if (!["legacy", "fleet-only", "warning-picket", "rear-picket", "sensor-relay"].includes(c.layout) ||
      !["local", "em", "quantum"].includes(c.reportLink) || !["cv", "gravity"].includes(c.trackerMode) ||
      !["coast", "jink"].includes(c.attackerMode)) throw new Error("Unsupported experiment mode.");
    if (c.picketLead <= 0 || c.picketLead >= 1 || c.picketWidth <= 0 || c.picketWidth > TAU ||
      c.jinkForce < 0 || c.jinkForce > LIMITS.maxThrust || c.jinkDuration <= 0 || c.jinkInterval <= 0 ||
      c.jinkDuration > c.jinkInterval || c.replayLag <= 0 || c.replayLag > 30 || c.coldSignature < 0 || c.warmSignature < 0) throw new Error("Invalid picket, replay or maneuver bounds.");
    for (const key of ["mu", "centralRadius", "processingLatency", "bearingNoise", "delayNoise", "minSNR", "signalScale", "sensorPower", "laserPower", "pulseDuration", "beamWaist", "beamDivergence", "shieldCapacity", "shieldRecharge", "shieldMass", "shieldCooldown", "shieldBrightness", "jamPower", "blastRadius", "thrustScale", "assumedAcceleration"]) if (c[key] < 0) throw new Error(`${key} must be nonnegative.`);
    for (const key of ["scoutDuty", "targeterDuty", "hitThreshold", "concealFactor"]) if (c[key] < 0 || c[key] > 1) throw new Error(`${key} must be in [0,1].`);
    for (const key of ["scoutWidth", "targeterWidth", "shieldWidth", "deceptionWidth"]) if (c[key] > TAU) throw new Error(`${key} cannot exceed 2π.`);
    if (!Number.isInteger(c.seed) || c.seed < 0 || c.seed > 4294967295) throw new Error("Seed must be an unsigned 32-bit integer.");
    if (c.maxSpeed >= c.c) throw new Error("Maximum speed must be below propagation speed.");
    if (c.duration > LIMITS.maxDuration || Math.ceil(c.duration / c.dt) > LIMITS.maxSteps || Math.ceil(c.duration / c.sampleInterval) + 1 > LIMITS.maxFrames) throw new Error("Scenario exceeds step, duration or frame safety limit.");
    if (!FIRE_POLICIES.includes(c.priority) || !["none", "conceal", "displace", "jam"].includes(c.deceptionMode) || !["fixed", "contact"].includes(c.shieldHeadingMode)) throw new Error("Unsupported control mode.");
    if (!Array.isArray(c.bodies) || !c.bodies.length) throw new Error("Invalid body count.");
    const bodyLimit = c.moduleGroups ? LIMITS.maxModuleGroupBodies : LIMITS.maxBodies;
    if (c.bodies.length > bodyLimit) throw Object.assign(new Error("Invalid body count."), {
      code: "ERR_CAPACITY", field: "bodies", requested: c.bodies.length, limit: bodyLimit });
    const observers = c.bodies.filter(b => b.team === "friendly" && Array.isArray(b.modules) && b.modules.some(m => m.type === "sensor")).length;
    if (!c.moduleGroups && Math.ceil(c.duration / Math.max(c.dt, c.sensorCadence)) * observers * Math.max(0, c.bodies.length - 1) * 2 > LIMITS.maxMeasurements) throw new Error("Scenario exceeds measurement safety limit.");
    const ids = new Set();
    const deceptionBodies = c.bodies.flatMap(b => [b, ...(b.payloads || []).map(p => p.body)]);
    for (const b of deceptionBodies) {
      if (b.deceptionTargetId === undefined) continue;
      const target = deceptionBodies.find(q => q.id === b.deceptionTargetId);
      if (typeof b.deceptionTargetId !== "string" || !target || target.team !== b.team ||
        !b.modules.some(m => m.type === "deceiver")) throw new Error("Deception requires one assigned allied vessel and a purchased deceiver.");
      if (b.deceptionMode === "jam" && target.id !== b.id) throw new Error("Jamming is an emitted noise field, not an assigned-vessel signal modification.");
    }
    for (const b of c.bodies) {
      if (typeof b.id !== "string" || ids.has(b.id)) throw new Error("Body IDs must be unique strings."); ids.add(b.id);
      // SYSTEM hulls keep flying beyond extraction. Only authored starts have a position limit.
      for (const k of ["x", "y", "vx", "vy", "radius", "hullMass", "signature"]) {
        const position = k === "x" || k === "y";
        if (!Number.isFinite(b[k]) || (!(position && systemCoordinates) && Math.abs(b[k]) > 1e7))
          throw new Error(`Invalid body ${k}.`);
      }
      const ablated = c.moduleGroups && b.alive === false && Array.isArray(b.modules) && b.modules.every(m => m.hp <= 0);
      if ((ablated ? b.radius < 0 || b.hullMass < 0 : !(b.radius > 0) || !(b.hullMass >= 0)) ||
        b.signature < 0 || Math.hypot(b.vx, b.vy) > c.maxSpeed) throw new Error("Invalid body geometry, mass, signature or speed.");
      if (b.deceptionMode !== undefined &&
          !(c.spectralLaw ? spectralLawApi().EFFECTS : ["none", "conceal", "displace", "jam"]).includes(b.deceptionMode))
        throw new Error("Unsupported body deception mode.");
      for (const key of ["shieldHeading", "deceptionHeading"]) if (b[key] !== undefined && !Number.isFinite(b[key])) throw new Error(`Invalid body ${key}.`);
      if (!Array.isArray(b.modules) || (!c.moduleGroups && b.modules.length > 16) || c.moduleGroups && !b.modules.length) throw new Error("Invalid modules.");
      for (const m of b.modules) if (!Number.isFinite(m.hp) || !Number.isFinite(m.mass) || m.hp < 0 || m.mass < 0) throw new Error("Invalid module health or mass.");
      // Version-15 hulls are massless; a module-free passive body is allowed, but live thrust needs live mass.
      if (b.modules.some(m => m.type === "drive" && m.hp > 0) && !(b.hullMass + b.modules.reduce((n, m) => n + (m.hp > 0 ? m.mass : 0), 0) > 0))
        throw new Error("Invalid body geometry, mass, signature or speed.");
      for (const burn of b.burns || []) for (const k of ["start", "end", "fx", "fy"]) if (!Number.isFinite(burn[k]) || Math.abs(burn[k]) > 1e5) throw new Error("Invalid prescribed burn.");
    }
    if (c.fairMode) {
      let futureBodies = 0;
      const spend = { friendly: 0, enemy: 0 };
      function audit(body, team) {
        futureBodies++;
        if (body.team !== team || !["friendly", "enemy"].includes(team) ||
          (c.moduleGroups ? Math.abs(body.hullMass - Physical.structureMass(body.modules)) > 1e-9 ||
            Math.abs(body.radius - Physical.radius(body.modules)) > 1e-9 ||
            Math.abs(body.signature - Physical.signature(body.modules)) > 1e-9 :
            body.hullMass !== FAIR_MODULE_PHYSICS.hull.mass || body.radius !== FAIR_MODULE_PHYSICS.hull.radius ||
            body.signature !== FAIR_MODULE_PHYSICS.hull.signature)) throw new Error("Fair hull profiles must be conserved and canonical.");
        const endpoints = body.quantumEndpointCount || 0;
        if (!Number.isInteger(endpoints) || endpoints < 0 || endpoints > 16) throw new Error("Invalid paid quantum endpoint count.");
        let points = MODULE_CATALOG.hull.points + endpoints * MODULE_CATALOG["quantum-endpoint"].points;
        let attachedModules = body.modules.length;
        for (const m of body.modules) {
          const profile = FAIR_MODULE_PHYSICS[m.type];
          if (!profile || m.type === "hull" || m.mass !== profile.mass || !Number.isFinite(m.hp) ||
            m.hp < 0 || m.hp > profile.hp || m.maxHp > profile.hp) throw new Error("Fair module profiles must be shared, bounded and canonical.");
          points += MODULE_CATALOG[m.type].points;
        }
        for (const payload of body.payloads || []) {
          if (payload.body && payload.body.payloads && payload.body.payloads.length) throw new Error("Nested stored payloads are not supported.");
          if (!payload.body || ids.has(payload.body.id) || typeof payload.body.id !== "string") throw new Error("Purchased payload IDs must be globally unique.");
          ids.add(payload.body.id);
          if (!payload.standingOrder || !Number.isFinite(payload.mountAngle)) throw new Error("Invalid payload standing order or mounting.");
          attachedModules += 1 + payload.body.modules.length;
          points += audit(payload.body, team);
        }
        if (!c.moduleGroups && attachedModules > 16) throw new Error("Carrier plus purchased payloads exceeds attached module safety limit.");
        return points;
      }
      for (const body of c.bodies) spend[body.team] += audit(body, body.team);
      if (futureBodies > bodyLimit) throw Object.assign(new Error("Active hulls plus purchased payloads exceeds body safety limit."), {
        code: "ERR_CAPACITY", field: "bodies", requested: futureBodies, limit: bodyLimit });
      for (const [team, side] of [["friendly", "defender"], ["enemy", "attacker"]]) {
        const ledger = c.resourceLedger && c.resourceLedger[side];
        if (!ledger || ledger.spentPoints !== spend[team] || !Number.isSafeInteger(ledger.budgetPoints) ||
          ledger.budgetPoints < spend[team] || ledger.unspentPoints !== ledger.budgetPoints - spend[team]) throw new Error("Fair resource ledger must reconcile actual purchased modules and payloads.");
      }
    }
  }
  function dutyOn(time, duty, cadence) { return duty > 0 && (duty >= 1 || ((time % cadence) + cadence) % cadence < cadence * duty - 1e-10); }
  function orderSettingIssue(path, actual, allowed, message, recovery) {
    return { code: "SYSTEMS_SETTINGS", path, field: path.split(".").at(-1),
      actual: actual ?? null, ...allowed, message, recovery };
  }
  function orderSettingError(path, actual, allowed, message, recovery) {
    return Object.assign(new Error(message), { issues: [orderSettingIssue(path, actual, allowed, message, recovery)] });
  }
  function validateSchedule(schedule, path = "schedule") {
    for (const [field, min, max] of [["period", 1, 120], ["duty", 0, 1], ["phase", 0, 120]]) {
      const actual = schedule?.[field];
      if (!Number.isFinite(actual) || actual < min || actual > max) {
        const nearest = Number.isFinite(actual) ? Math.min(max, Math.max(min, actual)) : field === "duty" ? 1 : field === "period" ? 2 : 0;
        const unit = field === "duty" ? "" : " s";
        const cadence = field === "period"
          ? " A schedule period is an on/off duty window, not the fire-control cadence or sensor cadence; use schedule:{period:2,duty:1,phase:0} for continuous enablement, without changing cadence." : "";
        throw orderSettingError(`${path}.${field}`, actual, { min, max, nearest },
          `Invalid system duty cycle: ${path}.${field} ${Number.isFinite(actual) ? actual : "missing"} is outside ${min}..${max}${unit}; nearest legal value is ${nearest}${unit}.${cadence}`,
          `Set ${path}.${field} to a finite number in ${min}..${max}${unit} (nearest legal: ${nearest}). Example: schedule:{period:2,duty:1,phase:0}; period is a duty window, not cadence.`);
      }
    }
    return schedule;
  }
  function scheduleOn(schedule, time, duration = 0) {
    if (!schedule) return true;
    let phase = ((time - schedule.phase) % schedule.period + schedule.period) % schedule.period;
    if (schedule.period - phase < 1e-9) phase = 0;
    return schedule.duty >= 1 || schedule.duty > 0 &&
      phase < schedule.period * schedule.duty - 1e-9 && phase + duration <= schedule.period * schedule.duty + 1e-9;
  }
  function moduleInventory(body) {
    if (Array.isArray(body.modules)) return body.modules.filter(m => !m.payloadId && m.type !== "hull");
    return Object.entries(body.modules || {}).flatMap(([type, count]) => type === "hull" ? [] :
      Array.from({ length: count }, (_, i) => ({ id: `${body.id}:${type}-${i + 1}`, type,
        hp: FAIR_MODULE_PHYSICS[type].hp, maxHp: FAIR_MODULE_PHYSICS[type].hp, mass: FAIR_MODULE_PHYSICS[type].mass })));
  }
  function taskGroups(body, type, orders = body.orders) {
    const part = orders && orders[type];
    if (part && part.groups) return part.groups;
    const moduleIds = moduleInventory(body).filter(m => m.type === type).map(m => m.id);
    if (!moduleIds.length) return [];
    const fallback = type === "sensor" ? { mode: "auto", heading: body.sensorHeading || 0,
      width: body.sensorWidth || TAU, active: true, targetId: null } :
      { mode: "fixed", heading: body.deceptionHeading || 0, width: body.deceptionWidth || 2.5,
        effect: body.deceptionMode || "none", signalTargetId: body.deceptionTargetId || "self", targetId: null };
    const task = { ...fallback, ...part, id: `${type}-all`, name: `All ${type}s`, moduleIds };
    if (type === "sensor" && part?.excludeFromFusion !== undefined) delete task.excludeFromFusion;
    return [task];
  }
  function groupStrength(body, group) {
    return moduleInventory(body).filter(m => group.moduleIds.includes(m.id) && m.hp > 0).length;
  }
  function validateLaserEvidenceAge(order, path = "laser") {
    if (order?.pinExpiresAt != null && (!Number.isFinite(order.pinExpiresAt) || order.pinExpiresAt < 0))
      throw orderSettingError(`${path}.pinExpiresAt`, order.pinExpiresAt, { min: 0, nullable: true },
        "Laser pin expiry must be a nonnegative finite simulated epoch or null.",
        `Set ${path}.pinExpiresAt to an absolute simulated epoch or null.`);
    if (order?.maxEvidenceAge != null && (!Number.isFinite(order.maxEvidenceAge) || order.maxEvidenceAge < 0 ||
      order.maxEvidenceAge > 86400))
      throw orderSettingError(`${path}.maxEvidenceAge`, order.maxEvidenceAge, { min: 0, max: 86400, nullable: true },
        "Laser maxEvidenceAge must be null (no added stop) or 0..86400 seconds.",
        `Set ${path}.maxEvidenceAge to null or a finite number in 0..86400 seconds.`);
  }
  function taskGroupAssignmentIssue(inventory, type, groups) {
    const installed = new Set(inventory.filter(m => !m.payloadId && m.type === type).map(m => m.id));
    const assigned = new Set();
    for (const [index, group] of groups.entries()) for (const id of group.moduleIds) {
      if (assigned.has(id) || !installed.has(id))
        return orderSettingIssue(`${type}.groups[${index}].moduleIds`, id,
          { alternatives: [...installed].filter(id => !assigned.has(id)) },
          "Each task group must own distinct installed modules of its system type.",
          `Assign this ${type} group only unassigned installed ${type} module IDs on this hull.`);
      assigned.add(id);
    }
    const missing = [...installed].filter(id => !assigned.has(id));
    if (missing.length) return orderSettingIssue(`${type}.groups`, missing, { requiredAssignments: missing },
      `Explicit ${type} groups replace the whole partition; ${missing.length} installed module(s) are unassigned.`,
      `Put each listed ${type} module ID in exactly one explicit group, or omit groups from this edit for a whole-system retask that preserves assignments. Hull fields do not assign omitted modules.`);
  }
  function validateTaskGroups(body, orders = body.orders) {
    if (!orders) return;
    const inventory = moduleInventory(body);
    for (const m of inventory.filter(m => m.type === "laser"))
      validateLaserEvidenceAge(orders.moduleMissions?.[m.id] || m.mission || orders.laser);
    for (const type of ["sensor", "deceiver"]) {
      const issue = taskGroupAssignmentIssue(inventory, type, taskGroups(body, type, orders));
      if (issue) throw Object.assign(new Error(issue.message), { issues: [issue] });
    }
    const shield = orders.shield;
    if (shield.strategy && shield.strategy.startsWith("sync-") && shield.syncSystem !== "laser" &&
      !taskGroups(body, shield.syncSystem, orders).some(g => g.id === shield.syncGroupId))
      throw orderSettingError("shield.syncGroupId", shield.syncGroupId,
        { alternatives: taskGroups(body, shield.syncSystem, orders).map(g => g.id) },
        "Shield synchronization follows one sensor/deceiver task group's emission windows; syncGroupId is required.",
        `Set shield.syncGroupId to ${taskGroups(body, shield.syncSystem, orders).map(g => quoteText(g.id)).join(" or ") || "an installed task group ID"}. ` +
          `syncSystem:"laser" instead follows actual own laser pulses and needs no group ID; steady/cycle needs no synchronization.`);
  }
  // Half-open [pulseAt, pulseEnd) interval of the latest pulse actually emitted by
  // this hull's laser hardware. Only the laser's own committed emissions count.
  function laserPulseOpenAt(body, time) {
    for (const m of body.modules || []) if (m.type === "laser" && !m.payloadId && Number.isFinite(m.pulseAt) &&
      Number.isFinite(m.pulseEnd) && time >= m.pulseAt - 1e-9 && time < m.pulseEnd - 1e-9) return true;
    return false;
  }
  // purpose "protection" (default) is the physical deflecting state, including
  // sync-open laser openings for actual pulses; "signature" is the armed shield
  // whose glow ignores those transient openings; "own-fire" asks whether the
  // shield obstructs an outgoing own pulse (a linked sync-open shield opens for it).
  function shieldRaisedAt(body, time, purpose = "protection") {
    if (body.modules?.some(m => m.type === "shield" && m.mission) && !body.moduleActuator)
      return body.alive !== false && body.modules.some(m => m.type === "shield" && m.hp > 0 &&
        shieldRaisedAt({ ...body, moduleActuator: true, orders: { ...body.orders,
          laser: m.syncedLaserMission || body.orders.laser, shield: m.mission || body.orders.shield } }, time, purpose));
    const shield = body.orders && body.orders.shield;
    if (!shield) return body.shieldEnabled !== false;
    if (!shield.enabled) return false;
    if (shield.strategy === "cycle") return scheduleOn(shield.schedule, time);
    if (shield.strategy === "sync-open" && shield.syncSystem === "laser") {
      const linked = body.orders.laser?.enabled && moduleInventory(body).some(m => m.type === "laser" && m.hp > 0);
      if (!linked || purpose === "signature") return true;
      return purpose === "own-fire" ? false : !laserPulseOpenAt(body, time);
    }
    if (shield.strategy && shield.strategy.startsWith("sync-")) {
      const type = shield.syncSystem, group = type === "laser" ? body.orders.laser :
        taskGroups(body, type).find(g => g.id === shield.syncGroupId);
      const installed = type === "laser" ? moduleInventory(body).some(m => m.type === type && m.hp > 0) :
        group && groupStrength(body, group) > 0;
      const active = !!installed && (type === "laser" ? group.enabled :
        type === "sensor" ? group.mode !== "off" : group.enabled !== false && group.effect !== "none") &&
        scheduleOn(group.schedule || (type === "sensor" ? { period: 2, duty: DEFAULTS.targeterDuty, phase: 0 } : undefined), time);
      return shield.strategy === "sync-open" ? !active : active;
    }
    return true;
  }
  function validateOrders(order, spectralRules) {
    if (!order || typeof order !== "object") throw new Error("A vessel requires complete standing orders.");
    const issues = [];
    const reject = (path, actual, allowed, requirement) => issues.push({
      code: "SYSTEMS_SETTINGS", path, field: path.split(".").at(-1), actual: actual ?? null, ...allowed,
      message: `${path} ${requirement}.`,
      recovery: `Set ${path} to ${requirement.replace(/^must be /, "")}; keep other standing settings unchanged.`,
    });
    const range = (path, value, min, max) => {
      if (!Number.isFinite(value) || value < min || value > max)
        reject(path, value, { min, max }, `must be a finite number in ${min}..${max}`);
    };
    const choice = (path, value, alternatives) => {
      if (!alternatives.includes(value))
        reject(path, value, { alternatives }, `must be one of ${alternatives.join(", ")}`);
    };
    const boolean = (path, value) => {
      if (typeof value !== "boolean") reject(path, value, { expectedType: "boolean" }, "must be a boolean");
    };
    const invalid = () => { throw Object.assign(new Error(issues.map(i => i.message).join("; ")), { issues }); };
    const modes = { navigation: ["coast", "guided", "burn", "evasive"], sensor: ["auto", "fixed", "track", "off"],
      shield: ["fixed", "track"], deceiver: ["fixed", "track"], laser: ["auto", "fixed", "track"] };
    for (const [key, values] of Object.entries(modes)) {
      const part = order[key];
      choice(`${key}.mode`, part?.mode, values);
      if (!Number.isFinite(part?.heading) || Math.abs(part.heading) > 1e6)
        issues.push({ code: "SYSTEMS_SETTINGS", path: `${key}.heading`, field: "heading", actual: part?.heading ?? null,
          min: -1e6, max: 1e6, unit: "rad",
          message: `${key}.heading must be finite world-space radians in -1000000..1000000, including in auto mode.`,
          recovery: `Set ${key}.heading:0 (world radians), or copy the template heading; keep the other ${key} settings.` });
      if (!part) continue;
      if (key === "sensor" && part.excludeFromFusion !== undefined)
        boolean("sensor.excludeFromFusion", part.excludeFromFusion);
      if (part.targetId != null && (typeof part.targetId !== "string" || part.targetId.length > 512))
        reject(`${key}.targetId`, part.targetId, { maxLength: 512 }, "must be null or a contact/allied-vessel ID of at most 512 characters");
      if (key === "sensor" && part.pinExpiresAt != null && (!Number.isFinite(part.pinExpiresAt) || part.pinExpiresAt < 0))
        reject(`${key}.pinExpiresAt`, part.pinExpiresAt, { min: 0, nullable: true }, "must be a nonnegative finite simulated epoch or null");
      if (key !== "navigation") range(`${key}.width`, part.width, 0.05, TAU);
    }
    if (order.navigation?.emergencyPower !== undefined && typeof order.navigation.emergencyPower !== "boolean")
      boolean("navigation.emergencyPower", order.navigation.emergencyPower);
    range("navigation.power", order.navigation?.power, 0, 1);
    range("navigation.duration", order.navigation?.duration, 0, 120);
    boolean("sensor.active", order.sensor?.active);
    boolean("shield.enabled", order.shield?.enabled);
    boolean("laser.enabled", order.laser?.enabled);
    if (order.deceiver?.enabled !== undefined) boolean("deceiver.enabled", order.deceiver.enabled);
    choice("deceiver.effect", order.deceiver?.effect, spectralRules ? spectralLawApi().EFFECTS : ["none", "conceal", "displace", "jam"]);
    if (typeof order.deceiver?.signalTargetId !== "string")
      reject("deceiver.signalTargetId", order.deceiver?.signalTargetId, { expectedType: "string" }, "must be a string");
    choice("laser.priority", order.laser?.priority, ["time-to-impact", "nearest", "threat-utility"]);
    choice("launch.priority", order.launch?.priority, ["first", "grouped", "larger"]);
    if (order.launch?.trigger !== undefined)
      choice("launch.trigger", order.launch.trigger, ["delivered-contact"]);
    if (spectralRules) {
      const spectral = spectralLawApi();
      const check = (task, path) => {
        const issue = spectral.deceptionIssue(task, spectralRules);
        if (issue) throw orderSettingError(`${path}.${issue[0]}`, task[issue[0]], {}, issue[1], issue[1]);
        if (task.effect === "conceal" && (task.concealBands != null || task.projectBands != null)) {
          try { spectral.taskBands(task, spectralRules); }
          catch (error) {
            const field = task.concealBands != null ? "concealBands" : "projectBands";
            throw orderSettingError(`${path}.${field}`, task[field], { maxItems: spectralRules.maxTaskBands },
              error.message, `List at most ${spectralRules.maxTaskBands} distinct taskable bands across both lists.`);
          }
        }
      };
      if (order.deceiver) check(order.deceiver, "deceiver");
      if (Array.isArray(order.deceiver?.groups)) for (const [i, task] of order.deceiver.groups.entries())
        if (task) check(task, `deceiver.groups[${i}]`);
    }
    if (issues.length) invalid();
    for (const type of ["sensor", "deceiver"]) {
      const groups = order[type].groups;
      if (groups === undefined) continue;
      if (!Array.isArray(groups)) throw orderSettingError(`${type}.groups`, groups, { expectedType: "array" },
        "Invalid module task groups.", `Set ${type}.groups to an array or omit it for the whole-system mission.`);
      const ids = new Set();
      for (const [index, g] of groups.entries()) {
        const path = `${type}.groups[${index}]`;
        if (!g || typeof g !== "object") throw orderSettingError(path, g, { expectedType: "object" },
          "Invalid task group mission or module assignment.", `Supply an object with id, name, moduleIds and ${type} mission fields.`);
        if (typeof g.id !== "string" || !g.id || g.id.length > 100 || ids.has(g.id))
          reject(`${path}.id`, g.id, { minLength: 1, maxLength: 100, unique: true }, "must be a unique string of 1..100 characters");
        if (typeof g.name !== "string" || g.name.length > 60)
          reject(`${path}.name`, g.name, { maxLength: 60 }, "must be a string of at most 60 characters");
        if (!Array.isArray(g.moduleIds) || !g.moduleIds.length || g.moduleIds.some(id => typeof id !== "string"))
          reject(`${path}.moduleIds`, g.moduleIds, { minItems: 1, itemType: "string" }, "must be a nonempty array of installed module IDs");
        choice(`${path}.mode`, g.mode, modes[type]);
        range(`${path}.heading`, g.heading, -1e6, 1e6);
        range(`${path}.width`, g.width, .05, TAU);
        if (g.targetId != null && (typeof g.targetId !== "string" || g.targetId.length > 512))
          reject(`${path}.targetId`, g.targetId, { maxLength: 512 }, "must be null or a local target ID of at most 512 characters");
        ids.add(g.id);
        if (type === "sensor") {
          boolean(`${path}.active`, g.active);
          if (g.pinExpiresAt != null && (!Number.isFinite(g.pinExpiresAt) || g.pinExpiresAt < 0))
            reject(`${path}.pinExpiresAt`, g.pinExpiresAt, { min: 0, nullable: true }, "must be a nonnegative finite simulated epoch or null");
          choice(`${path}.policy`, g.policy, ["coverage", "precision", "pursuit"]);
          range(`${path}.focusWidth`, g.focusWidth, .05, Number.isFinite(g.width) ? g.width : TAU);
        } else {
          if (g.enabled !== undefined) boolean(`${path}.enabled`, g.enabled);
          choice(`${path}.effect`, g.effect, spectralRules ? spectralLawApi().EFFECTS : ["none", "conceal", "displace", "jam"]);
          if (typeof g.signalTargetId !== "string")
            reject(`${path}.signalTargetId`, g.signalTargetId, { expectedType: "string" }, "must be a string");
        }
        if (issues.length) invalid();
        if (g.schedule != null) validateSchedule(g.schedule, `${path}.schedule`);
      }
    }
    for (const type of ["sensor", "deceiver", "laser", "shield"])
      if (order[type].schedule) validateSchedule(order[type].schedule, `${type}.schedule`);
    if (order.shield.strategy !== undefined) {
      choice("shield.strategy", order.shield.strategy, ["steady", "cycle", "sync-open", "sync-closed"]);
      if (order.shield.strategy === "cycle" && !order.shield.schedule)
        reject("shield.schedule", order.shield.schedule, { expectedType: "object" }, "must be a schedule object with period, duty and phase for cycle timing");
      if (typeof order.shield.strategy === "string" && order.shield.strategy.startsWith("sync-"))
        choice("shield.syncSystem", order.shield.syncSystem, ["laser", "sensor", "deceiver"]);
    }
    if (order.laser.shieldPriority !== undefined && !["ignore", "prefer", "avoid"].includes(order.laser.shieldPriority))
      choice("laser.shieldPriority", order.laser.shieldPriority, ["ignore", "prefer", "avoid"]);
    if (order.laser.firePolicy !== undefined && !["standard", "eliminate"].includes(order.laser.firePolicy))
      choice("laser.firePolicy", order.laser.firePolicy, ["standard", "eliminate"]);
    if (issues.length) invalid();
    validateLaserEvidenceAge(order.laser);
    if (order.laser.firePolicy === "eliminate" && (order.laser.mode !== "track" || !order.laser.targetId))
      throw orderSettingError("laser.targetId", order.laser.targetId, { requiredMode: "track", requiredTarget: "delivered ranged enemy" },
        "Eliminate requires laser.mode track and an explicit delivered ranged enemy targetId.",
        "Set laser.mode to track with a delivered ranged enemy targetId, or use firePolicy standard.");
    const ids = order.laser.targetIds, problem = ids == null ? null : order.laser.mode !== "track" ? [`Laser targetIds is a track-mode priority list; mode is ${quoteText(order.laser.mode)}.`, "Set laser.mode to track, or clear targetIds (null)."] :
      !Array.isArray(ids) || !ids.length || ids.length > 64 ? ["Laser targetIds must list 1..64 target IDs in priority order.", "Supply 1..64 delivered target IDs, or clear targetIds (null)."] :
      ids.some(id => typeof id !== "string" || !id || id.length > 512) ? ["Every laser targetIds entry must be a nonblank ID of at most 512 characters.", "Remove empty or malformed entries."] :
      new Set(ids).size !== ids.length ? [`Laser targetIds repeats ${quoteText(ids.find((id, i) => ids.indexOf(id) !== i))}.`, "List each delivered target once in priority order."] :
      ids[0] !== order.laser.targetId ? [`Laser targetIds starts with ${quoteText(ids[0])} but targetId is ${quoteText(order.laser.targetId)}; the first priority is the primary target.`,
        "Omit targetId (it is taken from targetIds[0]) or make targetIds[0] equal targetId."] : null;
    if (problem)
      throw orderSettingError("laser.targetIds", ids,
        { minItems: 1, maxItems: 64, unique: true, first: order.laser.targetId, requiredMode: "track" }, ...problem);
    return true;
  }
  // v18 home-on-jam (cap > 0): the return carries its own jam as signal, so
  // its bearing tightens with SNR: ÷√min(max(1, SNR/minSNR), cap) beyond the
  // threshold law, still widened by the other jam √(1 + J_other).
  // Home-on-active focuses only on the active transmission's share of the return.
  // `flux` is the v20 received-flux readout factor: detection stays on the
  // physical SNR, while the reported SNR and the SNR-focused bearing σ use the
  // receiver's noisy measurement, so σ cannot reveal the clean SNR.
  function homingSensorResponse(input, cap, c = DEFAULTS, flux = 1, focusStrength = input.strength) {
    const response = sensorResponse(input, c);
    if (!response) return response;
    if (!(cap > 0) || !(focusStrength > 0)) return flux === 1 ? response : { snr: response.snr * flux, sigma: response.sigma };
    const { count, width, duty = 1, jam = 0 } = input, snr = response.snr * flux;
    const dwell = duty * Math.min(8, TAU / Math.max(width, 0.05));
    const focusSnr = focusStrength === input.strength ? snr :
      focusStrength * c.signalScale / Math.max(1, (input.range ?? 1) ** 2) * dwell / (1 + jam) * count * flux;
    const focus = Math.min(Math.max(1, focusSnr / c.minSNR), cap);
    return { snr, sigma: Math.max(0.0005, c.bearingNoise / Math.sqrt(Math.max(0.1, dwell) * focus)) * Math.sqrt((1 + jam) / count) };
  }
  function sensorResponse({ range, strength, count, width, duty = 1, jam = 0, attenuation = 1, active = false }, c = DEFAULTS) {
    if (!(count > 0) || !(width > 0) || !(duty > 0)) return null;
    const dwell = duty * Math.min(8, TAU / Math.max(width, 0.05));
    const factor = count * (active ? c.sensorPower / 10 : 1);
    const rawSNR = strength * c.signalScale / Math.max(1, range ** 2) * dwell / (1 + jam) * factor;
    const snr = rawSNR * attenuation;
    if (rawSNR < c.minSNR || snr < c.minSNR) return null;
    return { snr, sigma: Math.max(0.0005, c.bearingNoise / Math.sqrt(Math.max(0.1, dwell))) * Math.sqrt((1 + jam) / count) };
  }
  function withoutEntryHistories(config) {
    if (!Object.hasOwn(config, "moduleHistories")) return config;
    const { moduleHistories, ...rest } = config;
    return rest;
  }
  function checkpointConfigEqual(a, b) {
    if (a === b) return true;
    if (a === null && typeof b === "number" && !Number.isFinite(b) ||
        b === null && typeof a === "number" && !Number.isFinite(a)) return true;
    if (!a || !b || typeof a !== "object" || typeof b !== "object") return false;
    const keys = Object.keys(a).filter(key => a[key] !== undefined);
    return keys.length === Object.keys(b).filter(key => b[key] !== undefined).length &&
      keys.every(key => Object.hasOwn(b, key) && checkpointConfigEqual(a[key], b[key]));
  }
  function factorEntryHistories(store, runtime) {
    const seed = runtime.entryModuleHistories;
    runtime.entryModuleHistories = undefined;
    return store.factorModules(clone(seed || {}));
  }
    return {
      module, ship, plannedCourse, burnForce, advanceProgram, experimentBodies,
      createScenario, pointLedger, validatePlanVehicle, solvePlanMission, auditPlanApproaches,
      createPlanScenario, createFairScenario, validateConfig, validateSchedule,
      taskGroupAssignmentIssue, validateTaskGroups, shieldRaisedAt, validateOrders,
      dutyOn, scheduleOn, sensorResponse, homingSensorResponse,
      moduleInventory, taskGroups, groupStrength, fairHelpers,
      checkpointConfigEqual, withoutEntryHistories, factorEntryHistories,
    };
  }
  return Object.freeze({ create });
});
