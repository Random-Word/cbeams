"use strict";
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const path = require("node:path");
const { createHash, randomUUID } = require("node:crypto");
const { setTimeout: delay } = require("node:timers/promises");
const Tutorial = require("../tutorial-scenario.js");
const Commands = require("../play-commands.js");
const { createSystemService } = require("../system-service.cjs");
const { loadIsolatedSystem } = require("./helpers/load-system.cjs");
const { lines } = require("../tools/generate-adjutant-audio.cjs");
const { clips } = require("../audio/adjutant/manifest.json");

const evaluate = (view, uiContext, priorState) => Tutorial.evaluateMilestones({ view, uiContext, priorState });
const extractor = { id: "a-1", alive: true, layer: 2, inventory: [{ type: "capture", hp: 1 }, { type: "drive", hp: 1 }] };
const planning = { side: "a", phase: "planning", own: [extractor] };

test("the Adjutant audio manifest exactly matches the current captions and MP3 bytes", async () => {
  assert.deepEqual(Object.keys(clips).sort(), Object.keys(lines).sort());
  for (const { clipId, caption } of [...Tutorial.MILESTONES, Tutorial.COMPLETE])
    assert.equal(clips[clipId]?.text, caption, clipId);
  for (const [id, { file, text, sha256 }] of Object.entries(clips)) {
    assert.equal(text, lines[id], id);
    const bytes = await fs.readFile(path.join(__dirname, "../audio/adjutant", file));
    assert.equal(createHash("sha256").update(bytes).digest("hex"), sha256, file);
  }
});

test("Ember Watch tracks out-of-order work without mistaking a forecast for an accepted transit", () => {
  const forecast = { paths: [{ id: extractor.id, points: [{ layer: 2 }, { layer: 1 }] }] };
  const result = evaluate({ ...planning, contacts: [{ kind: "track", range: 37, channel: "targeter" }] }, { draftForecast: forecast });
  assert.deepEqual(result.observedIds, ["fit-deploy", "fix-contact"]);
  assert.deepEqual(result.provisionalIds, ["chart-transit"]);
  assert.equal(result.activeStepId, "chart-transit");
  assert.deepEqual(result.conditions["chart-transit"].map(chip => chip.met), [true, false]);
  assert.deepEqual(evaluate(planning, {}, result).provisionalIds, []);
  const accepted = evaluate({ ...planning, events: [{ type: "translation", shipId: extractor.id, fromLayer: 2, toLayer: 1 }] },
    {}, { ...result, skippedIds: ["chart-transit", "brief-seal"] });
  assert.deepEqual(accepted.observedIds, ["fit-deploy", "chart-transit", "fix-contact"]);
  assert.deepEqual(accepted.skippedIds, ["brief-seal"]);
  assert.deepEqual(accepted.provisionalIds, []);
});

test("Fold Space counts only accepted own translations and preserves out-of-order progress", () => {
  const [courier, outrider] = ["Courier", "Outrider"].map((name, i) =>
    ({ name, side: "a", id: `a-training-${i + 1}`, alive: true, layer: 2 }));
  const view = events => ({ ...planning, preset: Tutorial.FOLD_SPACE_ID, time: 68, turn: 2, own: [courier, outrider],
    turnReport: { startTime: 8, endTime: 68 }, events, get truth() { throw new Error("not delivered"); } });
  const fold = { type: "translation", side: "a", shipId: courier.id, fromLayer: 2, toLayer: 1, emergency: false, time: 24 };
  const crash = { ...fold, shipId: outrider.id, emergency: true, time: 8 };
  const rejected = evaluate(view([
    { ...fold, side: "b" }, { ...fold, truthOnly: true }, { ...fold, time: 69 }, { ...fold, shipId: "unknown" },
  ]), { draftForecast: { paths: [{ id: courier.id, points: [{ layer: 2 }, { layer: 1 }] }] } });
  assert.deepEqual(rejected.observedIds, []);
  const early = evaluate(view([crash]));
  assert.deepEqual(early.observedIds, ["crash-transit"]);
  assert.equal(early.activeStepId, "gateway-transit");
  const later = evaluate(view([fold]), {}, early);
  assert.deepEqual(later.observedIds, ["gateway-transit", "crash-transit"]);
  assert.equal(later.activeStepId, "descend-normal-space");
});

