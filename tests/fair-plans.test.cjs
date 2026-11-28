"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const CombatModel = require("../combat-model.js");
const FairPlans = require("../fair-plans.js");
const FairCombat = require("../fair-combat.js");

const SEED = 1573;
const RATIOS = FairPlans.BUDGET_REGIMES.map(regime => regime.ratio);

function build(defense, attack, ratio, overrides = {}) {
  return FairCombat.createScenario(defense, attack, {
    seed: SEED,
    budgetRatio: ratio,
    ...overrides,
  });
}

function vehicleProjection(config, team) {
  return config.bodies.filter(body => body.team === team).map(body => ({
    id: body.id,
    kind: body.kind,
    x: body.x,
    y: body.y,
    vx: body.vx,
    vy: body.vy,
    signature: body.signature,
    modules: body.modules.map(module => ({ type: module.type, mass: module.mass, hp: module.hp })),
    payloads: (body.payloads || []).map(payload => ({
      id: payload.body.id,
      x: payload.body.x,
      y: payload.body.y,
      vx: payload.body.vx,
      vy: payload.body.vy,
      modules: payload.body.modules.map(module => ({ type: module.type, mass: module.mass, hp: module.hp })),
      standingOrder: payload.standingOrder,
    })),
  }));
}

test("fair catalogs expose four fixed doctrine plans and common physical prices", () => {
  assert.equal(FairPlans.DEFENSE_PLANS.length, 4);
  assert.equal(FairPlans.ATTACK_PLANS.length, 4);
  assert.deepEqual(RATIOS, [0.5, 1, 2, 4]);
  assert.equal(FairPlans.DEFENSE_PLANS.every(plan => plan.budgetPoints === 14), true);
  assert.equal(FairPlans.MODULE_COSTS.hull, 0);
  assert.equal(FairPlans.MODULE_COSTS.drive, 1);
  assert.equal(FairPlans.MODULE_COSTS["quantum-endpoint"], 2);
  assert.equal(FairPlans.MODULE_PHYSICS.hull.mass, 0);
  assert.equal(FairPlans.MODULE_PHYSICS.hull.radius, 1.2);
  assert.equal(FairPlans.KNOWLEDGE_ASSUMPTIONS.startingKnowledge, "COARSE_SEARCH_REGION");
  assert.match(FairPlans.KNOWLEDGE_ASSUMPTIONS.trialType, /not full hidden-information/i);
});

test("all 16 catalog pairs spend exact allowances at all four tiers with safe deployments", () => {
  for (const defense of FairPlans.DEFENSE_PLANS) {
    for (const attack of FairPlans.ATTACK_PLANS) {
      for (const ratio of RATIOS) {
        const config = CombatModel.createFairScenario(defense, attack, { seed: SEED, budgetRatio: ratio });
        assert.equal(config.fairMode, true, `${defense.id}/${attack.id}/${ratio}`);
        assert.equal(config.missions.length, 0, "no solved mission feasibility gate");
        assert.equal(defense.units.reduce((sum, unit) => sum + FairPlans.vehicleCost(unit), 0), 14);
        assert.equal(attack.budgetPlans[14 * ratio].vehicles.reduce((sum, unit) => sum + FairPlans.vehicleCost(unit), 0), 14 * ratio);
        assert.equal(config.resourceLedger.defender.spentPoints, 14);
        assert.equal(config.resourceLedger.defender.unspentPoints, 0);
        assert.equal(config.resourceLedger.attacker.budgetPoints, 14 * ratio);
        assert.equal(config.resourceLedger.attacker.spentPoints +
          config.resourceLedger.attacker.unspentPoints, 14 * ratio);
        assert.equal(config.resourceLedger.attacker.requestedRatio, ratio);
        assert.equal(config.resourceLedger.attacker.spentPoints, 14 * ratio);
        assert.equal(config.resourceLedger.attacker.unspentPoints, 0);
        assert.equal(config.fairStudy.procurement.authored, true);
        assert.ok(config.resourceLedger.attacker.vehicleCount > 0);
        assert.ok(config.bodies.length <= 24);
        assert.ok(config.bodies.every(body => body.radius === 1.2 && body.signature === 0.3));
        assert.doesNotThrow(() => CombatModel.validateConfig(config), "actual hardware, reserves and engine caps reconcile");
        const prior = config.fairStudy.publicPrior;
        for (const body of config.bodies.filter(b => b.team === "enemy")) {
          const dx = body.x - prior.center.x, dy = body.y - prior.center.y;
          assert.ok(Math.hypot(dx, dy) >= 150 && Math.hypot(dx, dy) <= 230);
          assert.ok(Math.abs(CombatModel.wrapAngle(Math.atan2(dy, dx) - prior.approachAxis)) <= prior.approachHalfWidth);
          assert.ok(Math.hypot(body.vx, body.vy) <= 7);
        }
        for (const [i, body] of config.bodies.entries()) for (const other of config.bodies.slice(i + 1))
          assert.ok(Math.hypot(body.x - other.x, body.y - other.y) > body.radius + other.radius);
      }
    }
  }
});

