"use strict";

const fs = require("node:fs");
const path = require("node:path");
const crypto = require("node:crypto");
const { performance } = require("node:perf_hooks");
const Model = require("../combat-model.js");
const Fair = require("../fair-combat.js");
const Plans = require("../fair-plans.js");

const cases = [
  ["mobile-half", "fair-mobile-pair", "fair-plain", 0.5],
  ["mobile-parity", "fair-mobile-pair", "fair-plain", 1],
  ["mobile-double", "fair-mobile-pair", "fair-plain", 2],
  ["mobile-fourfold", "fair-mobile-pair", "fair-plain", 4],
  ["picket-axis", "fair-axis-picket", "fair-plain", 1],
  ["picket-flank", "fair-axis-picket", "fair-plain", 1, 0.65],
  ["interceptor", "fair-seeker-escort", "fair-plain", 1],
  ["deception-defense", "fair-heavy-deception", "fair-plain", 1],
  ["shield-attack", "fair-mobile-pair", "fair-shield", 0.5],
  ["displacement-attack", "fair-mobile-pair", "fair-displace", 0.5],
  ["laser-attack", "fair-mobile-pair", "fair-flank-laser", 1],
  ["shield-fourfold", "fair-mobile-pair", "fair-shield", 4],
  ["interceptor-shield-fourfold", "fair-seeker-escort", "fair-shield", 4],
];

function sourceHashes() {
  return Object.fromEntries(["combat-model.js", "fair-combat.js", "fair-plans.js"].map(name => [
    name, crypto.createHash("sha256").update(fs.readFileSync(path.join(__dirname, "..", name))).digest("hex"),
  ]));
}

function selectPlans(row) {
  const [, defenseId, attackId, , angle] = row;
  const defense = Plans.DEFENSE_PLANS.find(plan => plan.id === defenseId);
  let attack = Plans.ATTACK_PLANS.find(plan => plan.id === attackId);
  if (!defense || !attack) throw new Error(`Missing catalog plan for ${row[0]}.`);
  if (angle !== undefined) {
    attack = {
      ...attack,
      id: `${attack.id}-flank-control`,
      description: "Same paid-seeker hardware and doctrine; only public-prior approach angle changes.",
      vehicles: attack.vehicles.map(vehicle => ({ ...vehicle, approachAngle: angle })),
      budgetPlans: Object.fromEntries(Object.entries(attack.budgetPlans).map(([points, plan]) => [points, {
        ...plan, vehicles: plan.vehicles.map(vehicle => ({ ...vehicle, approachAngle: angle + (vehicle.approachAngle || 0) })),
      }])),
    };
  }
  return { defense, attack };
}

function summarize(config, result, elapsedMs) {
  const summary = result.summary;
  const lastFrame = result.frames.at(-1);
  const objectives = lastFrame.bodies.filter(body => body.objective);
  if (!objectives.length) throw new Error("Fair scenario has no objective in its final frame.");
  const objectiveIds = new Set(objectives.map(body => body.id));
  const objectiveDamage = result.events.filter(event => event.type === "damage" && objectiveIds.has(event.bodyId))
    .reduce((sum, event) => sum + event.energy, 0);
  return {
    outcome: summary.outcome,
    objectiveAlive: objectives.every(body => body.alive),
    objectiveCount: objectives.length,
    objectiveSurvivors: objectives.filter(body => body.alive).length,
    objectiveDamage,
    fleetLosses: summary.fleetLosses,
    objectiveImpacts: summary.objectiveImpacts,
    objectiveBlastHits: summary.objectiveBlastHits,
    proximityDetonations: summary.proximityDetonations,
    blasts: result.events.filter(event => event.type === "blast").map(event => ({ time: event.time, ...event.detail })),
    interceptions: summary.interceptions,
    navigationMissesWithinHorizon: summary.navigationMisses,
    teamMetrics: summary.teamMetrics,
    bodyOutcomes: summary.bodyOutcomes,
    payloadOutcomes: summary.payloadOutcomes,
    launches: result.events.filter(event => event.type === "payload-launched").map(event => ({
      time: event.time, ...event.detail,
    })),
    inhibitedShots: result.events.filter(event => event.type === "fire-inhibited").length,
    firstDetectByNode: summary.nodeEpochs,
    points: config.resourceLedger,
    elapsedMs,
  };
}

