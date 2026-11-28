"use strict";
const fs = require("node:fs"), path = require("node:path");
const dir = path.resolve(process.argv[2]), profile = JSON.parse(fs.readFileSync(path.join(dir, "late.cpuprofile")));
const proof = JSON.parse(fs.readFileSync(path.join(dir, "closeout-proof.json")));
const nodes = new Map(profile.nodes.map(node => [node.id, node])), parents = new Map();
for (const node of profile.nodes) for (const child of node.children || []) parents.set(child, node.id);
const self = new Map(), inclusive = new Map(), buckets = {}, families = {};
const familyMatchers = {
  retardedHistory: frame => /^(retardedSample|sampleHistoryValue|sampleHistory)$/.test(frame.functionName) && /combat-model/.test(frame.url),
  fleetIntelligence: frame => /fleet-intelligence/.test(frame.url),
  triangulation: frame => /triangulate/.test(frame.functionName) && /system-model/.test(frame.url),
  checkpoint: frame => /combat-checkpoint/.test(frame.url),
  jsonHash: frame => /json-hash/.test(frame.url),
};
function classify(chain) {
  const has = (name, file) => chain.some(frame => name.test(frame.functionName) && (!file || file.test(frame.url)));
  if (has(/^\(garbage collector\)$/)) return "GC";
  if (chain.some(frame => /json-hash\.cjs$/.test(frame.url))) return "bounded JSON hashing";
  if (has(/localWorld|observation|review/, /captain-model/)) return "captain review/private view/validation";
  if (has(/afterStep/, /system-model/)) return "system afterStep";
  if (has(/flightDelta|packFlights|flights|cloneFlights/, /system-battle/)) return "guidance snapshot/delta journal";
  if (chain.some(frame => /combat-model/.test(frame.url))) return "combat integration/sensors/association";
  if (has(/buildRunner/, /system-battle/)) return "runner restoration";
  if (has(/decisionState|decisionPoints/, /system-model/)) return "decision-state comparison";
  if (has(/^\(idle\)$/)) return "idle";
  return "other control/cloning/storage";
}
for (let i = 0; i < profile.samples.length; i++) {
  const id = profile.samples[i], ms = profile.timeDeltas[i] / 1000, chain = [];
  self.set(id, (self.get(id) || 0) + ms);
  for (let at = id; at; at = parents.get(at)) {
    const node = nodes.get(at); chain.push(node.callFrame);
    inclusive.set(at, (inclusive.get(at) || 0) + ms);
  }
  const category = classify(chain); buckets[category] = (buckets[category] || 0) + ms;
  for (const [name, match] of Object.entries(familyMatchers))
    if (chain.some(match)) families[name] = (families[name] || 0) + ms;
}
function ranked(times, lookup) {
  return [...times].sort((a, b) => b[1] - a[1]).slice(0, 35).map(([id, value]) => {
    const frame = lookup(id).callFrame;
    return { value, function: frame.functionName, file: path.basename(frame.url), line: frame.lineNumber + 1 };
  });
}
const totalMs = profile.timeDeltas.reduce((sum, value) => sum + value / 1000, 0);
const result = { sampledWallMs: totalMs, sampleCount: profile.samples.length,
  categories: Object.fromEntries(Object.entries(buckets).sort((a, b) => b[1] - a[1])
    .map(([name, ms]) => [name, { ms, percent: ms / totalMs * 100 }])),
  overlappingFamilyMs: families, self: ranked(self, id => nodes.get(id)),
  inclusive: ranked(inclusive, id => nodes.get(id)),
  note: "CPU-profile weights are elapsed sample intervals, not OS CPU. Ancestry categories are exclusive; family and named spans overlap. Allocation sampling includes collected objects and is not exact retained heap." };
if (fs.existsSync(path.join(dir, "late.heapprofile"))) {
  const heap = JSON.parse(fs.readFileSync(path.join(dir, "late.heapprofile")));
  const lookup = new Map(), sizes = new Map(), inherited = new Map(), categories = {};
  function visit(node, chain) {
    lookup.set(node.id, node); sizes.set(node.id, node.selfSize || 0);
    const frames = [node.callFrame, ...chain], category = classify(frames);
    categories[category] = (categories[category] || 0) + (node.selfSize || 0);
    const size = (node.selfSize || 0) + (node.children || []).reduce((sum, child) => sum + visit(child, frames), 0);
    inherited.set(node.id, size); return size;
  }
  const estimatedAllocatedBytes = visit(heap.head, []);
  result.allocations = { intervalBytes: proof.allocationSampling.intervalBytes, estimatedAllocatedBytes,
    categories, self: ranked(sizes, id => lookup.get(id)), inclusive: ranked(inherited, id => lookup.get(id)) };
}
result.measured = { reconstruction: proof.reconstruction, counterfactual: proof.counterfactual,
  optionalNonuniqueStructuralSamples: proof.optionalStructuralSamples,
  earlyStructure: proof.earlyStructure, acceptedStructure: proof.acceptedStructure,
  pausedActualRuntime: proof.runtimeExport,
  finalWorld: proof.final.hash, nativeLimitExceeded: proof.final.exceedsNativeStringLimit,
  mutableClone: proof.final.mutableClone, retainedBytes: proof.retainedBytes, peakRSSKiB: proof.resources.maxRSS,
  profileStorage: proof.storage.filter(row => row.phase === "counterfactual").reduce((sum, row) => ({
    calls: sum.calls + 1, logicalWriteBytes: sum.logicalWriteBytes + row.logicalWriteBytes,
    incrementalRecordingBytes: sum.incrementalRecordingBytes + row.incrementalRecordingBytes,
    archiveGrowthBytes: sum.archiveGrowthBytes + row.archiveGrowthBytes,
    wallMs: sum.wallMs + row.elapsedMs,
  }), { calls: 0, logicalWriteBytes: 0, incrementalRecordingBytes: 0, archiveGrowthBytes: 0, wallMs: 0 }),
  spans: proof.spans };
fs.writeFileSync(path.join(dir, "analysis.json"), JSON.stringify(result, null, 2) + "\n", { mode: 0o600 });
console.log(JSON.stringify({ sampledWallMs: result.sampledWallMs, categories: result.categories,
  families: result.overlappingFamilyMs, allocations: result.allocations?.categories,
  measured: { ...result.measured, spans: undefined }, self: result.self.slice(0, 15) }, null, 2));
