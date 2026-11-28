"use strict";
const fs = require("node:fs"), path = require("node:path"), inspector = require("node:inspector");
const { load } = require("./history-allocation-prototype.cjs");
const calls = Number(process.env.HISTORY_PROBE_CALLS || 30000);
const output = process.argv[2] || ".test-work/history-allocation-proposal/probe.json";
const receiver = { x: 1000, y: 2000, layer: 0 };
const histories = Array.from({ length: 16 }, (_, historyIndex) =>
  Array.from({ length: 256 }, (_, index) => ({ time: index * .5, layer: 0, segment: 0,
    x: 10 + index * .1 + historyIndex, y: 20 - index * .03, vx: .2, vy: -.06, alive: true,
    signature: 1, radius: .5, drive: true, driveOn: false, deceiver: false, shieldOn: false,
    shieldHeading: 0, shieldWidth: 1, sensorOn: true, deceptionGroups: [],
    deceptionHeading: 0, deceptionWidth: 1, deceptionMode: "off", deceptionTargetId: null,
    sensorCount: 1, navigationAccelerationBound: .1, groupId: "h" + historyIndex, team: "b", sensors: [] })));
const session = new inspector.Session(); session.connect();
const post = (name, params = {}) => new Promise((resolve, reject) =>
  session.post(name, params, (error, result) => error ? reject(error) : resolve(result)));
async function run(variant, round) {
  const { api, sourceSHA256, baselineSHA256 } = load(variant);
  let checksum = 0;
  const iterate = count => {
    for (let index = 0; index < count; index++) {
      const value = api.retardedSample(histories[index % histories.length], receiver, 40 + index % 70, 100);
      checksum += value?.x || 0;
    }
  };
  iterate(5000); global.gc?.();
  await post("HeapProfiler.startSampling", { samplingInterval: 16384,
    includeObjectsCollectedByMajorGC: true, includeObjectsCollectedByMinorGC: true });
  const cpu = process.cpuUsage(), start = performance.now();
  iterate(calls);
  const wallMs = performance.now() - start, used = process.cpuUsage(cpu);
  const profile = (await post("HeapProfiler.stopSampling")).profile;
  const allocations = {};
  function visit(node) {
    const frame = node.callFrame, key = `${frame.functionName || "<anonymous>"}:${frame.lineNumber + 1}`;
    allocations[key] = (allocations[key] || 0) + node.selfSize;
    for (const child of node.children || []) visit(child);
  }
  visit(profile.head);
  return { variant, round, calls, wallMs, cpuMs: (used.user + used.system) / 1000, checksum,
    estimatedAllocatedBytes: Object.values(allocations).reduce((sum, bytes) => sum + bytes, 0),
    allocations, baselineSHA256, sourceSHA256 };
}
(async () => {
  const results = [];
  for (const [round, order] of [["AB", ["baseline", "scalar", "one-copy", "combined"]],
    ["BA", ["combined", "one-copy", "scalar", "baseline"]]]) {
    for (const variant of order) results.push(await run(variant, round));
  }
  session.disconnect();
  const proof = { type: "Synthetic allocation diagnostic, not whole-window performance evidence",
    historyCount: histories.length, historyPoints: histories[0].length, results };
  fs.mkdirSync(path.dirname(output), { recursive: true });
  fs.writeFileSync(output, JSON.stringify(proof, null, 2));
  console.log(JSON.stringify(results.map(({ allocations, ...row }) => row), null, 2));
})().catch(error => { session.disconnect(); console.error(error); process.exitCode = 1; });
