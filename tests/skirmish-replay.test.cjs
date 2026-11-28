"use strict";
const test = require("node:test"), assert = require("node:assert/strict");
const fs = require("node:fs/promises"), path = require("node:path"), crypto = require("node:crypto");
const { gunzipSync } = require("node:zlib"), { setTimeout: sleep } = require("node:timers/promises");
const { atomicJSON, readJSON, privateDirectory } = require("../durable-store.cjs");
const { start } = require("../skirmish-host-process.cjs");
const { summarize } = require("../skirmish-summary.cjs");
async function directory() {
  const dir = path.resolve(".test-work", "skirmish-replay-" + crypto.randomUUID());
  await privateDirectory(dir);
  return dir;
}
for (const concede of [false, true]) test(`skirmish child captures readable live replay and recorded summary (conceded: ${concede})`, { timeout: 60000 }, async t => {
  const dir = await directory(), logDir = path.join(dir, "logs");
  let host, viewer;
  t.after(async () => {
    try { await viewer?.server.shutdown(); }
    finally {
      try { await host?.close(); }
      finally { await fs.rm(dir, { recursive: true, force: true }); }
    }
  });
  host = await start({ dir, logDir });
  const html = await (await fetch(host.url + "/system.html")).text();
  const token = JSON.parse(html.match(/window.CBEAMS_BUILD=(\{.*?\});/)[1]).token;
  const request = async (route, body, headers = {}) => {
    const response = await fetch(host.url + route, { method: body ? "POST" : "GET",
      headers: { "Content-Type": "application/json", ...headers }, ...(body ? { body: JSON.stringify(body) } : {}) });
    const value = await response.json();
    assert.ok(response.ok, JSON.stringify(value));
    return value;
  };
  const made = await request("/api/system/matches", { scenario: "skirmish-v2", budget: 25,
    controllers: { a: "external", b: "external" } }, { "X-Cbeams-Token": token });
  const endpoint = `/api/system/matches/${made.matchId}`;
  const auth = side => ({ Authorization: "Bearer " + made.players[side].token });
  for (const side of ["a", "b"]) {
    const own = await request(endpoint, null, auth(side));
    await request(endpoint + "/deploy", { plan: own.plan }, auth(side));
  }
  const initial = await request(endpoint, null, auth("a"));
  for (const side of ["a", "b"]) {
    const own = await request(endpoint, null, auth(side));
    await request(endpoint + "/orders", { turn: own.turn,
      command: { duration: 60, continue: own.own.filter(s => s.alive).map(s => s.id) } }, auth(side));
  }
  let final, deadline = Date.now() + 30000;
  do {
    final = await request(endpoint, null, auth("a"));
    if (!final.resolving && final.turn > initial.turn) break;
    await sleep(20);
  } while (Date.now() < deadline);
  assert.ok(final.turn > initial.turn && !final.resolving, JSON.stringify({ turn: final.turn, resolving: final.resolving }));
  if (concede) await request(endpoint + "/concede", { phase: final.phase, turn: final.turn }, auth("a"));
  await host.close();
  assert.equal(host.failure(), null);
  await atomicJSON(path.join(dir, "run.json"), { matchId: made.matchId, buildId: made.buildId,
    archive: made.logPath, logDir, controllerDir: path.join(dir, "controllers") });
  t.mock.method(require("../system-service.cjs"), "replayRecord", () => assert.fail("Recorded summary must not cold replay."));
  const summary = await summarize(dir);
  assert.equal(summary.nativeRecorded.complete, true);
  assert.equal(summary.nativeRecorded.verified, false);
  assert.equal(summary.nativeRecorded.completedGame, concede);
  assert.deepEqual(summary.nativeRecorded.native, {
    a: { shots: 0, hits: 0, firstFireSeconds: null }, b: { shots: 0, hits: 0, firstFireSeconds: null } });
  assert.equal(summary.nativeRecorded.chronology.length, 1);
  assert.equal(summary.nativeRecorded.chronology[0].start, initial.time);
  assert.equal(summary.nativeRecorded.chronology[0].time, final.time);
  assert.equal(summary.nativeRecorded.chronology[0].own.a.hulls, final.own.filter(s => s.alive).length);
  await assert.rejects(fs.stat(path.join(dir, "replay-audit.json")), { code: "ENOENT" });
  viewer = await require("../skirmish-run.cjs").replay(dir);
  const origin = new URL(viewer.url).origin, route = origin + "/api/replays/" + made.matchId;
  assert.equal((await fetch(viewer.url)).status, 200);
  const replay = await (await fetch(route)).json();
  assert.equal(replay.status, "ready"); assert.equal(replay.index.generationMs, 0);
  assert.equal(replay.index.capture.mode, "live"); assert.equal(replay.index.completed, concede);
  assert.equal(replay.index.verified, false);
  if (concede) assert.equal(replay.index.outcome.reason, "concession");
  else { assert.equal(replay.index.winner, null); assert.equal(replay.index.outcome, null); }
  for (const side of ["a", "b", "truth"]) {
    const response = await fetch(route + `/chunks/${side}/0`);
    assert.equal(response.status, 200);
    const frames = await response.json();
    assert.deepEqual(frames, JSON.parse(gunzipSync(await fs.readFile(
      path.join(logDir, "replays", made.matchId, replay.index.cacheKey, `${side}-0.json.gz`)))));
    assert.ok(frames.length > 0);
    assert.ok(frames.every(frame => frame.time <= replay.index.duration &&
      frame.events.every(e => (e.time ?? 0) <= frame.time)));
    if (side !== "truth") assert.ok(frames.every(f => f.ships.every(s => s.side === side)));
  }
  const source = path.join(logDir, "replays", made.matchId, replay.index.cacheKey, "combat-summary.json");
  await fs.rename(source, source + ".retained");
  const missing = await summarize(dir);
  assert.equal(missing.nativeRecorded.complete, false);
  assert.equal(missing.nativeRecorded.native.a.shots, null);
  assert.equal(missing.nativeRecorded.native.b.hits, null);
  assert.equal(missing.nativeRecorded.chronology, null);
  const mismatched = await readJSON(source + ".retained");
  await atomicJSON(source, { ...mismatched, stateHash: "0".repeat(64) });
  assert.equal((await summarize(dir)).nativeRecorded.native.a.hits, null);
  assert.equal((await readJSON(path.join(dir, "summary-status.json"))).phase, "unavailable");
});
test("run closes with recorded summary and never launches a cold audit", { timeout: 30000 }, async t => {
  const dir = await directory(), Match = require("../system-acp-match.cjs");
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  t.mock.method(Match, "initialize", async ({ dir }) => {
    await privateDirectory(dir);
    await atomicJSON(path.join(dir, "manifest.json"), { playDeadline: null, debriefDeadline: null });
  });
  const status = { phase: "complete", players: { a: {}, b: {} } };
  t.mock.method(Match, "status", async () => status);
  t.mock.method(Match, "supervise", async () => status);
  await require("../skirmish-run.cjs").run({ dir });
  assert.equal((await readJSON(path.join(dir, "audit-status.json"))).phase, "not-run");
  assert.equal((await readJSON(path.join(dir, "combat-ux-summary.json"))).nativeRecorded.complete, true);
  await assert.rejects(fs.stat(path.join(dir, "replay-audit.json")), { code: "ENOENT" });
});
test("native totals discard an interrupted candidate suffix, even when later accepted time passes it", { timeout: 30000 }, async t => {
  const dir = await directory();
  let f;
  t.after(async () => {
    try { await f?.live.close(); }
    finally { await fs.rm(dir, { recursive: true, force: true }); }
  });
  f = await require("./helpers/live-replay-fixture.cjs").fixture({
    directory: dir, config: { combatSummary: true }, cadence: "standard" });
  const actorId = f.world.ships.find(s => s.side === "a").id, bodyId = f.world.ships.find(s => s.side === "b").id;
  const events = [
    { type: "fire", actorId, pulseId: "accepted", time: .5 },
    { type: "damage", actorId, bodyId, pulseId: "accepted", time: .75, energy: 1 },
    { type: "fire", actorId, pulseId: "unaccepted", time: 70 },
    { type: "damage", actorId, bodyId, pulseId: "unaccepted", time: 71, energy: 1 },
  ];
  require("../replay-live-hooks.cjs").observers.get(f.world).combat({ events }, 0);
  const first = await f.turn(0, 60);
  assert.ok(first.time < 70);
  await f.turn(0, 600);
  const { key } = await f.finish();
  const summary = await readJSON(path.join(dir, "replays", f.saved.id, key, "combat-summary.json"));
  assert.deepEqual(summary.native.a, { shots: 1, hits: 1, firstFireSeconds: .5 });
  assert.equal(summary.chronology.length, 2);
  assert.ok(summary.time > 71);
});
test("manual cold audit records bounded timeout, exit and allowlisted first-line causes", { timeout: 30000 }, async t => {
  const dir = await directory(), { runAudit, failureCause } = require("../skirmish-audit.cjs");
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  await assert.rejects(runAudit(dir, { timeoutMs: 1 }), error =>
    error.code === "REPLAY_AUDIT_FAILED" && error.cause.kind === "timeout");
  const timedOut = await readJSON(path.join(dir, "audit-status.json"));
  assert.equal(timedOut.phase, "blocked"); assert.equal(timedOut.cause.timeoutMs, 1);
  assert.equal(timedOut.cause.signal, "SIGTERM"); assert.equal(timedOut.cause.killed, true);
  assert.equal(timedOut.cause.exitCode, null);
  assert.ok(JSON.stringify(timedOut).length < 1024);
  await assert.rejects(runAudit(dir), error => error.cause.kind === "exit" && error.cause.exitCode === 1);
  const cause = failureCause({ code: 9, signal: "SIGKILL", killed: false,
    stderr: JSON.stringify({ message: "Source digest mismatch.\nprivate stack and token=secret" }) });
  assert.equal(cause.kind, "signal"); assert.equal(cause.signal, "SIGKILL");
  assert.equal(cause.message, "Source digest mismatch.");
  assert.ok(!JSON.stringify(failureCause({ message: "token=secret\nstack" })).includes("secret"));
});
test("explicit manual audit output keeps all status writes outside its read-only input", { timeout: 30000 }, async t => {
  const dir = await directory(), { runAudit } = require("../skirmish-audit.cjs");
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const input = path.join(dir, "input"), out = path.join(dir, "outcomes.json");
  await fs.mkdir(input);
  await assert.rejects(runAudit(input, { out }), error => error.code === "REPLAY_AUDIT_FAILED");
  assert.deepEqual(await fs.readdir(input), []);
  assert.equal((await readJSON(`${out}.status.json`)).phase, "blocked");
});
