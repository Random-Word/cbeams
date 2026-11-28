"use strict";
require("../dev-flags.cjs").setDevFlags({ metrics: true });
const test = require("node:test"), assert = require("node:assert/strict");
const fs = require("node:fs/promises"), path = require("node:path"), crypto = require("node:crypto");
const S = require("../system-model.js"), Signal = require("../signal-history.js");
const Physical = require("../module-physics.js"), Combat = require("../combat-model.js");
const Fleet = require("../fleet-intelligence.js"), Play = require("../play-state.js");
const instant = "instant-v1";
const point = (time, extra = {}) => ({ time, x: 300000, y: 0, vx: 0, vy: 0, layer: 0, ...extra });

test("instant sampling bypasses whole-history validation and retarded root search", () => {
  let scalarReads = 0, materializations = 0;
  const view = { length: 1000000, numericKinematicsVersion: 1,
    scalarAt(index, field) {
      assert.equal(field, 0, "only logarithmic epoch probes, never historical edge-speed validation");
      assert.ok(++scalarReads < 40);
      return index;
    },
    at(index) { materializations++; return point(index); } };
  const result = Signal.solveInstant(view, { x: 0, y: 0 }, 999998.5, { tail: "open" });
  assert.equal(result.sample.epoch, 999998.5);
  assert.equal(result.sample.delay, 0);
  assert.equal(materializations, 2);
  const history = [point(0), point(2)];
  assert.equal(Signal.solveRetarded(history, { x: 0, y: 0 }, .25, 300000).kind, "none");
  assert.equal(Signal.solveInstant(history, { x: 0, y: 0 }, .25).sample.epoch, .25);
  assert.equal(Signal.solveInstant(history, { x: 0, y: 0, layer: 1 }, .25).kind, "none");
  assert.equal(Signal.solveInstant(history, { x: 0, y: 0 }, 3, { tail: "open" }).kind, "need-history");
  assert.throws(() => Signal.solveInstant([point(0), point(1, { x: NaN })], { x: 0, y: 0 }, .5), /finite/);
  assert.throws(() => Signal.solveInstant(history, { x: NaN, y: 0 }, .5), /finite/);
  const retained = { length: 2, at: i => point(i), stats: () => ({ retainedFrom: .75 }) };
  assert.equal(Signal.solveInstant(retained, { x: 0, y: 0 }, .5).direction, "past");
  const source = { id: "emitter", team: "enemy", layer: 0, x: 300000, y: 0, vx: 0, vy: 0 };
  const event = Physical.emission("laser", source, 0, ["laser"]);
  const path = [0, 3].map(time => point(time, { x: 0 }));
  const windows = Physical.emissionExposure(event, path, 0, 3, 300000,
    () => { throw Error("Instant windows must not query a retarded receiver path."); }, instant);
  assert.deepEqual(windows, [{ start: 0, end: 1 }]);
  const finite = Physical.emissionExposure(event, path, 0, 3, 300000, Combat.sampleHistory);
  assert.ok(Math.abs(finite[0].start - 1) < 1e-9 && Math.abs(finite[0].end - 2) < 1e-9);
});



function survey(mode, distance = 90000, rulesVersion) {
  const w = S.create(1573, 12, { relicCount: 1, victoryTarget: 1, signalPropagation: mode, ...(rulesVersion ? { rulesVersion } : {}) });
  w.bodies = [
    { id: "star", kind: "star", parentId: null, radius: 1, mu: 0 },
    { id: "moon", kind: "moon", parentId: "star", radius: 100, mu: 0,
      orbitRadius: 1000000, period: 1e30, phase: 0, direction: 1 }];
  w.relic = { kind: "body", bodyId: "moon" };
  for (const side of ["a", "b"]) {
    const plan = S.initialPlan(side, w.entryBearings[side], w.arrival);
    plan.ships = [{ ...plan.ships[0], modules: side === "a" ? { sensor: 1, capture: 1 } : { deceiver: 1 } }];
    S.deploy(w, side, plan);
  }
  Object.assign(w.ships[0], { x: 1000000 + distance, y: 0, vx: 0, vy: 0, layer: 0, flight: { mode: "coast" } });
  Object.assign(w.ships[0].systems.sensor, { mode: "fixed", heading: Math.PI, width: .7,
    active: false, schedule: { period: 20, duty: 1, phase: 0 } });
  w.ships[1].layer = 1;
  w.history = {}; w.moduleHistory = {}; w.relicHistory = []; S.remember(w);
  return w;
}
function sense(w, at = .2) {
  w.time = at; S.remember(w); S.sense(w);
  return w.pendingReports.filter(report => report.type === "beacon" && report.side === "a");
}
test("actual relic beacon sensing is same-epoch but retains thresholds, occlusion, layer, duty and processing", () => {
  assert.equal(sense(survey()).length, 0);
  const w = survey(instant), reports = sense(w);
  assert.equal(reports.length, 1);
  assert.equal(reports[0].data.receivedAt, .2);
  assert.equal(reports[0].availableAt, .2 + S.SENSOR.processingLatency);
  assert.equal(S.observe(w, "a").relic.anchored.bearings.length, 0);
  w.time = reports[0].availableAt; S.deliver(w);
  assert.equal(S.observe(w, "a").relic.anchored.bearings.length, 1);
  assert.equal(sense(survey(instant, 100001)).length, 0);
  const folded = survey(instant); folded.ships[0].layer = 1;
  assert.equal(sense(folded).length, 0);
  const off = survey(instant); off.ships[0].systems.sensor.schedule.duty = 0;
  assert.equal(sense(off).length, 0);
  const blocked = survey(instant);
  blocked.bodies.push({ id: "blocker", kind: "moon", parentId: "star", radius: 500, mu: 0,
    orbitRadius: 1045000, period: 1e30, phase: 0, direction: 1 });
  assert.equal(sense(blocked).length, 0);
});


