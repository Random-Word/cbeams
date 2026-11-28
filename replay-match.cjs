"use strict";
const fs = require("node:fs/promises");
const path = require("node:path");
const { digest } = require("./game-server.cjs");
const { cloneJSON } = require("./json-snapshot.js");

async function replayMatch(filename) {
  const saved = await require("./match-storage.cjs").readMatch(filename);
  if (![1, 2, 3, 4, 5].includes(saved.schemaVersion) || !/^[a-f0-9]{64}$/.test(saved.buildId)) throw new Error("Unsupported match log.");
  const buildDir = path.resolve(path.dirname(filename), "..", "builds", saved.buildId);
  const manifest = JSON.parse(await fs.readFile(path.join(buildDir, "manifest.json"), "utf8"));
  if (manifest.id !== saved.buildId || !Array.isArray(manifest.files) ||
    !manifest.files.every(name => /^[a-z0-9-]+\.(c?js|css|html)$/.test(name))) throw new Error("Invalid archived build manifest.");
  const files = Object.fromEntries(await Promise.all(manifest.files.map(async name =>
    [name, await fs.readFile(path.join(buildDir, name), "utf8")])));
  if (digest(files, manifest.files) !== saved.buildId) throw new Error("Archived source hash mismatch; refusing an unverifiable replay.");
  if ([3, 4, 5].includes(saved.schemaVersion)) {
    if (saved.kind !== "system-match") throw new Error("Unsupported system match log.");
    if (saved.continuation?.migrationId) throw new Error("Migrated tactical archives require the retired migration verifier.");
    const { replayRecord, hash } = require("./system-service.cjs");
    const { world } = await replayRecord(saved, require(path.join(buildDir, "system-model.js")));
    const exact = hash(world) === saved.stateHash;
    if (!exact) throw new Error("System replay differs from the recorded state hash.");
    return { id: saved.id, phase: world.phase, matches: exact, exact,
      result: { summary: { time: world.time, turn: world.turn, mode: world.mode, decisionCadence: world.decisionCadence ?? "standard",
        ...(world.signalPropagation ? { signalPropagation: world.signalPropagation } : {}),
        ...(world.signalStrategy ? { signalStrategy: world.signalStrategy } : {}),
        winner: world.winner, objectives: world.objectives } } };
  }
  const game = require(path.join(buildDir, "game-model.js"));
  if (saved.schemaVersion === 2) {
    if (saved.kind !== "ai-match") throw new Error("Unsupported AI match log.");
    if (saved.phase === "cancelled") return { id: saved.id, phase: "cancelled", cancellation: saved.cancellation };
    if (!saved.plans?.attacker || !saved.plans?.defender) return { id: saved.id, phase: "planning" };
    const duel = await game.beginDuel(saved.plans);
    if (!saved.orders?.attacker || !saved.orders?.defender)
      return { id: saved.id, phase: "orders", views: { attacker: duel.observe("attacker"), defender: duel.observe("defender") } };
    const result = await duel.resolve(saved.orders);
    const exact = saved.diagnosticsHash ? require("./game-ai.cjs").hash(result.diagnostics) === saved.diagnosticsHash : null;
    if (exact === false) throw new Error("AI replay differs from the recorded diagnostic hash.");
    return { id: saved.id, phase: "complete", matches: exact, exact, result };
  }
  const { encounter, frame } = await game.begin(saved.plan);
  if (!saved.orders) return { id: saved.id, phase: "recon", time: frame.time, frame };
  const result = await game.resolve(encounter, saved.orders, { includeDiagnostics: true });
  const numericTolerance = 1e-9;
  const difference = (a, b, key = "diagnostics") => {
    if (a === b) return null;
    if (typeof a === "number" && typeof b === "number" &&
      Math.abs(a - b) <= numericTolerance * Math.max(1, Math.abs(a), Math.abs(b))) return null;
    if (a && b && typeof a === "object" && typeof b === "object" && Array.isArray(a) === Array.isArray(b)) {
      const fields = new Set([...Object.keys(a), ...Object.keys(b)]);
      for (const field of fields) {
        const found = difference(a[field], b[field], `${key}.${field}`);
        if (found) return found;
      }
      return null;
    }
    return `${key}: recorded ${JSON.stringify(a)}, replayed ${JSON.stringify(b)}`;
  };
  const exact = saved.result ? JSON.stringify(result.diagnostics) === JSON.stringify(saved.result.diagnostics) : null;
  const delta = saved.result && difference(saved.result.diagnostics, cloneJSON(result.diagnostics));
  if (delta) throw new Error("Replay differs: " + delta);
  return { id: saved.id, phase: "complete", matches: saved.result ? true : null, exact, numericTolerance, result };
}
if (require.main === module) {
  if (!process.argv[2]) { console.error("Usage: node replay-match.cjs match-logs/matches/<id>.json"); process.exitCode = 1; }
  else replayMatch(path.resolve(process.argv[2])).then(replay => {
    console.log(JSON.stringify({ id: replay.id, phase: replay.phase, matches: replay.matches,
      exactMatch: replay.exact, numericTolerance: replay.numericTolerance,
      summary: replay.result?.summary, laserFire: replay.result?.debriefFire }, null, 2));
  }).catch(error => { console.error(error.message); process.exitCode = 1; });
}
module.exports = { replayMatch };
