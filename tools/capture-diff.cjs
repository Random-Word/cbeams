#!/usr/bin/env node
"use strict";
const fs = require("node:fs/promises"), path = require("node:path"), { execFileSync, fork } = require("node:child_process");
const { isDeepStrictEqual } = require("node:util");
const { run, forecastInvariant } = require("./capture-diff-fixture.cjs");
const { clearanceInvariant } = require("./clearance-diff-fixture.cjs");
const { lifecycleInvariant } = require("./flight-lifecycle-fixture.cjs");
const allow = require("./capture-diff-allow.json");
const root = path.dirname(__dirname), baseline = "43b868663d94556906ccb288e27dd0dec79c8265";

async function worker(engine, directory, start, count, side, primary) {
  const S = side === "branch" && require(path.join(engine, "system-model.js"));
  const Safety = S && require(path.join(engine, "captain-safety.js"));
  const Fleet = S && require(path.join(engine, "fleet-intelligence.js"));
  const Main = S && require(path.join(primary, "system-model.js"));
  const MainFleet = S && require(path.join(primary, "fleet-intelligence.js"));
  for (let seed = start; seed < start + count; seed++) {
    try {
      const uninterrupted = await run(engine, seed, directory);
      let restored = 0;
      if (side === "branch" && uninterrupted.steps.some(step => step.step === "checkpoint")) {
        const resumed = await run(engine, seed, directory, true);
        for (const [i, step] of uninterrupted.steps.entries()) {
          if (step.step === "checkpoint") restored++;
          if (!isDeepStrictEqual(step, resumed.steps[i]))
            throw new Error(`Same-engine restore diverged at ${step.step}: ${JSON.stringify({ step, resumed: resumed.steps[i] })}`);
        }
        if (uninterrupted.steps.length !== resumed.steps.length) throw new Error("Same-engine restore changed the checkpoint count.");
      }
      const invariant = S ? forecastInvariant(S, Safety, seed) : undefined;
      const clearance = S ? clearanceInvariant(S, Fleet, Main, MainFleet, seed) : undefined;
      const lifecycle = S ? lifecycleInvariant(S, Fleet, seed) : undefined;
      await send({ seed, ...uninterrupted, restored, invariant, clearance, lifecycle });
    }
    catch (error) { await send({ seed, error: error.stack }); }
  }
  process.disconnect();
}
const send = result => new Promise((resolve, reject) => process.send(result, error => error ? reject(error) : resolve()));