test("budgeted baseline buys useful support and never grants sensorless craft local sensing", () => {
  const config = CombatModel.createFairScenario(FairPlans.DEFENSE_PLANS[0], FairPlans.ATTACK_PLANS[0],
    { budgetRatio: 1, duration: 6 });
  const enemy = config.bodies.filter(b => b.team === "enemy");
  assert.equal(enemy.length, 3);
  const jammer = enemy.find(b => b.deceptionMode === "jam");
  assert.ok(jammer);
  assert.equal(jammer.modules.some(m => m.type === "sensor"), false);
  assert.equal(config.resourceLedger.attacker.spentPoints, 14);
  assert.equal(jammer.modules.filter(m => m.type === "drive").length, 2);
  assert.equal(jammer.controller.type, "evasive");
  const result = CombatModel.runScenario(config);
  assert.equal(result.observations.some(o => o.receiverId === jammer.id), false);
  assert.equal(result.frames.some(f => f.windows.some(w => w.observerId === jammer.id && w.active)), false);
  assert.match(config.fairStudy.procurement.description, /jammer escort/);
});

test("authored manifests reject unsupported allowances and overspending", () => {
  assert.throws(() => build(FairPlans.DEFENSE_PLANS[0], FairPlans.ATTACK_PLANS[0], 1,
    { attackBudgetPoints: 13 }), /No complete authored/);
  const attack = JSON.parse(JSON.stringify(FairPlans.ATTACK_PLANS[0]));
  attack.budgetPlans[14].vehicles[0].modules.laser = 8;
  assert.throws(() => build(FairPlans.DEFENSE_PLANS[0], attack, 1), /exceeds its budget/);
});

test("custom patterns still repeat until unaffordable and free bookkeeping fixtures remain finite", () => {
  const defense = FairPlans.DEFENSE_PLANS[0];
  const custom = { id: "custom", vehicles: [{ id: "seeker", modules: { drive: 1, sensor: 1, warhead: 1 } }] };
  const config = build(defense, custom, 1, { attackBudgetPoints: 11 });
  assert.equal(config.resourceLedger.attacker.vehicleCount, 2);
  assert.equal(config.resourceLedger.attacker.spentPoints, 8);
  assert.equal(config.resourceLedger.attacker.unspentPoints, 3);
  assert.equal(config.resourceLedger.attacker.truncation, "first unaffordable purchase");
  const free = build(defense, { id: "bookkeeping", vehicles: [{ id: "empty", modules: { hull: 1 } }] }, 1);
  assert.equal(free.resourceLedger.attacker.vehicleCount, 1);
  assert.equal(free.resourceLedger.attacker.spentPoints, 0);
  assert.equal(free.resourceLedger.attacker.unspentPoints, 14);
});

test("attacker launch conditions depend on the public coarse prior, not true fleet pose", () => {
  const defense = FairPlans.DEFENSE_PLANS[0], attack = FairPlans.ATTACK_PLANS[0];
  const a = build(defense, attack, 2, { truthSeed: 11 });
  const b = build(defense, attack, 2, { truthSeed: 909 });
  assert.deepEqual(vehicleProjection(a, "enemy"), vehicleProjection(b, "enemy"));
  assert.notDeepEqual(a.fairStudy.truthDebug.initialFleetPose, b.fairStudy.truthDebug.initialFleetPose);
  assert.deepEqual(a.fairStudy.publicPrior, b.fairStudy.publicPrior);
  const launch = a.bodies.find(body => body.team === "enemy");
  const expectedVx = (a.fairStudy.publicPrior.center.x - launch.x) /
    a.fairStudy.publicPrior.arrivalTime;
  const expectedVy = (a.fairStudy.publicPrior.center.y - launch.y) /
    a.fairStudy.publicPrior.arrivalTime;
  assert.ok(Math.abs(launch.vx - expectedVx) < 1e-12);
  assert.ok(Math.abs(launch.vy - expectedVy) < 1e-12);
  assert.ok(Math.hypot(launch.x - a.fairStudy.truthDebug.initialFleetPose.x,
    launch.y - a.fairStudy.truthDebug.initialFleetPose.y) > 100);
});

