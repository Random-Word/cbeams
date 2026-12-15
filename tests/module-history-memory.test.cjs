"use strict";
const test = require("node:test"), assert = require("node:assert/strict");
const { promisify } = require("node:util"), execFile = promisify(require("node:child_process").execFile);
const path = require("node:path"), C = require("../combat-model.js");
const Ordinary = require("../ordinary-history.js"), Codec = require("../combat-checkpoint.js");
const { assertCausalSamplesClose } = require("./helpers/causal-samples.cjs");
test("historical immutable receipts cannot retain expired normalized metadata projections", async () => {
  const { stdout } = await execFile(process.execPath, ["--expose-gc",
    path.join(__dirname, "helpers/measurement-projection-memory.cjs")], { timeout: 60000, maxBuffer: 8192 });
  const result = JSON.parse(stdout);
  assert.equal(result.retainedSources, 90000);
  assert.equal(result.collectedDerivedProjections, 64);
  assert.ok(result.cacheHeap < 8 * 1024 * 1024, `Normalized metadata bookkeeping retained ${result.cacheHeap} bytes.`);
});
test("ordinary hull trajectories retain all samples while unchanged modules retain one emission span", async () => {
  const { stdout } = await execFile(process.execPath, ["--expose-gc",
    path.join(__dirname, "helpers/module-history-memory.cjs")], { timeout: 60000, maxBuffer: 8192 });
  const result = JSON.parse(stdout);
  assert.equal(result.samples, 8 * result.trajectorySamples);
  assert.equal(result.moduleSpans, 80);
  assert.equal(result.trajectories, 10);
  assert.ok(result.seedReleased, "A paused runner retains live spans, not the entry input.");
  assert.ok(result.checkpointReleased, "A restored runner retains live state, not the packed restore input.");
  assert.ok(result.heapGrowth < 16 * 1024 * 1024, `Retained heap grew ${result.heapGrowth} bytes for 32,000 samples.`);
});
test("packed module samples keep the ordinary light-cone arithmetic across duplicate and continuity boundaries", () => {
  const rows = [
    { time: 0, x: 0, y: -0, vx: 1, vy: 0, layer: 0, segment: 0, signature: 1 },
    { time: 1, x: 1, y: 0, vx: 1, vy: 0, layer: 0, segment: 0, signature: 2 },
    { time: 1, x: 1, y: 0, vx: 1, vy: 0, layer: 0, segment: 0, signature: 3 },
    { time: 2, x: 2, y: 0, vx: 1, vy: 0, layer: 0, segment: 0, signature: 4 },
    { time: 2, x: 8, y: 0, vx: -1, vy: 0, layer: 1, segment: 1, signature: 5 },
    { time: 3, x: 7, y: 0, vx: -1, vy: 0, layer: 1, segment: 1, signature: 6 },
  ];
  const packed = Ordinary.createHistory(rows);
  for (const layer of [0, 1]) for (const time of [0, .1, 1, 1.5, 2, 2.5, 3, 4])
    assertCausalSamplesClose(C.retardedSample(packed, { x: 10, y: 0, layer }, time, 100),
      C.retardedSample(rows, { x: 10, y: 0, layer }, time, 100));
});
test("ordinary packed rows retain legacy partition revisits, tail replacement and checkpoint aliases", () => {
  const tasks = [], rows = [
    { time: 0, x: -0, y: 1, vx: 0, vy: 0, sensors: tasks, note: null },
    { time: 0, x: 2, y: 1, vx: 0, vy: 0, sensors: tasks, note: false },
    { time: -.01, x: 1, y: 1, vx: 0, vy: 0, sensors: tasks, note: false },
    { time: 1, x: 4, y: 1, vx: 0, vy: 0, sensors: tasks, note: false },
  ];
  const history = Ordinary.createHistory(rows);
  assert.deepEqual(history.toArray(), rows);
  const restored = Codec.unpack(Codec.pack({ history, tasks }));
  assert.equal(restored.history.at(0).sensors, restored.tasks);
  history.replaceTail({ ...rows.at(-1), time: 2 });
  rows[rows.length - 1] = { ...rows.at(-1), time: 2 };
  history.retainFrom(.5);
  let cut = 0; while (cut + 1 < rows.length && rows[cut + 1].time < .5) cut++;
  assert.deepEqual(history.toArray(), rows.slice(cut));
});
test("the ordinary physical source layout preserves ranging, shields and changing deception missions", () => {
  const history = Ordinary.createHistory(), sensors = [{ active: true, heading: 0, width: 1 }];
  const initial = { time: 0, x: -0, y: 1, vx: 0, vy: 0, layer: 0, segment: 0, groupId: "hull", team: "friendly",
    alive: true, signature: .05, radius: 1, sensors, sensorOn: true, sensorCount: 1,
    shieldOn: true, shieldHeading: .2, shieldWidth: .3, deceiver: true, deceptionMode: "jam",
    deceptionHeading: 1, deceptionWidth: 2, deceptionGroups: [{ effect: "jam" }],
    navigationAccelerationBound: .66, drive: true, driveOn: false };
  const changed = { ...initial, time: 1, sensorOn: false, shieldHeading: 1, deceptionMode: "displace",
    deceptionTargetId: "delivered-contact", deceptionGroups: [{ effect: "displace", targetId: "delivered-contact" }] };
  history.append(initial); history.append(changed);
  assert.deepEqual(history.toArray(), [initial, changed]);
});
test("ordinary light-cone search reads numeric columns without materializing every bisection point", () => {
  const rows = Array.from({ length: 100 }, (_, i) => ({ time: i / 10, x: i / 20, y: 1,
    vx: .5, vy: 0, layer: 0, segment: 0, signature: i % 2, sensors: [] }));
  const history = Ordinary.createHistory(rows), at = history.at;
  let reads = 0; history.at = index => { reads++; return at(index); };
  const observer = { x: 10, y: -1, layer: 0 };
  assertCausalSamplesClose(C.retardedSample(history, observer, 8, 100), C.retardedSample(rows, observer, 8, 100));
  assert.equal(reads, 0, "The owner reads columns directly and materializes only the returned emission sample.");
});
test("light-cone bracket reuse preserves endpoints, mutation and nonmonotone partition arithmetic", () => {
  let rows = Array.from({ length: 20 }, (_, i) => ({ time: i / 10, x: i / 20, y: 1,
    vx: .5, vy: 0, layer: 0, segment: 0, signature: i }));
  const history = Ordinary.createHistory(rows), observer = { x: 10, y: -1, layer: 0 };
  function compare() {
    for (const time of [1.5, 1.51, 1.52, .2, 1.5, 1.9, 2, 2.1])
      assertCausalSamplesClose(C.retardedSample(history, observer, time, 100), C.retardedSample(rows, observer, time, 100));
  }
  compare();
  rows.push({ ...rows.at(-1), time: 2, x: 3 }); history.append(rows.at(-1)); compare();
  rows[rows.length - 1] = { ...rows.at(-1), time: 2.1, x: 4 };
  history.replaceTail(rows.at(-1)); compare();
  history.retainFrom(.4);
  let cut = 0; while (cut + 1 < rows.length && rows[cut + 1].time < .4) cut++;
  rows = rows.slice(cut); compare();
  rows.push({ ...rows.at(-1), time: 1.2, x: 9 }); history.append(rows.at(-1)); compare();
});
