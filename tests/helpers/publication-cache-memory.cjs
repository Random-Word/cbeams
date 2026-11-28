"use strict";
const C = require(process.env.COMBAT_SOURCE || "../../combat-model.js");
const immediate = () => new Promise(resolve => setImmediate(resolve));
async function collect() {
  for (let i = 0; i < 3; i++) { global.gc(); await immediate(); }
}
async function main() {
  const sources = Array.from({ length: 350000 }, (_, epoch) => Object.freeze({ epoch }));
  await collect();
  const before = process.memoryUsage().heapUsed;
  for (const source of sources) if (!C.isImmutablePublication(source)) throw Error("Certification failed.");
  await collect();
  const certificateHeap = process.memoryUsage().heapUsed - before;
  const retainedSources = sources.reduce((n, source, epoch) => n + (source.epoch === epoch), 0);
  if (C.copyPublication(sources[0]) !== sources[0]) throw Error("An expired certificate cannot prevent safe borrowing.");
  console.log(JSON.stringify({ certificateHeap, retainedSources }));
}
main().catch(error => { console.error(error); process.exitCode = 1; });
