"use strict";
const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const { randomUUID } = require("node:crypto");
const { setTimeout: delay } = require("node:timers/promises");
const Tutorial = require("../../tutorial-scenario.js");
const Commands = require("../../play-commands.js");
const Combat = require("../../combat-model.js");
const { createSystemService } = require("../../system-service.cjs");
const { loadIsolatedSystem } = require("../helpers/load-system.cjs");

function emberEngine({ baseline = false, ...hooks } = {}) {
  let playing;
  const engine = loadIsolatedSystem({
    hooks: { spans: [], clearance: [], arrivals: [], ...hooks },
    stubs: !hooks.scans ? {} : { "./combat-model.js": { ...Combat, retardedSample(history, receiver, time, speed, indexed) {
      if (playing && playing.mode !== "tactical" && time > 0 && time <= 10 && playing.time === time &&
          playing.ships.includes(receiver)) {
        const owner = history[0]?.groupId ?
          playing.ships.find(s => s.id === history[0].groupId) : playing.ships.find(s => playing.history[s.id] === history);
        if (owner && owner.side !== receiver.side) {
          const key = `${receiver.id}:${time}`;
          hooks.scans.set(key, (hooks.scans.get(key) ?? 0) + 1);
        }
      }
      return Combat.retardedSample(history, receiver, time, speed, indexed);
    } } },
    patch: {
      "system-forecast.js": source => source
        .replace("  command = Commands.normalizeHold(command);\n  const plan = reuse?.plan",
          "  __hooks.clearance.push(side);\n$&")
        .replace("function* arrivalComparison(w, side, command, horizon, result, arriveBy) {",
          "$&\n  __hooks.arrivals.push(side);")
        .replace("    let forecastSteps = 0;",
          "    const span = { start: copy.time, through: copy.time, steps: 0 }; __hooks.spans.push(span);\n$&")
        .replace("      if (++forecastSteps % 64 === 0) yield;",
          "      span.steps++; span.through = copy.time;\n$&"),
      ...(baseline ? { "system-sensing.js": source => source
        .replace("if (hull) {\n    let pose", "if (false && hull) {\n    let pose") } : {}),
    },
  });
  const apply = engine.applyCommandsAsync;
  engine.applyCommandsAsync = (world, side, command, options) => {
    playing = world;
    const effective = baseline ? undefined : options;
    hooks.applications?.push({ side, assess: effective?.assess ?? true });
    return apply(world, side, command, effective);
  };
  return engine;
}

function fitCapture(plan) {
  plan.ships[0].modules.capture = 1;
  return plan;
}

function emberRoute(view) {
  const shipIds = view.own.map(s => s.id);
  const bodyId = view.publicRelicSites[0].bodyId, body = view.bodies.find(b => b.id === bodyId);
  const { steps } = Commands.gatewayRoutes(view.gateways, view.own[0], 2, body)[0];
  const gate = view.gateways.find(g => g.layer === 2 && g.id === steps[0].nodeId), timeout = 21600;
  return { duration: 600, groups: [{ shipIds, flight: { mode: "sequence", legs: [
    { mode: "formation", id: "ember-form-up", leadId: shipIds[0], pattern: "line", spacing: 500,
      objective: { point: { x: gate.x, y: gate.y, vx: 0, vy: 0, layer: 2 } }, timeout },
    ...steps.map(({ nodeId, toLayer }) => ({ mode: "translate", nodeId, toLayer, timeout })),
    { mode: "orbit", bodyId, altitude: 160, timeout },
  ] } }] };
}

async function emberPreviewWorld(System) {
  const { seed, relicSeed, ...options } = Tutorial.SCENARIO_CONFIG;
  const world = System.create(seed, relicSeed, { ...options, deploymentBudgetPolicy: "exact-v1" });
  await require("../../tutorial-director.cjs").submit(System.observe(world, "b"), ({ plan }) => System.deploy(world, "b", plan));
  System.deploy(world, "a", fitCapture(Tutorial.SUGGESTED_FLEET(System.observe(world, "a"))));
  return world;
}

async function emberTurnZero({ model, restore = false, briefing = "Recover the public relic; use delivered navigation and retain a withdrawal." }) {
  const logDir = `.test-work/ember-perf-${randomUUID()}`;
  let host = createSystemService({ logDir, model, liveReplay: false });
  try {
    const made = await host.create({ preset: Tutorial.PRESET_ID });
    const api = (action = "", body) => host.request(made.matchId, made.players.a.token, action, body);
    const deployment = await api();
    let view = await api("deploy", { plan: fitCapture(structuredClone(deployment.plan)) });
    assert.equal(view.turn, 0);
    assert.equal(view.submitted, false);
    if (restore) {
      await host.close();
      host = createSystemService({ logDir, model, liveReplay: false });
      view = await api();
      assert.equal(view.turn, 0);
      assert.equal(view.submitted, false);
    }
    const command = emberRoute(view);
    command.groups[0].briefing = briefing;
    const started = performance.now();
    await api("orders", { turn: 0, command });
    for (let reads = 0; ; reads++) {
      view = await api();
      assert.equal(view.transitionFailure, null, JSON.stringify(view.transitionFailure));
      if (!view.resolving && view.saved && view.turn === 1) break;
      assert.ok(reads < 1200, "Turn 0 must reach a durable Turn 1 boundary");
      await delay(10);
    }
    return { ms: performance.now() - started, time: view.time };
  } finally {
    try { await host.close(); } finally { await fs.rm(logDir, { recursive: true, force: true }); }
  }
}

module.exports = { emberEngine, emberRoute, emberPreviewWorld, emberTurnZero };
