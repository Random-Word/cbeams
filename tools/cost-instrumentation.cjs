"use strict";
// This loader is installed only in instrumented benchmark subprocesses.
const fs = require("node:fs");
const path = require("node:path");
const Module = require("node:module");
const ROOT = path.resolve(__dirname, "..");
const categories = ["jsonStringify", "jsonParse", "structuredClone", "objectFreeze", "cryptoHash",
  "cloneHelper", "freezeWalker", "certification", "associationCandidates", "historyQueries",
  "lightConeQueries", "uniqueRootsSolved", "quadraticRootsSolved", "reportDeliveryCalls", "objectDifference", "integrationCalls", "guidanceCalls",
  "fireEvaluationCalls", "contactMatchesIdCalls", "orbitalInterceptCalls", "fitPassiveRaysCalls", "coalesceTracksCalls"];
let counts, sites, coverage;
const cloneSites = new Map();
function reset() {
  counts = Object.fromEntries(categories.map(key => [key, null]));
  sites = new Map();
}
reset();
coverage = new Map();
function register(kind, site) {
  coverage.set(site, kind);
  if (counts[kind] === null) counts[kind] = 0;
}
function hit(kind, site) {
  counts[kind] = (counts[kind] ?? 0) + 1;
  sites.set(site, (sites.get(site) || 0) + 1);
}
const meter = {
  hit,
  jsonStringify(site, json, ...args) {
    hit("jsonStringify", site);
    if (cloneSites.has(site)) hit("cloneHelper", cloneSites.get(site));
    return json.stringify(...args);
  },
  jsonParse(site, json, ...args) { hit("jsonParse", site); return json.parse(...args); },
  structuredClone(site, ...args) { hit("structuredClone", site); return globalThis.structuredClone(...args); },
  objectFreeze(site, ...args) { hit("objectFreeze", site); return Object.freeze(...args); },
  cryptoHash(site, crypto, ...args) { hit("cryptoHash", site); return crypto.createHash(...args); },
};
function codeMask(source) {
  const mask = source.split("");
  const blank = (start, end) => { for (let j = start; j < end; j++) if (mask[j] !== "\n") mask[j] = " "; };
  for (let i = 0; i < source.length;) {
    const start = i, char = source[i], next = source[i + 1];
    if (char === "/" && next === "/") {
      while (i < source.length && source[i] !== "\n") i++;
      blank(start, i);
    } else if (char === "/" && next === "*") {
      i = source.indexOf("*/", i + 2);
      i = i < 0 ? source.length : i + 2; blank(start, i);
    } else if (["'", '"', "`"].includes(char)) {
      i++;
      while (i < source.length) {
        if (source[i] === "\\") i += 2;
        else if (source[i++] === char) break;
      }
      blank(start, i);
    } else i++;
  }
  return mask.join("");
}
function transform(source, filename) {
  const file = path.relative(ROOT, filename);
  const mask = codeMask(source), edits = [];
  let line = 1, previous = 0;
  const mark = (kind, line) => {
    const site = `${file}:${line}:${kind}`;
    register(kind, site);
    return JSON.stringify(site);
  };
  // Only syntactically narrow, named call forms are rewritten. Aliases/dynamic calls
  // are intentionally not claimed as covered. The original receiver is preserved.
  const calls = /\bJSON\.(?:stringify|parse)\s*\(|\bObject\.freeze\s*\(|(?<![.\w])structuredClone\s*\(|(?:require\(["'](?:node:)?crypto["']\)|\bcrypto)\.createHash\s*\(|\bfunction\s+(clone|cloneJSON|deepClone|freeze|deepFreeze|freezeDelta|certifyPublication|associationGate|sampleHistory|retardedSample|deliver|receiveAndFuse|objectFlightDelta|integrateStep|integrate|navigation|fireEvaluation|contactMatchesId|predictOrbitalIntercept|fitPassiveRays|coalesceTracks)\s*\((?:[^()]|\([^()]*\))*\)\s*\{|\bclone = \w+ => \{/g;
  for (const match of source.matchAll(calls)) {
    const offset = match.index, text = match[0];
    for (let i = previous; i < offset; i++) if (source[i] === "\n") line++;
    previous = offset;
    if (mask[offset] === " ") continue;
    let replacement;
    if (text.startsWith("JSON.")) {
      const kind = text.includes("stringify") ? "jsonStringify" : "jsonParse";
      const site = mark(kind, line);
      const prefix = source.slice(source.lastIndexOf("\n", offset) + 1, offset);
      if (kind === "jsonStringify" && /\bclone = \w+ => [^{]/.test(prefix)) {
        const cloneSite = JSON.parse(mark("cloneHelper", line));
        cloneSites.set(JSON.parse(site), cloneSite);
      }
      replacement = `__cost.${kind}(${site}, JSON, `;
    } else if (text.startsWith("Object.")) replacement = `__cost.objectFreeze(${mark("objectFreeze", line)}, `;
    else if (text.startsWith("structuredClone")) replacement = `__cost.structuredClone(${mark("structuredClone", line)}, `;
    else if (text.includes(".createHash")) replacement =
      `__cost.cryptoHash(${mark("cryptoHash", line)}, ${text.slice(0, text.indexOf(".createHash"))}, `;
    else {
      const name = match[1] ?? "clone";
      const kind = /^(clone|deepClone)/.test(name) ? "cloneHelper" :
        /^(freeze|deepFreeze)/.test(name) ? "freezeWalker" :
        ({ certifyPublication: "certification", associationGate: "associationCandidates",
          sampleHistory: "historyQueries", retardedSample: "lightConeQueries",
          deliver: "reportDeliveryCalls", receiveAndFuse: "reportDeliveryCalls",
          objectFlightDelta: "objectDifference", integrateStep: "integrationCalls",
          integrate: "integrationCalls", navigation: "guidanceCalls", fireEvaluation: "fireEvaluationCalls",
          contactMatchesId: "contactMatchesIdCalls", predictOrbitalIntercept: "orbitalInterceptCalls",
          fitPassiveRays: "fitPassiveRaysCalls", coalesceTracks: "coalesceTracksCalls" })[name];
      replacement = `${text} __cost.hit(${JSON.stringify(kind)}, ${mark(kind, line)});`;
    }
    edits.push({ offset, length: text.length, replacement });
  }
  if (["combat-model.js", "ordinary-history.js"].includes(file)) {
    const completions = /const time = \(lo \+ hi\) \/ 2, (?:s|sample) = |const sample = sampleAt\(time\);/g;
    for (const match of source.matchAll(completions)) {
      if (mask[match.index] === " ") continue;
      const atLine = source.slice(0, match.index).split("\n").length;
      const quadratic = match[0] === "const sample = sampleAt(time);";
      edits.push({ offset: match.index, length: 0,
        replacement: `__cost.hit("uniqueRootsSolved", ${mark("uniqueRootsSolved", atLine)}); ` +
          (quadratic ? `__cost.hit("quadraticRootsSolved", ${mark("quadraticRootsSolved", atLine)}); ` : "") });
    }
  }
  if (!edits.length) return source;
  let result = source;
  for (const edit of edits.sort((a, b) => b.offset - a.offset)) result =
    result.slice(0, edit.offset) + edit.replacement + result.slice(edit.offset + edit.length);
  const binding = `const __cost = require(${JSON.stringify(__filename)}).meter; `;
  // Keep the module's strict-mode directive, and keep original line numbers.
  return /^\s*["']use strict["'];/.test(result) ?
    result.replace(/^(\s*["']use strict["'];)/, `$1 ${binding}`) : binding + result;
}
function install() {
  if (process.env.CBEAMS_COST_COUNTERS !== "1") return false;
  const original = Module._extensions[".js"];
  const loader = (module, filename) => {
    if (path.dirname(filename) !== ROOT) return original(module, filename);
    const source = fs.readFileSync(filename, "utf8");
    module._compile(transform(source, filename), filename);
  };
  Module._extensions[".js"] = loader;
  Module._extensions[".cjs"] = loader;
  return true;
}
function snapshot() {
  return { counts: { ...counts }, sites: [...sites].map(([site, calls]) => ({ site, calls }))
    .sort((a, b) => b.calls - a.calls).slice(0, 40),
  coverage: [...coverage].map(([site, kind]) => ({ site, kind })) };
}
function begin() {
  reset();
  for (const kind of coverage.values()) counts[kind] = 0;
}
module.exports = { install, begin, snapshot, transform, categories, meter };
