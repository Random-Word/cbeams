"use strict";
const fs = require("node:fs/promises"), path = require("node:path");
async function append(dir, row) {
  await fs.appendFile(path.join(dir, "combat-ux.jsonl"), JSON.stringify({ version: 1, ...row }) + "\n", { mode: 0o600 });
}
function boundary(observation) {
  return { type: "boundary", turn: observation.turn, time: observation.time, phase: observation.phase,
    contactCount: observation.contacts.length,
    own: observation.own.map(s => ({ id: s.id, alive: s.alive, x: s.x, y: s.y, layer: s.layer,
      flight: s.flight?.mode, flightStatus: s.flightProgress?.status,
      watch: !!s.captain?.program?.watch })),
    report: observation.turnReport ?? null,
    events: observation.events?.filter(e => ["combat-fire", "combat-damage"].includes(e.type))
      .map(e => ({ type: e.type, time: e.at ?? e.time, shipId: e.shipId })) ?? [] };
}
function codes(result) {
  return [...new Set([result?.code, result?.serverError?.code, ...(result?.issues || []).map(i => i.code)].filter(Boolean))];
}
function summarize(rows, { receipts = [] } = {}) {
  const boundaries = [...new Map(rows.filter(r => r.type === "boundary").map(r => [r.turn, r])).values()].sort((a, b) => a.turn - b.turn);
  const tools = rows.filter(r => r.type === "tool"), submissions = rows.filter(r => r.type === "submission");
  const attempts = rows.filter(r => r.type === "submission-attempt");
  const accepted = [...new Map([...submissions.filter(r => r.accepted), ...receipts]
    .map(r => [`${r.action}:${r.turn}`, r])).values()], contact = boundaries.find(r => r.contactCount > 0);
  const engagement = boundaries.filter(r => r.mode === "tactical" && r.phase === "planning");
  const modeKnown = boundaries.length > 0 && boundaries.every(r => ["strategic", "tactical"].includes(r.mode));
  const reportRows = [...new Map(boundaries.filter(r => r.report).map(r => [r.report.endTime, r.report])).values()];
  const count = type => reportRows.reduce((n, r) => n + (r.counts?.[type] || 0), 0);
  const firstFire = rows.filter(r => r.type === "boundary").flatMap(r => r.events || [])
    .filter(e => e.type === "combat-fire").reduce((n, e) => Math.min(n, e.time), Infinity);
  const rejected = rows.filter(r => r.type === "submission" && !r.accepted || r.type === "tool" && !r.ok &&
    !(r.name === "draft_edit" && !r.codes?.length));
  const rejectionCodes = {};
  for (const r of rejected) for (const code of r.codes || []) rejectionCodes[code] = (rejectionCodes[code] || 0) + 1;
  const submissionRejectionCodes = {}, toolRejectionCodes = {};
  for (const r of rejected) for (const code of r.codes || []) {
    const target = r.type === "submission" ? submissionRejectionCodes : toolRejectionCodes;
    target[code] = (target[code] || 0) + 1;
  }
  const decisions = [...new Set(accepted.filter(r => r.action === "orders").map(r => r.turn))].sort((a, b) => a - b);
  const calls = decisions.map(turn => ({ turn, calls: tools.filter(r => r.turn === turn && r.phase !== "deployment").length }));
  const tacticalCalls = calls.filter(r => engagement.some(b => b.turn === r.turn));
  const spread = contact ? Math.max(0, ...contact.own.filter(s => s.alive).flatMap(a =>
    contact.own.filter(b => b.alive && b.layer === a.layer).map(b => Math.hypot(a.x - b.x, a.y - b.y)))) : null;
  const reordered = new Set(accepted.filter(r => contact && r.time >= contact.time).flatMap(r => r.shipIds || []));
  const postContactHulls = contact ? [...new Set(boundaries.filter(r => r.time >= contact.time)
    .flatMap(r => r.own.filter(s => s.alive).map(s => s.id)))] : null;
  return { scope: "operator-only; accepted-boundary samples, not continuous truth",
    decisions: decisions.length, tacticalDecisions: modeKnown ? decisions.filter(turn => engagement.some(r => r.turn === turn)).length : null,
    commandSubmissions: attempts.length || Math.max(submissions.length, accepted.length +
      submissions.filter(r => !r.accepted).length), acceptedSubmissions: accepted.length,
    submissionAttemptsComplete: attempts.length > 0,
    unknownSubmissionOutcomes: attempts.filter(a => !submissions.some(s => s.requestId === a.requestId) &&
      !receipts.some(r => r.action === a.action && r.turn === a.turn)).length,
    rejectedSubmissions: submissions.filter(r => !r.accepted).length, rejectionCodes, submissionRejectionCodes, toolRejectionCodes,
    toolCallsPerDecision: calls, meanToolCallsPerDecision: calls.length ? calls.reduce((n, r) => n + r.calls, 0) / calls.length : null,
    meanTacticalToolCallsPerDecision: modeKnown && tacticalCalls.length ?
      tacticalCalls.reduce((n, r) => n + r.calls, 0) / tacticalCalls.length : null,
    firstContactSeconds: contact?.time ?? null, firstFireSeconds: Number.isFinite(firstFire) ? firstFire : null,
    shots: count("combat-fire"), damagingImpactReceiptsReceived: count("combat-damage"),
    hullsNeverReorderedAfterContact: postContactHulls?.filter(id => !reordered.has(id)) ?? null,
    idleCoastingHullBoundarySamples: modeKnown ? engagement.reduce((n, r) => n +
      r.own.filter(s => s.alive && (s.flight === "coast" || s.flightStatus === "failed" ||
        s.flightStatus === "complete" && ["burn", "sequence", "waypoint", "intercept", "evasive"].includes(s.flight))).length, 0) : null,
    engagementHullBoundarySamples: modeKnown ? engagement.reduce((n, r) => n + r.own.filter(s => s.alive).length, 0) : null,
    formationDiameterKmAtFirstContact: spread,
    watchInstalledHullIds: [...new Set(boundaries.flatMap(r => r.own.filter(s => s.watch).map(s => s.id)))],
    engagementSamples: modeKnown ? engagement.length : null,
    acceptanceScope: receipts.length ? "Verified accepted archive, including receipt-reconciled transport outcomes." :
      "Observed successful transport responses; unknown outcomes are not assumed accepted.",
    limitations: ["First contact is first published delivered contact; formation is same-layer maximum pair separation at that boundary.",
      "New private observations omit integration mode; mode-scoped metrics are unavailable, not zero. Older retained mode-tagged journals keep their original scope.",
      "Idle/coasting is sampled at accepted tactical boundaries, not integrated idle duration.",
      "Damage receipts are received damaging impacts, not guaranteed unique shots or damage modules; no hit probability inferred.",
      "Tool calls are grouped by addressed turn, including rejected calls and reconnects. Phase-tagged deployment calls are excluded; older turn-0 journals can mix assembly and planning.",
      "Without submission-attempt rows, submissions are a known minimum; unrecorded or repeated transport attempts cannot be counted."] };
}
async function read(dir) {
  let text;
  try { text = await fs.readFile(path.join(dir, "combat-ux.jsonl"), "utf8"); }
  catch (error) { if (error.code === "ENOENT") return []; throw error; }
  return text.trim() ? text.trim().split("\n").map(line => JSON.parse(line)) : [];
}
async function matchSummary(dir, { receipts = {} } = {}) {
  const perSide = Object.fromEntries(await Promise.all(["a", "b"].map(async side =>
    [side, summarize(await read(path.join(dir, side)), { receipts: receipts[side] })])));
  return { version: 1, operatorOnly: true, sides: perSide,
    opposingDamageReceiptsReceived: { a: perSide.b.damagingImpactReceiptsReceived, b: perSide.a.damagingImpactReceiptsReceived },
    damageReceiptScope: "May include friendly or environmental damage. Unique opposing damaging-pulse hits require native event capture, not these receipts." };
}
module.exports = { append, boundary, codes, summarize, read, matchSummary };
