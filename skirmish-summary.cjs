"use strict";
const fs = require("node:fs/promises"), path = require("node:path"), crypto = require("node:crypto");
const { atomicJSON, readJSON } = require("./durable-store.cjs");
const { ordinaryKey } = require("./replay-cache.cjs");
const { hitDefinition } = require("./replay-combat.cjs");
async function summarize(dir) {
  dir = path.resolve(dir);
  const run = await readJSON(path.join(dir, "run.json"));
  const unavailable = reason => ({ source: "live-native-events-v1", complete: false, verified: false, reason,
    native: Object.fromEntries(["a", "b"].map(side => [side, { shots: null, hits: null, firstFireSeconds: null }])),
    nativeChunks: null, chronology: null, hitDefinition });
  let recorded = unavailable("LIVE_COMBAT_SUMMARY_UNAVAILABLE"), receipts = {};
  const bytes = await fs.readFile(run.archive), head = JSON.parse(bytes);
  if (head.id !== run.matchId || head.buildId !== run.buildId)
    throw new Error("Run and archive identities differ.");
  const revision = require("./boundary-store.cjs").isBoundarySchema(head.schemaVersion) && head.boundary?.latest ?
    `${head.id}:${head.boundary.latest.revision}` : null;
  const stateHash = revision ?? head.stateHash;
  const key = ordinaryKey(revision ?? crypto.createHash("sha256").update(bytes).digest("hex"), head.buildId, stateHash);
  const capture = await readJSON(path.join(run.logDir, "replays", run.matchId, key, "combat-summary.json"), true);
  if (capture?.version === 1 && capture.complete && capture.cacheKey === key &&
      capture.matchId === run.matchId && capture.buildId === head.buildId && capture.stateHash === stateHash &&
      !head.resolutionPending) {
    recorded = capture;
    const saved = await require("./match-storage.cjs").readMatch(run.archive);
    const times = new Map(capture.chronology.map(c => [c.startTurn, c.start]));
    receipts = Object.fromEntries(["a", "b"].map(side => [side,
      saved.history.filter(h => h.side === side && ["deployment", "orders"].includes(h.phase)).map(h => ({
        action: h.phase === "deployment" ? "deploy" : "orders", turn: h.turn ?? 0,
        time: h.phase === "deployment" ? 0 : times.get(h.turn) ?? capture.time,
        shipIds: (h.command?.groups || []).filter(g => Object.keys(g).some(k => k !== "shipIds")).flatMap(g => g.shipIds),
      }))]));
  }
  const summary = await require("./combat-ux.cjs").matchSummary(run.controllerDir, { receipts });
  summary.nativeRecorded = recorded;
  await atomicJSON(path.join(dir, "combat-ux-summary.json"), summary);
  await atomicJSON(path.join(dir, "summary-status.json"), { phase: recorded.complete ? "ready" : "unavailable",
    at: Date.now(), matchId: run.matchId, ...(recorded.reason ? { code: recorded.reason } : {}) });
  return summary;
}
module.exports = { summarize };
