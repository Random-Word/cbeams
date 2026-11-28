"use strict";
const path = require("node:path"), crypto = require("node:crypto");
const { atomicJSON, privateDirectory, readJSON } = require("./durable-store.cjs");
const Commands = require("./play-commands.js");
const schema = {
  type: "object", additionalProperties: false, required: ["summary", "observed", "expected"],
  properties: {
    summary: { type: "string", minLength: 1, maxLength: 240 },
    observed: { type: "string", minLength: 1, maxLength: 2000 },
    expected: { type: "string", minLength: 1, maxLength: 2000 },
    evidenceRefs: { type: "array", maxItems: 8, items: { type: "string", minLength: 1, maxLength: 200 } },
  },
};
const fail = message => Object.assign(new Error(message), { code: "INVALID_COMMAND", correctable: true,
  recovery: "Supply a concise defect summary, what you observed, and what should have happened, using only your own delivered evidence." });
function clean(report, token) {
  Commands.validate(report, schema);
  const text = value => {
    value = value.trim();
    if (!value) throw fail("Defect report fields and evidence references must not be blank.");
    return (token ? value.split(token).join("*") : value).replace(/Bearer\s+\S+/gi, "*");
  };
  return { summary: text(report.summary), observed: text(report.observed), expected: text(report.expected),
    ...(report.evidenceRefs ? { evidenceRefs: report.evidenceRefs.map(text) } : {}) };
}
function metadata(matchId) {
  return { version: 1, matchId, status: "unfinished", terminalReason: "defect_reported" };
}
async function publishOnce(filename, value) {
  const existing = await readJSON(filename, true);
  if (existing) {
    if (JSON.stringify(existing) !== JSON.stringify(value))
      throw Object.assign(new Error("Defect artifact differs; preserve it for operator recovery."), { code: "PLAYER_CONFLICT" });
    return;
  }
  await atomicJSON(filename, value);
}
async function publish(entry, { stopDirectory, logDir } = {}) {
  if (stopDirectory) {
    const directory = path.join(stopDirectory, "defects");
    await privateDirectory(directory);
    await publishOnce(path.join(directory, entry.side + ".json"), entry);
    await publishOnce(path.join(stopDirectory, "defect-stop.json"), metadata(entry.matchId));
  }
  if (logDir) {
    const directory = path.join(logDir, "operator-defects", entry.matchId);
    await privateDirectory(directory);
    await publishOnce(path.join(directory, entry.side + ".json"), entry);
    const stops = path.join(logDir, "match-stops");
    await privateDirectory(stops);
    // This sidecar is the entire public projection; never copy report text into archives or replay.
    await publishOnce(path.join(stops, entry.matchId + ".json"), metadata(entry.matchId));
  }
}
async function record(directory, player, report, options = {}) {
  const filename = path.join(directory, "defect-report.json");
  let entry = await readJSON(filename, true);
  if (!entry) {
    report = clean(report, player.token);
    const reportId = crypto.createHash("sha256").update(JSON.stringify([player.matchId, player.side, report])).digest("hex");
    entry = { version: 1, matchId: player.matchId, side: player.side, report, recordedAt: options.now ?? Date.now(),
      receipt: { reportId, terminalReason: "defect_reported", status: "unfinished" } };
    // The private immutable intent precedes all stop effects and operator publications.
    await atomicJSON(filename, entry);
  }
  if (entry.matchId !== player.matchId || entry.side !== player.side)
    throw Object.assign(new Error("Defect report identity differs; operator recovery is required."), { code: "PLAYER_CONFLICT" });
  await publish(entry, options);
  return entry;
}
async function stop(directory, matchId, logDir) {
  const filenames = [
    ...(directory ? [path.join(directory, "defect-stop.json")] : []),
    ...(logDir ? [path.join(logDir, "match-stops", matchId + ".json")] : []),
  ];
  for (const filename of filenames) {
    const value = await readJSON(filename, true);
    if (!value) continue;
    if (value.matchId !== matchId || value.terminalReason !== "defect_reported" || value.status !== "unfinished")
      throw Object.assign(new Error("Invalid defect-stop metadata; operator recovery is required."), { code: "PLAYER_CONFLICT" });
    return metadata(matchId);
  }
  return null;
}
module.exports = { schema, clean, metadata, publish, record, stop };
