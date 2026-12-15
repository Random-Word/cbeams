"use strict";
const test = require("node:test"), assert = require("node:assert/strict");
const fs = require("node:fs/promises"), path = require("node:path"), crypto = require("node:crypto");
const { gunzipSync } = require("node:zlib");
const { fixture } = require("./helpers/live-replay-fixture.cjs");
const { createReplayService, FORMAT } = require("../replay-service.cjs");
const { createGameServer } = require("../game-server.cjs");
const { startReplay } = require("../replay-parallel.cjs");
const { hash } = require("../system-service.cjs");
const { atomicJSON } = require("../durable-store.cjs");
const { createSystemService } = require("../system-service.cjs");
const { createSampler } = require("../replay-sampling.cjs");

test("a delivered range fix samples immediately; ordinary track motion keeps the five-second cadence", () => {
  const contact = { id: "local", kind: "bearing", layer: 0 };
  const contacts = { local: contact };
  const world = { time: 0, ships: [{ id: "scout", inventory: [] }] };
  const sampler = createSampler({ contactsOf: () => contacts });
  assert.ok(sampler.consider(world));
  Object.assign(contact, { kind: "track", x: 10, y: 3, deliveredAt: 1.5, crossFix: { status: "localized" } });
  world.time = 1;
  assert.equal(sampler.consider(world), null, "pending evidence does not trigger a frame");
  world.time = 1.5;
  assert.deepEqual(sampler.consider(world), { boundary: true });
  world.time = 4;
  contact.x = 12;
  assert.equal(sampler.consider(world), null);
  world.time = 6.5;
  assert.deepEqual(sampler.consider(world), { boundary: false });
  world.time = 7;
  contacts.second = { id: "second", kind: "track", x: 20, y: 5, deliveredAt: 7 };
  assert.deepEqual(sampler.consider(world), { boundary: true });
});
async function setup(t, options) {
  const directory = path.resolve(".test-work", "replay-live-" + crypto.randomUUID());
  const f = await fixture({ directory, ...options });
  t.after(async () => { await f.live.close(); await fs.rm(directory, { recursive: true, force: true }); });
  return f;
}
async function frames(directory, index, side) {
  const result = [];
  for (let n = 0; n < index.chunks.length; n++)
    result.push(...JSON.parse(gunzipSync(await fs.readFile(path.join(directory, `${side}-${n}.json.gz`)))));
  return result;
}
async function reconstruct(f) {
  const directory = path.join(f.directory, "reconstructed");
  await fs.mkdir(directory, { recursive: true });
  const index = await new Promise((resolve, reject) => {
    const data = { logDir: f.directory, id: f.saved.id, dir: directory,
      key: "reconstructed", format: FORMAT, replayHeapMb: 512, replayConcurrency: 1, replayMemoryMb: 1024 };
    const child = startReplay(data);
    let result, failure;
    const statuses = [];
    child.on("message", value => {
      statuses.push({ status: value.status, error: value.error, code: value.code, time: value.time });
      if (value.status === "ready") result = value.index;
      if (value.status === "error") failure = new Error(value.error);
    });
    child.once("error", reject);
    child.once("close", (code, signal) => code || failure || !result ?
      reject(failure || new Error("Missing replay: " + JSON.stringify({ code, signal, statuses }))) : resolve(result));
  });
  return { directory, index };
}
for (const tactical of [false, true]) test(`live ${tactical ? "tactical" : "strategic"} frames match reconstructed private/truth frames without a verification gate`, async t => {
  const f = await setup(t, { tactical });
  for (let n = 0; n < 3; n++) await f.turn(n);
  const { key } = await f.finish();
  const service = createReplayService({ logDir: f.directory });
  t.after(() => service.close());
  const live = await service.generate(f.saved.id);
  assert.equal(live.status, "ready", JSON.stringify(f.live.status(f.saved.id))); assert.equal(live.cached, true);
  assert.equal(live.cacheKey, key); assert.equal(live.index.capture.mode, "live");
  assert.equal(live.index.verified, false);
  assert.deepEqual(live.index.verification, { status: "not-run", warnings: [] });
  const replay = await reconstruct(f);
  for (const side of ["a", "b", "truth"]) {
    const actual = await frames(path.join(f.directory, "replays", f.saved.id, key), live.index, side);
    const expected = await frames(replay.directory, replay.index, side);
    assert.deepEqual(actual, expected, side);
    assert.equal(JSON.stringify(actual), JSON.stringify(expected), `${side} uncompressed frame bytes`);
    const sensors = actual.flatMap(frame => frame.ships.flatMap(ship => ship.facings || []))
      .filter(facing => facing.type === "sensor" && facing.state === "on");
    assert.ok(sensors.some(facing => facing.channel === "passive"), `${side} retains listening coverage`);
    assert.ok(sensors.some(facing => facing.channel === "active"), `${side} retains emitted ranging coverage`);
    if (side !== "truth") assert.ok(actual.every(frame => frame.ships.every(ship => ship.side === side)));
  }
  for (const field of ["events", "effects", "decisions", "finalScore", "outcome", "winner", "duration"])
    assert.deepEqual(live.index[field], replay.index[field], field);
});

