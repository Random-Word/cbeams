"use strict";
const OrdinaryHistory = require("./ordinary-history.js");
const SignalHistory = require("./signal-history.js");
// The graph encoding retains aliases, non-finite clocks, Maps and Sets. This is
// engine-internal state, never a commander observation or a provider input.
function pack(value) {
  const nodes = [], ids = new Map();
  function encode(v) {
    if (v === undefined) return ["undefined"];
    if (typeof v === "number" && !Number.isFinite(v)) return ["number", String(v)];
    if (typeof v === "number" && Object.is(v, -0)) return ["number", "-0"];
    if (v === null || typeof v !== "object" && typeof v !== "function") return v;
    if (ids.has(v)) return ["ref", ids.get(v)];
    const id = nodes.length;
    ids.set(v, id); nodes.push(null);
    if (typeof v === "function") {
      if (typeof v.checkpoint !== "function") throw new Error("Unserializable combat checkpoint function.");
      nodes[id] = ["rng", v.checkpoint()];
    } else if (v.moduleHistoryVersion === 2)
      nodes[id] = ["module-history", [encode(v.entries()), encode(v.endTime)]];
    else if (v.ordinaryHistoryVersion === 1 && typeof v.toArray === "function" && typeof v.append === "function")
      nodes[id] = [v.hullHistory ? "hull-history" : v.trajectoryHistory ? "trajectory-history" : "ordinary-history", encode(v.toArray())];
    else if (Number.isSafeInteger(v.numericSource) && v.numericSource >= 0)
      nodes[id] = ["numeric-history", v.numericSource];
    else if (typeof v.append === "function" && typeof v.replaceTail === "function" &&
        typeof v.retainFrom === "function" && typeof v.toArray === "function" && typeof v.stats === "function")
      nodes[id] = ["signal-history", [encode(v.toArray()), encode(v.stats().retainedFrom),
        ...(v.stats().stepState ? [true] : [])]];
    else if (v instanceof Map) nodes[id] = ["map", [...v].map(([k, item]) => [encode(k), encode(item)])];
    else if (v instanceof Set) nodes[id] = ["set", [...v].map(encode)];
    else if (Array.isArray(v)) nodes[id] = ["array", v.map(encode)];
    else {
      if (![Object.prototype, null].includes(Object.getPrototypeOf(v))) throw new Error("Unsupported combat checkpoint object.");
      nodes[id] = ["object", Object.entries(v).map(([k, item]) => [k, encode(item)])];
    }
    return ["ref", id];
  }
  const root = encode(value);
  return { version: 1, root, nodes };
}
async function packAsync(value, { signal } = {}) {
  const nodes = [], ids = new Map();
  function *encode(v) {
    yield;
    if (v === undefined) return ["undefined"];
    if (typeof v === "number" && !Number.isFinite(v)) return ["number", String(v)];
    if (typeof v === "number" && Object.is(v, -0)) return ["number", "-0"];
    if (v === null || typeof v !== "object" && typeof v !== "function") return v;
    if (ids.has(v)) return ["ref", ids.get(v)];
    const id = nodes.length;
    if (id >= 4000000) throw new Error("Idle export exceeds the native checkpoint graph contract.");
    ids.set(v, id); nodes.push(null);
    if (typeof v === "function") {
      if (typeof v.checkpoint !== "function") throw new Error("Unserializable combat checkpoint function.");
      nodes[id] = ["rng", v.checkpoint()];
    } else if (v.moduleHistoryVersion === 2)
      nodes[id] = ["module-history", [yield *encode(v.entries()), yield *encode(v.endTime)]];
    else if (v.ordinaryHistoryVersion === 1 && typeof v.toArray === "function" && typeof v.append === "function") {
      const entries = [], sampleId = nodes.length; nodes.push(["array", entries]);
      for (let i = 0; i < v.length; i++) entries.push(yield *encode(v.at(i)));
      nodes[id] = [v.hullHistory ? "hull-history" : v.trajectoryHistory ? "trajectory-history" : "ordinary-history", ["ref", sampleId]];
    } else if (Number.isSafeInteger(v.numericSource) && v.numericSource >= 0)
      nodes[id] = ["numeric-history", v.numericSource];
    else if (typeof v.append === "function" && typeof v.replaceTail === "function" &&
        typeof v.retainFrom === "function" && typeof v.toArray === "function" && typeof v.stats === "function") {
      // Materialize one retained sample at a time, not a synchronous toArray().
      const samples = [], sampleId = nodes.length;
      nodes.push(["array", samples]);
      for (let i = 0; i < v.length; i++) samples.push(yield *encode({ ...v.at(i) }));
      const stats = v.stats();
      nodes[id] = ["signal-history", [["ref", sampleId], yield *encode(stats.retainedFrom),
        ...(stats.stepState ? [true] : [])]];
    } else if (v instanceof Map) {
      const entries = []; nodes[id] = ["map", entries];
      for (const [key, item] of v) entries.push([yield *encode(key), yield *encode(item)]);
    } else if (v instanceof Set || Array.isArray(v)) {
      const entries = []; nodes[id] = [v instanceof Set ? "set" : "array", entries];
      for (const item of v) entries.push(yield *encode(item));
    } else {
      if (![Object.prototype, null].includes(Object.getPrototypeOf(v))) throw new Error("Unsupported combat checkpoint object.");
      const entries = []; nodes[id] = ["object", entries];
      for (const key of Object.keys(v)) entries.push([key, yield *encode(v[key])]);
    }
    return ["ref", id];
  }
  const iterator = encode(value);
  let result, visits = 0, sliceStarted = performance.now();
  do {
    signal?.throwIfAborted();
    result = iterator.next();
    if (++visits % 256 === 0 && performance.now() - sliceStarted >= 4) {
      await new Promise(resolve => setImmediate(resolve));
      sliceStarted = performance.now();
    }
  } while (!result.done);
  return { version: 1, root: result.value, nodes };
}
function unpack(data, random, numericHistory) {
  if (!data || data.version !== 1 || !Array.isArray(data.nodes) || data.nodes.length > 4000000)
    throw new Error("Invalid combat checkpoint graph.");
  const validRandom = v => v && ["normal", "uniform"].includes(v.kind) &&
    Number.isInteger(v.state) && v.state >= 0 && v.state <= 0xffffffff;
  const nodes = data.nodes.map(n => {
    if (!Array.isArray(n) || n.length !== 2) throw new Error("Invalid combat checkpoint node.");
    if (n[0] === "rng" && validRandom(n[1])) return random(n[1]);
    if (n[0] === "numeric-history" && Number.isSafeInteger(n[1]) && n[1] >= 0 && typeof numericHistory === "function")
      return numericHistory(n[1]);
    if (["ordinary-history", "trajectory-history", "hull-history"].includes(n[0]) && Array.isArray(n[1]) && n[1][0] === "ref")
      return OrdinaryHistory[n[0] === "hull-history" ? "createHullHistory" :
        n[0] === "trajectory-history" ? "createTrajectory" : "createHistory"]();
    if (n[0] === "module-history" && Array.isArray(n[1]) && n[1].length === 2)
      return OrdinaryHistory.createModuleHistory();
    if (!Array.isArray(n[1])) throw new Error("Invalid combat checkpoint entries.");
    if (n[0] === "object") return {};
    if (n[0] === "array") return [];
    if (n[0] === "map") return new Map();
    if (n[0] === "set") return new Set();
    if (n[0] === "signal-history" && (n[1].length === 2 || n[1].length === 3 && n[1][2] === true))
      return SignalHistory.createHistory();
    throw new Error("Invalid combat checkpoint node type.");
  });
  function decode(v) {
    if (!Array.isArray(v)) {
      if (v !== null && !["string", "boolean", "number"].includes(typeof v) ||
        typeof v === "number" && !Number.isFinite(v)) throw new Error("Invalid combat checkpoint scalar.");
      return v;
    }
    if (v.length === 1 && v[0] === "undefined") return undefined;
    if (v.length === 2 && v[0] === "number" && ["NaN", "Infinity", "-Infinity", "-0"].includes(v[1]))
      return v[1] === "-0" ? -0 : Number(v[1]);
    if (v.length === 2 && v[0] === "ref" && Number.isSafeInteger(v[1]) && v[1] >= 0 && v[1] < nodes.length)
      return nodes[v[1]];
    throw new Error("Invalid combat checkpoint reference.");
  }
  data.nodes.forEach(([type, entries], i) => {
    const node = nodes[i];
    if (["rng", "signal-history", "numeric-history", "ordinary-history", "trajectory-history", "hull-history", "module-history"].includes(type)) return;
    if (type === "array") for (const v of entries) node.push(decode(v));
    else if (type === "set") for (const v of entries) node.add(decode(v));
    else for (const pair of entries) {
      if (!Array.isArray(pair) || pair.length !== 2) throw new Error("Invalid combat checkpoint pair.");
      if (type === "map") node.set(decode(pair[0]), decode(pair[1]));
      else {
        if (typeof pair[0] !== "string" || Object.hasOwn(node, pair[0])) throw new Error("Invalid combat checkpoint property.");
        Object.defineProperty(node, pair[0], { value: decode(pair[1]), enumerable: true, writable: true, configurable: true });
      }
    }
  });
  data.nodes.forEach(([type, entries], i) => {
    if (["ordinary-history", "trajectory-history", "hull-history"].includes(type)) {
      const samples = decode(entries);
      if (!Array.isArray(samples)) throw new Error("Invalid ordinary history checkpoint.");
      for (const sample of samples) nodes[i].append(sample);
      return;
    }
    if (type !== "signal-history") return;
    const samples = decode(entries[0]), floor = decode(entries[1]);
    if (!Array.isArray(samples) || typeof floor !== "number" || Number.isNaN(floor) || floor === Infinity)
      throw new Error("Invalid causal history checkpoint.");
    for (const sample of samples) nodes[i].append(sample);
    if (Number.isFinite(floor)) nodes[i].retainFrom(floor, { stepState: entries[2] === true });
  });
  data.nodes.forEach(([type, entries], i) => {
    if (type === "module-history") nodes[i].restore(decode(entries[0]), decode(entries[1]));
  });
  return decode(data.root);
}
if (typeof module === "object") module.exports = { pack, packAsync, unpack };
