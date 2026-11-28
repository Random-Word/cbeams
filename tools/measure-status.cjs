"use strict";
const fs = require("node:fs/promises");
const path = require("node:path");
const crypto = require("node:crypto");
const Match = require("../system-acp-match.cjs");
const Debrief = require("../system-player-run.cjs");

async function optionalJSON(file) {
  try { return JSON.parse(await fs.readFile(file, "utf8")); }
  catch (error) { if (error.code === "ENOENT") return null; throw error; }
}

async function capture(directory, saved, resources) {
  await fs.mkdir(directory, { recursive: true, mode: 0o700 });
  const records = (saved.executionTiming || []).map(timing => ({
    kind: "execution-timing", matchId: saved.id, buildId: saved.buildId, timing,
    scope: "Engine resolution residence through advance and officer preparation; excludes subsequent accepted-save persistence.",
  }));
  if (resources) records.push({
    kind: "operator-resource-sample", matchId: saved.id, resources,
    scope: "Cumulative server-process CPU, not per-turn physics CPU; excludes controller/provider processes.",
  });
  for (const record of records) {
    const body = JSON.stringify(record) + "\n";
    const identity = crypto.createHash("sha256").update(body).digest("hex");
    try { await fs.writeFile(path.join(directory, identity + ".json"), body, { flag: "wx", mode: 0o600 }); }
    catch (error) { if (error.code !== "EEXIST") throw error; }
  }
}

async function measureStatus(dir, { collect = false } = {}) {
  dir = path.resolve(dir);
  const status = await Match.status(dir);
  if (!status.logDir) throw new Error("The match must configure logDir.");
  const saved = await optionalJSON(path.join(status.logDir, "matches", status.matchId + ".json"));
  if (!saved) throw new Error("The durable match manifest is unavailable.");
  const launch = await optionalJSON(path.join(dir, "..", "launch.json"));
  const resources = launch?.serverPid ? await optionalJSON(path.join(status.logDir,
    "operator-resources", String(launch.serverPid), "metrics.json")) : null;
  const debrief = {}, closeouts = [], outcomeReasons = [];
  for (const side of Object.keys(status.players)) {
    const playerDir = path.join(dir, side);
    if (!await optionalJSON(path.join(playerDir, "debrief.json"))) {
      debrief[side] = "not-started";
      continue;
    }
    try {
      const proof = await Debrief.status({ playerFile: path.join(playerDir, "player.json"),
        out: path.join(playerDir, "debrief.json") });
      debrief[side] = proof.debriefStatus;
      closeouts.push(proof.closeout.terminalReason);
      if (proof.closeout.lastKnown?.outcome?.reason)
        outcomeReasons.push(proof.closeout.lastKnown.outcome.reason);
    } catch (error) { debrief[side] = error.code || "invalid-proof"; }
  }
  const terminal = saved.phase === "complete";
  const resolving = saved.resolutionPending === true;
  if (terminal && !outcomeReasons.length) {
    for (const side of Object.keys(status.players)) {
      const own = await optionalJSON(path.join(dir, side, "observation.json"));
      if (own?.phase === "complete" && own.outcome?.reason) outcomeReasons.push(own.outcome.reason);
    }
  }
  const stopped = ["complete", "blocked", "stopped", "defect_reported", "host-failed",
    "captain-orders-gated"].includes(status.phase);
  const phase = stopped ? status.phase : saved.operatorPause ? "operator-paused" :
    resolving ? "execution" : saved.phase;
  const ref = saved.boundary?.latest;
  let boundaryAt = null;
  if (ref?.file && path.basename(ref.file) === ref.file) {
    try {
      const info = await fs.stat(path.join(status.logDir, "saves", status.matchId, ref.file));
      boundaryAt = info.mtimeMs;
    } catch (error) { if (error.code !== "ENOENT") throw error; }
  }
  if (collect) await capture(path.join(dir, "..", "measurements"), saved, resources);
  return {
    phase, turn: saved.turn ?? null, simTime: saved.time ?? null, terminal,
    reason: status.terminalReason || saved.operatorPause?.code || outcomeReasons[0] ||
      (stopped ? closeouts[0] ?? status.phase : null),
    debrief,
    boundaryAgeSeconds: boundaryAt === null ? null : Math.max(0, (Date.now() - boundaryAt) / 1000),
    boundaryAgeBasis: "accepted-save file mtime; not a heartbeat or exact commit timestamp",
    supervisorPhase: status.phase,
    resourcesAgeSeconds: resources ? Math.max(0, (Date.now() - resources.at) / 1000) : null,
    resolving,
  };
}

if (require.main === module) {
  const args = process.argv.slice(2), collect = args.includes("--capture");
  const dirIndex = args.indexOf("--dir");
  const valid = args.filter(arg => arg !== "--capture");
  if (dirIndex < 0 || !args[dirIndex + 1] || valid.length !== 2 || valid[0] !== "--dir") {
    console.error("Use node tools/measure-status.cjs --dir MATCH_DIR [--capture]");
    process.exitCode = 1;
  } else {
    const timer = setTimeout(() => { console.error('{"error":"STATUS_TIMEOUT"}'); process.exit(1); }, 10000);
    measureStatus(args[dirIndex + 1], { collect }).then(result => {
      console.log("{\n" + Object.entries(result).map(([key, value]) =>
        `  ${JSON.stringify(key)}: ${JSON.stringify(value)}`).join(",\n") + "\n}");
    }).catch(error => {
      console.error(JSON.stringify({ error: error.code || "STATUS_UNAVAILABLE" }));
      process.exitCode = 1;
    }).finally(() => clearTimeout(timer));
  }
}
module.exports = { measureStatus };