test("capture on/off preserves complete ordinary state and native RNG-bearing runtime", async t => {
  const on = await setup(t, { tactical: true }), off = await setup(t, { tactical: true, capture: false });
  for (let n = 0; n < 3; n++) {
    const a = await on.turn(n), b = await off.turn(n);
    assert.equal(a.stateHash, b.stateHash);
    assert.equal(hash(await on.game.exportRuntime(on.world)), hash(await off.game.exportRuntime(off.world)));
  }
});

test("live combat retains actual emitted effects and their private delivery chronology", async t => {
  const f = await setup(t, { tactical: true, combat: true, cadence: "standard", config: { combatSummary: true } });
  const off = await setup(t, { tactical: true, combat: true, cadence: "standard", capture: false });
  await f.turn(0, 60);
  await off.turn(0, 60);
  assert.equal(hash(f.world), hash(off.world));
  assert.equal(hash(await f.game.exportRuntime(f.world)), hash(await off.game.exportRuntime(off.world)));
  await f.finish();
  await off.finish();
  assert.equal(hash(f.world), hash(off.world));
  const service = createReplayService({ logDir: f.directory });
  t.after(() => service.close());
  const live = (await service.status(f.saved.id)).index, replay = await reconstruct(f);
  assert.ok(live.effects.truth.some(effect => effect.kind === "shot"), "The explicit zero-threshold fixture must emit real shots.");
  const summary = JSON.parse(await fs.readFile(path.join(f.directory, "replays", f.saved.id, live.cacheKey, "combat-summary.json")));
  assert.equal(summary.source, "live-native-events-v1"); assert.equal(summary.complete, true);
  assert.equal(summary.chronology.length, 1);
  for (const side of ["a", "b"]) {
    const shots = live.effects.truth.filter(e => e.kind === "shot" && e.side === side);
    assert.ok(summary.native[side].shots > 0);
    assert.equal(summary.native[side].shots, shots.length);
    assert.equal(summary.native[side].firstFireSeconds, Math.min(...shots.map(e => e.time)));
    assert.ok(summary.native[side].hits > 0 && summary.native[side].hits <= summary.native[side].shots);
  }
  assert.deepEqual(live.effects, replay.index.effects);
  for (const side of ["a", "b"]) assert.ok(live.effects[side].every(effect => effect.side === side));
  for (const side of ["a", "b", "truth"]) assert.deepEqual(
    await frames(path.join(f.directory, "replays", f.saved.id, live.cacheKey), live, side),
    await frames(replay.directory, replay.index, side), side);
});

test("frames inside a fixed-planning continuation retain the last accepted turn", async t => {
  const f = await setup(t);
  for (const side of ["a", "b"]) {
    const { own } = f.entry.game.observe(f.world, side);
    f.entry.game.applyCommands(f.world, side, { duration: 600, continueWindows: 2, groups: [], continue: own.map(ship => ship.id) });
  }
  await f.entry.game.advance(f.world, 600);
  assert.equal(f.world.time, 1200, "quiet fixture advances through both execution windows");
  assert.equal(f.world.turn, 1, "there is just one accepted planning turn");
  const key = await f.accept();
  await f.live.idle();
  const directory = path.join(f.directory, "replays", f.saved.id, key);
  const index = JSON.parse(await fs.readFile(path.join(directory, "index.json")));
  for (const side of ["a", "b", "truth"]) {
    const stream = await frames(directory, index, side);
    assert.ok(stream.some(f => f.time > 600 && f.time < 1200));
    assert.ok(stream.filter(f => f.time < 1200).every(f => f.turn === 0));
    assert.equal(stream.at(-1).time, 1200);
    assert.equal(stream.at(-1).turn, 1);
    assert.ok(stream.every((f, i) => i === 0 || f.turn >= stream[i - 1].turn));
  }
});

