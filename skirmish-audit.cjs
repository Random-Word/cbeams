"use strict";
const fs = require("node:fs/promises"), path = require("node:path");
const { atomicJSON, readJSON } = require("./durable-store.cjs");
const { nativeCounter, hitDefinition } = require("./replay-combat.cjs");
const { laserOutcomes, enrichFromLedger } = require("./skirmish-outcomes.cjs");
const { payloadAudit } = require("./payload-audit.cjs");
async function audit(dir, { out } = {}) {
  dir = path.resolve(dir);
  const run = await readJSON(path.join(dir, "run.json"));
  const closed = await readJSON(path.join(dir, "host-closed.json"));
  if (closed.matchId !== run.matchId) throw new Error("Close the owned host before its post-match audit.");
  for (const side of ["a", "b"]) {
    const owner = await readJSON(path.join(run.controllerDir, side, "runner-lock/process.lock"), true);
    if (owner) {
      try { process.kill(owner.pid, 0); throw new Error("A controller is still running; no post-match audit."); }
      catch (error) { if (error.code !== "ESRCH") throw error; }
    }
  }
  const saved = await require("./match-storage.cjs").readMatch(run.archive);
  if (saved.id !== run.matchId || !["skirmish-v1", "skirmish-v2"].includes(saved.objectiveOptions?.scenario) || saved.resolutionPending ||
      saved.schemaVersion === 5)
    throw new Error("Audit requires this skirmish's complete accepted archive prefix.");
  const buildDir = path.join(run.logDir, "builds", saved.buildId);
  const manifest = await readJSON(path.join(buildDir, "manifest.json"));
  if (manifest.id !== saved.buildId || !Array.isArray(manifest.files) ||
      manifest.files.some(name => !/^[a-z0-9-]+\.(c?js|html|css)$/.test(name))) throw new Error("Invalid source manifest.");
  const files = Object.fromEntries(await Promise.all(manifest.files.map(async name =>
    [name, await fs.readFile(path.join(buildDir, name), "utf8")])));
  if (require("./game-server.cjs").digest(files, manifest.files) !== saved.buildId) throw new Error("Source digest mismatch.");
  const combatPath = path.join(buildDir, "combat-model.js"), combat = require(combatPath);
  if (require.cache[path.join(buildDir, "system-model.js")])
    throw new Error("Run the audit in a fresh process, never inside a live or previously loaded match host.");
  let world, chunks = 0;
  const counter = nativeCounter(), outcomes = laserOutcomes(), payload = payloadAudit(), chronology = [], pendingChunks = [];
  // Observe only already-published native chunks. Never change orders, steps,
  // config, checkpoint state or archive bytes. Final canonical equality gates publication.
  require.cache[combatPath].exports = { ...combat, createInteractiveRun(config, runtime) {
    const runner = combat.createInteractiveRun(config, runtime), origin = world.engagement.originTime;
    const inspect = chunk => {
      chunks++;
      pendingChunks.push({ events: chunk.events, frames: chunk.frames || [], origin, config });
      return chunk;
    };
    return { ...runner, start: async (...args) => inspect(await runner.start(...args)),
      advance: async (...args) => inspect(await runner.advance(...args)) };
  } };
  const game = require(path.join(buildDir, "system-model.js"));
  const facade = { ...game, create(...args) { return world = game.create(...args); },
    async advance(w, ...args) {
      payload.observeWorld(w, game);
      const start = w.time, startTurn = w.turn, result = await game.advance(w, ...args);
      for (const chunk of pendingChunks) {
        const accepted = { events: chunk.events.filter(e => chunk.origin + e.time <= w.time) };
        counter.observe(accepted, chunk.origin); outcomes.observe(accepted, chunk.origin);
      }
      payload.observeWorld(w, game, pendingChunks);
      pendingChunks.length = 0;
      chronology.push({ startTurn, turn: w.turn, start, time: w.time, mode: w.mode, phase: w.phase, score: { ...w.objectives.score },
        rollout: { agreed: w.lastAdvance.agreedDuration, actual: w.lastAdvance.actualDuration,
          causes: w.lastAdvance.causes.map(c => ({ reason: c.reason, side: c.side })) },
        events: w.events.filter(e => (e.at ?? e.time) > start).map(e => ({
          type: e.type, time: e.at ?? e.time, side: e.side, shipId: e.shipId, status: e.status, reason: e.reason })).slice(-32),
        own: Object.fromEntries(["a", "b"].map(side => {
          const o = game.observe(w, side);
          return [side, { contacts: o.contacts.length, hulls: o.own.filter(s => s.alive).length,
            capture: o.own.filter(s => s.extraction).map(s => ({ id: s.id, extraction: s.extraction })) }];
        })) });
      return result;
    } };
  try {
    const replay = await require("./system-service.cjs").replayRecord(saved, facade, { onInitialState: w => { world = w; } });
    const actual = require("./system-service.cjs").hash(replay.world);
    if (actual !== saved.stateHash) throw new Error("Full cold replay canonical state differs; audit withheld.");
    const native = counter.snapshot();
    const ledger = await enrichFromLedger({ enrich(event) { payload.enrich(event); return outcomes.enrich(event); } },
      path.join(run.logDir, "truth", run.matchId),
      { matchId: run.matchId, buildId: saved.buildId, time: replay.world.time });
    const laser = outcomes.snapshot();
    const boundaryTimes = new Map(chronology.map(c => [c.startTurn, c.start]));
    for (const entry of saved.history) if (entry.phase === "orders")
      payload.observeAuthored(entry.command, entry.side, boundaryTimes.get(entry.turn) ?? null,
        game.fusePolicy?.(replay.world) ?? null);
    const acceptedSubmissions = Object.fromEntries(["a", "b"].map(side => [side,
      saved.history.filter(h => h.side === side && ["deployment", "orders"].includes(h.phase)).map(h => ({
        action: h.phase === "deployment" ? "deploy" : "orders", turn: h.turn ?? 0,
        time: h.phase === "deployment" ? 0 : boundaryTimes.get(h.turn) ?? replay.world.time,
        shipIds: (h.command?.groups || []).filter(g => Object.keys(g).some(k => k !== "shipIds")).flatMap(g => g.shipIds),
      }))]));
    const proof = { version: 3, matchId: run.matchId, buildId: saved.buildId, exact: true,
      canonicalHash: actual, completedGame: replay.world.phase === "complete", winner: replay.world.winner,
      time: replay.world.time, turn: replay.world.turn, nativeChunks: chunks, native,
      hitDefinition, laser: { ...laser, ledger },
      ...payload.snapshot(), chronology, acceptedSubmissions };
    await atomicJSON(out ? path.resolve(out) : path.join(dir, "replay-audit.json"), proof);
    return proof;
  } finally { require.cache[combatPath].exports = combat; }
}
const messages = new Set([
  "Close the owned host before its post-match audit.",
  "A controller is still running; no post-match audit.",
  "Audit requires this skirmish's complete accepted archive prefix.",
  "Invalid source manifest.", "Source digest mismatch.",
  "Run the audit in a fresh process, never inside a live or previously loaded match host.",
  "Full cold replay canonical state differs; audit withheld.",
  "Retained truth fire differs from cold replay.",
  "Retained truth ledger identity differs from archive.",
  "Laser outcome audit capacity exceeded.",
  "Payload audit capacity exceeded.",
]);
function failureCause(error, timeoutMs = 0) {
  let detail;
  try { detail = JSON.parse(error.stderr?.trim().split("\n")[0]); } catch {}
  const firstLine = (detail?.message ?? error.message ?? "").split("\n")[0];
  const timedOut = timeoutMs > 0 && error.killed === true && error.code !== "ERR_CHILD_PROCESS_STDIO_MAXBUFFER";
  return { kind: timedOut ? "timeout" : error.signal ? "signal" : Number.isInteger(error.code) ? "exit" : "error",
    timeoutMs: timedOut ? timeoutMs : null, killed: error.killed === true,
    signal: ["SIGTERM", "SIGKILL", "SIGABRT", "SIGINT", "SIGSEGV", "SIGBUS"].includes(error.signal) ? error.signal : null,
    exitCode: Number.isInteger(error.code) ? error.code : null,
    errorCode: ["ENOENT", "EACCES", "STORE_PRIVATE", "ERR_CHILD_PROCESS_STDIO_MAXBUFFER"]
      .find(code => code === error.code || code === detail?.code) ?? null,
    message: timedOut ? "Manual cold audit exceeded its requested timeout." :
      messages.has(firstLine) ? firstLine : "Manual cold audit failed; no verification was published." };
}
async function runAudit(dir, { timeoutMs = 0, out } = {}) {
  dir = path.resolve(dir);
  if (!Number.isSafeInteger(timeoutMs) || timeoutMs < 0 || timeoutMs > 2147483647)
    throw new TypeError("timeout-ms must be a positive integer (or omit it for no timeout).");
  if (out) out = path.resolve(out);
  const statusPath = out ? `${out}.status.json` : path.join(dir, "audit-status.json");
  await atomicJSON(statusPath, { phase: "running", at: Date.now(), mode: "manual", timeoutMs: timeoutMs || null });
  try {
    const { stdout } = await require("node:util").promisify(require("node:child_process").execFile)(process.execPath,
      [__filename, "--worker", "--dir", dir, ...(out ? ["--out", out] : [])],
      { cwd: __dirname, timeout: timeoutMs, maxBuffer: 8192 });
    const proof = JSON.parse(stdout);
    await atomicJSON(statusPath, { phase: "verified", at: Date.now(), mode: "manual",
      matchId: proof.matchId, canonicalHash: proof.canonicalHash });
    return proof;
  } catch (error) {
    const status = { phase: "blocked", at: Date.now(), mode: "manual", code: "REPLAY_AUDIT_FAILED",
      cause: failureCause(error, timeoutMs) };
    await atomicJSON(statusPath, status);
    throw Object.assign(new Error(status.cause.message), { code: status.code, cause: status.cause });
  }
}
async function main(args) {
  const worker = args[0] === "--worker";
  if (worker) args.shift();
  if (args.includes("--help")) return console.log(
    "node skirmish-audit.cjs --dir .test-work/RUN [--timeout-ms N] [--out FILE]\nManual full cold re-simulation; no timeout by default. --out also relocates status to FILE.status.json; the input directory stays read-only. Retained operator truth events enrich outcomes when available. Payload/jammer sections track module lineage, sampled thrust/cones, strikes, received-return geometric candidates, damage and detonations. Prepared captain strike alternatives carry an authored-only label, never proof of execution. Cones use the last source sample; ranges interpolate echo epochs or retarded passive source epochs at the original sensor receiver. First surviving matching measurements are not authenticated hull detections; earlier overwritten measurements stay unavailable. Per-hull timelines retain96 rows and event lists128, with explicit omissions. HP damage and aggregate-energy receipts are different granularities; do not add them. Deceiver-equipped hulls include never-jammed hardware; pooled noise floors do not identify individual jammers. Measurement summaries retain a180s age window; overflow labels diagnostic omissions without changing game evidence. Detailed tables live only in FILE; stdout stays bounded. Not needed to view replay.");
  const options = {};
  for (let i = 0; i < args.length; i += 2) {
    const name = args[i], value = args[i + 1];
    if (!["--dir", "--out", "--timeout-ms"].includes(name) || !value || options[name] ||
        name === "--timeout-ms" && (worker || !/^[1-9][0-9]*$/.test(value)))
      throw new Error("Usage: node skirmish-audit.cjs --dir RUN [--timeout-ms N] [--out FILE]");
    options[name] = value;
  }
  if (!options["--dir"]) throw new Error("Usage: node skirmish-audit.cjs --dir RUN [--timeout-ms N] [--out FILE]");
  const settings = { timeoutMs: Number(options["--timeout-ms"] ?? 0), out: options["--out"] };
  const proof = worker ? await audit(options["--dir"], settings) : await runAudit(options["--dir"], settings);
  // The lossless pulse table lives in the output file, not the bounded child-process response.
  const { chronology, acceptedSubmissions, laser, payloads, jammers, ...summary } = proof;
  if (laser) summary.laser = { version: laser.version, sides: laser.sides, ledger: laser.ledger };
  if (payloads) summary.payloads = { version: payloads.version,
    hullCount: Array.isArray(payloads.hulls) ? payloads.hulls.length : payloads.hullCount };
  if (jammers) summary.jammers = { version: jammers.version,
    hullCount: Array.isArray(jammers.hulls) ? jammers.hulls.length : jammers.hullCount };
  console.log(JSON.stringify(summary));
}
if (require.main === module) main(process.argv.slice(2)).catch(error => {
  console.error(JSON.stringify({ code: ["REPLAY_AUDIT_FAILED", "ENOENT", "EACCES", "STORE_PRIVATE"].includes(error.code) ?
    error.code : "AUDIT_FAILED",
    message: messages.has(error.message) || error.code === "REPLAY_AUDIT_FAILED" ? error.message :
      "Manual cold audit failed; no verification was published.",
    ...(error.code === "REPLAY_AUDIT_FAILED" ? { cause: error.cause } : {}) }));
  process.exitCode = 1;
});
module.exports = { audit, runAudit, failureCause, nativeCounter, laserOutcomes, payloadAudit };
