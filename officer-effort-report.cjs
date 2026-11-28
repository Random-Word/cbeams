"use strict";
const fs = require("node:fs/promises"), path = require("node:path");
const { summarize, arms } = require("./officer-effort-probe.cjs");
const noChoice = new Set(["planning-strike-compile", "default-captain-under-fire"]);
function comparison(rows, baseline, candidate) {
  const grouped = summarize(rows), before = grouped.filter(r => r.arm === baseline), after = grouped.filter(r => r.arm === candidate);
  const rate = list => list.reduce((n, r) => n + r.acceptable, 0) / list.reduce((n, r) => n + r.n, 0);
  const aggregateLoss = rate(before) - rate(after);
  const scenarios = before.map(b => {
    const c = after.find(r => r.scenario === b.scenario);
    if (!c) throw new Error("Missing comparison scenario.");
    return { scenario: b.scenario, before: b.acceptableRate, after: c.acceptableRate, loss: b.acceptableRate - c.acceptableRate };
  });
  return { baseline, candidate, aggregateLoss, scenarios,
    materialLoss: aggregateLoss > .05 + 1e-10 || scenarios.some(s => s.loss > .10 + 1e-10) };
}
function aggregate(rows) {
  return summarize(rows.map(r => ({ ...r, scenario: "ALL" }))).map(r => ({
    ...r, providerCalls: rows.filter(x => x.arm === r.arm).reduce((n, x) => n + (x.providerCalls || 0), 0),
    routineTools: (() => {
      const routine = rows.filter(x => x.arm === r.arm && x.scenario !== "planning-strike-compile" && x.classification === "decision");
      const known = routine.filter(x => Number.isFinite(x.toolCalls));
      return { successfulRoutineDecisions: routine.length, known: known.length,
        atMostTwo: known.filter(x => x.toolCalls <= 2).length };
    })(),
  }));
}
function validate(batches) {
  const rows = [], seen = new Set(), rubric = batches[0]?.identity.rubricSha256;
  for (const batch of batches) {
    if (batch.identity.rubricSha256 !== rubric || batch.identity.repeats !== 20)
      throw new Error("Rubric identities or repetition counts differ.");
    for (const row of batch.rows) {
      const key = JSON.stringify([row.arm, row.scenario, row.repetition]);
      if (seen.has(key) || !arms[row.arm] || !Object.hasOwn(batch.identity.rubrics, row.scenario) ||
          !Number.isSafeInteger(row.repetition) || row.repetition < 0 || row.repetition >= 20)
        throw new Error("Duplicate or unknown comparison trial.");
      const requested = arms[row.arm].reasoningEffort;
      if (requested && row.classification === "decision" &&
          (row.reasoningEffort?.requested !== requested || row.reasoningEffort?.effective !== requested))
        throw new Error("A decision lacks its exact requested/effective effort proof.");
      seen.add(key); rows.push(row);
    }
  }
  const scenarios = Object.keys(batches[0].identity.rubrics);
  for (const arm of Object.keys(arms)) for (const scenario of scenarios) {
    const expected = arms[arm].model === "decision1" && noChoice.has(scenario) ? 0 : 20;
    if (rows.filter(r => r.arm === arm && r.scenario === scenario).length !== expected)
      throw new Error("Comparison coverage is incomplete.");
  }
  return rows;
}
const escape = value => String(value).replace(/[&<>"']/g, c =>
  ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const seconds = value => Number.isFinite(value) ? (value / 1000).toFixed(2) : "unknown";
const number = value => Number.isFinite(value) ? value.toFixed(1) : "unknown";
function table(rows) {
  return `<table><thead><tr>${["Arm", "Scenario", "D/R/I/E", "Acceptable / wrong / ungraded", "Acceptable %",
    "Latency p50/p95/max (s)", "Tools mean (known)", "Reasoning tokens mean (known)", "Input tokens mean (known)",
    "Output tokens mean (known)"].map(h => `<th>${h}</th>`).join("")}</tr></thead><tbody>${rows.map(r =>
    `<tr><td>${escape(r.arm)}</td><td>${escape(r.scenario)}</td><td>${[r.decision, r.refusal, r.invalid, r.error].join("/")}</td>
<td>${[r.acceptable, r.wrong, r.ungraded].join(" / ")}</td><td>${(100 * r.acceptableRate).toFixed(1)}</td>
<td>${["p50", "p95", "max"].map(k => seconds(r.elapsedMs[k])).join(" / ")}</td>${["toolCalls", "reasoningTokens", "inputTokens", "outputTokens"].map(k =>
      `<td>${number(r[k].mean)} (${r[k].known}/${r.n})</td>`).join("")}</tr>`).join("")}</tbody></table>`;
}
function html(summary) {
  return `<!doctype html><html lang="en"><meta charset="utf-8"><title>Officer effort comparison</title>
<style>body{font:15px system-ui,sans-serif;margin:32px;color:#17212b;background:#fafbfc}h1{font-size:26px}
table{border-collapse:collapse;font-size:12px;margin:20px 0;width:100%}th,td{text-align:left;padding:7px;border-bottom:1px solid #ccd5dc}
th{background:#e8eef3;position:sticky;top:0}p{max-width:1100px;line-height:1.55}.scroll{overflow:auto}code{font-size:12px}
details{margin:18px 0}pre{white-space:pre-wrap;overflow-wrap:anywhere}tr:nth-child(even){background:#f0f4f7}</style>
<h1>Officer effort comparison</h1><p>${escape(summary.recommendation || "Recommendation pending source review.")}</p>
<p>We ran ${summary.invocations} comparison invocations and ${summary.preflightInvocations} separate preflight invocations.
We observed ${summary.providerCallsIncludingPreflight} Azure choice requests/native SDK generation turns
(${summary.providerCallCoverage.known}/${summary.providerCallCoverage.total} invocations with a known counter).
We kept failures and did not retry failed trials. We launched no full games.</p>
<h2>Aggregate</h2><div class="scroll">${table(summary.totals)}</div>
<h2>Predeclared quality gates</h2><p>We predeclared a material loss above five percentage points in aggregate or above ten in any scenario.</p>
<table><thead><tr><th>Candidate / baseline</th><th>Aggregate loss (points)</th><th>Material loss?</th><th>Scenarios above ten-point loss</th></tr></thead>
<tbody>${summary.quality.map(q => `<tr><td>${escape(q.candidate)} / ${escape(q.baseline)}</td><td>${(q.aggregateLoss * 100).toFixed(1)}</td>
<td>${q.materialLoss ? "YES" : "no"}</td><td>${q.scenarios.filter(s => s.loss > .10 + 1e-10).map(s =>
    `${escape(s.scenario)}: ${(s.loss * 100).toFixed(1)}`).join(", ") || "none"}</td></tr>`).join("")}</tbody></table>
<h2>Per scenario</h2><div class="scroll">${table(summary.scenarios)}</div>
<h2>Scope and measurement</h2><p>We compared 20 trials in each of 91 applicable cells across 19 deterministic receiver-local fixtures.
Decision-1 has no planning-compiler/default-captain call, so four cells are inapplicable.
We fixed the rubric before the first live output. We count ungraded outputs as unaccepted, not as clearly wrong.
We use nearest-rank percentiles and include timed failures in latency. We show known usage coverage; unknown is not zero.
Decision-1 has no tool interface and did not report token usage. SDK tool counts include failed callbacks.
We count observed generation turns and Azure requests, not provider-internal reasoning rounds or billed requests.</p>
<p>The scorer assigns one action label. With physical orders, it ignores escalation language in the reason.
A combined hold-fire/reporting decision can therefore fail the escalation rubric even after the captain attempts to report.
Bound response submission also produces canonical patches more often than free-form submission, reducing ungraded labels.
Treat these counts as frozen format-sensitive grades, not a direct measure of superior tactics.
The aid reads receiver packets and authorized actions, not the rubric; its response IDs come from commander-authored options.
We refined generic emission ranking after inspecting current-input cold-coast failures, so this matrix is a tuning set, not a blind holdout.</p>
<p>We interleaved medium/current, low/current and Decision-1/current. We ran precomputed inputs later at the same concurrency.
Provider and host changes can affect old/new latency. We used fresh captain conversations; long receiver history does not test a persistent commander conversation.
The rubric measures synthetic mission preservation, not combat optimality. It permits several responses, including conditional shielding.
The shield fixture publishes a full 260 bank; its attempted low-charge field does not affect published state.
The interposer fixture reports eligible tracks, not a blocked firing solution. The packet does not expose the actual arming latch.
We kept complete evidence behind the production inspection tools.</p>
<h2>Routine tool goal</h2><pre>${escape(JSON.stringify(summary.totals.map(r => ({ arm: r.arm, ...r.routineTools })), null, 2))}</pre>
<h2>Assigned strike-flight patches</h2><p>We count explicit flight patches in the three already-assigned strike/interception fixtures.
This count includes attempts to restate a strike, not just evasion. We do not treat a systems-only novelty as a flight replacement.
The frozen option-label grader leaves some sensor-cuing and shield-parameter changes ungraded; its acceptable rate does not measure all sound tactics.</p>
<pre>${escape(JSON.stringify(summary.strikeFlightPatches, null, 2))}</pre>
<details><summary>Locked facts and rubric</summary><pre>${escape(JSON.stringify(summary.rubrics, null, 2))}</pre></details>
<details><summary>Quality comparison details</summary><pre>${escape(JSON.stringify(summary.quality, null, 2))}</pre></details>
<details><summary>Source identities and artifact paths</summary><pre>${escape(JSON.stringify(summary.identities, null, 2))}</pre></details>
<details><summary>Validation and production selection</summary><pre>${escape(JSON.stringify(summary.validation ?? {}, null, 2))}</pre></details>
<p>Tip: <code>${escape(summary.tip || "pending")}</code>. Raw rows, prompt bundles and validation proofs remain in this report's local directory.</p>
</html>`;
}
async function report({ root, recommendation, tip, validation }) {
  const batches = await Promise.all(["current", "precomputed"].map(async name => {
    const directory = path.join(root, name);
    return { directory, identity: JSON.parse(await fs.readFile(path.join(directory, "identity.json"))),
      rows: (await fs.readFile(path.join(directory, "results.jsonl"), "utf8")).trim().split("\n").filter(Boolean).map(JSON.parse) };
  }));
  const rows = validate(batches);
  const preflight = (await fs.readFile(path.join(root, "preflight/results.jsonl"), "utf8")).trim().split("\n").filter(Boolean).map(JSON.parse);
  const quality = [
    comparison(rows, "luna-medium-current", "luna-low-current"),
    comparison(rows, "luna-medium-current", "luna-low-precomputed"),
    comparison(rows, "decision1-current", "decision1-precomputed"),
  ];
  recommendation ??= `Frozen single-label gates: ${quality.map(q =>
    `${q.candidate}: ${q.materialLoss ? "FAIL" : "PASS"}`).join("; ")}. Audit individual failures and format-sensitive grading before choosing separate production input policies for the two models. These scores do not certify combat optimality.`;
  const summary = { tip, recommendation, validation, invocations: rows.length, preflightInvocations: preflight.length,
    providerCalls: rows.reduce((n, r) => n + (r.providerCalls || 0), 0),
    providerCallsIncludingPreflight: [...rows, ...preflight].reduce((n, r) => n + (r.providerCalls || 0), 0),
    providerCallCoverage: { known: [...rows, ...preflight].filter(r => Number.isFinite(r.providerCalls)).length,
      total: rows.length + preflight.length },
    totals: aggregate(rows), scenarios: summarize(rows), rubrics: batches[0].identity.rubrics,
    strikeFlightPatches: Object.keys(arms).map(arm => {
      const selected = rows.filter(r => r.arm === arm && ["strike-terminal", "strike-immediate", "missile-interceptor"].includes(r.scenario));
      const decisions = selected.filter(r => r.classification === "decision");
      return { arm, trials: selected.length, decisions: decisions.length,
        explicitFlightPatch: decisions.filter(r => r.decision?.orders?.flight).length,
        ungradedSystemsOnly: decisions.filter(r => r.rubric.grade === "ungraded" &&
          r.decision?.orders?.systems && !r.decision.orders.flight).length };
    }),
    identities: batches.map(b => ({ directory: b.directory, ...b.identity })),
    quality };
  await fs.writeFile(path.join(root, "comparison.json"), JSON.stringify(summary, null, 2) + "\n", { mode: 0o600 });
  await fs.writeFile(path.join(root, "report.html"), html(summary), { mode: 0o600 });
  return summary;
}
if (require.main === module) report({ root: process.argv[2], tip: process.argv[3] }).catch(error => {
  console.error(error.message); process.exitCode = 1;
});
module.exports = { comparison, aggregate, validate, html, report };
