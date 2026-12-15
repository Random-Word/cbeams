"use strict";
const test = require("node:test"), assert = require("node:assert/strict");
const H = require("../ordinary-history.js"), C = require("../combat-model.js"), Codec = require("../combat-checkpoint.js");
const { assertCausalSamplesClose } = require("./helpers/causal-samples.cjs");
const point = (time, x, vx = 0, layer = 0, segment = 0) =>
  ({ time, x, y: 2, vx, vy: 0, layer, segment });
test("segment quadratics agree with the bracketed light cone to its physical precision", () => {
  let seed = 1573;
  const random = () => (seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 2 ** 32;
  for (let i = 0; i < 2000; i++) {
    const speed = random() * 1200 - 600, start = random() * 1e4, rows = [];
    for (let j = 0; j <= 30; j++) rows.push(point(start + j, 1e5 + j * speed, speed));
    const history = H.createTrajectory(rows), receiver = { x: random() * 1e6, y: random() * 1e5, layer: 0 },
      receivedAt = start + 5 + random() * 20, c = 300000,
      exact = C.retardedSample(history, receiver, receivedAt, c),
      bracketed = C.retardedSample(H.createHistory(rows), receiver, receivedAt, c);
    assert.equal(!!exact, !!bracketed);
    if (!exact) continue;
    const error = 30 / 2 ** 32 + 1e-10;
    assert.ok(Math.abs(exact.epoch - bracketed.epoch) <= error);
    assert.ok(Math.hypot(exact.x - bracketed.x, exact.y - bracketed.y) <= Math.abs(speed) * error + 1e-7);
    assert.ok(Math.abs(exact.residual) < 1e-9);
    receiver.x += 1000;
    const changed = C.retardedSample(history, receiver, receivedAt + .01, c);
    if (changed) assert.ok(Math.abs(changed.residual) < 1e-9, "a different receiver pose/time never reuses a root");
  }
});
test("quadratic coefficients invalidate after tail replacement and fall back on revisits and gateway limits", () => {
  const rows = [point(0, 100), point(1, 101), point(2, 102)], history = H.createTrajectory(rows),
    receiver = { x: 0, y: 2, layer: 0 };
  C.retardedSample(history, receiver, 1.5, 1000);
  rows[2] = point(2, 300); history.replaceTail(rows[2]);
  const sample = C.retardedSample(history, receiver, 1.8, 1000);
  assert.ok(Math.abs(sample.residual) < 1e-12);
  rows.push(point(1.9, 299)); history.append(rows.at(-1));
  assert.deepEqual(C.retardedSample(history, receiver, 1.8, 1000), C.retardedSample(rows, receiver, 1.8, 1000));
  rows.push(point(2, 2000, 0, 1, 1), point(3, 2000, 0, 1, 1));
  history.append(rows.at(-2)); history.append(rows.at(-1));
  for (const layer of [0, 1]) for (const time of [1.9, 2, 2.1, 3, 5])
    assertCausalSamplesClose(C.retardedSample(history, { ...receiver, layer }, time, 1000),
      C.retardedSample(rows, { ...receiver, layer }, time, 1000));
});
test("historical module membership selects the old trajectory after regroup, without duplicating photons", async () => {
  const old = H.createTrajectory([point(0, 100), point(10, 100)]),
    child = H.createTrajectory([point(10, 1000), point(20, 1000)]), history = H.createModuleHistory();
  const state = { groupId: "old", team: "a", alive: true, signature: 1, sensors: [], deceptionGroups: [] };
  history.record(0, old, state); history.record(10, child, { ...state, groupId: "child" });
  history.record(20, child, { ...state, groupId: "child" });
  const receiver = { x: 0, y: 2, layer: 0 }, delayed = C.retardedSample(history, receiver, 10.5, 100);
  assert.equal(delayed.groupId, "old"); assert.ok(Math.abs(delayed.epoch - 9.5) < 1e-8);
  const current = C.retardedSample(history, receiver, 25, 100);
  assert.equal(current.groupId, "child"); assert.equal(current.x, 1000);
  for (const packed of [Codec.pack({ history, old, child }), await Codec.packAsync({ history, old, child })]) {
    const restored = Codec.unpack(packed);
    assert.equal(restored.history.entries()[0].trajectory, restored.old);
    assert.equal(restored.history.entries()[1].trajectory, restored.child);
    assert.deepEqual(C.retardedSample(restored.history, receiver, 10.5, 100), delayed);
  }
});
test("pruning a discontinuity or replacing a fast tail preserves exact warm versus restored solver selection", () => {
  const receiver = { x: 0, y: 2, layer: 0 };
  const pruned = H.createTrajectory([point(0, 100, 0, 0, 1), point(1, 100), point(2, 110), point(3, 120)]);
  pruned.retainFrom(2.5);
  const replaced = H.createTrajectory([point(0, 100), point(1, 110), point(2, 30000)]);
  replaced.replaceTail(point(2, 120));
  for (const [history, at] of [[pruned, 2.8], [replaced, 1.5]]) {
    const restored = Codec.unpack(Codec.pack({ history })).history;
    assert.deepEqual(C.retardedSample(history, receiver, at, 1000), C.retardedSample(restored, receiver, at, 1000));
  }
});
test("ablation changes only emission state; unchanged modules write no redundant spans", () => {
  const trajectory = H.createTrajectory([point(0, 100), point(10, 110)]),
    history = H.createModuleHistory(), state = { groupId: "h", team: "a", alive: true, signature: .05, radius: 1,
      sensors: [{ active: true, heading: 0, width: 1 }], deceptionGroups: [] };
  for (let i = 0; i < 5; i++) history.record(i, trajectory, { ...state, sensors: state.sensors.map(g => ({ ...g })) });
  assert.equal(history.length, 1);
  history.record(5, trajectory, { ...state, alive: false, signature: 0, radius: 0, sensors: [] });
  history.record(10, trajectory, { ...state, alive: false, signature: 0, radius: 0, sensors: [] });
  assert.equal(history.length, 2);
  assert.equal(history.sampleAt(4.999).alive, true);
  assert.equal(history.sampleAt(5).alive, false);
  const delayed = C.retardedSample(history, { x: 0, y: 2, layer: 0 }, 5.5, 100);
  assert.equal(delayed.alive, true, "old photons survive ablation");
  assert.equal(C.retardedSample(history, { x: 0, y: 2, layer: 0 }, 7, 100).alive, false);
});
test("factoring imported module histories retains both gateway limits and every member's trajectory epochs", () => {
  const point = (time, layer, x) => ({ time, layer, x, y: 0, vx: 0, vy: 0, segment: layer,
    groupId: "hull", team: "enemy", alive: true, signature: .05, radius: 1 });
  const left = point(2, 0, 10), right = point(2, 1, 200);
  const { histories, trajectories } = H.factorModules({
    transferred: [point(0, 0, 10), left, right],
    retained: [point(0, 0, 10), left, right, point(4, 1, 200)],
  }), trajectory = trajectories.get("hull");
  assert.equal(trajectory.length, 4);
  assert.deepEqual(trajectory.toArray().map(p => [p.time, p.layer, p.x]),
    [[0, 0, 10], [2, 0, 10], [2, 1, 200], [4, 1, 200]]);
  assert.equal(histories.get("retained").sampleAt(2).layer, 1);
  assert.ok(Math.abs(C.retardedSample(histories.get("retained"), { x: 210, y: 0, layer: 1 }, 3, 100).epoch - 2.9) < 1e-8);
  assert.equal(histories.get("transferred").entries()[0].trajectory, trajectory);
});
test("native sensing rejects friendly trajectories and solves each enemy incoming geometry once per receiver epoch", async t => {
  const G = require("../game-model.js"), Physical = require("../module-physics.js"), queries = new Map(),
    create = H.createHullHistory, owners = [];
  H.createHullHistory = rows => {
    const history = create(rows), owner = owners.length, solve = history.retardedSample;
    owners.push(history);
    history.retardedSample = (receiver, time, c) => {
      if (receiver.id) {
        const key = `${owner}|${receiver.id}|${time}`, previous = queries.get(key);
        queries.set(key, { owner, receiver: receiver.id, calls: (previous?.calls || 0) + 1 });
      }
      return solve(receiver, time, c);
    };
    return history;
  };
  t.after(() => { H.createHullHistory = create; });
  const fleet = id => ({ id, name: id, budgetPoints: 14, reportLink: "em",
    units: [{ id, modules: { sensor: 3, drive: 3, shield: 1, capture: 1 },
      doctrine: "coast", offset: { x: 0, y: 0 }, approachAngle: 0, objective: true }] });
  const config = C.createFairScenario(fleet("a"), fleet("b"), { duration: 2, attackBudgetPoints: 14 });
  Object.assign(config, { mu: 0, c: 300000, moduleGroups: true, rulesVersion: 21, laserPower: 0 });
  config.bodies.forEach((body, i) => {
    Object.assign(body, { x: 4000000 + i * 300, y: 0, vx: 0, vy: 0, orders: G.defaultOrders() });
    for (const m of body.modules) m.id = `${body.id}:${m.id}`;
    Physical.allocate(body.modules, body.hullMass, body.signature, body.radius);
  });
  const run = C.createInteractiveRun(config); t.after(() => run.close());
  await run.start(); await run.advance({}, 1);
  assert.ok(queries.size > 0);
  for (const query of queries.values()) {
    assert.notEqual(config.bodies[query.owner].id, query.receiver);
    assert.equal(query.calls, 1);
  }
});
test("a paused native split keeps historical membership and shared trajectory aliases after a save", async t => {
  const G = require("../game-model.js"), Physical = require("../module-physics.js");
  const fleet = id => ({ id, name: id, budgetPoints: 4, reportLink: "em",
    units: [{ id, modules: { sensor: 1, drive: 2 }, doctrine: "coast",
      offset: { x: 0, y: 0 }, approachAngle: 0, objective: true }] });
  const config = C.createFairScenario(fleet("a"), fleet("b"), { duration: 30, attackBudgetPoints: 4 });
  Object.assign(config, { mu: 0, centralRadius: 0, c: 1000, maxSpeed: 600, moduleGroups: true,
    rulesVersion: 21, spectralLaw: "discrete-kind-v1", laserPower: 0 });
  for (const [i, body] of config.bodies.entries()) {
    Object.assign(body, { x: 4000000 + i * 10000, y: 0, vx: 0, vy: 0, orders: G.defaultOrders() });
    for (const m of body.modules) m.id = `${body.id}:${m.id}`;
    Physical.allocate(body.modules, body.hullMass, body.signature, body.radius);
  }
  const run = C.createInteractiveRun(config); t.after(() => run.close());
  await run.start();
  const out = await run.advance({}, 5), topology = structuredClone(out.frame.bodies), parent = topology[0],
    module = parent.modules.find(m => m.type === "drive"), child = { ...structuredClone(parent),
      id: "split-history-child", modules: [module], vx: 100 };
  parent.modules = parent.modules.filter(m => m.id !== module.id); topology.push(child);
  await run.advance({}, 5, topology);
  const saved = Codec.unpack(run.checkpoint().state, v => ({ checkpoint: () => v })), history = saved.moduleHistories.get(module.id),
    receiver = { x: 4010000, y: 0, layer: 0 }, old = C.retardedSample(history, receiver, 12, 1000),
    current = C.retardedSample(history, receiver, 16, 1000);
  assert.equal(old.groupId, parent.id); assert.equal(old.x, 4000000);
  assert.ok(Math.abs(old.epoch - 2) < 1e-8);
  assert.equal(current.groupId, child.id); assert.ok(current.x > 4000100);
  assert.equal(history.entries()[0].trajectory, saved.histories.get(parent.id));
  assert.equal(history.entries().at(-1).trajectory, saved.histories.get(child.id));
});
test("memoized maximum retained radius follows appends, tail replacement and retention", () => {
  const materialized = history => {
    let value = -Infinity;
    for (let i = 0; i < history.length; i++) value = Math.max(value, Math.hypot(history.at(i).x, history.at(i).y));
    return value;
  };
  const history = H.createTrajectory([]);
  assert.equal(history.maxRadius(), -Infinity);
  for (let i = 0; i < 600; i++) history.append(point(i, 1000 + (i % 37) * 50));
  assert.equal(history.maxRadius(), materialized(history));
  history.replaceTail(point(599, 9e6));
  assert.equal(history.maxRadius(), materialized(history));
  history.retainFrom(599.5);
  assert.equal(history.maxRadius(), materialized(history));
  history.append(point(600, NaN));
  assert.ok(Number.isNaN(history.maxRadius()) && Number.isNaN(materialized(history)));
  const empty = H.createTrajectory([point(0, 5)]);
  empty.retainFrom(10);
  assert.equal(empty.maxRadius(), materialized(empty));
});