test("instant radio is same-epoch, receiver-local and deduplicated without relay freshening", () => {
  for (const mode of [undefined, instant]) {
    // Hull-local v19 radio; v20 bubble delivery is covered below.
    const w = survey(mode, undefined, 19), source = w.ships[0], receiver = structuredClone(source);
    Object.assign(receiver, { id: "a-remote", x: source.x + 300000, receivedIntel: undefined });
    const folded = { ...structuredClone(receiver), id: "a-folded", layer: 1 };
    w.ships.push(receiver, folded); w.time = 5;
    const data = { message: "receiver-local test", epoch: 2 };
    Fleet.transmit(w, S, source, "message", data);
    assert.equal(Fleet.snapshot(receiver).messages.length, mode ? 1 : 0);
    assert.equal(Fleet.snapshot(folded).messages.length, 0);
    assert.equal(Fleet.snapshot(w.ships[1]).messages.length, 0);
    if (mode) {
      const first = Fleet.snapshot(receiver).messages[0];
      assert.equal(first.provenance.arrivedAt, 5);
      assert.equal(first.provenance.observedAt, 2);
      for (let i = 0; i < 100; i++) Fleet.transmit(w, S, source, "message", data);
      assert.deepEqual(Fleet.snapshot(receiver).messages, [first]);
      assert.equal(w.fleetRadio.pending.length, 0);
    }
  }
});

test("v20 instant radio reaches another contact bubble at the sending epoch; finite radio waits for light", () => {
  for (const mode of [undefined, instant]) {
    const w = survey(mode), source = w.ships[0], receiver = structuredClone(source);
    Object.assign(receiver, { id: "a-remote", x: source.x + 300000, receivedIntel: undefined });
    w.ships.push(receiver); w.time = 5;
    Fleet.transmit(w, S, source, "message", { message: "bubble test", epoch: 2 });
    Fleet.advance(w, S);
    const messages = Fleet.snapshot(receiver).messages;
    assert.equal(messages.length, mode ? 1 : 0);
    if (mode) assert.equal(messages[0].provenance.arrivedAt, 5);
    else assert.equal(w.fleetRadio.pending.length, 1);
  }
});

test("creation, previews, receiver adapters and state restore preserve explicit mode without changing defaults", () => {
  for (const invalid of [null, "", "instant", Infinity, {}, false]) {
    assert.throws(() => S.create(1573, 12, { signalPropagation: invalid }), /signalPropagation/);
    assert.throws(() => Combat.createScenario("missile-defense", { signalPropagation: invalid }), /signalPropagation/);
  }
  assert.deepEqual(S.create(1573, 12), S.create(1573, 12, { signalPropagation: "finite-v1" }));
  const w = survey(instant), view = S.observe(w, "a");
  assert.equal(view.signalPropagation, instant);
  assert.match(Play.situation(Play.commander(view)).experiment, /lasers.*finite/i);
  assert.match(Play.rules(Play.commander(view), "combat").text, /without travel delay/);
  assert.doesNotMatch(Play.rules(Play.commander(view), "combat").text, /directed retarded/);
  assert.equal(S.preview(w, "a", { duration: 60, groups: [] }, { horizon: .1 }).signalPropagation, instant);
  if (process.env.INSTANT_FINITE_BASELINE) {
    const baseline = require(path.join(process.env.INSTANT_FINITE_BASELINE, "system-model.js"));
    assert.deepEqual(S.create(1573, 12), baseline.create(1573, 12));
    assert.deepEqual(S.observe(S.create(1573, 12), "a"), baseline.observe(baseline.create(1573, 12), "a"));
    const finite = survey();
    assert.deepEqual(S.Captains.observation(finite, S, finite.ships[0], null, { at: 0 }),
      baseline.Captains.observation(finite, baseline, finite.ships[0], null, { at: 0 }));
  }
});







