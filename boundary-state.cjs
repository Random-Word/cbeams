"use strict";
const modules = new Map();
function register(name, { version, exportState, importState }) {
  if (!/^[a-z][a-z0-9-]*$/.test(name) || !Number.isSafeInteger(version) || version < 1 ||
      typeof exportState !== "function" || typeof importState !== "function" || modules.has(name))
    throw new TypeError("Register a unique boundary-state module with a positive version and export/import functions.");
  modules.set(name, { version, exportState, importState });
  return () => modules.delete(name);
}
async function capture(world) {
  const state = {};
  for (const [name, module] of modules)
    state[name] = { version: module.version, state: await module.exportState(world) };
  return state;
}
async function restore(world, state = {}) {
  for (const [name, saved] of Object.entries(state)) {
    const module = modules.get(name);
    if (!module || module.version !== saved.version)
      throw Object.assign(new Error(`Unsupported saved state module: ${name}.`), { code: "SAVE_SCHEMA" });
    await module.importState(world, saved.state);
  }
  for (const name of modules.keys())
    if (!Object.hasOwn(state, name))
      throw Object.assign(new Error(`Missing saved state module: ${name}.`), { code: "SAVE_SCHEMA" });
}
module.exports = { register, capture, restore };
