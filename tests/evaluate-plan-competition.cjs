"use strict";

const fs = require("node:fs");
const path = require("node:path");
const { performance } = require("node:perf_hooks");
const CombatModel = require("../combat-model.js");
const AttackCatalog = require("../attack-plans.js");
const DefenseCatalog = require("../defense-plans.js");
const ATTACK_PLANS = AttackCatalog.ATTACK_PLANS;
const DEFENSE_PLANS = Array.isArray(DefenseCatalog) ? DefenseCatalog : DefenseCatalog.DEFENSE_PLANS;

const DEFAULT_SEEDS = [19, 83, 211];
const DEFENSES_BY_ID = new Map(DEFENSE_PLANS.map(plan => [plan.id, plan]));
const ATTACKS_BY_ID = new Map(ATTACK_PLANS.map(plan => [plan.id, plan]));
const BASELINE_POLICY = "time-to-impact";
const FULL_MATRIX_POLICIES = [BASELINE_POLICY, "weighted-threat"];
const UTILITY_POLICY = "threat-utility";
const RATIOS = AttackCatalog.BUDGET_REGIMES.map(regime => regime.ratio);

function invariant(ok, message) {
  if (!ok) throw new Error(message);
}

function parseArgs(argv) {
  const args = { format: "table", seeds: DEFAULT_SEEDS, smoke: false, artifact: null };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--smoke") args.smoke = true;
    else if (arg === "--format" && ["json", "table"].includes(argv[i + 1])) args.format = argv[++i];
    else if (arg === "--artifact" && argv[i + 1]) args.artifact = argv[++i];
    else if (arg === "--seeds" && argv[i + 1]) {
      args.seeds = argv[++i].split(",").map(Number);
      invariant(args.seeds.length && args.seeds.every(Number.isSafeInteger), "--seeds requires comma-separated integers.");
    } else if (arg === "--attacks" && argv[i + 1]) {
      args.attacks = argv[++i].split(",");
      invariant(args.attacks.every(id => ATTACKS_BY_ID.has(id)), "--attacks contains an unknown plan.");
    } else if (arg === "--ratios" && argv[i + 1]) {
      args.ratios = argv[++i].split(",").map(Number);
      invariant(args.ratios.every(ratio => RATIOS.includes(ratio)), "--ratios must select from 0.5,1,2,4.");
    } else if (arg === "--policies" && argv[i + 1]) {
      args.policies = argv[++i].split(",");
      invariant(args.policies.every(policy => [...FULL_MATRIX_POLICIES, UTILITY_POLICY].includes(policy)),
        "--policies contains an unknown policy.");
    } else throw new Error(`Unknown or incomplete option: ${arg}`);
  }
  if (args.smoke) args.seeds = [19];
  return args;
}

function compatibleAttacks(defense) {
  const defenseCode = {
    centralized: AttackCatalog.DEFENSE_IDS.centralized,
    "warning-local": AttackCatalog.DEFENSE_IDS.warning,
    "rear-local": AttackCatalog.DEFENSE_IDS.rear,
    "quantum-overwatch": AttackCatalog.DEFENSE_IDS.quantum,
  }[defense.id];
  invariant(defenseCode, `No disclosed-defense identifier mapping for ${defense.id}.`);
  return ATTACK_PLANS.filter(attack =>
    !Array.isArray(attack.targetDefenseIds) || attack.targetDefenseIds.includes(defenseCode));
}

function plannedBudget(defense, ratio) {
  const scenario = CombatModel.createPlanScenario(defense, ATTACK_PLANS[0], {
    attackBudgetPoints: 0,
    seed: DEFAULT_SEEDS[0],
  });
  const points = scenario.resourceLedger.defender.spentPoints;
  const budget = Math.round(points * ratio);
  invariant(budget === points * ratio, `Ratio ${ratio} is not an integer budget for ${defense.id} (${points} points).`);
  return { points, budget };
}

function missionClassification(config, attack) {
  const templates = new Map(attack.vehicles.map(vehicle => [vehicle.id, vehicle]));
  const missions = config.missions || [];
  const armed = missions.filter(mission => templates.get(mission.templateId)?.armed);
  const validArmed = armed.filter(mission => mission.feasible && mission.approachViable && mission.noDefenseImpact);
  const invalidArmed = armed.filter(mission => !mission.feasible || mission.centralCrossing);
  const selfMissedArmed = armed.filter(mission =>
    mission.feasible && !mission.centralCrossing && !mission.noDefenseImpact);
  return { armed, validArmed, invalidArmed, selfMissedArmed };
}