test("host creation, boundary save and replay retain mode; unknown engine options are rejected", async () => {
  const { createGameServer } = require("../game-server.cjs");
  const directory = path.resolve(".test-work", `instant-host-${crypto.randomUUID()}`);
  await fs.mkdir(directory, { recursive: true });
  let server = createGameServer({ logDir: directory });
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  try {
    let base = `http://127.0.0.1:${server.address().port}`;
    const page = await (await fetch(`${base}/system.html`)).text();
    let token = JSON.parse(page.match(/window.CBEAMS_BUILD=(\{.*?\});/)[1]).token;
    const create = options => fetch(`${base}/api/system/matches`, { method: "POST",
      headers: { "Content-Type": "application/json", "X-Cbeams-Token": token }, body: JSON.stringify(options) });
    const response = await create({ seed: 1573, signalPropagation: instant, controllers: { a: "external", b: "external" } });
    assert.equal(response.status, 201);
    const made = await response.json();
    const playerCall = async (side, action = "", body) => {
      if (body?.command && ["orders", "validate"].includes(action))
        body = { ...body, command: require("./helpers/ship-orders.cjs").continueUnchanged(await playerCall(side), body.command) };
      const response = await fetch(`${base}/api/system/matches/${made.matchId}${action ? "/" + action : ""}`, {
        method: body ? "POST" : "GET",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${made.players[side].token}` },
        ...(body ? { body: JSON.stringify(body) } : {}) });
      const value = await response.json();
      assert.equal(response.status, 200, JSON.stringify(value));
      return value;
    };
    for (const side of ["a", "b"]) {
      const view = await playerCall(side);
      assert.equal(view.signalPropagation, instant);
      await playerCall(side, "deploy", { plan: view.plan });
    }
    for (const side of ["a", "b"]) await playerCall(side, "orders", { turn: 0, command: { duration: 60, groups: [] } });
    let boundary;
    for (let attempt = 0; attempt < 100; attempt++) {
      boundary = await playerCall("a");
      if (!boundary.resolving && boundary.turn === 1) break;
      await new Promise(resolve => setTimeout(resolve, 10));
    }
    assert.equal(boundary.time, 60);
    assert.equal(boundary.turn, 1);
    const saved = JSON.parse(await fs.readFile(made.logPath, "utf8"));
    assert.equal(saved.objectiveOptions.signalPropagation, instant);
    // A fresh host resumes the boundary save; the stopped host's replay is no longer live.
    await server.shutdown();
    server = createGameServer({ logDir: directory });
    await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
    base = `http://127.0.0.1:${server.address().port}`;
    token = JSON.parse((await (await fetch(`${base}/system.html`)).text()).match(/window.CBEAMS_BUILD=(\{.*?\});/)[1]).token;
    for (let attempt = 0; attempt < 200; attempt++) {
      const response = await fetch(`${base}/api/system/matches/${made.matchId}`, { headers: { Authorization: `Bearer ${made.players.a.token}` } });
      if (response.status === 503) { await new Promise(resolve => setTimeout(resolve, 20)); continue; }
      const resumed = await response.json();
      assert.equal(response.status, 200, JSON.stringify(resumed));
      assert.equal(resumed.signalPropagation, instant); assert.equal(resumed.turn, 1);
      break;
    }
    // Live replays stay operator-only until the match stops.
    await playerCall("a", "concede", { phase: boundary.phase, turn: 1 });
    const catalog = await (await fetch(`${base}/api/replays?unfinished=1`)).json();
    assert.equal(catalog.matches[0].signalPropagation, instant);
    await fetch(`${base}/api/replays/${made.matchId}/generate`, { method: "POST" });
    const generated = await require("./helpers/replay-ready.cjs")(`${base}/api/replays/${made.matchId}`);
    assert.equal(generated.status, "ready", JSON.stringify(generated));
    assert.equal(generated.index.signalPropagation, instant);
    assert.equal(generated.index.format, require("../replay-cache.cjs").FORMAT);
    assert.equal((await create({ signalPropagation: "bad" })).status, 400);
    assert.equal((await create({ engineProfile: "adaptive-v1", signalPropagation: instant })).status, 400, "The removed research engine is an unknown option.");
  } finally { await server.shutdown(); await fs.rm(directory, { recursive: true, force: true }); }
});