test("queue overflow never blocks physics or publishes partial live frames as complete", async t => {
  const f = await setup(t, { config: { maxPendingFrames: 1 } });
  const off = await setup(t, { capture: false });
  await f.turn(); await off.turn();
  assert.equal(hash(f.world), hash(off.world));
  await f.live.idle();
  assert.equal(f.live.status(f.saved.id).status, "gap");
  // Reconstruction fallback for a legacy journal archive is developer-only.
  const service = createReplayService({ logDir: f.directory, devFlags: { replay: true } });
  t.after(() => service.close());
  const status = await service.status(f.saved.id);
  assert.equal(status.status, "missing");
  assert.equal(status.liveCapture.code, "LIVE_CAPTURE_INCOMPLETE");
  const retained = await fs.readdir(path.join(f.directory, "replays", f.saved.id, "live"));
  await service.generate(f.saved.id);
  let result;
  for (let n = 0; n < 600; n++) {
    result = await service.status(f.saved.id);
    if (result.status === "ready" || result.status === "error") break;
    await new Promise(resolve => setTimeout(resolve, 25));
  }
  assert.equal(result.status, "ready", result.error);
  assert.ok(result.index.verification.warnings.some(w => w.code === "LIVE_CAPTURE_INCOMPLETE"));
  assert.deepEqual(await fs.readdir(path.join(f.directory, "replays", f.saved.id, "live")), retained,
    "Fallback never replaces retained live evidence.");
});

test("durable accepted prefix survives rollback/restart, candidate chunks cannot publish, corrupt chunks refuse", async t => {
  const f = await setup(t);
  const { key } = await f.turn();
  await f.live.idle();
  const service = createReplayService({ logDir: f.directory });
  t.after(() => service.close());
  const before = await service.status(f.saved.id);
  assert.equal(before.cacheKey, key); assert.equal(before.status, "ready");
  const bytes = await service.chunk(f.saved.id, "truth", 0);
  await f.entry.game.advance(f.world, 600);
  await f.live.idle();
  f.live.abort(f.entry);
  await f.live.idle();
  assert.equal(f.live.status(f.saved.id).status, "rolled-back");
  assert.equal(f.live.isActive(f.saved.id), true, "Rollback does not make an active match's truth public.");
  const privateReplay = createReplayService({ logDir: f.directory, isLive: id => f.live.isActive(id) });
  t.after(() => privateReplay.close());
  await assert.rejects(privateReplay.chunk(f.saved.id, "truth", 0), { status: 403 });
  await f.live.close();
  const restarted = createReplayService({ logDir: f.directory });
  t.after(() => restarted.close());
  assert.deepEqual(await restarted.chunk(f.saved.id, "truth", 0), bytes);
  assert.equal((await restarted.status(f.saved.id)).index.duration, before.index.duration);
  await fs.writeFile(path.join(f.directory, "replays", f.saved.id, key, "truth-0.json.gz"), "corrupt");
  await assert.rejects(restarted.chunk(f.saved.id, "truth", 0), /integrity/);
});

