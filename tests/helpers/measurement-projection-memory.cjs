"use strict";
const fs = require("node:fs"), path = require("node:path"), Module = require("node:module");
const filename = process.env.FLEET_SOURCE || path.resolve(__dirname, "../../fleet-intelligence.js");
const Combat = require(path.join(path.dirname(filename), "combat-model.js"));
const loaded = new Module(filename, module);
loaded.filename = filename; loaded.paths = Module._nodeModulePaths(path.dirname(filename));
loaded._compile(fs.readFileSync(filename, "utf8") + "\nmodule.exports.testProjection = measurement;", filename);
const immediate = () => new Promise(resolve => setImmediate(resolve));
async function collect() {
  for (let i = 0; i < 5; i++) { global.gc(); await immediate(); }
}
async function main() {
  const sources = Array.from({ length: 90000 }, (_, i) =>
    Combat.freezeJSON({ epoch: i, observationId: "observation-" + i, v: 1, deliveredAt: i + 2 }));
  for (const source of sources) Combat.isImmutablePublication(source);
  await collect();
  const before = process.memoryUsage().heapUsed, views = [];
  function project(source, keep) {
    const projection = loaded.exports.testProjection(source);
    if (projection === source) throw Error("The fixture must exercise actual normalization, not canonical borrowing.");
    return keep ? new WeakRef(projection) : null;
  }
  for (let i = 0; i < sources.length; i++) {
    const view = project(sources[i], i >= sources.length - 64);
    if (view) views.push(view);
  }
  await collect();
  const cacheHeap = process.memoryUsage().heapUsed - before;
  const retainedSources = sources.reduce((n, source, i) => n + (source.epoch === i), 0);
  console.log(JSON.stringify({ retainedSources, cacheHeap,
    collectedDerivedProjections: views.filter(view => !view.deref()).length }));
}
main().catch(error => { console.error(error); process.exitCode = 1; });