test("Ember Watch records delivered bearing before range and distinguishes range sources", () => {
  const b = evaluate({ ...planning, contacts: [{ kind: "bearing", bearing: .43, x: 7, y: 9 }] });
  assert.ok(!b.observedIds.includes("fix-contact"));
  const c = evaluate({ ...planning, contacts: [{ kind: "track", x: 7, y: 9, channel: "passive-cross-fix" }] }, {}, b);
  assert.deepEqual(c.contactEvidence, { bearingSeen: true, bearingFirst: true, rangeSource: "passive-triangulation" });
  const a = evaluate({ ...planning, contacts: [{ kind: "track", range: 8, channel: "targeter" }] });
  assert.deepEqual(a.contactEvidence, { bearingSeen: false, bearingFirst: false, rangeSource: "active-cue" });
  assert.equal(evaluate(planning, {}, c).contactEvidence.rangeSource, "passive-triangulation");
});

test("Ember Watch gates recovery on own operational capture and never reads truth", () => {
  const assembling = { side: "a", phase: "deployment", plan: { ships: [{ modules: { drive: 2 } }] } };
  assert.equal(evaluate(assembling).blockerCode, "MISSING_CAPTURE_MODULE");
  assert.equal(evaluate(assembling, { plan: { ships: [extractor] } }).blockerCode, null);
  const dead = { ...extractor, alive: false };
  const privateView = { ...planning, own: [dead], contacts: [{ kind: "track", range: 4, side: "a" }],
    events: [{ type: "translation", side: "b", shipId: extractor.id, fromLayer: 2, toLayer: 0 }],
    get truth() { throw new Error("forbidden"); }, get world() { throw new Error("forbidden"); } };
  assert.equal(evaluate(privateView).blockerCode, "NO_CAPTURE_HULL");
  assert.deepEqual(evaluate(privateView).observedIds, []);
  assert.deepEqual(evaluate({ ...planning, side: "b" }).observedIds, []);
  assert.equal(evaluate({ ...planning, own: [dead], objectives: { score: { a: 1 } } }).blockerCode, null);
});

test("briefing and engagement use attributed orders and receipts, not an observed enemy shot", () => {
  const ship = { ...extractor, captain: { program: { preset: "evade-and-shield", briefing: "Screen the approach." } } };
  const view = { ...planning, turn: 1, submitted: true, own: [ship],
    events: [{ type: "combat-fire", side: "b", shipId: ship.id }] };
  assert.ok(evaluate(view).observedIds.includes("brief-seal"));
  assert.ok(!evaluate(view).observedIds.includes("delegate-engage"));
  const armed = { type: "warhead-armed", side: "a", shipId: ship.id, mode: "terminal" };
  assert.ok(evaluate({ ...view, events: [armed] }).observedIds.includes("delegate-engage"));
  assert.ok(!evaluate({ ...view, events: [{ ...armed, mode: "immediate" }] }).observedIds.includes("delegate-engage"));
});

test("a draft briefing composes with the standing preset but is not accepted evidence", () => {
  const ship = { ...extractor, layer: 1, captain: { program: { preset: "evade-and-shield" } } };
  const view = { ...planning, turn: 1, own: [ship] };
  const result = evaluate(view, { captainDrafts: [{ shipIds: [ship.id], briefing: "Screen the approach." }] });
  assert.equal(result.activeStepId, "brief-seal");
  assert.deepEqual(result.conditions["brief-seal"].map(chip => [chip.label, chip.met]),
    [["Presets", true], ["Directives", true], ["Turn ended", false]]);
});