test("abrupt host exit leaves accepted live chunks readable but never publishes a candidate suffix", async t => {
  const directory = path.resolve(".test-work", "replay-live-crash-" + crypto.randomUUID());
  t.after(() => fs.rm(directory, { recursive: true, force: true }));
  const result = await new Promise((resolve, reject) => {
    const child = require("node:child_process").fork(path.join(__dirname, "helpers/live-replay-fixture.cjs"),
      [], { stdio: ["ignore", "ignore", "inherit", "ipc"] });
    let output;
    child.on("message", value => { output = value; });
    child.once("error", reject);
    child.once("close", code => code || !output ? reject(new Error("Crash fixture failed")) : resolve(output));
    child.send({ directory });
  });
  const service = createReplayService({ logDir: directory });
  t.after(() => service.close());
  const status = await service.status(result.id);
  assert.equal(status.status, "ready"); assert.equal(status.cacheKey, result.key);
  assert.equal(status.index.duration, 600);
  const chunk = JSON.parse(gunzipSync(await service.chunk(result.id, "truth", 0)));
  assert.ok(chunk.every(frame => frame.time <= 600));
  const files = await fs.readdir(path.join(directory, "replays", result.id, "live"));
  assert.ok(files.filter(name => name.endsWith(".json.gz")).length > status.index.chunks.length * 3);
});

test("fresh-process capture resumes a complete accepted boundary without a restart gap", { timeout: 60000 }, async t => {
  const directory = path.resolve(".test-work", "replay-live-resume-" + crypto.randomUUID());
  t.after(() => fs.rm(directory, { recursive: true, force: true }));
  async function run(until) {
    const child = require("node:child_process").fork(path.join(__dirname, "fixtures/boundary-host.cjs"),
      [directory], { env: { ...process.env, LIVE_REPLAY: "1", UNTIL: String(until) },
        stdio: ["ignore", "ignore", "pipe", "ipc"] });
    let errors = "";
    child.stderr.on("data", value => { errors += value; });
    await new Promise((resolve, reject) => {
      child.once("error", reject);
      child.once("exit", code => code ? reject(new Error(errors)) : resolve());
    });
  }
  await run(60);
  const { matchId } = JSON.parse(await fs.readFile(path.join(directory, "players.json")));
  const service = createReplayService({ logDir: directory });
  t.after(() => service.close());
  const before = await service.status(matchId), bytes = await service.chunk(matchId, "truth", 0);
  await run(120);
  const after = await service.status(matchId);
  assert.equal(after.status, "ready"); assert.equal(after.index.duration, 120);
  assert.equal(after.index.capture.complete, true); assert.deepEqual(after.index.capture.gaps, []);
  assert.ok(after.index.frames > before.index.frames);
  assert.deepEqual(await service.chunk(matchId, "truth", 0), bytes);
  for (const side of ["a", "b", "truth"]) {
    const timeline = await frames(path.join(directory, "replays", matchId, after.cacheKey), after.index, side);
    assert.ok(timeline.some(frame => frame.time > 60));
    assert.ok(timeline.every((frame, n) => !n || frame.time >= timeline[n - 1].time));
  }
});

