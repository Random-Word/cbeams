"use strict";
const test = require("node:test"), assert = require("node:assert/strict");
const fs = require("node:fs/promises"), path = require("node:path"), { fork } = require("node:child_process");
const { writeSave, restoreSave, encodeSave, createBoundaryStore, VERSION, SCHEMA } = require("../boundary-store.cjs");
const State = require("../boundary-state.cjs");
const fixture = path.join(__dirname, "fixtures", "boundary-host.cjs");
const cleanups = new WeakMap();
async function directory(t, name) {
  const dir = path.join(__dirname, ".boundary-tests", `${name}-${process.pid}-${crypto.randomUUID()}`);
  await fs.mkdir(dir, { recursive: true, mode: 0o700 });
  cleanups.set(t, []);
  t.after(async () => {
    for (const close of cleanups.get(t)) await close();
    await fs.rm(dir, { recursive: true, force: true });
  });
  return dir;
}
function run(dir, env = {}) {
  const messages = [], child = fork(fixture, [dir], { env: { ...process.env, LIVE_REPLAY: "0", UNTIL: "60", ...env },
    stdio: ["ignore", "pipe", "pipe", "ipc"] });
  let output = "";
  child.stdout.on("data", chunk => { output += chunk; });
  child.stderr.on("data", chunk => { output += chunk; });
  child.on("message", message => messages.push(message));
  const done = new Promise((resolve, reject) => {
    child.once("error", reject);
    child.once("exit", (code, signal) => resolve({ code, signal, messages, output }));
  });
  return { child, messages, done };
}
test("save integrity rejects truncated and mixed bytes, and registered state restores once", async t => {
  const dir = await directory(t, "integrity");
  const shared = { sequence: 23 }, worldState = { time: 60, left: shared, right: shared,
    map: new Map([["pending", shared]]), set: new Set([shared]), clock: Infinity };
  const saved = await writeSave(dir, { version: VERSION, revision: 1, world: worldState }, 1);
  const restored = (await restoreSave(dir, saved)).world;
  assert.equal(restored.time, 60); assert.equal(restored.clock, Infinity);
  assert.equal(restored.left, restored.right); assert.equal(restored.map.get("pending"), restored.left);
  assert.equal([...restored.set][0], restored.left);
  const bytes = await fs.readFile(path.join(dir, saved.file));
  await fs.writeFile(path.join(dir, saved.file), bytes.subarray(0, -3));
  await assert.rejects(restoreSave(dir, saved), { code: "SAVE_CORRUPT" });
  await fs.writeFile(path.join(dir, saved.file), Buffer.alloc(bytes.length));
  await assert.rejects(restoreSave(dir, saved), { code: "SAVE_CORRUPT" });
  const unregister = State.register("test-tracker", { version: 1,
    exportState: world => ({ sequence: world.sequence }), importState: (world, state) => { world.sequence = state.sequence; } });
  t.after(unregister);
  const state = await State.capture({ sequence: 23 }), world = {};
  await State.restore(world, state);
  assert.equal(world.sequence, 23);
  await assert.rejects(State.restore({}, {}), { code: "SAVE_SCHEMA" });
});
test("mismatched manifest identity refuses and malformed retention metadata cannot delete another file", async t => {
  const dir = await directory(t, "metadata"), store = createBoundaryStore(dir), id = crypto.randomUUID();
  cleanups.get(t).push(() => store.close());
  const saved = { id }, state = { world: { time: 0 } };
  await store.publish(saved, state);
  const marker = path.join(dir, "retained-marker");
  await fs.writeFile(marker, "retained");
  saved.boundary.previous = { format: "cbeams-boundary-save", version: VERSION,
    file: "../../retained-marker" };
  assert.equal((await store.publish(saved, state)).retentionWarning, "SAVE_RETENTION_FAILED");
  assert.equal(await fs.readFile(marker, "utf8"), "retained");
  await fs.writeFile(path.join(dir, "matches", id + ".json"),
    JSON.stringify({ ...saved, id: crypto.randomUUID() }));
  await assert.rejects(store.read(id), { code: "SAVE_SCHEMA" });
});
for (const point of ["before-command-a", "after-command-a", "after-command-b",
  "before-save", "before-publication", "after-publication"])
  test(`fresh-process crash at ${point} resumes accepted state and durable receipts`, { timeout: 60000 }, async t => {
    const dir = await directory(t, point);
    const crashed = await run(dir, { CRASH_AT: point }).done;
    assert.equal(crashed.signal, "SIGKILL", crashed.output);
    const players = JSON.parse(await fs.readFile(path.join(dir, "players.json"), "utf8"));
    const before = JSON.parse(await fs.readFile(players.logPath, "utf8"));
    const accepted = before.history.filter(h => h.phase === "orders").length;
    if (point === "before-command-a") assert.equal(accepted, 0);
    else if (point === "after-command-a") assert.equal(accepted, 1);
    else assert.equal(accepted, 2);
    const resumed = await run(dir).done;
    assert.equal(resumed.code, 0, resumed.output);
    const end = resumed.messages.findLast(m => m.type === "boundary");
    assert.equal(end.time, 60); assert.equal(end.turn, 1);
    const saved = JSON.parse(await fs.readFile(players.logPath, "utf8"));
    assert.equal(saved.history.filter(h => h.phase === "orders").length, 2);
    assert.ok(saved.boundary.previous);
    assert.equal(saved.stateHash, `${players.matchId}:${saved.boundary.latest.revision}`);
    assert.equal(saved.devProof, undefined);
    assert.equal(await fs.stat(path.join(dir, "builds")).then(() => true, () => false), false);
  });
