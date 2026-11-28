"use strict";
const assert = require("node:assert/strict");
const fs = require("node:fs");
const Module = require("node:module");
const path = require("node:path");

const ROOT = path.resolve(__dirname, "..", "..");
const SYSTEM_SUBMODULES = new Set([
  "system-model.js",
  "system-core.js",
  "system-sensing.js",
  "system-navigation.js",
  "system-forecast.js",
  "system-validation.js",
]);

// Loads an isolated copy of the system-model composition graph without mutating
// the process-wide SystemCore / PlayStateCore / Topology bindings.
//   stubs:  { "./combat-model.js": customCombat, ... }
//   patch:  { "system-forecast.js": src => ..., ... } (asserts each patch changes source)
//   expose: { "system-sensing.js": ["surveyBaseline", ...], ... }
//   playState: optional PlayState object to wire into SystemCore (e.g. a monkey-patched Play)
function loadIsolatedSystem({ stubs = {}, patch = {}, expose = {}, playState = null, hooks = {} } = {}) {
  const cache = new Map();
  const baseRequire = Module.createRequire(path.join(ROOT, "system-model.js"));
  const exposed = {};

  function compileSubmodule(file) {
    if (cache.has(file)) return cache.get(file);
    const filename = path.join(ROOT, file);
    let source = fs.readFileSync(filename, "utf8");
    if (patch[file]) {
      const next = patch[file](source);
      assert.notEqual(next, source, `loadIsolatedSystem: patch for ${file} did not match any source text`);
      source = `const __hooks = require("./__test_hooks__");\n${next}`;
    }
    if (expose[file] && expose[file].length) {
      // For create(ctx, deps) sub-modules, capture exposed locals when create() runs.
      const names = expose[file].join(", ");
      const hook = `  if (typeof module !== "undefined" && module.exports) module.exports.__captured = { ${names} };\n`;
      const marker = "\n  return {";
      const idx = source.lastIndexOf(marker);
      assert.ok(idx >= 0, `loadIsolatedSystem: could not locate factory return in ${file}`);
      source = source.slice(0, idx) + "\n" + hook + source.slice(idx);
    }
    const mod = new Module(filename, module);
    mod.filename = filename;
    mod.paths = module.paths;
    mod.require = id => {
      if (id === "./__test_hooks__") return hooks;
      if (Object.prototype.hasOwnProperty.call(stubs, id)) return stubs[id];
      if (id.startsWith("./")) {
        const name = id.slice(2);
        if (SYSTEM_SUBMODULES.has(name)) return compileSubmodule(name);
      }
      return baseRequire(id);
    };
    mod._compile(source, filename);
    cache.set(file, mod.exports);
    return mod.exports;
  }

  const SystemCore = compileSubmodule("system-core.js");
  const Captains = stubs["./captain-model.js"] || baseRequire("./captain-model.js");
  const CaptainOrders = stubs["./captain-orders.js"] || baseRequire("./captain-orders.js");
  const Reactions = stubs["./captain-reactions.js"] || baseRequire("./captain-reactions.js");
  const MutualAid = stubs["./captain-mutual-aid.cjs"] || stubs["./captain-mutual-aid-core.cjs"] || baseRequire("./captain-mutual-aid-core.cjs");
  const PlayStateCore = stubs["./play-state-core.js"] || baseRequire("./play-state-core.js");
  const Skirmish = stubs["./skirmish-scenario.js"] || baseRequire("./skirmish-scenario.js");
  const StrikePlans = stubs["./pattern-strike.js"] || baseRequire("./pattern-strike.js");

  const hostHooks = { system: null, captains: Captains };
  const wiredPlayState = playState || PlayStateCore.createPlayState(hostHooks);
  const systemApi = SystemCore.createSystemCore({
    Captains,
    CaptainOrders,
    Reactions,
    MutualAid,
    PlayState: wiredPlayState,
    Skirmish,
    StrikePlans,
  });
  hostHooks.system = systemApi;
  for (const [file, names] of Object.entries(expose)) {
    const mod = cache.get(file);
    assert.ok(mod && mod.__captured, `loadIsolatedSystem: failed to capture exposed symbols from ${file}`);
    for (const name of names) {
      assert.notEqual(mod.__captured[name], undefined, `loadIsolatedSystem: ${file} exposed undefined symbol ${name}`);
      exposed[name] = mod.__captured[name];
    }
  }
  return Object.assign(hooks, systemApi, exposed, { __playState: wiredPlayState, __submodules: cache });
}

module.exports = { loadIsolatedSystem };