for (const fault of ["advance", "save"]) test(`failed ${fault} transition discards only candidate frames and resumes capture on same-host retry`, { timeout: 60000 }, async t => {
  const directory = path.resolve(".test-work", "replay-live-rollback-" + crypto.randomUUID());
  let armed = false;
  const service = createSystemService({ logDir: directory, atomicJSON, liveReplay: true,
    saveFault(point) {
      if (fault === "save" && armed && point === "before-save") {
        armed = false;
        throw Object.assign(new Error("failed attempt"), { code: "TEST_TRANSITION" });
      }
    } });
  t.after(async () => { await service.close(); await fs.rm(directory, { recursive: true, force: true }); });
  const made = await service.create({ seed: 1573, relicSeed: 73, budget: 25,
    controllers: { a: "external", b: "external" } });
  const call = (side, action = "", body) => service.request(made.matchId, made.players[side].token, action, body);
  for (const side of ["a", "b"]) await call(side, "deploy", { plan: (await call(side)).plan });
  const game = require("../system-model.js"), advance = game.advance;
  if (fault === "advance") {
    game.advance = async (world, ...args) => {
      const result = await advance(world, ...args);
      if (armed) {
        armed = false;
        world.events.push({ time: world.time, type: "failed-replay-attempt" });
        throw Object.assign(new Error("failed attempt"), { code: "TEST_TRANSITION" });
      }
      return result;
    };
    t.after(() => { game.advance = advance; });
  }
  await service.waitForLiveReplay();
  const replays = createReplayService({ logDir: directory });
  t.after(() => replays.close());
  const before = await replays.status(made.matchId), prefix = await replays.chunk(made.matchId, "truth", 0);
  const seal = async () => {
    for (const side of ["a", "b"]) {
      const view = await call(side);
      await call(side, "orders", { turn: view.turn, command: { duration: 60, groups: [],
        continue: view.own.map(s => s.id) } });
    }
  };
  const settled = async () => {
    for (const deadline = Date.now() + 30000; Date.now() < deadline;) {
      const view = await call("a");
      if (!view.resolving && view.saved !== false) return view;
      await new Promise(resolve => setTimeout(resolve, 10));
    }
    assert.fail("Resolution did not settle.");
  };
  armed = true;
  await seal();
  const failed = await settled();
  game.advance = advance;
  assert.equal(failed.transitionFailure.code, "TRANSITION_FAILED");
  assert.equal(failed.time, 0); assert.equal(failed.turn, 0);
  await service.waitForLiveReplay();
  assert.equal((await replays.status(made.matchId)).cacheKey, before.cacheKey);
  assert.deepEqual(await replays.chunk(made.matchId, "truth", 0), prefix);
  await service.clearOperatorPause(made.matchId, { code: "TRANSITION_FAILED", turn: 0 });
  const retried = await settled();
  assert.equal(retried.time, 60); assert.equal(retried.turn, 1);
  await service.waitForLiveReplay();
  const after = await replays.status(made.matchId);
  assert.equal(after.index.capture.complete, true); assert.deepEqual(after.index.capture.gaps, []);
  const timeline = await frames(path.join(directory, "replays", made.matchId, after.cacheKey), after.index, "truth");
  const cleanDirectory = directory + "-clean";
  const clean = createSystemService({ logDir: cleanDirectory, atomicJSON, liveReplay: true });
  t.after(async () => { await clean.close(); await fs.rm(cleanDirectory, { recursive: true, force: true }); });
  const control = await clean.create({ seed: 1573, relicSeed: 73, budget: 25,
    controllers: { a: "external", b: "external" } });
  const cleanCall = (side, action = "", body) => clean.request(control.matchId, control.players[side].token, action, body);
  for (const side of ["a", "b"]) await cleanCall(side, "deploy", { plan: (await cleanCall(side)).plan });
  for (const side of ["a", "b"]) {
    const view = await cleanCall(side);
    await cleanCall(side, "orders", { turn: view.turn, command: { duration: 60, groups: [],
      continue: view.own.map(s => s.id) } });
  }
  while ((await cleanCall("a")).resolving) await new Promise(resolve => setTimeout(resolve, 10));
  await clean.waitForLiveReplay();
  const cleanReplays = createReplayService({ logDir: cleanDirectory });
  t.after(() => cleanReplays.close());
  const expected = await cleanReplays.status(control.matchId);
  const cleanFrames = await frames(path.join(cleanDirectory, "replays", control.matchId, expected.cacheKey), expected.index, "truth");
  assert.deepEqual(timeline.filter(frame => frame.time > 0), cleanFrames.filter(frame => frame.time > 0),
    "Only the successful attempt's frames and evidence may follow the accepted boundary.");
  assert.ok(timeline.every((frame, n) => !n || frame.time >= timeline[n - 1].time));
  await seal(); await settled(); await service.waitForLiveReplay();
  assert.equal((await replays.status(made.matchId)).index.duration, 120);
});

