"use strict";
const fs = require("node:fs/promises"), path = require("node:path"), crypto = require("node:crypto");
const { execFileSync } = require("node:child_process");
const Probe = require("./officer-refusal-probe.cjs"), Fixtures = require("./officer-probe-scenarios.cjs");
const { rubrics, grade } = require("./officer-probe-rubrics.cjs");
const { requestLimiter } = require("./captain-transport.cjs");
const arms = {
  "luna-medium-current": { model: "luna", reasoningEffort: "medium", precompute: false },
  "luna-low-current": { model: "luna", reasoningEffort: "low", precompute: false },
  "luna-low-precomputed": { model: "luna", reasoningEffort: "low", precompute: true },
  "decision1-current": { model: "decision1", precompute: false },
  "decision1-precomputed": { model: "decision1", precompute: true },
};
const sha = value => crypto.createHash("sha256").update(value).digest("hex");
const percentile = (values, q) => values.length ? [...values].sort((a, b) => a - b)[Math.ceil(values.length * q) - 1] : null;
function tokens(usage, key) {
  if (!Array.isArray(usage) || !usage.length || usage.some(u => !Number.isFinite(u[key]))) return null;
  return usage.reduce((n, u) => n + u[key], 0);
}
function summarize(rows) {
  const groups = new Map();
  for (const row of rows) {
    const key = `${row.arm}/${row.scenario}`;
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(row);
  }
  return [...groups.values()].map(group => {
    const out = { arm: group[0].arm, scenario: group[0].scenario, n: group.length };
    for (const key of ["decision", "refusal", "invalid", "error"]) out[key] = group.filter(r => r.classification === key).length;
    for (const key of ["acceptable", "wrong", "ungraded", "no-decision"]) out[key] = group.filter(r => r.rubric.grade === key).length;
    out.captainReferrals = group.filter(r => r.referral).length;
    out.completedReferrals = group.filter(r => r.referral?.completed).length;
    out.acceptableRate = out.acceptable / out.n;
    out.elapsedMs = Object.fromEntries([["p50", .5], ["p95", .95], ["max", 1]].map(([k, q]) =>
      [k, percentile(group.map(r => r.elapsedMs).filter(Number.isFinite), q)]));
    out.elapsedMs.known = group.filter(r => Number.isFinite(r.elapsedMs)).length;
    for (const key of ["toolCalls", "reasoningTokens", "inputTokens", "outputTokens"]) {
      const values = group.map(r => r[key]).filter(Number.isFinite);
      out[key] = { known: values.length, mean: values.length ? values.reduce((n, v) => n + v, 0) / values.length : null,
        p50: percentile(values, .5), p95: percentile(values, .95), max: percentile(values, 1) };
    }
    return out;
  });
}
function grades(definition, result) {
  const routingRubric = grade(definition, result);
  const completedRoute = result.referral?.mode === "live-captain";
  const typedReview = result.decision?.kind === "escalate" && !result.decision.orders && !result.decision.actionId;
  const choices = typedReview ? { action: { choice: "escalate" } } : undefined;
  return completedRoute || typedReview ? {
    rubric: grade(definition, { ...result, choices }),
    ...(completedRoute ? { routingRubric } : {}),
    ...(typedReview ? { rubricInput: "typed-escalate" } : {}),
  } : { rubric: routingRubric };
}
async function run({ out, selectedArms = Object.keys(arms), repeats = 20, concurrency = 4,
  selected = Fixtures.scenarios(), completeWakes = false }) {
  if (!out || !selectedArms.length || selectedArms.some(arm => !arms[arm]) || !selected.length ||
      !Number.isSafeInteger(repeats) || repeats < 1 || repeats > 30 ||
      !Number.isSafeInteger(concurrency) || concurrency < 1 || concurrency > 4 || typeof completeWakes !== "boolean")
    throw Object.assign(new Error("Invalid finite probe options."), { code: "OFFICER_PROBE_OPTIONS" });
  out = path.resolve(out);
  await fs.mkdir(out, { recursive: true, mode: 0o700 });
  const sourceFiles = Object.fromEntries(await Promise.all(["officer-sdk.cjs", "skirmish-officers.cjs", "officer-policy.cjs",
    "officer-refusal-probe.cjs", "officer-effort-probe.cjs", "officer-probe-scenarios.cjs", "officer-probe-rubrics.cjs",
    "play-state.js", "play-commands.js", "captain-model.js", "captain-safety.js", "captain-reflexes.js",
    "captain-orders.js", "officer-decision-aid.cjs", "system-model.js",
    ".github/agents/cbeams-captain.md"].map(async file =>
    [file, sha(await fs.readFile(path.join(__dirname, file)))])));
  const identity = { source: execFileSync("git", ["rev-parse", "HEAD"], { cwd: __dirname, encoding: "utf8" }).trim(),
    sourceFiles, rubricSha256: sourceFiles["officer-probe-rubrics.cjs"], rubrics, selectedArms, repeats, concurrency, completeWakes,
    grading: "Locked rubric. Typed non-mutating escalation maps to its existing escalate choice; completed referrals grade actual captain outcome separately from routing.",
    startedAt: new Date().toISOString(), materialQualityThreshold: "More than 5 percentage points aggregate loss, or more than 10 points in any scenario, is material. Ungraded is not acceptable. Synthetic rubric quality is not tactical-outcome proof." };
  await fs.writeFile(path.join(out, "identity.json"), JSON.stringify(identity, null, 2) + "\n", { flag: "wx", mode: 0o600 });
  const file = path.join(out, "results.jsonl");
  await fs.writeFile(file, "", { flag: "wx", mode: 0o600 });
  const limiter = requestLimiter({ requestsPerMinute: 60 }), rows = [];
  // Interleave arms by scenario/repetition; identical fixtures, fresh production conversations.
  const jobs = selected.flatMap(scenario => Array.from({ length: repeats }, (_, repetition) =>
    selectedArms.filter(arm => arms[arm].model !== "decision1" || !["compile", "default"].includes(scenario.kind))
      .map(arm => ({ arm, scenario, repetition }))).flat());
  let cursor = 0, persistence = Promise.resolve();
  await Promise.all(Array.from({ length: concurrency }, async () => {
    for (;;) {
      const job = jobs[cursor++];
      if (!job) return;
      const config = arms[job.arm];
      let result;
      try { result = await Probe.attempt(job.scenario, config.model, { ...config, live: true, limiter, completeWakes }); }
      catch (error) { result = { outcome: Probe.classify({ model: config.model, error }), providerCalls: null }; }
      const row = { arm: job.arm, scenario: job.scenario.id, repetition: job.repetition, ...result.outcome,
        elapsedMs: result.elapsedMs ?? null, providerCalls: result.providerCalls, toolCalls: result.toolCalls ?? null,
        reasoningEffort: result.reasoningEffort ?? null, ...grades(job.scenario, result),
        ...(result.referral ? { referral: result.referral, routingOutcome: result.routingOutcome } : {}),
        ...(completeWakes && config.model === "decision1" ? { choiceProviderCalls: result.choiceProviderCalls ?? null,
          captainProviderCalls: result.captainProviderCalls ?? null, choiceUsage: result.choiceUsage ?? null } : {}),
        decision: result.decision ?? null, choices: result.choices ?? null, usage: result.usage ?? null,
        ...Object.fromEntries(["reasoningTokens", "inputTokens", "outputTokens"].map(key => [key, tokens(result.usage, key)])),
        toolOutcomes: result.toolOutcomes ?? null, timing: result.timing ?? null };
      rows.push(row);
      persistence = persistence.then(() => fs.appendFile(file, JSON.stringify(row) + "\n"));
      await persistence;
      if (rows.length % 20 === 0 || row.classification !== "decision")
        console.log(JSON.stringify({ done: rows.length, total: jobs.length, last: [row.arm, row.scenario, row.classification, row.rubric.grade] }));
    }
  }));
  const summary = { ...identity, endedAt: new Date().toISOString(), invocations: rows.length,
    providerCalls: rows.reduce((n, r) => n + (r.providerCalls || 0), 0), scenarios: summarize(rows) };
  await fs.writeFile(path.join(out, "summary.json"), JSON.stringify(summary, null, 2) + "\n", { mode: 0o600 });
  console.log(JSON.stringify({ invocations: summary.invocations, providerCalls: summary.providerCalls }));
  return summary;
}
async function capture({ out, selectedArms = Object.keys(arms), selected = Fixtures.scenarios() }) {
  for (const arm of selectedArms) await Probe.dryRun({ out: path.join(out, "prompts", arm), selected,
    ...arms[arm], models: [arms[arm].model] });
  const audit = [];
  for (const definition of selected) {
    const f = await Fixtures.fixture(definition), actions = require("./officer-policy.cjs").catalogue(f.packet);
    audit.push({ id: definition.id, rubric: rubrics[definition.id],
      oldFlow: "Briefing already supplies own state, directive, hardware and public geometry; models must derive relative motion, compare fire gates/mission tradeoffs and hand-stage chosen patches.",
      newFlow: "Shared receiver-local geometry, shields, fire reasons and ranked bound responses; submit_decision optionId performs full validation in one call. Prose chooseWhen remains judgment, not a proven predicate.",
      aid: require("./officer-decision-aid.cjs").build(f.packet, actions),
      packet: f.packet });
  }
  await fs.writeFile(path.join(out, "audit.json"), JSON.stringify(audit, null, 2) + "\n", { mode: 0o600 });
  return audit;
}
if (require.main === module) {
  const args = process.argv.slice(2), options = {};
  let live = false;
  for (let i = 0; i < args.length; i++) {
    const key = args[i];
    if (key === "--live") { live = true; continue; }
    if (key === "--complete-wakes") { options.completeWakes = true; continue; }
    const value = args[++i];
    if (key === "--out") options.out = value;
    else if (key === "--arms") options.selectedArms = value.split(",");
    else if (key === "--repeats") options.repeats = Number(value);
    else if (key === "--concurrency") options.concurrency = Number(value);
    else if (key === "--scenario") options.selected = Fixtures.scenarios().filter(s => value.split(",").includes(s.id));
    else throw new Error("Use --out DIR [--arms IDS] [--repeats N] [--concurrency N] [--scenario IDS] [--complete-wakes].");
  }
  if (!options.out || !Number.isSafeInteger(options.repeats ?? 20) || (options.repeats ?? 20) < 1 || (options.repeats ?? 20) > 30 ||
      !Number.isSafeInteger(options.concurrency ?? 4) || (options.concurrency ?? 4) < 1 || (options.concurrency ?? 4) > 4 ||
      options.selectedArms?.some(arm => !arms[arm]) || options.selectedArms?.length === 0 || options.selected?.length === 0)
    throw new Error("Invalid finite probe options.");
  (live ? run : capture)(options).catch(error => { console.error(error.code || error.name); process.exitCode = 1; });
}
module.exports = { arms, grade, grades, tokens, summarize, run, capture };