test("one live owner refuses a second host", { timeout: 60000 }, async t => {
  const dir = await directory(t, "owner");
  const first = run(dir, { UNTIL: "120", HOLD_READY: "1" });
  t.after(() => first.child.kill("SIGKILL"));
  await new Promise((resolve, reject) => {
    first.child.on("message", m => { if (m.type === "ready") resolve(); });
    first.child.once("error", reject);
  });
  const second = await run(dir).done;
  assert.equal(second.code, 1);
  assert.match(second.output, /STORE_LOCKED/);
  first.child.kill("SIGKILL");
  await first.done;
});
test("recorded provider result survives a fresh-process interruption without another invocation", { timeout: 60000 }, async t => {
  const dir = await directory(t, "provider");
  const crashed = await run(dir, { CRASH_AT: "provider-recorded", PROVIDER_TEST: "1" }).done;
  assert.equal(crashed.signal, "SIGKILL", crashed.output);
  const players = JSON.parse(await fs.readFile(path.join(dir, "players.json"), "utf8"));
  const sealed = JSON.parse(await fs.readFile(players.logPath, "utf8"));
  const journal = path.join(dir, "saves", players.matchId, `captains-${sealed.boundary.latest.revision}.jsonl`);
  assert.deepEqual(sealed.captainDecisions, []);
  await fs.appendFile(journal, "interrupted append with no newline");
  const calls = (await fs.readFile(path.join(dir, "provider-calls.jsonl"), "utf8")).trim().split("\n").map(JSON.parse);
  const resumed = await run(dir, { PROVIDER_TEST: "1" }).done;
  assert.equal(resumed.code, 0, resumed.output);
  const all = (await fs.readFile(path.join(dir, "provider-calls.jsonl"), "utf8")).trim().split("\n").map(JSON.parse);
  for (const call of calls) assert.equal(all.filter(row => row.time === call.time && row.ship === call.ship).length, 1);
  await assert.rejects(fs.stat(journal), { code: "ENOENT" });
});
test("recovery rejects a changed reflex delegation before invoking any provider", { timeout: 60000 }, async t => {
  const dir = await directory(t, "reflex-policy");
  const env = { BUILTIN_TEST: "1", PROVIDER_TEST: "1", CORE_REFLEXES: "1", BEAM_AT: "5" };
  const crashed = await run(dir, { ...env, CRASH_AT: "builtin-applied" }).done;
  assert.equal(crashed.signal, "SIGKILL", crashed.output);
  const players = JSON.parse(await fs.readFile(path.join(dir, "players.json"), "utf8"));
  const pending = JSON.parse(await fs.readFile(players.logPath, "utf8"));
  assert.deepEqual(pending.captainWindow, { coreReflexes: true, watchAbsentLocal: false });
  const calls = path.join(dir, "provider-calls.jsonl");
  const before = await fs.readFile(calls, "utf8").catch(error => {
    if (error.code !== "ENOENT") throw error;
    return "";
  });
  const resumed = await run(dir, { ...env, CORE_REFLEXES: "0" }).done;
  assert.equal(resumed.code, 1, resumed.output);
  assert.match(resumed.output, /"cause":"CAPTAIN_CONFIGURATION"/);
  assert.equal(await fs.readFile(calls, "utf8").catch(error => {
    if (error.code !== "ENOENT") throw error;
    return "";
  }), before);
  const retained = JSON.parse(await fs.readFile(players.logPath, "utf8"));
  assert.equal(retained.resolutionPending, true);
  assert.deepEqual(retained.boundary, pending.boundary);
});
test("old interrupted saves are rejected without changing the manifest or redispatching providers", { timeout: 60000 }, async t => {
  const env = { BUILTIN_TEST: "1", PROVIDER_TEST: "1", BEAM_AT: "5" };
  for (const storage of ["inline", "journal"]) {
    const dir = await directory(t, `legacy-interrupted-${storage}`);
    const first = await run(dir, { ...env, CRASH_AT: "provider-recorded" }).done;
    assert.equal(first.signal, "SIGKILL", first.output);
    const players = JSON.parse(await fs.readFile(path.join(dir, "players.json"), "utf8"));
    const legacy = JSON.parse(await fs.readFile(players.logPath, "utf8"));
    assert.equal(legacy.resolutionPending, true);
    const journal = path.join(dir, "saves", players.matchId, `captains-${legacy.boundary.latest.revision}.jsonl`);
    const journalBytes = await fs.readFile(journal, "utf8");
    legacy.schemaVersion = storage === "inline" ? 6 : 7;
    delete legacy.captainWindow;
    if (storage === "inline") {
      legacy.captainDecisions = JSON.parse(journalBytes.trim().slice(journalBytes.indexOf(" ") + 1));
      for (const decision of legacy.captainDecisions) delete decision.inboxAcknowledged;
      await fs.unlink(journal);
    }
    const manifest = JSON.stringify(legacy, null, 2) + "\n", calls = path.join(dir, "provider-calls.jsonl");
    await fs.writeFile(players.logPath, manifest);
    const priorCalls = await fs.readFile(calls, "utf8");
    const resumed = await run(dir, { ...env, CORE_REFLEXES: "1" }).done;
    assert.equal(resumed.code, 1, resumed.output);
    assert.match(resumed.output, new RegExp(`SAVE_SCHEMA.*boundary schema version ${legacy.schemaVersion}; supported version is ${SCHEMA}`));
    assert.equal(await fs.readFile(players.logPath, "utf8"), manifest);
    assert.equal(await fs.readFile(calls, "utf8"), priorCalls);
    if (storage === "journal") assert.equal(await fs.readFile(journal, "utf8"), journalBytes);
    else await assert.rejects(fs.stat(journal), { code: "ENOENT" });
  }
});
test("refusing an old sealed save releases the match before shutdown", { timeout: 60000 }, async t => {
  const dir = await directory(t, "legacy-release");
  const crashed = await run(dir, { CRASH_AT: "after-command-a" }).done;
  assert.equal(crashed.signal, "SIGKILL", crashed.output);
  const players = JSON.parse(await fs.readFile(path.join(dir, "players.json"), "utf8"));
  const legacy = JSON.parse(await fs.readFile(players.logPath, "utf8"));
  const manifest = JSON.stringify({ ...legacy, schemaVersion: 7 });
  await fs.writeFile(players.logPath, manifest);
  const service = require("../system-service.cjs").createSystemService({ logDir: dir, liveReplay: false });
  cleanups.get(t).push(() => service.close());
  await assert.rejects(service.request(players.matchId, players.players.a.token, ""),
    { code: "SAVE_SCHEMA", status: 409, foundVersion: 7, supportedVersion: SCHEMA });
  await fs.writeFile(players.logPath, JSON.stringify(legacy));
  const otherHost = createBoundaryStore(dir);
  const { saved } = await otherHost.read(players.matchId);
  cleanups.get(t).push(() => otherHost.close());
  assert.equal(saved.schemaVersion, SCHEMA);
});
test("clean old manifests are rejected before the state is read", { timeout: 60000 }, async t => {
  const dir = await directory(t, "legacy-clean");
  const initial = await run(dir, { CRASH_AT: "before-command-a" }).done;
  assert.equal(initial.signal, "SIGKILL", initial.output);
  const players = JSON.parse(await fs.readFile(path.join(dir, "players.json"), "utf8"));
  const legacy = JSON.parse(await fs.readFile(players.logPath, "utf8"));
  const store = createBoundaryStore(dir);
  cleanups.get(t).push(() => store.close());
  for (const foundVersion of [6, 7, 8]) {
    const manifest = JSON.stringify({ ...legacy, schemaVersion: foundVersion, boundary: null });
    await fs.writeFile(players.logPath, manifest);
    await assert.rejects(store.read(players.matchId), { code: "SAVE_SCHEMA", foundVersion, supportedVersion: SCHEMA,
      message: new RegExp(`boundary schema version ${foundVersion}; supported version is ${SCHEMA}`) });
    assert.equal(await fs.readFile(players.logPath, "utf8"), manifest);
  }
});
test("the current manifest is durable before a provider result is recorded", { timeout: 60000 }, async t => {
  const dir = await directory(t, "provider-schema");
  const env = { PROVIDER_TEST: "1" };
  const first = await run(dir, { ...env, CRASH_AT: "before-command-a" }).done;
  assert.equal(first.signal, "SIGKILL", first.output);
  const players = JSON.parse(await fs.readFile(path.join(dir, "players.json"), "utf8"));
  const legacy = JSON.parse(await fs.readFile(players.logPath, "utf8"));
  assert.ok(!legacy.resolutionPending);
  const resumed = await run(dir, { ...env, CHECK_PROVIDER_SCHEMA: "1", CRASH_AT: "provider-recorded" }).done;
  assert.equal(resumed.signal, "SIGKILL", resumed.output);
  const provider = resumed.messages.find(message => message.type === "provider-schema");
  assert.deepEqual(provider, { type: "provider-schema", schema: SCHEMA, pending: true });
  const upgraded = JSON.parse(await fs.readFile(players.logPath, "utf8"));
  assert.equal(upgraded.schemaVersion, SCHEMA);
  const journal = path.join(dir, "saves", players.matchId, `captains-${upgraded.boundary.latest.revision}.jsonl`);
  assert.ok((await fs.stat(journal)).size > 0);
  const completed = await run(dir, env).done;
  assert.equal(completed.code, 0, completed.output);
  const all = (await fs.readFile(path.join(dir, "provider-calls.jsonl"), "utf8")).trim().split("\n");
  assert.equal(new Set(all).size, all.length, "the appended receipt was not dispatched again");
});
test("recovery rejects a wrapper that would replace the sealed watch-absent local route", { timeout: 60000 }, async t => {
  const dir = await directory(t, "watch-absent-policy");
  const first = await run(dir, { OFFICER_ADAPTER: "direct", CRASH_AT: "before-publication" }).done;
  assert.equal(first.signal, "SIGKILL", first.output);
  assert.ok(first.messages.some(message => message.type === "watch-absent-reviewed" && message.local), first.output);
  const players = JSON.parse(await fs.readFile(path.join(dir, "players.json"), "utf8"));
  const before = JSON.parse(await fs.readFile(players.logPath, "utf8"));
  assert.deepEqual(before.captainWindow, { coreReflexes: true, watchAbsentLocal: true });
  const resumed = await run(dir, { OFFICER_ADAPTER: "wrapped" }).done;
  assert.equal(resumed.code, 1, resumed.output);
  assert.match(resumed.output, /"cause":"CAPTAIN_CONFIGURATION"/);
  await assert.rejects(fs.stat(path.join(dir, "wrapper-calls.jsonl")), { code: "ENOENT" });
  const retained = JSON.parse(await fs.readFile(players.logPath, "utf8"));
  assert.deepEqual(retained.boundary, before.boundary);
  assert.deepEqual(retained.captainWindow, before.captainWindow);
  assert.ok(!(await fs.readdir(path.join(dir, "saves", players.matchId))).some(name => name.startsWith("captains-")));
});
test("a fresh process regenerates applied builtin captain results from the sealed boundary", { timeout: 60000 }, async t => {
  const interrupted = await directory(t, "builtin-interrupted"), continuous = await directory(t, "builtin-continuous");
  const crashed = await run(interrupted, { CRASH_AT: "builtin-applied", BUILTIN_TEST: "1" }).done;
  assert.equal(crashed.signal, "SIGKILL", crashed.output);
  async function saved(dir) {
    const players = JSON.parse(await fs.readFile(path.join(dir, "players.json"), "utf8"));
    const manifest = JSON.parse(await fs.readFile(players.logPath, "utf8"));
    return { manifest, directory: path.join(dir, "saves", players.matchId) };
  }
  const pending = await saved(interrupted);
  assert.equal(pending.manifest.resolutionPending, true);
  assert.deepEqual(pending.manifest.captainDecisions, []);
  assert.ok(!(await fs.readdir(pending.directory)).some(name => name.startsWith("captains-")));
  const [resumed, uninterrupted] = await Promise.all([
    run(interrupted, { BUILTIN_TEST: "1" }).done, run(continuous, { BUILTIN_TEST: "1" }).done,
  ]);
  assert.equal(resumed.code, 0, resumed.output);
  assert.equal(uninterrupted.code, 0, uninterrupted.output);
  assert.ok(!resumed.messages.some(message => message.point === "provider-recorded"));
  const read = async dir => {
    const { manifest, directory } = await saved(dir);
    return restoreSave(directory, manifest.boundary.latest);
  };
  const [actual, expected] = await Promise.all([read(interrupted), read(continuous)]);
  assert.ok(actual.world.captainLog.some(entry => entry.decision.actionId === "hold-site-fire" &&
    entry.effectiveTransition?.writeEffect === "changed"));
  assert.deepEqual(actual.world, expected.world);
  assert.deepEqual(actual.native, expected.native);
});
test("reads and own receipts remain on the accepted view during a provider wait", { timeout: 60000 }, async t => {
  const dir = await directory(t, "views");
  const { atomicJSON } = require("../durable-store.cjs");
  const { createSystemService } = require("../system-service.cjs");
  let release, reached;
  const gate = new Promise(resolve => { release = resolve; }), invoked = new Promise(resolve => { reached = resolve; });
  const service = createSystemService({ logDir: dir, atomicJSON, liveReplay: false,
    captainStrategy: { id: "wait-fixture", version: "1", async decide() {
      reached(); await gate; return { kind: "continue", confidence: .7 };
    } } });
  cleanups.get(t).push(async () => { release(); await service.close(); });
  const made = await service.create({ budget: 25, seed: 1573, relicSeed: 73, controllers: { a: "external", b: "external" } });
  const call = (side, action = "", body) => service.request(made.matchId, made.players[side].token, action, body);
  for (const side of ["a", "b"]) await call(side, "deploy", { plan: (await call(side)).plan });
  const before = await call("a");
  for (const side of ["a", "b"]) {
    const view = await call(side);
    await call(side, "orders", { turn: view.turn, command: { duration: 60, continue: view.own.map(s => s.id), groups: [] } });
  }
  await invoked;
  const during = await call("a");
  assert.equal(during.resolving, true); assert.equal(during.time, before.time);
  assert.deepEqual(during.own, before.own);
  assert.equal((await call("a", "receipt", { action: "orders", turn: before.turn })).accepted, true);
  await assert.rejects(call("a", "orders", { turn: before.turn, command: { duration: 120, continue: before.own.map(s => s.id), groups: [] } }),
    { code: "TURN_RESOLVING" });
  release();
  await service.close();
});
test("fresh-process native save restores RNG, histories and guidance without a flight journal", { timeout: 60000 }, async t => {
  const dir = await directory(t, "native"), S = require("../system-model.js"), Battle = require("../system-battle.js");
  const world = S.create(1573, 73, { budget: 25 });
  for (const side of ["a", "b"]) S.deploy(world, side, S.observe(world, side).plan);
  const hull = world.ships[0], plot = { mode: "sequence", captainFlightLock: "until-pass",
    legs: [{ mode: "burn", heading: 0, power: .1, duration: 5 }, { mode: "coast", duration: 5 }] };
  S.applyCommands(world, "a", { groups: [{ shipIds: [hull.id], flight: plot }] }, { assess: false });
  await Battle.enter(world, S, [[world.ships[0].id, world.ships.at(-1).id]]);
  await Battle.advance(world, S, 1);
  assert.equal(world.mode, "tactical");
  assert.equal(world.engagement.journal, undefined);
  const native = await S.exportRuntime(world);
  assert.equal(native.runner.version, 2);
  assert.equal(Object.hasOwn(world.engagement.config, "moduleHistories"), false, "entry seed is not live SYSTEM state");
  // Version 2 checkpoints store physical history in the runner state, not the entry config.
  assert.equal(Object.hasOwn(native.runner.config, "moduleHistories"), false);
  const view = Battle.saveView(world, native);
  assert.equal(Object.hasOwn(view.engagement.config, "moduleHistories"), false);
  const ref = await writeSave(dir, encodeSave({ world: view, native }, 1), 1);
  assert.equal(ref.version, VERSION);
  const { stdout } = await require("node:util").promisify(require("node:child_process").execFile)(process.execPath,
    [path.join(__dirname, "fixtures", "native-boundary-host.cjs"), dir, JSON.stringify(ref)],
    { timeout: 60000, maxBuffer: 8192 });
  const cold = await restoreSave(dir, JSON.parse(stdout));
  const saved = await restoreSave(dir, ref), restored = saved.world;
  await S.restoreRuntime(restored, saved.native);
  const restoredHull = restored.ships.find(s => s.id === hull.id);
  assert.equal(restoredHull.flight.captainFlightLock, "until-pass");
  assert.equal(require("../play-commands.js").captainFlightLocked(restoredHull, restored.time), true);
  t.after(() => { Battle.discard(world); Battle.discard(restored); });
  await Battle.advance(world, S, 1); await Battle.advance(restored, S, 1);
  assert.deepEqual(S.observe(restored, "a"), S.observe(world, "a"));
  assert.deepEqual((await S.exportRuntime(restored)).runner, (await S.exportRuntime(world)).runner);
  assert.deepEqual(S.observe(cold.world, "a"), S.observe(world, "a"));
  assert.deepEqual(S.observe(cold.world, "b"), S.observe(world, "b"));
  assert.deepEqual(cold.native, await S.exportRuntime(world));
});
test("fresh-process save keeps contact bubbles and in-flight inter-bubble reports", { timeout: 60000 }, async t => {
  const dir = await directory(t, "bubbles"), S = require("../system-model.js"), Battle = require("../system-battle.js");
  const Fleet = require("../fleet-intelligence.js"), Codec = require("../combat-checkpoint.js");
  const world = S.create(1573, 73);
  for (const side of ["a", "b"]) S.deploy(world, side, S.observe(world, side).plan);
  const origin = world.ships[0];
  world.ships.filter(s => s.side === "a").forEach((s, i) => Object.assign(s,
    { x: origin.x + (i < 3 ? 0 : 600000) + 2000 * (i % 3), y: origin.y, vx: 0, vy: 0, layer: origin.layer }));
  world.ships.filter(s => s.side === "b").forEach((s, i) => Object.assign(s,
    { x: origin.x + 3000 + 1000 * i, y: origin.y + 2000, vx: 0, vy: 0, layer: origin.layer }));
  for (const s of world.ships) delete s.receivedIntel;
  delete world.contactBubbles; Fleet.settleBubbles(world);
  await Battle.enter(world, S, [world.ships.map(s => s.id)]);
  t.after(() => Battle.discard(world));
  await Battle.advance(world, S, 2);
  const groups = world.contactBubbles.groups.map(g => g.members.map(i => world.contactBubbles.ids[i]));
  assert.ok(groups.filter(g => g.every(id => id.startsWith("a-"))).length >= 2, JSON.stringify(groups));
  const native = await S.exportRuntime(world);
  const inFlight = Codec.unpack(native.runner.state, v => ({ checkpoint: () => v })).pending
    .filter(m => m.sentAt !== undefined && m.deliveredAt > world.time && m.deliveredAt <= world.time + 1 && /^a-[456]$/.test(m.receiverId));
  assert.ok(inFlight.length, "expected inter-bubble reports delivered after the save");
  const ref = await writeSave(dir, { version: VERSION, revision: 1, world, native }, 1);
  const { stdout } = await require("node:util").promisify(require("node:child_process").execFile)(process.execPath,
    [path.join(__dirname, "fixtures", "native-boundary-host.cjs"), dir, JSON.stringify(ref)],
    { timeout: 60000, maxBuffer: 8192 });
  const cold = await restoreSave(dir, JSON.parse(stdout));
  await Battle.advance(world, S, 1);
  for (const side of ["a", "b"]) assert.deepEqual(S.observe(cold.world, side), S.observe(world, side));
  assert.deepEqual(cold.world.contactBubbles, world.contactBubbles);
  assert.deepEqual(cold.world.fleetRadio, world.fleetRadio);
  assert.deepEqual(cold.native, await S.exportRuntime(world));
});
test("accepted replay publishes without proofs and restart preserves complete capture", { timeout: 60000 }, async t => {
  const dir = await directory(t, "replay");
  const { atomicJSON } = require("../durable-store.cjs");
  const { createSystemService } = require("../system-service.cjs");
  const service = createSystemService({ logDir: dir, atomicJSON });
  cleanups.get(t).push(() => service.close());
  const made = await service.create({ budget: 25, seed: 1573, relicSeed: 73, controllers: { a: "external", b: "external" } });
  await service.waitForLiveReplay();
  const replay = require("../replay-service.cjs").createReplayService({ logDir: dir });
  const captured = await replay.status(made.matchId);
  assert.equal(captured.status, "ready");
  assert.equal(captured.index.verified, false);
  assert.equal(captured.index.capture.mode, "live");
  replay.close(); await service.close();
  const restarted = createSystemService({ logDir: dir, atomicJSON });
  cleanups.get(t).push(() => restarted.close());
  for (const side of ["a", "b"]) {
    const view = await restarted.request(made.matchId, made.players[side].token, "");
    await restarted.request(made.matchId, made.players[side].token, "deploy", { plan: view.plan });
  }
  await restarted.waitForLiveReplay();
  const resumedReplay = require("../replay-service.cjs").createReplayService({ logDir: dir });
  const resumed = await resumedReplay.status(made.matchId);
  assert.equal(resumed.status, "ready");
  assert.equal(resumed.index.capture.complete, true);
  assert.deepEqual(resumed.index.capture.gaps, []);
  resumedReplay.close(); await restarted.close();
});
test("a v21 boundary records and restores the explicit match version", async t => {
  const dir = await directory(t, "rules-v21");
  const { createSystemService } = require("../system-service.cjs");
  const host = createSystemService({ logDir: dir, liveReplay: false });
  cleanups.get(t).push(() => host.close());
  const made = await host.create({ rulesVersion: 21, scenario: "skirmish-v2",
    controllers: { a: "external", b: "external" } });
  await host.close();
  const store = createBoundaryStore(dir);
  cleanups.get(t).push(() => store.close());
  const { saved, state } = await store.read(made.matchId);
  await store.close();
  assert.equal(saved.objectiveOptions.rulesVersion, 21);
  assert.equal(state.world.rulesVersion, 21);
  const restarted = createSystemService({ logDir: dir, liveReplay: false });
  cleanups.get(t).push(() => restarted.close());
  const view = await restarted.request(made.matchId, made.players.a.token, "");
  assert.equal(view.rules.version, 21);
  assert.equal(view.rules.fusePolicy, "strike-armed-v1");
  assert.equal(view.scenario.id, "skirmish-v2");
});
test("cold restore rejects an explicitly unsupported saved rules version and releases ownership", async t => {
  const dir = await directory(t, "future-rules");
  const { createSystemService } = require("../system-service.cjs");
  const host = createSystemService({ logDir: dir, liveReplay: false });
  cleanups.get(t).push(() => host.close());
  const made = await host.create({ rulesVersion: 21 });
  await host.close();
  const store = createBoundaryStore(dir);
  cleanups.get(t).push(() => store.close());
  const { saved, state } = await store.read(made.matchId);
  state.world.rules.version = state.world.rulesVersion = 2200;
  await store.publish(saved, state);
  await store.close();
  const restarted = createSystemService({ logDir: dir, liveReplay: false });
  cleanups.get(t).push(() => restarted.close());
  await assert.rejects(restarted.request(made.matchId, made.players.a.token, ""), {
    status: 409, code: "SAVE_SCHEMA", message: /Unsupported saved rules version 2200/,
  });
  assert.equal((await store.read(made.matchId)).state.world.rulesVersion, 2200);
});
for (const point of ["before-publication", "after-publication"])
  test(`publication failure ${point} never loses commands or repeats an accepted window`, { timeout: 60000 }, async t => {
    const dir = await directory(t, point + "-failure");
    const { atomicJSON } = require("../durable-store.cjs");
    const { createSystemService } = require("../system-service.cjs");
    let armed = false;
    const service = createSystemService({ logDir: dir, atomicJSON, liveReplay: false,
      saveFault(stage) {
        if (armed && stage === point) {
          armed = false;
          throw Object.assign(new Error("Injected save publication failure."), { code: "SAVE_INJECTED" });
        }
      } });
    cleanups.get(t).push(() => service.close());
    const made = await service.create({ budget: 25, seed: 1573, relicSeed: 73, controllers: { a: "external", b: "external" } });
    const call = (side, action = "", body) => service.request(made.matchId, made.players[side].token, action, body);
    for (const side of ["a", "b"]) await call(side, "deploy", { plan: (await call(side)).plan });
    armed = true;
    for (const side of ["a", "b"]) {
      const view = await call(side);
      await call(side, "orders", { turn: view.turn, command: { duration: 60, continue: view.own.map(s => s.id), groups: [] } });
    }
    async function settled() {
      const deadline = Date.now() + 45000;
      while (Date.now() < deadline) {
        const view = await call("a");
        if (!view.resolving && view.saved) return view;
        await new Promise(resolve => setTimeout(resolve, 10));
      }
      assert.fail("Accepted-boundary resolution did not settle.");
    }
    let view = await settled();
    assert.equal((await call("a", "receipt", { action: "orders", turn: 0 })).accepted, true);
    assert.equal((await call("b", "receipt", { action: "orders", turn: 0 })).accepted, true);
    if (point === "before-publication") {
      assert.equal(view.time, 0); assert.equal(view.operatorPaused, true);
      await service.clearOperatorPause(made.matchId, { code: "TRANSITION_FAILED", turn: 0 });
      view = await settled();
    } else assert.equal(view.transitionFailure.code, "SAVE_ACK_UNCERTAIN");
    assert.equal(view.time, 60); assert.equal(view.turn, 1);
    await service.close();
    const restarted = createSystemService({ logDir: dir, atomicJSON, liveReplay: false });
    cleanups.get(t).push(() => restarted.close());
    const restored = await restarted.request(made.matchId, made.players.a.token, "");
    assert.equal(restored.time, 60); assert.equal(restored.turn, 1);
    assert.equal((await restarted.request(made.matchId, made.players.a.token, "receipt",
      { action: "orders", turn: 0 })).accepted, true);
    const history = await restarted.request(made.matchId, made.players.a.token, "history", {});
    assert.ok(history.samples.some(row => row.availableAt === 60), "history publishes the new accepted view, not the cached old view");
  });