test("restart bounds real missing intervals, preserves inherited gaps, and rejects a corrupt prefix", async t => {
  const f = await setup(t);
  const first = await f.turn();
  await f.live.idle(); await f.live.close();
  const { createLiveReplay } = require("../replay-live.cjs");
  const interrupted = createLiveReplay({ logDir: f.directory, config: true });
  t.after(() => interrupted.close());
  interrupted.attach({ game: f.game, saved: f.saved, world: f.game.clone(f.world) }, false);
  await interrupted.idle();
  const resumedStatus = JSON.parse(await fs.readFile(path.join(f.directory, "replays", f.saved.id, "live", "status.json")));
  assert.equal(resumedStatus.cacheKey, first.key, "Starting capture must retain the accepted head until the next commit.");
  await interrupted.close();
  const restart = async time => {
    const live = createLiveReplay({ logDir: f.directory, config: true });
    t.after(() => live.close());
    const entry = { game: f.game, saved: f.saved, world: f.game.clone(f.world) };
    entry.world.time = time;
    live.attach(entry, false);
    const key = crypto.randomBytes(32).toString("hex");
    live.accept(entry, key); await live.idle();
    const status = JSON.parse(await fs.readFile(path.join(f.directory, "replays", f.saved.id, "live", "status.json")));
    const index = JSON.parse(await fs.readFile(path.join(f.directory, "replays", f.saved.id, status.cacheKey, "index.json")));
    await live.close();
    return index;
  };
  const missing = await restart(1200);
  assert.equal(missing.capture.complete, false);
  assert.deepEqual(missing.capture.gaps, [{ code: "LIVE_CAPTURE_INCOMPLETE", from: 600, to: 1200 }]);
  const continued = await restart(1200);
  assert.deepEqual(continued.capture.gaps, missing.capture.gaps, "A later restart must not extend an old gap.");
  await fs.writeFile(path.join(f.directory, "replays", f.saved.id, first.key, "truth-0.json.gz"), "corrupt");
  const corrupt = await restart(1200);
  assert.equal(corrupt.capture.complete, false);
  assert.deepEqual(corrupt.capture.gaps, [{ code: "LIVE_PREFIX_UNAVAILABLE", from: null, to: 1200 }]);
});

test("legacy false restart gap is corrected only from digest-checked boundary coverage without rewriting caches", async t => {
  const f = await setup(t);
  await f.turn(); await f.live.idle(); await f.live.close();
  const { createLiveReplay } = require("../replay-live.cjs");
  const live = createLiveReplay({ logDir: f.directory, config: true });
  t.after(() => live.close());
  const entry = { game: f.game, saved: f.saved, world: f.world };
  live.attach(entry, false);
  await entry.game.advance(f.world, 600);
  f.saved.stateHash = hash(f.world);
  Object.assign(f.saved, { turn: f.world.turn, phase: f.world.phase });
  const archive = JSON.stringify(f.saved);
  await fs.writeFile(path.join(f.directory, "matches", f.saved.id + ".json"), archive);
  const archiveHash = crypto.createHash("sha256").update(archive).digest("hex");
  live.accept(entry, archiveHash); await live.idle();
  const { ordinaryKey } = require("../replay-cache.cjs");
  const key = ordinaryKey(archiveHash, f.saved.buildId, f.saved.stateHash);
  const directory = path.join(f.directory, "replays", f.saved.id, key);
  const filename = path.join(directory, "index.json");
  const index = JSON.parse(await fs.readFile(filename));
  // Reproduce the exact old-writer metadata, retaining the real resumed frame bytes.
  delete index.capture.version;
  index.capture.complete = false;
  index.capture.gaps = [{ code: "LIVE_CAPTURE_INCOMPLETE", from: 600, to: 1200 }];
  index.boundaryRevision = 2;
  const root = path.dirname(directory);
  for (const name of await fs.readdir(root)) if (/^[a-f0-9]{64}$/.test(name) && name !== key) {
    const file = path.join(root, name, "index.json"), prefix = JSON.parse(await fs.readFile(file));
    prefix.boundaryRevision = 1;
    await fs.writeFile(file, JSON.stringify(prefix));
  }
  const bytes = JSON.stringify(index);
  await fs.writeFile(filename, bytes);
  const replays = createReplayService({ logDir: f.directory });
  t.after(() => replays.close());
  const corrected = await replays.status(f.saved.id);
  assert.equal(corrected.index.capture.complete, true);
  assert.deepEqual(corrected.index.capture.gaps, []);
  assert.equal(corrected.index.capture.coverageCorrection.code, "LIVE_CAPTURE_COVERAGE_CORRECTED");
  assert.equal(await fs.readFile(filename, "utf8"), bytes);
  assert.equal(corrected.index.verified, false);
  replays.close();
  index.capture.gaps[0].from = 500;
  await fs.writeFile(filename, JSON.stringify(index));
  const missing = createReplayService({ logDir: f.directory });
  t.after(() => missing.close());
  assert.equal((await missing.status(f.saved.id)).index.capture.complete, false, "Unestablished coverage must remain a gap.");
  delete index.capture.gaps;
  await fs.writeFile(filename, JSON.stringify(index));
  const unknown = createReplayService({ logDir: f.directory });
  t.after(() => unknown.close());
  assert.equal((await unknown.status(f.saved.id)).index.capture.complete, false, "Unknown coverage must not withhold retained frames.");
  await fs.writeFile(filename, bytes);
  await fs.writeFile(path.join(directory, "truth-0.json.gz"), "corrupt");
  const corrupt = createReplayService({ logDir: f.directory });
  t.after(() => corrupt.close());
  assert.equal((await corrupt.status(f.saved.id)).index.capture.complete, false);
  await assert.rejects(corrupt.chunk(f.saved.id, "truth", 0), /integrity/);
});

