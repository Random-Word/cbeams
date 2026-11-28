"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const CombatModel = require("../combat-model.js");
const AttackCatalog = require("../attack-plans.js");
const DefenseCatalog = require("../defense-plans.js");
const { missionClassification, assertPlanWithinBounds } = require("./evaluate-plan-competition.cjs");

const ATTACK_PLANS = AttackCatalog.ATTACK_PLANS;
const DEFENSE_PLANS = Array.isArray(DefenseCatalog) ? DefenseCatalog : DefenseCatalog.DEFENSE_PLANS;
const SEED = 83;
const ratios = [0.5, 1, 2, 4];
const defenseCode = defense => ({
  centralized: AttackCatalog.DEFENSE_IDS.centralized,
  "warning-local": AttackCatalog.DEFENSE_IDS.warning,
  "rear-local": AttackCatalog.DEFENSE_IDS.rear,
  "quantum-overwatch": AttackCatalog.DEFENSE_IDS.quantum,
})[defense.id];
const compatible = (defense, attack) =>
  !Array.isArray(attack.targetDefenseIds) || attack.targetDefenseIds.includes(defenseCode(defense));

function costOf(vehicle) {
  return 2 + Number(vehicle.armed) + (vehicle.shield ? 2 : 0) +
    (vehicle.deceptionMode === "none" ? 0 : 2);
}

function makeScenario(defense, attack, budget, options = {}) {
  return CombatModel.createPlanScenario(defense, attack, {
    seed: SEED,
    attackBudgetPoints: budget,
    ...options,
  });
}

test("plan catalogs are explicit, bounded, and use the common provisional costs", () => {
  assert.equal(typeof CombatModel.createPlanScenario, "function");
  assert.equal(typeof CombatModel.runScenario, "function");
  assert.equal(ATTACK_PLANS.length > 0, true);
  assert.equal(AttackCatalog.KNOWLEDGE_ASSUMPTIONS.trialType, "disclosed-defense stress test (NOT a blind/hidden-information trial)");
  assert.equal(DEFENSE_PLANS.length, 4);
  assert.deepEqual(DEFENSE_PLANS.map(plan => plan.id), [
    "centralized", "warning-local", "rear-local", "quantum-overwatch",
  ]);
  for (const defense of DEFENSE_PLANS) {
    assert.equal(defense.config.trackerMode, "gravity");
    assert.ok(["fleet-only", "warning-picket", "rear-picket", "sensor-relay"].includes(defense.config.layout));
  }
  for (const attack of ATTACK_PLANS) {
    assert.ok(attack.vehicles.length > 0 && attack.vehicles.length <= 24, attack.id);
    assert.equal(new Set(attack.vehicles.map(vehicle => vehicle.id)).size, attack.vehicles.length, attack.id);
    for (const vehicle of attack.vehicles) {
      assert.equal(typeof vehicle.armed, "boolean");
      assert.equal(typeof vehicle.shield, "boolean");
      assert.ok(["none", "conceal", "displace", "jam"].includes(vehicle.deceptionMode));
      assert.ok(["coast", "jink"].includes(vehicle.maneuver));
      assert.ok(vehicle.impactTime >= 10 && vehicle.impactTime <= 300);
      assert.ok(Math.abs(vehicle.approachAngle) <= Math.PI);
      assert.ok(Math.abs(vehicle.shieldFacingOffset) <= Math.PI);
      assert.ok(Math.abs(vehicle.deceptionFacingOffset) <= Math.PI);
    }
  }
});

test("all actual point-ratio requests preserve spend and unspent resources", () => {
  const attack = ATTACK_PLANS.find(plan => plan.vehicles.some(vehicle => costOf(vehicle) <= 7));
  assert.ok(attack, "a plain vehicle must fit the smallest half-budget");
  for (const defense of DEFENSE_PLANS) {
    const reference = makeScenario(defense, attack, 0, { noDefense: true });
    const defenderPoints = reference.resourceLedger.defender.spentPoints;
    assert.equal(defenderPoints, defense.config.reportLink === "quantum" ? 16 : 12);
    for (const ratio of ratios) {
      const budget = defenderPoints * ratio;
      assert.equal(Number.isSafeInteger(budget), true);
      const config = makeScenario(defense, attack, budget, { noDefense: true });
      assertPlanWithinBounds(config, defense, attack, budget);
      const ledger = config.resourceLedger.attacker;
      assert.equal(ledger.budgetPoints, budget);
      assert.equal(ledger.spentPoints + ledger.unspentPoints, budget);
      assert.equal(ledger.requestedRatio, ratio);
      assert.equal(ledger.realizedRatio, ledger.spentPoints / defenderPoints);
      assert.ok(ledger.vehicleCount <= 24);
      assert.ok(config.bodies.length <= CombatModel.LIMITS.maxBodies);
      if (ledger.capped || ledger.unspentPoints > 0) {
        assert.ok(ledger.unspentPoints > 0 || ledger.vehicleCount === 24,
          "a budget remainder is not silently clipped before the body cap");
      }
    }
  }
});