const hull = "a-1", ally = "a-2", first = `${hull}:capture-1`, spare = `${hull}:capture-2`;
function permitted(config, { step, at }, field, main, branch) {
  const { name, count, pin, partial, move, ready, local } = config;
  const both = (before, after) => isDeepStrictEqual(main, before) && isDeepStrictEqual(branch, after);
  const coupling = (active, seconds) => Object.fromEntries(Array.from({ length: count }, (_, i) => {
    const id = `${hull}:capture-${i + 1}`;
    return [id, id === active ? seconds : 0];
  }));
  const status = field === "pickup" || field === "readiness";
  const ownStatus = value => ({ [hull]: value, [ally]: null });
  let id;
  if (name === "cancel") {
    if (!pin && count > 1 && ["cancel", "checkpoint", "limit", "after"].includes(step) && (
      status && both(ownStatus("paused"), ownStatus(ready ? "coupling" : "working")) ||
      field === "excavation" && !ready && both(partial, at) ||
      field === "coupling" && ready && both(coupling(), coupling(spare, at - partial))))
      id = "cancelled-extractor-rebinds-spare";
  } else if (name === "move" && ["move", "checkpoint", "limit", "after"].includes(step)) {
    const merged = move === "merge", detached = move === "split" ? "a-detached" : ally;
    const rebinds = !merged && !pin && count > 1, elapsed = at - partial - local;
    const active = ready ? "coupling" : "working";
    const received = ready && at >= 300 ? "cargo-acquired" : active;
    const statuses = (source, receiver, idle = null) => ({
      ...(!merged && { [hull]: source }), [ally]: move === "split" ? idle : receiver,
      ...(move === "split" && { [detached]: receiver }),
    });
    const cargo = (moduleId, owner) => [[moduleId ? "carried" : "body", moduleId, owner],
      ["body", null, null], ["body", null, null]];
    if (status && both(statuses(ready && step === "after" ? "invalidated" : "paused", received),
      statuses(rebinds ? active : "paused", null)) ||
      field === "excavation" && !ready && both(at, rebinds ? partial + elapsed : partial) ||
      field === "coupling" && ready && both(coupling(first, Math.min(300, at)), coupling(spare, rebinds ? elapsed : 0)) ||
      field === "cargo" && ready && at >= 300 && both(cargo(first, detached), cargo(null, null)) ||
      field === "leg" && !merged && ready && step === "after" &&
        both(statuses(["coast", 0], ["coast", 0], ["coast", 0]), statuses(["capture", 0], ["coast", 0], ["coast", 0])))
      id = "regrouping-rederives-flight-bindings";
  } else if (name === "timeout" && step === "after" && (
    field === "excavation" && both(903, 901) || status && both(ownStatus("working"), ownStatus("paused")))) {
    id = "timeout-clears-flight-binding";
  } else if (name === "pickup-surface" && step === "surface" && ["ahead", "preview", "captain"].includes(field) &&
      both("missed-impact-and-trajectory", "match")) {
    id = "post-pickup-forecast-coasts";
  } else if (name === "retask-surface" && step === "surface" && ["ahead", "preview", "captain"].includes(field) &&
      both("phantom-pickup-only", "match")) {
    id = "retasked-extractor-no-pickup";
  }
  return id && allow.entries.find(rule => rule.id === id);
}