function assertPlanWithinBounds(config, defense, attack, budget) {
  invariant(config && Array.isArray(config.bodies), `${attack.id}/${defense.id} produced no body list.`);
  invariant(config.bodies.length <= CombatModel.LIMITS.maxBodies,
    `${attack.id}/${defense.id} exceeds the ${CombatModel.LIMITS.maxBodies}-body cap.`);
  invariant(config.bodies.every(body =>
    [body.x, body.y, body.vx, body.vy, body.radius, body.hullMass].every(Number.isFinite)),
  `${attack.id}/${defense.id} contains a non-finite body.`);
  const ledger = config.resourceLedger;
  invariant(ledger && ledger.defender && ledger.attacker, "Plan scenario is missing its resource ledger.");
  invariant(ledger.attacker.budgetPoints === budget, "Requested attacker budget was changed or clipped.");
  invariant(ledger.attacker.spentPoints + ledger.attacker.unspentPoints === budget,
    "Attacker spend plus unspent points must equal the requested budget.");
  invariant(ledger.defender.spentPoints > 0, "Defender actual point spend must be positive.");
  invariant(config.bodies.filter(body => body.team === "enemy").length <= 24,
    "Attacker count exceeds the plan contract.");
}

function noDefensePreflight(defense, attack, budget, seed) {
  const config = CombatModel.createPlanScenario(defense, attack, {
    seed,
    noDefense: true,
    attackBudgetPoints: budget,
  });
  assertPlanWithinBounds(config, defense, attack, budget);
  const mission = missionClassification(config, attack);
  invariant(mission.armed.length > 0, `${attack.id} has no armed vehicles at ${budget} points.`);
  invariant(mission.validArmed.length > 0,
    `${attack.id} has no valid no-defense impact at ${budget} points (seed ${seed}); cannot score as a defense win.`);
  const result = CombatModel.runScenario(config);
  invariant(result.summary.fleetLosses > 0,
    `${attack.id}/${defense.id} did not reach the protected fleet with defenses off; cannot score as a defense win.`);
  invariant(result.summary.noDefenseValidity &&
    result.summary.noDefenseValidity.plannedArmedImpacts > 0,
  `${attack.id} has no verified no-defense armed impact at ${budget} points (seed ${seed}).`);
  return { config, mission, result };
}

function attackerGeometry(config) {
  return config.bodies.filter(body => body.team === "enemy")
    .map(body => [body.templateId, body.packIndex, body.x, body.y, body.vx, body.vy]);
}

function summarizeMatch(result, classification, meta, elapsedMs) {
  const summary = result.summary;
  const denominator = classification.validArmed.length;
  invariant(denominator > 0, `${meta.attackId} has no valid armed attackers; refusing to award a defense win.`);
  const validIds = new Set(classification.validArmed.map(mission => mission.bodyId));
  const outcomes = summary.bodyOutcomes || [];
  const validPenetrations = outcomes.filter(outcome =>
    outcome.armedInitially && validIds.has(outcome.bodyId) && outcome.actualCollision).length;
  const invalidActualCollisions = outcomes.filter(outcome =>
    outcome.armedInitially && !validIds.has(outcome.bodyId) && outcome.actualCollision).length;
  const allocations = summary.contactAllocations || [];
  let maxProbabilityError = 0;
  for (const allocation of allocations) {
    const sum = (allocation.eligible || []).reduce((total, item) => total + item.probability, 0);
    maxProbabilityError = Math.max(maxProbabilityError, Math.abs(sum - 1));
  }
  return {
    ...meta,
    validArmedAttackers: denominator,
    invalidAttackers: classification.invalidArmed.length,
    selfMissedAttackers: classification.selfMissedArmed.length,
    penetrations: validPenetrations,
    rawPenetrations: summary.penetrations || 0,
    invalidActualCollisions,
    penetrationFraction: validPenetrations / denominator,
    fleetPenetrated: (summary.fleetLosses || 0) > 0,
    fleetLosses: summary.fleetLosses || 0,
    picketLosses: summary.picketLosses || 0,
    shipsLost: summary.shipsLost || 0,
    shots: summary.shots || 0,
    hits: summary.hits || 0,
    misses: summary.misses || 0,
    shotEnergy: summary.energyJ || 0,
    policyAllocationCount: allocations.length,
    maxPolicyProbabilityError: maxProbabilityError,
    policyAllocationSamples: allocations.slice(0, 3),
    elapsedMs,
  };
}