test("ordered budgets prefix-truncate and explicitly retain spend beyond the attacker cap", () => {
  const attack = ATTACK_PLANS.find(plan => plan.id === "front-displacement");
  const defense = DEFENSE_PLANS.find(plan => plan.id === "centralized");
  const prefix = makeScenario(defense, attack, 8);
  assert.deepEqual(prefix.bodies.filter(body => body.team === "enemy")
    .map(body => body.templateId), ["displace-a", "displace-b"]);
  assert.equal(prefix.resourceLedger.attacker.spentPoints, 8);
  assert.equal(prefix.resourceLedger.attacker.unspentPoints, 0);

  const capped = makeScenario(defense, ATTACK_PLANS[0], 1000);
  assert.equal(capped.resourceLedger.attacker.vehicleCount, 24);
  assert.equal(capped.resourceLedger.attacker.capped, true);
  assert.equal(capped.resourceLedger.attacker.spentPoints + capped.resourceLedger.attacker.unspentPoints, 1000);
  assert.ok(capped.resourceLedger.attacker.unspentPoints > 0);
  assert.ok(capped.bodies.length <= CombatModel.LIMITS.maxBodies);
});

test("point ledgers reconcile installed modules, mass, and assigned sensor and laser power", () => {
  const reference = makeScenario(DEFENSE_PLANS[0], ATTACK_PLANS[0], 18);
  const mass = reference.resourceLedger.defender.totalMass;
  for (const defense of DEFENSE_PLANS) {
    const config = makeScenario(defense, ATTACK_PLANS[0], 18);
    const ledger = config.resourceLedger.defender;
    assert.equal(ledger.totalMass, mass, `${defense.id} physical hull/module mass`);
    assert.equal(ledger.nodes.reduce((sum, node) => sum + node.points, 0), ledger.spentPoints);
    for (const node of ledger.nodes) {
      const points = Object.entries(node.installed)
        .reduce((sum, [type, count]) => sum + CombatModel.MODULE_CATALOG[type].points * count, 0);
      assert.equal(points, node.points, `${defense.id}/${node.nodeId} installed point cost`);
      assert.ok(Number.isFinite(node.hullMass + node.moduleMass));
    }
    const installedLasers = config.bodies.filter(body => body.team === "friendly")
      .reduce((sum, body) => sum + body.modules.filter(module => module.type === "laser").length, 0);
    const installedSensors = config.bodies.filter(body => body.team === "friendly")
      .reduce((sum, body) => sum + body.modules.filter(module => module.type === "sensor").length, 0);
    assert.equal(installedLasers * config.laserPower, 100);
    assert.equal(installedSensors * config.sensorPower, 20);
  }
});

test("quantum overhead counts two endpoints and is not treated as free relay capacity", () => {
  const quantum = DEFENSE_PLANS.find(plan => plan.config.reportLink === "quantum");
  const local = DEFENSE_PLANS.find(plan => plan.config.reportLink === "local");
  const attack = ATTACK_PLANS[0];
  const q = makeScenario(quantum, attack, 0);
  const l = makeScenario(local, attack, 0);
  assert.equal(q.resourceLedger.defender.spentPoints - l.resourceLedger.defender.spentPoints, 4);
  const endpoints = q.resourceLedger.defender.nodes
    .reduce((sum, node) => sum + (node.installed["quantum-endpoint"] || 0), 0);
  assert.equal(endpoints, 2);
  assert.equal(q.resourceLedger.defender.nodes
    .reduce((sum, node) => sum + node.points, 0), q.resourceLedger.defender.spentPoints);
});

