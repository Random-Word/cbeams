"use strict";
const { Session } = require("node:inspector");
const { readFileSync } = require("node:fs");
const { fileURLToPath } = require("node:url");
const path = require("node:path");
const acorn = require("acorn");

const root = path.resolve(__dirname, "../..");
const profileFiles = [
  "system-navigation.js", "system-forecast.js", "system-sensing.js", "system-battle.js",
  "system-formation.js", "system-intercept.js", "combat-model.js", "combat-passive.js",
  "combat-fire-control.js", "fleet-contact-bubbles.js", "module-physics.js",
];
const staticKey = key => key?.type === "Identifier" ? key.name :
  typeof key?.value === "string" ? key.value : null;

function functionInventory(source) {
  const found = [];
  function walk(node, parent) {
    if (!node?.type) return;
    if (["FunctionDeclaration", "FunctionExpression", "ArrowFunctionExpression"].includes(node.type)) {
      const property = parent?.type === "Property" || parent?.type === "MethodDefinition";
      const name = node.id?.name || (property ? staticKey(parent.key) :
        parent?.type === "VariableDeclarator" ? staticKey(parent.id) :
        parent?.type === "AssignmentExpression" ? staticKey(parent.left.property ?? parent.left) : null);
      if (name) found.push({ name, start: property && (parent.method || parent.kind !== "init") ? parent.start : node.start,
        end: node.end, body: source.slice(node.start, node.end) });
    }
    for (const value of Object.values(node)) {
      if (Array.isArray(value)) for (const child of value) walk(child, node);
      else if (value && typeof value === "object") walk(value, node);
    }
  }
  walk(acorn.parse(source, { ecmaVersion: "latest" }));
  return found;
}

async function computationProfile(run) {
  const inventories = new Map(profileFiles.map(file => [file, functionInventory(readFileSync(path.join(root, file), "utf8"))]));
  const session = new Session(), total = new Map(), scripts = new Map();
  session.connect();
  const post = (method, options = {}) => new Promise((resolve, reject) =>
    session.post(method, options, (error, result) => error ? reject(error) : resolve(result)));
  let started = false;
  try {
    await post("Debugger.enable");
    await post("Profiler.enable");
    await post("Profiler.startPreciseCoverage", { callCount: true, detailed: false });
    started = true;
    async function snapshot() {
      const counts = new Map();
      const { result } = await post("Profiler.takePreciseCoverage");
      for (const { scriptId, url, functions } of result) {
        if (!url.startsWith("file:")) continue;
        const file = path.relative(root, fileURLToPath(url));
        if (file.startsWith("../") || file.includes("/") || !file.endsWith(".js")) continue;
        const original = inventories.get(file);
        let keys = scripts.get(scriptId);
        if (original && !keys) {
          const { scriptSource } = await post("Debugger.getScriptSource", { scriptId });
          keys = new Map();
          for (const fn of functionInventory(scriptSource)) {
            const matches = original.filter(row => row.name === fn.name && row.body === fn.body);
            // A patched test copy can prove only the unmodified functions in
            // it. Position, not name alone, distinguishes same-name functions.
            const match = matches.length === 1 ? matches[0] :
              matches.find(row => row.start === fn.start && row.end === fn.end);
            if (match) keys.set(`${fn.start}:${fn.end}`, match);
          }
          scripts.set(scriptId, keys);
        }
        for (const { functionName, ranges: [{ startOffset, endOffset, count }] } of functions) {
          if (!functionName || !count) continue;
          const key = `${file}:${functionName}`;
          counts.set(key, (counts.get(key) ?? 0) + count);
          const row = keys?.get(`${startOffset}:${endOffset}`);
          if (row) total.set(row, (total.get(row) ?? 0) + count);
        }
      }
      return counts;
    }
    await run(snapshot);
    return [...inventories].flatMap(([file, functions]) => functions.map(fn => ({
      key: `${file}:${fn.name}`, start: fn.start, count: total.get(fn) ?? 0,
    })));
  } finally {
    try { if (started) await post("Profiler.stopPreciseCoverage"); } finally { session.disconnect(); }
  }
}

module.exports = { computationProfile };