function selectUtilityComparisons(matches, seeds) {
  const displacement = ATTACK_PLANS.find(attack => /displac/i.test(`${attack.id} ${attack.name || ""}`));
  const salvo = ATTACK_PLANS.find(attack => /salvo|saturat/i.test(`${attack.id} ${attack.name || ""}`));
  const selected = [displacement, salvo].filter(Boolean);
  if (selected.length < 2) {
    for (const attack of ATTACK_PLANS.filter(plan => plan.vehicles.length > 1)) {
      if (!selected.some(plan => plan.id === attack.id)) selected.push(attack);
      if (selected.length === 2) break;
    }
  }
  const selectedIds = new Set(selected.map(attack => attack.id));
  const chosen = new Map();
  for (const match of matches) {
    if (!FULL_MATRIX_POLICIES.includes(match.policy) || !selectedIds.has(match.attackId) ||
        ![1, 2].includes(match.ratio) || !seeds.includes(match.seed)) continue;
    const key = [match.defenseId, match.attackId, match.ratio, match.seed].join("\u0000");
    if (!chosen.has(key)) chosen.set(key, match);
  }
  return [...chosen.values()];
}

function mean(rows, key) {
  return rows.length ? rows.reduce((sum, row) => sum + row[key], 0) / rows.length : null;
}

function rollup(rows) {
  const groups = new Map();
  for (const row of rows) {
    const key = [row.defenseId, row.attackId, row.ratio, row.policy].join("\u0000");
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(row);
  }
  return [...groups.values()].map(group => ({
    defenseId: group[0].defenseId,
    attackId: group[0].attackId,
    ratio: group[0].ratio,
    policy: group[0].policy,
    seeds: group.length,
    penetrationRate: mean(group, "penetrationFraction"),
    fleetBreachRate: mean(group, "fleetPenetrated"),
    meanFleetLosses: mean(group, "fleetLosses"),
    meanPicketLosses: mean(group, "picketLosses"),
    meanInvalidAttackers: mean(group, "invalidAttackers"),
    meanSelfMissedAttackers: mean(group, "selfMissedAttackers"),
    meanShots: mean(group, "shots"),
    meanShotEnergy: mean(group, "shotEnergy"),
    meanRuntimeMs: mean(group, "elapsedMs"),
  }));
}

function defenseRollup(rows) {
  const groups = new Map();
  for (const row of rows) {
    const key = [row.defenseId, row.ratio, row.policy].join("\u0000");
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(row);
  }
  return [...groups.values()].map(group => ({
    defenseId: group[0].defenseId,
    ratio: group[0].ratio,
    policy: group[0].policy,
    matches: group.length,
    attacks: new Set(group.map(row => row.attackId)).size,
    seeds: new Set(group.map(row => row.seed)).size,
    penetrationRate: mean(group, "penetrationFraction"),
    fleetBreachRate: mean(group, "fleetPenetrated"),
    meanFleetLosses: mean(group, "fleetLosses"),
    meanPicketLosses: mean(group, "picketLosses"),
    meanInvalidAttackers: mean(group, "invalidAttackers"),
    meanSelfMissedAttackers: mean(group, "selfMissedAttackers"),
    meanShots: mean(group, "shots"),
    meanShotEnergy: mean(group, "shotEnergy"),
    meanRuntimeMs: mean(group, "elapsedMs"),
    maxPolicyProbabilityError: Math.max(0, ...group.map(row => row.maxPolicyProbabilityError)),
  }));
}