test("attacker initial geometry is fixed across defense layouts at equal seed and budget", () => {
  const attack = ATTACK_PLANS.find(plan => plan.vehicles.length > 0);
  const budget = 2 * 14;
  const reference = makeScenario(DEFENSE_PLANS[0], attack, budget);
  const project = config => config.bodies.filter(body => body.team === "enemy")
    .map(body => [body.templateId, body.packIndex, body.x, body.y, body.vx, body.vy]);
  const expected = project(reference);
  for (const defense of DEFENSE_PLANS.slice(1)) {
    assert.deepEqual(project(makeScenario(defense, attack, budget)), expected, defense.id);
  }
});

test("no-defense preflight distinguishes viable impacts from invalid and self-missed missions", () => {
  const defense = DEFENSE_PLANS[0];
  const attack = ATTACK_PLANS.find(plan =>
    compatible(defense, plan) && plan.vehicles.some(vehicle => vehicle.armed));
  assert.ok(attack);
  const config = makeScenario(defense, attack, 28, { noDefense: true });
  const classification = missionClassification(config, attack);
  assert.ok(classification.armed.length > 0);
  assert.ok(classification.validArmed.length > 0,
    "a defense outcome is not scored unless at least one armed attacker has a feasible no-defense impact");
  const result = CombatModel.runScenario(config);
  assert.ok(result.summary.noDefenseValidity.plannedArmedImpacts > 0);
  assert.equal(result.summary.shots, 0, "no-defense preflight must not fire defensive weapons");
  assert.equal(classification.invalidArmed.length + classification.selfMissedArmed.length <= classification.armed.length, true);
});

test("each attacker's shield and deception heading is local to its own declared cone", () => {
  const defense = DEFENSE_PLANS[0];
  const attack = {
    id: "independent-cones",
    name: "Independent cone fixture",
    vehicles: [
      { id: "forward", armed: true, shield: true, deceptionMode: "displace",
        approachAngle: 0, impactTime: 30, maneuver: "coast",
        shieldFacingOffset: 0, deceptionFacingOffset: 0 },
      { id: "flank", armed: true, shield: false, deceptionMode: "jam",
        approachAngle: 0.7, impactTime: 30, maneuver: "coast",
        shieldFacingOffset: 0.7, deceptionFacingOffset: -1.5 },
    ],
  };
  const config = makeScenario(defense, attack, 12);
  const bodies = config.bodies.filter(body => body.team === "enemy");
  assert.equal(bodies.length, 2);
  const [forward, flank] = bodies;
  assert.ok(forward.modules.some(module => module.type === "shield"));
  assert.ok(!flank.modules.some(module => module.type === "shield"));
  assert.ok(forward.modules.some(module => module.type === "deceiver"));
  assert.ok(flank.modules.some(module => module.type === "deceiver"));
  assert.ok(Math.abs(CombatModel.wrapAngle(forward.deceptionHeading - flank.deceptionHeading)) > 0.5);
  assert.ok(Math.abs(CombatModel.wrapAngle(forward.shieldHeading - flank.shieldHeading)) > 0.5);
});

test("front-facing shields deflect front-aspect pulses while aft-facing shields leak", () => {
  const defense = DEFENSE_PLANS.find(plan => plan.id === "centralized");
  const attack = {
    id: "individual-shield-cones",
    vehicles: [
      { id: "front-shield", armed: true, shield: true, deceptionMode: "none",
        approachAngle: 0, impactTime: 42, maneuver: "coast",
        shieldFacingOffset: 0, deceptionFacingOffset: 0 },
      { id: "aft-shield", armed: true, shield: true, deceptionMode: "none",
        approachAngle: 0, impactTime: 42, maneuver: "coast",
        shieldFacingOffset: Math.PI, deceptionFacingOffset: 0 },
    ],
  };
  const config = makeScenario(defense, attack, 10);
  const front = config.bodies.find(body => body.templateId === "front-shield");
  const aft = config.bodies.find(body => body.templateId === "aft-shield");
  const result = CombatModel.runScenario(config);
  const shieldHits = result.events.filter(event => event.type === "shield");
  const physicalHits = result.events.filter(event => event.type === "hit");
  assert.ok(shieldHits.some(event => event.bodyId === front.id));
  assert.equal(shieldHits.some(event => event.bodyId === aft.id), false);
  assert.ok(physicalHits.some(event => event.bodyId === aft.id),
    "the rear-facing body's shield must not globally protect the front-facing attacker");
});