test("defender deployments use the public axis and remain fixed across attack angles", () => {
  const defense = FairPlans.DEFENSE_PLANS.find(plan => plan.id === "fair-axis-picket");
  const onAxis = FairPlans.ATTACK_PLANS[0];
  const flank = FairPlans.ATTACK_PLANS.find(plan => plan.id === "fair-flank-laser");
  const configA = build(defense, onAxis, 1, { truthSeed: 44 });
  const configB = build(defense, flank, 1, { truthSeed: 44 });
  const friendlyProjection = config => vehicleProjection(config, "friendly");
  assert.deepEqual(friendlyProjection(configA), friendlyProjection(configB));
  assert.deepEqual(configA.fairStudy.publicPrior, configB.fairStudy.publicPrior);
});

test("attached seeker hulls, modules, mass, and purchase points are explicit", () => {
  const defense = FairPlans.DEFENSE_PLANS.find(plan => plan.id === "fair-seeker-escort");
  const config = build(defense, FairPlans.ATTACK_PLANS[0], 0.5);
  const objective = config.bodies.find(body => body.team === "friendly" && body.role === "protected objective");
  assert.equal(objective.payloads.length, 1);
  const payload = objective.payloads[0];
  assert.equal(payload.body.team, "friendly");
  assert.equal(payload.standingOrder.trigger, "delivered-contact");
  assert.equal(payload.body.controller.type, "guided");
  const row = config.resourceLedger.defender.bodies.find(item => item.id === objective.id);
  assert.equal(row.points, 14, "the carrier ledger includes the attached paid modules exactly once, with no container fee");
  assert.equal(Object.entries(row.installed)
    .reduce((sum, [type, count]) => sum + FairPlans.MODULE_COSTS[type] * count, 0), 8);
  assert.equal(row.payloads[0].points, 6);
  assert.equal(payload.body.modules.filter(module => module.type === "drive").length, 3);
  assert.equal(row.payloads[0].attachedMass,
    payload.body.hullMass + payload.body.modules.reduce((sum, module) => sum + module.mass, 0));
  assert.equal(objective.modules.some(module => module.type === "sensor"), true);
  assert.equal(payload.body.modules.some(module => module.type === "warhead"), true);
  assert.equal(payload.body.radius, objective.radius);
});

test("local knowledge streams contain own initial ephemerides and not adversary truth", () => {
  const config = build(FairPlans.DEFENSE_PLANS[0], FairPlans.ATTACK_PLANS[0], 1);
  const friendlyIds = new Set(config.bodies.filter(body => body.team === "friendly").map(body => body.id));
  const enemyIds = new Set(config.bodies.filter(body => body.team === "enemy").map(body => body.id));
  assert.deepEqual(new Set(config.friendlyKnowledgeByTeam.friendly.map(item => item.id)), friendlyIds);
  assert.deepEqual(new Set(config.friendlyKnowledgeByTeam.enemy.map(item => item.id)), enemyIds);
  for (const [team, ephemerides] of Object.entries(config.friendlyKnowledgeByTeam)) {
    const opponents = team === "friendly" ? enemyIds : friendlyIds;
    assert.ok(ephemerides.every(item => !opponents.has(item.id)));
  }
  assert.ok(Object.hasOwn(config.fairStudy, "truthDebug"), "offline truth is separately labeled for evaluation");
  assert.equal(JSON.stringify(FairCombat.commandFor({
    own: { x: 180, y: -90, vx: 1, vy: 1, mass: 10, maxDriveForce: 2.4 },
    controller: { type: "guided" }, tracks: [], time: 0.5,
    truthDebug: config.fairStudy.truthDebug,
  })).includes("truthDebug"), false);
});