test("a crash during the background save resumes from the last durable boundary after players observed the new one", { timeout: 60000 }, async t => {
  const dir = await directory(t, "background-crash");
  const crashed = await run(dir, { CRASH_AT: "before-publication", OBSERVE_BEFORE_CRASH: "1", UNTIL: "120" }).done;
  assert.equal(crashed.signal, "SIGKILL", crashed.output);
  const observed = crashed.messages.find(m => m.type === "observed-before-crash");
  assert.ok(observed, crashed.output);
  assert.equal(observed.time, 60); assert.equal(observed.turn, 1);
  assert.equal(observed.saved, false);
  assert.equal(observed.save.state, "saving");
  assert.equal(observed.boundaryRevision, observed.save.acceptedRevision);
  assert.equal(observed.save.durableRevision, observed.save.acceptedRevision - 1);
  const players = JSON.parse(await fs.readFile(path.join(dir, "players.json"), "utf8"));
  const durable = JSON.parse(await fs.readFile(players.logPath, "utf8"));
  assert.equal(durable.time, 0); assert.equal(durable.resolutionPending, true);
  assert.equal(durable.boundary.latest.revision, observed.save.durableRevision);
  const resumed = await run(dir).done;
  assert.equal(resumed.code, 0, resumed.output);
  const end = resumed.messages.findLast(m => m.type === "boundary");
  assert.equal(end.time, 60); assert.equal(end.turn, 1);
  const saved = JSON.parse(await fs.readFile(players.logPath, "utf8"));
  assert.equal(saved.time, 60); assert.equal(saved.resolutionPending, undefined);
  assert.equal(saved.history.filter(h => h.phase === "orders").length, 2);
});
for (const outcome of ["completes", "fails"])
  test(`the save fence holds seals and the next resolution until the background save ${outcome}`, { timeout: 60000 }, async t => {
    const dir = await directory(t, "fence-" + outcome);
    const { atomicJSON } = require("../durable-store.cjs");
    const { createSystemService } = require("../system-service.cjs");
    let armed = false, release, reached;
    const gate = new Promise(resolve => { release = resolve; }), held = new Promise(resolve => { reached = resolve; });
    const service = createSystemService({ logDir: dir, atomicJSON, liveReplay: false,
      async saveFault(stage) {
        if (!armed || stage !== "before-publication") return;
        armed = false; reached(); await gate;
        if (outcome === "fails") throw Object.assign(new Error("Injected background save failure."), { code: "SAVE_INJECTED" });
      } });
    cleanups.get(t).push(async () => { release(); await service.close(); });
    const made = await service.create({ budget: 25, seed: 1573, relicSeed: 73, controllers: { a: "external", b: "external" } });
    const call = (side, action = "", body) => service.request(made.matchId, made.players[side].token, action, body);
    for (const side of ["a", "b"]) await call(side, "deploy", { plan: (await call(side)).plan });
    const order = view => ({ turn: view.turn, command: { duration: 60, continue: view.own.map(s => s.id), groups: [] } });
    armed = true;
    for (const side of ["a", "b"]) await call(side, "orders", order(await call(side)));
    await held;
    let view;
    while ((view = await call("a")).resolving) await new Promise(resolve => setTimeout(resolve, 5));
    // The new boundary is observable while its save is still incomplete.
    assert.equal(view.time, 60); assert.equal(view.saved, false);
    const status = service.saveStatus(made.matchId);
    assert.equal(status.state, "saving");
    assert.equal(status.acceptedRevision, status.durableRevision + 1);
    assert.equal(view.boundaryRevision, status.acceptedRevision);
    let settled = 0;
    const views = { a: view, b: await call("b") };
    const seals = ["a", "b"].map(side => call(side, "orders", order(views[side])).then(value => { settled++; return value; },
      error => { settled++; throw error; }));
    seals.forEach(seal => seal.catch(() => {}));
    await new Promise(resolve => setTimeout(resolve, 150));
    assert.equal(settled, 0, "no seal is acknowledged before the observed boundary is durable");
    const during = await call("a");
    assert.equal(during.time, 60); assert.ok(!during.resolving);
    assert.equal(service.saveStatus(made.matchId).state, "saving");
    release();
    if (outcome === "completes") {
      await Promise.all(seals);
      assert.equal(service.saveStatus(made.matchId).durableRevision, status.acceptedRevision);
      let next;
      while ((next = await call("a")).resolving || !next.saved) await new Promise(resolve => setTimeout(resolve, 5));
      assert.equal(next.time, 120); assert.equal(next.turn, 2);
      return;
    }
    for (const seal of seals) await assert.rejects(seal, { code: "OPERATOR_PAUSED" });
    const failed = service.saveStatus(made.matchId);
    assert.equal(failed.state, "failed");
    assert.equal(failed.lastFailure.code, "SAVE_INJECTED");
    assert.equal(failed.acceptedRevision, status.durableRevision);
    assert.equal(failed.durableRevision, status.durableRevision);
    const restored = await call("a");
    assert.equal(restored.time, 0); assert.equal(restored.saved, true); assert.equal(restored.operatorPaused, true);
    assert.equal(restored.transitionFailure.cause, "SAVE_INJECTED");
    assert.equal(service.operatorFailureStatus(made.matchId).recorded >= 1 ||
      !!service.operatorFailureStatus(made.matchId), true);
    await service.clearOperatorPause(made.matchId, { code: "TRANSITION_FAILED", turn: 0 });
    let rerun;
    while ((rerun = await call("a")).resolving || !rerun.saved) await new Promise(resolve => setTimeout(resolve, 5));
    assert.equal(rerun.time, 60); assert.equal(rerun.turn, 1);
    assert.equal(service.saveStatus(made.matchId).state, "durable");
  });

test("payload versions 2 and 3 are rejected before decoding", async t => {
  const dir = await directory(t, "legacy-payload");
  const ref = await writeSave(dir, { world: { time: 0 } }, 1);
  const file = path.join(dir, ref.file), bytes = await fs.readFile(file);
  for (const foundVersion of [2, 3]) {
    await assert.rejects(restoreSave(dir, { ...ref, version: foundVersion, file: "must-not-read" }),
      { code: "SAVE_SCHEMA", foundVersion, supportedVersion: 4,
        message: new RegExp(`boundary payload version ${foundVersion}; supported version is 4`) });
  }
  assert.deepEqual(await fs.readFile(file), bytes);
});
