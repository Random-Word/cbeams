"use strict";
const { parentPort, workerData } = require("node:worker_threads");
const fs = require("node:fs/promises"), path = require("node:path"), crypto = require("node:crypto");
async function reconstruct({ logDir, id, head }) {
  const filename = path.join(logDir, "matches", id + ".json");
  const bytes = await fs.readFile(filename);
  if (crypto.createHash("sha256").update(bytes).digest("hex") !== head)
    throw Object.assign(new Error("Match head changed before reconstruction."), { code: "MATCH_HEAD_CONFLICT" });
  const saved = await require("./match-storage.cjs").readMatch(filename);
  const directory = path.join(logDir, "builds", saved.buildId);
  const manifest = JSON.parse(await fs.readFile(path.join(directory, "manifest.json")));
  if (manifest.id !== saved.buildId || !Array.isArray(manifest.files) ||
      !manifest.files.every(name => /^[a-z0-9-]+\.(c?js|css|html)$/.test(name)))
    throw new Error("Invalid archived build manifest.");
  const files = Object.fromEntries(await Promise.all(manifest.files.map(async name =>
    [name, await fs.readFile(path.join(directory, name), "utf8")])));
  if (require("./game-server.cjs").digest(files, manifest.files) !== saved.buildId)
    throw new Error("Archived source hash mismatch.");
  const game = require(path.join(directory, "system-model.js"));
  const { replayRecord, hash } = require("./system-service.cjs");
  const restored = await replayRecord(saved, game);
  if (saved.stateHash && hash(restored.world) !== saved.stateHash)
    throw new Error("System replay differs from saved state.");
  let physical = null;
  if (restored.world.mode === "tactical" && restored.world.phase === "planning" &&
      typeof game.exportRuntime === "function") {
    try { physical = await game.exportRuntime(restored.world); }
    catch (error) { if (error.code !== "RUNTIME_CACHE_UNAVAILABLE") throw error; }
  }
  return { ...restored, physical, runtimeHash: physical ? hash(physical) : null };
}
if (parentPort) reconstruct(workerData).then(
  value => parentPort.postMessage({ value }),
  error => parentPort.postMessage({ error: { code: error.code, message: error.message } }));
module.exports = { reconstruct };