function runEvaluator(options = {}) {
  invariant(typeof CombatModel.createPlanScenario === "function", "combat-model.js must export createPlanScenario.");
  invariant(typeof CombatModel.runScenario === "function", "combat-model.js must export runScenario.");
  invariant(Array.isArray(ATTACK_PLANS) && ATTACK_PLANS.length, "Attack catalog is empty.");
  invariant(Array.isArray(DEFENSE_PLANS) && DEFENSE_PLANS.length, "Defense catalog is empty.");
  const seeds = options.seeds || DEFAULT_SEEDS;
  const ratios = options.ratios || (options.smoke ? [1] : RATIOS);
  const defenses = options.smoke ? DEFENSE_PLANS.slice(0, 1) : DEFENSE_PLANS;
  const rows = [];
  const preflight = [];
  const geometries = new Map();
  const startedAt = performance.now();

  for (const defense of defenses) {
    const attacks = compatibleAttacks(defense).filter(attack =>
      !options.attacks || options.attacks.includes(attack.id));
    if (!attacks.length && options.attacks) continue;
    invariant(attacks.length, `No attack plans target ${defense.id}.`);
    const { points: defenderPoints } = plannedBudget(defense, ratios[0]);
    for (const attack of attacks) {
      for (const ratio of ratios) {
        const budget = Math.round(defenderPoints * ratio);
        for (const seed of seeds) {
          const { config: preflightConfig, mission, result: preflightResult } =
            noDefensePreflight(defense, attack, budget, seed);
          preflight.push({
            defenseId: defense.id, attackId: attack.id, ratio, seed,
            attackerCount: preflightConfig.bodies.filter(body => body.team === "enemy").length,
            validArmed: mission.validArmed.length,
            invalidArmed: mission.invalidArmed.length,
            selfMissedArmed: mission.selfMissedArmed.length,
            verifiedNoDefenseImpacts: preflightResult.summary.noDefenseValidity.plannedArmedImpacts,
            fleetLosses: preflightResult.summary.fleetLosses,
          });
          if (options.onRecord) options.onRecord({ type: "preflight", ...preflight[preflight.length - 1] });
          const geometryKey = `${attack.id}:${budget}:${seed}`;
          const geometry = attackerGeometry(preflightConfig);
          if (geometries.has(geometryKey)) {
            invariant(JSON.stringify(geometries.get(geometryKey)) === JSON.stringify(geometry),
              `Attacker geometry changed across defense layouts for ${geometryKey}.`);
          } else geometries.set(geometryKey, geometry);

          const policies = options.policies ||
            (options.smoke ? [BASELINE_POLICY, UTILITY_POLICY, "weighted-threat"] : FULL_MATRIX_POLICIES);
          for (const policy of policies) {
            const config = CombatModel.createPlanScenario(defense, attack, {
              seed, policyOverride: policy, attackBudgetPoints: budget,
            });
            assertPlanWithinBounds(config, defense, attack, budget);
            const classification = missionClassification(config, attack);
            invariant(classification.validArmed.length > 0,
              `${attack.id}/${defense.id} has no valid armed attackers under ${policy}.`);
            const before = performance.now();
            const result = CombatModel.runScenario(config);
            const elapsedMs = performance.now() - before;
            const row = summarizeMatch(result, classification, {
              defenseId: defense.id, attackId: attack.id, seed, ratio, requestedBudget: budget,
              defenderPoints: config.resourceLedger.defender.spentPoints,
              attackerSpent: config.resourceLedger.attacker.spentPoints,
              attackerUnspent: config.resourceLedger.attacker.unspentPoints,
              realizedRatio: config.resourceLedger.attacker.realizedRatio,
              policy,
            }, elapsedMs);
            rows.push(row);
            if (options.onRecord) options.onRecord({ type: "match", ...row });
          }
        }
      }
    }
  }

  if (!options.smoke && !options.policies) {
    const utilityComparisons = selectUtilityComparisons(rows.filter(row =>
      FULL_MATRIX_POLICIES.includes(row.policy)), seeds);
    for (const selected of utilityComparisons) {
      const defense = DEFENSES_BY_ID.get(selected.defenseId);
      const attack = ATTACKS_BY_ID.get(selected.attackId);
      const config = CombatModel.createPlanScenario(defense, attack, {
        seed: selected.seed, policyOverride: UTILITY_POLICY, attackBudgetPoints: selected.requestedBudget,
      });
      const classification = missionClassification(config, attack);
      invariant(classification.validArmed.length > 0,
        `${attack.id}/${defense.id} has no valid armed attackers under ${UTILITY_POLICY}.`);
      const before = performance.now();
      const result = CombatModel.runScenario(config);
      rows.push(summarizeMatch(result, classification, {
        defenseId: selected.defenseId, attackId: selected.attackId, seed: selected.seed,
        ratio: selected.ratio, requestedBudget: selected.requestedBudget,
        defenderPoints: config.resourceLedger.defender.spentPoints,
        attackerSpent: config.resourceLedger.attacker.spentPoints,
        attackerUnspent: config.resourceLedger.attacker.unspentPoints,
        realizedRatio: config.resourceLedger.attacker.realizedRatio,
        policy: UTILITY_POLICY,
      }, performance.now() - before));
      if (options.onRecord) options.onRecord({ type: "match", ...rows[rows.length - 1] });
    }
  }

  return {
    schemaVersion: 1,
    generatedAt: new Date().toISOString(),
    designSeed: 1573,
    trialType: AttackCatalog.KNOWLEDGE_ASSUMPTIONS.trialType,
    knowledgeAssumptions: AttackCatalog.KNOWLEDGE_ASSUMPTIONS,
    seeds,
    ratios,
    policies: [...new Set(rows.map(row => row.policy))],
    assumptions: {
      defenseBudgetsAreActualInstalledPointSpend: true,
      invalidAndSelfMissedAttacksAreReportedButExcludedFromDefenseWins: true,
      sameSeedAndAttackBudgetGeometryCheckedAcrossDefenses: true,
      costsAreProvisional: true,
      utilityPolicyIsAblatedOnRepresentativeDeceptionOrSalvoCases: !options.smoke && !options.policies,
    },
    counts: {
      matches: rows.length,
      preflights: preflight.length,
      validPreflights: preflight.filter(row => row.validArmed > 0).length,
      elapsedMs: performance.now() - startedAt,
    },
    preflight,
    matches: rows,
    summary: rollup(rows),
    defenseSummary: defenseRollup(rows),
  };
}