test("deception acts in each attacker's own cone, not as a global mode", () => {
  const defense = DEFENSE_PLANS.find(plan => plan.id === "centralized");
  const vehicles = [
    { id: "front-deceiver", armed: true, shield: false, deceptionMode: "displace",
      approachAngle: 0, impactTime: 42, maneuver: "coast",
      shieldFacingOffset: 0, deceptionFacingOffset: 0 },
    { id: "aft-deceiver", armed: true, shield: false, deceptionMode: "displace",
      approachAngle: 0.15, impactTime: 42, maneuver: "coast",
      shieldFacingOffset: 0, deceptionFacingOffset: Math.PI },
  ];
  const deceptiveAttack = { id: "individual-deception-cones", vehicles };
  const controlAttack = { id: "individual-deception-cones", vehicles: vehicles.map(vehicle => ({
    ...vehicle, deceptionMode: "none",
  })) };
  const deceptiveConfig = makeScenario(defense, deceptiveAttack, 10, { noDefense: true, duration: 50 });
  const controlConfig = makeScenario(defense, controlAttack, 10, { noDefense: true, duration: 50 });
  const deceptive = CombatModel.runScenario(deceptiveConfig);
  const control = CombatModel.runScenario(controlConfig);
  const frontBodyId = deceptiveConfig.bodies.find(body => body.templateId === "front-deceiver").id;
  const controlFrontBodyId = controlConfig.bodies.find(body => body.templateId === "front-deceiver").id;
  const rms = (result, bodyId) => {
    const samples = result.diagnostics.filter(row =>
      row.kind === "delivered-track" && row.truthBodyId === bodyId && Number.isFinite(row.error));
    assert.ok(samples.length > 0, `expected delivered-track diagnostics for ${bodyId}`);
    return Math.sqrt(samples.reduce((sum, row) => sum + row.error ** 2, 0) / samples.length);
  };
  assert.ok(rms(deceptive, frontBodyId) > rms(control, controlFrontBodyId) * 1.5,
    "only the front-facing source's bearing cone should create the coherent displacement error");
  assert.ok(deceptive.observations.length > 0);
  assert.equal(deceptive.summary.shots, 0, "truth diagnostics are post-run checks, not control input");
});

test("weighted policy logs delivered-contact probabilities reproducibly without truth IDs", () => {
  const defense = DEFENSE_PLANS.find(plan => plan.id === "warning-local");
  const attack = ATTACK_PLANS.find(plan =>
    plan.id === "multi-axis-salvo" && compatible(defense, plan));
  const config = makeScenario(defense, attack, 28, { policyOverride: "weighted-threat" });
  const first = CombatModel.runScenario(config);
  const second = CombatModel.runScenario(config);
  const allocations = first.summary.contactAllocations;
  assert.ok(allocations.length > 0, "the weighted-policy fixture must exercise firing decisions");
  assert.deepEqual(allocations, second.summary.contactAllocations);
  const deliveredTrackIds = new Set(first.events
    .filter(event => event.type === "track" && event.contactId)
    .map(event => event.contactId));
  for (const allocation of allocations) {
    assert.ok(deliveredTrackIds.has(allocation.contactId));
    assert.ok(allocation.eligibleContactIds.includes(allocation.contactId));
    assert.ok(allocation.eligible.length > 0);
    assert.ok(Math.abs(allocation.eligible.reduce((sum, item) => sum + item.probability, 0) - 1) < 1e-10);
    assert.ok(allocation.eligible.every(item =>
      Number.isFinite(item.weight) && item.weight > 0 && item.probability > 0));
    assert.ok(!("truthBodyId" in allocation) && !("bodyId" in allocation));
    assert.ok(allocation.eligible.every(item =>
      !("truthBodyId" in item) && !("bodyId" in item) && !("trueTargetId" in item)));
    assert.ok(allocation.outstandingCommitments.every(commitment =>
      !("truthBodyId" in commitment) && !("hit" in commitment) && !("kill" in commitment)));
    assert.ok(allocation.commitmentReleaseAt > allocation.time);
  }

  const baseline = CombatModel.runScenario(makeScenario(defense, attack, 28));
  assert.ok(baseline.summary.firstFireT !== null && first.summary.firstFireT !== null);
  const beforeFirstFire = result => result.observations
    .filter(observation => observation.deliveredAt < result.summary.firstFireT)
    .map(({ observationId, ...publicEvidence }) => publicEvidence);
  assert.deepEqual(beforeFirstFire(first), beforeFirstFire(baseline),
    "policy draws must not perturb the separate seeded sensor-noise stream");
});
