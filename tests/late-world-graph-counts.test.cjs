"use strict";
const test = require("node:test"), fs = require("node:fs"), path = require("node:path"), assert = require("node:assert/strict");
const { pack } = require("../combat-checkpoint.js");
const { countGraphNodes } = require("./late-world-graph-counts.cjs");
test("streamed graph counts cross tiny chunk boundaries and ignore brackets inside escaped strings", async t => {
  const root = path.resolve(".test-work/turn-cost-profile/graph-count-unit-" + require("node:crypto").randomUUID());
  fs.mkdirSync(root, { recursive: true }); t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const graph = pack({ a: [new Map([["escaped", '"nodes":[[[\\"']]), new Set([1])], b: "😃" });
  const file = path.join(root, "graph.json"); fs.writeFileSync(file, JSON.stringify({ graph }));
  const result = await countGraphNodes(file, graph.nodes.length, Infinity, 3);
  assert.deepEqual(result.counts, { object: 1, array: 1, map: 1, set: 1, rng: 0 });
});
