(function (root, factory) {
  "use strict";
  const node = typeof module === "object" && module.exports;
  const api = factory(node ? require("./combat-model.js") : root.CombatModel,
    node ? require("./fair-plans.js") : root.FairPlans, node ? require("./fair-combat.js") : root.FairCombat);
  if (node) module.exports = api;
  else root.TacticalGame = api;
})(typeof globalThis !== "undefined" ? globalThis : this, function (Model, Plans, Fair) {
  "use strict";
  const TAU = Math.PI * 2, clone = value => {
    if (value === null || typeof value !== "object") return value;
    if (Array.isArray(value)) return value.map(clone);
    const out = {};
    for (const k of Object.keys(value)) if (value[k] !== undefined) out[k] = clone(value[k]);
    return out;
  };
  const encounters = new WeakMap();
  const scenarios = [
    { id: "crossing-watch", name: "Crossing Watch", description: "A mobile laser pair meets seekers with a noise escort.",
      briefing: "Protect every marked objective, or destroy at least one. Two seven-point twin-drive laser ships meet two five-point seekers and a four-point sensorless jammer. The jammer uses precommitted evasive burns, not target guidance. Both sides spend all 14 points.",
      defense: "fair-mobile-pair", attack: "fair-plain", seed: 1573 },
    { id: "ghost-screen", name: "Ghost Screen", description: "A concealed gunship faces displaced missile returns.",
      briefing: "A nine-point gunship and five-point sensor/concealment escort face two seven-point twin-drive displaced seekers. The escort's paid sensor supplies delayed reports; concealment protects the gunship, not itself, and only inside its fixed sector. Displaced returns do not move the physical missile.",
      defense: "fair-heavy-deception", attack: "fair-displace", seed: 19 },
    { id: "shield-break", name: "Shield Break", description: "Shielded seekers challenge a carrier and its interceptor.",
      briefing: "An eight-point carrier carries a six-point, three-drive seeker interceptor against two seven-point twin-drive shielded seekers. Reserve drives help only after release. Shields stop neither blasts nor collisions, and your own shield blocks covered outgoing lasers. The AI carrier drops its shield after reconnaissance to return fire.",
      defense: "fair-seeker-escort", attack: "fair-shield", seed: 1573 },
    { id: "open-flank", name: "Open Flank", description: "Flanking laser craft approach a directional armed picket.",
      briefing: "A six-point objective and eight-point forward picket face two seven-point twin-drive laser craft. The picket's second paid sensor strengthens active acquisition, not its field of view. As attacker, approach from the sector edge; as defender, redeploy or widen the aperture at the cost of concentration.",
      defense: "fair-axis-picket", attack: "fair-flank-laser", seed: 31 },
  ].map(s => Object.freeze({ ...s, budgets: Object.freeze({ attacker: 14, defender: 14 }), reconDuration: 8, duration: 120 }));
  function scenarioFor(id) {
    const scenario = scenarios.find(s => s.id === id);
    if (!scenario) throw new Error("Unknown playable scenario.");
    return scenario;
  }
  function teamFor(role) {
    if (!["attacker", "defender"].includes(role)) throw new Error("Choose attacker or defender.");
    return role === "attacker" ? "enemy" : "friendly";
  }
  function defaultOrders(ship = {}) {
    const modules = ship.modules || {}, heading = Number.isFinite(ship.heading) ? ship.heading :
      Math.hypot(ship.vx || 0, ship.vy || 0) ? Math.atan2(ship.vy, ship.vx) : 0;
    return {
      navigation: { mode: modules.warhead && modules.drive ? "guided" : "coast", heading, power: 1, duration: 10, targetId: null },
      sensor: { mode: "auto", heading, width: TAU, active: true, targetId: null },
      shield: { enabled: true, mode: "fixed", heading, width: 1.2, targetId: null, strategy: "steady",
        schedule: { period: 2, duty: 0.5, phase: 0 }, syncSystem: "laser", syncGroupId: null },
      deceiver: { effect: "none", mode: "fixed", heading, width: 2.5, targetId: null, signalTargetId: "self" },
      laser: { enabled: true, mode: "auto", heading, width: TAU, targetId: null, priority: "time-to-impact",
        shieldPriority: "ignore", firePolicy: "standard", schedule: { period: 2, duty: 1, phase: 0 } },
      launch: { priority: "grouped" },
    };
  }
  function cost(ship) { return Plans.vehicleCost({ modules: ship.modules }); }
  function assembledMass(ship) {
    return Plans.MODULE_PHYSICS.hull.mass + Object.entries(ship.modules)
      .reduce((sum, [type, count]) => sum + (type === "hull" ? 0 : Plans.MODULE_PHYSICS[type].mass * count), 0);
  }
  function counts(body, surviving = false) {
    const modules = { hull: 1 };
    for (const module of body.modules) if (!module.payloadId && (!surviving || module.hp > 0)) modules[module.type] = (modules[module.type] || 0) + 1;
    if (body.quantumEndpointCount) modules["quantum-endpoint"] = body.quantumEndpointCount;
    return modules;
  }
  function inventory(ship) {
    return ship.inventory || Model.moduleInventory(ship);
  }
  function groupsFor(ship, type, orders = ship.orders) {
    return Model.taskGroups({ ...ship, modules: inventory(ship) }, type, orders).map(g => ({
      ...clone(g), schedule: clone(g.schedule || { period: 2, duty: type === "sensor" ? 0.85 : 1, phase: 0 }),
      ...(type === "sensor" ? { policy: g.policy || (ship.modules.warhead ? "pursuit" : "coverage"),
        focusWidth: Math.min(g.width, g.focusWidth || 0.7) } : {}),
    }));
  }
  function baseConfig(scenario, seed) {
    return Model.createFairScenario(scenario.defense, scenario.attack,
      { seed, rulesVersion: 19, attackBudgetPoints: scenario.budgets.attacker, duration: scenario.duration });
  }
  function orderForBody(body) {
    const order = defaultOrders({ modules: counts(body), heading: body.sensorHeading });
    order.navigation.mode = body.controller.type;
    order.sensor.width = body.sensorWidth;
    order.deceiver.effect = body.deceptionMode || "none";
    order.deceiver.signalTargetId = body.deceptionTargetId || "self";
    if (order.deceiver.signalTargetId === body.id) order.deceiver.signalTargetId = "self";
    return order;
  }
  function createPlan(scenarioId, role) {
    const scenario = scenarioFor(scenarioId), team = teamFor(role), config = baseConfig(scenario, scenario.seed), ships = [];
    for (const body of config.bodies.filter(b => b.team === team)) {
      for (const [index, unit] of [body, ...(body.payloads || []).map(p => p.body)].entries()) {
        const order = orderForBody(unit);
        ships.push({ id: unit.id, name: index ? "Reserve interceptor" : unit.objective ? "Objective " + (ships.length + 1) :
          unit.kind === "missile" ? "Seeker " + (ships.length + 1) : "Vessel " + (ships.length + 1),
        modules: counts(unit), x: unit.x, y: unit.y, vx: unit.vx, vy: unit.vy, objective: !!unit.objective,
        carrierId: index ? body.id : null, orders: order });
      }
    }
    return { scenarioId, role, seed: scenario.seed, budget: scenario.budgets[role], ships };
  }
  function validatePlan(plan) {
    const errors = [];
    let spent = 0, budget = 0;
    try {
      const scenario = scenarioFor(plan.scenarioId), team = teamFor(plan.role);
      budget = scenario.budgets[plan.role];
      if (!Number.isInteger(plan.seed) || plan.seed < 0 || plan.seed > 4294967295) throw new Error("Seed must be an unsigned 32-bit integer.");
      if (plan.budget !== budget) errors.push("Scenario allowance cannot be changed by editing the draft.");
      if (!Array.isArray(plan.ships) || !plan.ships.length || plan.ships.length > 12) throw new Error("Assemble between one and twelve vessels.");
      const ids = new Set(), deployed = plan.ships.filter(s => !s.carrierId);
      if (deployed.length > 8 || !deployed.length) errors.push("Deploy between one and eight vessels.");
      if (team === "friendly" && !deployed.some(s => s.objective)) errors.push("Mark at least one deployed vessel as the protected objective.");
      const base = baseConfig(scenario, plan.seed), center = team === "friendly" ? base.bodies.find(b => b.objective) : Fair.PUBLIC_PRIOR.center;
      for (const ship of plan.ships) {
        try {
          if (typeof ship.id !== "string" || !ship.id || ship.id.length > 180 || ids.has(ship.id)) throw new Error("Vessel IDs must be unique nonempty strings.");
          ids.add(ship.id); spent += cost(ship); Model.validateOrders(ship.orders); Model.validateTaskGroups(ship);
          if (!Object.entries(ship.modules).some(([type, count]) => type !== "hull" && count > 0)) throw new Error("Add at least one functional module before deployment.");
          if (!["x", "y", "vx", "vy"].every(key => Number.isFinite(ship[key]))) throw new Error("Position and velocity must be finite.");
          if (Math.hypot(ship.vx, ship.vy) > (team === "enemy" ? 7 : 4)) throw new Error("Initial speed limit is " + (team === "enemy" ? 7 : 4) + " units/s.");
          if (ship.carrierId) {
            const carrier = deployed.find(s => s.id === ship.carrierId);
            if (!carrier || carrier.id === ship.id || ship.objective) throw new Error("Reserves require a deployed carrier and cannot be objectives.");
          } else {
            const dx = ship.x - center.x, dy = ship.y - center.y, distance = Math.hypot(dx, dy);
            if (team === "friendly" && distance > 100) throw new Error("Defender deployment must remain within 100 units of the starting fleet.");
            if (team === "enemy" && (distance < 150 || distance > 230 ||
              Math.abs(Model.wrapAngle(Math.atan2(dy, dx) - Fair.PUBLIC_PRIOR.approachAxis)) > Fair.PUBLIC_PRIOR.approachHalfWidth)) throw new Error("Attackers must deploy in the public arrival sector, 150-230 units from its center.");
            if (Math.hypot(ship.x, ship.y) <= Model.DEFAULTS.centralRadius + 1.2) throw new Error("Deployment intersects the planet.");
          }
          for (const key of ["navigation", "sensor", "shield", "deceiver", "laser"]) {
            const parts = ["sensor", "deceiver"].includes(key) ? Model.taskGroups(ship, key) : [ship.orders[key]];
            for (const part of parts) {
              if (part.targetId && (!["sensor", "shield", "deceiver"].includes(key) || !deployed.some(s => s.id === part.targetId))) throw new Error("Before reconnaissance, only allied orientation targets are known.");
              if (part.mode === "track" && !part.targetId) throw new Error("Choose a tracking target or lock an orientation.");
              if (key === "deceiver" && part.signalTargetId !== "self" && !deployed.some(s => s.id === part.signalTargetId))
                throw new Error("Signal assignment must name a deployed allied vessel.");
              if (key === "deceiver" && part.effect === "jam" && !["self", ship.id].includes(part.signalTargetId))
                throw new Error("Jamming emits from its own modules, not an assigned vessel.");
            }
          }
          if (ship.orders.deceiver.signalTargetId !== "self" && !deployed.some(s => s.id === ship.orders.deceiver.signalTargetId)) throw new Error("Signal assignment must name a deployed allied vessel.");
          const reserves = plan.ships.filter(s => s.carrierId === ship.id);
          if (reserves.length > 4) throw new Error("A carrier can hold at most four reserve vessels.");
          const installed = s => Object.entries(s.modules).reduce((sum, [type, n]) => sum + (type === "hull" || type === "quantum-endpoint" ? 0 : n), 0);
          if (installed(ship) + reserves.reduce((sum, s) => sum + installed(s) + 1, 0) > 16) throw new Error("Carrier and reserves exceed the 16 attached-module limit.");
        } catch (error) { errors.push((ship.name || "Vessel") + ": " + error.message); }
      }
      for (let i = 0; i < deployed.length; i++) for (const other of deployed.slice(i + 1))
        if (Math.hypot(deployed[i].x - other.x, deployed[i].y - other.y) <= 2.4) errors.push("Deployed hulls overlap; separate them on the map.");
      if (spent > budget) errors.push(`Fleet costs ${spent}; allowance is ${budget}.`);
    } catch (error) { errors.push(error.message); }
    return { valid: errors.length === 0, errors, spent, budget };
  }
  function deploymentRules(scenarioId, role, seed) {
    const scenario = scenarioFor(scenarioId), team = teamFor(role);
    const center = team === "friendly" ? baseConfig(scenario, seed).bodies.find(b => b.objective) : Fair.PUBLIC_PRIOR.center;
    return { center: { x: center.x, y: center.y }, minDistance: team === "friendly" ? 0 : 150,
      maxDistance: team === "friendly" ? 100 : 230, maxInitialSpeed: team === "friendly" ? 4 : 7,
      ...(team === "enemy" ? { approachAxis: Fair.PUBLIC_PRIOR.approachAxis, approachHalfWidth: Fair.PUBLIC_PRIOR.approachHalfWidth } : {}),
      centralRadius: Model.DEFAULTS.centralRadius, hullRadius: 1.2, budget: scenario.budgets[role] };
  }
  function build(plan) {
    const validation = validatePlan(plan);
    if (!validation.valid) throw new Error(validation.errors.join("\n"));
    const scenario = scenarioFor(plan.scenarioId), team = teamFor(plan.role), deployed = plan.ships.filter(s => !s.carrierId);
    const unit = ship => ({ id: ship.id, objective: team === "friendly" && !!ship.objective, placement: ship.objective ? "fleet" : "wing",
      modules: clone(ship.modules), doctrine: "coast",
      payloads: plan.ships.filter(s => s.carrierId === ship.id).map(s => ({ id: s.id, modules: clone(s.modules), doctrine: "guided",
        standingOrder: { trigger: "delivered-contact", ...ship.orders.launch } })) });
    const custom = { id: "human", name: "Human fleet", budgetPoints: plan.budget, units: deployed.map(unit), reportLink: "em" };
    // Construction uses safe, distinct staging offsets; the validated editor poses replace them below.
    custom.units.forEach((s, i) => { s.offset = { x: 0, y: i * 4 }; s.approachAngle = i * 0.08; });
    const config = Model.createFairScenario(team === "friendly" ? custom : scenario.defense,
      team === "enemy" ? custom : scenario.attack, { seed: plan.seed, duration: scenario.duration, rulesVersion: plan.rulesVersion ?? 19,
        attackBudgetPoints: team === "enemy" ? validation.spent : scenario.budgets.attacker });
    const own = config.bodies.filter(b => b.team === team), remap = new Map();
    own.forEach((body, i) => {
      const ship = deployed[i]; remap.set(body.id, ship.id);
      for (const [j, payload] of (body.payloads || []).entries()) remap.set(payload.body.id, plan.ships.filter(s => s.carrierId === ship.id)[j].id);
    });
    for (const body of config.bodies) {
      if (body.team === team) {
        body.id = remap.get(body.id);
        const ship = plan.ships.find(s => s.id === body.id);
        Object.assign(body, { x: ship.x, y: ship.y, vx: ship.vx, vy: ship.vy, orders: clone(ship.orders) });
        for (const payload of body.payloads || []) {
          payload.body.id = remap.get(payload.body.id);
          const reserve = plan.ships.find(s => s.id === payload.body.id);
          Object.assign(payload.body, { x: body.x, y: body.y, vx: body.vx, vy: body.vy, orders: clone(reserve.orders) });
        }
      } else body.orders = orderForBody(body);
      for (const b of [body, ...(body.payloads || []).map(p => p.body)]) {
        const indices = {};
        for (const m of b.modules) m.id = `${b.id}:${m.type}-${indices[m.type] = (indices[m.type] || 0) + 1}`;
        if (!b.orders) b.orders = orderForBody(b);
        b.sensorHeading = b.orders.sensor.heading; b.sensorWidth = b.orders.sensor.width;
        b.shieldHeading = b.orders.shield.heading; b.shieldEnabled = b.orders.shield.enabled;
        b.deceptionHeading = b.orders.deceiver.heading; b.deceptionWidth = b.orders.deceiver.width;
        b.deceptionMode = b.orders.deceiver.effect;
        if (b.modules.some(m => m.type === "deceiver")) b.deceptionTargetId = b.orders.deceiver.signalTargetId === "self" ? b.id : b.orders.deceiver.signalTargetId;
        b.orderEpoch = 0;
      }
    }
    for (const side of ["defender", "attacker"]) {
      const ledger = config.resourceLedger[side];
      for (const row of ledger.bodies) {
        row.id = remap.get(row.id) || row.id;
        for (const payload of row.payloads) payload.id = remap.get(payload.id) || payload.id;
      }
      if (side === plan.role) { ledger.budgetPoints = plan.budget; ledger.unspentPoints = plan.budget - ledger.spentPoints; }
    }
    for (const side of ["friendly", "enemy"]) config.friendlyKnowledgeByTeam[side] = config.bodies.filter(b => b.team === side)
      .map(b => ({ id: b.id, x: b.x, y: b.y, vx: b.vx, vy: b.vy, radius: b.radius, epoch: 0 }));
    config.weaponsFreeAt = scenario.reconDuration; config.ownShieldBlocksFire = true; config.hybridQuantum = true;
    config.engagementOrders = {};
    for (const body of config.bodies.filter(b => b.team !== team)) {
      const order = clone(body.orders);
      if (body.modules.some(m => m.type === "laser") && body.modules.some(m => m.type === "shield")) order.shield.enabled = false;
      config.engagementOrders[body.id] = order;
    }
    Model.validateConfig(config);
    return config;
  }
  function geometry() {
    return { public: { ...clone(Fair.PUBLIC_PRIOR), centralRadius: Model.DEFAULTS.centralRadius },
      bounds: { minX: -50, maxX: 500, minY: -260, maxY: 200 } };
  }
  function pathsFor(own, contacts, time, phaseEnd = 120, fullHorizon = false) {
    return own.filter(s => !s.carrierId && s.alive !== false).map(ship => {
      let state = { x: ship.x, y: ship.y, vx: ship.vx, vy: ship.vy };
      const points = [{ ...state, time }], modules = ship.modules;
      const mass = ship.mass || assembledMass(ship) + (ship.attachedMass || 0);
      const nav = ship.orders.navigation, force = Plans.driveRatedForce(modules.drive || 0);
      let command = { fx: 0, fy: 0 }, collision = false;
      if (nav.mode === "guided") command = Fair.guidanceCommand({ own: { ...state, id: ship.id, mass, warhead: !!modules.warhead, maxDriveForce: force, radius: 1.2 },
        time, tracks: contacts.filter(c => c.ownerId === ship.id && (!nav.targetId || nav.targetId === c.id)),
        controller: { type: "guided", parameters: { guidanceTargetId: nav.targetId } },
        physics: { mu: Model.DEFAULTS.mu, maxSpeed: Model.DEFAULTS.maxSpeed, centralRadius: 24, blastRadius: 12 } });
      const duration = fullHorizon ? phaseEnd - time : Math.min(nav.mode === "burn" ? Math.max(60, nav.duration) : 60, phaseEnd - time);
      for (let elapsed = 0; elapsed < duration; elapsed += 0.5) {
        let burn = { x: command.fx, y: command.fy };
        if (nav.mode === "burn") burn = elapsed < nav.duration ? { x: Math.cos(nav.heading) * force * nav.power, y: Math.sin(nav.heading) * force * nav.power } : { x: 0, y: 0 };
        if (nav.mode === "evasive") { const c = Fair.defenderCommand({ own: { ...state, mass, maxDriveForce: force }, time: time + elapsed }); burn = { x: c.fx, y: c.fy }; }
        const next = Model.integrateStep(state, 0.5, Model.DEFAULTS.mu, burn, mass, Model.DEFAULTS.maxSpeed);
        const hit = Model.sweptCircle(state, next, { x: 0, y: 0 }, { x: 0, y: 0 }, 25.2);
        if (hit !== null) {
          points.push({ x: state.x + (next.x - state.x) * hit, y: state.y + (next.y - state.y) * hit,
            vx: state.vx + (next.vx - state.vx) * hit, vy: state.vy + (next.vy - state.vy) * hit, time: time + elapsed + 0.5 * hit });
          collision = true; break;
        }
        state = next; points.push({ ...state, time: time + elapsed + 0.5 });
      }
      return { id: ship.id, points, collision };
    });
  }
  function preview(plan) {
    const validation = validatePlan(plan);
    if (!validation.valid) throw new Error(validation.errors.join("\n"));
    const own = clone(plan.ships).map(s => ({ ...s, alive: true, attachedMass: plan.ships.filter(p => p.carrierId === s.id)
      .reduce((mass, p) => mass + assembledMass(p), 0) }));
    return { time: 0, own, contacts: [], paths: pathsFor(own, [], 0), ...geometry() };
  }
  function nameOf(record, id) {
    const own = record.plan.ships.find(s => s.id === id);
    if (own) return own.name;
    const all = record.config.bodies.flatMap(b => [b, ...(b.payloads || []).map(p => p.body)]);
    const body = all.find(b => b.id === id);
    if (!body) return "Unknown vessel";
    return `${body.team === "friendly" ? "Defender" : "Attacker"} ${body.objective ? "objective" : body.kind === "missile" ? "missile" : "vessel"} ${all.filter(b => b.team === body.team).indexOf(body) + 1}`;
  }
  function deliveredContact(view, ownerId, contactId) {
    const source = view.contacts.find(q => q.id === contactId);
    if (!source) return null;
    if (source.ownerId === ownerId) return source;
    const evidence = new Set(source.evidenceIds || []);
    return view.contacts.find(q => q.ownerId === ownerId && q.kind === source.kind &&
      (q.evidenceIds || []).some(id => evidence.has(id))) || null;
  }
  function interceptBurn(view, shipId, contactId) {
    const ship = view.own.find(s => s.id === shipId), track = deliveredContact(view, shipId, contactId);
    if (!ship || ship.alive === false || ship.carrierId || !(ship.modules.drive > 0))
      throw new Error("An intercept burn requires a deployed vessel with a working drive.");
    if (!track || track.kind !== "track") throw new Error("A ranged report must reach this vessel before plotting an intercept.");
    const force = Plans.driveRatedForce(ship.modules.drive), mass = ship.mass || assembledMass(ship) + (ship.attachedMass || 0);
    const command = Fair.guidanceCommand({
      own: { ...ship, mass, radius: 1.2, warhead: !!ship.modules.warhead, maxDriveForce: force },
      time: view.time, tracks: [track], controller: { type: "guided", parameters: { guidanceTargetId: track.id } },
      physics: { mu: Model.DEFAULTS.mu, maxSpeed: Model.DEFAULTS.maxSpeed, centralRadius: 24, blastRadius: 12 },
    });
    if (!command.interceptFeasible || !(command.timeToGo > 0) || command.timeToGo > 120 - view.time)
      throw new Error("The bounded solver found no reachable intercept before the cutoff. Use guided pursuit or edit a manual burn.");
    return { mode: "burn", heading: Math.atan2(command.fy, command.fx), power: Math.min(1, Math.hypot(command.fx, command.fy) / force),
      duration: command.timeToGo, targetId: null };
  }
  function viewOf(frame, record, truth = false, predict = false) {
    const own = [];
    for (const body of frame.bodies.filter(b => truth || b.team === record.team)) {
      own.push({ id: body.id, name: nameOf(record, body.id),
        x: body.x, y: body.y, vx: body.vx, vy: body.vy, mass: body.mass, modules: counts(body, true), alive: body.alive, hp: body.hp,
        inventory: clone(Model.moduleInventory(body)), deceiverGroups: clone(body.deceptionGroups || []),
        objective: !!body.objective, carrierId: null, team: body.team, enemy: body.team !== record.team,
        orders: clone(body.orders || defaultOrders()), shieldState: body.shield ? clone(body.shield) : null,
        headings: { sensor: body.sensorHeading, shield: body.shield ? body.shield.heading : body.shieldHeading,
          deceiver: body.deceptionHeading, laser: body.laserHeading },
        attachedMass: body.modules.filter(m => m.payloadId).reduce((sum, m) => sum + m.mass, 0) });
      for (const payload of (body.payloads || []).filter(p => !p.launched)) {
        const reserve = record.plan.ships.find(s => s.id === payload.body.id) ||
          { id: payload.body.id, name: nameOf(record, payload.body.id), carrierId: body.id, modules: counts(payload.body) };
        const parts = body.modules.filter(m => m.payloadId === payload.body.id && m.type !== "hull")
          .map(m => ({ ...m, id: m.sourceModuleId || m.id, payloadId: undefined }));
        if (reserve) own.push({ ...clone(reserve), x: body.x, y: body.y, vx: body.vx, vy: body.vy,
          team: body.team, enemy: body.team !== record.team, inventory: clone(parts),
          modules: counts({ ...payload.body, modules: parts }, true), hp: parts.reduce((sum, m) => sum + m.hp, 0),
          orders: clone(payload.body.orders), alive: body.alive && parts.some(m => m.hp > 0) });
      }
    }
    const contacts = frame.contacts.filter(q => own.some(b => b.id === q.ownerId)).map(q => {
      const result = {};
      for (const key of ["id", "ownerId", "kind", "x", "y", "vx", "vy", "epoch", "deliveredAt", "receivedAt", "createdAt",
        "bearing", "positionSigma", "velocitySigma", "observations", "sourceId", "evidenceIds", "stale", "reportAge", "shieldEvidence"]) if (q[key] !== undefined) result[key] = clone(q[key]);
      if (q.kind === "bearing" && Number.isFinite(q.receiverX) && Number.isFinite(q.receiverY))
        result.bearingOrigin = { x: q.receiverX, y: q.receiverY };
      return result;
    });
    const ownIds = new Set(own.map(b => b.id));
    const point = value => Array.isArray(value) ? { x: value[0], y: value[1] } : value;
    const shots = (record.shots || []).filter(e => e.time <= frame.time && frame.time - e.time < 1.5 &&
      (truth || ownIds.has(e.actorId))).map(e => ({ actorId: e.actorId, from: { x: e.originX, y: e.originY },
        headPos: { x: e.predictedX, y: e.predictedY }, age: frame.time - e.time, aimTrace: true }));
    const blasts = (record.blasts || []).filter(e => e.time <= frame.time && frame.time - e.time < 2.5 &&
      (truth || ownIds.has(e.actorId))).map(e => ({ x: e.x, y: e.y, radius: e.radius, age: frame.time - e.time,
        actorId: e.actorId, trigger: e.trigger }));
    return { time: frame.time, own, contacts, ...geometry(), paths: predict ? pathsFor(own, contacts, frame.time) : [],
      sensorWindows: clone(frame.windows.filter(w => ownIds.has(w.ownerId))),
      beams: [...frame.beams.filter(b => truth || ownIds.has(b.actorId)).map(b =>
        ({ from: { x: b.headPos[0] - b.dx * Math.min(b.traveled, record.config.c * record.config.pulseDuration),
          y: b.headPos[1] - b.dy * Math.min(b.traveled, record.config.c * record.config.pulseDuration) },
        headPos: point(b.headPos), actorId: b.actorId, aimTrace: false })), ...shots], blasts };
  }
  function recordFor(encounter) {
    const record = encounters.get(encounter);
    if (!record) throw new Error("Unknown encounter; start reconnaissance first.");
    return record;
  }
  async function begin(plan, options = {}) {
    const saved = clone(plan), config = build(saved), scenario = scenarioFor(saved.scenarioId), team = teamFor(saved.role);
    const runner = Model.createPhasedRun(config, { pauseAt: scenario.reconDuration, playerTeam: team });
    const phase = await runner.start({ ...options, onProgress: p => options.onProgress && options.onProgress(Math.min(1, p * scenario.duration / scenario.reconDuration)) });
    const encounter = Object.freeze({}), record = { plan: saved, config, runner, team, frame: phase.frame, completed: false };
    encounters.set(encounter, record);
    return { encounter, frame: viewOf(phase.frame, record, false, true) };
  }
  function observe(encounter) { const r = recordFor(encounter); return viewOf(r.frame, r, false, true); }
  async function beginDuel(plans, options = {}) {
    if (!plans?.attacker || !plans?.defender || plans.attacker.role !== "attacker" || plans.defender.role !== "defender" ||
      plans.attacker.scenarioId !== plans.defender.scenarioId || plans.attacker.seed !== plans.defender.seed)
      throw new Error("A duel requires opposite roles with the same scenario and seed.");
    const saved = clone(plans), config = build(saved.defender), attack = build(saved.attacker);
    config.bodies = [...config.bodies.filter(b => b.team === "friendly"), ...attack.bodies.filter(b => b.team === "enemy")];
    const ids = config.bodies.flatMap(b => [b.id, ...(b.payloads || []).map(p => p.body.id)]);
    if (new Set(ids).size !== ids.length) throw new Error("Vessel IDs must be unique across both fleets.");
    config.resourceLedger.attacker = attack.resourceLedger.attacker;
    config.friendlyKnowledgeByTeam.enemy = attack.friendlyKnowledgeByTeam.enemy;
    config.reportLinkByTeam.enemy = attack.reportLinkByTeam.enemy;
    config.shareSensorReportsByTeam.enemy = attack.shareSensorReportsByTeam.enemy;
    config.engagementOrders = {};
    Model.validateConfig(config);
    const scenario = scenarioFor(saved.defender.scenarioId);
    const runner = Model.createPhasedRun(config, { pauseAt: scenario.reconDuration, playerTeams: ["friendly", "enemy"] });
    let frame = (await runner.start(options)).frame, completed = false;
    const records = Object.fromEntries(["attacker", "defender"].map(role =>
      [role, { plan: saved[role], config, team: teamFor(role), shots: [], blasts: [] }]));
    return Object.freeze({
      observe(role) {
        teamFor(role);
        return viewOf(frame, records[role]);
      },
      validateOrders(role, orders) { return runner.validateOrders(orders, teamFor(role)); },
      previewOrders(role, orders) {
        runner.validateOrders(orders, teamFor(role));
        const view = viewOf(frame, records[role]);
        for (const ship of view.own) if (orders[ship.id]) ship.orders = clone(orders[ship.id]);
        view.paths = pathsFor(view.own, view.contacts, view.time, 120, true);
        view.previewEndTime = 120;
        view.boundsMeaning = "Display framing only; trajectories are not clamped or stopped at these bounds.";
        view.previewLimitations = [
          "Own navigation forecast using delivered tracks, not a prediction of opposing future orders.",
          "Guided paths hold the initial guidance force constant; future sensing and retargeting are not simulated.",
          "Mounted reserves contribute carrier mass but have no independent path until release. Launch timing/intercept previews are not implemented.",
        ];
        return view;
      },
      async resolve(orders, runOptions = {}) {
        if (completed) throw new Error("This duel has already completed.");
        for (const role of ["attacker", "defender"]) runner.validateOrders(orders[role], teamFor(role));
        const { result } = await runner.resume({ ...orders.defender, ...orders.attacker }, runOptions);
        frame = result.frames.at(-1); completed = true;
        const objectives = result.summary.bodyOutcomes.filter(b => b.objective), survivors = objectives.filter(b => b.alive).length;
        const summary = { winner: survivors === objectives.length ? "defender" : "attacker", time: frame.time,
          objectiveCount: objectives.length, objectiveSurvivors: survivors,
          armedAttackersRemaining: result.summary.bodyOutcomes.filter(b => b.team === "enemy" && b.alive && b.armedRemaining).length };
        return { summary, views: Object.fromEntries(["attacker", "defender"].map(role => [role, viewOf(frame, records[role])])),
          diagnostics: { events: result.events, summary: result.summary } };
      },
    });
  }
  function previewOrders(encounter, ordersById) {
    const record = recordFor(encounter), view = viewOf(record.frame, record);
    for (const ship of view.own) if (ordersById[ship.id]) { Model.validateOrders(ordersById[ship.id]); ship.orders = clone(ordersById[ship.id]); }
    view.paths = pathsFor(view.own, view.contacts, view.time);
    return view;
  }
  async function resolve(encounter, ordersById, options = {}) {
    const record = recordFor(encounter);
    if (record.completed) throw new Error("This encounter has already run; revise the approach to retry.");
    const final = await record.runner.resume(ordersById, options), result = final.result;
    record.completed = true;
    record.shots = result.events.filter(e => e.type === "fire");
    record.blasts = result.events.filter(e => e.type === "blast");
    const objectives = result.summary.bodyOutcomes.filter(b => b.objective);
    const survivors = objectives.filter(b => b.alive).length, defended = survivors === objectives.length;
    const won = record.team === "friendly" ? defended : !defended;
    const unresolved = result.summary.bodyOutcomes.some(b => b.team === "enemy" && b.alive && b.armedRemaining);
    const ownIds = new Set(record.plan.ships.map(s => s.id));
    const opponent = { ...record, team: record.team === "friendly" ? "enemy" : "friendly" };
    const opponentIds = new Set(record.config.bodies.filter(b => b.team === opponent.team)
      .flatMap(b => [b.id, ...(b.payloads || []).map(p => p.body.id)]));
    function eventText(e, full = false) {
      const name = nameOf(record, e.bodyId || e.actorId);
      if (e.type === "blast") {
        const victims = (e.affectedBodyIds || []).filter(id => id !== e.actorId).map(id => nameOf(record, id));
        return `${nameOf(record, e.actorId)}: ${e.trigger} detonation${full ? `; destroyed ${victims.join(", ") || "no additional vessels"}` : ""}. Blasts can damage allies.`;
      }
      if (e.type === "kill" && full) {
        const sameTeam = result.frames.at(-1).bodies.find(b => b.id === e.actorId)?.team === result.frames.at(-1).bodies.find(b => b.id === e.bodyId)?.team;
        if (e.cause === "surface") return `${name}: destroyed by planet impact.`;
        if (e.cause === "laser") return `${name}: destroyed by laser fire from ${nameOf(record, e.actorId)}${sameTeam ? " (friendly fire)" : ""}.`;
        if (e.cause === "blast") return `${name}: ${e.actorId === e.bodyId ? "detonated its own warhead" :
          `destroyed by ${nameOf(record, e.actorId)}'s ${e.trigger} blast${sameTeam ? " (friendly fire)" : ""}`}.`;
      }
      if (full && e.type === "shield") return `${name}: ${e.energy.toFixed(2)} laser energy deflected; ${e.excess.toFixed(2)} penetrated (${nameOf(record, e.sourceId)}).`;
      if (full && e.type === "damage") return `${name}: ${e.energy.toFixed(2)} module damage from ${nameOf(record, e.actorId)}'s laser.`;
      return `${name}: ${e.reason || (e.type === "damage" ? `module damage (${e.energy.toFixed(1)} energy)` : e.type)}`;
    }
    const visibleEvent = (e, ids) => ids.has(e.actorId) && ["fire", "fire-inhibited", "payload-launched", "blast", "proximity-trigger"].includes(e.type) ||
      ids.has(e.bodyId) && ["kill", "damage", "neutralized", "surface-absorbed"].includes(e.type);
    const mapEvent = (e, full = false) => ({ time: e.time, type: e.type, text: eventText(e, full),
      ...(full ? { actorId: e.actorId, bodyId: e.bodyId, cause: e.cause, trigger: e.trigger } : {}) });
    const debriefFire = record.config.bodies.flatMap(b => [b, ...(b.payloads || []).map(p => p.body)])
      .filter(b => b.modules.some(m => m.type === "laser" && !m.payloadId)).map(b => {
        const held = result.events.filter(e => e.type === "fire-inhibited" && e.actorId === b.id);
        return { id: b.id, name: nameOf(record, b.id), team: b.team,
          shots: record.shots.filter(e => e.actorId === b.id).length,
          escapedMisses: result.events.filter(e => e.type === "miss" && e.actorId === b.id && !e.hit).length,
          shieldHolds: held.filter(e => /Own active shield/.test(e.reason)).length,
          friendlyHolds: held.filter(e => e.obstructions?.length).length };
      });
    const laserTargets = result.frames.at(-1).bodies.map(b => {
      const events = result.events.filter(e => e.bodyId === b.id);
      return { id: b.id, name: nameOf(record, b.id),
        hits: events.filter(e => e.type === "hit").length,
        grazes: events.filter(e => e.type === "beam-tail").length,
        fullyDeflected: events.filter(e => e.type === "shield" && e.energy > 0 && e.excess <= 1e-9).length,
        deflectedEnergy: events.filter(e => e.type === "shield").reduce((sum, e) => sum + e.energy, 0),
        damageEnergy: events.filter(e => e.type === "damage").reduce((sum, e) => sum + e.energy, 0) };
    }).filter(b => b.hits || b.grazes);
    return { frames: result.frames.map(f => viewOf(f, record)), truthFrames: result.frames.map(f => viewOf(f, record, true)),
      diagnostics: options.includeDiagnostics ? { events: result.events, summary: result.summary } : undefined,
      debriefFire, laserTargets,
      opponentFrames: result.frames.map(f => viewOf(f, opponent)),
      opponentEvents: result.events.filter(e => visibleEvent(e, opponentIds)).map(e => mapEvent(e)),
      debriefEvents: result.events.filter(e => ["kill", "blast", "payload-launched", "neutralized", "shield", "damage"].includes(e.type)).map(e => mapEvent(e, true)),
      summary: { title: won ? record.team === "friendly" ? "Objectives held" : "Objective destroyed" : record.team === "friendly" ? "Objective lost" : "Attack held",
        detail: `${survivors}/${objectives.length} protected hulls survive at 120 s.${unresolved ? " Armed attackers remain: this is a time-limited result, not proof of a permanent miss." : ""}`,
        won, objectiveSurvivors: survivors, objectiveCount: objectives.length },
      events: result.events.filter(e => visibleEvent(e, ownIds)).map(e => mapEvent(e)) };
  }
  return Object.freeze({ scenarios: Object.freeze(scenarios),
    MODULE_COSTS: Object.freeze(Object.fromEntries(Object.entries(Plans.MODULE_COSTS).filter(([type]) => type !== "hull"))),
    MODULE_PHYSICS: Plans.MODULE_PHYSICS,
    createPlan, defaultOrders, cost, validatePlan, deploymentRules, preview, begin, observe, previewOrders, resolve, beginDuel, deliveredContact, interceptBurn,
    inventory, groupsFor, scheduleOn: Model.scheduleOn, shieldRaisedAt: Model.shieldRaisedAt });
});