test("Ember Watch previews all six hulls with a shared clearance prefix and bounded alternate arrival", async () => {
  const spans = [];
  const S = loadIsolatedSystem({
    hooks: { spans },
    patch: { "system-forecast.js": source => source.replace(
      "    let forecastSteps = 0;",
      "    __hooks.spans.push({ start: copy.time, through: copy.time });\n$&",
    ).replace("      if (++forecastSteps % 64 === 0) yield;",
      "      __hooks.spans.at(-1).through = copy.time;\n$&") },
  });
  const { seed, relicSeed, ...options } = Tutorial.SCENARIO_CONFIG;
  const world = S.create(seed, relicSeed, { ...options, deploymentBudgetPolicy: "exact-v1" });
  await require("../tutorial-director.cjs").submit(S.observe(world, "b"), ({ plan }) => S.deploy(world, "b", plan));
  const plan = Tutorial.SUGGESTED_FLEET(S.observe(world, "a"));
  plan.ships[0].modules.capture = 1;
  S.deploy(world, "a", plan);
  const view = S.observe(world, "a"), shipIds = view.own.map(s => s.id);
  const bodyId = view.publicRelicSites[0].bodyId, body = view.bodies.find(b => b.id === bodyId);
  const { steps } = Commands.gatewayRoutes(view.gateways, view.own[0], 2, body)[0];
  const gate = view.gateways.find(g => g.layer === 2 && g.id === steps[0].nodeId), timeout = 21600;
  const command = { duration: 600, groups: [{ shipIds, flight: { mode: "sequence", legs: [
    { mode: "formation", id: "ember-form-up", leadId: shipIds[0], pattern: "line", spacing: 500,
      objective: { point: { x: gate.x, y: gate.y, vx: 0, vy: 0, layer: 2 } }, timeout },
    ...steps.map(({ nodeId, toLayer }) => ({ mode: "translate", nodeId, toLayer, timeout })),
    { mode: "orbit", bodyId, altitude: 160, timeout },
  ] } }] };
  const preview = S.preview(world, "a", command, { horizon: timeout });
  assert.deepEqual(spans.map(span => span.start), [0, timeout, 0],
    "the safety tail continues the displayed route instead of starting from deployment again");
  assert.ok(spans[2].through < timeout / 2, "the emergency variant stops after the body approaches resolve");
  assert.equal(preview.end, timeout);
  assert.deepEqual(preview.warnings.map(row => row.code), ["POWERED_PAYLOAD_APPROACH"]);
  assert.deepEqual(preview.paths.map(path => path.id), shipIds);
  const formationAt = preview.paths[0].transitions[0].time;
  for (const path of preview.paths) {
    assert.deepEqual(path.transitions.map(({ mode }) => mode), ["formation", "translate", "translate", "orbit"]);
    const [formed, folded, descended, orbit] = path.transitions.map(({ time }) => time);
    assert.equal(formed, formationAt);
    assert.equal(folded, formed);
    assert.ok(formed < descended && descended < orbit && orbit < timeout / 2);
    assert.equal(path.arrival.rated.at, formed);
    assert.ok(path.arrival.emergency.at > 0 && path.arrival.emergency.at < formed);
    assert.equal(path.surfaceAssessment.status, "clear-through-preview");
    assert.equal(path.surfaceAssessment.through, 86400);
  }
});