function runCase(row, seed = 19, duration = 120, onRecord = () => {}) {
  const { defense, attack } = selectPlans(row);
  const runs = [];
  for (const noDefense of [false, true]) {
    const config = Model.createFairScenario(defense, attack, { seed, duration, budgetRatio: row[3], noDefense });
    const before = performance.now();
    const result = Model.runScenario(config, { guidanceController: Fair.commandFor });
    const run = {
      caseId: row[0], defenseId: defense.id, attackId: attack.id,
      seed, duration, budgetRatio: row[3], control: noDefense,
      controlDefinition: config.fairStudy.noDefenseControl,
      ...summarize(config, result, performance.now() - before),
    };
    runs.push(run);
    onRecord(run);
  }
  return runs;
}

function main(argv) {
  let selected = ["mobile-parity", "picket-axis", "interceptor", "laser-attack"];
  let artifact, seed = 19, duration = 120;
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === "--cases" && argv[i + 1]) selected = argv[++i].split(",");
    else if (argv[i] === "--all") selected = cases.map(row => row[0]);
    else if (argv[i] === "--artifact" && argv[i + 1]) artifact = path.resolve(argv[++i]);
    else if (argv[i] === "--seed" && argv[i + 1]) seed = Number(argv[++i]);
    else if (argv[i] === "--duration" && argv[i + 1]) duration = Number(argv[++i]);
    else throw new Error(`Unknown or incomplete option: ${argv[i]}`);
  }
  if (!artifact) throw new Error("--artifact requires a new output path for incremental results.");
  if (!Number.isSafeInteger(seed) || !Number.isFinite(duration) || duration <= 0 || duration > 300) {
    throw new Error("Invalid seed or duration.");
  }
  if (!selected.length || new Set(selected).size !== selected.length ||
      selected.some(id => !cases.some(row => row[0] === id))) throw new Error("Unknown or duplicate case ID.");
  if (fs.existsSync(artifact)) throw new Error(`Artifact already exists: ${artifact}`);
  const hashes = sourceHashes(), journal = `${artifact}.jsonl`;
  const header = {
    type: "start", generatedAt: new Date().toISOString(), sourceHashes: hashes, selected, seed, duration,
    limitations: [
      "One seed is a diagnostic, not a win-rate estimate.",
      "Controls keep sensing, guidance, shields and deception; disable only friendly weapons.",
      "Navigation misses are failures to impact within the finite horizon, not permanent misses.",
      "Do not credit every objective survival to interception; compare actual control outcomes.",
    ],
  };
  fs.writeFileSync(journal, `${JSON.stringify(header)}\n`, { flag: "wx" });
  const runs = [];
  for (const id of selected) {
    if (JSON.stringify(sourceHashes()) !== JSON.stringify(hashes)) throw new Error("Sources changed during experiment; journal is partial.");
    runCase(cases.find(row => row[0] === id), seed, duration, run => {
      runs.push(run);
      fs.appendFileSync(journal, `${JSON.stringify({ type: "run", ...run })}\n`);
      console.log(`${run.caseId} ${run.control ? "weapons-off control" : "defended"}: objective ${run.objectiveAlive ? "survived" : "lost"}, ${run.interceptions} intercepted, ${run.navigationMissesWithinHorizon} horizon misses, ${Math.round(run.elapsedMs)} ms`);
    });
  }
  if (JSON.stringify(sourceHashes()) !== JSON.stringify(hashes)) throw new Error("Sources changed during experiment; journal is partial.");
  fs.writeFileSync(artifact, `${JSON.stringify({ ...header, type: "complete", runs }, null, 2)}\n`, { flag: "wx" });
  console.log(`Saved ${runs.length} runs to ${artifact}`);
}

if (require.main === module) {
  try { main(process.argv.slice(2)); }
  catch (error) { console.error(error.stack || error.message); process.exitCode = 1; }
}

module.exports = { cases, selectPlans, summarize, runCase };
