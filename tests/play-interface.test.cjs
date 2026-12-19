"use strict";
const test = require("node:test"), assert = require("node:assert/strict");
const fs = require("node:fs/promises"), path = require("node:path");
const P = require("../play-state.js"), C = require("../play-commands.js");
const OrderTools = require("../order-tool-registry.cjs");
test("the human commit status labels private planning wakes and standard shorter windows", async () => {
  const source = await fs.readFile(path.join(__dirname, "../system.js"), "utf8");
  const extract = (start, end) => source.slice(source.indexOf(`  function ${start}(`), source.indexOf(`  const ${end} =`));
  const sandbox = { state: { view: null }, captureRows: () => [] };
  const { humanRolloutCauses, commitPhase } = require("node:vm").runInNewContext(
    `${extract("humanRolloutCauses", "turnEventLabels")} ${extract("commitPhase", "clockText")}
      ({ humanRolloutCauses, commitPhase });`, sandbox);
  for (const [reason, label, status] of [
    ["opponent-shortened", "opponent requested a shorter window", "PLANNING · SHORTER WINDOW"],
    ["sync-grid", "shared sync grid", "PLANNING · SYNC GRID"],
    ["brief-flyby", "requested brief-flyby review", "PLANNING · BRIEF FLYBY"],
    ["mid-window-wake", "own mid-window review", "INTERRUPTED · MID-WINDOW WAKE"],
  ]) {
    const view = { phase: "planning", own: [], rollout: { stopReason: reason, causes: [{ reason }] } };
    sandbox.state.view = view;
    assert.equal(humanRolloutCauses(view)[0].text, label);
    assert.equal(commitPhase(), status);
  }
  const agreed = { phase: "planning", own: [], rollout: { shortenedByAgreement: true, causes: [{ reason: "agreed-window" }] } };
  sandbox.state.view = agreed;
  assert.equal(humanRolloutCauses(agreed)[0].text, "opponent requested a shorter window");
  assert.equal(commitPhase(), "PLANNING · SHORTER WINDOW");
});
test("dropping a contact from a running sequence never reissues a completed burn", () => {
  const ghost = { id: "ghost", kind: "track" };
  const burn = { mode: "burn", heading: 1, power: .5, duration: 30 };
  const target = { mode: "intercept", contactId: ghost.id, timeout: 100, onFailure: 2 };
  const wing = { ...burn, heading: 2 };
  const ship = { id: "own", flight: { mode: "sequence", legs: [burn, target, wing] },
    flightProgress: { index: 1, startedAt: 30, status: "active" } };
  const view = { own: [ship], time: 70 };
  const [edit] = P.contactPins(view, ghost, [], true);
  assert.deepEqual(edit.flight, { mode: "sequence", legs: [{ mode: "coast", duration: 60, onFailure: 1 }, wing] });
  ship.flightProgress = { index: 0, startedAt: 50, status: "active" };
  assert.equal(P.contactPins(view, ghost, [], true)[0].flight.legs[0].duration, 10);
  ship.flightProgress = { index: 2, startedAt: 65, status: "active" };
  assert.deepEqual(P.contactPins(view, ghost), [], "A completed intercept is not an active pin");
  const [draft] = P.contactPins(view, ghost, [{ shipIds: [ship.id], flight: ship.flight }], true);
  assert.deepEqual(draft.flight.legs[0], burn, "A new draft has no standing leg progress");
});

test("dropping a later target keeps the active moving waypoint on its original trajectory", () => {
  const ghost = { id: "ghost", kind: "track" };
  const point = { x: 100, y: 200, vx: 4, vy: -2 };
  const waypoint = { mode: "waypoint", point, timeout: 100 };
  const ship = { id: "own", flight: { mode: "sequence", legs: [waypoint, { mode: "intercept", contactId: ghost.id, timeout: 60 }] },
    flightProgress: { index: 0, startedAt: 30, status: "active" } };
  const [edit] = P.contactPins({ own: [ship], time: 70 }, ghost, [], true);
  assert.deepEqual(edit.flight.legs[0], { mode: "waypoint", point: { ...point, x: 260, y: 120 }, timeout: 60 });
  assert.deepEqual(waypoint.point, { x: 100, y: 200, vx: 4, vy: -2 });
});

test("dropping a completed formation's maintained contact sends it straight to coast", () => {
  const ghost = { id: "ghost", kind: "track" };
  const last = { mode: "formation", maintainStation: true, objective: { contactId: ghost.id } };
  const ship = { id: "own", flight: { mode: "sequence", legs: [{ mode: "burn", duration: 60 }, last] },
    flightProgress: { index: 1, startedAt: 60, status: "complete" } };
  const view = { own: [ship], time: 100 };
  assert.deepEqual(P.contactPins(view, ghost, [], true)[0].flight, { mode: "coast" });
  last.maintainStation = false;
  assert.deepEqual(P.contactPins(view, ghost), []);
});

test("dropping a contact clears hull and group pointing independently", () => {
  const ghost = { id: "ghost", kind: "track" };
  const pointing = { targetId: ghost.id, mode: "track", heading: .5, width: 1 };
  const sensor = { ...pointing, id: "radar", name: "Radar", active: true, policy: "coverage", focusWidth: .2, moduleIds: ["s1"] };
  const other = { ...sensor, id: "scout", name: "Scout", targetId: "retained", moduleIds: ["s2"] };
  const deception = { ...pointing, id: "decoy", name: "Decoy", moduleIds: ["d1"], effect: "jam", signalTargetId: "self",
    schedule: { phase: .5, period: 10, duty: .6 } };
  const ship = { id: "own", systems: { sensor: { ...pointing, groups: [sensor, other] },
    deceiver: { ...pointing, targetId: "retained", effect: "jam", groups: [deception] } } };
  const [edit] = P.contactPins({ own: [ship] }, ghost, [], true);
  assert.deepEqual(edit.tasks, ["sensor", "deceiver"]);
  const radar = C.mergeMission(ship.systems.sensor, edit.systems.sensor);
  assert.equal(radar.targetId, null);
  assert.deepEqual(radar.groups, [{ ...sensor, mode: "fixed", targetId: null }, other]);
  const deceiver = C.mergeMission(ship.systems.deceiver, edit.systems.deceiver);
  assert.equal(deceiver.targetId, "retained");
  assert.deepEqual(deceiver.groups, [{ ...deception, mode: "fixed", targetId: null }]);
});

test("game-framed payload warning preserves delivered band and CPA uncertainty facts", () => {
  const warning = P.incomingPayloadWarning([{ contactId: "local-contact", evidence: {
    drive: { state: "present" }, warhead: { state: "weak" },
  }, exposed: [{ shipId: "own-hull", tcaSeconds: 58.8, closestApproachKm: 45.1, sigmaAtCPAKm: 17.2 }] }]);
  assert.equal(warning.code, "POSSIBLE_INCOMING_PAYLOAD");
  assert.equal(warning.blocking, false);
  assert.match(warning.message, /^Game-piece hypothesis: local-contact/);
  assert.match(warning.message, /drive present, payload-module band weak/);
  assert.match(warning.message, /own-hull in 58.8s, miss 45.1km, sigma 17.2km/);
  assert.match(warning.recovery, /do not guarantee.*area damage in the game/);
  assert.match(P.commanderBrief, /^cbeams is a fictional turn-based tactics board game/);
  assert.equal(P.incomingPayloadWarning([]), null);
});
test("bearing-only payload bands remain an inspection hint, not a must-see threat", () => {
  const time = 7860, o = { phase: "planning", side: "a", turn: 8, time,
    own: [{ id: "a-1", alive: true, layer: 0, x: 100, y: 0,
      inventory: [{ id: "damaged-drive", type: "drive", hp: 4, maxHp: 10 }] }],
    contacts: [{ id: "hint", kind: "bearing", ownerId: "a-1", layer: 0, bearing: .5,
      epoch: time, deliveredAt: time, bands: { warhead: { epoch: time, state: "weak", confidence: .2 } } }] };
  const view = P.commander(o);
  assert.equal(P.payloadHypotheses(view)[0].status, "payload-like-unranged");
  const { decisionBrief: brief } = P.decisionTurnBrief(view);
  assert.equal(brief.mustSee.code, "OWN_DAMAGED_HARDWARE");
  assert.ok(!brief.exceptions.some(w => w.code === "POSSIBLE_INCOMING_PAYLOAD"));
  const [hint] = brief.threats.payloadHints.rows;
  assert.deepEqual(hint.exposed, []);
  assert.deepEqual(hint.inspect, { kind: "contact", id: "hint", shipId: "a-1", facet: "payload-risk" });
});
const S = require("../system-model.js"), Captains = require("../captain-model.js");
test("drafts preserve ordinary staging fields for authoritative post-topology validation", () => {
  const input = { phase: "orders", turn: 6, command: { groups: [] } };
  for (const flight of [{ mode: "station", brakeFirst: true, bodyId: "site" },
    { mode: "strike", contactId: "delivered-track", coastSeconds: 30, horizon: 240, emergencyPower: true }]) {
    const staged = C.compose(input, { shipId: "a-3", patch: { flight } });
    assert.deepEqual(staged.command.groups, [{ shipIds: ["a-3"], flight }]);
  }
});
test("sensor re-cue expands only on projected live own hardware and refuses competing writes", () => {
  const ship = { id: "parent", inventory: [{ id: "sensor", type: "sensor", hp: 35 }],
    systems: { sensor: { mode: "auto", targetId: null, active: true, heading: 0, width: 1,
      policy: "coverage", focusWidth: 1, schedule: { period: 2, duty: .5, phase: .2 } } } };
  const context = { phase: "planning", own: [ship], bodies: [], rules: { version: 21 } };
  const input = { phase: "orders", command: { reconfigure: [
    { kind: "separate", shipId: ship.id, childId: "probe", moduleIds: ["sensor"] },
  ] } };
  const edit = { shipId: "probe", patch: { sensorCue: { moduleId: "sensor", targetId: "delivered-contact" } } };
  const result = C.compose(input, edit, context);
  assert.deepEqual(result.command.groups[0].systems.sensor.groups[0], { ...ship.systems.sensor,
    id: "parent-sensor", name: "parent-sensor", moduleIds: ["sensor"], mode: "track", targetId: "delivered-contact" });
  assert.equal(result.command.groups[0].sensorCue, undefined, "The helper emits ordinary engine system orders.");
  assert.equal(input.command.groups, undefined);
  assert.throws(() => C.compose(input, { ...edit, shipId: "parent" }, context),
    e => e.issues?.[0].code === "SENSOR_CUE_MODULE");
  assert.throws(() => C.compose(input, { ...edit, patch: { ...edit.patch, systems: { sensor: { active: false } } } }, context),
    e => e.issues?.[0].path === "patch.sensorCue");
  ship.inventory[0].hp = 0;
  assert.throws(() => C.compose(input, edit, context), e => e.issues?.[0].code === "SENSOR_CUE_MODULE");
});
test("G32 shared route safety agrees across compact coordination and path views without certifying unassessed geometry", () => {
  const view = P.commander({ time: 323.25, phase: "planning", rules: { version: 21 }, bodies: [], contacts: [],
    own: [{ id: "reserve", alive: true, inventory: [{ id: "drive", type: "drive", hp: 35 }],
      flight: { mode: "coast" }, x: 0, y: 0, vx: 0, vy: 0, layer: 0 }] });
  const path = { id: "reserve", collision: false, points: [
    { time: 323.25, x: 0, y: 0, vx: 0, vy: 0, layer: 0, segment: 0 },
    { time: 1350, x: 10, y: 0, vx: 0, vy: 0, layer: 0, segment: 0 }],
    surfaceClearance: { km: 3570.82, at: 323.25, bodyId: "planet-4-moon-1" },
    surfaceAssessment: { status: "clear-through-preview", from: 323.25, through: 1350 } };
  let forecast = P.compactAgentPreview({ start: 323.25, end: 1350, paths: [path] }, { view });
  let row = forecast.coordinationSummary.rows[0];
  assert.equal(forecast.paths[0].collision, false);
  assert.equal(row.publicSurfaceRoute, "clear-through-preview");
  assert.equal(row.routeSafety.clearance.through, 1350);
  assert.deepEqual(row.routeSafety, P.routeSafety(view, path));
  const compact = P.previewSummary({ previewId: "g32", forecast });
  assert.deepEqual(compact.routeSafety.rows[0], row.routeSafety);
  assert.equal(JSON.stringify(P.previewSummary({ previewId: "g32", forecast:
    P.compactAgentPreview({ start: 323.25, end: 1350, paths: [path] }, { view, terminalDecisions: true }) })),
    JSON.stringify(compact), "A coast-only preview has the same data and bytes.");
  assert.ok(Buffer.byteLength(JSON.stringify(compact)) <= 4096);
  delete path.surfaceAssessment;
  assert.equal(P.routeSafety(view, path).clearance.status, "clear-through-preview", "G32's retained measured route is not unassessed.");
  path.previewCoverage = { through: 1350 };
  const compactPath = { ...path }; delete compactPath.points;
  assert.equal(P.routeSafety(view, compactPath).clearance.through, 1350);
  delete path.surfaceClearance;
  forecast = P.compactAgentPreview({ paths: [path] }, { view });
  assert.equal(forecast.paths[0].collision, null);
  row = forecast.coordinationSummary.rows[0];
  assert.equal(row.publicSurfaceRoute, "unassessed");
  assert.equal(row.routeSafety.clearance.status, "unassessed");
});
test("G32 crowded preview keeps pre-arm risk and shared safety bounded with explicit omitted hulls", () => {
  const ids = Array.from({ length: 19 }, (_, i) => `payload-${i}`);
  const view = P.commander({ time: 0, phase: "planning", rules: { version: 21 }, bodies: [], contacts: ids.map(ownerId => ({
    id: `laser-${ownerId}`, ownerId, kind: "track", layer: 0, x: 1000, y: 0, vx: 0, vy: 0,
    epoch: 0, measurementEpoch: 0, deliveredAt: 0, positionSigma: 1, velocitySigma: .1,
    bands: { laser: { state: "present", epoch: 0 } },
  })), own: ids.map(id => ({ id, alive: true, x: 0, y: 0, vx: 10, vy: 0, layer: 0,
    flight: { mode: "strike", contactId: `laser-${id}` }, systems: { sensor: { mode: "off", active: false } },
    inventory: [{ id: `${id}:payload`, type: "warhead", hp: 35 }] })) });
  const paths = ids.map(id => ({ id, collision: false,
    surfaceAssessment: { status: "clear-through-preview", through: 1200 },
    strikeForecast: { startedAt: 0, armedAt: 80, closestEstimate: { at: 100, rangeKm: 0 } },
    captureApproach: { bodyId: "site", captureReady: { epoch: 1100, altitude: 80, altitudeLimit: 160,
      captureSpeedResidual: 1, speedLimit: 8 } },
    points: [{ time: 0, x: 0, y: 0, vx: 10, vy: 0, layer: 0, segment: 0 },
      { time: 1200, x: 12000, y: 0, vx: 10, vy: 0, layer: 0, segment: 0 }] }));
  const forecast = P.compactAgentPreview({ start: 0, end: 1200, paths }, { view });
  const original = structuredClone(forecast);
  const summary = P.previewSummary({ previewId: "crowded", forecast });
  assert.ok(Buffer.byteLength(JSON.stringify(summary)) <= 4096);
  assert.equal(summary.coordination[0].coordination.preArmRisk.hulls, 19);
  assert.equal(summary.coordination[0].coordination.preArmRisk.omittedHulls,
    19 - summary.coordination[0].coordination.preArmRisk.rows.length);
  assert.equal(summary.routeSafety.rows[0].exposure.beforeArming.seconds, 80);
  assert.equal(forecast.coordinationSummary.total, 19);
  assert.equal(summary.routeSafety.total, 19);
  assert.ok(summary.routeSafety.omitted > 0);
  for (const count of [1, 2, 4]) {
    const alternatives = P.previewSummary({ previewId: "crowded",
      alternatives: Array.from({ length: count }, (_, i) => ({ name: `alternative-${i}`, forecast })) });
    assert.ok(Buffer.byteLength(JSON.stringify(alternatives)) <= 4096);
    assert.equal(alternatives.routeSafety.total, 19 * count);
    assert.ok(alternatives.routeSafety.omitted > 0);
    assert.ok(alternatives.coordination.every(s => s.coordination.preArmRisk.hulls === 19));
  }
  assert.deepEqual(forecast, original, "Trimming summaries cannot rewrite retained alternative forecasts.");
});
const O = require("../officer-policy.cjs");
const { serveTools } = require("../officer-acp.cjs");
const { ResultStore } = require("../officer-context.cjs");
const { initialize, playerRuntime: runtime, gameplayToolNames, deploymentToolNames, gameplayToolNamesFor } = require("../system-acp-player.cjs");
const playerRuntime = require("./helpers/order-tool-input.cjs").gameRuntime(runtime);
const { readJSON, atomicJSON } = require("../durable-store.cjs");
const { strategy } = require("./helpers/deployment-strategy.cjs");
const clone = value => JSON.parse(JSON.stringify(value));
let ajv;
try { const Ajv = require("ajv"); ajv = new Ajv({ strict: false }); }
catch (error) { if (error.code !== "MODULE_NOT_FOUND") throw error; }
function assertWireSchema(root, label) {
  const maps = ["properties", "patternProperties", "$defs", "definitions", "dependentSchemas", "dependencies"];
  const lists = ["allOf", "anyOf", "oneOf", "prefixItems"];
  const singles = ["items", "additionalItems", "additionalProperties", "unevaluatedItems",
    "unevaluatedProperties", "contains", "not", "if", "then", "else", "propertyNames", "contentSchema"];
  function check(value, position = "schema", at = "#") {
    if (!value || typeof value !== "object") return;
    if (Object.hasOwn(value, "$ref")) {
      assert.equal(position, "schema", `${label}: non-schema reference at ${at}`);
      assert.match(value.$ref, /^#\/\$defs\/[^/]+$/, `${label}: local reference`);
      const target = root.$defs?.[value.$ref.slice("#/$defs/".length)];
      assert.ok(target && typeof target === "object" && !Array.isArray(target), `${label}: ${value.$ref}`);
      assert.ok(["type", "$ref", "properties", "anyOf", "oneOf", "allOf", "not", "const", "enum", "description"]
        .some(key => Object.hasOwn(target, key)), `${label}: definition must be a schema, not a property map`);
    }
    for (const [key, child] of Object.entries(value)) {
      let next = "data";
      if (position === "schema") {
        if (key === "properties") assert.equal(Object.hasOwn(child, "$ref"), false, `${label}: properties at ${at}`);
        if (maps.includes(key)) next = "map";
        else if (lists.includes(key) || key === "items" && Array.isArray(child)) next = "list";
        else if (singles.includes(key)) next = "schema";
      } else if (position === "map") next = Array.isArray(child) ? "data" : "schema";
      else if (position === "list") next = "schema";
      check(child, next, `${at}/${key}`);
    }
  }
  check(root);
  if (ajv) ajv.compile(root);
}
test("wireSchema factors only schemas, preserving shared keyword maps and opaque example values", () => {
  const shared = C.object({ value: { type: "string", description: "Received evidence only. ".repeat(8) } });
  const map = { first: shared, second: shared }, input = { allOf: [
    ...["properties", "patternProperties", "$defs", "definitions", "dependentSchemas", "dependencies"]
      .flatMap(key => [{ [key]: map }, { [key]: map }]),
    { properties: { sample: shared }, enum: [shared, shared], const: shared,
      default: shared, examples: [shared, shared] },
  ], $defs: { shared1: { type: "null" } } };
  const before = clone(input), wire = C.wireSchema(input);
  assertWireSchema(wire, "shared maps");
  assert.deepEqual(input, before, "The source schema is immutable.");
  assert.deepEqual(wire, C.wireSchema(input), "Factoring and names are deterministic.");
  assert.deepEqual(wire.$defs.shared1, { type: "null" }, "Existing definitions survive without collisions.");
  const values = wire.allOf.at(-1);
  for (const key of ["enum", "const", "default", "examples"]) assert.deepEqual(values[key], input.allOf.at(-1)[key]);
  assert.ok(wire.allOf[0].properties.first.$ref, "Schemas inside shared maps remain eligible for factoring.");
});
test("the advanced editor retains response descriptions and reports allowed nested values", () => {
  const tool = OrderTools.planning({ advanced: true }).edit_program;
  const response = {
    id: "react", when: "damage", description: "Own damage", orders: { systems: { laser: { enabled: false } } },
  };
  const args = { hulls: ["own"], snapshotId: "current", program: { responses: [response] } };
  assert.equal(tool.decode(args).responses[0].description, response.description);
  assertWireSchema(tool.inputSchema, "advanced editor");
  assert.throws(() => tool.validate({ ...args, program: { responses: [{ ...response, orders: {
    systems: { laser: { firePolicy: "never-valid" } },
  } }] } }), e => {
    assert.deepEqual(e.issues[0].allowedValues, C.settings.laser.properties.firePolicy.enum);
    assert.equal(e.issues[0].path, "input.program.responses[0].orders.systems.laser.firePolicy");
    assert.equal(e.correctiveCall, undefined);
    return true;
  });
});
test("deployment and planning edit wire schemas contain only resolvable schema-position references", () => {
  for (const phase of ["deployment", "planning"])
    assertWireSchema(C.wireSchema(C.editForPhase({ ...observation(), phase })), `${phase} edit`);
});
test("advertised sensor cue and timed cold coast/strike use existing typed commander edits", () => {
  const sensor = { snapshotId: "current", shipId: "own", patch: {
    systems: { sensor: { active: true, mode: "track", targetId: "delivered-bearing" } } } };
  const payload = { snapshotId: "current", shipId: "payload", patch: { flight: { mode: "sequence", legs: [
    { mode: "coast", duration: 60 }, { mode: "strike", contactId: "delivered-bearing", timeout: 180 },
  ] } } };
  assert.equal(C.validate(sensor, C.edit), sensor);
  assert.equal(C.validate(payload, C.edit), payload);
  assert.equal(payload.patch.flight.legs[1].arm, undefined, "discoverability does not opt into immediate arming");
});
test("G17 direct commander jamming retasks existing groups and passes engine validation without replacing flight", () => {
  const w = S.create(1573, 12);
  for (const side of ["a", "b"]) S.deploy(w, side, S.observe(w, side).plan);
  const o = S.observe(w, "a"), ship = o.own.find(s => s.inventory.some(m => m.type === "deceiver"));
  const id = ship.inventory.find(m => m.type === "deceiver").id;
  ship.systems.deceiver.groups = [{ id: "screen", name: "Screen", moduleIds: [id], mode: "fixed",
    effect: "conceal", heading: 1, width: .4, schedule: { period: 2, duty: 1, phase: 0 } }];
  const input = { phase: "orders", turn: o.turn, command: { duration: 60, groups: [], continue: o.own.map(s => s.id) } };
  const before = clone(input);
  const draft = C.compose(input, { shipId: ship.id, patch: { systems: { deceiver: { mode: "jam", heading: 0, width: .35 } } } },
    { own: o.own, observation: o });
  assert.deepEqual(input, before);
  const group = draft.command.groups[0];
  assert.equal(group.flight, undefined);
  assert.equal(group.systems.deceiver.effect, "jam");
  const effective = C.mergeMission(ship.systems.deceiver, group.systems.deceiver);
  assert.equal(effective.groups[0].effect, "jam");
  assert.deepEqual(effective.groups[0].moduleIds, [id]);
  assert.equal(group.systems.deceiver.schedule, null);
  assert.equal(S.validateCommands(w, "a", draft.command, { assess: false }).valid, true);
  const live = w.ships.find(s => s.id === ship.id), flight = live.flight, targetId = w.bodies[0].id;
  Object.assign(live, { layer: 0, x: w.bodies[0].radius + 2000, y: 0 });
  const schedule = { period: 10, duty: .5, phase: 0 };
  const jam = enabled => ({ groups: [{ shipIds: [ship.id], systems: { deceiver: {
    mode: "jam", targetId, width: .35, schedule, enabled,
  } } }] });
  S.applyCommands(w, "a", jam(true), { assess: false });
  S.remember(w, live);
  assert.equal(live.flight, flight);
  assert.equal(live.systems.deceiver.mode, "track");
  assert.equal(live.systems.deceiver.targetId, targetId);
  assert.deepEqual(live.systems.deceiver.schedule, schedule);
  assert.ok(w.history[ship.id].at(-1).effects.some(effect => effect.effect === "jam"));
  S.applyCommands(w, "a", jam(false), { assess: false });
  S.remember(w, live);
  assert.equal(live.flight, flight);
  assert.equal(w.history[ship.id].at(-1).effects.some(effect => effect.effect === "jam"), false);
  assert.throws(() => C.compose(input, { shipId: ship.id, patch: {
    jamming: { heading: 0, width: .35 }, systems: { deceiver: { effect: "conceal" } },
  } }, { own: o.own }), { code: "INVALID_COMMAND" });
});
test("G24 drive-only deployment defaults absent and disabled systems without modifying the input", () => {
  const w = S.create(1573, 12, { budget: 25 }), plan = S.observe(w, "a").plan;
  plan.ships = [{ id: "a-reserve", name: "Reserve", offset: 0, modules: { drive: 25 },
    systems: { navigation: { mode: "coast" }, laser: { enabled: false }, shield: { enabled: false } } }];
  const before = clone(plan);
  assert.equal(S.validateDeployment(w, "a", plan).valid, true);
  assert.deepEqual(plan, before);
  S.deploy(w, "a", plan);
  S.deploy(w, "b", S.observe(w, "b").plan);
  const ship = w.ships.find(s => s.id === "a-reserve");
  assert.equal(ship.systems.laser.enabled, false);
  assert.equal(ship.systems.shield.enabled, false);
  assert.equal(S.validateCommands(w, "a", { groups: [{ shipIds: [ship.id], systems: { laser: { enabled: false } } }] }, { assess: false }).valid, true);
});
test("deployment reports invalid explicit installed-system fields together across hulls", () => {
  const w = S.create(1573, 12), plan = S.observe(w, "a").plan;
  for (const ship of plan.ships.slice(0, 2)) {
    ship.systems.laser.enabled = true;
    ship.systems.laser.heading = "invalid";
    ship.systems.laser.priority = "invalid";
    ship.systems.shield.heading = "invalid";
    ship.systems.launch.trigger = "any-contact";
  }
  assert.throws(() => S.validateDeployment(w, "a", plan), error => {
    for (const ship of plan.ships.slice(0, 2))
      for (const field of ["laser.heading", "laser.priority", "shield.heading", "launch.trigger"]) {
        assert.ok(error.issues.some(i => i.shipId === ship.id && i.path.endsWith(field)), `${ship.id} ${field}`);
      }
    assert.ok(error.issues.some(i => i.path.endsWith("launch.trigger") &&
      i.alternatives?.includes("delivered-contact")));
    return true;
  });
});
test("typed deployment schema keeps launch trigger implicit and rejects unsupported fields", () => {
  const plan = S.observe(S.create(1573, 12), "a").plan;
  assert.doesNotThrow(() => C.validate(plan, C.deployment));
  const invalid = clone(plan);
  invalid.ships[0].systems.launch.trigger = "any-contact";
  assert.throws(() => C.validate(invalid, C.deployment), error => {
    const issue = error.issues?.find(row => row.path.endsWith(".launch.trigger"));
    assert.ok(issue);
    assert.match(issue.message, /Unknown field/);
    assert.match(issue.message, /Allowed: priority/);
    return true;
  });
});
test("G31 installed deployment settings use documented defaults, report them, and preserve explicit arcs and errors", () => {
  const Game = require("../game-model.js"), w = S.create(1573), plan = S.observe(w, "a").plan;
  for (const ship of plan.ships) {
    ship.systems.navigation = { mode: "coast" };
    if (ship.modules.laser) ship.systems.laser = { enabled: true, mode: "auto" };
    if (ship.modules.shield) ship.systems.shield = { enabled: true };
  }
  const original = clone(plan), filledDefaults = [], input = C.compose({ phase: "deployment", plan: S.observe(w, "a").plan },
    { plan }, { systemDefaults: Game.defaultOrders(), filledDefaults });
  assert.equal(S.validateDeployment(w, "a", plan).valid, true);
  assert.equal(S.validateDeployment(w, "a", input.plan).valid, true);
  assert.deepEqual(plan, original);
  const armed = input.plan.ships.find(s => s.modules.laser);
  assert.equal(armed.systems.laser.heading, 0);
  assert.equal(armed.systems.laser.width, 2 * Math.PI);
  assert.equal(armed.systems.laser.priority, "time-to-impact");
  assert.equal(armed.systems.navigation.mode, "coast");
  assert.equal(armed.systems.navigation.power, 1);
  const shielded = input.plan.ships.find(s => s.modules.shield);
  assert.equal(shielded.systems.shield.width, 1.2);
  assert.equal(shielded.systems.shield.strategy, "steady");
  const summary = P.validationSummary({ valid: true, defaults: filledDefaults });
  assert.equal(summary.defaults.total, filledDefaults.length);
  assert.ok(summary.defaults.rows.some(r => r.values.width === 2 * Math.PI));
  assert.ok(Buffer.byteLength(JSON.stringify(summary)) <= 4096);
  assert.deepEqual(filledDefaults.find(r => r.shipId === armed.id && r.path.endsWith(".laser")).values, {
    heading: 0, width: 2 * Math.PI, targetId: null, priority: "time-to-impact", shieldPriority: "ignore",
    firePolicy: "standard", schedule: { period: 2, duty: 1, phase: 0 },
  });
  Object.assign(plan.ships.find(s => s.id === armed.id).systems.laser, { heading: .5, width: .6 });
  const explicit = C.normalizeDeployment(plan, Game.defaultOrders());
  assert.equal(explicit.ships.find(s => s.id === armed.id).systems.laser.width, .6);
  assert.equal(explicit.ships.find(s => s.id === armed.id).systems.laser.heading, .5);
  plan.ships.find(s => s.id === armed.id).systems.laser.width = 0;
  assert.throws(() => S.validateDeployment(w, "a", plan), error =>
    error.issues.some(i => i.path.endsWith("laser.width") && i.actual === 0));
});
test("New laser-armed hulls default to synchronized shields, without replacing an authored strategy", () => {
  const Game = require("../game-model.js"), armed = { drive: 2, laser: 1, shield: 1 };
  const plan = { ships: [
    { modules: armed, systems: { shield: { enabled: false } } },
    { modules: { drive: 2, shield: 1 }, systems: { shield: {} } },
    { modules: armed, systems: { shield: { enabled: false, strategy: "steady" } } },
    { modules: armed, systems: { shield: { strategy: "cycle" } } },
  ] };
  const [unset, unarmed, steady, cycle] = C.normalizeDeployment(plan, Game.defaultOrders()).ships.map(s => s.systems.shield);
  assert.equal(unset.enabled, false);
  assert.equal(unset.strategy, "sync-open");
  assert.equal(unset.syncSystem, "laser");
  assert.equal(unarmed.strategy, "steady");
  assert.equal(steady.strategy, "steady");
  assert.equal(cycle.strategy, "cycle");
});
test("G27 module overrides clear back to the hull default per module (null) or per kind (resetModuleMissions), with a grouped preview", () => {
  const w = S.create(1573, 12);
  for (const side of ["a", "b"]) {
    const plan = S.initialPlan(side, w.entryBearings[side], w.arrival);
    plan.ships = plan.ships.slice(0, 1);
    plan.ships[0].modules = side === "a" ? { drive: 2, capture: 1, laser: 1, shield: 3 } : { drive: 2, capture: 1, laser: 1 };
    S.deploy(w, side, plan);
  }
  const ship = w.ships[0], context = { own: [ship] }, draft = { phase: "orders", turn: 0, command: { groups: [] } };
  const shields = ship.inventory.filter(m => m.type === "shield");
  const reflex = { strategy: "steady", mode: "fixed", heading: 1.25 };
  S.applyCommands(w, "a", { groups: [{ shipIds: [ship.id], moduleMissions: Object.fromEntries(shields.map(m => [m.id, reflex])) }] }, { assess: false });
  const before = C.moduleOrderPreview(ship);
  assert.equal(before.shield.modules, 3);
  assert.equal(before.shield.followingHull, 0);
  assert.equal(before.shield.overrides.length, 1, "identical overrides are grouped, not listed per module");
  assert.equal(before.shield.overrides[0].count, 3);
  assert.equal(before.shield.overrides[0].differs.heading, 1.25);
  const one = C.compose(draft, { shipId: ship.id, patch: { moduleMissions: { [shields[0].id]: null } } }, context);
  assert.equal(one.command.groups[0].moduleMissions[shields[0].id], null);
  S.applyCommands(w, "a", one.command, { assess: false });
  assert.deepEqual(shields[0].mission, ship.systems.shield, "null clears the module override to the hull default");
  assert.equal(shields[1].mission.heading, 1.25, "other modules keep their overrides");
  const all = C.compose(draft, { shipId: ship.id, patch: { systems: { shield: { strategy: "sync-open", syncSystem: "laser" } },
    resetModuleMissions: ["shield"] } }, context);
  const preview = C.moduleOrderPreview(ship, all.command.groups[0]);
  assert.equal(preview.shield.clearedAtBoundary, 3);
  assert.equal(preview.shield.followingHull, 3);
  assert.match(C.moduleOrderLine(preview), /shield 3: 3 hull, 3 cleared/);
  S.applyCommands(w, "a", all.command, { assess: false });
  for (const m of shields) {
    assert.deepEqual(m.mission, ship.systems.shield, "every override follows the patched hull default");
    assert.equal(m.mission.strategy, "sync-open");
  }
  assert.equal(C.moduleOrderPreview(ship).shield.overrides.length, 0);
  for (const bad of [["engine"], [], ["shield", "shield"]])
    assert.throws(() => S.validateCommands(w, "a", { groups: [{ shipIds: [ship.id], resetModuleMissions: bad }] }, { assess: false }),
      e => e.issues?.some(i => i.code === "MODULE_RESET" || i.path?.endsWith("resetModuleMissions")));
  const bare = w.ships.find(s => s.side === "b");
  assert.throws(() => S.validateCommands(w, "b", { groups: [{ shipIds: [bare.id], resetModuleMissions: ["shield"] }] }, { assess: false }),
    e => e.issues?.some(i => i.code === "MODULE_RESET" && i.shipId === bare.id));
  assert.throws(() => S.preview(w, "a", { groups: [{ shipIds: [ship.id], moduleMissions: { [shields[0].id]: "steady" } }] }, { horizon: 5 }),
    e => e.issues?.some(i => i.code === "MODULE_MISSION_OBJECT" && /null} to return it to the hull default/.test(i.recovery)));
  const id = ship.inventory.find(m => m.type === "capture").id;
  assert.doesNotThrow(() => C.compose(draft, { shipId: ship.id, patch: { moduleMissions: { [id]: null } } }, context));
  assert.doesNotThrow(() => Captains.validateOrders({ resetModuleMissions: ["shield"] }), "captain responses and reverts can clear overrides");
  assert.throws(() => Captains.validateOrders({ resetModuleMissions: ["drive"] }), e => e.code === "CAPTAIN_AUTHORITY");
});
test("G14 shield edits disclose ignored schedules, synchronized phase resets and conditional strategy ownership", () => {
  const ship = { id: "a", alive: true, layer: 2, x: 0, y: 0, vx: 0, vy: 0, flight: { mode: "coast" },
    systems: { shield: { enabled: true, strategy: "cycle", schedule: { period: 4, duty: .5, phase: 0 } } },
    inventory: [0, 1].map(i => ({ id: `shield-${i}`, type: "shield", hp: 10, mission: {
      enabled: true, strategy: "cycle", schedule: { period: 4, duty: .5, phase: i * 2 } } })) };
  const reset = { resetModuleMissions: ["shield"] };
  const synchronized = C.shieldScheduleDiagnostics(ship, reset).find(d => d.code === "SHIELD_PHASES_SYNCHRONIZED");
  assert.deepEqual(synchronized.beforePhases, [0, 2]); assert.equal(synchronized.afterPhase, 0);
  const patch = { systems: { shield: { strategy: "sync-open", schedule: { period: 4, duty: .5, phase: 1 } } } };
  const ignored = C.shieldScheduleDiagnostics(ship, patch).filter(d => d.code === "SHIELD_SCHEDULE_INACTIVE");
  assert.equal(ignored.length, 2); assert.match(ignored[0].message, /own laser pulses.*do not govern/);
  assert.equal(ignored[0].owner.status, "staged-not-installed");
  const program = require("../captain-orders.js").compile({ preset: "hold-site", params: { shieldMode: "steady" } }, ship);
  const suspended = C.shieldScheduleDiagnostics(ship, null, program);
  assert.ok(suspended.some(d => d.code === "CAPTAIN_SHIELD_CYCLE_SUSPENDED" && d.responseId === "hold-site-fire"));
  const view = P.commander({ time: 0, turn: 0, phase: "planning", own: [ship], contacts: [], bodies: [], rules: { version: 21 } });
  const review = P.decisionReview(view, { groups: [{ shipIds: [ship.id], ...patch, captain: program }] });
  assert.ok(review.ships[0].information.some(d => d.code === "SHIELD_SCHEDULE_INACTIVE"));
  assert.ok(review.ships[0].warnings.some(d => d.code === "SHIELD_PHASES_SYNCHRONIZED"));
  assert.equal(ship.inventory[1].mission.schedule.phase, 2, "Diagnostics do not install edits or change shield physics.");
});
test("effective orders preview staggered phases without warning about generated schedules", () => {
  const w = S.create(1573, 125);
  for (const side of ["a", "b"]) {
    const plan = S.initialPlan(side, w.entryBearings[side], w.arrival);
    plan.ships = plan.ships.slice(0, 1);
    plan.ships[0].modules = { drive: 2, shield: 3 };
    S.deploy(w, side, plan);
  }
  const ship = w.ships[0], patch = { shipIds: [ship.id], systems: { shield: {
    enabled: true, strategy: "cycle", stagger: true, schedule: { period: 6, duty: .5, phase: 0 },
  } } };
  const phases = rows => rows.filter(row => row.type === "shield").sort((a, b) => a.moduleId.localeCompare(b.moduleId))
    .map(row => [row.authored.schedule.phase, row.effective.schedule.phase]);
  const staged = C.effectiveOrderTable(ship, { patch });
  assert.equal(staged.status, "draft-not-installed");
  assert.deepEqual(phases(staged.rows), [[0, 0], [2, 2], [4, 4]]);
  assert.ok(!staged.notices.some(n => n.code === "EFFECTIVE_SETTING_SHADOWED"));
  assert.ok(!staged.rows.some(row => row.shadows?.["hull.schedule"]));

  const { stagger, ...shield } = patch.systems.shield, bank = ship.inventory.find(m => m.type === "shield").id;
  const explicit = C.effectiveOrderTable(ship, { patch: { systems: { shield },
    moduleMissions: { [bank]: { schedule: { ...shield.schedule, phase: 2 } } } } });
  assert.deepEqual(explicit.notices.filter(n => n.code === "EFFECTIVE_SETTING_SHADOWED")
    .map(n => [n.field, n.moduleIds, n.mustSee]), [["schedule", [bank], true]]);
  S.applyCommands(w, "a", { groups: [patch] }, { assess: false });
  assert.deepEqual(phases(C.effectiveOrderTable(ship).rows), phases(staged.rows));
});
test("G28 order ownership: per-system owners, per-response overrides/preserves and conflicts before sealing", () => {
  const w = S.create(1573, 12);
  for (const side of ["a", "b"]) {
    const plan = S.initialPlan(side, w.entryBearings[side], w.arrival);
    plan.ships = plan.ships.slice(0, 1);
    plan.ships[0].modules = { drive: 2, capture: 1, laser: 1, shield: 4 };
    S.deploy(w, side, plan);
  }
  const ship = w.ships[0], context = { own: [ship], bodies: w.bodies, rules: w.rules };
  const Orders = require("../captain-orders.js");
  S.applyCommands(w, "a", { groups: [{ shipIds: [ship.id], captain: Orders.compile({ preset: "hold-site", params: { shieldMode: "steady" } }, ship),
    systems: { shield: { stagger: true, enabled: true, strategy: "cycle", schedule: { period: 4, duty: 0.5, phase: 0 } } } }] }, { assess: false });
  const installed = C.moduleOrderPreview(ship).ownership;
  assert.equal(installed.owners.flight, "commander");
  assert.match(installed.owners.shield, /^hull commander · 3\/4 module overrides \[commander\]$/, "staggered phases are commander module overrides");
  assert.deepEqual(installed.responses.map(r => [r.id, r.source, r.preserves.join("+")]), [
    ["hold-site-fire", "preset:hold-site", "flight+capture+laser"], ["hold-site-damage", "preset:hold-site", "flight+capture+laser"],
    ["hold-site-bank", "preset:hold-site", "flight+capture+laser"]]);
  assert.deepEqual(installed.responses[0].overrides, ["shield.enabled(4)", "shield.strategy(4)"]);
  assert.equal(installed.conflicts, undefined, "steady strategy does not replace a module-only phase override");
  // Staged program adds a response that changes the staggered schedule and disagrees with the preset's strategy.
  const draft = { phase: "orders", turn: 0, command: { groups: [] } };
  const staged = C.compose(draft, { shipId: ship.id, patch: { captain: Orders.compile({ preset: "hold-site", params: { shieldMode: "steady" }, responses: [{ id: "evade", when: "incoming-beams", description: "Beams: open with laser.",
    orders: { systems: { shield: { strategy: "sync-open", schedule: { period: 2, duty: 0.5, phase: 0 } } } } }] }, ship) } }, context);
  const view = { own: [S.clone(ship)], time: 0 };
  const summary = P.planSummary(view, staged.command), row = summary.rows[0];
  const line = row[summary.columns.indexOf(summary.columns.find(c => /module/.test(c)))];
  assert.match(line, /2 ownership conflict\(s\)/);
  const preview = C.moduleOrderPreview(view.own[0], staged.command.groups[0], staged.command.groups[0].captain);
  const replaces = preview.ownership.conflicts.find(c => c.code === "RESPONSE_REPLACES_MODULE_OVERRIDES");
  assert.deepEqual([replaces.responseIds, replaces.fields, replaces.modules, replaces.overriddenBy], [["evade"], ["schedule"], 3, ["commander"]]);
  const field = preview.ownership.conflicts.find(c => c.code === "RESPONSE_FIELD_CONFLICT");
  assert.equal(field.field, "shield.strategy");
  assert.deepEqual(field.values.map(v => [v.value, v.responseIds.length]), [["steady", 3], ["sync-open", 1]]);
  assert.equal(preview.ownership.responses.find(r => r.id === "evade").restore, "none");
  // A response that changed a hull field is reported as its current owner.
  ship.systemOwners.shield.strategy = { kind: "reflex", id: "evade", at: 30 };
  assert.match(C.moduleOrderPreview(ship).ownership.owners.shield, /hull commander; reflex:evade\(strategy\)/);
  assert.match(C.moduleOrderLine(C.moduleOrderPreview(ship)), /held by shield reflex:evade\(strategy\)/);
});
test("body-relative station velocity is not zero barycentric velocity", () => {
  const body = { id: "moving-site", x: 100, y: 200, vx: -29.86, vy: -6.31, radius: 20, mu: 1 };
  const ship = { id: "a-1", layer: 0, x: 200, y: 200, vx: 0, vy: 0, radius: 1, inventory: [] };
  const context = { bodies: [body], own: [ship], rules: { captureAltitude: 160, captureSpeed: 8 } };
  const geometry = C.captureConditions(ship, body, context.rules);
  assert.equal(geometry.geometryMet, false);
  assert.equal(geometry.velocityFrame, "body-relative");
  assert.deepEqual(geometry.relativeVelocity, { x: 29.86, y: 6.31 });
  assert.deepEqual(geometry.bodyVelocity, { x: -29.86, y: -6.31 });
  assert.ok(geometry.captureSpeedResidual > 30);
  assert.equal(C.captureConditions({ ...ship, vx: body.vx, vy: body.vy }, body, context.rules).captureSpeedResidual, 0);
});
test("G31 compact preview keeps first eligibility and altitude/speed residuals outside paged route details", () => {
  const o = observation();
  o.time = 600;
  o.own = Array.from({ length: 12 }, (_, i) => ({ ...structuredClone(o.own[0]), id: `a-${i + 1}`,
    flight: { mode: "orbit", bodyId: "body-1" }, inventory: [{ id: `cap-${i}`, type: "capture", hp: 10 }] }));
  const view = P.commander(o), preview = { start: 600, end: 700, horizon: 100, paths: o.own.map(ship => ({
    id: ship.id, points: [{ time: 600, x: 0, y: 0 }, { time: 700, x: 1, y: 0 }],
    milestones: { captureGeometryAt: 620, pickupAt: null },
    captureApproach: { bodyId: "body-1", assessedThrough: 700, captureReady: { epoch: 620,
      altitude: 140, altitudeLimit: 160, captureSpeedResidual: 7.9, speedLimit: 8 },
    continuity: { met: false, firstLoss: { epoch: 680 } } } })) };
  const compact = P.compactAgentPreview(preview, { view, command: { groups: [] } });
  const result = P.previewSummary({ previewId: "p", snapshotId: P.snapshot(view), forecast: compact });
  const ready = result.captureReadiness.rows[0];
  assert.equal(ready.eligibleAt, 620);
  assert.deepEqual([ready.altitudeKm, ready.altitudeLimitKm, ready.speedResidualKmS, ready.speedLimitKmS], [140, 160, 7.9, 8]);
  assert.equal(ready.continuity.firstLossAt, 680);
  assert.equal(ready.velocityFrame, "body-relative");
  assert.ok(result.captureReadiness.omitted > 0);
  assert.match(result.captureReadiness.meaning, /not continuous attendance/);
  assert.equal(compact.paths[0].arrivalForecast.geometry.eligibleAt, 620);
  assert.equal(compact.paths[0].velocityFrame, "barycentric-local");
  assert.ok(Buffer.byteLength(JSON.stringify(result)) <= 4096);
});
test("G27 capture-approach tasks capture per hull with capture hardware unless capture:false; the plan summary says which", () => {
  const w = S.create(1573, 12);
  for (const side of ["a", "b"]) {
    const plan = S.initialPlan(side, w.entryBearings[side], w.arrival);
    plan.ships = plan.ships.slice(0, 2);
    plan.ships[0].modules = { drive: 2, capture: 1, shield: 1 };
    plan.ships[1].modules = { drive: 2, laser: 1 };
    S.deploy(w, side, plan);
  }
  const own = w.ships.filter(s => s.side === "a"), body = w.bodies.find(b => b.kind === "moon");
  for (const ship of own) ship.layer = 0;
  const context = { own, bodies: w.bodies, rules: w.rules }, draft = { phase: "orders", turn: 0, command: { groups: [] } };
  const legs = (input, id) => input.command.groups.find(g => g.shipIds.includes(id)).flight.legs.map(l => `${l.mode}:${l.bodyId}`);
  const group = C.compose(draft, { shipIds: own.map(s => s.id), patch: { flightPreset: { kind: "capture-approach", bodyId: body.id } } }, context);
  assert.deepEqual(legs(group, own[0].id), [`orbit:${body.id}`, `capture:${body.id}`, `orbit:${body.id}`], "capture hull is tasked by default");
  assert.deepEqual(legs(group, own[1].id), [`orbit:${body.id}`], "a hull without capture hardware only orbits");
  const optOut = C.compose(draft, { shipIds: own.map(s => s.id), patch: { flightPreset: { kind: "capture-approach", bodyId: body.id, capture: false } } }, context);
  assert.deepEqual(legs(optOut, own[0].id), [`orbit:${body.id}`]);
  const view = { own: own.map(s => S.clone(s)), time: 0 }, column = summary => Object.fromEntries(summary.rows.map(r => [r[0], r[summary.columns.indexOf("capture")]]));
  assert.equal(column(P.planSummary(view, group.command))[own[0].id], `staged: capture tasked at ${body.id}`);
  assert.equal(column(P.planSummary(view, optOut.command))[own[0].id], `orbit only at ${body.id} — no capture tasked`);
  assert.equal(column(P.planSummary(view, optOut.command))[own[1].id], "n/a");
});
test("G27 awaiting capture rows name the unmet own-state conditions and a concrete recovery", () => {
  const w = S.create(1573, 12);
  for (const side of ["a", "b"]) {
    const plan = S.initialPlan(side, w.entryBearings[side], w.arrival);
    plan.ships = plan.ships.slice(0, 1);
    plan.ships[0].modules = { drive: 3, capture: 1, shield: 1 };
    S.deploy(w, side, plan);
  }
  const ship = w.ships.find(s => s.side === "a"), body = w.bodies.find(b => b.kind === "moon"), pose = S.bodyPose(w.bodies, body.id, 0);
  Object.assign(ship, { layer: 0, x: pose.x + body.radius + 1200, y: pose.y, vx: pose.vx, vy: pose.vy });
  const flight = C.captureApproach({ bodyId: body.id }, { bodies: w.bodies, rules: w.rules, own: [ship], shipId: ship.id });
  Object.assign(ship, { flight, flightProgress: { index: 0, status: "running", startedAt: 0, goal: { reached: false, condition: "capture-ready geometry" } } });
  const view = P.commander(S.observe(w, "a"));
  const row = P.decisionSituation(view, { baseline: P.semanticSnapshot(view) }).changes.capture.rows.find(r => r.shipId === ship.id);
  assert.equal(row.status, "awaiting-operating-conditions");
  const altitude = row.unmet.find(u => u.condition === "altitude");
  assert.ok(altitude.actual > 1000 && altitude.max === (w.rules.captureAltitude ?? 160));
  assert.deepEqual(pickLeg(row.unmet.find(u => u.condition === "capture-leg-started")), { currentLeg: 1, captureLeg: 2, currentMode: "orbit" });
  assert.match(row.recovery, /Leg 1 \(orbit\) must reach its goal before capture leg 2 starts: altitude [0-9.]+ km > 160/);
  assert.match(row.recovery, /capture-approach/);
  assert.match(row.recovery, /moduleMissions.*armed now.*never steers or excavates outside/);
  ship.flight = { ...flight, legs: [{ mode: "coast" }, flight.legs[1]] };
  const blocked = P.decisionSituation(P.commander(S.observe(w, "a")), {}).changes.capture.rows.find(r => r.shipId === ship.id);
  assert.ok(blocked.unmet.some(u => u.condition === "capture-leg-reachable" && u.met === false));
  assert.match(blocked.recovery, /preceding legs cannot lead to this capture/);
  ship.flight = { mode: "coast" }; ship.flightProgress = null;
  ship.inventory.find(m => m.type === "capture").captureState = { flight: { mode: "capture", bodyId: body.id } };
  const coast = P.decisionSituation(P.commander(S.observe(w, "a")), {}).changes.capture.rows.find(r => r.shipId === ship.id);
  assert.match(coast.recovery, new RegExp(`does not steer to ${body.id}.*capture-approach`));
});
test("G35 active coast and ended-burn sequences retain pending goal tasks, not idle/no-effective-orders", () => {
  const o = observation(1), ship = o.own[0];
  for (const leg of [{ mode: "coast", duration: 80 }, { mode: "burn", duration: 10, heading: 0, power: 1 }]) {
    ship.flight = { mode: "sequence", startedAt: 0, legs: [leg, { mode: "orbit", bodyId: "body-1", timeout: 600 },
      { mode: "capture", bodyId: "body-1", timeout: 600 }] };
    ship.flightProgress = { index: 0, status: "running", startedAt: 0 };
    assert.equal(C.taskSummary(ship, o.time).task, "active-mission");
    const notice = P.decisionSituation(P.commander(o)).notices;
    assert.equal(notice.noEffectiveOrders?.count ?? 0, 0);
    assert.equal(notice.driftingOrders?.count ?? 0, 0);
    assert.deepEqual(C.idleWarnings(C.orderCoverage([ship], { continue: [ship.id] }, o.time)), []);
  }
  ship.flightProgress.status = "failed";
  assert.equal(C.taskSummary(ship, o.time).task, "idle-coast", "a failed sequence does need attention");
  ship.flightProgress.status = "complete";
  ship.flight.legs = [{ mode: "coast", duration: 10 }];
  assert.equal(C.taskSummary(ship, o.time).task, "idle-coast", "completed timed programs still coast");
});
test("G35 capture-only patches preserve eligible fire assessment, but weapon, flight and shield changes do not", () => {
  const o = observation(1), ship = o.own[0];
  ship.inventory.push({ id: "laser", type: "laser", hp: 10 }, { id: "shield", type: "shield", hp: 10 });
  ship.systems = { laser: { enabled: true, mode: "auto" }, shield: { enabled: false } };
  o.contacts = [{ id: "target", ownerId: ship.id, kind: "track", layer: ship.layer, epoch: o.time,
    deliveredAt: o.time, x: ship.x + 100, y: ship.y, vx: 0, vy: 0, fireControl: { evaluatedAt: o.time, eligible: true, reasons: [] } }];
  const capture = ship.inventory.find(m => m.type === "capture");
  const warnings = patch => P.decisionReview(P.commander(o), { groups: [{ shipIds: [ship.id], ...patch }] })
    .ships[0].warnings.filter(w => w.code === "FIRE_ELIGIBILITY_UNASSESSED");
  assert.equal(warnings({ moduleMissions: { [capture.id]: { mode: "capture", bodyId: "body-1" } } }).length, 0);
  const captureReview = P.decisionReview(P.commander(o), { groups: [{ shipIds: [ship.id],
    moduleMissions: { [capture.id]: { mode: "capture", bodyId: "body-1" } } }] });
  assert.equal(captureReview.ships[0].fireControlAssessment.settings, "unchanged-by-patch");
  assert.equal(captureReview.ships[0].fireControlAssessment.status, "eligible");
  for (const patch of [{ moduleMissions: { shield: { enabled: true } } }, { moduleMissions: { laser: { enabled: true } } },
    { flight: { mode: "coast" } }, { resetModuleMissions: ["shield"] }]) assert.equal(warnings(patch).length, 1);
  const reviewed = P.decisionReview(P.commander(o), { groups: [{ shipIds: [ship.id], flight: { mode: "sequence",
    legs: [{ mode: "coast", duration: 60 }, { mode: "capture", bodyId: "body-1", timeout: 600 }] } }] });
  const queued = reviewed.ships[0].warnings.find(w => w.code === "CAPTURE_LEG_QUEUED");
  assert.equal(queued.captureLeg, 2);
  assert.match(queued.recovery, /without replacing flight.*never steers/);
});
test("G35 missing sensor headings and duty periods include fields, units, limits and corrected examples", () => {
  const w = S.create(1573, 12), plan = S.observe(w, "a").plan;
  const ship = plan.ships.find(s => s.modules.sensor && s.modules.laser);
  delete ship.systems.sensor.heading;
  assert.throws(() => S.validateDeployment(w, "a", plan), error => {
    const issue = error.issues.find(i => i.path.endsWith("sensor.heading"));
    assert.equal(issue.unit, "rad"); assert.equal(issue.min, -1000000); assert.equal(issue.max, 1000000);
    assert.match(issue.message, /including in auto mode/); assert.match(issue.recovery, /sensor.heading:0/);
    return true;
  });
  ship.systems.sensor.heading = 0;
  ship.systems.laser.schedule = { period: .8, duty: 1, phase: 0 };
  assert.throws(() => S.validateDeployment(w, "a", plan), error => {
    const issue = error.issues.find(i => i.path.endsWith("laser.schedule.period"));
    assert.equal(issue.min, 1); assert.equal(issue.max, 120);
    assert.match(issue.message, /on\/off duty window.*not the fire-control cadence/);
    assert.match(issue.recovery, /schedule:\{period:2,duty:1,phase:0\}/);
    return true;
  });
  ship.systems.laser.schedule.period = 2;
  assert.equal(S.validateDeployment(w, "a", plan).valid, true);
});
const pick = (o, keys) => Object.fromEntries(keys.filter(k => o?.[k] !== undefined).map(k => [k, o[k]]));
function pickLeg(u) { return { currentLeg: u.currentLeg, captureLeg: u.captureLeg, currentMode: u.currentMode }; }
test("removed planning and module-task controls reject with working alternatives", () => {
  const w = S.create(1573, 12);
  for (const side of ["a", "b"]) {
    const plan = S.initialPlan(side, w.entryBearings[side], w.arrival);
    plan.ships = plan.ships.slice(0, 1);
    plan.ships[0].modules = { drive: 3, capture: 1, laser: 1, shield: 1 };
    S.deploy(w, side, plan);
  }
  const ship = w.ships[0], capture = ship.inventory.find(m => m.type === "capture"), laser = ship.inventory.find(m => m.type === "laser");
  ship.layer = 0;
  for (const [key, value, alternative] of [
    ["launch", { confidence: .9 }, /separate/],
    ["navigation", { mode: "burn" }, /flight/],
  ]) {
    const command = { groups: [{ shipIds: [ship.id], systems: { [key]: value } }] };
    assert.throws(() => C.validate(command, C.command), e => e.issues?.some(i => i.path.endsWith("." + key) && /sensor.*shield.*deceiver.*laser/.test(i.message)));
    assert.throws(() => S.validateCommands(w, "a", command, { assess: false }),
      e => e.issues?.some(i => i.code === "SYSTEM_CONTROL_UNAVAILABLE" && i.path.endsWith("." + key) && alternative.test(i.recovery)));
  }
  for (const [field, value, alternative] of [
    ["emergencyPower", true, /hull flight/], ["moduleId", "not-the-key", /moduleMissions key/],
  ]) {
    const command = { groups: [{ shipIds: [ship.id], moduleMissions: { [capture.id]:
      { mode: "capture", bodyId: "planet-1", [field]: value } } }] };
    assert.throws(() => C.validate(command, C.command), e => e.issues?.some(i => i.path.endsWith("." + field)));
    assert.throws(() => S.validateCommands(w, "a", command, { assess: false }),
      e => e.issues?.some(i => i.code === "MODULE_TASK_FIELD" && i.path.endsWith("." + field) && alternative.test(i.recovery)));
  }
  const ignored = { groups: [{ shipIds: [ship.id], moduleMissions: { [laser.id]: { active: false } } }] };
  // The generic schema has no inventory; active is valid for a sensor, not this laser.
  assert.throws(() => S.validateCommands(w, "a", ignored, { assess: false }),
    e => e.issues?.some(i => i.path.endsWith(".active") && /enabled/.test(i.message)));
  const valid = { groups: [{ shipIds: [ship.id], moduleMissions: { [laser.id]: { enabled: false } } }] };
  S.applyCommands(w, "a", valid, { assess: false });
  assert.equal(laser.mission.enabled, false);
});
function midgameBoardFixture(count = 14) {
  const o = observation(count);
  o.time = 12340; o.turn = 21; o.rules = { ...o.rules, layerScales: [1, .25, .0625] };
  o.publicRelicSites = ["body-1", "body-2", "body-3"].map(bodyId => ({ bodyId, initialEpoch: 0 }));
  o.gateways = [{ id: "upper", layer: 2, toLayer: 1, x: 0, y: 0 }, { id: "upper", layer: 1, x: 0, y: 0 },
    { id: "lower", layer: 1, toLayer: 0, x: 0, y: 0 }, { id: "lower", layer: 0, x: 0, y: 0 }];
  for (const ship of o.own) Object.assign(ship, { layer: 2, x: -2500000, y: 0, vx: -240, vy: 0,
    flight: { mode: "coast", startedAt: 0 }, systems: { sensor: { mode: "auto", width: 2 * Math.PI } } });
  Object.assign(o.own[0], { layer: 0, x: 200, vx: 0, flight: { mode: "capture", bodyId: "body-1", startedAt: 1200 },
    extraction: { bodyId: "body-1", active: true, status: "working", excavation: 3000, coupling: 0 } });
  o.own[0].inventory.push({ id: "sensor", type: "sensor", hp: 10 });
  Object.assign(o.own[1], { alive: false, layer: 0, x: 100200, flight: { mode: "capture", bodyId: "body-2", startedAt: 1200 },
    extraction: { bodyId: "body-2", status: "paused", privateOpponentId: "HIDDEN_OPPONENT" } });
  o.own[1].inventory.forEach(m => { m.hp = 0; });
  o.contacts = [{ id: "received-enemy", kind: "track", layer: 0, x: 220, y: 0, vx: 0, vy: 0, epoch: o.time,
    positionSigma: 10, deliveredAt: 12000, provenance: { observedAt: 11900 } },
    { id: "bearing-with-no-range", kind: "bearing", layer: 0, x: 220, y: 0 }];
  o.events = [{ type: "combat-fire-withheld", shipId: "a-1", reason: "own-active-shield", at: 12320 },
    { type: "combat-kill", shipId: "HIDDEN_OPPONENT", truthOnly: true, at: 12330 },
    { type: "combat-kill", shipId: "a-1", at: 12350 }];
  o.turnReport = { startTime: 12000, endTime: 12340, counts: { "combat-fire": 4, "combat-fire-withheld": 2, "combat-shield": 8 },
    hardwareLoss: [{ shipIdAtStart: "a-1", moduleId: o.own[0].inventory[0].id, before: 10, after: 6, hpLost: 4 }] };
  return o;
}
test("own module losses remain must-see without a kill receipt or identified shooter", () => {
  const o = midgameBoardFixture(), ship = o.own[3], module = ship.inventory[0];
  ship.alive = false; ship.inventory.forEach(m => { m.hp = 0; });
  o.turnReport.hardwareLoss = [{ shipIdAtStart: ship.id, moduleId: module.id, before: 10, after: 0, hpLost: 10 }];
  o.events.push({ type: "combat-damage", shipId: ship.id, at: 12310 },
    { type: "combat-damage", shipId: ship.id, at: 12320 },
    { type: "combat-kill", shipId: "HIDDEN_OPPONENT", truthOnly: true, at: 12320 });
  o.contacts.push({ id: "received-light", kind: "bearing", receiverId: ship.id, ownerId: ship.id, layer: 0,
    bearing: .25, receivedAt: 12315, deliveredAt: 12316, epoch: 12315, sourceId: "HIDDEN_OPPONENT" },
    { id: "other-receiver", kind: "bearing", receiverId: o.own[0].id, receivedAt: 12315, deliveredAt: 12316 },
    { id: "not-delivered", kind: "bearing", receiverId: ship.id, receivedAt: 12315, deliveredAt: 12360 });
  const before = JSON.stringify(o), state = P.briefing(P.commander(o)).state, damage = state.notices.ownDamage;
  assert.equal(damage.affectedShips, 1); assert.equal(damage.hpLost, 10);
  assert.equal(damage.modulesDestroyed, 1); assert.equal(damage.totalDestroyedShips, 2);
  assert.deepEqual(damage.destroyedShips, [ship.id]);
  assert.deepEqual(state.board.combat.ownDestroyedHulls, [ship.id]);
  assert.equal(damage.ships[0].firstAt, 12310);
  assert.equal(damage.ships[0].passiveEvidence.hypotheses, 1);
  assert.equal(damage.ships[0].passiveEvidence.rows[0].bearing, .25);
  assert.equal(damage.ships[0].passiveEvidence.rows[0].receivedAt, 12315);
  assert.match(damage.ships[0].passiveEvidence.meaning, /unassociated with damage/);
  assert.match(damage.ships[0].source, /no delivered evidence identifies the source/);
  assert.deepEqual(damage.ships[0].modules, [{ moduleId: module.id, before: 10, after: 0, hpLost: 10 }]);
  assert.equal(P.inspect(P.commander(o), damage.ships[0].inspect).data.length, 2);
  assert.doesNotMatch(JSON.stringify(state), /HIDDEN_OPPONENT/);
  assert.equal(JSON.stringify(o), before);
  o.events.push({ type: "combat-surface-absorbed", shipId: ship.id, at: 12321 });
  assert.match(P.ownDamageSummary(P.commander(o)).ships[0].source, /surface impact\/absorption/);
});
test("unclassified passive contacts are not zero received weapon light or enemy casualty evidence", () => {
  const o = midgameBoardFixture();
  o.contacts.push({ id: "unclassified-light", kind: "bearing", bearing: .4, epoch: 12300 });
  const combat = P.situationBoard(P.commander(o)).combat;
  assert.equal(combat.receivedEnemyLight, null);
  assert.equal(combat.receivedDirectedEnergyEvents, null, "legacy reports have no interception coverage");
  assert.match(combat.receivedLightMeaning, /not zero received light/);
  assert.equal(combat.enemyDamageOrDestruction, "unknown");
  assert.match(combat.targetOutcome, /not a hit or kill confirmation/);
});
test("own intercepted light is not enemy attribution and damage retains exact own module/time telemetry", () => {
  const o = midgameBoardFixture(), ship = o.own[0], module = ship.inventory[0];
  o.turnReport.lightReceiptCoverage = "hardware-interception-v1";
  assert.equal(P.situationBoard(P.commander(o)).combat.receivedDirectedEnergyEvents, 0);
  o.turnReport.counts["combat-light-received"] = 1;
  o.events = [{ type: "combat-light-received", side: "a", shipId: ship.id, at: 12310, energy: 12, phenomenon: "directed-energy" },
    { type: "combat-module-destroyed", side: "a", shipId: ship.id, at: 12310, moduleId: module.id, moduleType: module.type }];
  const view = P.commander(o), combat = P.situationBoard(view).combat, damage = P.ownDamageSummary(view).ships[0];
  assert.equal(combat.receivedDirectedEnergyEvents, 1);
  assert.equal(combat.receivedEnemyLight, null);
  assert.match(damage.source, /directed energy.*unknown/);
  assert.equal(damage.evidence[1].moduleId, module.id);
  assert.equal(damage.evidence[1].at, 12310);
  assert.equal(damage.evidence[0].energy, 12);
  assert.equal(damage.passiveEvidence.hypotheses, 0);
  assert.equal(damage.incomingBeams, undefined, "legacy receipts without a measured bearing report none");
  o.events.unshift({ type: "combat-light-received", side: "a", shipId: ship.id, at: 12300, energy: 3, phenomenon: "directed-energy",
    incidenceBearing: 3.12, incidenceBearingSigma: .035 },
  { type: "combat-light-received", side: "a", shipId: ship.id, at: 12305, energy: 3, phenomenon: "directed-energy",
    incidenceBearing: -3.13, incidenceBearingSigma: .035 },
  { type: "combat-light-received", side: "a", shipId: ship.id, at: 12306, energy: 3, phenomenon: "directed-energy",
    incidenceBearing: 1.2, incidenceBearingSigma: .035 });
  const beams = P.ownDamageSummary(P.commander(o)).ships[0];
  assert.match(beams.source, /arrival bearing.*range, identity and affiliation are unknown/);
  assert.equal(beams.incomingBeams.receipts, 3);
  assert.deepEqual(beams.incomingBeams.groups.map(g => g.receipts), [1, 2], "wrap-around bearings cluster; latest group first");
  assert.ok(Math.abs(Math.abs(beams.incomingBeams.groups[1].bearing) - Math.PI) < .03);
  assert.match(beams.incomingBeams.meaning, /Unauthenticated.*no range, emitter identity or affiliation/);
  assert.doesNotMatch(JSON.stringify(beams.incomingBeams), /"(range|actorId|sourceId|x|y)":/);
  o.turnReport.hardwareLoss = [];
  o.events = o.events.filter(e => e.type !== "combat-module-destroyed");
  assert.equal(P.ownDamageSummary(P.commander(o)).affectedShips, 0, "a shielded light interception alone is not hull damage");
});
test("G27 own hulls and modules lost since the boundary lead the planning brief, situation and its summary", () => {
  const o = midgameBoardFixture(), ship = o.own[3];
  ship.alive = false; ship.inventory.forEach(m => { m.hp = 0; });
  o.turnReport.hardwareLoss.push(...ship.inventory.map(m => ({ shipIdAtStart: ship.id, moduleId: m.id, before: 10, after: 0, hpLost: 10 })));
  o.events.push({ type: "combat-kill", shipId: ship.id, at: 12320 });
  const view = P.commander(o), losses = P.lossesSinceBoundary(view);
  assert.deepEqual(losses.hullsLost, [ship.id]);
  assert.equal(losses.modulesDestroyed, ship.inventory.length);
  assert.deepEqual(losses.window, [12000, 12340]);
  const brief = P.decisionBriefing(view);
  assert.deepEqual(Object.keys(brief).slice(0, 3), ["role", "decisionBrief", "lossesSinceBoundary"]);
  const decision = P.decisionSituation(view);
  assert.deepEqual(decision.lossesSinceBoundary, losses);
  assert.deepEqual(P.situationSummary(decision).lossesSinceBoundary, losses);
  assert.deepEqual(P.situation(view).lossesSinceBoundary, losses);
  assert.doesNotMatch(JSON.stringify(losses), /HIDDEN/);
  o.turnReport.hardwareLoss = [{ shipIdAtStart: "a-1", moduleId: o.own[0].inventory[0].id, before: 10, after: 6, hpLost: 4 }];
  ship.alive = true; ship.inventory.forEach(m => { m.hp = 10; });
  o.events = o.events.filter(e => !(e.type === "combat-kill" && e.shipId === ship.id));
  const damaged = P.lossesSinceBoundary(P.commander(o));
  assert.equal("hullsLost" in damaged, false); assert.deepEqual(damaged.hullsDamaged, ["a-1"]);
  assert.equal(damaged.modulesDestroyed, 0); assert.equal(damaged.hpLost, 4);
  o.turnReport.hardwareLoss = [];
  assert.equal(P.lossesSinceBoundary(P.commander(o)), null, "no own damage or loss adds no brief entry");
});
test("events default to counted groups and filter exact snapshot-bound lossless pages", () => {
  const o = midgameBoardFixture();
  o.events = Array.from({ length: 42 }, (_, i) => ({ type: i % 2 ? "combat-damage" : "combat-fire",
    shipId: i % 3 ? "a-1" : "a-2", at: 12200 + i, time: 12340, detail: `exact-${i}` }));
  o.events.push({ type: "combat-damage", shipId: "a-1", at: 12341, detail: "FUTURE" },
    { type: "combat-damage", shipId: "a-1", at: 12210, truthOnly: true, detail: "HIDDEN" });
  const view = P.commander(o), grouped = P.inspect(view, { kind: "events" });
  assert.equal(grouped.records, 42); assert.equal(grouped.data.length, 4);
  assert.ok(grouped.data.every(g => g.count > 1 && g.details.snapshotId === P.snapshot(view)));
  const filter = { eventTypes: ["combat-damage"], shipId: "a-1", since: 12210, until: 12238 };
  const groups = P.inspect(view, { kind: "events", ...filter });
  assert.equal(groups.total, 1); assert.equal(groups.records, 10);
  assert.equal(groups.data[0].firstAt, 12211);
  const members = P.inspect(view, groups.data[0].details);
  assert.equal(members.total, 10);
  assert.deepEqual(members.data.map(r => r.event.detail), ["exact-11", "exact-13", "exact-17", "exact-19",
    "exact-23", "exact-25", "exact-29", "exact-31", "exact-35", "exact-37"]);
  const exact = []; let next = { kind: "events", facet: "full", snapshotId: P.snapshot(view) };
  while (next) { const page = P.inspect(view, next); assert.ok(page.data.length <= 16); exact.push(...page.data); next = page.next; }
  assert.equal(exact.length, 42); assert.equal(new Set(exact.map(r => r.event.detail)).size, 42);
  assert.doesNotMatch(JSON.stringify(exact), /FUTURE|HIDDEN/);
  assert.throws(() => P.inspect(view, { kind: "ship", shipId: "a-1" }), /Event filters/);
  assert.throws(() => P.inspect(view, { kind: "events", since: 10, until: 9 }), /since must/);
  assert.throws(() => P.inspect(view, { kind: "events", eventTypes: "combat-damage" }), { code: "INVALID_COMMAND" });
  const raw = P.inspect(view, { kind: "events", facet: "report", ...filter });
  assert.equal(raw.representation, "filtered-raw-records");
  assert.deepEqual(raw.data, members.data);
  assert.deepEqual(raw.filter, filter);
  const rawPages = []; next = { kind: "events", facet: "report", shipId: "a-1", snapshotId: P.snapshot(view) };
  while (next) {
    const page = P.inspect(view, next);
    rawPages.push(...page.data);
    if (page.next) {
      assert.equal(page.next.shipId, "a-1");
      assert.equal(page.next.facet, "report");
      assert.equal(page.next.snapshotId, P.snapshot(view));
    }
    next = page.next;
  }
  assert.equal(rawPages.length, 28);
  assert.doesNotMatch(JSON.stringify(rawPages), /FUTURE|HIDDEN/);
  assert.ok(Array.isArray(P.inspect(view, raw.exactReport).data.events), "Unfiltered report retains the complete delivered report shape.");
  assert.throws(() => P.inspect(P.commander({ ...o, time: 12341 }),
    { ...filter, kind: "events", facet: "report", snapshotId: P.snapshot(view) }), /different snapshot/);
});
test("validate and coverage report shield-up fractions across laser fire windows and flag unshielded fire", () => {
  const o = midgameBoardFixture(), ship = o.own[0];
  const laserSchedule = { period: 10, duty: .4, phase: 0 };
  ship.inventory.push({ id: "laser", type: "laser", hp: 10 },
    { id: "shield-fore", type: "shield", hp: 10 }, { id: "shield-aft", type: "shield", hp: 10 });
  ship.systems = { laser: { enabled: true, mode: "fixed", heading: 0, width: .5, schedule: laserSchedule },
    shield: { enabled: true, strategy: "sync-open", syncSystem: "laser", mode: "fixed", heading: 0, width: 1 } };
  const view = P.commander(o), command = { groups: [], duration: 100 };
  // Laser-linked sync-open stays raised and lowers only for actual pulses: at most pulse duty of fire time.
  let [row] = P.shieldCoverage(view, command);
  assert.equal(row.shieldUpFraction, 1);
  assert.equal(row.fireCoveredFraction, 1);
  assert.ok(Math.abs(row.emissionOpening.pulseDuty - .1) < 1e-9);
  assert.ok(Math.abs(row.emissionOpening.maxLoweredSeconds - 4) < 1e-9, "40 s of fire windows × 0.08/0.8");
  assert.ok(Math.abs(row.emissionOpening.maxLoweredFraction - .04) < 1e-9);
  let review = P.decisionReview(view, command).ships.find(r => r.shipId === ship.id);
  assert.ok(!review.warnings.some(w => w.code === "FIRE_WINDOW_UNSHIELDED"), "pulse-only openings do not warn");
  assert.ok(Math.abs(review.shieldCoverage.emissionOpening.maxLoweredSeconds - 4) < 1e-9);
  // An opposite-phase cycle leaves every fire window unshielded.
  Object.assign(ship.systems.shield, { strategy: "cycle", schedule: { period: 10, duty: .6, phase: 4 } });
  [row] = P.shieldCoverage(view, command);
  assert.equal(row.emissionOpening, undefined);
  assert.equal(row.shipId, ship.id);
  assert.ok(Math.abs(row.firingFraction - .4) < 1e-9);
  assert.ok(Math.abs(row.shieldUpFraction - .6) < 1e-9);
  assert.equal(row.fireCoveredFraction, 0);
  assert.equal(row.uncoveredFireWindows, 10);
  assert.ok(Math.abs(row.longestUncoveredSeconds - 4) < 1e-9);
  assert.deepEqual(row.timeline.slice(0, 2).map(t => [t.from, t.to, t.firing, t.shieldsUp]), [[0, 4, true, 0], [4, 10, false, 2]]);
  review = P.decisionReview(view, command).ships.find(r => r.shipId === ship.id);
  const flagged = review.warnings.find(w => w.code === "FIRE_WINDOW_UNSHIELDED");
  assert.equal(flagged.blocking, false);
  assert.match(flagged.message, /100% of scheduled laser fire time .*no own shield raised/);
  assert.match(flagged.tradeoff, /exposed.*obstruct/);
  assert.equal(review.shieldCoverage.fireCoveredFraction, 0);
  // The aft shield stays on a steady watch facing away from the laser arc: fire is covered and not obstructed.
  command.groups.push({ shipIds: [ship.id], moduleMissions: { "shield-aft": { enabled: true, strategy: "steady", mode: "fixed", heading: Math.PI, width: 1 } } });
  [row] = P.shieldCoverage(view, command);
  assert.equal(row.fireCoveredFraction, 1);
  assert.equal(row.uncoveredFireSeconds, 0);
  assert.deepEqual(row.facings.map(f => [f.facing, f.upDuringFireFraction]),
    [["fixed 0.00 ±0.50 rad", 0], ["fixed 3.14 ±0.50 rad", 1]]);
  review = P.decisionReview(view, command).ships.find(r => r.shipId === ship.id);
  assert.ok(!review.warnings.some(w => w.code === "FIRE_WINDOW_UNSHIELDED"));
  assert.deepEqual(P.shieldFireWarnings(view, command), [], "the aft shield does not intersect the fixed laser arc");
  ship.systems.laser.enabled = false;
  assert.deepEqual(P.shieldCoverage(view, { groups: [], duration: 100 }), [], "no fire windows, no coverage row");
});
test("G29 shield timeline shows per-bank intervals, governing owners, overriding responses and depleted banks separately from exposure", () => {
  const o = midgameBoardFixture(), ship = o.own[0];
  o.rules = { ...o.rules, shieldCapacity: 100, shieldRecharge: 2, shieldCooldown: 30 };
  ship.inventory.push({ id: "laser", type: "laser", hp: 10 },
    { id: "odd-1", type: "shield", hp: 10, shieldCharge: 100, mission: { schedule: { period: 2, duty: .5, phase: 0 } },
      missionOwners: { schedule: { kind: "commander", at: 12000 } } },
    { id: "odd-2", type: "shield", hp: 10, shieldCharge: 90, mission: { schedule: { period: 2, duty: .5, phase: 0 } },
      missionOwners: { schedule: { kind: "commander", at: 12000 } } },
    { id: "even-1", type: "shield", hp: 10, shieldCharge: 0, lastHit: 12330, mission: { schedule: { period: 2, duty: .5, phase: 1 } },
      missionOwners: { schedule: { kind: "reflex", id: "low-bank", at: 12300 } } });
  ship.systems = { laser: { enabled: true, mode: "auto", schedule: { period: 4, duty: .2, phase: 0 } },
    shield: { enabled: true, strategy: "cycle", mode: "track", schedule: { period: 2, duty: .5, phase: 0 } } };
  ship.systemOwners = { shield: { strategy: { kind: "commander", at: 12000 } } };
  ship.captain = { program: { responses: [{ id: "panic", when: "damage", damageAtLeast: 1, description: "steady shields",
    orders: { systems: { shield: { strategy: "steady" } } } }], entrySources: { responses: { panic: "commander/explicit" } } } };
  ship.incomingBeams = { groups: [{ bearing: 1.2, lastAt: 12330, count: 3 }] };
  const view = P.commander(o), command = { groups: [], duration: 20 };
  const [row] = P.shieldTimeline(view, command);
  assert.equal(row.shipId, ship.id);
  assert.equal(row.banks.length, 2, "odd modules share a bank; the reflex-owned even module is its own bank");
  const [odd, even] = row.banks;
  assert.deepEqual(odd.moduleIds, ["odd-1", "odd-2"]);
  assert.deepEqual(odd.intervals.slice(0, 2).map(i => [i.from, i.to, i.state]), [[0, 1, "raised"], [1, 2, "lowered"]]);
  assert.equal(odd.loweredFraction, .5);
  assert.match(odd.owner, /hull commander \(.*strategy/);
  assert.match(even.owner, /module reflex:low-bank \(schedule\)/, "module override owner governs its schedule");
  assert.deepEqual(even.intervals.slice(0, 2).map(i => i.state), ["lowered", "raised"]);
  assert.deepEqual(odd.overriddenBy.map(r => [r.responseId, r.when, r.sets]), [["panic", "damage", "strategy=steady"]]);
  assert.equal(row.exposure.noBankRaisedFraction, 0, "alternating banks always leave one raised");
  assert.equal(row.exposure.notAllRaisedFraction, 1);
  assert.ok(Math.abs(row.protectionNow.aggregateCharge - 190 / 300) < 1e-3);
  assert.equal(row.protectionNow.lowestCharge, 0);
  assert.deepEqual(row.protectionNow.depleted.map(d => [d.moduleId, d.raisedWhileDepleted]), [["even-1", true]]);
  assert.deepEqual(row.protectionNow.depleted[0].recharge, { remaining: 20, resumesAt: 12360, noHitSeconds: 30 });
  assert.equal(row.protectionNow.depleted[0].fullInSeconds, 70);
  const resources = P.inspect(view, { kind: "ship", id: ship.id, facet: "resources" }).data;
  assert.deepEqual(resources.modules.find(m => m.id === "even-1").cooldown, { remaining: 20, resumesAt: 12360, noHitSeconds: 30 });
  assert.deepEqual(row.protectionNow.latestIncoming, { at: 12330, bearing: 1.2, ageSeconds: 10 });
  assert.match(row.summary, /no bank raised 0% of window; aggregate charge 63%, lowest bank2 0%.*raised but nearly empty.*Exposure is not survivability/);
  assert.match(row.basis, /not survivability/);
  const review = P.decisionReview(view, command).ships.find(r => r.shipId === ship.id);
  const depleted = review.warnings.find(w => w.code === "SHIELD_BANK_DEPLETED");
  assert.deepEqual(depleted.moduleIds, ["even-1"]);
  assert.match(depleted.message, /aggregate charge reads 63%.*absorbs almost nothing/);
  assert.equal(review.shieldTimeline.banks.length, 2);
  const summary = P.validationSummary({ valid: true, draftId: "d", snapshotId: "s", review: { ships: [review], globalBlockers: [] }, warnings: [] });
  assert.match(summary.shields.rows[0], /Exposure is not survivability/);
  assert.ok(summary.byCode.some(g => g.code === "SHIELD_BANK_DEPLETED"));
  // A drafted hull patch takes over the governing owner and the timeline follows the draft.
  const [drafted] = P.shieldTimeline(view, { groups: [{ shipIds: [ship.id], systems: { shield: { strategy: "steady" } } }], duration: 20 });
  assert.ok(drafted.banks.every(b => /draft \(hull\) \(.*strategy/.test(b.owner) && b.loweredFraction === 0));
  // One schedule-override warning per response, naming all affected modules.
  ship.captain.fleetDirective = {};
  const overrides = require("../captain-model.js").programWarnings(ship, ship.captain.program,
    { systems: { shield: { schedule: { period: 2, duty: .5, phase: 0 } } } }).filter(w => w.code === "CAPTAIN_SCHEDULE_OVERRIDE");
  assert.equal(overrides.length, 1);
  assert.deepEqual(overrides[0].moduleIds, ["odd-1", "odd-2", "even-1"]);
  assert.match(overrides[0].message, /3 modules \(odd-1, odd-2, even-1\) when damage/);
});
test("own shield warnings reach decision-level validation and preserve projected fire-control diagnostics", () => {
  const o = midgameBoardFixture(), ship = o.own[0];
  ship.inventory.push({ id: "laser", type: "laser", hp: 10 },
    { id: "shield", type: "shield", hp: 10, mission: { enabled: true, strategy: "steady" } });
  ship.systems = { laser: { enabled: true }, shield: { enabled: true, strategy: "steady" } };
  const view = P.commander(o), command = { groups: [] };
  const review = P.decisionReview(view, command), warning = review.warnings.find(w => w.reason === "own-shield-blocking");
  assert.equal(warning.shipId, ship.id); assert.match(warning.recovery, /sync-open/);
  assert.equal(P.briefing(view).state.notices.fireWarnings[0].shipId, ship.id);
  command.groups.push({ shipIds: [ship.id], systems: { shield: { strategy: "sync-open", syncSystem: "laser" } } });
  assert.deepEqual(P.shieldFireWarnings(view, command), []);
  command.groups[0].moduleMissions = { shield: { enabled: true, strategy: "steady" } };
  assert.equal(P.shieldFireWarnings(view, command).length, 1, "An exact module mission overrides the whole-system draft.");
  command.groups[0].moduleMissions.shield = null;
  assert.deepEqual(P.shieldFireWarnings(view, command), [], "Clearing a module override restores the whole-system draft.");
  ship.fireControl = { targets: [{ contactId: "delivered-contact", pulsesEmitted: 0, eligible: 0, evaluated: 3,
    withheld: { "own-active-shield": 3 }, blocker: { kind: "public-body", id: "body-1", name: "Morrow" },
    evidenceTrend: { status: "support-not-updated-after-fire", emissionChange: "unavailable" } }] };
  const status = P.fireControl(view, ship, true), target = status.targets[0];
  assert.equal(target.reason, "own-shield-blocking"); assert.match(target.recovery, /sync-open.*actual pulses/);
  assert.equal(target.blocker.id, "body-1"); assert.equal(target.evidenceTrend.emissionChange, "unavailable");
  assert.deepEqual(P.fireControl(view, { ...ship, fireControl: status }, true), status,
    "Enriching an already projected report must not erase blockers, recovery or received-support trends.");
});
test("fire-control presents merged history once and uses only boundary forecasts for its current blocker", () => {
  const o = midgameBoardFixture(), ship = o.own[0];
  ship.inventory.push({ id: "laser", type: "laser", hp: 10 });
  ship.systems = { laser: { enabled: true, mode: "auto" } };
  const track = (id, x, extra = {}) => ({ id, kind: "track", layer: ship.layer ?? 0, epoch: o.time, deliveredAt: o.time,
    x: ship.x + x, y: ship.y, vx: 0, vy: 0, positionSigma: 1, ownerId: ship.id, origin: { observerId: ship.id, trackId: id }, ...extra });
  o.contacts = [track("contact-42", 900, { aliases: ["contact-45"],
    fireControl: { evaluatedAt: o.time, eligible: false, reasons: ["pulse-reach"] } }),
    track("contact-54", 1200, { fireControl: { evaluatedAt: o.time, eligible: false, reasons: ["friendly-beam-obstruction"],
      blocker: { kind: "friendly-navigation", id: "a-2" } } })];
  ship.flight = { mode: "intercept", contactId: "contact-45", range: 50 };
  ship.fireControl = { startTime: o.time - 60, endTime: o.time, pulsesEmitted: 30, targets: [
    { contactId: "contact-45", pulsesEmitted: 20, eligible: 20, evaluated: 40, at: o.time - 30, withheld: { "pulse-reach": 20 },
      reach: { limitKm: 700, shortfallKm: 200 } },
    { contactId: "contact-42", pulsesEmitted: 10, eligible: 10, evaluated: 12, at: o.time - 1, withheld: { "pulse-reach": 2 },
      reach: { limitKm: 700, shortfallKm: 200 } },
    { contactId: "contact-54", pulsesEmitted: 0, eligible: 0, evaluated: 900, at: o.time - 1, withheld: { "friendly-beam-obstruction": 900 } },
    { contactId: "contact-bearing", pulsesEmitted: 0, eligible: 0, evaluated: 5000, at: o.time - 1, withheld: { "ranged-track-required": 5000 } }] };
  const view = P.commander(o), status = P.fireControl(view, ship, true);
  const ids = status.targets.map(t => t.contactId);
  assert.ok(!ids.includes("contact-45"), "the merged ID is not a second fire-control target");
  const merged = status.targets.find(t => t.contactId === "contact-42");
  assert.deepEqual([merged.pulsesEmitted, merged.evaluated, merged.withheld["pulse-reach"]], [30, 52, 22]);
  assert.deepEqual(status.aliases, { "contact-45": "contact-42" }, "aliases are listed once");
  assert.deepEqual(status.flightTarget, { contactId: "contact-42", requestedId: "contact-45", sameAsFired: true });
  assert.equal(status.blocker.contactId, "contact-42", "the flight target's boundary forecast precedes historical counts");
  assert.equal(status.blocker.reason, "pulse-reach");
  const flight = P.inspect(view, { kind: "ship", id: ship.id, facet: "fire-control" }).data;
  assert.deepEqual([flight.aliases, flight.flightTarget.contactId], [{ "contact-45": "contact-42" }, "contact-42"]);
  ship.flight = { mode: "intercept", contactId: "contact-54", range: 50 };
  const other = P.fireControl(P.commander(o), ship, true);
  assert.deepEqual(other.flightTarget, { contactId: "contact-54", sameAsFired: false }, "a distinct track is not silently merged");
  assert.equal(other.blocker.contactId, "contact-54");
});
test("an own hull occluding a laser line gets a friendly recovery and a must-see commander notice", () => {
  const o = midgameBoardFixture(), ship = o.own[0], friend = o.own[1];
  ship.inventory.push({ id: "laser", type: "laser", hp: 10 });
  ship.systems = { laser: { enabled: true, mode: "auto" } };
  Object.assign(friend, { x: ship.x + 400, y: ship.y + .5, layer: ship.layer ?? 0, radius: 1.2 });
  o.contacts = [{ id: "contact-7", kind: "track", layer: ship.layer ?? 0, epoch: o.time, deliveredAt: o.time,
    x: ship.x + 900, y: ship.y, vx: 0, vy: 0, positionSigma: 1, ownerId: ship.id, origin: { observerId: ship.id, trackId: "contact-7" },
    fireControl: { evaluatedAt: o.time, eligible: false, reasons: ["target-occluded"], blocker: { kind: "friendly-navigation", id: friend.id } } }];
  const view = P.commander(o), blocker = P.fireControl(view, ship, true).blocker;
  assert.equal(blocker.reason, "target-occluded"); assert.match(blocker.summary, new RegExp(`own hull ${friend.id}`));
  assert.doesNotMatch(blocker.recovery, /recoveryForecast/, "a public-body clear-sight forecast does not exist for own hulls");
  assert.match(blocker.recovery, /sideways by at least 2 km/); assert.match(blocker.recovery, /laneClearance/);
  assert.match(blocker.recovery, /preset:'clear-fire-lane'.*active capture stays held/);
  assert.deepEqual(pick(blocker.friendlyOccluder, ["blockerId", "offsetKm", "alongKm", "lateralNeededKm"]),
    { blockerId: friend.id, offsetKm: .5, alongKm: 400, lateralNeededKm: 2 });
  const notice = P.situation(view).notices.friendlyOcclusion;
  assert.equal(notice.count, 1);
  assert.deepEqual(pick(notice.rows[0], ["shooterId", "blockerId", "contactId", "reason"]), { shooterId: ship.id, blockerId: friend.id, contactId: "contact-7", reason: "target-occluded" });
  assert.match(notice.basis, /Current boundary only/);
  assert.deepEqual(notice.reflex.unprepared, [ship.id]);
  assert.equal(notice.reflex.preset, "clear-fire-lane");
  assert.match(notice.reflex.recovery, /authority required/);
  assert.deepEqual(P.decisionSituation(view).notices.friendlyOcclusion.rows[0].blockerId, friend.id);
  ship.captain = { program: { responses: [{ id: "lane", laneClearance: { allowFlightChange: true } }] } };
  assert.deepEqual(P.situation(P.commander(o)).notices.friendlyOcclusion.reflex.installed, [ship.id]);
  o.contacts[0].fireControl = { evaluatedAt: o.time, eligible: false, reasons: ["target-occluded"], blocker: { kind: "public-body", id: "body-1" } };
  assert.equal(P.situation(P.commander(o)).notices.friendlyOcclusion, undefined, "a public body is not friendly occlusion");
});
test("deployment composition fills only omitted uninstalled systems from canonical template defaults", () => {
  const w = S.create(1573), plan = S.observe(w, "a").plan, original = clone(plan);
  for (const ship of plan.ships) for (const [system, hardware] of Object.entries({
    sensor: "sensor", deceiver: "deceiver", shield: "shield", laser: "laser", launch: "warhead", navigation: "drive",
  })) if (!ship.modules[hardware]) delete ship.systems[system];
  C.validate(plan, C.deployment);
  const normalized = C.compose({ phase: "deployment", plan: original }, { plan }).plan;
  assert.equal(S.validateDeployment(w, "a", normalized).valid, true);
  for (const ship of normalized.ships) for (const system of ["navigation", "sensor", "deceiver", "shield", "laser", "launch"])
    assert.ok(ship.systems[system]);
  const missingInstalled = clone(original); delete missingInstalled.ships[0].systems.sensor;
  const draft = C.compose({ phase: "deployment", plan: original }, { plan: missingInstalled }).plan;
  assert.throws(() => S.validateDeployment(w, "a", draft), e =>
    e.issues?.some(i => i.path === "plan.ships[0].systems.sensor" && i.shipId === draft.ships[0].id && i.recovery));
  assert.deepEqual(original, S.observe(w, "a").plan, "Normalization must not mutate the observation's template.");
});
test("G26 uninstalled systems take canonical legal schedules and schedule errors name the nearest legal value", () => {
  const w = S.create(1573), observed = S.observe(w, "a").plan, previous = clone(observed);
  previous.ships[0].systems.laser.schedule = { period: 0.8, duty: 1, phase: 0 };
  const plan = clone(observed);
  plan.ships[0].systems.laser.schedule = { period: 1, duty: 1, phase: 0 };
  const bare = plan.ships.find(s => !s.modules.laser) || plan.ships[1];
  delete bare.modules.laser; delete bare.systems.laser;
  const context = { systemDefaults: require("../game-model.js").defaultOrders() };
  const draft = C.compose({ phase: "deployment", plan: previous }, { plan }, context).plan;
  assert.equal(draft.ships.find(s => s.id === bare.id).systems.laser.schedule.period, 2,
    "a drive-only hull does not inherit the previous draft's illegal 0.8 s laser period");
  assert.equal(draft.ships.find(s => s.id === bare.id).systems.laser.enabled, false);
  const bad = clone(observed); bad.ships[0].systems.laser.schedule = { period: 0.8, duty: 1, phase: 0 };
  assert.throws(() => S.validateDeployment(w, "a", bad), e => {
    const issue = e.issues.find(i => i.path.endsWith("laser.schedule.period"));
    return issue && issue.nearest === 1 && /nearest legal value is 1 s/.test(issue.message) && /not the fire-control cadence/.test(issue.message);
  });
});
test("fire-control table packs prioritized receiver-local targets inline and pages exact details", async t => {
  const o = observation(1), ship = o.own[0];
  o.time = 577;
  o.contacts = Array.from({ length: 64 }, (_, i) => ({ id: `target-${i}-` + "x".repeat(220),
    ownerId: ship.id, kind: i < 60 ? "bearing" : "track", layer: ship.layer,
    epoch: o.time - (i < 60 ? 2 : 1), deliveredAt: o.time, weaponEvidence: { designationEligible: i >= 60 } }));
  ship.fireControl = { targets: o.contacts.map(c => ({ contactId: c.id, evaluated: 10, eligible: c.kind === "track" ? 2 : 0,
    pulsesEmitted: 0, evidenceEpoch: c.epoch, withheld: { [c.kind === "bearing" ? "bearing-only" : "target-occluded"]: 8 },
    uncertaintyRadiusKm: 20,
    recoveryForecast: { publicWaypoints: "exact reference geometry ".repeat(1000) } })) };
  const view = P.commander(o), args = { kind: "ship", id: ship.id, facet: "fire-control" };
  const page = P.inspect(view, args), context = new ResultStore();
  assert.ok(page.data.targets.length > 20);
  assert.equal(page.data.targets[0][1], "track");
  assert.ok(page.data.targets.slice(0, 4).every(row => row[4] === true));
  assert.equal(page.data.omittedTargets, 64 - page.data.targets.length);
  assert.equal(page.data.totalTargets, 64);
  assert.ok(page.next?.snapshotId);
  const controller = new AbortController();
  const bridge = await serveTools({ inspect: { resultBytes: 16384,
    inputSchema: C.object({ kind: { type: "string" }, id: { type: "string" }, facet: { type: "string" } }),
    call: async input => P.inspect(view, input) } }, controller.signal, 3, context);
  t.after(() => bridge.close());
  const response = await fetch(bridge.config.url, { method: "POST", headers: {
    "Content-Type": "application/json", Authorization: bridge.config.headers.Authorization,
  }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "inspect", arguments: args } }) });
  const delivered = JSON.parse((await response.json()).result.content[0].text);
  assert.equal(delivered.compacted, undefined);
  assert.equal(delivered.data.targets.length, page.data.targets.length);
  assert.ok(Buffer.byteLength(JSON.stringify(delivered)) <= 16384);
  const rows = [...page.data.targets];
  let next = page.next;
  while (next) { const result = P.inspect(view, next); rows.push(...result.data.targets); next = result.next; }
  assert.equal(rows.length, 64); assert.equal(new Set(rows.map(row => row[0])).size, 64);
  const detail = P.inspect(view, { ...page.data.detail, cursor: page.data.targets[0].at(-1) });
  assert.equal(detail.data.targets[0].contactId, rows[0][0]);
  assert.equal(detail.data.targets[0].recoveryForecast.publicWaypoints, ship.fireControl.targets[60].recoveryForecast.publicWaypoints);
  assert.equal(P.inspect(view, { ...args, cursor: 64 }).data.targets.length, 0);
});
test("rollout explanations distinguish bilateral shortening from tactical and private-side interrupts", () => {
  const o = midgameBoardFixture();
  o.rollout = { requestedDuration: 60, agreedDuration: 20, actualDuration: 20, interrupted: false, shortenedByAgreement: true };
  const shortened = P.situation(P.commander(o)).notices.rollout;
  assert.match(shortened.meaning, /shorter sealed request/);
  assert.equal(shortened.shortenedByOpponentRequest, true);
  assert.equal(shortened.noOwnTriggeredInterrupt, true);
  assert.match(shortened.note, /opponent's shorter sealed request.*No own-side evidence/);
  o.rollout = { ...o.rollout, actualDuration: .5, interrupted: true,
    causes: [{ reason: "other-side-decision", message: "Other side reached a decision; its evidence remains private." }] };
  const result = P.situation(P.commander(o)).notices.rollout;
  assert.match(result.meaning, /not a transport failure/);
  assert.equal(result.causes[0].reason, "other-side-decision");
  assert.match(result.recovery, /do not resend accepted orders/);
  assert.equal(result.stoppedForOpponentDecision, true);
  assert.match(result.note, /opponent reached a decision point/);
  assert.equal(P.decisionTurnBrief(P.commander(o)).history.window.note, result.note);
  o.rollout = { requestedDuration: 60, agreedDuration: 60, actualDuration: 20, interrupted: true, ownInterrupts: [] };
  const unspecified = P.rolloutExplanation(P.commander(o));
  assert.equal(unspecified.noOwnTriggeredInterrupt, true);
  assert.equal(unspecified.shortenedByOpponentRequest, undefined, "do not invent the opponent's request");
  o.rollout = { ...o.rollout, stopReason: "opponent-shortened" };
  assert.equal(P.rolloutExplanation(P.commander(o)).shortenedByOpponentRequest, true);
  o.rollout.ownInterrupts = [{ reason: "own-material-damage" }];
  assert.equal(P.rolloutExplanation(P.commander(o)).noOwnTriggeredInterrupt, undefined);
  o.rollout = { requestedDuration: 60, agreedDuration: 59.99999999999994, actualDuration: 59.99999999999994,
    interrupted: false, shortenedByAgreement: true };
  const normal = P.rolloutExplanation(P.commander(o));
  assert.equal(normal.shortenedByAgreement, false);
  assert.match(normal.meaning, /completed normally/);
  o.decisionCadence = "fixed-planning";
  o.rollout = { requestedDuration: 3600, agreedDuration: 1800, actualDuration: 600, interrupted: false,
    causes: [{ reason: "new-contact" }] };
  const quietStop = P.situation(P.commander(o)).notices.rollout;
  assert.equal(quietStop.shortenedByAgreement, true); assert.equal(quietStop.continuationStopped, true);
  assert.equal(quietStop.noOwnTriggeredInterrupt, undefined);
  assert.match(quietStop.meaning, /full agreed horizon did not execute/);
  assert.equal(quietStop.causes[0].reason, "new-contact");
});
test("the own fixed-grid header distinguishes a snapped evidence wake from a short normal sync window", () => {
  const o = midgameBoardFixture();
  o.decisionCadence = "fixed-planning";
  o.time = 8820;
  o.commandLimits = { syncGridSeconds: 600, nextSyncAt: 9000, midWindowWakesRemaining: 2, maxMidWindowWakes: 3 };
  o.planningClock = { remainingSeconds: 300, incrementSeconds: 90, incrementApplied: 0 };
  o.rollout = { endTime: 8820, requestedDuration: 600, agreedDuration: 600, actualDuration: 420, interrupted: true,
    stopReason: "mid-window-wake", causes: [{ originalEventAt: 8803, at: 8820 }],
    deferred: [{ snappedFrom: 8794, deliveredAt: 8820 }] };
  const header = () => P.decisionTurnBrief(P.commander(o)).history.window;
  assert.deepEqual([header().wake, header().wakeAt, header().originalEventAt, header().nextIncrementAt,
    header().midWindowWakesRemaining, header().maxMidWindowWakes], ["mid-window-wake", 8820, 8794, 9000, 2, 3]);
  o.time = 9000;
  o.commandLimits.nextSyncAt = 9600;
  o.planningClock.incrementApplied = 90;
  o.rollout = { endTime: 9000, requestedDuration: 600, agreedDuration: 180, actualDuration: 180, interrupted: false, stopReason: "sync-grid" };
  assert.deepEqual([header().wake, header().actualDuration, header().interrupted, header().incrementApplied,
    header().nextIncrementAt], ["sync-grid", 180, false, 90, 9600]);
  assert.equal(header().noOwnTriggeredInterrupt, undefined);
});
test("commander board makes an outward-coasting remote reserve visible, pages every hull and never invents site occupancy", () => {
  const o = midgameBoardFixture(); o.bodies[0].name = "Morrow";
  const view = P.commander(o), before = JSON.stringify(o);
  const state = P.briefing(view).state, board = state.board;
  assert.equal(state.ships, undefined); assert.equal(state.regions, undefined);
  assert.equal(board.sites.length, 3);
  const reserve = board.hullGroups[0];
  assert.equal(reserve.id, "coasting:L2"); assert.equal(reserve.count, 12);
  assert.equal(reserve.outside, 12); assert.deepEqual(reserve.boundaryRatio, [10, 10]);
  assert.deepEqual(reserve.radialVelocityKmPerSecond, [240, 240]);
  assert.deepEqual(reserve.idleSeconds, [12340, 12340]); assert.deepEqual(reserve.flightProgramAgeSeconds, [12340, 12340]);
  assert.deepEqual(reserve.attention, ["outside-boundary", "coasting-away"]);
  assert.deepEqual(reserve.nearestGateway.distanceKm, [2500000, 2500000]);
  assert.equal(reserve.relicRoutes.length, 3);
  assert.match(reserve.ships[0].cue, /no task since t=0/);
  const members = []; let next = reserve.inspect;
  while (next) { const page = P.inspect(view, next); assert.equal(page.total, 12); members.push(...page.data); next = page.next; }
  assert.equal(new Set(members.map(h => h.shipId)).size, 12);
  assert.ok(members.every(h => P.inspect(view, h.inspect).data.id === h.shipId));
  const unobserved = board.sites.find(s => s.bodyId === "body-3");
  assert.equal(unobserved.occupancy, "unknown"); assert.match(unobserved.coverage.status, /no covering receiver/);
  const worked = board.sites.find(s => s.bodyId === "body-1");
  assert.equal(worked.name, "Morrow");
  assert.equal(worked.ownTasks[0].stage, "excavation");
  assert.equal(worked.enemyEvidenceCount, 0, "Old CV estimates and bearing-only evidence are not current site threats.");
  assert.equal(worked.historicalEvidence.stale, 1);
  const history = P.inspect(view, { kind: "contact", id: "received-enemy", facet: "full" }).data[0];
  assert.equal(o.time - history.provenance.observedAt, 440);
  assert.equal(o.time - history.deliveredAt, 340);
  assert.equal(board.sites.find(s => s.bodyId === "body-2").ownLosses[0].destroyed, true);
  assert.equal(board.combat.ownPulsesEmitted, 4); assert.equal(board.combat.shieldAbsorptionEvents, 8);
  assert.equal(board.combat.ownHpLost, 4); assert.deepEqual(board.combat.withheldReasons, ["own-active-shield"]);
  assert.equal(board.combat.enemyDamageOrDestruction, "unknown");
  assert.deepEqual(board.combat.ownDestroyedHulls, []);
  assert.doesNotMatch(JSON.stringify(state), /HIDDEN_OPPONENT/);
  assert.equal(board.combat.enemyHitReceipts, "unavailable-by-design");
  assert.match(board.combat.targetOutcome, /unavailable by design/);
  const combatRules = P.inspect(view, { kind: "rules", id: "combat" }).data;
  assert.match(JSON.stringify(combatRules), /Unavailable by design.*Track loss, stale support or a quiet contact is not a kill/);
  assert.equal(board.combat.contactHypotheses, undefined, "The hypothesis count appears once, outside the combat block.");
  assert.equal(state.counts.contactHypotheses, o.contacts.length); assert.match(state.counts.meaning, /not enemy ships/);
  assert.equal(state.contactPicture.receiverHypotheses, o.contacts.length);
  assert.match(state.contactPicture.meaning, /Not hull counts; no distinct-ship estimate exists/);
  assert.deepEqual(board.combat.hulls.map(h => [h.shipId, h.damage[0]]), [["a-1", 4]]);
  o.hiddenWorld = { ships: [{ id: "hidden-extra-ship" }], relicOccupancy: "enemy" };
  assert.deepEqual(P.briefing(P.commander(o)).state, state);
  delete o.hiddenWorld; assert.equal(JSON.stringify(o), before);
});
test("every planning brief flags idle outbound hulls without ordering them or warning on active capture/loaded exits", () => {
  const o = midgameBoardFixture(), before = JSON.stringify(o);
  const first = P.decisionSituation(P.commander(o)).notices.idleOutbound;
  assert.equal(first.count, 12);
  assert.equal(first.shipIds.length, 8);
  assert.equal(first.omitted, 4);
  assert.match(first.recovery, /Hold does not brake/);
  assert.equal(P.situation(P.commander(o)).notices.idleOutbound.count, 12);
  assert.deepEqual(P.decisionSituation(P.commander(o)).notices.idleOutbound, first);
  assert.equal(JSON.stringify(o), before, "A notice never issues an order.");
  const reserve = o.own[2];
  reserve.inventory.push({ id: "independent-capture", type: "capture", hp: 100, mission: { mode: "capture", bodyId: "body-1" } });
  assert.equal(P.decisionSituation(P.commander(o)).notices.idleOutbound.count, 11);
  delete reserve.inventory.at(-1).mission;
  reserve.cargoCount = 1;
  assert.equal(P.decisionSituation(P.commander(o)).notices.idleOutbound.count, 11);
  reserve.cargoCount = 0; reserve.vx = 240;
  assert.equal(P.decisionSituation(P.commander(o)).notices.idleOutbound.count, 11, "Inward coasts are not outbound.");
});
test("G29 idle hulls with no effective orders stay must-see with captain failure until a task or hold is accepted", () => {
  const o = midgameBoardFixture(), timedOut = o.own[5];
  Object.assign(timedOut, { vx: 240, officerRouting: { mode: "captain-default" } });
  timedOut.captain = { program: null, lastDecision: { time: 12300, status: "fallback", error: { code: "CAPTAIN_TIMEOUT" } },
    coalescedWake: { availableAt: 12360, failures: 1, failure: { code: "CAPTAIN_TIMEOUT", at: 12300 } } };
  const notice = P.decisionSituation(P.commander(o)).notices.noEffectiveOrders;
  assert.equal(notice.count, 12, "every alive idle hull, inbound or outbound");
  assert.equal(notice.shipIds[0], timedOut.id, "captain failures sort first");
  assert.deepEqual(notice.captainFailures, [{ shipId: timedOut.id, captain: "captain-default", code: "CAPTAIN_TIMEOUT", at: 12300, rewakeAt: 12360 }]);
  assert.match(notice.recovery, /hold action with a reserve purpose\. Hold does not brake/);
  assert.equal(P.decisionSituation(P.commander(o)).notices.idleOutbound.count, 11, "the inbound timed-out hull is not outbound but still listed");
  assert.equal(P.situation(P.commander(o)).notices.noEffectiveOrders.count, 12);
  const summary = P.situationSummary(P.decisionSituation(P.commander(o)));
  assert.deepEqual(summary.notices.noEffectiveOrders.captainFailures, notice.captainFailures);
  for (const ship of o.own) (ship.captain ||= {}).commanderHoldAt = 12340;
  const held = P.decisionSituation(P.commander(o)).notices;
  assert.equal(held.noEffectiveOrders.count, 0, "an accepted hold addresses the idle episode");
  assert.equal(held.noEffectiveOrders.heldIdle.count, 12);
  assert.equal(held.idleOutbound.count, 0); assert.equal(held.idleOutbound.held, 11);
  timedOut.captain.lastDecision.time = 12400;
  assert.deepEqual(P.decisionSituation(P.commander(o)).notices.noEffectiveOrders.shipIds, [timedOut.id],
    "a later captain failure re-raises the held hull");
  o.own[4].flight = { mode: "burn", heading: 0, power: 1, duration: 60, startedAt: 12345 }; o.time = 12500;
  assert.ok(P.decisionSituation(P.commander(o)).notices.noEffectiveOrders.shipIds.includes(o.own[4].id),
    "a new idle episode after the hold is listed again");
});
test("G29 a commander hold records its acknowledgement epoch without changing orders", () => {
  const w = S.create(1573, 12);
  for (const side of ["a", "b"]) S.deploy(w, side, S.initialPlan(side, w.entryBearings[side], w.arrival));
  const own = w.ships.filter(s => s.side === "a"), flights = JSON.stringify(own.map(s => s.flight));
  S.applyCommands(w, "a", { hold: [own[0].id], continue: own.slice(1).map(s => s.id) });
  assert.equal(own[0].captain.commanderHoldAt, w.time);
  assert.equal(own[1].captain.commanderHoldAt, undefined);
  assert.equal(JSON.stringify(own.map(s => s.flight)), flights);
});
test("SA arc union: wraparound gaps, full circle and per-module/per-hull redundancy", () => {
  const full = P.arcCoverage([{ heading: 1, width: 2 * Math.PI, moduleId: "s1", shipId: "a" }]);
  assert.deepEqual(full, { uncoveredFraction: 0, gaps: [], minModules: 1, minHulls: 1 });
  const wrapped = P.arcCoverage([{ heading: Math.PI, width: Math.PI / 2, moduleId: "s1", shipId: "a" }]);
  assert.ok(Math.abs(wrapped.uncoveredFraction - .75) < 1e-9);
  assert.deepEqual(wrapped.gaps, [[-2.36, 2.36]], "one gap, ccw from -3π/4 through 0 to 3π/4");
  const forward = P.arcCoverage([{ heading: 0, width: Math.PI / 2, moduleId: "s1", shipId: "a" }]);
  assert.deepEqual(forward.gaps, [[.79, -.79]], "an arc straddling bearing 0 leaves one gap");
  assert.equal(forward.minModules, 0);
  const halves = [{ heading: 0, width: Math.PI, moduleId: "a:s", shipId: "a" }, { heading: Math.PI, width: Math.PI, moduleId: "b:s", shipId: "b" }];
  assert.deepEqual(P.arcCoverage(halves), { uncoveredFraction: 0, gaps: [], minModules: 1, minHulls: 1 }, "two half-arcs close the circle");
  const plusB = P.arcCoverage([...halves, { heading: 0, width: 2 * Math.PI, moduleId: "b:s2", shipId: "b" }]);
  assert.equal(plusB.minModules, 2); assert.equal(plusB.minHulls, 1, "b's half sees only hull b twice");
  assert.equal(P.arcCoverage([...halves, { width: 2 * Math.PI, moduleId: "b:s2", shipId: "b" },
    { width: 2 * Math.PI, moduleId: "a:s2", shipId: "a" }]).minHulls, 2);
  assert.equal(P.arcCoverage([]).uncoveredFraction, 1);
});
function coverageFixture() {
  const o = observation(3);
  o.own.forEach((ship, i) => Object.assign(ship, { layer: 0, x: 10000 + i * 1000, y: 0, flight: { mode: "station", bodyId: "body-1", startedAt: 100 },
    systems: { sensor: { mode: "fixed", active: false, heading: 0, width: Math.PI / 2 } } }));
  o.own.forEach(ship => ship.inventory.push({ id: `${ship.id}:sensor-1`, type: "sensor", hp: 10 }));
  return o;
}
const coverageGap = view => (b => [b.mustSee, ...(b.alsoMustSee || [])])(P.decisionSituation(view).decisionBrief)
  .find(w => w?.code === "SENSOR_COVERAGE_GAP");
test("planning process flags missing intent and idle layer-2 purpose, clears on authored plans and keeps later reminders terse", () => {
  const o = coverageFixture(), Orders = require("../captain-orders.js");
  o.own.forEach(ship => { ship.layer = 2; ship.flight = { mode: "coast" }; ship.systems.sensor.mode = "off"; });
  const warnings = result => [result.decisionBrief.mustSee, ...(result.decisionBrief.alsoMustSee || [])].filter(Boolean);
  const initial = P.decisionBriefing(P.commander(o), { initialDecision: true });
  assert.ok(warnings(initial).some(w => w.code === "CAPTAIN_BRIEFING_MISSING" && w.count === 3));
  assert.ok(warnings(initial).some(w => w.code === "LAYER2_PURPOSE_REVIEW" && w.count === 3));
  const later = P.decisionBriefing(P.commander(o), { initialDecision: false });
  for (const code of ["CAPTAIN_BRIEFING_MISSING", "LAYER2_PURPOSE_REVIEW", "SENSOR_COVERAGE_GAP"]) {
    const warning = warnings(later).find(w => w.code === code);
    assert.ok(warning, code); assert.equal(warning.blocking, false);
    assert.equal(warning.message, undefined); assert.equal(warning.recovery, undefined);
  }
  for (const ship of o.own) ship.captain = { program: Orders.compile({ briefing: "Hold as relay; watch all arcs, commit when the route opens." }, ship),
    commanderHold: { since: o.time, at: o.time, purpose: "Relay; deploy on corridor qualification", statedAt: o.time, reviewAt: o.time + 600 } };
  assert.equal(warnings(P.decisionSituation(P.commander(o))).some(w => ["CAPTAIN_BRIEFING_MISSING", "LAYER2_PURPOSE_REVIEW"].includes(w.code)), false);
  o.time += 600;
  assert.ok(warnings(P.decisionSituation(P.commander(o))).some(w => w.code === "LAYER2_PURPOSE_REVIEW"));
  const dead = o.own[0]; dead.alive = false;
  assert.equal(P.captainBriefings(P.commander(o)).total, 2);
});
test("deployment reports unspent budget without claiming unknown spending or changing exact-budget policy", () => {
  const o = { phase: "deployment", rules: { budget: 25 }, costs: { drive: 3 },
    plan: { ships: [{ modules: { drive: 2 } }] } };
  assert.equal(P.assemblyBudget(P.commander(o)).mustSee.code, "DEPLOYMENT_BUDGET_UNSPENT");
  assert.equal(P.assemblyBudget(P.commander(o)).mustSee.blocking, false);
  o.rules.deploymentBudgetPolicy = "exact-v1";
  assert.equal(P.assemblyBudget(P.commander(o)).mustSee.blocking, true);
  o.rules.budget = 6;
  assert.equal(P.assemblyBudget(P.commander(o)).mustSee, undefined);
  delete o.costs;
  assert.equal(P.assemblyBudget(P.commander(o)).mustSee, undefined);
});
test("SA own-group coverage honours off/duty-0 sensors, warns on gaps and clears when the union closes", () => {
  const o = coverageFixture(), [a, b, c] = o.own;
  let row = P.sensorCoverage(P.commander(o)).rows[0];
  assert.deepEqual(row.shipIds, ["a-1", "a-2", "a-3"]); assert.equal(row.significant, true);
  assert.equal(row.uncoveredFraction, .75); assert.equal(row.sensors, 3); assert.equal(row.minModules, 0);
  const warning = coverageGap(P.commander(o));
  assert.equal(warning.blocking, false);
  assert.equal(warning.message, "coverage gap: 3 hulls a-1..a-3 (L0), 75% of bearings uncovered [0.79..-0.79 rad ccw].");
  assert.match(warning.recovery, /draft_edit\(\{snapshotId,shipId:"a-1",patch:\{systems:\{sensor:\{mode:'fixed',width:6\.2832,active:false\}\}\}\}\)/);
  b.systems.sensor = { mode: "fixed", active: false, heading: Math.PI, width: Math.PI };
  c.systems.sensor = { mode: "fixed", active: false, heading: Math.PI / 2, width: 2 };
  assert.ok(P.sensorCoverage(P.commander(o)).rows[0].uncoveredFraction > 0, "the -π/4..-π/2 sector stays open");
  c.systems.sensor = { mode: "fixed", active: false, heading: 0, width: Math.PI };
  row = P.sensorCoverage(P.commander(o)).rows[0];
  assert.equal(row.uncoveredFraction, 0); assert.equal(row.minHulls, 1);
  assert.equal(coverageGap(P.commander(o)), undefined, "two half-arcs on different hulls close the gap");
  b.systems.sensor.mode = "off";
  assert.equal(P.sensorCoverage(P.commander(o)).rows[0].uncoveredFraction, .5);
  b.systems.sensor = { mode: "fixed", active: false, heading: Math.PI, width: Math.PI, schedule: { period: 2, duty: 0, phase: 0 } };
  assert.equal(P.sensorCoverage(P.commander(o)).rows[0].uncoveredFraction, .5, "duty 0 covers nothing");
  assert.ok(coverageGap(P.commander(o)));
  a.systems.sensor = { mode: "fixed", active: false, heading: 0, width: 2 * Math.PI };
  assert.equal(coverageGap(P.commander(o)), undefined, "one passive 360° watch covers the whole group");
  const facet = P.inspect(P.commander(o), { kind: "ship", id: "a-2", facet: "sensing" }).data.coverage;
  assert.deepEqual(facet.rows.map(r => [r.shipIds, r.minModules, r.minHulls]), [[["a-1", "a-2", "a-3"], 1, 1]]);
});
test("sensing separates automatic focus from authored width and reports the controlling field", () => {
  const o = coverageFixture(), [ship] = o.own;
  o.own = [ship];
  ship.systems.sensor = { mode: "auto", active: false, heading: 0, width: 2 * Math.PI, focusWidth: .12 };
  ship.systemOwners = { sensor: { focusWidth: { kind: "captain", id: "watch" } } };
  o.contacts = [{ kind: "track", id: "fix", ownerId: ship.id, layer: 0, x: 13000, y: 2000,
    vx: 0, vy: 0, deliveredAt: o.time, epoch: o.time }];
  const view = P.commander(o), [row] = P.sensorControls(view, ship);
  assert.equal(row.widthRad, .12);
  assert.equal(row.configuredWidthRad, 2 * Math.PI);
  assert.equal(row.widthWriter, "captain:watch");
  assert.equal(row.autoFocused, true);
  assert.deepEqual(P.sensorCoverageWarning(view).autoFocus, row);
  assert.deepEqual(P.inspect(view, { kind: "ship", id: ship.id, facet: "sensing" }).data.rows[0].control, row);
  Object.assign(ship.systems.sensor, { mode: "track", targetId: "fix", pinExpiresAt: o.time + 10 });
  assert.equal(P.sensorControls(view, ship)[0].pinExpiresAt, o.time + 10);
  o.time += 200;
  const [expired] = P.sensorControls(P.commander(o), ship);
  assert.equal(expired.pinExpiresAt, undefined);
  assert.equal(expired.widthRad, 2 * Math.PI);
  assert.equal(expired.autoFocused, false);
  ship.systems.sensor.mode = "fixed";
  ship.systemOwners.sensor.heading = { kind: "captain-response", id: "sector" };
  assert.equal(P.sensorControls(P.commander(o), ship)[0].pointingWriter, "captain-response:sector");
});
test("SA coverage judges the group union, not a deliberately sensorless member, and ignores insignificant hulls", () => {
  const o = coverageFixture(), [a, b, c] = o.own;
  a.systems.sensor.width = 2 * Math.PI;
  for (const ship of [b, c]) { ship.inventory = ship.inventory.filter(m => m.type !== "sensor"); delete ship.systems; }
  assert.equal(coverageGap(P.commander(o)), undefined, "sensorless members are covered by a-1's watch");
  const lone = observation(1).own[0];
  Object.assign(lone, { id: "a-9", layer: 0, x: 900000, y: 0, flight: { mode: "coast" },
    inventory: [{ id: "a-9:drive-1", type: "drive", hp: 10 }, { id: "a-9:sensor-1", type: "sensor", hp: 10 }],
    systems: { sensor: { mode: "fixed", active: false, heading: 0, width: 1 } } });
  o.own.push(lone);
  const rows = P.sensorCoverage(P.commander(o)).rows;
  assert.equal(rows.find(r => r.shipIds[0] === "a-9").significant, false, "a lone drive/sensor scout is not significant");
  assert.equal(coverageGap(P.commander(o)), undefined);
  lone.inventory.push({ id: "a-9:laser-1", type: "laser", hp: 10 });
  assert.match(coverageGap(P.commander(o)).message, /^coverage gap: hull a-9 \(L0\), 84% of bearings uncovered/);
});
test("SA keeps planned gaps inspectable when all group apertures point at a target", () => {
  const o = coverageFixture(), [a, b, c] = o.own;
  const body = o.bodies.find(b => b.id === a.flight.bodyId);
  Object.assign(body, { x: 30000, y: 0 });
  for (const ship of [a, b]) Object.assign(ship.systems.sensor, { mode: "track", targetId: body.id });
  const view = P.commander(o);
  assert.equal(coverageGap(view), undefined);
  const [row] = P.inspect(view, { kind: "ship", id: a.id, facet: "sensing" }).data.coverage.rows;
  assert.equal(row.deliberatelyPointed, true);
  assert.equal(row.uncoveredFraction, .75);
  c.systems.sensor.heading = Math.PI;
  assert.ok(coverageGap(P.commander(o)), "an unrelated fixed sector does not suppress uncovered bearings");
  c.systems.sensor = { mode: "track", targetId: "missing", active: true, width: 1 };
  assert.ok(coverageGap(P.commander(o)), "a lost cue does not count as deliberate coverage");
  o.own = Array.from({ length: 5 }, (_, i) => ({ ...a, id: `scout-${i}`, x: a.x - i * 50000,
    inventory: [...a.inventory, { id: `laser-${i}`, type: "laser", hp: 10 }] }));
  const unfocused = o.own.at(-1);
  unfocused.systems = { ...a.systems, sensor: { mode: "auto", active: false, width: Math.PI } };
  assert.deepEqual(coverageGap(P.commander(o)).shipIds, [unfocused.id],
    "four narrow tasked groups cannot crowd an untasked gap out of the warning");
  unfocused.systems.sensor = { ...a.systems.sensor, width: Math.PI };
  const dispersedView = P.commander(o);
  assert.ok(!P.sensorCoverage(dispersedView).rows.some(row => row.shipIds.includes(unfocused.id)));
  assert.equal(P.inspect(dispersedView, { kind: "ship", id: unfocused.id, facet: "sensing" }).data.coverage.rows[0].deliberatelyPointed, true);
});
test("G29 hold purposes: engine records purpose/review points; bare holds stay valid and purposeless", () => {
  const w = S.create(1573, 12);
  for (const side of ["a", "b"]) S.deploy(w, side, S.initialPlan(side, w.entryBearings[side], w.arrival));
  const own = w.ships.filter(s => s.side === "a"), flights = JSON.stringify(own.map(s => s.flight));
  assert.throws(() => S.applyCommands(w, "a", { hold: [{ shipIds: [own[0].id], purpose: "relay", untilTurn: w.turn }],
    continue: own.slice(1).map(s => s.id) }), error => error.issues?.some(i => i.code === "HOLD_PURPOSE" && /untilTurn/.test(i.path)));
  S.applyCommands(w, "a", { hold: [{ shipIds: [own[0].id, own[1].id], purpose: " layer-2 relay picket ", reviewAfterSeconds: 7200 },
    { shipIds: [own[2].id], purpose: "reaction force", untilTurn: w.turn + 4 }, own[3].id], continue: own.slice(4).map(s => s.id) });
  assert.deepEqual(own[0].captain.commanderHold, { since: w.time, sinceTurn: w.turn, at: w.time, turn: w.turn, boundaries: 1,
    purpose: "layer-2 relay picket", statedAt: w.time, reviewAt: w.time + 7200, reviewTurn: null });
  assert.equal(own[1].captain.commanderHold.purpose, "layer-2 relay picket");
  assert.deepEqual([own[2].captain.commanderHold.reviewAt, own[2].captain.commanderHold.reviewTurn], [null, w.turn + 4]);
  assert.equal(own[3].captain.commanderHold.purpose, null, "a bare hold records no purpose");
  assert.equal(own[3].captain.commanderHoldAt, w.time);
  assert.equal(JSON.stringify(own.map(s => s.flight)), flights, "holding never changes orders");
  const composed = C.compose({ phase: "orders", turn: w.turn, command: { groups: [] } },
    { hold: [{ shipIds: ["a-1"], purpose: "picket", reviewAfterSeconds: 600 }, "a-2"] }, { own: [] });
  assert.deepEqual([composed.command.hold, composed.command.holdPurposes], [["a-1", "a-2"], [{ shipIds: ["a-1"], purpose: "picket", reviewAfterSeconds: 600 }]]);
});
function reserveFixture() {
  const o = midgameBoardFixture();
  o.source = undefined;
  for (const ship of o.own.slice(2)) (ship.captain ||= {}).commanderHold = { since: 12000, sinceTurn: 20, at: 12300, turn: 21, boundaries: 2,
    purpose: null, statedAt: null, reviewAt: null, reviewTurn: null };
  return o;
}
const reserveWarning = o => (b => [b.mustSee, ...(b.alsoMustSee || [])])(P.decisionSituation(P.commander(o)).decisionBrief)
  .find(w => w?.code === "RESERVE_REVIEW");
test("G29 reserve review re-raises purposeless holds after 3 boundaries or 3600 s, and stated purposes at their review point", () => {
  const o = reserveFixture();
  assert.equal(reserveWarning(o), undefined, "1 turn / 340 s held: not yet due");
  assert.equal(P.decisionSituation(P.commander(o)).notices.noEffectiveOrders.count, 0, "bare hold still acknowledges the idle episode");
  o.turn = 23;
  const due = reserveWarning(o);
  assert.equal(due.blocking, false);
  assert.equal(due.message, "reserve review: 12 hulls held 3 turns (a-3..a-14), no stated purpose.");
  assert.match(due.recovery, /hulls:\["a-3","a-4","a-5"\].*action:'hold',purpose:'\.\.\.',reviewAfterSeconds:3600/);
  o.turn = 21; o.time = 15600;
  assert.match(reserveWarning(o).message, /held 1 turns/, "3600 simulated seconds alone also re-raises");
  for (const ship of o.own.slice(2)) Object.assign(ship.captain.commanderHold, { purpose: "layer-2 relay chain", statedAt: 15500, reviewAt: 19100 });
  assert.equal(reserveWarning(o), undefined, "a stated purpose with a future review point is not nagged");
  const held = P.decisionSituation(P.commander(o)).notices.noEffectiveOrders.heldIdle;
  assert.deepEqual(held.purposes[0], { shipId: "a-3", purpose: "layer-2 relay chain", reviewAt: 19100, reviewTurn: null, due: false });
  o.time = 19200;
  assert.match(reserveWarning(o).message, /^reserve review: a-3\.\.a-14 past review point, purpose "layer-2 relay chain"\.$/);
  for (const ship of o.own.slice(2)) Object.assign(ship.captain.commanderHold, { reviewAt: null, reviewTurn: 30 });
  assert.equal(reserveWarning(o), undefined); o.turn = 30;
  assert.ok(reserveWarning(o), "untilTurn re-raises at that turn");
});
test("G29 stale task: support task at a resolved site or escorting a lost hull is coalesced into the reserve review line", () => {
  const o = observation(4), [, guard, escort, other] = o.own;
  o.time = 9200; o.publicRelicSites = [{ bodyId: "body-2", initialEpoch: 0 }, { bodyId: "body-3", initialEpoch: 0 }];
  Object.assign(guard, { flight: { mode: "station", bodyId: "body-2", startedAt: 5800 }, inventory: [{ id: "g:laser", type: "laser", hp: 10 }] });
  Object.assign(escort, { flight: { mode: "station", shipId: "a-1", startedAt: 5800 } });
  Object.assign(other, { flight: { mode: "station", bodyId: "body-3", startedAt: 5800 } });
  assert.equal(P.staleTasks(P.commander(o)).length, 0, "no delivered resolution yet");
  assert.equal(reserveWarning(o), undefined);
  o.relic.operations = [{ bodyId: "body-2", receivedAt: 9000, alternativeBodyIds: [] }];
  o.relic.mobile = { bearings: [{ receivedAt: 9122 }, { receivedAt: 9150 }], lastReceivedAt: 9150 };
  o.relic.localSites = { "body-3": { confirmedAt: 8000 } };
  o.own[0].alive = false; o.own[0].inventory.forEach(m => { m.hp = 0; });
  const stale = P.staleTasks(P.commander(o));
  assert.deepEqual(stale.map(s => [s.shipId, s.target, s.basis]), [["a-2", "body-2", "inferred"], ["a-3", "a-1", "own"], ["a-4", "body-3", "own"]]);
  const line = reserveWarning(o);
  assert.match(line.message, /^stale task: a-2 station body-2 \(inferred: opposing extraction then mobile cargo evidence \(not authenticated\)\); a-3 station a-1 \(escorted own hull lost\); a-4 station body-3 \(own search found no relic\)\.$/);
  assert.deepEqual(line.shipIds, ["a-2", "a-3", "a-4"]);
  o.relic.mobile.bearings.unshift({ receivedAt: 8000 });
  assert.equal(P.siteObjectiveGone(P.commander(o), "body-2"), null, "mobile evidence already present before the operation proves nothing");
  o.relic.mobile.bearings.shift();
  guard.captain = { commanderHold: { since: 9150, sinceTurn: null, at: 9150, turn: 2, purpose: "picket for body-1", statedAt: 9150, reviewAt: 12750, reviewTurn: null } };
  assert.ok(!P.staleTasks(P.commander(o)).some(s => s.shipId === "a-2"), "a purposeful hold after the resolution suppresses the cue");
});
test("board combat summary lists per-hull own pulses, withheld reasons, fired targets and damage without enemy outcomes", () => {
  const o = midgameBoardFixture(), [shooter, blocked] = o.own;
  o.turnReport.ships = {
    [shooter.id]: { counts: { "combat-fire": 4, "combat-shield": 2 }, fireControl: { startTime: 12000, endTime: 12340, targets: [
      { contactId: "received-enemy", pulsesEmitted: 4, evaluated: 9, eligible: 4, lastFireAt: 12300, withheld: { "pulse-reach": 5 } }] } },
    [blocked.id]: { counts: {}, fireControl: { startTime: 12000, endTime: 12340, targets: [
      { contactId: "received-enemy", pulsesEmitted: 0, evaluated: 6, eligible: 0, withheld: { "friendly-beam-obstruction": 6 } }] } } };
  const combat = P.briefing(P.commander(o)).state.board.combat;
  const fired = combat.hulls.find(h => h.shipId === shooter.id), obstructed = combat.hulls.find(h => h.shipId === blocked.id);
  assert.equal(combat.hulls[0].shipId, shooter.id);
  assert.equal(fired.pulses, 4); assert.equal(fired.targetsEligible, true); assert.equal(fired.windowRejection, "pulse-reach");
  assert.deepEqual(fired.fired, [["received-enemy", 4]]);
  assert.deepEqual(fired.damage, [4, 0, 2, 0]);
  assert.equal(obstructed.pulses, 0); assert.equal(obstructed.targetsEligible, false);
  assert.equal(obstructed.windowRejection, "friendly-beam-obstruction");
  assert.match(obstructed.recovery, /FRIENDLY_BEAM_OBSTRUCTION/);
  assert.deepEqual(combat.hullDetails, { kind: "ship", facet: "fire-control" });
  assert.equal(combat.enemyDamageOrDestruction, "unknown");
});
test("fire-control rejection noise collapses into actionable-first top reasons while exact counts stay behind paging", () => {
  const o = midgameBoardFixture(), [shooter, other] = o.own;
  const stale = Array.from({ length: 40 }, (_, i) => ({ contactId: `old-${i}`, pulsesEmitted: 0, evaluated: 50, eligible: 0,
    at: i === 7 ? 12330 : 12300, evidenceAge: 40 + i, withheld: { "stale-track": 30, "ranged-track-required": 15, "max-evidence-age": 5 } }));
  o.turnReport.ships = {
    [shooter.id]: { counts: {}, fireControl: { startTime: 12000, endTime: 12340, targets: [...stale,
      { contactId: "near", pulsesEmitted: 0, evaluated: 30, eligible: 0, withheld: { "pulse-reach": 20, "pointing-arc": 6, cadence: 3, "hit-probability-floor": 1 } }] } },
    [other.id]: { counts: {}, fireControl: { startTime: 12000, endTime: 12340, targets: [
      { contactId: "near", pulsesEmitted: 0, evaluated: 9, eligible: 0, withheld: { "own-active-shield": 9 } }] } } };
  const view = P.commander(o), state = P.briefing(view).state, combat = state.board.combat;
  // Thousands of per-evaluation rejections read as one dominant family per hull; counts stay behind paging.
  assert.equal(combat.fireStatus.firing, 0);
  assert.deepEqual(combat.fireStatus.noEligibleTarget, [shooter.id, other.id].sort());
  // G26: an own shield blocking a qualifying solution leads, even though bearing/stale noise outnumbers it.
  assert.equal(combat.fireStatus.windowRejection, "own-active-shield");
  assert.match(combat.fireStatus.recovery, /sync-open with syncSystem:'laser'/, "withheld fire names the actual blocker's fix");
  assert.equal(combat.hulls.find(h => h.shipId === other.id).windowRejection, "own-active-shield");
  const hull = combat.hulls.find(h => h.shipId === shooter.id);
  // Reach (20) leads 2000 stale/bearing evaluations: an actionable family outranks evidence noise.
  assert.deepEqual(hull, { shipId: shooter.id, pulses: 0, targetsEligible: false, windowRejection: "pulse-reach",
    otherBlockReasons: 4, fired: [], damage: [4, 0, 0, 0],
    recovery: "Targets were beyond pulse reach; close range or retarget a nearer delivered track." });
  assert.ok(!/\b(?:2000|2039)\b/.test(JSON.stringify([combat.hulls, combat.fireStatus])), "no raw rejected-aim counts per hull");
  for (const raw of ["rejectedByReason", "rejectedAimEvaluations", "ownShieldRejectedEvaluations", "omittedAimEvaluations"])
    assert.equal(combat[raw], undefined, raw);
  assert.equal(combat.hulls.find(h => h.shipId === other.id).ownShieldBlocking, true);
  const standalone = P.situationBoard(view).combat.enemyEvidenceGroups;
  assert.equal(standalone.receiverHypotheses, o.contacts.length); assert.equal(standalone.distinctHullEstimate, "unavailable");
  assert.match(standalone.meaning, /not hulls/);
  const ship = view.own.find(s => s.id === shooter.id), compact = P.fireControl(view, ship);
  assert.equal(compact.blockers, undefined);
  assert.deepEqual(compact.rejections.top.map(r => [r.reason, r.count]), [["pulse-reach", 20], ["pointing-arc", 6], ["insufficient-track-evidence", 2000]],
    "Actionable reasons rank above evidence insufficiency; counts stay exact.");
  const evidence = compact.rejections.top[2];
  assert.deepEqual(evidence.parts, { "stale-track": 1200, "ranged-track-required": 600, "max-evidence-age": 200 });
  assert.equal(evidence.targets, 40);
  assert.equal(evidence.latest.contactId, "old-7");
  assert.match(evidence.hint, /fresh ranged track/);
  const page = P.inspect(view, { kind: "ship", id: shooter.id, facet: "fire-control" });
  assert.equal(page.data.blockers["stale-track"], 1200, "Exact per-reason counts remain behind paging.");
  assert.equal(page.data.blockers.cadence, 3);
  assert.equal(page.data.rejections.total, 2030);
});
test("board lists every public site with its own tasking status, so an untasked objective is obvious", () => {
  const o = midgameBoardFixture();
  o.own[2].flight = { mode: "capture", bodyId: "body-3", startedAt: 12000 };
  o.own[3].flight = { mode: "capture", bodyId: "body-3", startedAt: 12000 };
  const board = P.briefing(P.commander(o)).state.board;
  const tasking = Object.fromEntries(board.sites.map(s => [s.bodyId, s.ownTasking]));
  assert.deepEqual(tasking["body-1"], { status: "excavating", hulls: 1,
    progress: { excavation: [3000, 3600], coupling: [0, 300] } });
  assert.deepEqual(tasking["body-2"], { status: "none" }, "A destroyed former carrier no longer tasks its site.");
  assert.equal(tasking["body-3"].status, "en-route"); assert.equal(tasking["body-3"].hulls, 2);
  assert.equal(tasking["body-3"].notInCaptureGeometry, 2);
  o.own[2].flight = o.own[3].flight = { mode: "coast", startedAt: 0 };
  o.own[4].flight = { mode: "orbit", bodyId: "body-3", startedAt: 12000 };
  const support = P.briefing(P.commander(o)).state.board.sites.find(s => s.bodyId === "body-3").ownTasking;
  assert.deepEqual(support, { status: "support-only", hulls: 1 });
});
test("board preserves module-bound own cargo, delivered contest, and explicit large-fleet byte/omission bounds", () => {
  const o = midgameBoardFixture(75), ship = o.own[0];
  ship.extraction.status = "contested"; ship.inventory[1].cargo = true;
  o.relic.ownCargo = [{ moduleId: ship.inventory[1].id, carrierId: "wrong-alias" }];
  o.relic.securedSites = { "body-1": { moduleId: ship.inventory[1].id, acquiredAt: 12000 } };
  const state = P.briefing(P.commander(o)).state;
  const site = state.board.sites[0];
  assert.equal(site.ownTasks[0].stage, "contested");
  assert.equal(site.ownCargo[0].shipId, ship.id, "Physical module ownership overrides a stale carrier alias.");
  assert.ok(Buffer.byteLength(JSON.stringify(state)) <= 12000);
  const group = state.board.hullGroups[0];
  assert.equal(group.count, group.ships.length + group.omitted);
  const published = new ResultStore().publish(state, 16384);
  assert.ok(Buffer.byteLength(JSON.stringify(published)) <= 16384);
});
test("board shows one prioritized handoff row per hull and labels a retained crossing as a forecast", () => {
  const o = midgameBoardFixture(), carrier = o.own[0], relief = o.own.at(-1), bodyId = "body-1";
  for (const ship of o.own.slice(2, 8)) ship.flight = { mode: "orbit", bodyId };
  carrier.flight = { mode: "escape", heading: 0 };
  carrier.inventory[1].cargo = true;
  o.relic.ownCargo = [{ moduleId: carrier.inventory[1].id, bodyId, carrierId: relief.id }];
  carrier.captain = { program: { responses: [{ id: "escape-on-pickup", when: "cargo-acquired", pickupEscape: { allowFlightChange: true } }] } };
  relief.flight = { mode: "sequence", legs: [{ mode: "orbit", bodyId, timeout: 900 }, { mode: "escape", heading: 0 }] };
  relief.flightProgress = { index: 0, status: "running" };
  relief.captain = { program: { responses: [{ id: "relief-departure", when: "cargo-acquired", orders: { flight: { mode: "escape", heading: 0 } } }] } };
  relief.inventory[1].captureState = { flight: { mode: "capture", bodyId },
    extraction: { bodyId, active: true, status: "working", excavation: 3600, coupling: 150 } };
  const view = P.commander(o), snapshotId = P.snapshot(view), draftHash = "draft", crossing = o.time + 100;
  const guidedManeuvers = P.savedManeuvers(view, { paths: [
    { id: carrier.id, extraction: { time: crossing } }, { id: relief.id, extraction: { time: crossing + 250 } },
  ] }, {}, { draftHash });
  const context = { draft: { hash: draftHash }, guidedManeuvers,
    savedPreview: { snapshotId, draftHash, scope: "draft-command", shipIds: [carrier.id, relief.id] } };
  const read = ctx => P.briefing(view, ctx).state.board.sites.find(row => row.bodyId === bodyId);
  const site = read(context);
  assert.equal(site.ownTasks.length, 4);
  assert.equal(site.omitted.tasks, 3);
  assert.equal(site.ownTasking.status, "coupling");
  assert.equal(site.ownTasking.hulls, 7);
  assert.deepEqual(site.ownTasks[0], { shipId: relief.id, mission: "orbit", stage: "coupling", moduleId: relief.inventory[1].id,
    excavation: 3600, coupling: 150, departureWatch: "relief-departure", escapeStatus: "queued",
    escapeCrossingAt: crossing + 250, escapeCrossingBasis: "conditional draft forecast" });
  assert.deepEqual(site.ownCargo, [{ shipId: carrier.id, moduleId: carrier.inventory[1].id, departureWatch: "escape-on-pickup",
    escapeStatus: "escaping", escapeCrossingAt: crossing, escapeCrossingBasis: "conditional draft forecast" }]);
  const stale = read({ ...context, draft: { hash: "edited" } });
  assert.equal(stale.ownCargo[0].escapeCrossingAt, null);
  assert.equal(stale.ownTasks[0].escapeCrossingAt, null);
  assert.equal(read({ ...context, savedPreview: { ...context.savedPreview, scope: "propulsion-loss-counterfactual" } })
    .ownCargo[0].escapeCrossingAt, null);
  assert.equal(P.inspect(view, { kind: "board", id: bodyId, facet: "full" }, context).data.ownTasks.filter(r => r.shipId === relief.id).length, 1);
});
test("planning memory preserves idle and nominal coverage epochs, coalesces repeated navigation cues and re-arms on change", () => {
  const o = midgameBoardFixture(), view = P.commander(o);
  o.own[2].inventory.push({ id: "reserve-sensor", type: "sensor", hp: 10, mission: { mode: "auto" } });
  const first = P.updatePlanningMemory(P.semanticSnapshot(view), null);
  const next = clone(o); next.time += 600; next.turn++;
  Object.assign(next.own[0], { layer: 2, x: -2500000 });
  const v2 = P.commander(next), current = P.updatePlanningMemory(P.semanticSnapshot(v2), first);
  const board = P.briefing(v2, { current, baseline: first }).state.board;
  assert.match(board.sites[0].coverage.status, /no nominal receiver coverage since t=12340/);
  assert.equal(board.attention[0].change, "changed");
  next.time += 600; next.turn++;
  const v3 = P.commander(next), third = P.updatePlanningMemory(P.semanticSnapshot(v3), current);
  assert.equal(P.briefing(v3, { current: third, baseline: current }).state.board.attention[0].change, "unchanged");
  assert.equal(third.ships[2].state.coastingSince, 0);
  assert.deepEqual(P.updatePlanningMemory(P.semanticSnapshot(v3), third), third, "Duplicate publication cannot move the remembered clocks.");
  next.time += 600; next.turn++;
  next.own[2].inventory.at(-1).mission = { mode: "off" };
  const fourth = P.updatePlanningMemory(P.semanticSnapshot(P.commander(next)), third);
  assert.equal(fourth.ships[2].state.orderChangedAt, next.time, "Module task edits change the observed order clock.");
  assert.equal(fourth.ships[2].state.coastingSince, 0, "System-only edits preserve the idle clock.");
  next.time += 600; next.turn++;
  next.own[2].inventory.at(-1).hp = 5;
  next.own[2].inventory.reverse();
  const fifth = P.updatePlanningMemory(P.semanticSnapshot(P.commander(next)), fourth);
  assert.equal(fifth.ships[2].state.orderChangedAt, fourth.epoch, "Damage and inventory ordering are not order edits.");
});
test("whole-decision review warns before flight replacement and own-shield/target-withheld laser settings, without issuing changes", () => {
  const o = midgameBoardFixture(), ship = o.own[0];
  ship.inventory.push({ id: "laser", type: "laser", hp: 10 }, { id: "shield", type: "shield", hp: 10 });
  ship.systems = { laser: { enabled: true, mode: "auto" }, shield: { enabled: true } };
  const before = JSON.stringify(o);
  const issue = { shipId: ship.id, legIndex: 1, code: "PREDICTED_GOAL_TIMEOUT" };
  const review = P.decisionReview(P.commander(o), { groups: [{ shipIds: [ship.id], flight: { mode: "coast" } }] }, [issue]);
  assert.equal(review.commitOccurred, false);
  assert.deepEqual(review.ships[0].blockers, [issue]);
  assert.deepEqual(review.ships[0].warnings.map(w => w.code), ["WEAPON_RANGE_INADEQUATE", "OWN_SHIELD_FIRE_OBSTRUCTION"]);
  assert.deepEqual(review.ships[0].information.map(w => w.code), ["FLIGHT_PROGRAM_REPLACED"]);
  const summary = P.validationSummary({ valid: false, review });
  assert.equal(summary.byCode.find(w => w.code === "FLIGHT_PROGRAM_REPLACED").severity, "information");
  assert.equal(summary.byCode.find(w => w.code === "OWN_SHIELD_FIRE_OBSTRUCTION").severity, "warning");
  assert.equal(review.ships[2].untouchedCoasting, true);
  const systemOnly = P.decisionReview(P.commander(o), { groups: [{ shipIds: [ship.id], systems: { laser: { enabled: true } } }] });
  assert.equal(systemOnly.ships[0].flight, "standing-clocks-preserved");
  assert.equal(systemOnly.ships[0].warnings.some(w => w.code === "FLIGHT_PROGRAM_REPLACED"), false);
  assert.equal(JSON.stringify(o), before);
});
test("board retains flight failure attention and decision review distinguishes topology changes from preserved orders", () => {
  const o = midgameBoardFixture();
  o.own[0].flight = { mode: "sequence", legs: [{ mode: "translate", nodeId: "upper", timeout: 100 }, { mode: "capture", bodyId: "body-1", timeout: 100 }] };
  o.own[0].flightProgress = { status: "failed", index: 0, failure: { code: "GOAL_TIMEOUT", legIndex: 0, message: "Leg failed.", time: 12000 } };
  const board = P.briefing(P.commander(o)).state.board;
  assert.equal(board.hullGroups[0].id, "coasting:L2", "Remote outward coasts stay at the top.");
  const failed = board.hullGroups.find(g => g.id === "failed:L0");
  assert.ok(failed.attention.includes("flight-failed"));
  assert.equal(failed.ships[0].failure.code, "GOAL_TIMEOUT");
  assert.equal(board.sites[0].ownTasks[0].stage, "flight-failed");
  const reviewed = P.decisionReview(P.commander(o), { groups: [], reconfigure: [{ kind: "dock", shipId: "a-3", targetId: "a-4", moduleIds: ["owned-module"] }] });
  const rows = new Map(reviewed.ships.map(s => [s.shipId, s]));
  assert.equal(rows.get("a-3").change, "changed"); assert.ok(rows.get("a-3").fields.includes("topology"));
  assert.equal(rows.get("a-4").change, "changed"); assert.equal(rows.get("a-5").change, "unaddressed");
  assert.equal(rows.has("a-2"), false, "Destroyed historical hulls require no decision.");
});
test("failed forecast clocks cannot masquerade as a successful ETA or minimum timeout", () => {
  const raw = { code: "PREDICTED_GOAL_TIMEOUT", legIndex: 2, time: 74696.05, reached: false,
    limits: { timeout: 50000, elapsed: 50000 }, scope: "Bounded goal guidance, not exhaustive.", basis: "Own current hardware.",
    recovery: "Revise the supplied route." };
  const issue = C.forecastDiagnostics(raw, 13200);
  assert.equal(issue.time, undefined); assert.equal(issue.reached, undefined);
  assert.equal(issue.startEpoch, 13200); assert.equal(issue.forecastEndEpochSeconds, 74696.05);
  assert.equal(issue.forecastElapsedSeconds, 61496.05); assert.ok(Math.abs(issue.legStartEpoch - 24696.05) < 1e-8);
  assert.equal(issue.legElapsedSeconds, 50000); assert.equal(issue.legTimeoutSeconds, 50000);
  assert.equal(issue.goalReached, false); assert.equal(issue.estimatedCompletionEpoch, null);
  assert.match(issue.clockMeaning, /not an ETA.*minimum passing timeout/);
  assert.equal(issue.scope, raw.scope); assert.equal(issue.recovery, raw.recovery);
  assert.deepEqual(C.forecastDiagnostics(issue, 13200), issue);
  assert.equal(C.forecastResult({ start: 13200, paths: [{ id: "a-4", failure: raw }] }).paths[0].failure.estimatedCompletionEpoch, null);
  assert.equal(P.compactAgentPreview({ start: 13200, paths: [{ id: "a-4", failure: raw }] }).paths[0].failure.forecastEndEpochSeconds, 74696.05);
});
test("destroyed hulls remain inspectable but never require orders or a recovery in validation/brief", () => {
  const o = midgameBoardFixture();
  o.own[2].inventory = [{ id: "dead-drive", type: "drive", hp: 0 }];
  o.own[2].captain = { flightRecovery: { status: "needs-orders", reason: "STRIKE_REQUIRES_WARHEAD" } };
  const view = P.commander(o), review = P.decisionReview(view, { groups: [] });
  const excluded = ["a-2", "a-3"];
  assert.ok(review.ships.every(s => !excluded.includes(s.shipId)));
  assert.ok(review.coverage.unaddressed.every(s => !excluded.includes(s.shipId)));
  assert.ok(review.plan.rows.every(r => !excluded.includes(r[0])));
  const orders = P.orderStatus(view).rows.filter(r => excluded.includes(r[0]));
  assert.ok(orders.every(r => r[4] === "unavailable" && r[5] === "-"));
  assert.ok(!JSON.stringify(P.briefing(view).state.notices?.flightRecovery || {}).includes("STRIKE_REQUIRES_WARHEAD"));
  assert.equal(P.inspect(view, { kind: "ship", id: "a-2", facet: "full" }).data.alive, false);
});
function observation(count = 6) {
  return { matchId: "11111111-1111-4111-8111-111111111111", buildId: "test", side: "a", time: 900, turn: 2,
    phase: "planning", submitted: false, resolving: false, decisionCadence: "fixed-planning",
    rules: S.RULES, objectives: { total: 3, target: 2, score: { a: 0, b: 0 } },
    commandLimits: { minDuration: 60, maxDuration: 600, defaultDuration: 600, maxPreviewHorizon: 86400 },
    own: Array.from({ length: count }, (_, i) => ({ id: `a-${i + 1}`, alive: true, layer: i % 3, x: 10000 + i * 500, y: 0, vx: -2, vy: 0,
      flight: i ? { mode: "coast" } : { mode: "capture", bodyId: "body-1", startedAt: 100 },
      inventory: [{ id: `a-${i + 1}:drive-1`, type: "drive", hp: 10 }, { id: `a-${i + 1}:capture-1`, type: "capture", hp: 10 }],
      cargoCount: 0, cargoCapacity: 1 })),
    contacts: [], bodies: Array.from({ length: 8 }, (_, i) => ({ id: `body-${i + 1}`, kind: "planet", x: i * 100000, y: 0,
      vx: 0, vy: 0, radius: 100, mu: 20000 })),
    relic: { anchored: { fixes: [], bodyEvidence: {}, candidates: [{ bodyId: "body-1", status: "ambiguous",
      evidenceSeconds: 90, evidenceSpan: 120, requiredEvidenceSeconds: 120, updatedAt: 890 }] }, localSites: {}, ownCargo: [] },
    turnReport: { counts: { "captain-attention": 1 }, notices: [{ shipId: "a-2", type: "captain-attention", reason: "forecast-failed" }] },
    rollout: { requestedDuration: 600, agreedDuration: 600, actualDuration: 300, interrupted: true,
      causes: [{ reason: "new-evidence", message: "Delivered survey changed." }] } };
}
test("G26 fleet/local targeting resolves by delivered lineage, never by similar numeric suffixes", () => {
  const o = observation(1), ship = o.own[0];
  const origin = { observerId: ship.id, trackId: "local-123" };
  const local = { id: "local-123", ownerId: ship.id, kind: "track", layer: 0,
    epoch: o.time, deliveredAt: o.time, origin, x: 100, y: 0 };
  const unrelated = { ...local, id: "local-124", origin: { observerId: ship.id, trackId: "other-origin" } };
  ship.receivedIntel = { contacts: { [local.id]: local, [unrelated.id]: unrelated } };
  o.contacts = [local, unrelated, { ...local, id: "contact-a-124", ownerId: "fleet-report" }];
  const command = { groups: [{ shipIds: [ship.id], flight: { mode: "strike", contactId: "contact-a-124" },
    systems: { laser: { targetIds: ["contact-a-124"] } } }] };
  const r = P.resolveReceiverDesignations(P.commander(o), command);
  assert.equal(r.command.groups[0].flight.contactId, "local-123");
  assert.deepEqual(r.command.groups[0].systems.laser.targetIds, ["local-123"]);
  assert.equal(command.groups[0].flight.contactId, "contact-a-124", "input is immutable");
  assert.ok(r.resolutions.some(x => x.path.endsWith("flight.contactId") && x.from === "contact-a-124"));
  o.contacts.push({ ...local, id: "ambiguous", aliases: ["ambiguous-alias"] });
  o.contacts.push({ ...unrelated, id: "ambiguous-2", aliases: ["ambiguous-alias"] });
  delete ship.receivedIntel;
  assert.equal(P.resolveReceiverContact(P.commander(o), "ambiguous-alias", ship.id).contact, null);
});
test("G26 routine contact indexes coalesce and bound thousands of hypotheses while full pages retain every address", () => {
  const o = observation(1);
  o.contacts = Array.from({ length: 6277 }, (_, i) => ({ id: `evidence-${i}`, ownerId: o.own[0].id,
    kind: "bearing", layer: 0, epoch: o.time, deliveredAt: o.time, bearing: i / 6277 * Math.PI,
    bearingSigma: .001 }));
  const view = P.commander(o), page = P.inspect(view, { kind: "contact", facet: "lookup" });
  assert.equal(page.indexCoverage.shownReports, 48);
  assert.equal(page.indexCoverage.omittedReports, 6229);
  assert.equal(page.indexCoverage.omittedCohorts.reduce((n, c) => n + c.reports, 0), 6229);
  assert.deepEqual(page.indexCoverage.lossless.kind, "contact");
  const last = P.inspect(view, { kind: "contact", facet: "full", cursor: 6276, snapshotId: P.snapshot(view) });
  assert.equal(last.data.length, 1);
  assert.equal(last.total, 6277);
});
test("G26 compact validation makes fixed scenario placement explicit before sealing", () => {
  const full = { valid: true, warnings: [{ code: "SKIRMISH_PLACEMENT_FIXED", spacingKm: 10,
    shipIds: ["b-1", "b-2"], recovery: "Separate after deployment with ordinary flight orders.",
    positions: { rows: [["b-1", -70, -5], ["b-2", 70, 5]] } }] };
  const summary = P.validationSummary(full);
  assert.equal(summary.deploymentPlacement[0].spacingKm, 10);
  assert.equal(summary.deploymentPlacement[0].affectedHulls, 2);
  assert.match(summary.deploymentPlacement[0].applies, /requested offsets do not apply/);
});
test("full-route exposure includes post-arrival time without freshening delivered evidence", () => {
  const o = observation(1), ship = o.own[0];
  o.contacts = [{ id: "enemy", ownerId: ship.id, kind: "track", layer: 0, x: 0, y: 0, vx: 0, vy: 0,
    epoch: 900, measurementEpoch: 880, deliveredAt: 899, positionSigma: 10, velocitySigma: 1 }];
  const points = (y = 0) => [{ time: 900, x: -3000, y, vx: 100, vy: 0, layer: 0, segment: 0 },
    { time: 960, x: 3000, y, vx: 100, vy: 0, layer: 0, segment: 0 }];
  const path = { id: ship.id, points: points(), captureApproach: { captureReady: { epoch: 940 } } };
  const view = P.commander(o), exposed = P.routeExposure(view, path), c = exposed.contacts[0];
  assert.equal(c.observationAgeSeconds, 20);
  assert.equal(c.firstInsideAt, 910);
  assert.equal(c.exposedSeconds, 40, "include exposure after capture-ready arrival");
  assert.equal(c.closestApproachKm, 0);
  assert.equal(c.closestAt, 930);
  assert.ok(c.possibleExposedSeconds > c.exposedSeconds);
  assert.match(exposed.basis, /constant-velocity.*Original evidence age.*never survival/);
  const wide = P.routeExposure(view, { ...path, points: points(4000) });
  assert.equal(wide.contacts[0].firstInsideAt, null);
  assert.equal(wide.contacts[0].exposedSeconds, 0);
  const comparison = P.previewComparison({ alternatives: [
    { name: "direct", forecast: { paths: [{ ...path, exposure: exposed }] } },
    { name: "wide", forecast: { paths: [{ ...path, exposure: wide }] } }] });
  assert.deepEqual(comparison.rows.map(r => r.exposure.maxContactExposedSeconds), [40, 0]);
  o.contacts.push({ ...o.contacts[0], id: "future", deliveredAt: 901 }, { ...o.contacts[0], id: "ambiguous" },
    { ...o.contacts[0], id: "bearing", kind: "bearing" });
  assert.deepEqual(P.routeExposure(P.commander(o), path).contacts.map(c => c.contactId).sort(), ["ambiguous", "enemy"]);
  const crossing = P.routeExposure(view, { ...path, points: [points()[0], { ...points()[1], layer: 1, segment: 1 }] });
  assert.equal(crossing.contacts[0].exposedSeconds, 0, "fold transitions are not a continuous reach crossing");
  assert.equal(crossing.unassessedWithinSeconds, 60);
  assert.equal(P.routeExposure(view, { ...path, captureApproach: null }).through, 960);
});
test("full-route exposure unions duplicate hypotheses, scopes later legs and clips impact prefixes", () => {
  const o = observation(1);
  const contact = { id: "delivered", kind: "track", layer: 0, x: 0, y: 0, vx: 0, vy: 0,
    epoch: 900, measurementEpoch: 880, deliveredAt: 899, positionSigma: 10, velocitySigma: 1 };
  o.contacts = [contact, { ...contact, id: "relay-hypothesis" }];
  const points = [
    { time: 900, x: -5000, y: 0, layer: 0, segment: 0, legIndex: 0, mode: "burn" },
    { time: 930, x: -3000, y: 0, layer: 0, segment: 0, legIndex: 1, mode: "coast" },
    { time: 990, x: 3000, y: 0, layer: 0, segment: 0, legIndex: 1, mode: "coast" }];
  const path = { points, captureApproach: { captureReady: { epoch: 900 } } };
  const exposed = P.routeExposure(P.commander(o), path);
  assert.equal(exposed.captureReadyAt, 900); assert.equal(exposed.through, 990);
  assert.equal(exposed.anyContactExposedSeconds, 40);
  assert.equal(exposed.contacts.reduce((sum, c) => sum + c.exposedSeconds, 0), 80);
  assert.deepEqual(exposed.legs.map(l => l.exposedSeconds), [0, 40]);
  const clipped = P.routeExposure(P.commander(o), { ...path,
    failure: { code: "PREDICTED_SURFACE_IMPACT", time: 950 } }, 8, { requestedThrough: 990 });
  assert.equal(clipped.anyContactExposedSeconds, 10); assert.equal(clipped.unassessedAfterSeconds, 40);
  delete contact.positionSigma;
  assert.equal(P.routeExposure(P.commander(o), path).anyContactPossibleExposedSeconds, null);
  o.contacts = [{ ...contact, id: "future-delivery", deliveredAt: 915 }];
  const futureLoss = P.routeExposure(P.commander(o), { points: points.slice(1) });
  assert.equal(futureLoss.rangedHypotheses, 0, "a future loss epoch must not admit future evidence");
  assert.match(futureLoss.status, /other threats unknown/);
});
test("combined station and capture status exposes actual offsets, maintained completion, slack and local beam gates", () => {
  const o = observation(1), ship = o.own[0];
  o.scenario = { id: "skirmish-v2", bodyId: "body-1", defenderSide: "a", timeLimit: 5000, excavationDone: 0 };
  Object.assign(ship, { x: 180, y: 0, vx: 0, vy: 0, flight: { mode: "orbit", bodyId: "body-1",
    hold: "station", altitude: 80, arrivalAngle: 0 }, flightProgress: { status: "complete" } });
  const captureModule = ship.inventory.find(m => m.type === "capture");
  ship.extraction = { bodyId: "body-1", active: true, status: "working", excavation: 1000, requiredExcavation: 3600,
    coupling: 0, requiredCoupling: 300 };
  captureModule.captureState = { flight: { mode: "capture", bodyId: "body-1" }, extraction: ship.extraction };
  o.contacts = [{ id: "local-target", ownerId: ship.id, kind: "track", layer: 0, epoch: o.time, deliveredAt: o.time,
    x: 400, y: 0, vx: 0, vy: 0, fireControl: { evaluatedAt: o.time, reasons: ["target-occluded"],
      blocker: { kind: "public-body", id: "body-1" } } }];
  const row = P.inspect(P.commander(o), { kind: "ship", id: ship.id, facet: "conditions" }).data.stationCapture;
  assert.equal(row.station.status, "maintained-station");
  assert.deepEqual(row.station.requestedOffsetKm, { x: 180, y: 0 });
  assert.deepEqual(row.station.actualOffsetKm, { x: 180, y: 0 });
  assert.equal(row.capture[0].geometry.geometryMet, true);
  assert.equal(row.capture[0].slackSeconds, 1200);
  assert.equal(row.beamClearance.warnings[0].blocker.id, "body-1");
  assert.equal(P.decisionSituation(P.commander(o)).decisionBrief.objective.stationCapture.rows[0].shipId, ship.id);
  ship.x = 240;
  assert.equal(P.stationCaptureStatus(P.commander(o), ship).station.status, "approaching-or-correcting");
  assert.equal(P.stationCaptureStatus(P.commander(o), ship).station.positionErrorKm, 60);
  ship.flight = { mode: "station", shipId: "a-other", offset: { x: 10, y: 0 } };
  o.own.push({ id: "a-other", alive: true, layer: 0, x: 230, y: 0, vx: 0, vy: 0, inventory: [] });
  assert.equal(P.stationCaptureStatus(P.commander(o), ship).station.status, "reference-unavailable",
    "a follower needs delivered navigation, not the commander's exact allied pose");
  ship.receivedIntel = { friendly: { "a-other": { id: "a-other", layer: 0, x: 230, y: 0, vx: 0, vy: 0,
    epoch: o.time, measurementEpoch: 700, deliveredAt: o.time } } };
  assert.equal(P.stationCaptureStatus(P.commander(o), ship).station.status, "stale-reference");
});
test("G30 drift attention uses local references even with a laser task, coalesces, and acknowledges only that idle episode", () => {
  const o = observation(2), [picket, escort] = o.own;
  Object.assign(picket, { layer: 0, x: 1000, y: 0, vx: 4, vy: 0,
    flight: { mode: "burn", startedAt: 0, duration: 60, heading: 0, power: 1 },
    systems: { laser: { enabled: true, mode: "track", targetId: "delivered-contact" } } });
  picket.inventory.push({ id: "picket-laser", type: "laser", hp: 10 });
  Object.assign(escort, { layer: 0, x: 800, y: 0, vx: 0, vy: 0, flight: { mode: "station", bodyId: "body-1", offset: { x: 800, y: 0 } } });
  const before = JSON.stringify(o), view = P.commander(o), warnings = P.driftWarnings(view);
  assert.equal(warnings.count, 1); assert.equal(warnings.rows[0].shipId, picket.id);
  assert.equal(warnings.rows[0].referenceId, escort.id); assert.match(warnings.rows[0].recovery, /hold-station/);
  const state = P.situation(view);
  assert.equal(state.attention.totals["idle-drift"], 1); assert.equal(state.ships[0].id, picket.id);
  assert.equal(state.notices.driftingOrders.rows[0].referenceId, escort.id);
  assert.match(state.notices.driftingOrders.rows[0].recovery, /hold-station/);
  assert.equal(P.decisionSituation(view).notices.driftingOrders.count, 1);
  assert.deepEqual(P.driftWarnings(view), warnings, "reads do not create repeated events or change acknowledgement");
  assert.equal(JSON.stringify(o), before);
  escort.x = 1500;
  assert.equal(P.driftWarnings(P.commander(o)).count, 0, "approaching a relevant reference is not an away-from-everything warning");
  escort.x = 800; picket.captain = { commanderHoldAt: 900 };
  assert.equal(P.driftWarnings(P.commander(o)).count, 0);
  picket.flight = { mode: "burn", startedAt: 901, duration: 5, heading: 0, power: 1 }; o.time = 910;
  assert.equal(P.driftWarnings(P.commander(o)).count, 1, "a later completed flight is a new idle episode");
  picket.captain.fleetDirective = { issuedAt: 910 };
  assert.equal(P.driftWarnings(P.commander(o)).count, 0, "an accepted new order acknowledges the episode");
  picket.flight = { mode: "coast", startedAt: 910 };
  assert.equal(P.driftWarnings(P.commander(o)).count, 0, "an explicit coast at the same epoch acknowledges without braking");
  delete picket.captain.fleetDirective; delete picket.captain.commanderHoldAt;
  assert.equal(P.driftWarnings(P.commander(o)).count, 1, "unacknowledged coast still warns");
  picket.flight = { mode: "station", bodyId: "body-1", offset: { x: 800, y: 0 } };
  assert.equal(P.driftWarnings(P.commander(o)).count, 0, "persistent station flight is not idle");
});
test("G30 schedule facet pages exact owners, phases and response recovery inside normal result limits", () => {
  const o = observation(1), ship = o.own[0];
  ship.inventory = Array.from({ length: 60 }, (_, i) => ({ id: `bank-${i}`, type: "shield", hp: 10,
    mission: { enabled: true, strategy: "cycle", schedule: { period: 4, duty: .5, phase: i % 4 } },
    missionOwners: { schedule: { kind: "commander", at: 0 }, strategy: { kind: "preset", source: "preset:hold-site", id: "protect", at: 899 } } }));
  ship.captain = { program: { preset: "hold-site", entrySources: { responses: { protect: "preset:hold-site" } },
    responses: [{ id: "protect", when: "shield-low", shieldBelow: .3, shieldBasis: "lowest",
      revert: { afterSeconds: 30, restore: "pre-response", shieldAtLeast: .6, shieldBasis: "aggregate" } }] },
    responseState: [{ id: "protect", state: "fired-awaiting-revert", lastFiredAt: 899 }] };
  const view = P.commander(o), before = JSON.stringify(o), all = [];
  let next = { kind: "orders", id: ship.id, facet: "schedules" }, pages = 0;
  while (next) {
    const page = P.inspect(view, next);
    assert.ok(Buffer.byteLength(JSON.stringify(page)) <= 4096);
    assert.equal(page.total, 61); all.push(...page.data); next = page.next; pages++;
  }
  assert.equal(all[0].record, "response"); assert.equal(all[0].state, "fired-awaiting-revert");
  const modules = all.filter(m => m.type === "shield");
  all.splice(0, all.length, ...modules);
  assert.ok(pages > 1); assert.equal(new Set(all.map(m => m.moduleId)).size, 60);
  assert.equal(all[0].owners.schedule.kind, "commander");
  assert.equal(all[0].owners.strategy.source, "preset:hold-site");
  assert.equal(all[0].phase.seconds, 0); assert.equal(all[0].phase.onSchedule, true);
  assert.equal(all[1].phase.seconds, 3); assert.equal(all[1].phase.onSchedule, false);
  assert.equal(all[0].overrides[0].trigger.when, "shield-low");
  assert.equal(all[0].overrides[0].ends.earliestAt, 929);
  assert.equal(all[0].overrides[0].ends.restores, "pre-response");
  assert.equal(P.inspect(view, { kind: "officers", id: ship.id, facet: "schedules" }).total, 61);
  assert.equal(JSON.stringify(o), before);
});
test("named orders/officers schedules and defence facets handle a null pending command", () => {
  const o = observation(1), ship = o.own[0];
  o.ownPending = null;
  ship.inventory.push({ id: "shield", type: "shield", hp: 10, shieldCharge: 80, shieldCapacity: 100,
    mission: { enabled: true, mode: "fixed", heading: 0, width: 1.2, strategy: "steady" } });
  const view = P.commander(o);
  assert.equal(view.source.ownPending, null);
  for (const kind of ["orders", "officers"]) for (const facet of ["schedules", "defence"]) {
    const result = P.inspect(view, { kind, id: ship.id, facet });
    assert.equal(result.kind, kind);
    assert.equal(result.facet, facet);
    assert.ok(Array.isArray(result.data));
    if (facet === "schedules") assert.ok(result.data.some(row => row.moduleId === "shield"));
    else assert.equal(result.data[0].record, "controller");
  }
  assert.deepEqual(P.effectiveSchedules(view, ship, null), P.effectiveSchedules(view, ship, {}));
  assert.deepEqual(P.guidanceWarnings(view, null), P.guidanceWarnings(view, {}));
  assert.doesNotThrow(() => P.decisionReview(view, null));
  assert.deepEqual(P.orderStatus(view, null), P.orderStatus(view, {}));
  assert.deepEqual(C.orderCoverage(o.own, null, o.time), C.orderCoverage(o.own, {}, o.time));
});
test("G32 paged program audit resolves per-module values, named replaced owners, draft status and only overlapping conflicts", () => {
  const o = observation(1), ship = o.own[0];
  ship.inventory = Array.from({ length: 60 }, (_, i) => ({ id: `bank-${i}`, type: "shield", hp: 10,
    mission: { enabled: true, strategy: "cycle", schedule: { period: 4, duty: .5, phase: i % 4 } },
    missionOwners: { schedule: { kind: "commander", at: 0 } } }));
  const program = { responses: [
    { id: "reserve", when: "shield-low", shieldBelow: .3, rearm: { cooldownSeconds: 30 },
      orders: { systems: { shield: { strategy: "steady", schedule: { period: 2, duty: 1, phase: 0 } } },
        moduleMissions: { "bank-1": { strategy: "cycle" } } } },
    { id: "damage-fallback", when: "damage", minHpLoss: 1, orders: { moduleMissions: { "bank-0": { strategy: "cycle" } } } },
  ] };
  ship.captain = { program, responseState: [{ id: "reserve", state: "fired-awaiting-rearm", readiness: "re-arm-pending",
    lastFiredAt: 899, rearmProgress: { cooldownEndsAt: 929 } }] };
  const view = P.commander(o), before = JSON.stringify(o), all = [];
  let next = { kind: "officers", id: ship.id, facet: "schedules" };
  while (next) {
    const page = P.inspect(view, next);
    assert.ok(Buffer.byteLength(JSON.stringify(page)) <= 4096);
    all.push(...page.data); next = page.next;
  }
  const reserve = all.find(r => r.record === "response" && r.responseId === "reserve");
  assert.equal(reserve.readiness, "re-arm-pending");
  assert.equal(reserve.lastFiredAt, 899);
  assert.equal(reserve.rearmProgress.cooldownEndsAt, 929);
  const rows = all.filter(r => r.record === "response-write" && r.responseId === "reserve");
  assert.equal(new Set(rows.map(r => r.moduleId)).size, 60);
  assert.equal(rows.find(r => r.moduleId === "bank-1").fields.find(f => f.path === "strategy").value, "cycle",
    "the explicit module value wins the hull response value");
  const first = rows.find(r => r.moduleId === "bank-0");
  assert.deepEqual(first.fields.find(f => f.path === "strategy").conflicts, ["damage-fallback"]);
  assert.equal(rows.find(r => r.moduleId === "bank-1").fields.find(f => f.path === "strategy").conflicts, undefined,
    "a different module is not a conflicting writer");
  const schedule = first.fields.find(f => f.path === "schedule");
  assert.equal(schedule.replaces.owner.kind, "commander");
  assert.deepEqual(schedule.replaces.value, { period: 4, duty: .5, phase: 0 });
  const patch = { shipIds: [ship.id], captain: program, moduleMissions: { "bank-0": { strategy: "sync-open" } } };
  const staged = P.inspect(view, { kind: "officers", id: ship.id, facet: "schedules" }, { command: { groups: [patch] } });
  assert.equal(staged.data[0].status, "staged-not-installed");
  assert.equal(staged.data[0].state, "armed", "draft policy never borrows the installed latch");
  const audit = C.responseAudit(ship, program, patch).find(r => r.responseId === "reserve" && r.moduleId === "bank-0");
  assert.equal(audit.fields.find(f => f.path === "strategy").replaces.owner.status, "staged-not-installed");
  assert.equal(JSON.stringify(o), before);
  ship.inventory.push({ id: "sensor", type: "sensor", hp: 10 });
  const group = { id: "cue", moduleIds: ["sensor"], mode: "track", targetId: "local-contact", active: true, width: .3 };
  ship.systems = { ...ship.systems, sensor: { mode: "fixed", active: false, groups: [group] } };
  ship.systemOwners = { sensor: { groups: { kind: "reflex", id: "old-policy" } } };
  const sensor = ship.inventory.at(-1), replacement = { ...group, active: false };
  const sensorProgram = { responses: [{ id: "off", when: "damage",
    orders: { systems: { sensor: { groups: [replacement] } } } }] };
  assert.deepEqual(C.moduleSettings(ship, sensor), { mode: "track", targetId: "local-contact", active: true, width: .3 });
  assert.equal(C.responseAudit(ship, sensorProgram)[0].fields.find(f => f.path === "active").replaces.owner.id, "old-policy");
  const wholeSystem = { systems: { sensor: { active: false } } };
  assert.equal(C.moduleOwner(ship, sensor, "active", wholeSystem).kind, "commander");
  assert.equal(C.moduleOwner(ship, sensor, "active", wholeSystem).status, "staged-not-installed");
  assert.equal(C.moduleSettings(ship, sensor, wholeSystem).active, false, "whole-system fields retask the assigned module");
  const groupEdit = { systems: { sensor: { groups: [{ ...group, width: .6 }] } } };
  assert.equal(C.moduleOwner(ship, sensor, "active", groupEdit).status, "staged-not-installed");
  assert.equal(C.responseAudit(ship, sensorProgram, groupEdit)[0].fields.find(f => f.path === "width").replaces.value, .6);
  const flightConflict = C.orderOwnership(ship, null, { responses: [
    { id: "left", when: "damage", orders: { flight: { mode: "burn", heading: 0, power: 1, duration: 10 } } },
    { id: "right", when: "incoming-beams", orders: { flight: { mode: "burn", heading: Math.PI, power: 1, duration: 10 } } },
  ] }).conflicts.find(c => c.field === "flight");
  assert.deepEqual(flightConflict.values.map(v => v.responseIds), [["left"], ["right"]],
    "same-mode conflicting flight fields remain visible alongside module conflicts");
});
test("Clearing sensor groups does not resurrect them in corrections or ownership views", () => {
  const sensor = { id: "sensor", type: "sensor", hp: 10 };
  const hull = { mode: "fixed", heading: 1, active: false, width: .5 };
  const ship = {
    id: "scout", inventory: [sensor],
    systems: { sensor: { ...hull, groups: [{ ...hull, id: "old-cue", moduleIds: [sensor.id], heading: 2, active: true }] } },
    systemOwners: { sensor: { groups: { kind: "reflex", id: "old-policy" } } },
    captain: { fleetDirective: { systems: { sensor: { ...hull, active: true } } } },
  };
  const patch = { systems: { sensor: { heading: 0, groups: null } } };
  assert.deepEqual(C.shadowCorrection(ship, patch), { moduleMissions: { sensor: { active: true } } });

  const at = 60, owner = { kind: "commander", status: "staged-not-installed", at };
  assert.deepEqual(C.moduleOwner(ship, sensor, "active", patch, at), owner);
  const diff = C.effectiveOrderDiff(ship, { patch, time: at }).find(r => r.moduleId === sensor.id);
  assert.deepEqual(diff.fields.find(f => f.path === "active"), {
    path: "active", value: false, authored: true, owner, ownershipClass: "commander-draft", retainedOverride: false,
  });
  assert.deepEqual(diff.changes.find(change => change.path === "heading"),
    { path: "heading", before: 2, after: 0, operation: "replace" });
});
test("C2G3 owner view lists hull patch vs module overrides, armed triggers with cooldowns, and a valid reset per system", () => {
  const o = observation(1), ship = o.own[0], Orders = require("../captain-orders.js");
  ship.systems = { shield: { enabled: true, mode: "fixed", heading: 0, width: 1.2 } };
  ship.systemOwners = { shield: { heading: { kind: "commander", at: 0 } } };
  ship.inventory.push({ id: "s1", type: "shield", hp: 10, shieldCharge: 50, shieldCapacity: 100 },
    { id: "s2", type: "shield", hp: 10, shieldCharge: 50, shieldCapacity: 100, mission: { enabled: true, mode: "fixed", heading: Math.PI, width: 1.2 },
      missionOwners: { heading: { kind: "response", id: "old-reflex", at: 50 } } });
  ship.captain = { program: Orders.compile({ preset: "hold-site", params: { shieldFraction: .45, clearSeconds: 20 } }, ship) };
  const fired = ship.captain.program.responses[0];
  ship.captain.responseState = [{ id: fired.id, state: "fired-awaiting-rearm", lastFiredAt: 880, rearm: "after 20 s clear",
    rearmProgress: { cooldownEndsAt: 910 } }];
  const view = C.ownerView(ship);
  const shield = view.rows.find(r => r.system === "shield");
  assert.match(shield.owner, /1\/2 module override/);
  assert.match(shield.reset, /resetModuleMissions:\["shield"\]/);
  assert.ok(view.lines.some(l => l.startsWith("shield: ") && l.includes(`${fired.id} ${fired.when}: fired-awaiting-rearm t=880`) &&
    l.includes("cooldown until t=910")), view.lines.join("\n"));
  assert.ok(!view.rows.some(r => r.system === "sensor" && r.reset), "no reset hint where the command schema has no reset");
  const flat = JSON.stringify(P.inspect(P.commander(o), { kind: "officers", id: ship.id, facet: "summary" }));
  assert.ok(flat.includes("resetModuleMissions"), "officers summary carries the unified owner view");
});
test("G33 defence pages show bank arcs/reserve, exact response writes/owners, thresholds and restore readiness without mutation", () => {
  const o = observation(1), ship = o.own[0], Orders = require("../captain-orders.js");
  ship.inventory = Array.from({ length: 60 }, (_, i) => ({ id: `bank-${i}`, type: "shield", hp: 10,
    shieldCharge: i ? 80 : 20, shieldCapacity: 100,
    mission: { enabled: true, mode: i === 2 ? "track" : "fixed", heading: i % 2 ? Math.PI : 0, width: 1.2,
      strategy: "cycle", schedule: { period: 4, duty: .5, phase: i % 4 } },
    missionOwners: { strategy: { kind: "commander", at: 0 } } }));
  ship.inventory.push({ id: "laser", type: "laser", hp: 10 });
  ship.captain = { program: Orders.compile({ preset: "hold-site", params: { shieldFraction: .45, clearSeconds: 20 } }, ship),
    responseState: [{ id: "hold-site-bank", readiness: "re-arm-pending", state: "fired-awaiting-revert",
      lastFiredAt: 899, rearm: "lowest ≥ .5", rearmProgress: { shieldRecoveryStarted: true } }] };
  ship.incomingBeams = { groups: [{ bearing: 0, lastAt: o.time }] };
  const before = JSON.stringify(o), view = P.commander(o), rows = [];
  let next = { kind: "officers", id: ship.id, facet: "defence" };
  while (next) {
    const page = P.inspect(view, next);
    assert.ok(Buffer.byteLength(JSON.stringify(page)) <= 4096);
    rows.push(...page.data); next = page.next;
  }
  const bank = rows.find(r => r.record === "bank" && r.moduleId === "bank-0");
  assert.equal(bank.reserve.fraction, .2);
  assert.equal(bank.arc.width, 1.2); assert.equal(bank.coversReceivedBearing, true);
  assert.equal(rows.find(r => r.record === "bank" && r.moduleId === "bank-1").coversReceivedBearing, false);
  assert.equal(rows.find(r => r.record === "bank" && r.moduleId === "bank-2").coversReceivedBearing, null,
    "a track-mode aperture is not proven to cover or miss a bearing from its fixed heading");
  assert.equal(bank.owners.strategy.kind, "commander");
  const response = rows.find(r => r.record === "response" && r.responseId === "hold-site-bank");
  assert.equal(response.trigger.shieldBelow, .45); assert.equal(response.trigger.shieldBasis, "lowest");
  assert.equal(response.readiness, "re-arm-pending"); assert.equal(response.recovery.afterSeconds, 20);
  const write = rows.find(r => r.record === "response-write" && r.moduleId === "bank-0" && r.responseId === "hold-site-bank");
  assert.equal(write.owner, "preset:hold-site");
  assert.equal(write.fields.find(f => f.path === "strategy").value, "sync-open");
  assert.equal(write.fields.find(f => f.path === "strategy").replaces.owner.kind, "commander");
  assert.equal(rows[0].nextReviewAt, null);
  assert.equal(JSON.stringify(o), before);
  const staged = P.inspect(view, { kind: "officers", id: ship.id, facet: "defence" }, { command: { groups: [
    { shipIds: [ship.id], systems: { shield: { strategy: "steady" } } },
    { shipIds: [ship.id], systems: { shield: { heading: .3 } } },
  ] } });
  const stagedBank = staged.data.find(r => r.record === "bank" && r.moduleId === "bank-0");
  assert.equal(stagedBank.arc.strategy, "steady");
  assert.equal(stagedBank.arc.heading, .3);
});
test("G33 validation makes unprepared hulls and deterministic corrective calls visible, including deployment proposals", () => {
  const o = observation(3), view = P.commander(o);
  for (const [i, ship] of o.own.entries()) {
    ship.captain = { program: { responses: [] } };
    ship.inventory = [{ id: `${ship.id}-drive`, type: "drive", hp: 10 }, ...(i === 0 ?
      [{ id: `${ship.id}-shield`, type: "shield", hp: 10 }] : [])];
  }
  const before = JSON.stringify(o), warnings = P.reflexWarnings(P.commander(o));
  assert.equal(warnings.length, 2);
  const Registry = require("../order-tool-registry.cjs");
  const { orders } = Registry.planning({ commitFields: {}, duration: require("../play-commands.js").command.properties.duration });
  const programs = ({ correctiveCall: { tool, arguments: args } }) => {
    assert.equal(tool, "orders");
    assert.equal(args.stage, true);
    return orders.decode(args).programs;
  };
  assert.deepEqual(programs(warnings.find(w => w.shipIds.includes(o.own[0].id))),
    [{ ships: [o.own[0].id], preset: "hold-site", params: {} }]);
  const shieldless = warnings.find(w => w.shipIds.includes(o.own[1].id));
  assert.deepEqual(programs(shieldless), o.own.slice(1).map(s => ({ ships: [s.id], preset: "evade-on-fire", params: {} })));
  assert.ok(shieldless.validPresets.includes("evade-and-shield"));
  const review = P.decisionReview(P.commander(o), { continue: o.own.map(s => s.id) });
  const summary = P.validationSummary({ valid: true, review, warnings: review.warnings });
  assert.ok(summary.byCode.some(r => r.code === "NO_PREPARED_REFLEXES" && r.shipIds.length === 3));
  assert.deepEqual(summary.reflexGaps.groups.flatMap(programs), warnings.flatMap(programs));
  assert.ok(Buffer.byteLength(JSON.stringify(summary)) <= 4096);
  const deploy = P.reflexWarnings(view, {}, { ships: [{ id: "proposal", modules: { drive: 3 } }] });
  assert.deepEqual(deploy, []);
  const capture = P.reflexWarnings(view, {}, { ships: [{ id: "capture", modules: { drive: 3, capture: 1 } }] });
  assert.deepEqual(capture, []);
  assert.equal(JSON.stringify(o), before);
});
test("G33 exposed damage-only defence warns before sealing, while a positive lowest-bank threshold clears the warning", () => {
  const o = observation(1), ship = o.own[0], Orders = require("../captain-orders.js");
  ship.inventory = [{ id: "shield", type: "shield", hp: 10, shieldCharge: 20, shieldCapacity: 100 }];
  ship.incomingBeams = { groups: [{ bearing: .3, lastAt: o.time }] };
  const responses = [{ id: "late", when: "damage", description: "Protect after damage.",
    orders: { systems: { shield: { enabled: true, strategy: "steady" } } } }];
  ship.captain = { program: Orders.compile({ responses }, ship) };
  const warning = P.defenceWarnings(P.commander(o))[0];
  assert.equal(warning.code, "CAPTAIN_LATE_DEFENCE"); assert.match(warning.recovery, /shieldFraction:.45/);
  const captain = Orders.compile({ preset: "hold-site", params: { shieldFraction: .45 } }, ship);
  assert.deepEqual(P.defenceWarnings(P.commander(o), { groups: [{ shipIds: [ship.id], captain }] }), []);
  const summary = P.defenceSummary(P.commander(o), ship, { groups: [{ shipIds: [ship.id], captain }] });
  assert.ok(summary.triggers.some(r => r[1] === "shield-low" && r[2] === .45 && r[3] === "lowest"));
});
test("G31 boundary captain notices distinguish a dead hull's dropped report from coalesced model wakes", () => {
  const o = observation(1), ship = o.own[0];
  const dropped = { time: 317.25, status: "dropped", dropReason: "hull-unavailable", thinking: { rounds: 5, applyAt: 342.25 },
    decision: { kind: "propose", officer: "captain", orders: { messages: [{ to: "a-2", text: "Receiver-private report text" }] } } };
  const suppressed = { time: 301.75, status: "decided", decision: { kind: "continue", officer: "watch" },
    routing: { suppressedWake: { time: 301.75, reason: "wake-window", availableAt: 317.25 } } };
  ship.alive = false; ship.captain = { program: Captains.standingOrders(), decisions: [suppressed, dropped], lastDecision: dropped };
  o.turnReport.captainActivity = { [ship.id]: { entries: [
    { source: "wake-suppressed", at: 301.75, status: "suppressed", reason: "wake-window" },
    { source: "delayed-result-dropped", at: 325.25, status: "dropped", reason: "hull-unavailable" }] } };
  const before = JSON.stringify(o), value = JSON.stringify(P.situation(P.commander(o)));
  assert.match(value, /report to a-2/); assert.match(value, /Hull became unavailable/);
  assert.match(value, /No pending action or report was sent/); assert.match(value, /another model wake, not a commander order/);
  assert.doesNotMatch(value, /Receiver-private report text/);
  assert.equal(JSON.stringify(o), before);
  ship.alive = true; ship.captain.lastDecision = suppressed;
  const wake = JSON.stringify(P.inspect(P.commander(o), { kind: "officers", id: ship.id, facet: "summary" }));
  assert.match(wake, /t=317.25/); assert.match(wake, /issue commander orders or install a deterministic response/);
});
test("unavailable captain boundary outcomes omit stale readiness and distinguish routine, urgent and pending suppression", () => {
  for (const lane of ["routine", "urgent"]) {
    const o = observation(1), ship = o.own[0];
    const suppressed = { time: 890, reason: "wake-window", lane, availableAt: 950 };
    ship.alive = false;
    ship.captain = { program: Captains.standingOrders(), wakeBudget: { routine: { remaining: 0 }, urgent: { remaining: 0 } },
      clocks: { at: o.time, capture: [], flight: {} },
      lastDecision: { time: 890, decision: { kind: "continue" }, routing: { suppressedWake: suppressed } } };
    o.turnReport.captainActivity = { [ship.id]: { entries: [
      { source: "response:damage", at: 885, status: "decided", applied: "systems:shield", reason: "Old defence applied." },
      { source: "wake-suppressed", at: 890, status: "suppressed", trigger: { wake: suppressed } }] } };
    const before = JSON.stringify(o), view = P.commander(o), value = P.situation(view);
    const row = value.notices.captainActivity.rows[0];
    assert.equal(row.status, "hull-unavailable");
    assert.match(row.couldNot.join(" "), new RegExp(`${lane} allowance exhausted`));
    assert.match(row.couldNot.join(" "), /Hull unavailable; use another operational hull/);
    assert.deepEqual(row.fired, []);
    assert.equal(row.owners, undefined); assert.equal(row.clocks, undefined); assert.equal(row.wakeBudget, undefined);
    assert.doesNotMatch(value.notices.captainActivity.summary, /could not act as programmed/);
    assert.deepEqual(P.defenceWarnings(view), []);
    assert.match(JSON.stringify(P.inspect(view, { kind: "officers", id: ship.id, facet: "history" })), /Old defence applied/);
    assert.equal(JSON.stringify(o), before);
  }
  const o = observation(1), ship = o.own[0];
  ship.captain = { program: Captains.standingOrders(), pending: { applyAt: 980 },
    lastDecision: { time: 890, decision: { kind: "continue" },
      routing: { suppressedWake: { time: 890, reason: "captain-result-pending", lane: "urgent", availableAt: 950 } } } };
  const notice = P.inspect(P.commander(o), { kind: "officers", id: ship.id, facet: "summary" }).data.notices[0];
  assert.equal(notice.availableAt, 950, "recorded suppression does not borrow a newer pending result's deadline");
  assert.match(notice.why, /result is already pending/);
  assert.doesNotMatch(notice.why, /allowance exhausted/);
});
test("G30 hold-station commander tool stages inspectable ordinary orders and preserves explicit priority", async t => {
  const initial = observation(1), ship = initial.own[0];
  ship.layer = 0; ship.systems = { laser: { enabled: true, mode: "track", firePolicy: "eliminate", targetId: "old" } };
  ship.inventory.push({ id: "own-laser", type: "laser", hp: 10 }, { id: "own-shield", type: "shield", hp: 10 });
  const f = await controllerFixture(t, initial);
  let problem, checked = false;
  await playerRuntime(f.controller, { request: f.request, provider: { async run({ tools }) {
    try {
      const { snapshotId } = await tools.situation.call({});
      const d = await tools.set_captain_orders.call({ snapshotId, ships: [ship.id], preset: "hold-station",
        params: { bodyId: "body-1", offset: { x: 900, y: 100 }, priority: "threat-utility" } });
      const read = await tools.read_draft.call({ draftId: d.draftId, shipId: ship.id, facet: "input" });
      assert.deepEqual(read.patch.flight, { mode: "station", bodyId: "body-1", offset: { x: 900, y: 100 } });
      assert.equal(read.patch.systems.laser.priority, "threat-utility");
      assert.equal(read.patch.systems.laser.firePolicy, "standard"); assert.equal(read.patch.systems.laser.targetId, null);
      assert.equal(read.patch.systems.shield.strategy, "sync-open");
      assert.equal(d.captainEffect[0].tier, "deterministic"); assert.equal(f.submitted, null);
      assert.match(P.rules(P.commander(initial), "officers").text, /hold-station/);
      checked = true; return {};
    } catch (error) { problem = error; throw error; }
  } } }).step();
  if (problem) throw problem;
  assert.equal(checked, true);
});
test("fleet contacts expose ranging qualification per armed receiver, never a fleet evidence maximum", () => {
  const o = observation(5);
  for (const [i, ship] of o.own.entries()) {
    ship.layer = 0;
    if (i !== 3) ship.inventory.push({ id: `weapon-${i}`, type: i === 2 ? "warhead" : "laser", hp: 10 });
  }
  o.own[4].alive = false;
  const evidence = (observations, eligible) => ({ designationEligible: eligible,
    missing: eligible ? [] : ["two-weapon-ranging-observations-required"], observations,
    requiredObservations: 2 });
  o.contacts = [3, 1].map((observations, i) => ({ id: `local-${i}`, ownerId: o.own[i].id,
    origin: { observerId: `a-${i + 1}`, trackId: `shared-${i}` }, kind: "track", layer: 0,
    x: 1000, y: 0, vx: 0, vy: 0, epoch: 899, deliveredAt: 900, positionSigma: 1, velocitySigma: .1,
    observations, weaponEvidence: evidence(observations, !i) }));
  o.contacts.push({ ...o.contacts[0], id: "older-strong-relay", ownerId: "a-2", epoch: 897,
    estimateReceiverId: "a-1" });
  o.contacts[1].lineage = [o.contacts[0].origin];
  const before = JSON.stringify(o), view = P.commander(o), row = P.inspect(view, { kind: "contact" }).data[0];
  assert.equal(row.hostileConfidence, undefined);
  assert.deepEqual(row.weaponEvidence.map(r => [r.shipId, r.designationEligible, r.observations]),
    [["a-1", true, 3], ["a-2", false, 1], ["a-3", false, null]]);
  assert.deepEqual(row.weaponEvidence[1].missing, ["two-weapon-ranging-observations-required"]);
  assert.match(row.weaponEvidence[1].nextObtainableEvidence, /further receiver-local weapon-ranging observations/);
  assert.match(row.weaponEvidence[2].nextObtainableEvidence, /local ranged track.*actually delivered/);
  const situation = P.situation(view), decision = P.decisionSituation(view);
  assert.deepEqual(situation.contacts[0].weaponEvidence, row.weaponEvidence);
  assert.deepEqual(decision.contacts.rows[0].weaponEvidence, row.weaponEvidence.map(({ nextObtainableEvidence, ...e }) => e));
  assert.equal(decision.contacts.rows[0].hostileConfidence, undefined);
  assert.equal(JSON.stringify(o), before);
});
test("public cross-layer routes use endpoint chains, stable IDs and bounded snapshot pages, not mixed-frame distances", () => {
  const o = observation(1), ship = o.own[0];
  Object.assign(ship, { layer: 2, x: 0, y: 0, vx: 10, vy: 0 });
  o.bodies = [{ id: "target", kind: "planet", x: 1000, y: 0, radius: 100 }];
  o.gateways = [{ id: "upper", layer: 2, toLayer: 1, x: 10, y: 0 }, { id: "upper", layer: 1, toLayer: 2, x: 40, y: 0 },
    ...Array.from({ length: 24 }, (_, i) => [{ id: `exit-${i}`, layer: 1, toLayer: 0, x: 100 + i * 10, y: 0 },
      { id: `exit-${i}`, layer: 0, toLayer: 1, x: 400 - i * 10, y: 0 }]).flat()];
  const view = P.commander(o), result = P.publicRoutes(view, ship, "target");
  assert.equal(result.routes[0].distance, 410);
  assert.equal(result.routes[0].transitSeconds, 41);
  assert.equal(result.routes[0].eta, o.time + 41);
  assert.deepEqual(result.routes[0].steps.map(s => [s.fromLayer, s.toLayer, s.transitSeconds]), [[2, 1, 1], [1, 0, 6]]);
  assert.match(result.assumptions, /Estimate only.*frozen public body.*braking/);
  const retained = JSON.stringify(o), ids = [];
  let next = { kind: "flight", id: ship.id, facet: "routes", bodyId: "target" };
  while (next) {
    C.validate(next, C.object({ kind: { type: "string" }, id: { type: "string" }, facet: { type: "string" },
      bodyId: C.routeTarget, cursor: { type: "integer" }, snapshotId: { type: "string" } }));
    const page = P.inspect(view, next);
    assert.ok(Buffer.byteLength(JSON.stringify(page)) <= 4096);
    ids.push(...page.data.map(r => r.id)); next = page.next;
  }
  assert.deepEqual(ids, result.routes.map(r => r.id)); assert.equal(new Set(ids).size, 24);
  o.hidden = { opponents: [{ x: 123 }], relicPlacement: "not-input" };
  assert.deepEqual(P.publicRoutes(P.commander(o), ship, "target"), result);
  delete o.hidden; assert.equal(JSON.stringify(o), retained);
  ship.vx = 0;
  assert.equal(P.publicRoutes(view, ship, "target").routes[0].transitSeconds, null);
  ship.cargoCount = 1;
  assert.equal(P.publicRoutes(view, ship, "target").status, "blocked");
  ship.cargoCount = 0; o.gateways = [];
  assert.equal(P.publicRoutes(P.commander(o), ship, "target").status, "unavailable");
});
test("powered capture travel carries speed across the fastest public gateway route", () => {
  const o = observation(1), s = o.own[0];
  const bodyId = "body-1";
  Object.assign(o.bodies[0], { x: 900760, y: 0 });
  Object.assign(s, { x: 100000, y: 0, vx: 0, vy: 1, acceleration: .5, maxSpeed: 100 });
  const view = P.commander(o), travel = () => P.captureTimelines(view, s)[0].travel;
  assert.equal(travel(), 800500 / 100 + 100 / (2 * .5), "direct transfer uses the hull's cap, not its orbital speed");
  const gates = (id, x, lower) => [lower, lower + 1].map(layer => ({
    id, layer, toLayer: layer === lower ? layer + 1 : lower, anchor: { x, y: 0 },
  }));
  o.gateways = [...gates("entry", 100000, 0), ...gates("exit", 900000, 0), ...gates("deep", 900000, 1)];
  assert.equal(travel(), 200500 / 100 + 100 / (2 * .5));
  let route = P.publicRoutes(view, s, bodyId).routes[0];
  assert.deepEqual(route.steps.map(g => [g.nodeId, g.fromLayer, g.toLayer]), [["entry", 0, 1], ["exit", 1, 0]]);
  assert.equal(route.steps.at(-1).eta + 500 / 100, route.eta);
  assert.match(P.publicRoutes(view, s, bodyId).assumptions, /carry speed through instant gateway crossings/);
  for (const [layer, x, expected] of [[1, 225000, ["exit"]], [2, 56250, ["deep", "exit"]]]) {
    Object.assign(s, { layer, x });
    route = P.publicRoutes(view, s, bodyId).routes[0];
    assert.deepEqual(route.steps.map(g => g.nodeId), expected);
    assert.equal(travel(), Math.sqrt(2 * 500 / .5), "no unscaled distances are added across layers");
  }
  s.acceleration = 0;
  assert.equal(travel(), null, "an unpowered hull cannot use a gateway");
  Object.assign(s, { layer: 0, x: 100000 });
  assert.equal(travel(), 800500, "only the current-speed reference is available");
  s.vy = 0;
  assert.equal(travel(), null, "stationary unpowered transit is unknown");
});
test("capture timelines compare site-specific remaining work and public escape geometry with the actual time limit", () => {
  const o = observation(1), ship = o.own[0];
  o.rules = { ...o.rules, excavationDwell: 7200, captureDwell: 600, outerRadius: 8000000 };
  o.timeLimit = 21600;
  o.publicRelicSites = [{ bodyId: "body-1" }];
  Object.assign(ship, { layer: 0, x: 200, y: 0, vx: 10, vy: 0,
    extraction: { bodyId: "body-1", active: true, status: "working", excavation: 1000, coupling: 0 } });
  let t = P.captureTimelines(P.commander(o), ship)[0];
  assert.equal(t.travel, 0); assert.equal(t.excavation, 6200); assert.equal(t.coupling, 600);
  assert.equal(t.escape, 800000); assert.equal(t.total, 806800);
  assert.equal(t.timeRemaining, 20700); assert.equal(t.risk, "over-limit");
  assert.match(t.assumptions, /not a forecast.*uncontested/);
  const compact = P.situation(P.commander(o)).ships[0].captureTimelines[0];
  assert.deepEqual(compact.stages, [0, 6200, 600, 800000]);
  ship.flight = { mode: "sequence", legs: [{ mode: "coast", duration: 10 }, { mode: "capture", bodyId: "body-2" }] };
  t = P.captureTimelines(P.commander(o), ship)[0];
  assert.equal(t.targetId, "body-2"); assert.equal(t.excavation, 7200, "Work at another body cannot shorten this task.");
  ship.inventory.push({ id: "capture-two", type: "capture", hp: 10, captureState: {
    flight: { mode: "capture", bodyId: "body-3" }, extraction: { bodyId: "body-3", excavation: 200, coupling: 0 } } });
  assert.equal(P.captureTimelines(P.commander(o), ship).length, 2);
  assert.equal(P.captureTimelines(P.commander(o), ship)[1].excavation, 7000);
  ship.vx = 0;
  t = P.captureTimelines(P.commander(o), ship)[0];
  assert.equal(t.travel, null); assert.equal(t.escape, null); assert.equal(t.total, null); assert.equal(t.risk, "unknown");
  delete o.timeLimit;
  assert.equal(P.captureTimelines(P.commander(o), ship)[0].timeRemaining, null);
});
test("loaded extraction estimates omit completed dwell and missing public routes never promise arrival", () => {
  const o = observation(1), ship = o.own[0];
  o.timeLimit = 10000;
  Object.assign(ship, { flight: { mode: "escape" }, carryingRelic: true, cargoCount: 1, x: 3990000, y: 0, vx: 10, vy: 0 });
  const t = P.captureTimelines(P.commander(o), ship)[0];
  assert.deepEqual([t.travel, t.excavation, t.coupling, t.escape, t.total], [0, 0, 0, 1000, 1000]);
  assert.equal(t.risk, "within-estimate");
  ship.layer = 2;
  assert.equal(P.captureTimelines(P.commander(o), ship)[0].escape, null, "Deep-layer coordinates are not an extraction radius.");
  ship.flight = { mode: "capture", bodyId: "body-1" }; ship.layer = 2; ship.carryingRelic = false; ship.cargoCount = 0;
  assert.equal(P.captureTimelines(P.commander(o), ship)[0].travel, null);
});
test("stalled capture tasks prioritize exceptional hulls and explain delivered qualification, geometry and contest recovery", () => {
  const o = observation(20);
  o.own.forEach(s => { s.flight = { mode: "coast" }; });
  const ship = o.own[19]; ship.layer = 0; ship.flight = { mode: "capture", bodyId: "body-1" };
  let state = P.situation(P.commander(o));
  assert.equal(state.ships[0].id, ship.id);
  assert.equal(state.ships[0].captureAttention[0].reason, "awaiting-qualification");
  assert.equal(state.attention.totals["capture-stalled"], 1);
  assert.match(state.ships[0].captureAttention[0].recovery, /Inspect survey/);
  o.publicRelicSites = [{ bodyId: "body-1" }];
  assert.equal(P.captureAttention(P.commander(o), ship)[0].reason, "out-of-position");
  ship.extraction = { bodyId: "body-1", status: "contested", active: true,
    reason: "opposing-excavation-interference", privateOpponentId: "MUST_NOT_LEAK" };
  const contested = P.captureAttention(P.commander(o), ship)[0];
  assert.equal(contested.reason, "contested");
  assert.match(contested.rule, /same site stop excavation.*unrelated sites/);
  assert.match(contested.recovery, /only one side remains eligible/);
  assert.doesNotMatch(JSON.stringify(contested), /MUST_NOT_LEAK/);
  let timeline = P.captureTimelines(P.commander(o), ship)[0];
  assert.equal(timeline.total, null); assert.equal(timeline.eta, null);
  assert.match(timeline.blocked, /contest.*departure is unknown/);
  ship.extraction.reason = "opposing-coupling-interference";
  assert.match(P.captureAttention(P.commander(o), ship)[0].rule, /cannot complete coupling/);
  timeline = P.captureTimelines(P.commander(o), ship)[0];
  assert.equal(timeline.total, null); assert.equal(timeline.eta, null);
  ship.extraction.status = "invalidated";
  assert.equal(P.captureTimelines(P.commander(o), ship)[0].total, null, "An invalidated pickup cannot promise an extraction time.");
  assert.equal(P.captureAttention(P.commander(o), ship)[0].reason, "invalidated");
  Object.assign(ship.extraction, { status: "working", active: true });
  assert.deepEqual(P.captureAttention(P.commander(o), ship), []);
  ship.extraction = undefined; ship.flight = { mode: "coast" };
  ship.inventory[1].captureState = { flight: { mode: "capture", bodyId: "body-1" },
    extraction: { bodyId: "body-1", status: "paused", reason: "outside-operating-conditions" } };
  assert.equal(P.captureAttention(P.commander(o), ship)[0].moduleId, ship.inventory[1].id);
  ship.inventory[1].hp = 0;
  assert.equal(P.captureAttention(P.commander(o), ship)[0].reason, "no-live-capture-hardware");
});
test("future capture legs do not falsely stall and omitted stalled hulls retain counts and direct inspection", () => {
  const o = observation(20);
  for (const ship of o.own) ship.flight = { mode: "capture", bodyId: "body-1" };
  const s = P.situation(P.commander(o));
  assert.equal(s.attention.totals["capture-stalled"], 20);
  assert.equal(s.attention.omittedCounts["capture-stalled"], s.omitted.ships);
  for (const row of s.attention.omitted)
    assert.ok(P.inspect(P.commander(o), row.inspect).data.captureAttention.length);
  const ship = o.own[0];
  ship.flight = { mode: "sequence", legs: [{ mode: "translate", nodeId: "public", toLayer: 0 },
    { mode: "capture", bodyId: "body-1", moduleId: ship.inventory[1].id }] };
  assert.deepEqual(P.captureAttention(P.commander(o), ship), []);
});
test("capture pause identifies each failed measured condition and accepts either circular-orbit frame", () => {
  const o = observation(1), ship = o.own[0], body = o.bodies[0];
  Object.assign(body, { radius: 100, mu: 9000000, x: 0, y: 0, vx: 0, vy: 0 });
  Object.assign(ship, { layer: 0, radius: 1.2, x: 180, y: 0, vx: 0, vy: Math.sqrt(body.mu / 180),
    flight: { mode: "capture", bodyId: body.id } });
  o.publicRelicSites = [{ bodyId: body.id }];
  assert.ok(Math.hypot(ship.vx, ship.vy) > 8, "capture tolerance is not an absolute circular-speed cap");
  assert.deepEqual(P.captureAttention(P.commander(o), ship), []);
  let mission = P.mission(P.commander(o), ship);
  assert.equal(mission.prerequisites.relativeSpeed.actual, 0);
  assert.equal(mission.prerequisites.relativeSpeed.met, true);
  ship.vy *= -1;
  assert.equal(P.mission(P.commander(o), ship).prerequisites.relativeSpeed.actual, 0);
  Object.assign(ship, { x: 1000, vx: 20, vy: 0 });
  const warning = P.captureAttention(P.commander(o), ship)[0];
  assert.equal(warning.reason, "out-of-position");
  assert.deepEqual(warning.conditions.map(c => [c.field, c.actual, c.max, c.met]),
    [["altitude", 900, 160, false], ["captureSpeedResidual", 20, 8, false]]);
  assert.match(warning.recovery, /Altitude 900.0.*160.*20.00.*8.*capture-approach/);
  ship.x = 100;
  mission = P.mission(P.commander(o), ship);
  assert.equal(mission.prerequisites.altitude.met, false, "inside/on the surface is never capture-ready");
});
test("delivered legacy body fixes qualify capture without overriding an explicit current fixes list", () => {
  const o = observation(1), ship = o.own[0];
  o.relic.anchored = { fix: { kind: "body", bodyId: "body-1" } };
  assert.equal(P.captureAttention(P.commander(o), ship)[0].reason, "out-of-position");
  assert.equal(P.mission(P.commander(o), ship).prerequisites.evidence, "qualified");
  o.relic.anchored.fixes = [];
  assert.equal(P.captureAttention(P.commander(o), ship)[0].reason, "awaiting-qualification");
  delete o.relic.anchored;
  o.relic.fix = { kind: "body", bodyId: "body-1" };
  assert.equal(P.captureAttention(P.commander(o), ship)[0].reason, "out-of-position");
  o.relic.fix.kind = "mobile";
  assert.equal(P.captureAttention(P.commander(o), ship)[0].reason, "awaiting-qualification");
});
test("capture attention and timelines cannot borrow progress from another site or restart loose coupling estimates", () => {
  const o = observation(1), ship = o.own[0];
  o.publicRelicSites = [{ bodyId: "body-1" }];
  ship.extraction = { bodyId: "body-2", active: true, status: "working", excavation: 1000, coupling: 200 };
  assert.equal(P.captureAttention(P.commander(o), ship)[0].reason, "out-of-position");
  assert.equal(P.captureTimelines(P.commander(o), ship)[0].excavation, 3600);
  ship.flight = { mode: "capture", cargoId: "loose-1" };
  ship.captureProgress = 15;
  o.contacts = [{ id: "loose-1", kind: "cargo", layer: 0, x: ship.x, y: ship.y, vx: ship.vx, vy: ship.vy }];
  ship.extraction.status = "cargo-acquired";
  let t = P.captureTimelines(P.commander(o), ship)[0];
  assert.equal(t.excavation, 0); assert.equal(t.coupling, 5);
  assert.equal(P.captureAttention(P.commander(o), ship).length, 0);
  ship.flight = { mode: "sequence", legs: [{ mode: "coast", duration: 10 }, { mode: "capture", cargoId: "loose-1" }] };
  assert.equal(P.captureTimelines(P.commander(o), ship)[0].coupling, 20, "Future pickups cannot borrow active-task dwell.");
  ship.flight = { mode: "coast" };
  ship.inventory[1].captureState = { flight: { mode: "capture", cargoId: "loose-1" },
    extraction: ship.extraction, captureProgress: 18 };
  t = P.captureTimelines(P.commander(o), ship)[0];
  assert.equal(t.moduleId, ship.inventory[1].id); assert.equal(t.coupling, 2);
});
test("shared situation preserves six own rows, partial evidence, independent capture prerequisites and notices", t => {
  const o = observation();
  o.own[0].operationReadiness = { altitude: 9900, relativeSpeed: 2, altitudeLimit: 160, speedLimit: 8, stage: "approaching" };
  const r = P.situation(P.commander(o)), m = P.inspect(P.commander(o), { kind: "ship", id: "a-1" }).data;
  assert.equal(r.ships.length, 6);
  assert.equal(r.survey[0].evidenceSeconds, 90);
  assert.equal(r.survey[0].requiredEvidenceSeconds, 120);
  assert.equal(r.notices.warnings[0].reason, "forecast-failed");
  assert.equal(r.notices.rollout.actualDuration, 300);
  assert.equal(m.prerequisites.evidence, "ambiguous");
  assert.equal(m.prerequisites.altitude.met, false);
  assert.equal(m.prerequisites.relativeSpeed.met, true);
  assert.equal(m.prerequisites.hardware, true);
  assert.notEqual(m.flightStatus, null);
  assert.equal(m.operationReadiness.stage, "approaching");
  assert.equal(P.inspect(P.commander(o), { kind: "survey" }).data.length, 8);
  assert.equal(P.inspect(P.commander(o), { kind: "survey", id: "body-8" }).data[0].status, "unknown");
  assert.equal(r.notices.noEffectiveOrders.count, 5, "the five coasting hulls are must-see");
  assert.equal(r.notices.driftingOrders.count, 0);
  assert.equal(r.contactPicture.currentWindowSeconds, 10);
  assert.equal(r.contactPicture.staleAfterSeconds, 180);
  const bytes = Buffer.byteLength(JSON.stringify(r));
  assert.ok(bytes < 8704, `${bytes} bytes, including idle/drift notices and evidence ages`);
  t.diagnostic(`Combined situation=${bytes} bytes including idle/drift notices and evidence ages; limit=8704.`);
});
test("different layers mean exactly false layer prerequisite and unknown incomparable body geometry", () => {
  const o = observation(); o.own[0].layer = 2;
  const m = P.mission(P.commander(o), o.own[0]);
  assert.equal(m.prerequisites.layer, false);
  assert.equal(m.prerequisites.altitude.met, null);
  assert.equal(m.prerequisites.relativeSpeed.met, null);
  assert.equal(m.geometry.comparable, false);
  assert.equal(m.geometry.range, undefined);
  assert.equal(m.prerequisites.evidence, "ambiguous", "Missing evidence does not hide the wrong-layer condition.");
});
test("timed burns complete in coast, goal legs expose failures and remaining timeout is never called progress", () => {
  const o = observation(), ship = o.own[0];
  ship.flight = { mode: "burn", power: 1, heading: 0, duration: 20, startedAt: 0 };
  assert.equal(P.mission(P.commander(o), ship).flightStatus, "complete-coasting");
  ship.flight = { mode: "sequence", legs: [{ mode: "orbit", bodyId: "body-1", altitude: 80, timeout: 5000 }, { mode: "escape", heading: 1 }] };
  ship.flightProgress = { index: 0, startedAt: 800, status: "running" };
  const m = P.mission(P.commander(o), ship);
  assert.equal(m.goal.elapsed, 100); assert.equal(m.goal.timeout, 5000);
  assert.equal(m.goal.met, false); assert.notEqual(m.flightStatus, "progressing");
  assert.equal(m.ultimateGoal.mode, "escape");
  ship.flightProgress = { ...ship.flightProgress, status: "failed", failure: { code: "GOAL_TIMEOUT", message: "Timed out." } };
  const failed = P.situation(P.commander(o)).ships[0];
  assert.equal(failed.failure.code, "GOAL_TIMEOUT"); assert.equal(failed.activeFlight.mode, "coast");
  ship.flight = { mode: "sequence", legs: [{ mode: "burn", heading: 1, duration: 20, power: 1 }] };
  ship.flightProgress = { index: 0, startedAt: 100, status: "complete" };
  assert.equal(P.mission(P.commander(o), ship).flightStatus, "complete-coasting");
  assert.equal(P.mission(P.commander(o), ship).activeFlight.mode, "coast");
});
test("survey local search/refutation is not a successful pickup and mobile cargo uses loose-capture limits", () => {
  const o = observation();
  o.relic.localSites["body-3"] = { status: "no-relic-found", confirmedAt: 800 };
  o.relic.anchored.bodyEvidence["body-3"] = { status: "no-relic-found", updatedAt: 800 };
  const row = P.inspect(P.commander(o), { kind: "survey", id: "body-3" }).data[0];
  assert.equal(row.status, "no-relic-found"); assert.equal(row.localSearch.confirmedAt, 800);
  const ship = o.own[0]; ship.flight = { mode: "capture", cargoId: "cargo-1" };
  o.contacts.push({ id: "cargo-1", kind: "cargo", layer: 0, x: ship.x + 50, y: 0, vx: -2, vy: 0, epoch: 900 });
  const m = P.mission(P.commander(o), ship);
  assert.equal(m.prerequisites.range.max, 100);
  assert.equal(m.prerequisites.relativeSpeed.max, 1);
  assert.equal(m.prerequisites.coupling.required, 20);
  assert.equal(m.prerequisites.excavation, undefined);
});
test("hidden and undelivered changes cannot change commander projection or receiver-local captain inspection", () => {
  const a = observation(), b = clone(a);
  b.hidden = { relics: ["body-8"], opponents: ["hidden-hull"] };
  b.own[0].receivedIntel = { undelivered: ["never expose duplicated hull store"] };
  assert.deepEqual(P.situation(P.commander(a)), P.situation(P.commander(b)));
  for (const args of [{ kind: "ship", id: "a-1", facet: "full" }, { kind: "survey", facet: "full" },
    { kind: "map" }, { kind: "contact" }]) assert.deepEqual(P.inspect(P.commander(a), args), P.inspect(P.commander(b), args));
  const packet = { time: a.time, own: a.own[0], bodies: a.bodies, contacts: [],
    intelligence: { survey: a.relic, friendly: [{ id: "a-2", epoch: 500 }] },
    standingOrders: Captains.standingOrders(), fleetDirective: { program: Captains.standingOrders() }, events: [] };
  const p = P.captain(packet), first = P.situation(p);
  packet.commanderObservation = b; packet.hiddenWorld = b.hidden;
  assert.deepEqual(P.situation(P.captain(packet)), first);
  assert.equal(first.ships.length, 1);
  assert.throws(() => P.inspect(p, { kind: "ship", id: "a-2" }), { code: "INVALID_COMMAND" });
  assert.deepEqual(P.inspect(p, { kind: "officers", id: "a-1", facet: "directive" }).data, packet.fleetDirective);
});
test("contact picture preserves track identity, epochs, hypotheses and bearing wedges with paged stable regions", () => {
  const o = observation(75);
  o.contacts = Array.from({ length: 200 }, (_, i) => ({ id: `track-${i}`, kind: i % 3 ? "track" : "bearing", layer: i % 3,
    x: i * 20000, y: 0, vx: 1, vy: 0, epoch: 100, deliveredAt: 800, bearing: 1, bearingSigma: .03,
    hypotheses: [{ id: "hypothesis-a" }, { id: "hypothesis-b" }],
    provenance: { evidenceId: `e-${i}`, originId: "received-ally", arrivedAt: 800 } }));
  const view = P.commander(o), r = P.situation(view);
  assert.ok(Buffer.byteLength(JSON.stringify(r)) < 16384);
  assert.equal(r.counts.ships, 75); assert.equal(r.omitted.ships + r.ships.length, 75);
  assert.equal(r.counts.contactHypotheses, 200);
  const bearing = P.inspect(view, { kind: "contact", id: "track-0" }).data[0];
  assert.equal(bearing.wedge.range, null); assert.equal(bearing.wedge.direction, 1);
  assert.equal(bearing.wedge.uncertainty, .03); assert.equal(bearing.epoch, 100);
  assert.deepEqual(bearing.hypotheses, o.contacts[0].hypotheses);
  let args = { kind: "region" }, bins = [];
  do { const page = P.inspect(view, args); bins.push(...page.data); args = page.next; } while (args);
  assert.equal(bins.reduce((n, b) => n + b.count, 0), 200);
  const bucket = P.inspect(view, { kind: "region", id: bins[0].id });
  assert.ok(bucket.data.length > 0);
  const contact = P.inspect(view, { kind: "contact", id: bucket.data[0].id, facet: "full" });
  assert.equal(contact.data[0].provenance.originId, "received-ally");
});
test("tactics rules list a bounded public topic identical across sides and receiver scopes without changing observations", () => {
  const a = observation(), b = observation(2);
  b.side = "b"; b.time = 12345; b.turn = 17;
  b.own = b.own.map(s => ({ ...s, id: s.id.replace("a-", "b-") }));
  b.contacts = [{ id: "PRIVATE_TARGET", kind: "bearing", bearing: .7, epoch: b.time }];
  b.rules = { ...S.RULES, scenario: { id: "skirmish-v2", defenderSide: "b" } };
  b.world = { hidden: "PRIVATE_WORLD" };
  const before = clone([a, b]), view = P.commander(a);
  const guide = P.rules(view, "tactics");
  assert.ok(P.topics.includes("tactics"));
  assert.ok(P.rules(view).topics.includes("tactics"));
  assert.deepEqual(P.rules(P.commander(b), "tactics"), guide);
  const captainGuide = P.rules(P.captain({ ...b, own: b.own[0], intelligence: {} }), "tactics");
  assert.deepEqual(captainGuide.counterplay.slice(0, -1), guide.counterplay.slice(0, -1));
  assert.equal(captainGuide.recipes, undefined);
  assert.deepEqual(P.inspect(view, { kind: "rules", id: "tactics" }).data, guide);
  assert.equal(guide.mechanics.rulesVersion, 21);
  assert.equal(guide.mechanics.jamCeiling, 120);
  assert.equal(guide.mechanics.maxTaskBands, 7);
  assert.match(guide.mechanics.sensing, /excludeFromFusion/);
  const { tournamentV3, ...historical } = guide.evidence;
  assert.equal(tournamentV3.source, "elo-tournament-2026-12-09");
  assert.equal(tournamentV3.originalGames + tournamentV3.postMd1FixReruns, tournamentV3.games);
  assert.equal(tournamentV3.debriefs, 2 * tournamentV3.games);
  assert.deepEqual(Object.keys(historical), ["tournament", "salvoSweep", "liveTrials"]);
  assert.ok(Buffer.byteLength(JSON.stringify(guide)) <= 16384);
  assert.doesNotMatch(JSON.stringify(guide), /PRIVATE_TARGET|PRIVATE_WORLD|jam.?ceiling\W+15\b|6998f610/i);
  assert.deepEqual([a, b], before);
  guide.recipes[0].snippet = "client mutation";
  assert.notEqual(P.rules(view, "tactics").recipes[0].snippet, guide.recipes[0].snippet,
    "A caller cannot rewrite another reader's public guidance.");
});
test("every human and AI skirmish recipe parses as the same real typed command", async () => {
  const guide = P.rules(P.commander(observation()), "tactics");
  const html = await fs.readFile(path.join(__dirname, "../strategy-guide.html"), "utf8");
  const snippets = [...html.matchAll(/<pre data-skirmish-recipe="([^"]+)">([\s\S]*?)<\/pre>/g)];
  assert.ok(snippets.length > 0);
  assert.deepEqual(snippets.map(([_, id]) => id), guide.recipes.map(r => r.id));
  for (const [_, id, json] of snippets) {
    const human = JSON.parse(json), ai = JSON.parse(guide.recipes.find(r => r.id === id).snippet);
    assert.deepEqual(human, ai, id);
    for (const command of [human, ai]) {
      assert.equal(C.validate(command, C.command), command, id);
      assert.equal(C.validate(command, C.wireSchema(C.command)), command, `${id} MCP wire schema`);
    }
  }
});
test("situational-awareness and reserve guide recipes are real typed commands", async () => {
  const html = await fs.readFile(path.join(__dirname, "../strategy-guide.html"), "utf8");
  const snippets = [...html.matchAll(/<pre data-guide-recipe="([^"]+)">([\s\S]*?)<\/pre>/g)];
  assert.deepEqual(snippets.map(([_, id]) => id), ["watch", "half-arcs", "reserve"]);
  for (const [_, id, json] of snippets) {
    const command = JSON.parse(json);
    assert.equal(C.validate(command, C.command), command, id);
    assert.equal(C.validate(command, C.wireSchema(C.command)), command, `${id} MCP wire schema`);
  }
});
test("commander MCP discovers and delivers tactics inline within ResultStore bounds without issuing orders", async t => {
  const f = await controllerFixture(t), before = clone(f.current);
  let checked = false;
  const result = await playerRuntime(f.controller, { request: f.request, provider: { async run({ tools }) {
    assert.ok(tools.get_rules.inputSchema.properties.topic.enum.includes("tactics"));
    assert.match(tools.get_rules.description, /tactics/);
    const store = new ResultStore(), bridge = await serveTools(tools, AbortSignal.timeout(5000), 8, store);
    try {
      const response = await fetch(bridge.config.url, { method: "POST",
        headers: { ...bridge.config.headers, "Content-Type": "application/json" },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call",
          params: { name: "get_rules", arguments: { topic: "tactics" } } }) });
      const body = await response.json(), delivered = JSON.parse(body.result.content[0].text);
      assert.equal(body.result.isError, undefined);
      assert.equal(delivered.compacted, undefined);
      assert.ok(delivered.sections.includes("recipes"));
      assert.ok(Buffer.byteLength(body.result.content[0].text) <= 3072);
      const focused = await tools.get_rules.call({ topic: "tactics", subtopic: "recipes" });
      assert.equal(focused.data.total, P.rules(P.commander(f.current), "tactics").recipes.length);
      assert.ok(Buffer.byteLength(JSON.stringify(focused)) <= 3072);
      assert.equal(store.stats().pagedResults, 0);
      checked = true;
    } finally { await bridge.close(); }
    return {};
  } } }).step();
  assert.equal(checked, true, JSON.stringify(result.lastError));
  assert.equal(f.submitted, null);
  assert.deepEqual(f.current, before);
});
test("commander MCP delivers consolidated contact gates inline with snapshot-bound receiver paging", async t => {
  const o = observation(1), ship = o.own[0], laser = { id: "laser-g8-mcp", type: "laser", hp: 10, mission: { enabled: true, mode: "track", targetId: "local-64" } };
  ship.inventory.push(laser);
  o.contacts = [{ id: "local-64", aliases: ["old-61"], ownerId: ship.id, kind: "track", layer: ship.layer,
    x: ship.x + 100, y: ship.y, epoch: o.time, measurementEpoch: o.time - 1, deliveredAt: o.time,
    positionSigma: 1, velocitySigma: .1, fireControl: { evaluatedAt: o.time, eligible: true, reasons: [],
      standing: { evaluatedAt: o.time, eligible: true, batteries: [{ eligible: true, reasons: [], moduleIds: [laser.id], laneClearance: "clear" }] } } }];
  const f = await controllerFixture(t, o);
  let checked = false;
  await playerRuntime(f.controller, { request: f.request, provider: { async run({ tools }) {
    assert.ok(tools.inspect.inputSchema.anyOf.some(branch => branch.properties?.facet?.enum?.includes("fire-control") ||
      branch.properties?.facet?.$ref));
    const store = new ResultStore(), bridge = await serveTools(tools, AbortSignal.timeout(5000), 3, store);
    try {
      const response = await fetch(bridge.config.url, { method: "POST", headers: { ...bridge.config.headers, "Content-Type": "application/json" },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "inspect",
          arguments: { kind: "contact", id: "old-61", shipId: ship.id, facet: "fire-control" } } }) });
      const body = await response.json(), text = body.result.content[0].text, delivered = JSON.parse(text);
      assert.equal(body.result.isError, undefined);
      assert.equal(delivered.compacted, undefined);
      assert.equal(delivered.data.rows[0].localId, "local-64");
      assert.equal(delivered.data.rows[0].current.status, "eligible");
      assert.equal(delivered.data.rows[0].evidence.age, 1);
      const audit = await tools.inspect.call({ kind: "contact", id: "old-61", shipId: ship.id, facet: "audit" });
      assert.equal(audit.data.rows[0].localId, "local-64");
      assert.equal(audit.data.rows[0].evidence.age, 1);
      assert.equal(audit.data.rows[0].current, "eligible");
      assert.ok(Buffer.byteLength(text) <= 16384);
      assert.equal(store.stats().pagedResults, 0);
      checked = true;
    } finally { await bridge.close(); }
    return {};
  } } }).step();
  assert.equal(checked, true);
  assert.equal(f.submitted, null);
});
test("typed schemas preserve every engine flight field and reject unknown fields, nested bad types and missing goal timeouts", () => {
  for (const [mode, fields] of Object.entries(S.flightFields)) {
    const variants = C.flight.oneOf.filter(s => s.properties.mode.const === mode);
    assert.ok(variants.length, mode);
    assert.deepEqual([...new Set(variants.flatMap(s => Object.keys(s.properties)))].filter(k => k !== "mode").sort(),
      [...fields, ...(mode === "strike" ? ["coastSeconds"] : mode === "station" ? ["brakeFirst"] : [])].sort(), mode);
  }
  const flights = [
    { mode: "coast" }, { mode: "burn", heading: 1, power: .5, duration: 60 }, { mode: "escape", heading: 2 },
    { mode: "orbit", bodyId: "body-1" }, { mode: "rendezvous", shipId: "a-2" },
    { mode: "capture", bodyId: "body-1", moduleId: "a-1:capture-1" },
    { mode: "intercept", contactId: "received-1", profile: "least-time", horizon: 500, range: 100 },
    { mode: "strike", contactId: "received-1", horizon: 180 },
    { mode: "waypoint", layer: 2, point: { x: 0, y: 1, vx: 2, vy: 3, layer: 2 } },
    { mode: "translate", nodeId: "public-gate", toLayer: 1 }, { mode: "crash-translate", toLayer: 0 },
    { mode: "breach-intercept", contactId: "received-1", leadSeconds: 2, armRange: 100 },
    { mode: "sequence", legs: [{ mode: "orbit", bodyId: "body-1", timeout: 600 }, { mode: "coast" }] },
  ];
  for (const f of flights) {
    assert.equal(C.validate(f, C.flight), f);
    assert.equal(C.validate(f, C.wireSchema(C.flight)), f);
    assert.throws(() => C.validate({ ...f, bogus: true }, C.flight), { code: "INVALID_COMMAND" });
  }
  assert.throws(() => C.validate({ mode: "waypoint", point: { x: "0", y: 0, vx: 0, vy: 0 } }, C.flight),
    e => e.issues.some(i => i.path === "input.point.x"));
  assert.throws(() => C.validate({ mode: "sequence", legs: [{ mode: "orbit", bodyId: "body-1" }] }, C.flight),
    e => e.issues.some(i => i.path === "input.legs[0].timeout"));
  assert.throws(() => C.validate({ mode: "teleport" }, C.flight), { code: "INVALID_COMMAND" });
});
test("typed advanced command covers unified topology, capture cancellation, continuation and standing systems", () => {
  const w = S.create(1573), plan = S.initialPlan("a", w.entryBearings.a, w.arrival);
  C.validate(plan, C.deployment);
  const command = { duration: 600, continueWindows: 6, reconfigure: [
    { kind: "separate", shipId: "a-1", moduleIds: ["a-1:drive-1"], childId: "a-child" },
    { kind: "dock", shipId: "a-1", targetId: "a-2", moduleIds: ["a-1:laser-1"] },
    { kind: "dock", shipId: "a-child", targetId: "a-2" }, { kind: "cancel-dock", shipId: "a-1" },
  ], groups: [{ shipIds: ["a-1"], moduleMissions: { "a-1:capture-1": null },
    systems: Object.fromEntries(["sensor", "shield", "deceiver", "laser"].map(key => [key, plan.ships[0].systems[key]])) }] };
  C.validate(command, C.command);
  C.validate({ groups: [{ shipIds: ["a-1"],
    systems: { laser: { firePolicy: "eliminate", mode: "track", targetId: "received", targetIds: ["received", "alternate"] }, shield: { strategy: "sync-closed", syncSystem: "laser" },
      deceiver: { effect: "conceal", concealBands: ["drive"], projectBands: ["shield"] }, sensor: { groups: [{ id: "narrow", name: "Narrow", moduleIds: ["sensor-1"],
        mode: "fixed", heading: 1, width: .8, active: true, policy: "precision", focusWidth: .4,
        schedule: { period: 2, duty: 1, phase: 0 } }] } } }] }, C.command);
  assert.throws(() => C.validate({ ...command, continueWindows: 7 }, C.command), { code: "INVALID_COMMAND" });
  assert.throws(() => C.validate({ groups: [{ shipIds: ["a-1"], systems: { laser: { firePolicy: "always" } } }] }, C.command), { code: "INVALID_COMMAND" });
  C.validate({ groups: [{ shipIds: ["a-1"], systems: { laser: { targetIds: null } } }] }, C.command);
  assert.throws(() => C.validate({ groups: [{ shipIds: ["a-1"], systems: { laser: { targetIds: ["same", "same"] } } }] }, C.command), { code: "INVALID_COMMAND" });
  assert.throws(() => C.validate({ groups: [{ shipIds: ["a-1"], systems: { sensor: { active: "yes" } } }] }, C.command), { code: "INVALID_COMMAND" });
});
test("draft priority edits clear inherited laser lists but preserve explicitly supplied invalid lists for validation", () => {
  const mission = { mode: "track", targetId: "a", targetIds: ["a", "b"] };
  const base = { phase: "orders", turn: 2, command: { groups: [{ shipIds: ["a-1"],
    systems: { laser: mission }, moduleMissions: { laser: mission } }] } };
  const edit = patch => C.compose(base, { shipId: "a-1", patch }).command.groups[0];
  assert.equal(edit({ systems: { laser: { targetId: "b" } } }).systems.laser.targetIds, null);
  assert.equal(edit({ systems: { laser: { mode: "auto" } } }).systems.laser.targetIds, null);
  assert.equal(edit({ moduleMissions: { laser: { targetId: "b" } } }).moduleMissions.laser.targetIds, null);
  assert.deepEqual(edit({ systems: { laser: { enabled: false } } }).systems.laser.targetIds, ["a", "b"]);
  assert.deepEqual(edit({ systems: { laser: { targetId: "b", targetIds: ["a", "b"] } } }).systems.laser.targetIds,
    ["a", "b"], "physical validation, not composition, rejects a mismatched primary");
  assert.deepEqual(base.command.groups[0].systems.laser.targetIds, ["a", "b"]);
});
test("draft composition is transactional, per-ship and preserves unpatched flight and system clocks", () => {
  const base = { phase: "orders", turn: 2, command: { groups: [
    { shipIds: ["a-1", "a-2"], flight: { mode: "burn", heading: 0, power: .4, duration: 20 } }] } };
  const snapshot = clone(base);
  const a = C.compose(base, { shipId: "a-1", patch: { systems: { sensor: { active: false } } } });
  assert.deepEqual(base, snapshot);
  assert.equal(a.command.groups.length, 2);
  assert.equal(a.command.groups[0].shipIds[0], "a-2");
  const b = C.compose(a, { shipId: "a-1", patch: { systems: { sensor: { width: .8 } }, moduleMissions: { "capture-1": null } } });
  assert.deepEqual(b.command.groups.find(g => g.shipIds.includes("a-1")).systems.sensor, { active: false, width: .8 });
  assert.deepEqual(b.command.groups[0].flight, snapshot.command.groups[0].flight);
  const empty = C.compose({ phase: "orders", turn: 2, command: { groups: [] } }, { shipId: "a-1", patch: { systems: { sensor: { active: false } } } });
  assert.equal(empty.command.groups[0].flight, undefined, "System edits must not inject or restart a standing flight.");
  assert.throws(() => C.compose(empty, { shipId: "a-1", patch: { systems: { sensor: { active: 3 } } } }), { code: "INVALID_COMMAND" });
  assert.equal(empty.command.groups[0].systems.sensor.active, false);
});
test("actual MCP delivery keeps six-ship cues inline and bounds large results without conversation admission", async t => {
  const context = new ResultStore();
  const controller = new AbortController(), value = P.situation(P.commander(observation()));
  const bridge = await serveTools({ situation: { resultBytes: 16384, inputSchema: C.object(), call: async () => value } }, controller.signal, 3, context);
  t.after(() => bridge.close());
  const response = await fetch(bridge.config.url, { method: "POST", headers: {
    "Content-Type": "application/json", Authorization: bridge.config.headers.Authorization,
  }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "situation", arguments: {} } }) });
  const body = await response.json(), delivered = JSON.parse(body.result.content[0].text);
  assert.equal(delivered.compacted, undefined);
  assert.equal(delivered.ships.length, 6);
  assert.equal(delivered.notices.warnings[0].type, "captain-attention");
  assert.equal(delivered.survey[0].evidenceSeconds, 90);
  assert.equal(context.stats().pagedResults, 0);
  for (let i = 0; i < 100; i++) assert.deepEqual(context.publish(value, 16384), value);
  assert.equal(context.stats().nativeManaged, true);
  const large = context.publish({ values: Array.from({ length: 2000 }, (_, i) => ({ id: i, evidence: "delivered" })) }, 16384);
  assert.equal(large.compacted, true);
  assert.ok(Buffer.byteLength(JSON.stringify(large)) <= 16384);
  assert.equal(context.readResult({ resultId: large.resultId, path: ["values", "1999"] }).items[0].value, 1999);
  assert.throws(() => context.publish(value, 1000000), { code: "CAPTAIN_CONFIGURATION" });
});
for (const toolName of ["orders", "seal_draft"]) test(`accepted ${toolName} publishes every hull's standing task even when the exact result needs pages`, async t => {
  const o = observation(14);
  for (const ship of o.own) ship.flight = { mode: "coast", startedAt: 0 };
  o.own[0].flight = { mode: "orbit", bodyId: "body-1" };
  delete o.own.at(-1).flight;
  o.hiddenWorld = { ships: [{ id: "HIDDEN_OPPONENT" }] };
  const f = await controllerFixture(t, o), context = new ResultStore();
  await playerRuntime(f.controller, { request: async (url, options) => {
    if (url.endsWith("/orders")) f.current.ownPending = JSON.parse(options.body).command;
    return f.request(url, options);
  }, provider: { async run({ tools }) {
    let args = { turn: o.turn, command: { continue: o.own.map(s => s.id) } };
    if (toolName === "seal_draft") {
      const { snapshotId } = await tools.situation.call({});
      const draft = await tools.draft_edit.call({ snapshotId });
      await tools.validate_draft.call({ draftId: draft.draftId, snapshotId });
      args = { draftId: draft.draftId, snapshotId };
    }
    const bridge = await serveTools({ [toolName]: tools[toolName] }, new AbortController().signal, 2, context);
    try {
      const response = await fetch(bridge.config.url, { method: "POST",
        headers: { "Content-Type": "application/json", Authorization: bridge.config.headers.Authorization },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call",
          params: { name: toolName, arguments: args } }) });
      const body = await response.json(), result = JSON.parse(body.result.content[0].text);
      assert.equal(result.compacted, true);
      assert.ok(Buffer.byteLength(JSON.stringify(result)) <= 4096);
      assert.equal(result.orderStatus.total, 14);
      assert.equal(result.orderStatus.rows.length, 14);
      assert.equal(result.orderStatus.idle, 12);
      assert.equal(result.orderStatus.noOrder, 1);
      assert.equal(result.orderStatus.omitted, 0);
      assert.equal(result.orderStatus.rows[0][1], "no-order");
      assert.equal(result.orderStatus.rows.at(-1)[1], "active");
      assert.ok(result.orderStatus.rows.every(r => r[4] === "continue"));
      assert.match(result.decisionLifecycle, /Accepted whole decision/);
      assert.doesNotMatch(JSON.stringify(result), /HIDDEN_OPPONENT/);
      const exact = context.readResult({ resultId: result.resultId, path: ["orderStatus", "rows", "13"] });
      assert.equal(exact.items[0].value, "a-1");
    } finally { await bridge.close(); }
    return {};
  } } }).step();
});
test("briefing-only orders address hulls without showing staged text as installed", () => {
  const o = observation(2), [briefed, empty] = o.own;
  briefed.captain = { program: { ...Captains.standingOrders(), briefing: "Old brief." } };
  const briefing = "New brief: report gaps in coverage.";
  const command = { groups: [{ shipIds: [briefed.id], briefing }, { shipIds: [empty.id], systems: {} }] };
  const view = P.commander(o), rows = P.orderStatus(view, command).rows;
  const coverage = require("../play-commands.js").orderCoverage(view.own, command, view.time);
  assert.equal(coverage.addressed, 1);
  assert.deepEqual(rows.find(r => r[0] === briefed.id).slice(4, 6), ["new-order", "draft: flight unchanged; briefing"]);
  assert.equal(rows.find(r => r[0] === empty.id)[4], "unaddressed");
  const req = { kind: "officers", id: briefed.id };
  const status = P.inspect(view, { ...req, facet: "summary" }, { command }).data;
  assert.equal(status.briefing.text, "Old brief.");
  assert.equal(status.drafted.briefing, briefing);
  const policy = P.inspect(view, { ...req, facet: "policy-detail" }, { command }).data;
  assert.equal(policy.installed.briefing, "Old brief.");
  assert.equal(policy.draft.briefing, briefing);
  const effective = P.inspect(view, { kind: "ship", id: briefed.id, facet: "effective-captain" }, { command }).data;
  assert.equal(effective.status, "staged");
  assert.equal(effective.directive.briefing, briefing);
  assert.equal(effective.directive.source.kind, "default", "A brief does not take ownership of policy.");
});
test("officer policy detail describes a named MD-1 doctrine switch without treating it as an order patch", () => {
  const o = observation(1), ship = o.own[0];
  const description = "Switch the sensor to passive when its watch sector is clear.";
  ship.inventory.push({ id: "a-1:sensor-1", type: "sensor", hp: 10 });
  ship.captain = { program: require("../captain-orders.js").compile({
    doctrine: "keep",
    doctrines: [{ id: "keep", source: "s => s.hold()" },
      { id: "listen", description, source: "s => ({systems:{sensor:{active:false}}})" }],
    watch: { options: [{ id: "listen", label: "Listen", chooseWhen: "The watch sector is clear.", doctrine: "listen" }] },
  }, ship) };
  const { installed } = P.inspect(P.commander(o), { kind: "officers", id: ship.id, facet: "policy-detail" }).data;
  const [option] = installed.md1.options;
  assert.equal(option.doctrine, "listen");
  assert.deepEqual(option.effects, { switchTo: "listen", description, symbolic: true });
  assert.equal(option.template, undefined);
});
test("oversized order indexes explicitly count omitted idle hulls and retain lossless rows at both publication bounds", () => {
  const o = observation(300);
  for (const ship of o.own) ship.flight = { mode: "coast", startedAt: 0 };
  const view = P.commander(o), value = { snapshotId: P.snapshot(view), orderStatus: P.orderStatus(view),
    detail: "evidence".repeat(10000) };
  assert.deepEqual(P.orderStatus(view, null), value.orderStatus, "Unsealed observations may supply ownPending:null.");
  for (const limit of [4096, 16384]) {
    const context = new ResultStore(), result = context.publish(value, limit, P.situationSummary(value, limit));
    assert.ok(Buffer.byteLength(JSON.stringify(result)) <= limit);
    assert.equal(result.orderStatus.total, 300);
    assert.equal(result.orderStatus.rows.length + result.orderStatus.omitted, 300);
    assert.equal(result.orderStatus.omittedIdle, result.orderStatus.omitted);
    const restored = new ResultStore({ results: [...context.results] });
    const rows = result.orderStatus.rows.slice();
    let offset = result.details.orderRows.offset;
    while (offset !== null) {
      const page = restored.readResult({ resultId: result.resultId, path: result.details.orderRows.path, offset, limit: 12 });
      assert.ok(Buffer.byteLength(JSON.stringify(page)) <= 4096);
      rows.push(...page.items.map(i => i.value)); offset = page.nextOffset;
    }
    assert.deepEqual(rows, value.orderStatus.rows);
  }
});
test("deployment settings and assembly errors identify the exact ship, field, limits and correction", () => {
  const w = S.create(1573, 12), plan = S.observe(w, "a").plan, before = clone(plan);
  plan.ships[0].systems.navigation.duration = 600;
  plan.ships[0].systems.laser.priority = "unknown";
  assert.throws(() => S.validateDeployment(w, "a", plan), error => {
    const duration = error.issues.find(i => i.field === "duration"), priority = error.issues.find(i => i.field === "priority");
    assert.equal(duration.shipId, plan.ships[0].id);
    assert.equal(duration.path, "plan.ships[0].systems.navigation.duration");
    assert.equal(duration.actual, 600); assert.equal(duration.min, 0); assert.equal(duration.max, 120);
    assert.match(duration.recovery, /standing burn setting, not the rollout duration/);
    assert.equal(priority.actual, "unknown");
    assert.deepEqual(priority.alternatives, ["time-to-impact", "nearest", "threat-utility"]);
    assert.match(priority.recovery, /systems.laser.priority/);
    return true;
  });
  const malformed = clone(before); malformed.ships[0].modules.drive = -1;
  assert.throws(() => S.validateDeployment(w, "a", malformed), error =>
    error.issues.some(i => i.shipId === malformed.ships[0].id && i.path === "plan.ships[0].modules.drive" &&
      i.actual === -1 && i.min === 0 && i.integer && i.recovery));
  const grouped = clone(before), ship = grouped.ships[0];
  ship.systems.sensor.groups = [{ ...clone(ship.systems.sensor), id: "survey", name: "Survey",
    moduleIds: [`${ship.id}:sensor-1`], policy: "coverage", focusWidth: .05,
    schedule: { period: 2, duty: 2, phase: 0 } }];
  assert.throws(() => S.validateDeployment(w, "a", grouped), error =>
    error.issues.some(i => i.path === "plan.ships[0].systems.sensor.groups[0].schedule.duty" &&
      i.actual === 2 && i.min === 0 && i.max === 1 && i.shipId === ship.id && i.recovery));
  ship.systems.sensor.groups[0].schedule.duty = 1;
  ship.systems.sensor.groups[0].moduleIds = ["not-installed"];
  assert.throws(() => S.validateDeployment(w, "a", grouped), error =>
    error.issues.some(i => i.path === "plan.ships[0].systems.sensor.groups[0].moduleIds" &&
      i.actual === "not-installed" && i.alternatives.includes(`${ship.id}:sensor-1`) && i.shipId === ship.id));
  assert.equal(S.validateDeployment(w, "a", before).valid, true);
  assert.deepEqual(w.plans.a, null, "Rejected validation never seals or modifies the fleet.");
});
async function controllerFixture(t, initial = observation()) {
  const dir = await fs.mkdtemp(path.join(process.cwd(), ".decision-interface-test-"));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const playerFile = path.join(dir, "own.json"), controller = path.join(dir, "controller");
  await atomicJSON(playerFile, { url: "http://127.0.0.1:12345", matchId: initial.matchId, side: "a", token: "own-test-capability" });
  await initialize({ dir: controller, playerFile, model: "test" });
  if (initial.phase === "planning" && initial.turn > 0) {
    const file = path.join(controller, "state.json");
    const state = await readJSON(file);
    await atomicJSON(file, { ...state, metrics: { decisions: 1 } });
  }
  let current = clone(initial), submitted = null;
  const request = async (url, options) => {
    if (options.method === "GET") return Response.json(current);
    if (url.endsWith("/validate")) return Response.json({ valid: true });
    if (url.endsWith("/orders")) {
      submitted = JSON.parse(options.body); current.submitted = true; return Response.json(current);
    }
    assert.fail("Unexpected mutation " + url);
  };
  return { controller, request, get current() { return current; }, get submitted() { return submitted; } };
}
test("G39 accepted sealing returns only a compact exact mutation receipt even with a huge post-acceptance observation", async t => {
  const f = await controllerFixture(t); let checked = false, responseBytes;
  const request = async (url, options) => {
    const result = await f.request(url, options);
    if (!url.endsWith("/orders")) return result;
    const accepted = await result.json();
    return Response.json({ ...accepted, events: Array.from({ length: 3000 }, (_, i) =>
      ({ type: "combat-fire", shipId: "a-1", at: accepted.time, contactId: `local-${i}` })) });
  };
  const runtime = await playerRuntime(f.controller, { request, provider: { async run({ tools }) {
    const snapshotId = (await tools.situation.call({})).snapshotId;
    const draftId = (await tools.draft_edit.call({ snapshotId, continue: f.current.own.map(s => s.id) })).draftId;
    const response = await tools.seal_draft.call({ snapshotId, draftId, validate: true });
    assert.equal(response.accepted, true);
    assert.equal(response.acceptedReceipt.accepted, true);
    assert.equal(response.acceptedReceipt.action, "orders");
    assert.equal(response.acceptedReceipt.turn, f.submitted.turn);
    assert.match(response.acceptedReceipt.hash, /^[a-f0-9]{64}$/);
    assert.equal(response.orderStatus, undefined);
    assert.equal(response.events, undefined);
    responseBytes = Buffer.byteLength(JSON.stringify(response));
    assert.ok(responseBytes < 1024);
    checked = true;
    return {};
  } } }).step();
  assert.equal(checked, true, JSON.stringify(runtime.lastError));
  assert.equal(runtime.phase, "waiting");
  t.diagnostic(`Accepted large-observation seal receipt: ${responseBytes} bytes.`);
});
test("G38 crisis retains exact guided intervention clocks across reconnect and rejects a changed draft's ETA", async t => {
  const initial = observation(); initial.time = 144.25;
  const selected = initial.own[0];
  selected.inventory.push({ id: "empty-bank", type: "shield", hp: 35, shieldCharge: 0 });
  const f = await controllerFixture(t, initial), forecast = { start: 144.25, horizon: 400,
    paths: [{ id: selected.id, status: "running", points: [
      { time: 144.25, x: 0, y: 0, vx: 0, vy: 0, layer: 0 },
      { time: 544.25, x: 0, y: 0, vx: 0, vy: 0, layer: 0 }],
    phases: { arrival: { at: 393.45, status: "forecast", goal: "orbit" } },
    arrival: { rated: { at: 344.23 }, emergency: { at: 393.45 } } }] };
  const request = (url, options) => url.endsWith("/preview") ? Promise.resolve(Response.json(forecast)) : f.request(url, options);
  let snapshotId, draftId, firstChecked = false, reloadChecked = false, clock = Date.now();
  const first = await playerRuntime(f.controller, { request, now: () => clock, provider: { async run({ tools }) {
    snapshotId = (await tools.situation.call({})).snapshotId;
    draftId = (await tools.draft_edit.call({ snapshotId, shipId: selected.id,
      patch: { flight: { mode: "orbit", bodyId: "planet-4-moon-1", altitude: 10, emergencyPower: true } } })).draftId;
    await tools.preview_draft.call({ snapshotId, draftId, horizon: 400 });
    const result = await tools.inspect.call({ kind: "ship", id: selected.id, facet: "crisis" });
    assert.equal(result.data.route.assessed[0].goalAt, 393.45);
    assert.equal(result.data.urgency.intervention.at, 393.45);
    assert.match(result.data.urgency.intervention.kind, /protection unassessed/);
    firstChecked = true;
    throw Object.assign(new Error("Disconnect"), { code: "CAPTAIN_TRANSPORT" });
  } } }).step();
  assert.equal(firstChecked, true, JSON.stringify(first.lastError));
  clock += 60000;
  const second = await playerRuntime(f.controller, { request, now: () => clock, provider: { async run({ tools }) {
    assert.equal((await tools.inspect.call({ kind: "ship", id: selected.id, facet: "crisis" })).data.route.assessed[0].goalAt, 393.45);
    await tools.draft_edit.call({ snapshotId, draftId, shipId: selected.id, patch: { systems: { sensor: { active: false } } } });
    const changed = await tools.inspect.call({ kind: "ship", id: selected.id, facet: "crisis" });
    assert.equal(changed.data.route.assessed.length, 0);
    assert.equal(changed.data.urgency.intervention.at, undefined);
    reloadChecked = true;
    return {};
  } } }).step();
  assert.equal(reloadChecked, true, JSON.stringify(second.lastError));
});
test("G28 exact local captain schema errors remain discoverable across controller reload without changing the draft", async t => {
  const f = await controllerFixture(t);
  let original, draftId;
  await playerRuntime(f.controller, { request: f.request, provider: { async run({ tools }) {
    const snapshotId = (await tools.situation.call({})).snapshotId;
    draftId = (await tools.draft_edit.call({ snapshotId, shipId: "a-1", patch: { flight: { mode: "coast" } } })).draftId;
    try {
      await tools.set_captain_orders.call({ snapshotId, draftId, shipIds: ["a-1"], preset: "evade-on-fire",
        params: { return: { quietSeconds: 15, maxAwaySeconds: 60, maxObjectiveDelaySeconds: 120 } } });
      assert.fail("unsupported return must be rejected");
    } catch (error) {
      assert.match(error.message, /evade-on-fire does not accept return/);
      original = { message: error.message, issues: clone(error.issues) };
    }
    const recovery = await tools.recovery_status.call({});
    assert.equal(recovery.captainRejection.message, original.message);
    assert.deepEqual(recovery.captainRejection.issues, original.issues);
    assert.equal(recovery.captainRejection.draftId, draftId);
    assert.equal((await tools.situation.call({})).captainRejection.next.tool, "recovery_status");
  } } }).step();
  await playerRuntime(f.controller, { request: f.request, provider: { async run({ tools }) {
    const recovery = await tools.recovery_status.call({});
    assert.equal(recovery.captainRejection.message, original.message);
    assert.deepEqual(recovery.captainRejection.issues, original.issues);
    assert.equal((await tools.read_draft.call({ draftId })).draftId, draftId);
  } } }).step();
  assert.equal(f.submitted, null);
});
test("editing a contact watch briefing updates intent without reinstalling its policy", () => {
  const { compileContactWatch } = require("../captain-orders.js");
  const ship = { id: "watch-hull", inventory: ["drive", "sensor", "laser", "shield"].map((type, i) =>
    ({ id: `watch-module-${i}`, type, hp: 10 })) };
  const program = compileContactWatch(ship);
  ship.captain = { program, revision: 1, fleetDirective: { program } };
  const briefing = "Guard the flank. Range east. Break west after 20% hull damage.";
  const result = C.effectiveCaptainDirective(ship, { briefing }, 68);
  assert.equal(result.policyChanged, false);
  assert.equal(result.briefingChanged, true);
  assert.equal(result.directive.program.briefing, briefing);
  assert.equal(result.program.watch, program.watch);
  assert.deepEqual(result.program.authority.systems, ["shield", "sensor"]);
  assert.deepEqual(result.program.responses.map(r => r.id), ["shield-on-fire", "shield-on-damage"]);
});

test("set_captain_orders atomically composes group drafts, checks hardware and requires ordinary validation/sealing", async t => {
  const initial = observation(2);
  for (const ship of initial.own) ship.captain = { program: Captains.standingOrders(), revision: 0 };
  const f = await controllerFixture(t, initial);
  let checked = false, problem;
  const result = await playerRuntime(f.controller, { request: f.request, provider: { async run({ tools }) {
    try {
      assert.ok(gameplayToolNames.includes("open_program_editor"));
      assert.equal(deploymentToolNames.includes("open_program_editor"), false);
      const { snapshotId } = await tools.situation.call({});
      const d = await tools.draft_edit.call({ snapshotId, shipId: "a-1",
        patch: { flight: { mode: "burn", heading: 1, power: .5, duration: 60 } } });
      const text = "Keep excavating.\n  Break off if received fire makes it unsafe. ";
      const next = await tools.set_captain_orders.call({ snapshotId, ships: ["a-1", "a-2"], orders: text, watch: {
        options: [{ id: "evade", label: "Evade", chooseWhen: "A delivered enemy threatens excavation",
          action: { verb: "evade", from: "nearestContact", seconds: 20 } }],
        wakeWhen: [{ id: "beam", condition: { type: "incoming-beams" } }],
      } });
      assert.equal(next.draftId, d.draftId);
      assert.equal(f.submitted, null);
      const exact = await tools.read_draft.call({ draftId: next.draftId, shipId: "a-1", facet: "input" });
      assert.equal(exact.patch.captain.orders, text);
      assert.equal(exact.patch.flight.mode, "burn", "Captain edits preserve already-staged flight.");
      await assert.rejects(tools.seal_draft.call({ draftId: next.draftId, snapshotId }),
        e => e.code === "INVALID_COMMAND" && e.issues[0].code === "DRAFT_NOT_VALIDATED");
      await assert.rejects(tools.set_captain_orders.call({ snapshotId, ships: ["a-1", "a-2"], orders: "Attack",
        preset: "strike", params: { contactId: "received" } }), e => e.code === "INVALID_COMMAND" && e.issues[0].path === "authority.systems");
      const unchanged = await tools.read_draft.call({ draftId: next.draftId, shipId: "a-1", facet: "input" });
      assert.deepEqual(unchanged, exact);
      const status = await tools.inspect.call({ kind: "officers", id: "a-1" });
      assert.equal(status.data.installed, "core-only");
      assert.equal(status.data.drafted.watch, true);
      assert.equal(f.current.own[0].captain.program.watch, undefined);
      await tools.validate_draft.call({ draftId: next.draftId, snapshotId });
      checked = true;
      await tools.seal_draft.call({ draftId: next.draftId, snapshotId });
      return {};
    } catch (error) { problem = error; throw error; }
  } } }).step();
  if (problem) throw problem;
  assert.equal(checked, true);
  assert.equal(result.phase, "waiting", JSON.stringify(result));
  assert.deepEqual(f.submitted.command.groups.map(g => g.captain.orders), [
    "Keep excavating.\n  Break off if received fire makes it unsafe. ", "Keep excavating.\n  Break off if received fire makes it unsafe. "]);
  const brief = P.situation(P.commander(initial));
  assert.equal(brief.ships[0].captain.installed, "core-only");
  assert.equal(brief.ships[0].captain.routing.installed, "deterministic");
});
test("G14 regression: editing a captain program keeps the installed watch unless removal is explicit and reviewed", async t => {
  const initial = observation(2);
  for (const ship of initial.own) ship.captain = { program: Captains.standingOrders(), revision: 0 };
  const f = await controllerFixture(t, initial);
  let problem;
  await playerRuntime(f.controller, { request: f.request, provider: { async run({ tools }) {
    try {
      const { snapshotId } = await tools.situation.call({});
      const staged = await tools.set_captain_orders.call({ snapshotId, ships: ["a-1"], orders: "Hold the site.", watch: {
        options: [{ id: "evade", label: "Evade", chooseWhen: "A delivered enemy threatens us",
          action: { verb: "evade", from: "nearestContact", seconds: 20 } }],
        wakeWhen: [{ id: "beam", condition: { type: "incoming-beams" } }],
      } });
      const installed = (await tools.read_draft.call({ draftId: staged.draftId, shipId: "a-1", facet: "input" })).patch.captain;
      assert.ok(installed.watch);
      f.current.own[0].captain = { program: installed, revision: 1 };
      const { watch, ...displayed } = installed;
      const copy = await tools.draft_edit.call({ snapshotId, reset: true, shipId: "a-1",
        patch: { captain: { ...displayed, orders: "Hold the site; report damage." } } });
      const kept = (await tools.read_draft.call({ draftId: copy.draftId, shipId: "a-1", facet: "input" })).patch.captain;
      assert.deepEqual(kept.watch, installed.watch, "An omitted watch is preserved, not silently erased.");
      assert.equal(kept.orders, "Hold the site; report damage.");
      await tools.draft_edit.call({ snapshotId, continue: ["a-2"] });
      let review = await tools.validate_draft.call({ draftId: copy.draftId, snapshotId });
      assert.equal(review.warnings.some(w => w.code === "CAPTAIN_STANDING_REMOVED"), false);
      await tools.draft_edit.call({ snapshotId, shipId: "a-1", patch: { captain: { ...displayed, watch: null } } });
      review = await tools.validate_draft.call({ draftId: copy.draftId, snapshotId });
      const removed = review.warnings.find(w => w.code === "CAPTAIN_STANDING_REMOVED");
      assert.ok(removed, JSON.stringify(review));
      assert.equal(removed.shipId, "a-1");
      assert.deepEqual(removed.removed, { options: ["evade"], wakeWhen: ["beam"], responses: [] });
      assert.match(removed.message, /a-1/); assert.ok(removed.recovery);
      await tools.set_captain_orders.call({ snapshotId, ships: ["a-1"], orders: "Plain orders." });
      review = await tools.validate_draft.call({ draftId: copy.draftId, snapshotId });
      assert.ok(review.warnings.some(w => w.code === "CAPTAIN_STANDING_REMOVED" && w.shipId === "a-1"),
        "Explicit replacement without options is allowed but reviewed.");
      return {};
    } catch (error) { problem = error; throw error; }
  } } }).step();
  if (problem) throw problem;
});
test("G15 regression: stage an oversized watch, then reject at submission validation with its actual budget", async t => {
  const world = S.create(1573, 125, { decisionCadence: "fixed-planning" });
  for (const side of ["a", "b"]) {
    const plan = S.initialPlan(side, world.entryBearings[side], world.arrival);
    plan.speed = 0; plan.ships = plan.ships.slice(0, 1);
    plan.ships[0].modules = { drive: 2, sensor: 1 };
    S.deploy(world, side, plan);
  }
  const initial = { ...observation(1), own: world.ships.filter(ship => ship.side === "a") };
  const f = await controllerFixture(t, initial);
  let problem, validated = 0;
  const request = async (url, options) => {
    if (!url.endsWith("/validate")) return f.request(url, options);
    validated++;
    try { return Response.json(S.validateSubmission(world, "a", JSON.parse(options.body).command)); }
    catch (error) {
      if (error.code !== "INVALID_COMMAND") throw error;
      return Response.json({ code: error.code, error: error.message, issues: error.issues }, { status: 400 });
    }
  };
  await playerRuntime(f.controller, { request, provider: { async run({ tools }) {
    try {
      const { snapshotId } = await tools.situation.call({});
      const option = i => ({ id: `evade-${i}`, label: "Evade", chooseWhen: "w".repeat(1000),
        action: { verb: "evade", from: "nearestContact", seconds: 20 } });
      const { id } = initial.own[0];
      const over = await tools.set_captain_orders.call({ snapshotId, ships: [id], orders: "x".repeat(4000),
        watch: { options: Array.from({ length: 16 }, (_, i) => option(i)) } });
      assert.equal(validated, 0);
      await assert.rejects(tools.validate_draft.call({ snapshotId, draftId: over.draftId, detail: true }), error => {
        const issue = error.issues?.find(i => i.code === "CAPTAIN_INPUT_LIMIT");
        assert.equal(issue?.shipId, id);
        assert.equal(issue.path, "groups[0].captain");
        assert.ok(issue.actual > issue.budget && issue.overBy === issue.actual - issue.budget && issue.recovery);
        return true;
      });
      assert.equal(validated, 1);
      const wake = i => ({ id: `text-${i}`, condition: { type: "text", text: "A delivered enemy approaches." } });
      const batch = await tools.set_captain_orders.call({ snapshotId, ships: [id], orders: "Hold.",
        watch: { wakeWhen: [1, 2, 3, 4].map(wake) } });
      const checked = await tools.validate_draft.call({ snapshotId, draftId: batch.draftId });
      assert.equal(checked.valid, true);
      return {};
    } catch (error) { problem = error; throw error; }
  } } }).step();
  if (problem) throw problem;
});
test("G21 regression: a group preset applies to eligible hulls and names ineligible hulls with compatible presets", async t => {
  const initial = observation(3);
  for (const ship of initial.own) ship.captain = { program: Captains.standingOrders(), revision: 0 };
  initial.own[1].inventory = initial.own[1].inventory.filter(m => m.type !== "capture");
  initial.own[1].inventory.push({ id: "a-2:shield-1", type: "shield", hp: 10 });
  const f = await controllerFixture(t, initial);
  let problem;
  await playerRuntime(f.controller, { request: f.request, provider: { async run({ tools }) {
    try {
      const { snapshotId } = await tools.situation.call({});
      const staged = await tools.set_captain_orders.call({ snapshotId, ships: ["a-1", "a-2", "a-3"],
        orders: "Keep digging.", preset: "excavate-under-fire" });
      assert.deepEqual(staged.applied, ["a-1", "a-3"]);
      assert.equal(staged.ineligible.length, 1);
      assert.equal(staged.ineligible[0].shipId, "a-2");
      assert.equal(staged.ineligible[0].missingHardware, "capture");
      assert.ok(staged.ineligible[0].compatiblePresets.includes("evade-and-shield"));
      assert.match(staged.warning, /NOT applied to a-2/);
      const skipped = await tools.read_draft.call({ draftId: staged.draftId, shipId: "a-2", facet: "input" }).catch(e => e);
      assert.equal(skipped?.patch?.captain, undefined, "the ineligible hull receives no different orders");
      await assert.rejects(tools.set_captain_orders.call({ snapshotId, ships: ["a-2"], orders: "Dig.", preset: "excavate-under-fire" }),
        e => e.code === "INVALID_COMMAND" && /Compatible presets for a-2/.test(e.message));
      const all = await tools.set_captain_orders.call({ snapshotId, ships: ["a-2"], preset: "evade-and-shield" });
      assert.ok(all.draftId);
      return {};
    } catch (error) { problem = error; throw error; }
  } } }).step();
  if (problem) throw problem;
});
test("G26 regression: group moduleMissions project per hull, shield-on-fire reverts to sync-open and staged split children take reflexes", async t => {
  const initial = observation(2);
  for (const ship of initial.own) {
    ship.captain = { program: Captains.standingOrders(), revision: 0 };
    ship.inventory.push({ id: `${ship.id}:laser-1`, type: "laser", hp: 10 }, { id: `${ship.id}:shield-1`, type: "shield", hp: 10 });
  }
  const f = await controllerFixture(t, initial);
  let problem;
  await playerRuntime(f.controller, { request: f.request, provider: { async run({ tools }) {
    try {
      const { snapshotId } = await tools.situation.call({});
      const steady = { strategy: "steady" };
      const grouped = await tools.set_captain_orders.call({ snapshotId, ships: ["a-1", "a-2"], responses: [{ id: "raise", when: "incoming-beams",
        description: "Raise shields", orders: { moduleMissions: { "a-1:shield-1": steady, "a-2:shield-1": steady } } }] });
      for (const id of ["a-1", "a-2"]) {
        const exact = await tools.read_draft.call({ draftId: grouped.draftId, shipId: id, facet: "input" });
        assert.deepEqual(Object.keys(exact.patch.captain.responses[0].orders.moduleMissions), [`${id}:shield-1`]);
      }
      assert.equal(grouped.moduleProjection.length, 2);
      assert.ok(require("../agent-surface-format.cjs").expandRows(grouped.captainEffect)
        .every(e => e.warnings.some(w => w.code === "CAPTAIN_SHIELD_FIRE_OBSTRUCTION" && /shield-on-fire/.test(w.recovery))),
        "a steady reflex with no revert is flagged before sealing");
      await assert.rejects(tools.set_captain_orders.call({ snapshotId, ships: ["a-1"], responses: [{ id: "raise", when: "incoming-beams",
        description: "Raise", orders: { moduleMissions: { "a-2:shield-1": steady } } }] }),
        e => e.issues?.[0]?.code === "INVALID_OWN_MODULE" && e.issues[0].alternatives.includes("a-1:shield-1"));
      const fire = await tools.set_captain_orders.call({ snapshotId, ships: ["a-1"], preset: "shield-on-fire", params: { clearSeconds: 20 } });
      const sof = await tools.read_draft.call({ draftId: fire.draftId, shipId: "a-1", facet: "input" });
      assert.deepEqual(sof.patch.systems.shield, { enabled: true, strategy: "sync-open", syncSystem: "laser" });
      assert.deepEqual(sof.patch.captain.responses.map(r => [r.when, r.orders.systems.shield.strategy, r.revert.afterSeconds,
        r.revert.restore]), [["incoming-beams", "sync-open", 20, "pre-response"], ["damage", "sync-open", 20, "pre-response"]]);
      assert.equal(fire.captainEffect[0].warnings.some(w => w.code === "CAPTAIN_SHIELD_FIRE_OBSTRUCTION"), false);
      assert.equal(fire.captainEffect[0].tier, "deterministic");
      await tools.draft_edit.call({ snapshotId, draftId: fire.draftId, reconfigure: [{ kind: "separate", shipId: "a-2", childId: "a-3",
        moduleIds: ["a-2:drive-1", "a-2:laser-1", "a-2:shield-1"] }] });
      await assert.rejects(tools.set_captain_orders.call({ snapshotId, ships: ["a-3"], orders: "Cover the extractor." }),
        e => e.issues?.[0]?.code === "CAPTAIN_CHILD_PROSE");
      const child = await tools.set_captain_orders.call({ snapshotId, ships: ["a-3"], preset: "shield-on-fire" });
      assert.match(child.captainEffect[0].installs, /staged split of a-2/);
      const staged = await tools.read_draft.call({ draftId: child.draftId, shipId: "a-3", facet: "input" });
      assert.equal(staged.patch.captain.responses[0].id, "shield-on-fire");
      await assert.rejects(tools.set_captain_orders.call({ snapshotId, ships: ["a-9"], preset: "shield-on-fire" }),
        e => e.issues?.[0]?.code === "INVALID_OWN_SHIP" && /separate/.test(e.issues[0].recovery));
      return {};
    } catch (error) { problem = error; throw error; }
  } } }).step();
  if (problem) throw problem;
});
test("G26 captain installation uses ordered transfers and rejects authority on hardware leaving the hull", async t => {
  const initial = observation(3);
  for (const ship of initial.own) {
    ship.captain = { program: Captains.standingOrders(), revision: 0 };
    ship.systems = { laser: { enabled: false }, shield: { enabled: true, strategy: "steady" },
      sensor: { mode: "off" }, deceiver: { effect: "none" } };
  }
  initial.own[1].inventory.push({ id: "loaned-shield", type: "shield", hp: 10 });
  initial.own[2].inventory.push({ id: "merged-shield", type: "shield", hp: 10 });
  const [receiver, ...sources] = initial.own;
  for (const source of sources) {
    Object.assign(source, { x: receiver.x, y: receiver.y, vx: receiver.vx, vy: receiver.vy, layer: receiver.layer,
      localFleet: { members: [{ shipId: receiver.id, sameFleet: true, ready: true, dwell: 10 }] } });
  }
  const before = clone(initial.own), f = await controllerFixture(t, initial);
  let problem;
  await playerRuntime(f.controller, { request: f.request, provider: { async run({ tools }) {
    try {
      const { snapshotId } = await tools.situation.call({});
      const docking = await tools.draft_edit.call({ snapshotId, reconfigure: [{ kind: "cancel-dock", shipId: "a-1" }] });
      const unchanged = await tools.inspect.call({ kind: "ship", id: "a-1", facet: "captain-timeline" });
      assert.equal(unchanged.data[0].boundary.liveModules, 2, "Cancelling a dock does not project new hardware.");
      const d = await tools.draft_edit.call({ snapshotId, draftId: docking.draftId, reconfigure: [
        { kind: "dock", shipId: "a-2", targetId: "a-1", moduleIds: ["loaned-shield"] },
        { kind: "dock", shipId: "a-3", targetId: "a-1", moduleIds: initial.own[2].inventory.map(m => m.id) },
      ] });
      const edited = await tools.set_captain_orders.call({ snapshotId, draftId: d.draftId, ships: ["a-1"],
        responses: [{ id: "protect", when: "incoming-beams", description: "Protect the joined hardware.",
          orders: { moduleMissions: { "loaned-shield": { strategy: "steady" }, "merged-shield": { strategy: "steady" } } } }] });
      assert.match(edited.captainEffect[0].hardwareBasis, /post-reconfiguration/);
      assert.equal(edited.captainEffect[0].timeline.facet, "captain-timeline");
      const exact = await tools.read_draft.call({ draftId: d.draftId, shipId: "a-1", facet: "input" });
      assert.deepEqual(Object.keys(exact.patch.captain.responses[0].orders.moduleMissions), ["loaned-shield", "merged-shield"]);
      const timeline = await tools.inspect.call({ kind: "ship", id: "a-1", facet: "captain-timeline" });
      assert.equal(timeline.data[0].staged, true);
      assert.equal(timeline.data[0].boundary.status, "not-installed");
      assert.ok(timeline.data[0].boundary.systems.includes("shield"));
      assert.equal(timeline.data[0].last, null, "A staged shield response has no applied receipt.");
      assert.equal(timeline.draft.id, d.draftId);
      assert.ok(timeline.draft.hash, "The staged timeline identifies the exact hardware/program draft.");
      if (timeline.next) assert.equal(timeline.next.draftHash, timeline.draft.hash);
      await assert.rejects(tools.set_captain_orders.call({ snapshotId, draftId: d.draftId, ships: ["a-2"], preset: "hold-site" }),
        e => e.issues?.some(i => i.missingHardware === "shield" || /operational shield/.test(i.message)));
      await assert.rejects(tools.set_captain_orders.call({ snapshotId, draftId: d.draftId, ships: ["a-3"], mode: "hold" }),
        e => e.issues?.[0]?.code === "INVALID_OWN_SHIP");
      await tools.draft_edit.call({ snapshotId, draftId: d.draftId, shipId: "a-1", patch: { flight: { mode: "coast" } } });
      await assert.rejects(tools.inspect.call({ kind: "ship", id: "a-1", facet: "captain-timeline",
        snapshotId, draftHash: timeline.draft.hash, cursor: 1 }), /staged captain timeline changed/);
      assert.deepEqual(initial.own, before, "Staging does not transfer hardware or install authority.");
      return {};
    } catch (error) { problem = error; throw error; }
  } } }).step();
  if (problem) throw problem;
});
test("commander capture preset uses its delivered public body context and returns exact measured preview arrivals", async t => {
  const w = S.create(1573, 12, { objectiveVisibility: "public-v1", relicCount: 3, victoryTarget: 2 });
  for (const side of ["a", "b"]) {
    const plan = S.initialPlan(side, w.entryBearings[side], w.arrival); plan.ships = plan.ships.slice(0, 1);
    S.deploy(w, side, plan);
  }
  const body = w.bodies.find(b => b.id === w.relics[0].bodyId), pose = S.bodyPose(w.bodies, body.id, 0);
  Object.assign(w.ships[0], { layer: 0, x: pose.x + body.radius + 1200, y: pose.y, vx: pose.vx, vy: pose.vy });
  const initial = { ...S.observe(w, "a"), matchId: observation().matchId, submitted: false };
  const f = await controllerFixture(t, initial), previews = [];
  const request = (url, options) => {
    if (url.endsWith("/preview")) {
      const input = JSON.parse(options.body), forecast = S.preview(w, "a", input.command, { horizon: input.horizon });
      previews.push(input); return Promise.resolve(Response.json(forecast));
    }
    return f.request(url, options);
  };
  let checked = false, assertionFailure;
  await playerRuntime(f.controller, { request, provider: { async run({ tools }) { try {
    const { snapshotId } = await tools.situation.call({});
    const d = await tools.draft_edit.call({ snapshotId, shipId: "a-1",
      patch: { flightPreset: { kind: "capture-approach", bodyId: body.id } } });
    const exact = await tools.read_draft.call({ draftId: d.draftId, shipId: "a-1", facet: "input" });
    assert.deepEqual(exact.patch.flight.legs.map(l => l.mode), ["orbit", "capture", "orbit"]);
    const short = await tools.preview_draft.call({ draftId: d.draftId, snapshotId, horizon: 1 });
    const shortHistory = await tools.inspect_preview.call({ previewId: short.previewId, shipId: "a-1", facet: "history" });
    assert.equal(shortHistory.captureApproach.captureReady, null);
    assert.equal(short.routes[0].eligibility.eligibleAt, null);
    const result = await tools.preview_draft.call({ draftId: d.draftId, snapshotId, horizon: 1800 });
    const history = await tools.inspect_preview.call({ previewId: result.previewId, shipId: "a-1", facet: "history" });
    assert.ok(history.captureApproach.orbitArrival.geometryMet);
    assert.equal(result.routes[0].eligibility.eligibleAt, +history.captureApproach.captureReady.epoch.toFixed(3));
    assert.equal(history.captureApproach.fuel.use, null);
    assert.equal(previews.length, 2);
    assert.equal(f.submitted, null, "neither template nor preview commits");
    await assert.rejects(tools.draft_edit.call({ snapshotId, shipId: "a-1",
      patch: { flightPreset: { kind: "capture-approach", bodyId: "hidden-world-body" } } }),
    e => e.issues?.some(i => i.shipId === "a-1" && i.field === "bodyId"));
    assert.equal((await tools.recovery_status.call({})).draft.id, d.draftId);
    checked = true; return {};
  } catch (error) { assertionFailure = error; throw error; } } } }).step();
  if (assertionFailure) throw assertionFailure;
  assert.equal(checked, true);
});
test("R09 manual staggered strike preview joins each receiver's evidence, gate and pre-arm screen", async t => {
  const w = S.create(1573, 12, { rulesVersion: 21, budget: 25 }), Fleet = require("../fleet-intelligence.js");
  for (const side of ["a", "b"]) {
    const plan = S.observe(w, side).plan;
    if (side === "a") plan.ships = [0, 1, 2].map(i => ({ ...structuredClone(plan.ships[0]),
      id: `a-${i + 1}`, name: `Payload ${i + 1}`, offset: i * 10,
      modules: { drive: 4, warhead: 1, sensor: 1, ...(i === 2 ? { shield: 2 } : {}) } }));
    S.deploy(w, side, plan);
  }
  w.time = 300; w.turn = 2;
  const own = w.ships.filter(s => s.side === "a");
  own.forEach((s, i) => Object.assign(s, { layer: 0, x: [3000000, 3004000, 3210000][i], y: 7000, vx: 0, vy: 0 }));
  Fleet.settleBubbles(w);
  const evidenceAt = 132.1254444;
  for (const [ship, id, observedAt, bands] of [
    [own[0], "shared-range", evidenceAt, { laser: { state: "present", epoch: evidenceAt } }],
    [own[2], "local-range", 295, undefined],
  ]) {
    const c = { id, kind: "track", ownerId: ship.id, layer: 0, x: ship.x + 5000, y: ship.y, vx: 0, vy: 0,
      epoch: 300, stateEpoch: 300, measurementEpoch: observedAt, deliveredAt: 300, receivedAt: 300,
      positionSigma: .1, velocitySigma: .01, observations: 10, bands };
    Fleet.receive(w, ship, { id: `own:${ship.id}:300`, kind: "contact", receiverLocal: true,
      originId: ship.id, sentAt: 300, observedAt, data: c }, { at: 300 });
  }
  const initial = { ...S.observe(w, "a"), matchId: observation().matchId, submitted: false };
  const f = await controllerFixture(t, initial);
  let actual, problem, forecasts = 0;
  const request = async (url, opts) => {
    if (!url.endsWith("/preview")) return f.request(url, opts);
    forecasts++;
    const { command, horizon, alternatives } = JSON.parse(opts.body);
    if (alternatives) return Response.json({ start: w.time, end: w.time + horizon, alternatives: alternatives.map(a =>
      ({ name: a.name, forecast: S.preview(w, "a", a.command, { horizon }) })) });
    actual = S.preview(w, "a", command, { horizon });
    return Response.json(actual);
  };
  const runtime = await playerRuntime(f.controller, { request, provider: { async run({ tools }) {
    const bridge = await serveTools(tools, AbortSignal.timeout(30000), 20, new ResultStore());
    try {
      const rpc = async (name, args = {}) => {
        const response = await fetch(bridge.config.url, { method: "POST",
          headers: { ...bridge.config.headers, "Content-Type": "application/json" },
          body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } }) });
        return JSON.parse((await response.json()).result.content[0].text);
      };
      const { snapshotId } = await rpc("situation");
      const flight = (i, coastSeconds) => ({ action: "sequence", legs: [
        { mode: "burn", duration: 1, heading: 0, power: .2 }, { mode: "coast", duration: coastSeconds },
        { mode: "strike", contactId: i === 2 ? "local-range" : "shared-range",
          arm: "terminal", armRange: 12, horizon: 15, timeout: 15, fuseMaxAge: 20, fuseMaxSigma: 3 },
      ] });
      let draftId;
      for (const [i, ship] of own.entries()) {
        const staged = await rpc("orders", { snapshotId, ...(draftId ? { draftId } : {}), stage: true,
          changes: [{ hulls: [ship.id], actions: [flight(i, [5, 14, 8][i])] }] });
        assert.ok(staged.draftId, JSON.stringify(staged));
        ({ draftId } = staged);
      }
      const before = await rpc("read_draft", { draftId, facet: "input" });
      const preview = await rpc("preview_draft", { snapshotId, draftId, horizon: 35 });
      assert.ok(preview.routes, JSON.stringify(preview));
      assert.ok(Buffer.byteLength(JSON.stringify(preview)) <= 4096);
      const decisions = Object.fromEntries(preview.routes.map(row => [row.shipId, row]));
      assert.ok(decisions["a-1"]?.terminal && decisions["a-2"]?.terminal, JSON.stringify(preview));
      const clear = decisions["a-1"].terminal, stale = decisions["a-2"].terminal;
      for (const row of [clear, stale]) {
        assert.equal(row.evidence.boundaryAt, 300);
        assert.equal(row.evidence.observedAt, evidenceAt);
        assert.equal(row.evidence.ageSeconds, 167.875);
        assert.equal(row.evidence.range, "usable");
        assert.equal(row.arming.forecastArmedAt, null);
      }
      assert.equal(decisions["a-1"].clearance, "clear-through-preview");
      assert.ok(clear.arming.closestEstimate.rangeKm > clear.arming.armRangeKm);
      assert.equal(clear.physicalRangeKm, 12, "Physical proximity is separate from the predictive gates.");
      assert.ok(clear.arming.rangeAssessedThrough < clear.arming.assessedThrough);
      assert.equal(clear.preArmExposure.status, "outside-sampled-envelope");
      assert.equal(clear.preArmExposure.firstExposureAt, null);
      assert.equal(stale.arming.entryConditions.at, 315);
      assert.ok(stale.arming.entryConditions.ageSeconds > stale.evidence.maxAgeSeconds);
      assert.ok(stale.arming.entryConditions.reasons.includes("track-too-old"));
      assert.equal(stale.arming.rangeAssessedThrough, null);
      assert.equal(stale.issue.code, "GOAL_TIMEOUT");
      assert.equal(stale.issue.at, 330);
      assert.equal(stale.issue.scope, "held-evidence-guidance");
      assert.equal(stale.preArmExposure.firstExposureAt, 300, "Other bubble member screens the same delivered laser band from its own position.");
      assert.equal(stale.preArmExposure.firstPossibleExposureAt, 300);
      const unknown = await rpc("inspect_preview", { previewId: preview.previewId, shipId: "a-3", facet: "route" });
      assert.equal(unknown.routes[0].terminal.preArmExposure.status, "unknown-no-delivered-ranged-laser");
      assert.equal(unknown.routes[0].terminal.preArmExposure.possibleSeconds, null);
      assert.equal(unknown.routes[0].terminal.preArmExposure.unknown, true);
      const history = await rpc(stale.inspect.tool, stale.inspect.arguments);
      assert.equal(history.id, "a-2");
      assert.equal(history.previewId, preview.previewId);
      assert.equal(history.snapshotId, snapshotId);
      assert.equal(history.strikeForecast.initial.evidence.observedAt, evidenceAt);
      assert.equal(history.terminalReadiness.evidence.observedAt, evidenceAt);
      assert.equal(history.failure.condition, actual.paths.find(p => p.id === "a-2").failure.condition);
      assert.equal(forecasts, 1, "Retained inspection never reruns the preview.");
      const branch = await rpc("orders", { snapshotId, draftId, stage: true, branch: "shorter-coast",
        changes: [{ hulls: ["a-3"], actions: [flight(2, 3)] }] });
      const focused = await rpc("preview_draft", { snapshotId, draftId, shipId: "a-3", horizon: 12,
        alternatives: [branch.branchId] });
      assert.deepEqual(focused.routes.map(r => r.shipId), ["a-3"]);
      const focusedTerminal = focused.routes[0].terminal;
      assert.equal(focusedTerminal.arming.strikeStartedAt, 304);
      assert.equal(focusedTerminal.preArmExposure.status, "unknown-no-delivered-ranged-laser");
      assert.equal(focusedTerminal.inspect.arguments.name, "shorter-coast");
      const branchHistory = await rpc(focusedTerminal.inspect.tool, focusedTerminal.inspect.arguments);
      assert.equal(branchHistory.id, "a-3");
      assert.equal(branchHistory.name, "shorter-coast");
      assert.equal(branchHistory.previewId, focused.previewId);
      assert.equal(branchHistory.assumptionAccess.arguments.name, "shorter-coast");
      assert.equal(forecasts, 2);
      assert.deepEqual(await rpc("read_draft", { draftId, facet: "input" }), before);
      assert.equal(f.submitted, null);
      assert.deepEqual(S.observe(w, "a").contacts.map(c => c.measurementEpoch), initial.contacts.map(c => c.measurementEpoch));
      return {};
    } catch (error) { problem = error; throw error; }
    finally { await bridge.close(); }
  } } }).step();
  if (problem) throw problem;
  assert.equal(runtime.lastError.code, "PLAYER_INCOMPLETE", "The scripted check intentionally issues no seal.");
});
test("direct predictive strike ACP preview compares the held pass and reports a conditional standalone cap", async t => {
  const w = S.create(1573, 12, { rulesVersion: 21 });
  for (const side of ["a", "b"]) {
    const plan = S.observe(w, side).plan;
    plan.ships = [{ ...plan.ships[0], modules: { drive: 2, warhead: 1, ...(side === "b" ? { capture: 1 } : {}) } }];
    S.deploy(w, side, plan);
  }
  w.time = 10; w.turn = 2;
  const ship = w.ships[0], shipId = ship.id, horizon = 7;
  Object.assign(ship, { x: 0, y: 0, vx: 240, vy: 0, layer: 2 });
  const evidence = { id: "estimate", kind: "track", ownerId: shipId, layer: 2,
    x: 1600, y: 0, vx: 0, vy: 0, epoch: 10, stateEpoch: 10, measurementEpoch: 3, deliveredAt: 10,
    positionSigma: 8, velocitySigma: 4 };
  require("./helpers/delivered-contact.cjs").deliverContact(w, evidence);
  const initial = { ...S.observe(w, "a"), matchId: observation().matchId, submitted: false };
  const f = await controllerFixture(t, initial);
  let problem, forecast, forecasts = 0, checked = false;
  const request = async (url, opts) => {
    if (!url.endsWith("/preview")) return f.request(url, opts);
    const input = JSON.parse(opts.body);
    forecasts++;
    forecast = S.preview(w, "a", input.command, { horizon: input.horizon });
    return Response.json(forecast);
  };
  await playerRuntime(f.controller, { request, provider: { async run({ tools }) {
    const bridge = await serveTools(tools, AbortSignal.timeout(10000), 16, new ResultStore());
    try {
      const rpc = async (name, args = {}) => {
        const response = await fetch(bridge.config.url, { method: "POST",
          headers: { ...bridge.config.headers, "Content-Type": "application/json" },
          body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } }) });
        return JSON.parse((await response.json()).result.content[0].text);
      };
      const { snapshotId } = await rpc("situation");
      const rules = await rpc("get_rules", { topic: "missile-strike" });
      assert.ok(rules.recipe, JSON.stringify(rules));
      assert.match(rules.text, /Direct strike: preview_draft with draftId, snapshotId, shipId and horizon/);
      const flight = { action: "strike", contactId: evidence.id, horizon: 60, fuseMaxSigma: 24, fuseMaxAge: 12 };
      const staged = await rpc("orders", { snapshotId, stage: true, changes: [{ hulls: [shipId], actions: [flight] }] });
      const { draftId } = staged;
      assert.ok(draftId, JSON.stringify(staged));
      const preview = await rpc("preview_draft", { draftId, snapshotId, shipId, horizon });
      assert.ok(Buffer.byteLength(JSON.stringify(preview)) <= 4096);
      assert.equal(preview.snapshotId, snapshotId, JSON.stringify(preview));
      assert.equal(preview.routes[0].result,
        "Held-estimate pass; detonation untested. Forecast ends before guidance-cap runout.");
      const row = preview.routes[0].terminal, { sample } = row.arming, pass = row.nominalPass;
      assert.equal(row.blastRadiusKm, 12);
      assert.equal(row.evidence.positionSigmaKm, 8);
      assert.equal(sample.status, "conditional");
      assert.equal(sample.at, row.arming.forecastArmedAt);
      assert.ok(w.time < sample.at && sample.at < pass.evaluatedAt && pass.at < w.time + horizon);
      assert.equal(sample.observedAt, 3);
      assert.equal(sample.ageSeconds, +(sample.at - 3).toFixed(3));
      assert.ok(sample.positionSigmaKm > row.blastRadiusKm && sample.positionSigmaKm > row.evidence.fuseMaxSigmaKm);
      assert.ok(pass.missKm < row.blastRadiusKm && pass.positionSigmaKm > sample.positionSigmaKm);
      assert.equal(pass.authoredGates, "outside-limits");
      assert.equal(row.evidence.fuseMaxAgeSeconds, 12);
      assert.equal(row.evidence.fuseMaxSigmaKm, 24);
      const args = { previewId: preview.previewId, shipId };
      const exact = forecast.paths[0].strikeForecast.armingSample;
      assert.equal(exact.positionSigmaKm, C.strikePositionSigma(evidence, exact.at, S.interceptAPI(w).SENSOR.assumedAcceleration));
      const route = await rpc("inspect_preview", { ...args, facet: "route" });
      assert.deepEqual(route.routes[0].terminal.arming.sample, sample);
      assert.deepEqual(route.routes[0].terminal.nominalPass, pass);
      const coordination = await rpc("inspect_preview", { ...args, facet: "coordination" });
      assert.deepEqual(coordination.rows[0].terminal.nominalPass, pass);
      const long = await rpc("preview_draft", { draftId, snapshotId, shipId, horizon: 62 });
      assert.ok(Buffer.byteLength(JSON.stringify(long)) <= 4096);
      const capped = long.routes[0];
      assert.equal(capped.result,
        "Held-estimate pass; detonation untested. Guidance ends at cap if no detonation.");
      assert.equal(capped.status, undefined);
      assert.equal(capped.completion.status, undefined);
      assert.equal(capped.failure, undefined);
      assert.equal(long.failures, undefined);
      assert.equal(capped.terminal.blastRadiusKm, 12);
      assert.equal(capped.terminal.physicalRangeKm, 12);
      assert.deepEqual(capped.terminal.arming.sample, sample);
      assert.deepEqual(capped.terminal.nominalPass, pass);
      assert.deepEqual(capped.terminal.guidanceLimit, { effectiveCapSeconds: 60, deadlineAt: 70 });
      assert.ok(Math.abs(capped.terminal.issue.at - 70) < 1e-6);
      assert.deepEqual(capped.terminal.issue, { code: "STRIKE_TERMINATED", legIndex: null, at: forecast.paths[0].failure.time,
        terminalReason: "timeout", scope: "held-evidence-guidance" });
      const retained = await rpc("inspect_preview", { previewId: long.previewId, shipId, facet: "route" });
      assert.equal(retained.routes[0].result, capped.result);
      assert.deepEqual(retained.routes[0].terminal, capped.terminal);
      assert.equal(retained.report.flightClock.failure, null);
      const history = await rpc(capped.terminal.inspect.tool, capped.terminal.inspect.arguments);
      const exactRecord = async keys => {
        if (!history.compacted) return keys.reduce((record, key) => record[key], history);
        const page = await rpc("read_context_result", { resultId: history.resultId, path: keys, limit: 12 });
        return Object.fromEntries(page.items.map(({ key, value }) => [key, value]));
      };
      assert.deepEqual(await exactRecord(["strikeForecast", "nominalPass"]), forecast.paths[0].strikeForecast.nominalPass);
      assert.deepEqual(await exactRecord(["failure"]), forecast.paths[0].failure);
      await rpc("orders", { snapshotId, draftId, stage: true, changes: [{ hulls: [shipId], actions: [{ action: "coast" }] }] });
      const stale = await rpc("inspect_preview", { previewId: long.previewId, shipId, facet: "route" });
      assert.equal(stale.code, "STALE_PREVIEW");
      assert.equal(forecasts, 2);
      assert.equal(f.submitted, null);
      checked = true;
      return {};
    } catch (error) { problem = error; throw error; }
    finally { await bridge.close(); }
  } } }).step();
  if (problem) throw problem;
  assert.equal(checked, true);
});
test("direct fixed-radius ACP preview leads with the unevaluated trigger and conditional fallback", async t => {
  const w = S.create(1573, 12, { rulesVersion: 21 });
  for (const side of ["a", "b"]) {
    const plan = S.observe(w, side).plan;
    plan.ships = [{ ...plan.ships[0], modules: { drive: 2, warhead: 1, ...(side === "b" ? { capture: 1 } : {}) } }];
    S.deploy(w, side, plan);
  }
  w.time = 60; w.turn = 2;
  const ship = w.ships[0], shipId = ship.id;
  Object.assign(ship, { x: 0, y: 0, vx: 240, vy: 0, layer: 2 });
  require("./helpers/delivered-contact.cjs").deliverContact(w, { id: "estimate", kind: "track", ownerId: shipId, layer: 2,
    x: 4560, y: 0, vx: 0, vy: 0, epoch: 60, deliveredAt: 60, positionSigma: 8, velocitySigma: .1 });
  const f = await controllerFixture(t, { ...S.observe(w, "a"), matchId: observation().matchId, submitted: false });
  let problem, forecast, forecasts = 0, checked = false;
  const request = async (url, opts) => {
    if (!url.endsWith("/preview")) return f.request(url, opts);
    const { command, horizon } = JSON.parse(opts.body);
    forecasts++;
    forecast = S.preview(w, "a", command, { horizon });
    return Response.json(forecast);
  };
  await playerRuntime(f.controller, { request, provider: { async run({ tools }) {
    try {
      const { snapshotId } = await tools.situation.call({});
      const { draftId } = await tools.orders.call({ snapshotId, stage: true, changes: [{ hulls: [shipId],
        actions: [{ action: "sequence", legs: [
          { mode: "strike", contactId: "estimate", fuseRadius: 7, horizon: 60, timeout: 55, onFailure: 1 },
          { mode: "evasive", duration: 5 },
        ] }] }] });
      const short = await tools.preview_draft.call({ draftId, snapshotId, shipId, horizon: 30 });
      assert.equal(short.routes[0].result, "Armed physical trigger not evaluated. Forecast ends before guidance-cap runout.");
      assert.equal(short.routes[0].status, undefined);
      assert.equal(short.routes[0].terminal.issue, undefined);
      assert.equal(short.routes[0].completion.through, 90);
      assert.ok(Buffer.byteLength(JSON.stringify(short)) <= 4096);
      const preview = await tools.preview_draft.call({ draftId, snapshotId, shipId, horizon: 64 });
      const route = preview.routes[0], row = route.terminal;
      assert.equal(route.result, "Armed physical trigger not evaluated. If no detonation, forecast enters fallback at the guidance cap.");
      assert.equal(route.status, undefined);
      assert.equal(route.completion.status, undefined);
      assert.equal(preview.failures, undefined);
      assert.equal(row.legIndex, 0);
      assert.equal(row.localId, "estimate");
      assert.deepEqual(row.fuse, { mode: "fixed-radius", radiusKm: 7,
        trigger: "armed-physical-contact-or-proximity" });
      assert.equal(row.blastRadiusKm, 12);
      assert.equal(row.arming.status, "forecast-latch");
      assert.ok(row.arming.forecastArmedAt < row.heldTargetGeometry.at);
      assert.ok(row.heldTargetGeometry.rangeKm < row.fuse.radiusKm);
      assert.equal(row.arming.closestEstimate, undefined);
      assert.equal(row.nominalPass, undefined);
      assert.deepEqual(row.guidanceLimit, { effectiveCapSeconds: 55, authoredTimeoutSeconds: 55, deadlineAt: 115 });
      assert.equal(row.issue.code, "GOAL_TIMEOUT");
      assert.equal(row.issue.condition, undefined);
      assert.equal(row.issue.legIndex, 0);
      assert.ok(Math.abs(row.issue.at - 115) < 1e-6);
      assert.equal(row.issue.scope, "held-evidence-guidance");
      assert.deepEqual(row.issue.fallback, { toLeg: 1, at: row.issue.at });
      const retained = await tools.inspect_preview.call({ previewId: preview.previewId, shipId, facet: "route" });
      assert.equal(retained.routes[0].result, route.result);
      assert.deepEqual(retained.routes[0].terminal, row);
      assert.equal(retained.report.sealReadiness.forecast, undefined);
      assert.equal(retained.report.flightClock.failure, null);
      const history = await tools.inspect_preview.call(row.inspect.arguments);
      assert.deepEqual(history.strikeForecast.closestEstimate, forecast.paths[0].strikeForecast.closestEstimate);
      assert.deepEqual(history.fallbacks, forecast.paths[0].fallbacks);
      assert.match(history.fallbacks[0].failure.condition, /^estimated fuse-range entrance/);
      assert.ok(Buffer.byteLength(JSON.stringify(preview)) <= 4096);
      await tools.orders.call({ draftId, snapshotId, stage: true,
        changes: [{ hulls: [shipId], actions: [{ action: "sequence", legs: [
          { mode: "coast", duration: 40 },
          { mode: "strike", contactId: "estimate", fuseRadius: 7, horizon: 60, timeout: 55 },
        ] }] }] });
      const waiting = await tools.preview_draft.call({ draftId, snapshotId, shipId, horizon: 30 });
      assert.equal(waiting.routes[0].result, "Armed physical trigger not evaluated. No active strike leg sampled in this forecast.");
      assert.equal(waiting.routes[0].terminal.arming.strikeStartedAt, null);
      assert.equal(waiting.routes[0].terminal.guidanceLimit.deadlineAt, undefined);
      assert.equal(forecasts, 3);
      assert.equal(f.submitted, null);
      checked = true;
      return {};
    } catch (error) { problem = error; throw error; }
  } } }).step();
  if (problem) throw problem;
  assert.equal(checked, true);
});
test("direct physical strike previews give retained route failures precedence over guidance runout", () => {
  const strike = { mode: "strike", contactId: "estimate", horizon: 60, timeout: 55 };
  const ship = { id: "payload", alive: true, x: 0, y: 0, vx: 1, vy: 0, layer: 0,
    inventory: [{ id: "drive", type: "drive", hp: 18 }, { id: "payload-module", type: "warhead", hp: 10 }],
    flight: { mode: "sequence", legs: [
      { ...strike, fuseRadius: 7, onFailure: 1 },
      { mode: "evasive", duration: 5 },
    ] } };
  const failure = { code: "PREDICTED_SURFACE_IMPACT", time: 57, bodyId: "moon", legIndex: 1 };
  const fallback = { fromLeg: 0, toLeg: 1, at: 55, failure: { code: "GOAL_TIMEOUT", time: 55, legIndex: 0,
    condition: "estimated fuse-range entrance; not confirmed detonation" } };
  const path = { id: ship.id, points: [{ time: 0, x: 0, y: 0, vx: 1, vy: 0, layer: 0 },
    { time: 57, x: 57, y: 0, vx: 1, vy: 0, layer: 0 }],
    collision: true, failure, fallbacks: [fallback], strikeForecast: { legIndex: 0, startedAt: 0 } };
  const summary = (retained = path, hull = ship) => P.previewSummary({ previewId: "surface", forecast: P.compactAgentPreview(
    { start: 0, end: retained.points.at(-1).time, paths: [retained] }, { terminalDecisions: true, view: P.commander({
      time: 0, phase: "planning", rules: { version: 21 }, own: [hull], contacts: [], bodies: [],
    }) }) });
  const result = summary(), route = result.decisionRoutes[0];
  assert.equal(route.result, "Forecast route failure. Armed physical trigger not evaluated.");
  assert.equal(route.status, "predicted-failure");
  assert.equal(route.clearance, "impact");
  assert.deepEqual(route.failure, failure);
  assert.deepEqual(route.terminal.issue.fallback, { toLeg: 1, at: 55 });
  assert.equal(route.terminal.heldTargetGeometry, undefined);
  assert.ok(Buffer.byteLength(JSON.stringify(result)) <= 4096);
  const runout = summary({ ...path, points: [path.points[0], { ...path.points[1], time: 55, x: 55 }],
    collision: false, failure: fallback.failure, fallbacks: [] });
  assert.equal(runout.decisionRoutes[0].result,
    "Armed physical trigger not evaluated. If no detonation, forecast guidance ends at the cap.");
  assert.equal(runout.decisionRoutes[0].status, undefined);
  assert.equal(runout.failures, undefined);
  assert.equal(runout.decisionRoutes[0].terminal.issue.code, "GOAL_TIMEOUT");
  const completed = summary({ ...path, collision: false, status: "complete", failure: null, fallbacks: [],
    strikeForecast: { legIndex: 0, startedAt: 0, initial: { at: 0, reasons: ["outside-active-strike"] },
      closestEstimate: { at: 0, rangeKm: 3 } } }).decisionRoutes[0];
  assert.equal(completed.result, "Armed physical trigger not evaluated. No active strike leg sampled in this forecast.");
  assert.equal(completed.terminal.arming.strikeStartedAt, null);
  assert.equal(completed.terminal.heldTargetGeometry, undefined);

  const predictiveShip = { ...ship, flight: { mode: "sequence", legs: [{ ...strike, onFailure: 1 }, ship.flight.legs[1]] } };
  const predictiveRoute = summary(path, predictiveShip).decisionRoutes[0];
  assert.equal(predictiveRoute.status, "predicted-failure");
  assert.deepEqual(predictiveRoute.failure, failure);
  assert.equal(predictiveRoute.terminal.issue.scope, "held-evidence-guidance");
  assert.deepEqual(predictiveRoute.terminal.issue.fallback, { toLeg: 1, at: 55 });
  const earlier = summary({ ...path, collision: false, fallbacks: [], strikeForecast: null,
    failure: { code: "GOAL_TIMEOUT", legIndex: 0, time: 5, condition: "wait for fresh range" } },
  { ...ship, flight: { mode: "sequence", legs: [{ mode: "coast", duration: 5 }, strike] } });
  assert.equal(earlier.decisionRoutes[0].status, "predicted-failure");
  assert.deepEqual(earlier.decisionRoutes[0].terminal.issue, { code: "GOAL_TIMEOUT", legIndex: 0, at: 5,
    condition: "wait for fresh range" });
  assert.equal(earlier.failures.total, 1);
});
test("typed durable draft edits and exact validation survive reconnect; corrections invalidate seal authorization", async t => {
  const f = await controllerFixture(t); let draftId, snapshotId, time = Date.now();
  const first = await playerRuntime(f.controller, { request: f.request, now: () => time, provider: { async run({ tools }) {
    const s = await tools.situation.call({}); snapshotId = s.snapshotId;
    let d = await tools.draft_edit.call({ snapshotId, shipId: "a-1", patch: { systems: { sensor: { active: false } } } });
    d = await tools.draft_edit.call({ snapshotId, draftId: d.draftId, shipId: "a-2", patch: { flight: { mode: "coast" } }, rollout: { duration: 600, continueWindows: 2 } });
    draftId = d.draftId;
    const exact = await tools.read_draft.call({ draftId, shipId: "a-1", facet: "input" });
    assert.equal(exact.patch.flight, undefined);
    await tools.validate_draft.call({ draftId, snapshotId });
    await assert.rejects(tools.draft_edit.call({ snapshotId, draftId, shipId: "a-1", patch: { systems: { sensor: { active: "bad" } } } }),
      e => e.issues.some(i => i.path.includes("active")));
    assert.equal((await tools.recovery_status.call({})).draft.valid, true, "Rejected edits leave the prior checked draft unchanged.");
    throw Object.assign(new Error("Disconnect"), { code: "CAPTAIN_TRANSPORT" });
  } } }).step();
  assert.equal(first.phase, "recovering"); time += 60000;
  const second = await playerRuntime(f.controller, { request: f.request, now: () => time, provider: { async run({ tools }) {
    const report = await tools.recovery_status.call({});
    assert.equal(report.draft.id, draftId); assert.equal(report.draft.valid, true);
    const d = await tools.draft_edit.call({ snapshotId, draftId, shipId: "a-1", patch: { systems: { sensor: { width: .8 } } } });
    await assert.rejects(tools.seal_draft.call({ draftId, snapshotId }), { code: "INVALID_COMMAND" });
    await assert.rejects(tools.seal_draft.call({ draftId: d.draftId, snapshotId }), { code: "INVALID_COMMAND" });
    await tools.validate_draft.call({ draftId: d.draftId, snapshotId });
    await tools.seal_draft.call({ draftId: d.draftId, snapshotId });
    await assert.rejects(tools.seal_draft.call({ draftId: d.draftId, snapshotId }),
      error => error.code === "INVALID_COMMAND" && /Return control/.test(error.recovery));
    return {};
  } } }).step();
  assert.equal(second.phase, "waiting");
  assert.equal(f.submitted.command.continueWindows, 2);
  assert.deepEqual(f.submitted.command.groups[0].systems.sensor, { active: false, width: .8 });
  assert.equal(f.submitted.command.groups[0].flight, undefined);
});
test("continue_orders commits in one call with optional reflex warnings and never replaces staged edits", async t => {
  const o = observation(4);
  o.own[3].alive = false;
  const f = await controllerFixture(t, o), validations = [];
  const request = (url, options) => {
    if (url.endsWith("/validate")) validations.push(JSON.parse(options.body));
    return f.request(url, options);
  };
  let result, review;
  await playerRuntime(f.controller, { request, provider: { async run({ tools }) {
    const { snapshotId } = await tools.situation.call({});
    await assert.rejects(tools.continue_orders.call({ snapshotId: "stale", duration: 600 }), { code: "INVALID_COMMAND" });
    await assert.rejects(tools.continue_orders.call({ snapshotId, duration: 600, hold: ["a-4"] }),
      e => e.issues?.[0].code === "INVALID_OWN_SHIP" && e.issues[0].shipIds[0] === "a-4");
    await tools.draft_edit.call({ snapshotId, shipId: "a-1", patch: { systems: { sensor: { active: false } } } });
    await assert.rejects(tools.continue_orders.call({ snapshotId, duration: 600 }), e => e.issues?.[0].code === "DRAFT_HAS_EDITS");
    assert.equal(f.submitted, null, "refusals install nothing");
    await tools.draft_edit.call({ snapshotId, reset: true });
    review = await tools.continue_orders.call({ snapshotId, duration: 600, hold: ["a-2"] });
    assert.equal(tools.continue_orders.completion, true);
    assert.equal(review.accepted, true);
    assert.equal(review.reaffirmed.reflexGaps.blocking, false);
    assert.ok(review.reaffirmed.reflexGaps.warnings.length);
    result = review;
    return {};
  } } }).step();
  assert.deepEqual(f.submitted.command, { duration: 600, groups: [], continue: ["a-1", "a-3"], hold: ["a-2"] });
  assert.equal(validations.length, 1, "the commit uses the ordinary validation path first");
  assert.deepEqual(validations[0].command, f.submitted.command);
  assert.match(result.decisionLifecycle, /Accepted whole decision/);
});
test("continue_orders reports under-fire-without-range as a nonblocking warning while retaining the exact commit", async t => {
  const o = observation(1), ship = o.own[0];
  o.time = 60; o.turnReport = { startTime: 0, endTime: 60, hardwareLoss: [], counts: {} };
  ship.incomingBeams = { groups: [{ bearing: -2, lastAt: 59, receipts: 1 }] };
  o.contacts = [{ id: "incident", kind: "bearing", ownerId: ship.id, layer: ship.layer,
    bearing: -2, epoch: 59, measurementEpoch: 59, deliveredAt: 59 }];
  const f = await controllerFixture(t, o);
  let result, problem;
  await playerRuntime(f.controller, { request: f.request, provider: { async run({ tools }) {
    try {
      const { snapshotId } = await tools.situation.call({});
      result = await tools.continue_orders.call({ snapshotId, duration: 600 });
    } catch (error) { problem = error; }
    return {};
  } } }).step();
  if (problem) throw problem;
  assert.equal(result.warning.code, "UNDER_FIRE_WITHOUT_RANGE");
  assert.equal(result.warning.blocking, false);
  assert.deepEqual(f.submitted.command, { duration: 600, groups: [], continue: ["a-1"] });
});
test("mission prompts retain accepted own receipts and draft references independently of lossy model summaries", async t => {
  const f = await controllerFixture(t), filename = path.join(f.controller, "state.json");
  let checked = false;
  const state = await readJSON(filename);
  state.metrics = { deployments: 1, decisions: 2 };
  state.lastReceipt = { action: "orders", turn: 1, hash: "accepted-hash" };
  state.draft = { id: "retained-draft", snapshotId: "old-boundary", valid: true,
    input: { phase: "orders", turn: 1, command: { groups: [] } } };
  await atomicJSON(filename, state);
  const result = await playerRuntime(f.controller, { request: f.request, provider: { async run({ prompt }) {
    const line = prompt.split("\n").find(line => line.startsWith("Own action state:"));
    const facts = JSON.parse(line.slice(line.indexOf(":") + 1));
    assert.equal(facts.acceptedDeployments, 1);
    assert.equal(facts.acceptedOrderDecisions, 2);
    assert.equal(facts.lastAccepted.action, "orders");
    assert.equal(facts.lastAccepted.turn, 1);
    assert.equal(facts.lastAccepted.hash, "accepted-hash");
    assert.match(facts.lastAccepted.message, /Your turn-1 orders were accepted/);
    assert.match(facts.lastAccepted.message, /nothing to resend/);
    assert.equal(facts.acceptanceMessage, undefined);
    assert.equal(facts.storedDraft, undefined);
    assert.equal(facts.uncertainMutation, null);
    assert.doesNotMatch(prompt, /handshake|READY|closeout|deadline|compaction|finally|first planning decision/i);
    assert.match(prompt, /revise or explicitly retain this whole-fleet decision/);
    const state = JSON.parse(prompt.split("\n")[0]);
    assert.equal(state.decisionBrief.commitment.draftId, "retained-draft");
    assert.equal(state.decisionBrief.commitment.valid, false);
    assert.equal(state.decisionBrief.commitment.stale, true);
    assert.equal(state.role, "fleet commander");
    assert.equal(state.decisionBrief.tasks.rows.length, 6);
    assert.equal(state.decisionBrief.threats?.changes, undefined, "First publication adds no empty change notice.");
    assert.equal(state.lifecycle, undefined, "Later decisions do not repeat first-boundary guidance.");
    assert.equal(state.ships, undefined);
    assert.equal(state.snapshotId, P.snapshot(P.commander(f.current)));
    checked = true;
    return {};
  } } }).step();
  assert.equal(checked, true, JSON.stringify(result.lastError));
  assert.equal(result.lastError.code, "PLAYER_INCOMPLETE");
});
test("actual deployment and planning prompts supply phase-appropriate data without lifecycle, tactics or captain role instructions", async t => {
  const w = S.create(1573, 12, { decisionCadence: "fixed-planning" });
  const initial = { ...S.observe(w, "a"), matchId: observation().matchId, side: "a" };
  const f = await controllerFixture(t, initial);
  let deploymentChecked = false, planningChecked = false;
  const deploymentResult = await playerRuntime(f.controller, { request: f.request, provider: { async run({ prompt, publicBriefing, tools }) {
    const shared = require("../system-player-run.cjs").playerBriefForPhase("deployment");
    assert.ok(publicBriefing.startsWith(shared));
    const task = JSON.parse(prompt.split("\n")[0]), pub = task.publicBriefing;
    assert.equal(pub.role, "fleet commander");
    assert.equal(pub.resources.budget, S.RULES.budget);
    assert.deepEqual(pub.resources.moduleCosts, S.COSTS);
    assert.equal(pub.resources.arrival.layer, 2);
    assert.equal(pub.resources.arrival.speed, 240);
    assert.equal(pub.map.bodies.length, initial.bodies.length);
    assert.equal(pub.map.bodies.some(b => b[0] === initial.bodies[1].id), true);
    assert.equal(pub.state, undefined);
    assert.equal(pub.template, undefined);
    assert.equal(task.state.deployedShips, 0);
    assert.equal(task.template.ships.length, 6);
    assert.deepEqual(task.template.ships.map(s => s.modules), initial.plan.ships.map(s => s.modules));
    assert.ok(task.template.ships.every(s => !Object.hasOwn(s, "systems")));
    assert.equal(task.template.ships.reduce((n, s) => n + s.cost, 0),
      initial.plan.ships.reduce((n, s) => n + Object.entries(s.modules).reduce((n, [type, count]) => n + count * S.COSTS[type], 0), 0));
    assert.equal(task.resources, undefined, "Public purchases are not repeated in the private state delta.");
    assert.doesNotMatch(prompt + publicBriefing, /READY|handshake|(?:gameplay|debrief|absolute) deadline|finally|debrief|reconnect|compaction|software engineer|prompt.injection|first planning decision|avoid loud|must install/i);
    assert.doesNotMatch(publicBriefing, /compilation may run asynchronously/);
    assert.equal(tools.stage_orders, undefined);
    assert.equal(tools.submit_decision, undefined);
    const bridge = await serveTools(tools, AbortSignal.timeout(5000), 8);
    try {
      const rpc = async (name, args = {}) => (await (await fetch(bridge.config.url, { method: "POST",
        headers: { ...bridge.config.headers, "Content-Type": "application/json" }, body: JSON.stringify({
          jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args },
        }) })).json()).result;
      const index = JSON.parse((await rpc("inspect", { kind: "map", facet: "deployment" })).content[0].text);
      assert.equal(index.data.plan.ships.length, initial.plan.ships.length);
      const missing = await rpc("inspect", { kind: "ship", id: initial.plan.ships[0].id });
      assert.equal(missing.isError, true);
      const error = JSON.parse(missing.content[0].text);
      assert.equal(error.issues[0].path, "input.kind");
      assert.deepEqual(error.issues[0].allowedValues, ["map", "rules", "board"]);
      assert.equal(error.correctiveCall.tool, "inspect");
      const wrongFacet = JSON.parse((await rpc("inspect", { kind: "map", facet: "conditions" })).content[0].text);
      assert.equal(wrongFacet.issues[0].path, "input.facet");
      assert.deepEqual(wrongFacet.issues[0].allowedValues, P.kindFacets.map);
      const unknownBody = JSON.parse((await rpc("inspect", { kind: "map", id: "missing-body" })).content[0].text);
      assert.equal(unknownBody.issues[0].path, "id");
      assert.ok(unknownBody.issues[0].alternatives.includes(initial.bodies[0].id));
    } finally { await bridge.close(); }
    deploymentChecked = true;
    t.diagnostic(`Deployment public=${Buffer.byteLength(publicBriefing)} bytes; state/action=${Buffer.byteLength(prompt)} bytes; template ships=${task.template.ships.length}.`);
    return {};
  } } }).step();
  assert.equal(deploymentChecked, true, JSON.stringify(deploymentResult.lastError));
  assert.equal(deploymentResult.lastError.code, "PLAYER_INCOMPLETE");
  const planning = await controllerFixture(t);
  const planningResult = await playerRuntime(planning.controller, { request: planning.request, provider: { async run({ prompt, publicBriefing, tools }) {
    const task = JSON.parse(prompt.split("\n")[0]);
    assert.equal(task.schema, "commander-turn/1");
    assert.equal(task.decisionBrief.tasks.rows.length, 6);
    assert.equal(task.template, undefined);
    assert.equal(task.resources, undefined);
    assert.doesNotMatch(prompt + publicBriefing, /assembly|purchas|Deploying|install (?:(?:an?|the|optional) )?(?:model )?captain|limited.*authority|debrief|READY|(?:gameplay|debrief|absolute) deadline/i);
    assert.ok(tools.draft_edit && tools.seal_draft && tools.preview_draft);
    assert.equal(tools.submit_decision, undefined);
    planningChecked = true;
    t.diagnostic(`Six-ship planning state/action=${Buffer.byteLength(prompt)} bytes; public reference=${Buffer.byteLength(publicBriefing)} bytes.`);
    return {};
  } } }).step();
  assert.equal(planningChecked, true, JSON.stringify(planningResult.lastError));
  assert.equal(planningResult.lastError.code, "PLAYER_INCOMPLETE");
});
test("real draft/preview errors name valid selectors and preserve failed-guidance diagnostics without implying impossibility", async t => {
  const f = await controllerFixture(t); let checked = false;
  const request = async (url, options) => {
    if (url.endsWith("/preview")) return Response.json({ alternatives: [
      { name: "failed", error: { code: "GUIDANCE_TIMEOUT", issues: [{ path: "flight.timeout", residual: 250 }] } },
      { name: "coast", forecast: { paths: [{ id: "a-1", points: [{ time: 0, x: 0, y: 0 }] }] } },
    ] });
    if (url.endsWith("/validate")) return Response.json({ valid: false,
      issues: [{ path: "command.groups[0]", code: "HARDWARE", message: "Missing hardware.", recovery: "Change this ship's system patch." }] });
    return f.request(url, options);
  };
  const result = await playerRuntime(f.controller, { request, provider: { async run({ tools }) {
    const bridge = await serveTools(tools, AbortSignal.timeout(30000), 16);
    try {
      const rpc = async (name, args = {}) => (await (await fetch(bridge.config.url, { method: "POST",
        headers: { ...bridge.config.headers, "Content-Type": "application/json" }, body: JSON.stringify({
          jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args },
        }) })).json()).result;
      const value = response => JSON.parse(response.content[0].text);
      const snapshotId = value(await rpc("situation")).snapshotId;
      const draft = value(await rpc("orders", { snapshotId, stage: true,
        changes: [{ hulls: ["a-1"], actions: [{ action: "sensor", settings: { active: false } }] }] }));
      const unknown = value(await rpc("read_draft", { draftId: draft.draftId, shipId: "not-own", facet: "input" }));
      assert.equal(unknown.issues[0].path, "shipId");
      assert.ok(unknown.issues[0].alternatives.includes("a-1"));
      const branchIds = [];
      for (const branch of ["failed", "coast"]) branchIds.push(value(await rpc("orders", {
        draftId: draft.draftId, snapshotId, stage: true, branch,
        changes: [{ hulls: ["a-1"], actions: [{ action: "coast" }] }],
      })).branchId);
      const preview = value(await rpc("preview_draft", { draftId: draft.draftId, snapshotId, horizon: 60, alternatives: branchIds }));
      assert.equal(preview.commitment.draftId, draft.draftId);
      assert.equal(preview.commitment.preview.status, "alternatives-only");
      assert.deepEqual(preview.comparison.rows.map(r => [r.alternative, r.error ?? r.flight]), [["failed", "GUIDANCE_TIMEOUT"], ["coast", "standing"]]);
      const wrong = value(await rpc("inspect_preview", { previewId: preview.previewId, name: "missing" }));
      assert.equal(wrong.issues[0].path, "name");
      assert.deepEqual(wrong.issues[0].alternatives, ["failed", "coast"]);
      const failed = value(await rpc("inspect_preview", { previewId: preview.previewId, name: "failed" }));
      assert.equal(failed.error.issues[0].residual, 250);
      assert.match(failed.recovery, /does not prove physical impossibility/);
      const wrongShip = value(await rpc("inspect_preview", { previewId: preview.previewId, name: "coast", shipId: "not-own" }));
      assert.equal(wrongShip.issues[0].path, "shipId");
      assert.deepEqual(wrongShip.issues[0].alternatives, ["a-1"]);
      const rejected = value(await rpc("validate_draft", { draftId: draft.draftId, snapshotId }));
      assert.equal(rejected.valid, false);
      assert.equal(rejected.next.tool, "orders");
      const recovery = value(await rpc("recovery_status"));
      assert.equal(recovery.draft.valid, false);
      assert.equal(recovery.rejected.result.valid, false);
      assert.deepEqual(recovery.rejected.issues, rejected.issues);
      checked = true;
    } finally { await bridge.close(); }
    return {};
  } } }).step();
  assert.equal(checked, true, JSON.stringify(result.lastError));
  assert.equal(result.lastError.code, "PLAYER_INCOMPLETE");
});
test("controller publishes compact forecasts while exact 24-point pages and durable raw forecasts remain unchanged", async t => {
  const f = await controllerFixture(t);
  const forecast = { start: 900, end: 2700, assumptions: "Delivered CV estimates; own numerical integration.",
    notices: [{ code: "PREVIEW_HORIZON_LIMIT", severity: "info", message: "No failure was predicted." }],
    validation: { sealingValidated: false }, paths: [{ id: "a-1", status: "running", horizonLimited: true,
      previewCoverage: { status: "not-reached-within-preview", through: 2700 },
      propulsion: { deltaV: 12 }, points: Array.from({ length: 181 }, (_, i) => ({
        time: 900 + i * 10, x: i * 20, y: 0, vx: 2, vy: 0, layer: i < 80 ? 2 : 1,
        segment: i < 80 ? 0 : 1, legIndex: 0, mode: "translate",
      })) }] };
  const original = clone(forecast), request = (url, options) => url.endsWith("/preview") ?
    Promise.resolve(Response.json(forecast)) : f.request(url, options);
  let checked = false;
  const runtime = await playerRuntime(f.controller, { request, provider: { async run({ tools }) {
    const snapshotId = (await tools.situation.call({})).snapshotId;
    const draft = await tools.draft_edit.call({ snapshotId });
    const response = await tools.preview_draft.call({ draftId: draft.draftId, snapshotId, horizon: 1800,
      approach: { shipIds: ["a-1"], contactId: "unseen" } });
    assert.equal(response.approachPlot.rows[0].status, "unavailable");
    assert.equal(response.approachPlot.arrivalTogether.integratedRoute.withinTolerance, null);
    assert.equal(response.snapshotId, snapshotId);
    assert.equal(response.commitment.draftId, draft.draftId);
    assert.equal(response.commitment.preview.status, "compatible");
    assert.equal(response.commitment.preview.horizonSeconds, 1800);
    let departure = await tools.inspect.call({ kind: "ship", id: "a-1", facet: "departure" }), preview;
    for (;;) {
      preview = departure.data.find(row => row.record === "preview");
      if (preview || !departure.next) break;
      departure = await tools.inspect.call(departure.next);
    }
    assert.equal(preview.status, "compatible");
    assert.equal(preview.previewId, response.previewId);
    assert.equal(response.forecast, undefined);
    assert.equal(response.routes[0].shipId, "a-1");
    const history = await tools.inspect_preview.call({ previewId: response.previewId, shipId: "a-1", facet: "history" });
    assert.deepEqual(history.previewCoverage, forecast.paths[0].previewCoverage);
    assert.ok(Buffer.byteLength(JSON.stringify(response)) < tools.preview_draft.resultBytes);
    assert.ok(Buffer.byteLength(JSON.stringify(tools.preview_draft.summary(response))) < 4096);
    const coordination = await tools.inspect_preview.call({ previewId: response.previewId, facet: "coordination" });
    assert.equal(coordination.rows[0].shipId, "a-1");
    assert.equal(coordination.rows[0].firstExposureAt, null);
    let args = { previewId: response.previewId, shipId: "a-1", facet: "history" }, points = [];
    do {
      const page = await tools.inspect_preview.call(args);
      assert.ok(page.points.length <= 24);
      assert.deepEqual(page, await tools.inspect_preview.call(args));
      points.push(...page.points); args = page.next;
    } while (args);
    assert.deepEqual(points, original.paths[0].points);
    const persisted = await readJSON(path.join(f.controller, "preview.json"));
    assert.deepEqual(persisted.result, original);
    checked = true;
    return {};
  } } }).step();
  assert.equal(checked, true, JSON.stringify(runtime.lastError));
  assert.deepEqual(forecast, original);
});
test("G39 six-hull scoped coordination and route queries return only the selected decision report", async t => {
  const o = observation(6);
  for (const ship of o.own) {
    ship.flight = { mode: "strike", contactId: `local-${ship.id}`, startedAt: 880, horizon: 240 };
    const contact = { id: ship.flight.contactId, ownerId: ship.id, kind: "track", layer: ship.layer,
      x: ship.x + 1000, y: ship.y, vx: 0, vy: 0, epoch: 900, measurementEpoch: 740, deliveredAt: 899,
      origin: { observerId: ship.id, trackId: `original-${ship.id}` }, positionSigma: 10 };
    ship.receivedIntel = { contacts: { [contact.id]: contact } };
    o.contacts.push(contact);
  }
  const f = await controllerFixture(t, o), forecast = { start: 900, end: 960, paths: o.own.map(ship => ({
    id: ship.id, status: "running", goalReachedAt: 910,
    phases: { arrival: { at: 910, goal: "strike" } },
    previewCoverage: { status: "complete", through: 960 },
    captureApproach: { bodyId: "body-1", assessedThrough: 960, captureReady: { epoch: 910,
      altitude: 150, altitudeLimit: 160, captureSpeedResidual: 1, speedLimit: 8 },
      continuity: { met: false, firstLoss: { epoch: 920 } } },
    points: Array.from({ length: 61 }, (_, i) => ({ time: 900 + i, x: ship.x + i, y: 0,
      layer: ship.layer, vx: 1, vy: 0, mode: "strike", legIndex: 0 })),
  })) };
  const request = (url, options) => url.endsWith("/preview") ?
    Promise.resolve(Response.json(forecast)) : f.request(url, options);
  let checked = false;
  const runtime = await playerRuntime(f.controller, { request, provider: { async run({ tools }) {
    const { snapshotId } = await tools.situation.call({});
    const draft = await tools.draft_edit.call({ snapshotId, continue: o.own.map(s => s.id) });
    const { previewId } = await tools.preview_draft.call({ draftId: draft.draftId, snapshotId, horizon: 60,
      approach: { shipIds: o.own.map(s => s.id), contactId: o.contacts[0].id } });
    for (const ship of o.own) for (const facet of ["coordination", "route"]) {
      const response = await tools.inspect_preview.call({ previewId, shipId: ship.id, facet });
      assert.deepEqual((response.rows || response.routes).map(row => row.shipId), [ship.id]);
      assert.equal(response.approachPlot, undefined, "a saved fleet approach must not defeat the ship scope");
      assert.equal(response.report.shipId, ship.id);
      assert.equal(response.report.target.localId, ship.flight.contactId);
      assert.equal(response.report.target.originalObservedAt, 740);
      assert.equal(response.report.target.originalAgeSeconds, 160);
      assert.equal(response.report.target.origin.trackId, `original-${ship.id}`);
      assert.equal(response.report.flightClock.elapsedSeconds, 20);
      assert.equal(response.report.continuousEligibility.eligibleAt, 910);
      assert.equal(response.report.continuousEligibility.continuity.metAtHorizon, false);
      assert.equal(response.report.continuousEligibility.continuity.firstLossAt, 920);
      assert.equal(response.report.sealReadiness.maySealWholeDraft, false);
      assert.ok(Buffer.byteLength(JSON.stringify(response)) < 4096);
    }
    await tools.validate_draft.call({ draftId: draft.draftId, snapshotId });
    const validated = await tools.inspect_preview.call({ previewId, shipId: "a-1", facet: "route" });
    assert.equal(validated.report.sealReadiness.maySealWholeDraft, true);
    checked = true; return {};
  } } }).step();
  assert.equal(checked, true, JSON.stringify(runtime.lastError));
});
test("preview infrastructure diagnostics survive the commander tool boundary without invalidating its draft", async t => {
  const f = await controllerFixture(t), issue = { code: "PREVIEW_UNAVAILABLE", shipId: "a-1", legIndex: null,
    field: "flight", path: "groups[0].flight", message: "Internal preview failure.",
    recovery: "Keep the validated draft; inspect flight and validation forecasts." };
  let pendingId;
  const request = async (url, options) => {
    if (!url.endsWith("/preview")) return f.request(url, options);
    if (JSON.parse(options.body).horizon === 180) return Response.json({ start: 900, end: 1080, paths: [] });
    const attempt = await readJSON(path.join(f.controller, "preview-request.json"));
    assert.equal(attempt.status, "pending"); assert.equal(attempt.completedForecast, false);
    pendingId = attempt.id;
    return Response.json({ code: issue.code, message: issue.message, issues: [issue], recovery: issue.recovery }, { status: 500 });
  };
  let checked = false;
  await playerRuntime(f.controller, { request, provider: { async run({ tools }) {
    const { snapshotId } = await tools.situation.call({});
    const draft = await tools.draft_edit.call({ snapshotId });
    await tools.validate_draft.call({ draftId: draft.draftId, snapshotId });
    const retained = await tools.preview_draft.call({ draftId: draft.draftId, snapshotId, horizon: 180 });
    await assert.rejects(tools.preview_draft.call({ draftId: draft.draftId, snapshotId, horizon: 300 }), error => {
      assert.notEqual(error.code, "INVALID_COMMAND");
      assert.equal(error.serverError.code, "PREVIEW_UNAVAILABLE");
      assert.deepEqual(error.issues, [issue]);
      assert.match(error.recovery, /Keep the validated draft/);
      assert.equal(error.previewId, pendingId); assert.equal(error.previewAttempt.status, "failed");
      const projected = require("../officer-context.cjs").toolError({ ...error, previewAttempt: {
        ...error.previewAttempt, auth: "private-ignored-field" } }, { tools: ["recovery_status"] });
      assert.equal(projected.previewId, pendingId); assert.equal(projected.previewAttempt.status, "failed");
      assert.equal(projected.previewAttempt.auth, undefined);
      assert.ok(Buffer.byteLength(JSON.stringify(projected)) < 4096);
      return true;
    });
    const status = await tools.recovery_status.call({});
    assert.equal(status.draft.id, draft.draftId);
    assert.equal(status.draft.valid, true);
    assert.equal(status.previewAttempt.id, pendingId);
    assert.equal(status.previewAttempt.completedForecast, false);
    assert.equal(status.previewAttempt.retainedForecast.previewId, retained.previewId);
    assert.equal((await tools.inspect_preview.call({ previewId: pendingId, facet: "status" })).status, "failed");
    assert.deepEqual((await tools.inspect_preview.call({ previewId: retained.previewId })).ships, []);
    await atomicJSON(path.join(f.controller, "preview-request.json"), { id: "abandoned-preview", status: "pending",
      completedForecast: false, draftId: draft.draftId, snapshotId, horizon: 300 });
    assert.equal((await tools.recovery_status.call({})).previewAttempt.status, "interrupted");
    assert.equal((await tools.inspect_preview.call({ previewId: "abandoned-preview", facet: "status" })).status, "interrupted");
    checked = true; return {};
  } } }).step();
  assert.equal(checked, true);
});
test("commander forecasts reject late replies, obsolete drafts and foreign group members", async t => {
  const f = await controllerFixture(t), pending = [];
  let started;
  const request = (url, options) => {
    if (!url.endsWith("/preview")) return f.request(url, options);
    const horizon = JSON.parse(options.body).horizon, result = { start: 900, end: 900 + horizon, paths: [] };
    if (horizon === 200) return Promise.resolve(Response.json(result));
    return new Promise(resolve => { pending.push(() => resolve(Response.json(result))); started?.(); });
  };
  let checked = false;
  const runtime = await playerRuntime(f.controller, { request, provider: { async run({ tools }) {
    const snapshotId = (await tools.situation.call({})).snapshotId;
    const draft = await tools.draft_edit.call({ snapshotId, shipIds: ["a-1", "a-2"],
      patch: { systems: { sensor: { active: false } } } });
    await assert.rejects(tools.draft_edit.call({ snapshotId, shipIds: ["a-1", "b-1"],
      patch: { systems: { sensor: { active: true } } } }), { code: "INVALID_COMMAND" });
    const waiting = new Promise(resolve => { started = resolve; });
    const old = tools.preview_draft.call({ draftId: draft.draftId, snapshotId, horizon: 100 }).catch(error => error);
    await waiting;
    const current = await tools.preview_draft.call({ draftId: draft.draftId, snapshotId, horizon: 200 });
    pending.shift()();
    assert.equal((await old).code, "STALE_PREVIEW");
    assert.deepEqual((await tools.inspect_preview.call({ previewId: current.previewId })).ships, []);
    assert.equal((await readJSON(path.join(f.controller, "preview.json"))).id, current.previewId);
    assert.equal((await tools.recovery_status.call({})).previewAttempt.id, current.previewId);
    const waitingAgain = new Promise(resolve => { started = resolve; });
    const changing = tools.preview_draft.call({ draftId: draft.draftId, snapshotId, horizon: 100 }).catch(error => error);
    await waitingAgain;
    await tools.draft_edit.call({ snapshotId, draftId: draft.draftId, shipIds: ["a-1", "a-2"],
      patch: { systems: { sensor: { active: true } } } });
    pending.shift()();
    assert.equal((await changing).code, "STALE_PREVIEW");
    await assert.rejects(tools.inspect_preview.call({ previewId: current.previewId }), { code: "STALE_PREVIEW" });
    checked = true;
    return {};
  } } }).step();
  assert.equal(checked, true, JSON.stringify(runtime.lastError));
});
test("validated draft cannot seal after time/commit changes or stored payload hash alteration", async t => {
  for (const kind of ["boundary", "hash"]) {
    const f = await controllerFixture(t); let time = Date.now(), id, snapshotId;
    await playerRuntime(f.controller, { request: f.request, now: () => time, provider: { async run({ tools }) {
      snapshotId = (await tools.situation.call({})).snapshotId;
      const d = await tools.draft_edit.call({ snapshotId }); id = d.draftId;
      await tools.validate_draft.call({ draftId: id, snapshotId });
      throw Object.assign(new Error("Disconnect"), { code: "CAPTAIN_TRANSPORT" });
    } } }).step();
    if (kind === "boundary") f.current.time++;
    else {
      const file = path.join(f.controller, "state.json"), state = await readJSON(file);
      state.draft.input.command.duration = 60; await atomicJSON(file, state);
    }
    time += 60000;
    await playerRuntime(f.controller, { request: f.request, now: () => time, provider: { async run({ tools }) {
      await assert.rejects(tools.seal_draft.call({ draftId: id, snapshotId }), { code: "INVALID_COMMAND" }); return {};
    } } }).step();
    assert.equal(f.submitted, null);
  }
});
test("captain shared tools enforce typed own-only authority and return complete directives in one named call", async () => {
  const o = observation(1), own = o.own[0], program = { ...Captains.standingOrders(),
    orders: "Complete mission. ".repeat(100), authority: { flightModes: ["coast"], systems: ["sensor"], moduleMissions: true } };
  const packet = { own, contacts: [], bodies: o.bodies, intelligence: { contacts: [], bearings: [], survey: o.relic,
    operations: [], messages: [], friendly: [] }, time: o.time, standingOrders: program, fleetDirective: { program }, events: [], hpLoss: 0 };
  const c = O.toolsFor(packet, { tools: { validate: async () => ({ valid: true }) } });
  assert.deepEqual((await c.tools.inspect.call({ kind: "officers", id: own.id, facet: "directive" })).data, packet.fleetDirective);
  await assert.rejects(c.tools.stage_actions.call({ changes: [{ action: "burn", power: 1, heading: 1, duration: 10 }] }), { code: "INVALID_COMMAND" });
  await assert.rejects(c.tools.stage_actions.call({ changes: [{ action: "coast", shipId: "other" }] }), { code: "INVALID_COMMAND" });
  await c.tools.stage_actions.call({ changes: [{ action: "sensor", settings: { active: false } }] });
  await c.tools.stage_actions.call({ changes: [{ action: "module", mission: { moduleId: "a-1:capture-1", kind: "reset" } }] });
  await c.tools.submit_decision.call({ reason: "Preserve the route and empty capture slot." });
  assert.equal(c.decision().orders.flight, undefined);
  assert.equal(c.decision().orders.moduleMissions["a-1:capture-1"], null);
  assert.equal(c.tools.submit_decision.completion, true);
});
test("a no-patch durable continuation explicitly enumerates every hull and retains all existing clocks", async t => {
  const f = await controllerFixture(t);
  const result = await playerRuntime(f.controller, { request: f.request, provider: { async run({ tools }) {
    const s = await tools.situation.call({});
    const d = await tools.draft_edit.call({ snapshotId: s.snapshotId, continue: f.current.own.map(ship => ship.id),
      rollout: { duration: 600, continueWindows: 6 } });
    assert.deepEqual(d.edits, []);
    await tools.validate_draft.call({ draftId: d.draftId, snapshotId: s.snapshotId });
    await tools.seal_draft.call({ draftId: d.draftId, snapshotId: s.snapshotId }); return {};
  } } }).step();
  assert.equal(result.phase, "waiting");
  assert.deepEqual(f.submitted.command, { duration: 600, continueWindows: 6, groups: [], continue: f.current.own.map(ship => ship.id) });
  const w = S.create(1573, 12, { decisionCadence: "fixed-planning" });
  for (const side of ["a", "b"]) S.deploy(w, side, S.initialPlan(side, w.entryBearings[side], w.arrival));
  const own = w.ships.filter(s => s.side === "a");
  S.applyCommands(w, "a", { continue: own.slice(1).map(ship => ship.id),
    groups: [{ shipIds: [own[0].id], flight: { mode: "burn", heading: 1, power: 1, duration: 60 } }] });
  const before = clone(own.map(s => ({ flight: s.flight, flightProgress: s.flightProgress, captureSince: s.captureSince, extraction: s.extraction })));
  S.applyCommands(w, "a", f.submitted.command);
  assert.deepEqual(clone(own.map(s => ({ flight: s.flight, flightProgress: s.flightProgress, captureSince: s.captureSince, extraction: s.extraction }))), before);
  const guide = P.rules(P.commander(observation()), "cadence").text;
  assert.match(guide, /600-second sync grid/); assert.match(guide, /your next 1–6 grid marks/); assert.match(guide, /own eligible events/);
});
test("actual MCP mutation schemas resolve every nested reference and reject malformed edits without relying on client validation", async t => {
  const f = await controllerFixture(t);
  await playerRuntime(f.controller, { request: f.request, provider: { async run({ tools }) {
    const context = new ResultStore();
    const bridge = await serveTools(tools, AbortSignal.timeout(5000), 8, context);
    try {
      let id = 0;
      const rpc = async (method, params) => (await (await fetch(bridge.config.url, { method: "POST",
        headers: { "Content-Type": "application/json", Authorization: bridge.config.headers.Authorization },
        body: JSON.stringify({ jsonrpc: "2.0", id: ++id, method, params }) })).json()).result;
      const listed = (await rpc("tools/list")).tools;
      assert.deepEqual(listed.map(t => t.name), [...gameplayToolNames, "read_context_result"],
        "Injected providers receive the exact production surface, including bounded fallback paging.");
      const persona = await fs.readFile(path.join(__dirname, "../.github/agents/cbeams-player.md"), "utf8");
      const fixedStartupBytes = Buffer.byteLength(JSON.stringify({ persona, bootstrap: "", tools: listed }));
      t.diagnostic(`Planning tools/list=${Buffer.byteLength(JSON.stringify(listed))} bytes; fixed startup=${fixedStartupBytes}; old 95-byte READY startup=${fixedStartupBytes + 95}; mutation schemas=${JSON.stringify(Object.fromEntries(listed.filter(t => ["draft_edit", "orders", "preview_draft"].includes(t.name)).map(t => [t.name, Buffer.byteLength(JSON.stringify(t.inputSchema))])))}.`);
      for (const name of ["observe", "protocol", "deploy", "validate", "submit_validated", "preview"])
        assert.equal(tools[name], undefined, `No hidden compatibility backdoor: ${name}`);
      assert.equal(listed.find(t => t.name === "read_draft").inputSchema.properties.path, undefined);
      for (const tool of listed) assertWireSchema(tool.inputSchema, `planning ${tool.name}`);
      for (const name of ["validate_draft", "seal_draft", "preview_draft", "orders"]) {
        const root = listed.find(t => t.name === name)?.inputSchema;
        assert.ok(root, name);
        function check(value) {
          if (!value || typeof value !== "object") return;
          if (value.$ref) assert.ok(root.$defs[value.$ref.split("/").at(-1)], `${name}: ${value.$ref}`);
          if (value.type === "object") assert.ok(value.properties || typeof value.additionalProperties === "object", `${name}: bare object`);
          Object.values(value).forEach(check);
        }
        check(root);
      }
      const s = await tools.situation.call({});
      const reply = await rpc("tools/call", { name: "orders", arguments: {
        snapshotId: s.snapshotId, stage: true, changes: [{ hulls: ["a-1"], actions: [{ action: "coast", teleporter: true }] }],
      } });
      assert.equal(reply.isError, true);
      const error = JSON.parse(reply.content[0].text);
      assert.equal(error.code, "INVALID_COMMAND");
      assert.equal(error.issues[0].path, "input.changes[0].actions[0].teleporter");
      assert.ok(error.issues[0].allowedFields.includes("duration"));
      assert.equal(error.correctiveCall, undefined);
      assert.match(error.recovery, /No action was applied/);
      assert.equal((await tools.recovery_status.call({})).draft, null);
      const badRead = await rpc("tools/call", { name: "read_draft", arguments: { path: ["input"] } });
      assert.equal(badRead.isError, true);
      assert.equal(JSON.parse(badRead.content[0].text).issues[0].path, "input.path");
    } finally { await bridge.close(); }
    return {};
  } } }).step();
});
test("deployment MCP publishes complete typed assembly without inactive command schemas or conversation admission", async t => {
  const initial = { ...observation(0), phase: "deployment", turn: 0, time: 0,
    costs: S.COSTS,
    plan: { bearing: 0, heading: 0, speed: 240, ships: [{ id: "a-1", name: "Scout", offset: 0,
      modules: { drive: 1, sensor: 1 }, systems: { sensor: { active: false } } }] } };
  const f = await controllerFixture(t, initial);
  const result = await playerRuntime(f.controller, { request: f.request, provider: { async run({ tools, prompt }) {
    const deployment = gameplayToolNamesFor("deployment", false);
    assert.deepEqual(Object.keys(tools), deployment);
    assert.equal(deployment.includes("deployment_strategy"), true);
    assert.deepEqual(gameplayToolNamesFor("deployment"), deployment);
    assert.deepEqual(gameplayToolNamesFor("planning"), gameplayToolNames);
    const context = new ResultStore();
    const bridge = await serveTools(tools, AbortSignal.timeout(5000), 8, context);
    try {
      const listed = (await (await fetch(bridge.config.url, { method: "POST",
        headers: { "Content-Type": "application/json", ...bridge.config.headers },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }) })).json()).result.tools;
      assert.deepEqual(listed.map(tool => tool.name), [...deployment, "read_context_result"]);
      for (const tool of listed) assertWireSchema(tool.inputSchema, `deployment ${tool.name}`);
      assert.equal(listed.find(tool => tool.name === "inspect").inputSchema.properties.facet.type, "string");
      for (const name of ["orders", "preview_draft", "inspect_preview"]) assert.equal(tools[name], undefined);
      const edit = listed.find(tool => tool.name === "assemble").inputSchema;
      const assemblyPlan = { ...initial.plan, ships: initial.plan.ships.map(({ systems, ...ship }) => ship) };
      C.validate({ snapshotId: "boundary", action: "fit", plan: assemblyPlan }, edit);
      for (const [key, value] of Object.entries({ rollout: { duration: 600 }, patch: { flight: { mode: "coast" } },
        reconfigure: [], shipId: "a-1" })) {
        assert.throws(() => C.validate({ snapshotId: "boundary", action: "use-current", [key]: value }, edit),
          error => error.issues[0].path === `input.${key}`);
      }
      const s = await tools.situation.call({});
      await assert.rejects(tools.assemble.call({ snapshotId: s.snapshotId, action: "use-current", rollout: { duration: 600 } }),
        error => error.code === "INVALID_COMMAND" && error.issues[0].path === "input.rollout");
      assert.equal((await tools.recovery_status.call({})).draft, null);
      await strategy(tools);
      const draft = await tools.draft_edit.call({ snapshotId: s.snapshotId, plan: assemblyPlan });
      assert.deepEqual((await tools.read_draft.call({ draftId: draft.draftId, facet: "input" })).input.plan,
        C.normalizeDeployment(initial.plan, require("../game-model.js").defaultOrders()));
      const validated = await tools.validate_draft.call({ draftId: draft.draftId, snapshotId: s.snapshotId });
      assert.equal(validated.reflexGaps, undefined, "Assembly omits planning-only reflex installation warnings.");
      assert.ok(Buffer.byteLength(JSON.stringify(validated)) <= 4096);
      assert.ok(validated.defaults.total > 0);
      assert.ok(validated.defaults.rows.some(row => row.path.endsWith("navigation") && row.values.mode === "coast"));
      const persona = await fs.readFile(path.join(__dirname, "../.github/agents/cbeams-player.md"), "utf8");
      const startupUpperBound = Buffer.byteLength(JSON.stringify({ persona, bootstrap: "x".repeat(256),
        tools: listed }));
      assert.ok(Buffer.byteLength(JSON.stringify(listed)) < 16384, `${Buffer.byteLength(JSON.stringify(listed))} deployment tool bytes`);
      assert.equal(context.stats().nativeManaged, true);
      t.diagnostic(`Deployment tools/list=${Buffer.byteLength(JSON.stringify(listed))} bytes; startup payload=${startupUpperBound}; prompt=${Buffer.byteLength(JSON.stringify({ prompt }))}.`);
    } finally { await bridge.close(); }
    return {};
  } } }).step();
  assert.equal(result.lastError?.code, "PLAYER_INCOMPLETE", JSON.stringify(result.lastError));
});
test("public captain ephemerides match current public commander poses without sharing commander evidence", () => {
  const w = S.create(1573);
  for (const side of ["a", "b"]) S.deploy(w, side, S.initialPlan(side, w.entryBearings[side], w.arrival));
  w.time = 12345;
  const packet = Captains.observation(w, S, w.ships[0]);
  for (const body of packet.bodies) {
    const pose = S.bodyPose(w.bodies, body.id, w.time);
    assert.equal(body.x, pose.x); assert.equal(body.y, pose.y);
  }
  w.intel.a.bodyEvidence = { "undelivered-secret": { status: "surveyed" } };
  assert.equal(JSON.stringify(P.situation(P.captain(Captains.observation(w, S, w.ships[0])))).includes("undelivered-secret"), false);
});
test("independent module captures remain visible while ship flight coasts; public atlas retains all exact layer endpoints", () => {
  const o = observation(1), ship = o.own[0];
  ship.flight = { mode: "coast" };
  ship.inventory[1].captureState = { flight: { mode: "capture", bodyId: "body-2", moduleId: ship.inventory[1].id },
    extraction: { status: "awaiting-evidence", excavation: 40, coupling: 0 } };
  const m = P.mission(P.commander(o), ship), s = P.situation(P.commander(o));
  assert.equal(m.activeFlight.mode, "coast");
  assert.equal(m.moduleOperations[0].prerequisites.evidence, "unknown");
  assert.equal(m.moduleOperations[0].prerequisites.altitude.met, false);
  assert.equal(s.ships[0].moduleOperations[0].excavation, 40);
  o.gateways = [{ id: "gate", layer: 2, toLayer: 1, x: 10, y: 20, aperture: 2000 },
    { id: "gate", layer: 1, toLayer: 2, x: 40, y: 80, aperture: 2000 }];
  const atlas = P.inspect(P.commander(o), { kind: "map" }).data;
  assert.deepEqual(atlas.gateways, o.gateways);
  assert.equal(atlas.bodies.length, 8);
  assert.equal(P.inspect(P.commander(o), { kind: "map", id: "gate" }).data.length, 2);
});
test("exceptional own hulls after index twelve are prioritized and all omitted failures retain exact inspect references", () => {
  const o = observation(25);
  o.own[24].flightProgress = { index: 0, status: "failed", failure: { code: "LAST_HULL_FAILED" } };
  o.own[23].cargoCount = 1;
  o.own[22].captain = { lastDecision: { error: { code: "CAPTAIN_FAILED" } } };
  let s = P.situation(P.commander(o));
  assert.ok(s.ships.some(r => r.id === "a-25" && r.failure.code === "LAST_HULL_FAILED"));
  assert.ok(s.ships.some(r => r.id === "a-24" && r.cargo[0] === 1));
  assert.ok(s.ships.some(r => r.id === "a-23" && r.officerAttention));
  for (const own of o.own) own.flightProgress = { index: 0, status: "failed", failure: { code: "EVERY_HULL_FAILED" } };
  s = P.situation(P.commander(o));
  assert.equal(s.attention.totals.failed, 25);
  assert.equal(s.attention.omittedCounts.failed + s.ships.length, 25);
  assert.ok(s.attention.omitted.length > 0);
  for (const omitted of s.attention.omitted) {
    assert.ok(omitted.flags.includes("failed"));
    assert.equal(P.inspect(P.commander(o), omitted.inspect).data.failure.code, "EVERY_HULL_FAILED");
  }
  assert.match(s.attention.meaning, /not invalid holds/);
});
test("six enemy track hypotheses stay visible through truthful region threat/near-own/age rollups", () => {
  const o = observation(1);
  o.contacts = Array.from({ length: 6 }, (_, i) => ({ id: `h-${i}`, kind: "track", layer: 0,
    x: 10000 + i * 1000, y: 0, vx: 0, vy: 0, epoch: 899 }));
  const view = P.commander(o), s = P.situation(view);
  assert.equal(s.spatial.currentHypotheses, 6);
  assert.equal(s.spatial.nearOwnCount, 3);
  const bin = s.regions[0];
  assert.equal(bin.count, 6); assert.equal(bin.current, 6);
  assert.equal(bin.nearOwnCount, 3); assert.equal(bin.minRangeToOwn, 0); assert.equal(bin.newestAge, 1);
  assert.match(s.spatial.meaning, /not physical enemy counts/);
  assert.equal(new Set(P.inspect(view, { kind: "region", id: bin.id }).data.map(c => c.id)).size, 6);
  o.contacts.push({ id: "bearing", kind: "bearing", layer: 0, receiverX: 10000, receiverY: 0,
    bearing: 1, bearingSigma: .1, epoch: 899 });
  o.contacts.push({ id: "other-layer", kind: "track", layer: 1, x: 10000, y: 0, vx: 0, vy: 0, epoch: 890 });
  const bins = P.inspect(P.commander(o), { kind: "region" }).data;
  for (const r of bins.filter(b => b.id.includes("bearings") || b.id.startsWith("layer-1:"))) {
    assert.equal(r.minRangeToOwn, null); assert.equal(r.nearOwnCount, 0);
  }
});
test("shared combat guide uses public emission constants and promises only delivered, unlabelled passive evidence", () => {
  const guide = P.rules(P.commander(observation()), "combat");
  assert.deepEqual(guide.constants.emissions, require("../module-physics.js").EMISSIONS);
  assert.match(guide.text, /per live detonating physical warhead/);
  assert.match(guide.text, /per actually discharged laser/);
  assert.match(guide.text, /without revealing emitter counts\/IDs/);
  assert.match(guide.text, /no free active range/);
  assert.match(guide.text, /Strategic sensing integrates finite arrival\/duty windows/);
  assert.match(guide.text, /Tactical sensing retains existing 0\.5 s samples/);
  assert.match(guide.text, /not full thermal balance or calibrated balance/);
  assert.match(guide.text, /clear higher-priority eligible contacts/);
  assert.match(guide.text, /engaged-interposer/);
  assert.match(guide.text, /targetIds:\[A,B,C\]/);
  assert.match(guide.text, /including for explicit targets/);
  assert.doesNotMatch(guide.text, /not currently modeled/);
});
test("G18 tier coverage distinguishes genuine gaps, drafted coverage and unchanged warnings", async t => {
  const o = observation(4);
  o.own[0].captain = { program: { ...Captains.standingOrders(), watch: { options: [], wakeWhen: [{ id: "beam", condition: { type: "incoming-beams" } }] } }, revision: 1 };
  o.own[1].captain = { program: { ...Captains.standingOrders(), authority: { flightModes: ["coast"], systems: [] },
    responses: [{ id: "r", when: "damage", description: "Coast.", orders: { flight: { mode: "coast" } } }] }, revision: 1 };
  o.own[2].captain = { program: Captains.standingOrders(), revision: 0 };
  const before = JSON.stringify(o), view = P.commander(o);
  const expected = ["a-3", "a-4"];
  const first = P.decisionBriefing(view, { initialDecision: true }).state.captainCoverage;
  assert.deepEqual(first.shipIds, expected);
  assert.deepEqual(first.counts, { reflex: 1, md1: 1, captainWake: 1, none: 2 });
  assert.match(first.line, /Coming window:.*named contingencies.*chooses executable standing options.*no reflexes or model responses/);
  assert.ok(Buffer.byteLength(JSON.stringify(first)) < 1500, "grouped consequences plus IDs, not prose per hull");
  assert.deepEqual(P.situation(view).captainCoverage, first);
  assert.deepEqual(P.briefing(view).state.captainCoverage, first, "the planning board carries it");
  const continued = P.compactAgentObservation(o);
  assert.deepEqual(continued.captainCoverage, first, "continue_orders/seal results carry the line");
  assert.deepEqual(P.situationSummary(continued).captainCoverage, first, "the bounded fallback summary keeps it");
  const drafted = P.decisionSituation(view, { command: { groups: [{ shipIds: ["a-3"], captain: o.own[1].captain.program }] } });
  assert.deepEqual(drafted.captainCoverage.shipIds, ["a-4"], "a drafted watch/response counts; nothing is installed");
  assert.equal(JSON.stringify(o), before, "the view never installs orders");
  for (const ship of o.own.slice(2)) ship.captain = clone(o.own[1].captain);
  assert.equal(P.decisionBriefing(P.commander(o)).state.captainCoverage.counts.none, 0);
  assert.deepEqual(P.compactAgentObservation(o).captainCoverage.shipIds, []);
  const baseline = P.semanticSnapshot(P.commander(o));
  const unchanged = P.decisionSituation(P.commander({ ...o, time: o.time + 60 }), { baseline }).captainCoverage;
  assert.equal(unchanged.unchanged, true);
  assert.equal(unchanged.line, undefined, "unchanged coverage never repeats its warning");
  o.own[0].captain.coalescedWake = { availableAt: o.time + 120 };
  const capped = P.decisionSituation(P.commander(o), { baseline }).captainCoverage;
  assert.deepEqual(capped.capped, [["a-1", o.time + 120]]);
  assert.ok(capped.shipIds.includes("a-1"));
  assert.equal(P.situation(P.commander({ ...observation(2), phase: "deployment" })).captainCoverage, undefined);
});
test("G15 regression: default validate_draft is a bounded summary that names every blocker/warning code and hull", () => {
  const ids = ["a-1", "a-2", "a-3", "a-4", "a-5"], long = "x".repeat(400);
  const transitions = Array.from({ length: 60 }, (_, i) => ({ t: i * 10, x: i * 1000, y: i * 2000, vx: 1, vy: 2, mode: "burn" }));
  const warnings = ids.flatMap(shipId => ["CAPTAIN_STANDING_REMOVED", "LOW_ENERGY", "FORECAST_EXHAUSTED"]
    .map(code => ({ code, shipId, message: `${code} on ${shipId}: ${long}` })));
  const full = { valid: false, draftId: "d1", revision: 3, snapshotId: "s1", hash: "h", spent: 125, unspent: 0, duration: 600,
    issues: [{ code: "PREDICTED_GOAL_TIMEOUT", shipId: "a-2", message: `timeout ${long}` },
      { code: "PREDICTED_GOAL_TIMEOUT", shipId: "a-4", message: `timeout ${long}` }],
    warnings, forecast: ids.map(shipId => ({ shipId, status: "partial", transitions })),
    routeAssessment: { paths: ids.map(shipId => ({ shipId, goalReachedAt: null, samples: transitions })) },
    review: { commitOccurred: false, globalBlockers: [], ships: ids.map(shipId => ({ shipId, change: shipId === "a-1" ? "held" : "edited",
      flight: "replaced", blockers: [], warnings: [{ code: "WIDE_UNCERTAINTY", message: long }] })) } };
  assert.ok(Buffer.byteLength(JSON.stringify(full)) > 40000, "fixture resembles the G15 46 KB answer");
  const summary = P.validationSummary(full), size = Buffer.byteLength(JSON.stringify(summary));
  assert.ok(size <= 4096, `routine answer ${size} bytes`);
  assert.equal(summary.valid, false); assert.equal(summary.blockers, 2); assert.equal(summary.warningCount, 20);
  assert.deepEqual(summary.byCode[0], { severity: "blocker", code: "PREDICTED_GOAL_TIMEOUT", count: 2, shipIds: ["a-2", "a-4"] });
  for (const code of ["CAPTAIN_STANDING_REMOVED", "LOW_ENERGY", "FORECAST_EXHAUSTED", "WIDE_UNCERTAINTY"])
    assert.deepEqual(summary.byCode.find(g => g.code === code).shipIds, ids, code);
  assert.equal(summary.byCode.reduce((n, g) => n + g.count, 0), 22, "every row is counted in byCode");
  assert.equal(summary.issues.length + summary.omitted.issueRows, 2, "blockers are never silently dropped");
  assert.equal(summary.warnings.length + summary.omitted.warningRows, 20, "omitted warning rows are explicit");
  assert.ok(summary.issues.length >= 1 && summary.omitted.warningRows > 0);
  assert.deepEqual(summary.hulls, { held: ["a-1"], edited: ["a-2", "a-3", "a-4", "a-5"], flightReplaced: ids });
  assert.deepEqual(summary.forecast[0], ["a-1", "partial"]);
  assert.deepEqual(summary.detail, { tool: "read_draft", arguments: { draftId: "d1", facet: "validation" } });
  assert.deepEqual(summary.diagnostics, { tool: "validate_draft",
    arguments: { draftId: "d1", snapshotId: "s1", detail: true }, fields: ["forecast", "routeAssessment"] });
  assert.equal(summary.review, undefined);
});
test("G15 regression: default combat views replace tens of thousands of rejected-aim counts with a per-hull status", () => {
  const o = midgameBoardFixture(), [shooter, starved] = o.own;
  const hypotheses = n => Array.from({ length: n }, (_, i) => ({ contactId: `bearing-${i}`, pulsesEmitted: 0, evaluated: 190, eligible: 0,
    at: 12300, evidenceAge: 60, withheld: { "stale-track": 120, "designated-track-not-delivered": 70 } }));
  o.turnReport.ships = {
    [shooter.id]: { counts: { "combat-fire": 3 }, fireControl: { startTime: 12000, endTime: 12340, targets: [...hypotheses(150),
      { contactId: "received-enemy", pulsesEmitted: 3, evaluated: 12, eligible: 3, lastFireAt: 12300, withheld: { "pulse-reach": 9 } }] } },
    [starved.id]: { counts: {}, fireControl: { startTime: 12000, endTime: 12340, targets: hypotheses(200) } } };
  const view = P.commander(o);
  for (const [name, combat] of [["board", P.briefing(view).state.board.combat], ["decision", P.decisionSituation(view).combat],
    ["bounded situation", P.situationSummary(P.decisionSituation(view)).combat]]) {
    assert.equal(combat.fireStatus.firing, 1, name);
    assert.equal(combat.fireStatus.pulsesEmitted, o.turnReport.counts["combat-fire"], name);
    assert.equal(combat.fireStatus.windowRejection, "pulse-reach", name);
    assert.deepEqual(combat.fireStatus.fired[0].targets, [["received-enemy", 3]], name);
    assert.match(combat.fireStatus.recovery, /pulse reach/, name);
    assert.match(combat.fireStatus.hitConfirmation, /^Not delivered/, name);
    assert.ok(!/28500|38000|rejectedAim|rejectedByReason/.test(JSON.stringify(combat)), `${name} hides raw counts`);
  }
  const hulls = P.decisionSituation(view).combat.hulls;
  assert.deepEqual(pickRow(hulls.find(h => h.shipId === shooter.id)), [3, true, "pulse-reach"]);
  assert.deepEqual(pickRow(hulls.find(h => h.shipId === starved.id)), [0, false, "insufficient-track-evidence"]);
  const page = P.inspect(view, { kind: "ship", id: starved.id, facet: "fire-control" });
  assert.equal(page.data.blockers["stale-track"], 24000, "exact counts stay behind the fire-control facet");
  function pickRow(h) { return [h.pulses, h.targetsEligible, h.windowRejection]; }
});
test("G16 regression: uncertainty-withheld fire names what raises eligibility and states once that hits are never confirmed", () => {
  const o = midgameBoardFixture(), [shooter, other] = o.own;
  o.turnReport.ships = {
    [shooter.id]: { counts: {}, fireControl: { startTime: 12000, endTime: 12340, targets: [
      { contactId: "far", pulsesEmitted: 0, evaluated: 229, eligible: 0, withheld: { "hit-probability-floor": 229 } }] } },
    [other.id]: { counts: {}, fireControl: { startTime: 12000, endTime: 12340, targets: [
      { contactId: "near", pulsesEmitted: 3, evaluated: 9, eligible: 3, withheld: {} }] } } };
  const combat = P.briefing(P.commander(o)).state.board.combat;
  assert.equal(combat.fireStatus.windowRejection, "hit-probability-floor");
  assert.match(combat.fireStatus.recovery, /close range or refresh ranged observations/);
  assert.match(combat.fireStatus.hitConfirmation, /no hit\/damage receipt/);
  const text = JSON.stringify(combat);
  assert.equal(text.split("no hit/damage receipt").length - 1, 1, "the hit-receipt limitation appears once, not per hull or shot");
});