test("live HTTP replay remains operator-only during play and opens immediately after concession", async t => {
  const directory = path.resolve(".test-work", "replay-live-http-" + crypto.randomUUID());
  const server = createGameServer({ logDir: directory, liveReplay: true });
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  t.after(async () => { await new Promise(resolve => server.close(resolve)); await fs.rm(directory, { recursive: true, force: true }); });
  const origin = `http://127.0.0.1:${server.address().port}`;
  const html = await (await fetch(origin + "/system.html")).text();
  const build = JSON.parse(html.match(/window.CBEAMS_BUILD=(\{.*?\});/)[1]);
  const request = (route, body, extra) => fetch(origin + route, { method: body ? "POST" : "GET",
    headers: { "Content-Type": "application/json", ...extra }, ...(body ? { body: JSON.stringify(body) } : {}) });
  const created = await (await request("/api/system/matches", { seed: 1573,
    controllers: { a: "external", b: "external" } }, { "X-Cbeams-Token": build.token })).json();
  assert.ok(created.matchId, JSON.stringify(created));
  const route = "/api/replays/" + created.matchId;
  await server.waitForLiveReplay();
  assert.equal((await request(route)).status, 403);
  const operator = await (await request(route, null, { "X-Cbeams-Token": build.token })).json();
  assert.equal(operator.status, "ready"); assert.equal(operator.index.completed, false);
  assert.equal((await request(route + "/chunks/truth/0")).status, 403);
  const own = "/api/system/matches/" + created.matchId;
  const auth = { Authorization: "Bearer " + created.players.a.token };
  const observation = await (await request(own, null, auth)).json();
  const result = await request(own + "/concede", { phase: observation.phase, turn: observation.turn }, auth);
  assert.equal(result.status, 200);
  const immediate = await (await request(route + "/generate", {})).json();
  assert.ok(["ready", "generating"].includes(immediate.status), JSON.stringify(immediate));
  if (immediate.status === "generating") assert.equal(immediate.phase, "live-persistence",
    "Opening immediately must wait for live persistence, not start redundant physics reconstruction.");
  await server.waitForLiveReplay();
  const ready = await (await request(route)).json();
  assert.equal(ready.status, "ready"); assert.equal(ready.index.completed, true);
  assert.equal(ready.index.capture.mode, "live");
  assert.equal((await request(route + "/chunks/truth/0")).status, 200);
});

test("live replay hooks share the host's single engine instance in either load order", async t => {
  const { promisify } = require("node:util"), execFile = promisify(require("node:child_process").execFile);
  const directory = path.resolve(".test-work", "replay-live-order-" + crypto.randomUUID());
  t.after(() => fs.rm(directory, { recursive: true, force: true }));
  const probe = async order => JSON.parse((await execFile(process.execPath,
    [path.join(__dirname, "helpers/live-replay-load-order.cjs"), order, path.join(directory, order)], { timeout: 30000 })).stdout);
  const plain = await probe("plain");
  assert.ok(plain.contacts > 0, "the fixture delivers contacts to captains");
  for (const order of ["hooks-first", "host-first"]) {
    const result = await probe(order);
    assert.deepEqual(result.duplicated, [], `${order}: no engine module is compiled twice`);
    assert.equal(result.combatCompiles, 1, `${order}: one combat-model instance`);
    assert.deepEqual(result.stale, [], `${order}: no captain contact is dated after the world clock`);
    assert.equal(result.digest, plain.digest, `${order}: captains receive exactly the plain single-instance evidence`);
  }
});
