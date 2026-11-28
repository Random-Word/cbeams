"use strict";
// Bounded diagnostic only: retain production clone semantics and count their output.
const fs = require("node:fs"), path = require("node:path"), Module = require("node:module");
const assert = require("node:assert/strict"), inspector = require("node:inspector");
const S = require("../system-model.js");
function structures(value, counts = { objects: 0, arrays: 0 }) {
  if (value && typeof value === "object") {
    counts[Array.isArray(value) ? "arrays" : "objects"]++;
    for (const item of Object.values(value)) structures(item, counts);
  }
  return counts;
}
function fixture() {
  const world = S.create(1573, 12), bodyId = "planet-1", bearings = [];
  for (let index = 0; index < 64; index++) {
    const receivedAt = 700 + index * 3, position = S.bodyPose(world.bodies, bodyId, receivedAt);
    const x = position.x + 100000, y = position.y + index % 2 * 10000;
    let emissionAt = receivedAt;
    for (let iteration = 0; iteration < 6; iteration++) {
      const p = S.bodyPose(world.bodies, bodyId, emissionAt);
      emissionAt = receivedAt - Math.hypot(p.x - x, p.y - y) / S.RULES.lightSpeed;
    }
    const p = S.bodyPose(world.bodies, bodyId, emissionAt), anchored = index % 3 !== 0;
    bearings.push({ observerId: "own-receiver", apertureId: anchored ? "survey" : "mobile", x, y,
      receivedAt, anchored, bearing: anchored ? Math.atan2(p.y - y, p.x - x) : .5 + index / 10000,
      sigma: .001, spectrum: 0, spectrumSigma: 1,
      provenance: { evidenceId: "fixture-" + index, originId: "own-receiver",
        observedAt: emissionAt, sentAt: receivedAt - 1, arrivedAt: receivedAt } });
  }
  const receivedIntel = { contacts: {}, bearings, operations: {}, messages: [], friendly: {}, seen: {},
    surveyDirty: true, survey: { nextId: 2, mobile: { tracklets: [], tracks: [{
      id: "cargo-a-1", fix: { kind: "mobile", x: 1e8, y: 1e8, vx: 0, vy: 0, epoch: 650,
        positionSigma: 10, velocitySigma: .01 }, lastReceivedAt: 650,
    }] } } };
  world.time = 1000;
  world.ships = [{ id: "own-receiver", side: "a", alive: true, layer: 0, x: 0, y: 0,
    nextFleetReport: 1e9, receivedIntel }];
  return world;
}
function profiledCosts(file) {
  const profile = JSON.parse(fs.readFileSync(file)), rows = {};
  const size = node => node.selfSize + (node.children || []).reduce((sum, child) => sum + size(child), 0);
  function visit(node, fleet = false, stack = []) {
    const frame = node.callFrame || {};
    fleet ||= frame.url?.endsWith("fleet-intelligence.js");
    const name = frame.functionName, parent = stack.at(-1)?.functionName;
    const key = fleet && frame.url?.endsWith("system-model.js") &&
      ["triangulate", "triangulateEvidence", "inferTrackSettlement", "bodyPose"].includes(name) ? name :
      frame.url?.endsWith("fleet-intelligence.js") && name === "clone" ? "clone-under-" + parent : null;
    if (key) {
      const row = rows[key] ||= { selfBytes: 0, inclusiveBytes: 0 };
      row.selfBytes += node.selfSize; row.inclusiveBytes += size(node);
    }
    for (const child of node.children || []) visit(child, fleet, [...stack, frame]);
  }
  visit(profile.head);
  return { file, totalEstimatedAllocatedBytes: size(profile.head), rows };
}
async function main() {
  const filename = path.resolve(__dirname, "../fleet-intelligence.js");
  const source = fs.readFileSync(filename, "utf8");
  const needle = "const clone = x => JSON.parse(JSON.stringify(x));";
  assert.equal(source.split(needle).length, 2);
  const cloneRows = [], mod = new Module(filename);
  let survey, bearings;
  mod.filename = filename; mod.paths = module.paths;
  mod.__clone = input => {
    const encoded = JSON.stringify(input), result = JSON.parse(encoded);
    cloneRows.push({ kind: input === survey ? "previous-survey" : input === bearings ? "received-bearings" : "other",
      encodedBytes: Buffer.byteLength(encoded), ...structures(result) });
    return result;
  };
  mod._compile(source.replace(needle, "const clone = x => module.__clone(x);"), filename);
  const world = fixture(), received = world.ships[0].receivedIntel;
  mod.exports.advance(world, S);
  cloneRows.length = 0;
  const session = new inspector.Session(); session.connect();
  const post = (name, args = {}) => new Promise((resolve, reject) =>
    session.post(name, args, (error, result) => error ? reject(error) : resolve(result)));
  await post("HeapProfiler.startSampling", { samplingInterval: 16384,
    includeObjectsCollectedByMajorGC: true, includeObjectsCollectedByMinorGC: true });
  const perStep = [], before = JSON.stringify(received.bearings);
  for (let iteration = 0; iteration < 16; iteration++) {
    survey = received.survey; bearings = received.bearings;
    const prior = JSON.stringify(survey), oldRay = survey.anchored.bearings[0];
    const definitelyReplaced = { anchoredBearings: survey.anchored.bearings, mobileBearings: survey.mobile.bearings };
    received.surveyDirty = true; world.time += 1;
    mod.exports.advance(world, S);
    assert.equal(JSON.stringify(survey), prior, "Old survey output remains independent.");
    assert.notEqual(received.survey.anchored.bearings[0], oldRay);
    assert.notEqual(received.survey.anchored.bearings[0], received.bearings.find(ray => ray.anchored));
    perStep.push({ iteration, oldNestedBearingJSONBytes: Buffer.byteLength(JSON.stringify(definitelyReplaced)),
      oldNestedBearingStructures: structures(definitelyReplaced),
      previousSurveyJSONBytes: Buffer.byteLength(prior) });
  }
  assert.equal(JSON.stringify(received.bearings), before, "Delivered evidence is unchanged.");
  const sampled = (await post("HeapProfiler.stopSampling")).profile;
  session.disconnect();
  const sum = node => node.selfSize + (node.children || []).reduce((total, child) => total + sum(child), 0);
  const totals = {};
  for (const row of cloneRows) {
    const total = totals[row.kind] ||= { calls: 0, encodedBytes: 0, objects: 0, arrays: 0 };
    total.calls++; total.encodedBytes += row.encodedBytes; total.objects += row.objects; total.arrays += row.arrays;
  }
  const diagnostic = { type: "Existing-profile attribution plus bounded unchanged-production receiver fixture",
    fixture: { receivers: 1, receivedBearings: received.bearings.length, steps: perStep.length,
      note: "Repeated same-evidence dirty calls intentionally favor the largest possible reuse opportunity; not a late-world workload model.",
      currentCodeEstimatedAllocatedBytes: sum(sampled.head), cloneTotals: totals, perStep },
    profiles: [
      profiledCosts(".test-work/turn-cost-profile/warm-opt-1/host-only-3/allocation.heapprofile"),
      profiledCosts(".test-work/turn-cost-profile/history-single-copy-1/baseline-1/allocation.heapprofile"),
    ],
    finding: "No meaningful low-risk in-scope candidate selected. Cloning is outside the dominant16GB triangulation subtree; do not project a synthetic cloning percentage onto that subtree.",
    semantics: "Existing JSON cloning breaks aliases between old survey, current survey and delivered evidence. Reusing old derived subtrees would change that ownership without a new immutability contract. No production edits or reuse were performed." };
  const output = ".test-work/receiver-survey-materialization/diagnostic.json";
  fs.mkdirSync(path.dirname(output), { recursive: true });
  fs.writeFileSync(output, JSON.stringify(diagnostic, null, 2), { mode: 0o600, flag: "wx" });
  console.log(JSON.stringify({ output, fixture: { ...diagnostic.fixture, perStep: undefined },
    profiles: diagnostic.profiles }, null, 2));
}
if (require.main === module) main().catch(error => { console.error(error); process.exitCode = 1; });
module.exports = { fixture, structures, profiledCosts };
