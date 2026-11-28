"use strict";
const fs = require("node:fs");
const path = require("node:path");
const Module = require("node:module");
const { createCapture, instrumentCombat, combatFacings } = require("./replay-facings.cjs");
const { instrumentProjection } = require("./replay-render.cjs");
const observers = new WeakMap(), facings = createCapture(), installed = new Map();
function scheduling(source) {
  const marker = "    const stepStart = w.time;";
  const pause = "    await new Promise(resolve => setImmediate(resolve));\n";
  source = source.includes(pause + marker) ? source : source.replace(marker, pause + marker);
  const replay = "      chunk = await runner.advance(elapsed === 0";
  const replayPause = "      await new Promise(resolve => setImmediate(resolve));\n";
  return source.includes(replayPause + replay) ? source : source.replace(replay, replayPause + replay);
}
function loadScheduling(buildDir) {
  const filename = path.join(buildDir, "system-battle.js");
  if (!require.cache[filename]) {
    try { compile(filename, scheduling(fs.readFileSync(filename, "utf8"))); }
    catch (error) { if (error.code !== "ENOENT") throw error; }
  }
  return require(path.join(buildDir, "system-model.js"));
}
function dispatch(w, method, ...args) { observers.get(w)?.[method](...args); }
function compile(filename, source) {
  const loaded = new Module(filename, module);
  loaded.filename = filename; loaded.paths = Module._nodeModulePaths(path.dirname(filename));
  require.cache[filename] = loaded;
  try { loaded._compile(source, filename); loaded.loaded = true; return loaded.exports; }
  catch (error) { delete require.cache[filename]; throw error; }
}
const NATIVE = "cbeams.liveReplayHooks", ENGINE = ["combat-model.js", "system-model.js", "system-battle.js"];
const registry = Object.freeze({ facings, combatFacings, dispatch });
// Sources are already pinned and integrity-checked by the host. Builds with
// native hooks are required normally: every consumer shares one module
// instance, whatever was loaded first. Older builds are instrumented in memory
// only, as reconstruction does, and never if a plain engine copy is already
// loaded (a second combat-model would split frame settlement and freshness state).
function load(buildDir) {
  if (installed.has(buildDir)) return installed.get(buildDir);
  const read = name => fs.readFileSync(path.join(buildDir, name), "utf8");
  const readOptional = name => {
    try { return read(name); }
    catch (error) { if (error.code === "ENOENT") return ""; throw error; }
  };
  const source = read("system-model.js"), core = readOptional("system-core.js");
  const battle = read("system-battle.js"), combat = read("combat-model.js"), combatHelpers = readOptional("combat-helpers.js");
  if ([combat + combatHelpers, source + core, battle].every(text => text.includes(NATIVE))) {
    const current = globalThis[Symbol.for(NATIVE)];
    if (current && current !== registry) throw new Error("Another live replay hook registry is installed.");
    globalThis[Symbol.for(NATIVE)] = registry;
    const game = require(path.join(buildDir, "system-model.js"));
    installed.set(buildDir, game);
    return game;
  }
  if (ENGINE.some(name => require.cache[path.join(buildDir, name)])) return require(path.join(buildDir, "system-model.js"));
  const step = "moveShips(w, dt); afterStep(w, dt);", event = "w.events.push({ time: w.time, type, ...details });";
  const tacticalStep = battle.includes("S.afterStep(w, dt, frame);") ? "S.afterStep(w, dt, frame);" : "S.afterStep(w, dt);";
  if (![step, event].every(marker => source.includes(marker)) ||
      !battle.includes(tacticalStep) || !battle.includes("battle.chunk = chunk;") ||
      instrumentCombat(combat) === combat) return require(path.join(buildDir, "system-model.js"));
  const prefix = `const __liveReplay = require(${JSON.stringify(__filename)});\n`;
  compile(path.join(buildDir, "combat-model.js"), prefix + instrumentCombat(combat)
    .replaceAll("global.__cbeamsReplayFacingCapture", "__liveReplay.facings")
    .replaceAll("global.__cbeamsReplayCombatFacings", "__liveReplay.combatFacings"));
  const game = compile(path.join(buildDir, "system-model.js"), prefix + instrumentProjection(source)
    .replace(step, step + ' __liveReplay.dispatch(w, "sample", w);')
    .replace(event, event + ' __liveReplay.dispatch(w, "event", w.events.at(-1));'));
  compile(path.join(buildDir, "system-battle.js"), prefix + scheduling(battle)
    .replace(tacticalStep, tacticalStep + ' __liveReplay.dispatch(w, "sample", w, false, frame);')
    .replace("battle.chunk = chunk;", 'battle.chunk = chunk; __liveReplay.dispatch(w, "combat", chunk, origin);'));
  installed.set(buildDir, game);
  return game;
}
module.exports = { load, loadScheduling, scheduling, dispatch, observers, facings, combatFacings };