test("the pinned Ember Watch is playable through orders, delivered contacts, restore and extraction", { timeout: 480000 }, async t => {
  const dir = path.resolve(".test-work", `tutorial-match-${randomUUID()}`);
  let host = createSystemService({ logDir: dir, liveReplay: false });
  t.after(async () => { try { await host.close(); } finally { await fs.rm(dir, { recursive: true, force: true }); } });
  await assert.rejects(host.create({ preset: Tutorial.PRESET_ID, budget: 25 }), { status: 400 });
  await assert.rejects(host.create({ preset: Tutorial.PRESET_ID, victoryTarget: 2 }), { status: 400 });
  const made = await host.create({ preset: Tutorial.PRESET_ID });
  assert.deepEqual(Object.keys(made.players), ["a"]);
  const api = (action = "", body) => host.request(made.matchId, made.players.a.token, action, body);
  let view = await api();
  assert.equal(view.preset, Tutorial.PRESET_ID);
  assert.equal(view.plan.layer, 2);
  assert.equal(view.readiness.b, true);
  assert.equal(view.publicRelicSites.length, 1);
  assert.equal(view.plan.ships.reduce((sum, s) => sum + Object.entries(s.modules)
    .reduce((n, [type, count]) => n + view.costs[type] * count, 0), 0) + view.costs.capture, 125);
  const plan = structuredClone(view.plan);
  plan.ships[0].modules.capture = 1;
  assert.equal((await api("validate", { phase: "deployment", plan })).valid, true);
  view = await api("deploy", { plan });
  assert.equal(view.phase, "planning");
  const [carrier, , probe] = view.own, bodyId = view.publicRelicSites[0].bodyId;
  const route = s => Commands.captureApproach({ bodyId, capture: s.id === carrier.id, approachTimeout: 5400, captureTimeout: 9000 },
    { ...view, shipId: s.id });
  const briefing = "Recover the public relic. Watch delivered bearings, hold escalating action for clear contact and retain an outward withdrawal.";
  const duration = view.commandLimits.defaultDuration;
  let command = { duration, groups: view.own.map(s => ({ shipIds: [s.id],
    ...(s === carrier || s === probe ? { flight: route(s) } : {}), briefing })), continue: [] };
  let sawCargo = false, delivered = false, restarted = false, progress;
  const transitions = new Set();
  for (let n = 0; n < 48 && view.phase !== "complete"; n++) {
    const turn = view.turn;
    await api("orders", { turn, command });
    for (let reads = 0; ; reads++) {
      view = await api();
      assert.equal(view.transitionFailure, null, JSON.stringify(view.transitionFailure));
      if (!view.resolving && view.saved && (view.turn > turn || view.phase === "complete")) break;
      assert.ok(reads < 1200, `turn ${turn} did not reach a durable boundary`);
      await delay(50);
    }
    assert.equal(view.preset, Tutorial.PRESET_ID);
    progress = evaluate(view, {}, progress);
    const own = view.own.find(s => s.id === carrier.id);
    for (const e of view.events.filter(row => row.type === "translation" && row.shipId === carrier.id))
      transitions.add(`${e.fromLayer}->${e.toLayer}`);
    delivered ||= view.contacts.some(c => c.kind === "bearing" || c.kind === "track");
    sawCargo ||= own.carryingRelic;
    if (!restarted && own.layer === 0) {
      restarted = true;
      const revision = view.boundaryRevision;
      await host.close();
      host = createSystemService({ logDir: dir, liveReplay: false });
      view = await api();
      assert.equal(view.preset, Tutorial.PRESET_ID);
      assert.equal(view.boundaryRevision, revision);
    }
    const groups = own.carryingRelic && own.flight?.mode !== "escape" ?
      [{ shipIds: [own.id], flight: { mode: "escape", heading: Math.atan2(own.y, own.x) } }] : [];
    const scout = view.own.find(s => s.id === probe.id);
    if (delivered && scout.alive && scout.layer === 0 && scout.flight?.mode !== "escape")
      groups.push({ shipIds: [scout.id], flight: { mode: "escape", heading: Math.atan2(scout.y, scout.x) } });
    command = { duration, groups,
      continue: view.own.filter(s => s.alive && !groups.some(g => g.shipIds.includes(s.id))).map(s => s.id) };
    if (process.env.CBEAMS_TUTORIAL_TRACE) t.diagnostic(JSON.stringify({ turn: view.turn, time: view.time, layer: own.layer,
      flight: own.flightProgress?.status, operation: own.operationReadiness?.status, contacts: view.contacts.length,
      carrying: own.carryingRelic, phase: view.phase }));
  }
  assert.deepEqual([...transitions], ["2->1", "1->0"]);
  assert.ok(restarted && delivered && sawCargo);
  assert.equal(view.objectives.score.a, 1);
  assert.equal(view.phase, "complete");
  assert.ok(progress.observedIds.includes("survey-extract"));
});
