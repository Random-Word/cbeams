"use strict";
require("../dev-flags.cjs").setDevFlags({ metrics: true });
const test = require("node:test"), assert = require("node:assert/strict"), fs = require("node:fs/promises"), path = require("node:path");
const S = require("../system-model.js"), B = require("../system-battle.js"), C = require("../combat-model.js");
const { createTruthLedger } = require("../truth-ledger-store.cjs"), { query, readLedger, cli } = require("../truth-ledger.cjs");
const { hashJSON } = require("../json-hash.cjs"), { world } = require("./helpers/truth-fixture.cjs");
const id = "00000000-0000-0000-0000-000000000001";
async function directory(t) {
  const root = path.resolve(".test-work"); await fs.mkdir(root, { recursive: true });
  const dir = await fs.mkdtemp(path.join(root, "truth-"));
  return dir;
}
test("ordinary tactical truth is out-of-band: identical full world/native hashes and private observations on/off", { timeout: 30000 }, async t => {
  const dir = await directory(t), store = createTruthLedger({ logDir: dir, config: true });
  t.after(async () => { await store.close(); await fs.rm(dir, { recursive: true, force: true }); });
  const sink = store.open({ matchId: id, buildId: "test-source", seed: 1573, scenario: "small-tactical" });
  const off = world({ tactical: true }), on = S.clone(off);
  S.attachTruthLedger(on, sink);
  sink.accept(on);
  for (const w of [off, on]) {
    await B.enter(w, S, [["a-1", "b-1"]]);
    if (w === on) sink.begin(w.turn, w.time);
    await S.advance(w, 60);
    if (w === on) sink.accept(w);
  }
  assert.equal(hashJSON(on), hashJSON(off));
  assert.deepEqual(S.observe(on, "a"), S.observe(off, "a"));
  assert.deepEqual(S.observe(on, "b"), S.observe(off, "b"));
  assert.equal(hashJSON(await S.exportRuntime(on)), hashJSON(await S.exportRuntime(off)));
  assert.equal(JSON.stringify(on).includes("truth-ledger"), false);
  await store.flush();
  assert.equal(store.status(id).error, null);
  const ledger = path.join(dir, "truth", id), summary = await query(ledger, "summary");
  assert.ok(summary.sides.reduce((n, r) => n + r.fired, 0) > 0, JSON.stringify(summary.sides));
  const shots = await query(ledger, "shots", { limit: 1 });
  assert.equal(shots.rows.length, 1); assert.ok(shots.truncated > 0);
  assert.ok(shots.rows[0].truthTarget);
  assert.ok(shots.rows[0].resolution);
  assert.ok(Number.isFinite(shots.rows[0].resolution.missDistance));
  const state = await query(ledger, "state", { at: 9.2, hull: "a-1" });
  assert.equal(state.interpolated, false); assert.ok(Number.isFinite(state.sampleTime));
  assert.ok(state.rows.every(m => m.hullId === "a-1"));
  const files = await fs.readdir(ledger);
  assert.ok(files.some(n => n.endsWith(".jsonl.gz")));
  const row = (await query(ledger, "timeline", { kind: "fire", limit: 1 })).rows[0];
  assert.ok(row.pulseId); assert.equal(row.acceptance, "execution-accepted");
});
test("truth survives diagnostic I/O failure and capacity overflow without changing engine state", { timeout: 30000 }, async t => {
  const dir = await directory(t), blocked = path.join(dir, "not-a-directory");
  await fs.writeFile(blocked, "fixture");
  const errors = [], store = createTruthLedger({ logDir: dir, config: { dir: blocked }, onError: e => errors.push(e) });
  let capped, bounded;
  t.after(async () => {
    try { await Promise.all([store.close(), capped?.close(), bounded?.close()]); }
    finally { await fs.rm(dir, { recursive: true, force: true }); }
  });
  const sink = store.open({ matchId: id }), w = world();
  const before = hashJSON(w); sink.accept(w);
  await store.flush();
  assert.equal(hashJSON(w), before);
  assert.equal(store.status(id).state, "failed"); assert.equal(errors.length, 1);
  const off = S.clone(w);
  S.attachTruthLedger(w, sink);
  await S.advance(w, 60); await S.advance(off, 60);
  assert.equal(hashJSON(w), hashJSON(off));
  await store.close();
  capped = createTruthLedger({ logDir: dir, config: { maxQueuedRecords: 1 }, onError: e => errors.push(e) });
  const cap = capped.open({ matchId: id }); cap.event(0, "test"); cap.event(1, "test");
  assert.equal(capped.status(id).error.code, "TRUTH_QUEUE_CAPACITY");
  await capped.close();
  assert.equal(hashJSON(w), hashJSON(off));
  const capacityErrors = [];
  bounded = createTruthLedger({ logDir: dir, config: true, onError: e => capacityErrors.push(e) });
  let declined;
  for (let i = 0; i < 300; i++) if (!bounded.open({ matchId: `bounded-${i}` })) declined = `bounded-${i}`;
  assert.ok(declined); assert.equal(bounded.status(declined).error.code, "TRUTH_MATCH_CAPACITY");
  assert.equal(capacityErrors.length, 1);
  await bounded.close();
});
test("coarse native seams report skipped cadence ticks and nearest real state rather than invented samples", { timeout: 30000 }, async t => {
  const dir = await directory(t), store = createTruthLedger({ logDir: dir, config: true });
  t.after(async () => { await store.close(); await fs.rm(dir, { recursive: true, force: true }); });
  const sink = store.open({ matchId: id }), w = world();
  S.attachTruthLedger(w, sink); sink.accept(w);
  S.moveShips(w, 30); S.afterStep(w, 30);
  S.moveShips(w, 30); S.afterStep(w, 30);
  sink.accept(w); await store.flush();
  const ledger = path.join(dir, "truth", id), samples = [];
  for await (const r of readLedger(ledger)) if (r.kind === "state" && r.reason === "cadence") samples.push(r);
  assert.ok(samples.some(r => r.scheduledAt === 10 && r.time === 30 && r.skippedTicks === 2));
  const nearest = await query(ledger, "state", { at: 20 });
  assert.equal(nearest.sampleTime, 30); assert.equal(nearest.deltaSeconds, 10); assert.equal(nearest.interpolated, false);
});
test("coalesced boundary writes retain every sample and expose only opt-in batch profiling", { timeout: 30000 }, async t => {
  const dir = await directory(t), store = createTruthLedger({ logDir: dir, config: true, profile: true });
  t.after(async () => { await store.close(); await fs.rm(dir, { recursive: true, force: true }); });
  const sink = store.open({ matchId: id }), w = world();
  for (const time of [0, 1, 2]) { w.time = time; sink.accept(w); }
  await store.flush();
  const status = store.status(id), times = [];
  assert.equal(status.segments, 1);
  for await (const r of readLedger(path.join(dir, "truth", id))) if (r.kind === "state") times.push(r.time);
  assert.deepEqual(times, [0, 1, 2]);
  assert.equal(status.profile.batches, 1); assert.equal(status.profile.records, 3);
});
test("real pulse interception records damage, shield absorption and module loss without changing finite-study output", { timeout: 30000 }, async t => {
  const dir = await directory(t), store = createTruthLedger({ logDir: dir, config: true });
  t.after(async () => { await store.close(); await fs.rm(dir, { recursive: true, force: true }); });
  const sink = store.open({ matchId: id }), config = C.createScenario("shield-saturation");
  const off = C.runScenario(config);
  const on = C.runScenario(config, { onTruthEvent(type, at, details, bodies) {
    sink.combat(at, type, details, bodies);
  } });
  assert.equal(hashJSON(on), hashJSON(off));
  await store.flush();
  const hits = await query(path.join(dir, "truth", id), "timeline", { kind: "hit,shield,module-damage", limit: 10000 });
  assert.ok(hits.rows.some(r => r.type === "hit"));
  assert.ok(hits.rows.some(r => r.type === "shield" && r.energy > 0));
  const harm = hits.rows.filter(r => r.type === "module-damage");
  assert.ok(harm.length); assert.ok(harm.every(r => r.moduleId && r.damage > 0 && r.incidence));
  const receipts = on.events.filter(e => e.type === "light-received");
  assert.ok(hits.rows.filter(r => r.type === "hit").every(hit =>
    receipts.some(r => r.time === hit.time && r.bodyId === hit.bodyId && r.energy === hit.energy)));
  const losses = await query(path.join(dir, "truth", id), "losses");
  assert.ok(losses.rows.some(r => r.type === "module-destroyed" && r.moduleId));
  const shots = await query(path.join(dir, "truth", id), "shots", { limit: 10000 });
  assert.equal(shots.total, on.events.filter(e => e.type === "fire").length);
  assert.ok(shots.rows.some(r => r.hits.some(h => h.targetId && h.energy > 0)));
  const firstTime = shots.rows[0].time;
  const window = await query(path.join(dir, "truth", id), "shots", { from: firstTime, to: firstTime, limit: 10000 });
  assert.ok(window.rows.some(r => Number.isFinite(r.resolution?.missDistance)));
  assert.equal(window.missDistance.count, window.rows.filter(r => Number.isFinite(r.resolution?.missDistance)).length);
});
test("capture ledger records unit-rate progress, contest, resume and reset without contaminating own evidence", { timeout: 30000 }, async t => {
  const dir = await directory(t), store = createTruthLedger({ logDir: dir, config: true });
  t.after(async () => { await store.close(); await fs.rm(dir, { recursive: true, force: true }); });
  const sink = store.open({ matchId: id }), w = world({ scenario: "skirmish-v2" });
  S.attachTruthLedger(w, sink);
  const ship = w.ships.find(s => s.inventory.some(m => m.type === "capture"));
  const opponent = w.ships.find(s => s.side !== ship.side && s.inventory.some(m => m.type === "capture"));
  const bodyId = w.skirmish.bodyId, body = w.bodies.find(b => b.id === bodyId);
  const attend = (at, subject = ship) => {
    w.time = at; const p = S.bodyPose(w.bodies, bodyId, at);
    Object.assign(subject, { layer: 0, x: p.x + body.radius + 80, y: p.y, vx: p.vx, vy: p.vy });
  };
  attend(0);
  S.applyCommands(w, ship.side, { groups: [{ shipIds: [ship.id], flight: { mode: "capture", bodyId } }] }, { assess: false });
  S.capture(w, 0); attend(10); S.capture(w, 10);
  attend(10, opponent);
  S.applyCommands(w, opponent.side, { groups: [{ shipIds: [opponent.id], flight: { mode: "capture", bodyId } }] }, { assess: false });
  S.capture(w, 0);
  attend(20); attend(20, opponent); S.capture(w, 10);
  opponent.x += 10000;
  attend(30); S.capture(w, 10);
  S.applyCommands(w, ship.side, { groups: [{ shipIds: [ship.id], flight: { mode: "coast" } }] }, { assess: false });
  S.capture(w, 0);
  sink.accept(w); await store.flush();
  const result = await query(path.join(dir, "truth", id), "captures");
  const progress = result.rows.filter(r => r.type === "capture-progress");
  assert.ok(progress.length >= 2); assert.ok(progress.at(-1).excavation > progress[0].excavation);
  assert.ok(progress.some(p => p.contested)); assert.ok(progress.some(p => p.previous?.contested && !p.contested));
});
test("ordinary HTTP host seals orders, writes private boundaries, and exposes no ledger endpoint", { timeout: 30000 }, async t => {
  const dir = await directory(t);
  const server = require("../game-server.cjs").createGameServer({ devFlags: { metrics: true }, logDir: dir, truthLedger: true });
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  t.after(async () => { await server.shutdown(); await fs.rm(dir, { recursive: true, force: true }); });
  const url = `http://127.0.0.1:${server.address().port}`;
  const html = await (await fetch(url + "/system.html")).text();
  const token = JSON.parse(html.match(/window.CBEAMS_BUILD=(\{.*?\});/)[1]).token;
  const response = await fetch(url + "/api/system/matches", { method: "POST",
    headers: { "Content-Type": "application/json", "X-Cbeams-Token": token },
    body: JSON.stringify({ seed: 1573, budget: 25, controllers: { a: "external", b: "external" } }) });
  const made = await response.json(); assert.equal(response.status, 201);
  const call = async (side, action = "", body) => {
    const result = await fetch(`${url}/api/system/matches/${made.matchId}${action ? "/" + action : ""}`, {
      method: body ? "POST" : "GET",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${made.players[side].token}` },
      ...(body ? { body: JSON.stringify(body) } : {}) });
    const value = await result.json(); assert.equal(result.status, 200, JSON.stringify(value)); return value;
  };
  for (const side of ["a", "b"]) await call(side, "deploy", { plan: (await call(side)).plan });
  const turn = (await call("a")).turn;
  for (const side of ["a", "b"]) {
    const own = await call(side);
    await call(side, "orders", { turn, command: require("./helpers/ship-orders.cjs").continueUnchanged(own, { duration: 60, groups: [] }) });
  }
  let final = await call("a");
  for (const deadline = Date.now() + 20000; final.resolving && Date.now() < deadline; final = await call("a"))
    await new Promise(resolve => setTimeout(resolve, 20));
  assert.ok(final.turn > turn && final.time > 0 && !final.resolving);
  await server.waitForTruthLedger();
  assert.equal(server.truthLedgerStatus(made.matchId).error, null);
  const ledger = path.join(dir, "truth", made.matchId);
  const seals = await query(ledger, "timeline", { kind: "order-sealed" });
  assert.equal(seals.total, 2); assert.ok(seals.rows.every(r => r.time === 0));
  const state = await query(ledger, "state", { at: final.time });
  assert.equal(state.sampleTime, final.time); assert.ok(state.rows.length);
  assert.equal((await fetch(`${url}/truth/${made.matchId}/status.json`)).status, 404);
  assert.doesNotMatch(JSON.stringify(await call("a")), /truthTarget|laser-aim|truthLedger|sourceCommit/);
});
test("archive extraction projects verified checkpoint tokens and explicitly intervals losses; source untouched", { timeout: 30000 }, async t => {
  const dir = await directory(t), archive = path.join(dir, "archive"), root = path.join(archive, "checkpoints", id);
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  await fs.mkdir(root, { recursive: true }); await fs.mkdir(path.join(archive, "matches"));
  const { writeSnapshot } = require("../snapshot-codec.cjs"), { extract, projectCheckpoint } = require("../truth-ledger-extract.cjs");
  const w = world(), checkpoints = [];
  // Force containers/token fragments rather than only the codec's small native leaf.
  w.ignoredHistory = Array.from({ length: 2000 }, (_, i) => ({ index: i, payload: "history".repeat(12) }));
  for (const turn of [5, 10]) {
    w.turn = turn; w.time = turn * 30;
    if (turn === 10) w.ships[0].inventory[0].hp = 0;
    const generation = `checkpoint-00000000-0000-0000-0000-${String(turn).padStart(12, "0")}`;
    const filename = generation + ".world.tokens.gz";
    const info = await writeSnapshot(path.join(root, filename), S.clone(w), { gzip: true });
    const manifest = { format: "cbeams-planning-checkpoint", version: 1, status: "published", matchId: id,
      buildId: "a".repeat(64), stateHash: hashJSON(w), time: w.time, turn, mode: "strategic", phase: "planning",
      generation, world: { ...info, filename }, physical: null };
    await fs.writeFile(path.join(root, `turn-${String(turn).padStart(16, "0")}.json`), JSON.stringify(manifest));
    checkpoints.push(manifest);
  }
  const head = { id, kind: "system-match", schemaVersion: 4, buildId: "a".repeat(64), seed: 1573,
    history: [{ phase: "orders", side: "a", turn: 5, command: { duration: 30, groups: [] } },
      { phase: "orders", side: "b", turn: 0, command: { duration: 30, groups: [] } }] };
  const headText = JSON.stringify(head);
  await fs.writeFile(path.join(archive, "matches", id + ".json"), headText);
  const projected = await projectCheckpoint(path.join(root, checkpoints[0].world.filename), checkpoints[0].world);
  assert.equal(projected.ignoredHistory, undefined); assert.equal(projected.ships[0].receivedIntel, undefined);
  assert.ok(projected.ships[0].inventory.length);
  const result = await extract({ archive, matchId: id, out: path.join(dir, "extracted") });
  assert.equal(result.samples, 2); assert.equal(result.orders, 2);
  const losses = await query(result.output, "losses");
  assert.equal(losses.header.source, "extracted");
  assert.equal(losses.rows[0].cause, "unknown-between-checkpoints");
  assert.deepEqual(losses.rows[0].interval, [150, 300]);
  const summary = await query(result.output, "summary");
  assert.deepEqual(summary.simulatedRange, [150, 300]);
  assert.ok(summary.sides.every(s => s.fired === null && s.hit === null));
  assert.equal(await fs.readFile(path.join(archive, "matches", id + ".json"), "utf8"), headText);
  await assert.rejects(extract({ archive, matchId: id, out: result.output }), { code: "EEXIST" });
  await assert.rejects(extract({ archive, matchId: id, out: path.join(archive, "must-not-create", "out") }), /outside/);
  await assert.rejects(fs.stat(path.join(archive, "must-not-create")), { code: "ENOENT" });
  const corrupt = { ...checkpoints[0].world, sha256: "0".repeat(64) };
  await assert.rejects(projectCheckpoint(path.join(root, checkpoints[0].world.filename), corrupt), /digest/);
});
test("ledger readers reject unsupported/corrupt segments and CLI validates finite bounded queries", { timeout: 30000 }, async t => {
  const dir = await directory(t), store = createTruthLedger({ logDir: dir, config: { segmentBytes: 1024 } });
  t.after(async () => {
    try { await store.close(); }
    finally { await fs.rm(dir, { recursive: true, force: true }); }
  });
  const sink = store.open({ matchId: id, buildId: "fixture" });
  sink.event(3, "capture-progress", { bodyId: "site" }); sink.event(1, "capture-reset", { bodyId: "site" });
  sink.event(null, "extracted-order", { turn: 0 });
  sink.event(2, "relic-occupancy", { kind: "carried", moduleId: "loaded-module" });
  sink.begin(1, 4); sink.event(5, "fire", { actorId: "unaccepted", side: "a" });
  sink.outcome(6, "execution-rolled-back", {}); await store.close();
  const ledger = path.join(dir, "truth", id);
  const timeline = await query(ledger, "timeline", { limit: 1 });
  assert.equal(timeline.rows[0].time, 1); assert.ok(timeline.truncated > 0);
  const occupancy = await query(ledger, "timeline", { kind: "relic-occupancy" });
  assert.equal(occupancy.rows[0].kind, "event"); assert.equal(occupancy.rows[0].detailKind, "carried");
  assert.equal((await query(ledger, "timeline", { kind: "extracted-order", from: 0 })).total, 0);
  assert.deepEqual((await query(ledger, "summary")).sides, []);
  await assert.rejects(cli(["state", "--match", ledger, "--at", "NaN"]), /finite/);
  await assert.rejects(query(ledger, "timeline", { limit: 0 }), /limit/);
  const name = (await fs.readdir(ledger)).find(n => n.endsWith(".gz"));
  const bytes = await fs.readFile(path.join(ledger, name));
  await fs.writeFile(path.join(ledger, name), bytes.subarray(0, bytes.length - 4));
  await assert.rejects(async () => { for await (const _record of readLedger(ledger)) {} });
});