async function compare(main, primary, start, count) {
  const git = (...args) => execFileSync("git", ["-C", main, ...args], { encoding: "utf8" }).trim();
  if (git("rev-parse", "HEAD") !== baseline || git("status", "--porcelain") ||
      git("branch", "--show-current") || (await fs.stat(main)).mode & 0o222)
    throw new Error("Main oracle must be a clean, read-only detached worktree at 43b868663.");
  const directory = path.join(root, ".test-work", `capture-diff-${process.pid}`);
  const children = [], pending = new Map(), differences = new Map(), allowed = new Map();
  let compared = 0, steps = 0, restored = 0, failed = 0, invariantChecks = 0;
  const invariantCases = {};
  const clearanceChecks = { display: 0, admission: 0, continuation: 0, execution: 0, mainParity: 0,
    mainRejections: 0, impacts: 0, topology: {}, allowed: {} };
  await fs.mkdir(directory, { recursive: true, mode: 0o700 });
  const mismatch = (key, example) => {
    const row = differences.get(key);
    if (row) row.count++;
    else differences.set(key, { count: 1, example });
  };
  const receive = (side, row) => {
    const pair = pending.get(row.seed) || {};
    pair[side] = row;
    if (!pair.main || !pair.branch) { pending.set(row.seed, pair); return; }
    pending.delete(row.seed);
    const { main, branch } = pair;
    compared++;
    if (main.error || branch.error) {
      failed++;
      const short = row => row.error?.split("\n", 1)[0] ?? "ok";
      mismatch(`worker-error:${short(main)}|${short(branch)}`, pair);
      return;
    }
    restored += branch.restored;
    const invariant = branch.invariant;
    invariantChecks++;
    invariantCases[invariant.kind] = (invariantCases[invariant.kind] || 0) + 1;
    let bad = !!invariant.failure;
    if (bad) mismatch(`forecast-invariant:${invariant.kind}`, { seed: row.seed, ...invariant });
    const { kind, topology, mainRouteRejection, impacts, allowedParity, ...clearance } = branch.clearance;
    const { name, outcomes } = branch.lifecycle;
    const lifecycle = clearanceChecks.lifecycle ||= {};
    lifecycle[name] = (lifecycle[name] || 0) + 1;
    for (const [state, matches] of Object.entries(outcomes)) if (!matches) {
      bad = true;
      mismatch(`lifecycle:${name}:${state}`, { seed: row.seed });
    }
    for (const field of ["display", "admission", "continuation", "execution", "mainParity"]) clearanceChecks[field]++;
    for (const id of allowedParity) clearanceChecks.allowed[id] = (clearanceChecks.allowed[id] || 0) + 1;
    clearanceChecks.mainRejections += +mainRouteRejection;
    clearanceChecks.impacts += impacts;
    clearanceChecks.topology[topology] = (clearanceChecks.topology[topology] || 0) + 1;
    for (const [field, detail] of Object.entries(clearance)) {
      bad = true;
      mismatch(`clearance:${field}:${kind}:${topology}`, { seed: row.seed, detail });
    }
    const tail = Math.max(main.steps.length, branch.steps.length);
    for (let i = 0; i < tail; i++) {
      const lhs = main.steps[i], rhs = branch.steps[i], { config } = branch;
      if (!lhs || !rhs || lhs.step !== rhs.step || lhs.at !== rhs.at) {
        bad = true; mismatch(`${config.name}:step`, { seed: row.seed, config, lhs, rhs }); continue;
      }
      steps++;
      for (const [field, value] of Object.entries(lhs.values)) {
        const next = rhs.values[field];
        if (["pickup-surface", "retask-surface"].includes(config.name) && field !== "execution" && next !== "match") {
          bad = true;
          mismatch(`${config.name}:${field}:execution`, { seed: row.seed, config, actual: rhs.values.execution, forecast: next });
          continue;
        }
        if (isDeepStrictEqual(value, next)) continue;
        const rule = permitted(config, lhs, field, value, next);
        if (rule) allowed.set(rule.id, (allowed.get(rule.id) || 0) + 1);
        else {
          bad = true;
          mismatch(`${config.name}:${lhs.step}:${field}`, { seed: row.seed, config, before: value, after: next });
        }
      }
    }
    if (bad) failed++;
  };
  try {
    for (const [side, engine] of Object.entries({ main, branch: root })) {
      const output = path.join(directory, side);
      await fs.mkdir(output, { mode: 0o700 });
      const child = fork(__filename, ["--worker", engine, output, start, count, side, primary], { cwd: root });
      children.push(child);
      await new Promise((resolve, reject) => {
        child.on("message", value => receive(side, value));
        child.once("error", reject);
        child.once("exit", (code, signal) => code ? reject(new Error(`${side} exited ${code}`)) :
          signal ? reject(new Error(`${side} stopped by ${signal}`)) : resolve());
      });
    }
    console.log(JSON.stringify({ baseline, compared, steps, restored, invariantChecks, invariantCases, clearanceChecks, failed, allowed: Object.fromEntries(allowed),
      differences: Object.fromEntries(differences) }, null, process.env.CAPTURE_DIFF_PRETTY ? 2 : 0));
    if (compared !== count || pending.size || failed) process.exitCode = 1;
  } finally {
    for (const child of children) if (child.exitCode === null && child.signalCode === null) child.kill();
    await fs.rm(directory, { recursive: true, force: true });
  }
}

const args = process.argv.slice(2);
const option = (name, fallback) => args.includes(name) ? args[args.indexOf(name) + 1] : fallback;
const number = (name, fallback) => {
  const result = Number(option(name, fallback));
  if (!Number.isSafeInteger(result) || result < 1) throw new Error(`${name} requires a positive integer.`);
  return result;
};
const work = args[0] === "--worker" ? worker(args[1], args[2], Number(args[3]), Number(args[4]), args[5], args[6]) :
  compare(path.resolve(option("--main", path.join(root, "..", "capture-diff-main"))),
    path.resolve(option("--primary", path.join(root, "..", "..", "cbeams"))), number("--start", 1), number("--seeds", 2000));
work.catch(error => { console.error(error); process.exitCode = 1; if (process.connected) process.disconnect(); });
