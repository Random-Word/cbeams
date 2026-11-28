"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const path = require("node:path");
const crypto = require("node:crypto");
const { boundaries, reservationMb, pool } = require("../replay-parallel.cjs");
test("segment admission reserves decoded state and heap headroom and maps only completed simultaneous inputs", () => {
  assert.ok(reservationMb({ start: { rawBytes: 2 ** 31 }, end: { rawBytes: 2 ** 31 } }, 4096, 0) > 6144);
  assert.equal(reservationMb({}, 4096, 0), 4096);
  assert.equal(reservationMb({ start: { rawBytes: 719 * 1024 ** 2 } }, 4096, 1079 * 1024 ** 2), 4096);
  const history = [{ phase: "deployment", side: "a" }, { phase: "orders", side: "a" },
    { phase: "orders", side: "b" }, { phase: "orders", side: "b" }, { phase: "orders", side: "a" }];
  assert.deepEqual([...boundaries({ history, resolutionPending: true })], [[1, 3]]);
  assert.deepEqual([...boundaries({ history, initialState: { turn: 8 } })], [[9, 3], [10, 5]]);
  assert.deepEqual([...boundaries({ schemaVersion: 5, initialState: { turn: 8 },
    initialPending: { a: { duration: 600 }, b: null },
    history: [{ phase: "orders", side: "b" }, { phase: "orders", side: "a" }] })], [[9, 1]]);
});
test("12 GiB admits three independent checkpoint segments before the initial interval completes", async t => {
  const dir = path.resolve(".test-work", "replay-scheduler-" + crypto.randomUUID());
  await fs.mkdir(dir, { recursive: true });
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const segments = Array.from({ length: 5 }, (_, i) => ({
    from: i * 10, to: (i + 1) * 10, start: i ? { rawBytes: i * 180 * 1024 ** 2, time: i * 3000 } : null,
    reservationMb: 4096,
  }));
  const limit = Math.min(3, require("node:os").availableParallelism()), started = [], messages = [];
  let release;
  const gate = new Promise(resolve => { release = resolve; });
  const results = await pool(segments, { dir, replayConcurrency: 4, replayMemoryMb: 12288 }, m => messages.push(m),
    async data => {
      started.push(data.segment.from);
      if (started.length === limit) release();
      await gate;
      return { proof: { time: data.segment.to }, profile: { snapshots: 1 } };
    });
  assert.equal(results.scheduling.workers, limit);
  assert.equal(results.scheduling.peakReservedMb, 4096 * limit);
  assert.ok(started.indexOf(40) < started.indexOf(0), "No initial-segment dependency or serial checkpoint loading.");
  assert.ok(messages.some(m => m.phase === "segment-starting" && m.activeWorkers === limit));
  assert.deepEqual(results.map(r => r.segment.from), segments.map(s => s.from), "Completion order never changes stitching order.");
});