function renderTable(report) {
  const columns = [
    ["defenseId", 19], ["ratio", 6], ["policy", 16], ["attacks", 7], ["matches", 7],
    ["fleetBreach", 11], ["fleetLoss", 9], ["picketLoss", 10],
    ["invalid", 8], ["selfMiss", 8], ["shots", 8], ["runtimeMs", 9],
  ];
  const fieldNames = {
    attacks: "attacks",
    matches: "matches",
    fleetBreach: "fleetBreachRate",
    fleetLoss: "meanFleetLosses",
    picketLoss: "meanPicketLosses",
    invalid: "meanInvalidAttackers",
    selfMiss: "meanSelfMissedAttackers",
    shots: "meanShots",
    runtimeMs: "meanRuntimeMs",
  };
  const cell = (value, width) => String(value ?? "").slice(0, width).padEnd(width);
  const header = columns.map(([name, width]) => cell(name, width)).join(" ");
  const lines = [header, "-".repeat(header.length)];
  for (const row of report.defenseSummary) {
    lines.push(columns.map(([column, width]) => {
      const value = row[fieldNames[column] || column];
      return cell(typeof value === "number" ? Number(value.toFixed(3)) : value, width);
    }).join(" "));
  }
  return `${lines.join("\n")}\n\n${report.counts.matches} matches, ${report.counts.preflights} executed no-defense preflights; ${report.trialType}; ${Math.round(report.counts.elapsedMs)} ms`;
}

if (require.main === module) {
  try {
    const options = parseArgs(process.argv.slice(2));
    if (options.artifact) {
      const journalPath = `${path.resolve(options.artifact)}.jsonl`;
      fs.writeFileSync(journalPath, `${JSON.stringify({
        type: "start", startedAt: new Date().toISOString(),
        seeds: options.seeds, attacks: options.attacks, ratios: options.ratios, policies: options.policies,
      })}\n`, { flag: "wx" });
      options.onRecord = record => {
        fs.appendFileSync(journalPath, `${JSON.stringify(record)}\n`);
        process.stderr.write(`${record.type}: ${record.defenseId}/${record.attackId} ${record.ratio}x seed ${record.seed}${record.policy ? ` ${record.policy}: fleet losses ${record.fleetLosses}` : ""}\n`);
      };
      process.stderr.write(`Incremental journal: ${journalPath}\n`);
    }
    const report = runEvaluator(options);
    const output = options.format === "json" ? `${JSON.stringify(report, null, 2)}\n` : renderTable(report);
    if (options.artifact) {
      const artifactPath = path.resolve(options.artifact);
      fs.writeFileSync(artifactPath, `${JSON.stringify(report, null, 2)}\n`);
      process.stdout.write(`Wrote ${artifactPath}\n`);
    }
    process.stdout.write(output);
  } catch (error) {
    process.stderr.write(`Plan evaluator failed: ${error.stack || error.message}\n`);
    process.exitCode = 1;
  }
}

module.exports = { runEvaluator, missionClassification, assertPlanWithinBounds, RATIOS };
