"use strict";
const fs = require("node:fs"), path = require("node:path"), crypto = require("node:crypto"), Module = require("node:module");
const { hashJSON } = require("../json-hash.cjs");
function isolatedSources(root, buildId, { overrides = {}, candidateRoot = root } = {}) {
  const dir = path.join(root, "builds", buildId), manifest = JSON.parse(fs.readFileSync(path.join(dir, "manifest.json")));
  const files = new Map(), digest = crypto.createHash("sha256"), modules = new Map(), metrics = { advanceCalls: 0, advances: [] };
  for (const name of manifest.files) {
    if (!/^[a-z0-9-]+\.(js|css|html)$/.test(name)) throw new Error("Invalid benchmark pinned-source name.");
    const source = fs.readFileSync(path.join(dir, name), "utf8"); files.set(name, source);
    digest.update(name + "\0" + source + "\0");
  }
  if (digest.digest("hex") !== buildId || manifest.id !== buildId) throw new Error("Benchmark source digest mismatch.");
  for (const [name, source] of Object.entries(overrides)) {
    if (!files.has(name) || !name.endsWith(".js") || typeof source !== "string") throw new Error("Invalid explicit benchmark source override.");
    files.set(name, source);
  }
  const actualDigest = crypto.createHash("sha256");
  for (const name of manifest.files) actualDigest.update(name + "\0" + files.get(name) + "\0");
  const actualBuildId = actualDigest.digest("hex");
  function load(name) {
    if (modules.has(name)) return modules.get(name).exports;
    if (!name.endsWith(".js") || !files.has(name)) throw new Error("Unlisted benchmark engine dependency.");
    const filename = Object.hasOwn(overrides, name) ? path.join(candidateRoot, "candidate-sources", actualBuildId, name) :
      path.join(dir, name), mod = new Module(filename);
    mod.filename = filename; modules.set(name, mod);
    mod.require = request => {
      if (["node:crypto", "node:util"].includes(request)) return require(request);
      if (!/^\.\/[a-z0-9-]+\.js$/.test(request)) throw new Error("Unsupported benchmark engine import.");
      return load(request.slice(2));
    };
    const extra = name === "system-battle.js" ? "\nmodule.exports.__benchmarkBuildRunner = buildRunner;\n" : "";
    mod._compile(files.get(name) + extra, mod.filename);
    if (name === "combat-model.js") {
      const api = mod.exports;
      mod.exports = { ...api, createInteractiveRun(...args) {
        const runner = api.createInteractiveRun(...args);
        return Object.freeze({ ...runner, advance(...input) {
          metrics.advanceCalls++; metrics.advances.push({ seconds: input[1] });
          return runner.advance(...input);
        } });
      } };
    }
    return mod.exports;
  }
  return { game: load("system-model.js"), battle: load("system-battle.js"), policy: load("system-policy.js"), metrics,
    source: { archivedBuildId: buildId, actualBuildId, overriddenFiles: Object.keys(overrides) } };
}
async function restoreRuntime(graph, world, checkpoint) {
  if (checkpoint.time !== world.time || checkpoint.journalLength !== world.engagement.journal.length ||
      checkpoint.runner.state.nodes.length > 4000000)
    throw new Error("Benchmark runtime is not the complete accepted late boundary.");
  if (world.engagement.journal.some(entry => entry.stepFlights))
    throw new Error("Warm-cache proof requires the already compacted canonical journal.");
  const before = hashJSON(world), original = world.engagement.runnerCheckpoint, count = graph.metrics.advanceCalls;
  let runtime;
  try {
    world.engagement.runnerCheckpoint = checkpoint;
    runtime = await graph.battle.__benchmarkBuildRunner(world, graph.game);
  } finally { world.engagement.runnerCheckpoint = original; }
  if (graph.metrics.advanceCalls !== count) throw new Error("Runtime restore unexpectedly replayed physical history.");
  if (hashJSON(world) !== before || hashJSON(runtime.chunk.frame) !== checkpoint.frameHash)
    throw new Error("Warm restore changed canonical world or paused frame.");
  return { canonicalHash: before, frameHash: checkpoint.frameHash, historicalAdvanceCalls: 0,
    time: world.time, journalLength: checkpoint.journalLength };
}
module.exports = { isolatedSources, restoreRuntime };