test("guidance coasts without delivered ranged evidence and never projects a bearing to range", () => {
  const own = { x: 180, y: -90, vx: 1, vy: 0, mass: 10, maxDriveForce: 2.4 };
  const controller = { type: "guided", parameters: {} };
  const bearing = {
    id: "bearing-only", kind: "bearing", x: 225, y: 1, vx: 0, vy: 0,
    epoch: 0, receivedAt: 0.1, deliveredAt: 0.1, };
  const packet = { own, controller, tracks: [bearing], time: 1, physics: { mu: 900 } };
  const coast = FairCombat.guidanceCommand(packet);
  assert.equal(coast.mode, "coarse-prior-coast");
  assert.equal(coast.fx, 0);
  assert.equal(coast.fy, 0);

  const undelivered = { ...bearing, id: "future", kind: "track", deliveredAt: 2 };
  assert.equal(FairCombat.chooseContact({ ...packet, tracks: [undelivered] }), null);
  const explicitBearingFlag = { ...bearing, id: "bearing-flag", kind: "track", bearingOnly: true };
  assert.equal(FairCombat.chooseContact({ ...packet, tracks: [explicitBearingFlag] }), null);
});

test("ranged guidance is deterministic, force bounded, and ignores hidden truth fields", () => {
  const own = { x: 180, y: -90, vx: 1, vy: 0, mass: 10, maxDriveForce: 2.4 };
  const track = {
    id: "delivered-1", kind: "track", x: 220, y: 0, vx: 0.5, vy: 0.2,
    epoch: 0.5, receivedAt: 0.8, deliveredAt: 0.8, };
  const packet = {
    own, controller: { type: "guided", parameters: {} }, tracks: [track],
    time: 1, physics: { mu: 900 },
  };
  const expected = FairCombat.guidanceCommand(packet);
  const withTruth = FairCombat.guidanceCommand({
    ...packet, truth: { id: "not-allowed", x: -500, y: 900 },
    truthDebug: { trueVelocity: [999, -999] },
  });
  assert.deepEqual(expected, withTruth);
  assert.equal(expected.mode, "delivered-ranged-guidance");
  assert.equal(expected.trackId, track.id);
  assert.ok(Math.hypot(expected.fx, expected.fy) <= own.maxDriveForce + 1e-12);
  const noDrive = FairCombat.guidanceCommand({
    own: { ...own, maxDriveForce: 0 }, controller: { type: "guided" }, tracks: [track], time: 1,
  });
  assert.equal(noDrive.fx, 0);
  assert.equal(noDrive.fy, 0);
});

test("larger-contact selection uses uncertainty-adjusted measured extent and falls back when censored", () => {
  const packet = { time: 2, tracks: [
    { id: "first", kind: "track", x: 220, y: 0, epoch: 1, receivedAt: 1,
      deliveredAt: 1, observedExtent: 2, extentSigma: 0.2, extentResolved: true },
    { id: "larger", kind: "track", x: 222, y: 0, epoch: 1.5, receivedAt: 1.5,
      deliveredAt: 1.5, observedExtent: 4, extentSigma: 0.5, extentResolved: true },
    { id: "uncertain-largest", kind: "track", x: 224, y: 0, epoch: 1.6, receivedAt: 1.6,
      deliveredAt: 1.6, observedExtent: 10, extentSigma: 9.8, extentResolved: true },
  ] };
  const measured = FairCombat.chooseContact(packet, { priority: "larger" });
  assert.equal(measured.track.id, "larger");
  assert.match(measured.selectionMeaning, /measured extent/i);
  const unavailable = FairCombat.chooseContact({
    time: 2, tracks: packet.tracks.map(track => ({
      ...track, observedExtent: null, extentSigma: null, extentEpoch: null, extentResolved: false,
    })),
  }, { priority: "larger" });
  assert.equal(unavailable.track.id, "first");
  assert.match(unavailable.selectionMeaning, /earliest-contact fallback/i);
});

test("fair scenario reaches the backend guidance controller", {
  skip: typeof CombatModel.createFairScenario !== "function" ? "backend fair scenario hook is pending" : false,
}, () => {
  const config = CombatModel.createFairScenario(
    FairPlans.DEFENSE_PLANS[0],
    FairPlans.ATTACK_PLANS.find(plan => plan.id === "fair-flank-laser"),
    { seed: SEED, budgetRatio: 0.5, duration: 8, dt: 0.1, sampleInterval: 0.5 },
    CombatModel.createScenario("missile-defense", { duration: 8, dt: 0.1, sampleInterval: 0.5 }),
  );
  const packets = [];
  const result = CombatModel.runScenario(config, {
    guidanceController(packet) {
      packets.push(packet);
      return FairCombat.commandFor(packet);
    },
  });
  assert.equal(config.fairMode, true);
  assert.ok(Array.isArray(result.frames));
  assert.ok(result.frames.length > 0);
  assert.ok(packets.length > 0);
  assert.equal(result.summary.guidanceCommands, packets.length);
  assert.equal(result.events.filter(event => event.type === "guidance").length, packets.length);
  assert.ok(result.observations.some(observation => observation.kind === "track" &&
    observation.receiverId.startsWith("fair:defense:")));
  assert.ok(result.observations.some(observation => observation.kind === "track" &&
    observation.receiverId.startsWith("fair:attack:")));
  assert.ok(result.summary.teamMetrics.friendly.shots > 0);
  assert.ok(result.summary.teamMetrics.enemy.shots > 0);
  for (const packet of packets) {
    assert.ok(!("bodies" in packet) && !("truthDebug" in packet) && !("seed" in packet));
    assert.ok(!("modules" in packet.own) && !("payloads" in packet.own));
    assert.ok(packet.tracks.every(track => {
      if (track.ranged) {
        return track.kind === "track" && Number.isFinite(track.x) && Number.isFinite(track.y) &&
          Number.isFinite(track.deliveredAt) && track.deliveredAt <= packet.time;
      }
      return track.kind === "bearing" && !Number.isFinite(track.x) && !Number.isFinite(track.y);
    }));
    assert.ok(packet.tracks.every(track => !("truthBodyId" in track) &&
    !("bodyId" in track) && !("trueX" in track) && !("trueY" in track) &&
    !("bodyRadius" in track) && !("hullRadius" in track) && !("bodyKind" in track)));
    for (const track of packet.tracks.filter(item => item.kind === "track")) {
    if (track.extentResolved) {
      assert.equal(track.extentEpoch, track.epoch);
      assert.ok(Number.isFinite(track.extentEpoch) && track.extentEpoch <= track.deliveredAt);
      assert.ok(Number.isFinite(track.observedExtent) && track.observedExtent > 0);
      assert.ok(Number.isFinite(track.extentSigma) && track.extentSigma > 0);
    } else {
      assert.equal(track.observedExtent, null);
      assert.equal(track.extentSigma, null);
      assert.equal(track.extentEpoch, null);
    }
    assert.ok(!("trueRadius" in track) && !("trueExtent" in track));
    }
    assert.ok(packet.tracks.filter(track => track.kind === "bearing").every(track =>
    !("observedExtent" in track) && !("extentSigma" in track) && !("extentResolved" in track)),
    "passive bearing-only evidence must not contain inferred silhouette measurements");
    assert.ok(packet.tracks.every(track => !track.sourceId ||
    track.sourceId.split(":")[1] === packet.own.id.split(":")[1]),
    "local-only evidence cannot reveal another team's reports");
  }
});

test("integrated guidance clamps requested force to paid drives", {
  skip: typeof CombatModel.createFairScenario !== "function" ? "backend fair scenario hook is pending" : false,
}, () => {
  const config = CombatModel.createFairScenario(
    FairPlans.DEFENSE_PLANS[0],
    FairPlans.ATTACK_PLANS[0],
    { seed: SEED, budgetRatio: 0.5, duration: 2, dt: 0.1, sampleInterval: 0.5 },
    CombatModel.createScenario("missile-defense", { duration: 2, dt: 0.1, sampleInterval: 0.5 }),
  );
  const result = CombatModel.runScenario(config, {
    guidanceController: () => ({ fx: 1e9, fy: -1e9 }),
  });
  const commands = result.events.filter(event => event.type === "guidance");
  assert.ok(commands.length > 0);
  assert.ok(commands.every(event => Math.hypot(event.fx, event.fy) <= event.maxDriveForce + 1e-12));
  const paidForce = new Map(config.bodies.map(body => [body.id,
    body.modules.filter(module => module.type === "drive").length * FairPlans.CONTRACT.driveForcePerModule]));
  assert.ok(commands.every(event => event.maxDriveForce <= paidForce.get(event.actorId) + 1e-12));
});

test("attached interceptor launches only after a delivered ranged contact", {
  skip: typeof CombatModel.createFairScenario !== "function" ? "backend fair scenario hook is pending" : false,
}, () => {
  const config = CombatModel.createFairScenario(
    FairPlans.DEFENSE_PLANS.find(plan => plan.id === "fair-seeker-escort"),
    FairPlans.ATTACK_PLANS.find(plan => plan.id === "fair-plain"),
    { seed: SEED, budgetRatio: 1, duration: 12, dt: 0.05, sampleInterval: 0.5 },
    CombatModel.createScenario("missile-defense", { duration: 12, dt: 0.05, sampleInterval: 0.5 }),
  );
  const result = CombatModel.runScenario(config, { guidanceController: FairCombat.commandFor });
  const launches = result.events.filter(event => event.type === "payload-launched");
  assert.equal(launches.length, 1);
  const launch = launches[0];
  assert.equal(launch.team, "friendly");
  assert.equal(launch.confidence, undefined);
  assert.ok(result.events.some(event => event.contactId === launch.contactId &&
    event.type === "detect" && event.time <= launch.time));
  assert.ok(Math.abs(launch.beforeMass - launch.carrierMass - launch.payloadMass) < 1e-9);
  assert.ok(Math.abs(launch.vx - launch.carrierVx) < 1e-12);
  assert.ok(Math.abs(launch.vy - launch.carrierVy) < 1e-12);
  assert.match(launch.reason, /no launch kick|exact carrier velocity/i);
  assert.equal(result.summary.payloadLaunches, 1);
  assert.ok(result.summary.teamMetrics);
  assert.equal(result.summary.objectiveImpacts, 0);
  assert.ok(Array.isArray(result.summary.bodyOutcomes));
  assert.ok(Array.isArray(result.summary.payloadOutcomes));
  assert.ok(result.summary.payloadOutcomes.some(outcome =>
    outcome.bodyId === launch.bodyId && outcome.carrierId === launch.actorId && outcome.deployed));
});

test("v19 payload overlap uses the current same-layer ally, not a missing or cross-layer beacon", () => {
  for (const layer of [0, 1]) {
    const config = CombatModel.createFairScenario(FairPlans.DEFENSE_PLANS.find(p => p.id === "fair-seeker-escort"),
      FairPlans.ATTACK_PLANS.find(p => p.id === "fair-plain"), { seed: SEED, budgetRatio: 1, rulesVersion: 19, duration: 12 });
    const carrier = config.bodies.find(b => b.team === "friendly"), payload = carrier.payloads[0];
    const blocker = structuredClone(carrier);
    Object.assign(blocker, { id: "release-blocker", layer, payloads: [], x: carrier.x,
      y: carrier.y + carrier.radius + payload.body.radius + 1e-5,
      modules: [blocker.modules.find(m => m.type === "drive")] });
    blocker.modules[0].id = "release-blocker:drive";
    config.bodies.push(blocker);
    config.resourceLedger.defender.spentPoints += FairPlans.MODULE_COSTS.drive;
    config.resourceLedger.defender.budgetPoints += FairPlans.MODULE_COSTS.drive;
    Object.assign(config, { mu: 0, centralRadius: 0, laserPower: 0 });
    const result = CombatModel.runScenario(config);
    assert.equal(result.events.some(e => e.type === "payload-launched"), layer === 1);
    assert.equal(result.events.some(e => e.type === "launch-inhibited" && /overlaps another friendly/.test(e.reason)), layer === 0);
    assert.ok(result.events.every(e => !["friendly-navigation", "friendly-navigation-ended"].includes(e.type)));
    assert.doesNotMatch(result.limitations.join(" "), /initial friendly coasting orbits|teammate navigation beacons/);
  }
});

test("cooperative fair combat matches synchronous seeded output", {
  skip: typeof CombatModel.createFairScenario !== "function" ? "backend fair scenario hook is pending" : false,
}, async () => {
  const config = CombatModel.createFairScenario(
    FairPlans.DEFENSE_PLANS[0],
    FairPlans.ATTACK_PLANS[0],
    { seed: SEED, budgetRatio: 0.5, duration: 4, dt: 0.1, sampleInterval: 0.5 },
    CombatModel.createScenario("missile-defense", { duration: 4, dt: 0.1, sampleInterval: 0.5 }),
  );
  const sync = CombatModel.runScenario(config, { guidanceController: FairCombat.commandFor });
  const cooperative = await CombatModel.runScenarioAsync(config, {
    guidanceController: FairCombat.commandFor,
    yieldMs: 0,
  });
  assert.deepEqual(cooperative.frames, sync.frames);
  assert.deepEqual(cooperative.events, sync.events);
  assert.deepEqual(cooperative.summary, sync.summary);
  assert.deepEqual(cooperative.observations, sync.observations);
});
