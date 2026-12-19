"use strict";

const assert = require("node:assert/strict");
const test = require("node:test");
const Commands = require("../play-commands.js");
const Registry = require("../order-tool-registry.cjs");
const Play = require("../play-state.js");
const Typed = require("../closed-tool-schema.cjs");

const input = (...actions) => ({ snapshotId: "s1", changes: [{ hulls: ["a-1"], actions }] });
const core = Registry.planning().edit_actions;
const own = new Set(["a-1", "a-2"]);
const modules = new Map([["l1", "laser"], ["s1", "shield"]]);
const scope = { ownHullIds: own, modulesFor: () => modules };
const issue = (tool, args, path, suppliedScope) => {
  let caught;
  assert.throws(() => tool.decode(args, suppliedScope), err => {
    caught = err;
    return err.code === "INVALID_COMMAND" && err.issues.some(e => e.path === path);
  });
  return { error: caught, field: caught.issues.find(e => e.path === path) };
};

test("one encounter request can coordinate a dozen hulls across independent groups", () => {
  const ownHullIds = new Set(Array.from({ length: 12 }, (_, i) => `a-${i + 1}`));
  const groups = [...ownHullIds].map((id, i) => ({
    shipIds: [id], x: i * 15, y: 10, vx: 0, vy: 0, offsetSeconds: i, spacingKm: 5,
  }));
  const request = { snapshotId: "s1", intent: { contactId: "track", after: 600, groups, minCoast: 90 } };
  assert.deepEqual(Registry.planningEncounters().preview_encounter.decode(request, { ownHullIds }), request);
});

test("encounter addresses select a public body or a delivered track with optional picture owner", () => {
  const tool = Registry.planningEncounters().preview_encounter;
  const request = address => ({ snapshotId: "s1", intent: { ...address, after: 600, minCoast: 20, maxPeak: 5,
    groups: [{ shipIds: ["a-1"], x: 5000, y: 10, vx: 0, vy: 1, offsetSeconds: -2.5, spacingKm: 5 }] } });
  for (const address of [{ bodyId: "planet-1-moon-1" }, { contactId: "track", ownerId: "a-2" }])
    assert.deepEqual(tool.decode(request(address), scope), request(address));
  for (const address of [{}, { ownerId: "a-1" }, { bodyId: "planet-1", ownerId: "a-1" },
    { bodyId: "planet-1", contactId: "track" }]) issue(tool, request(address), "input.intent", scope);
});

test("commander inspect schema and dispatcher accept the recorded r6 inspection forms", () => {
  const schema = Typed.wire(Play.commanderInspectSchema("planning"));
  const inspect = args => Play.inspect(view, Typed.validate(args, schema, { tool: "inspect" })).data;
  const view = Play.commander({ time: 600, phase: "planning", rules: { version: 21 },
    own: [{ id: "b-4", alive: true }], contacts: [
      { id: "track-4", ownerId: "b-4", kind: "track", layer: 0, x: 20, y: 0, vx: 0, vy: 0, epoch: 599,
        measurementEpoch: 599, deliveredAt: 599, positionSigma: 2, velocitySigma: 1 },
      { id: "other", ownerId: "b-3", kind: "bearing", layer: 0, epoch: 599, deliveredAt: 599, bearing: .5 },
    ], relic: { operations: [{ receivedAt: 550 }, { receivedAt: 599 }] } });
  assert.ok(Array.isArray(inspect({ kind: "board", facet: "threats" })));
  assert.deepEqual(inspect({ kind: "evidence", facet: "operations", since: 580 }), [{ receivedAt: 599 }]);
  assert.deepEqual(inspect({ kind: "contact", facet: "picture", shipId: "b-4" }).map(row => row.estimate.x), [20]);
  assert.deepEqual(inspect({ kind: "contact", id: "b-4", facet: "summary" }),
    inspect({ kind: "contact", shipId: "b-4", facet: "summary" }));
  assert.throws(() => inspect({ kind: "board", facet: "operations" }), e => e.issues[0].path === "input.facet");
  assert.throws(() => inspect({ kind: "evidence", facet: "summary", since: 580 }), e => e.issues[0].path === "input.facet");
});

test("inline orders allow an empty changes list and advertise complete eliminate settings", () => {
  const { orders } = Registry.planning({ commitFields: {}, duration: Commands.command.properties.duration });
  assert.deepEqual(orders.decode({ snapshotId: "s1", changes: [], continue: ["a-1"] }).steps, []);
  issue(orders, { snapshotId: "s1", stage: true, changes: [] }, "input.changes");
  issue(orders, { ...input({ action: "coast" }), stage: true, continueRest: true }, "input.continueRest");
  assert.doesNotThrow(() => orders.decode({ ...input({ action: "coast" }), continueRest: true }));
  const fire = settings => input({ action: "fire", settings });
  const auto = issue(orders, fire({ mode: "auto", firePolicy: "eliminate" }), "input.changes[0].actions[0].settings.targetId");
  assert.equal(orders.decode(auto.error.correctiveCall.arguments).steps[0].patch.systems.laser.firePolicy, "standard");
  const tracked = issue(orders, fire({ firePolicy: "eliminate", targetId: "contact-b-4-36" }), "input.changes[0].actions[0].settings.mode");
  assert.deepEqual(orders.decode(tracked.error.correctiveCall.arguments).steps[0].patch.systems.laser,
    { mode: "track", firePolicy: "eliminate", targetId: "contact-b-4-36" });
});

test("commander orders can lock a complete pass, not an individual sequence leg", () => {
  const { orders } = Registry.planning({ commitFields: {}, duration: Commands.command.properties.duration });
  const lock = { captainFlightLock: "until-pass" };
  const legs = [{ mode: "burn", heading: 0, power: .1, duration: 5 }, { mode: "coast", duration: 10 }];
  const flight = orders.decode(input({ action: "sequence", legs, ...lock })).steps[0].patch.flight;
  assert.deepEqual(flight, { mode: "sequence", legs, ...lock });
  assert.throws(() => Commands.validate({ flight }, Commands.scopedOrders), e => e.code === "INVALID_COMMAND");
  assert.throws(() => orders.decode(input({ action: "sequence", legs: [{ ...legs[0], ...lock }, legs[1]] })),
    e => e.code === "INVALID_COMMAND");
});

test("the missile strike cue skips remote darts and ranks nearby darts by current track distance", () => {
  const { missileStrikeCue, missileDesignationFacet } = require("../system-acp-strike.cjs");
  const inspect = { inputSchema: Typed.record({ snapshotId: { type: "string" }, id: { type: "string" },
    kind: Typed.enumeration("ship"), facet: Typed.enumeration(missileDesignationFacet) }) };
  const tools = { ...Registry.planningPatterns({ strikes: true }), inspect };
  const dart = (id, x) => ({ id, alive: true, layer: 0, contactPictureOwnerId: "a-1", x, y: 0, vx: 0, vy: 0,
    acceleration: 1, inventory: [{ type: "warhead", hp: 10 }] });
  const track = { id: "local", kind: "track", ownerId: "a-1", layer: 0, x: 3680000, y: 0, vx: 0, vy: 0,
    epoch: 100, measurementEpoch: 100, deliveredAt: 100, positionSigma: 2 };
  const far = { ...dart("a-1", 0), receivedIntel: { contacts: { [track.id]: track } } };
  const cue = own => missileStrikeCue(tools, Play.commander({
    own, contacts: [track], phase: "planning", turn: 1, time: 100, rules: {},
  }), "s1", { snapshotId: "s1", id: "d1", input: { command: {} } });
  assert.equal(cue([far])?.preview, undefined);
  assert.deepEqual(cue([far, dart("a-2", track.x + 1200), dart("a-3", track.x - 400)]).preview.arguments.shipIds, ["a-3", "a-2"]);
});

test("fixed rollout durations have an integer enum in the published orders schema", () => {
  const { orders } = Registry.planning({ commitFields: {}, duration: Commands.command.properties.duration });
  const fleet = orders.inputSchema.properties.changes.items.anyOf.find(row => !row.properties.hulls);
  const rollout = fleet.properties.actions.items.anyOf.find(row => row.properties.action.enum.includes("rollout"));
  assert.deepEqual(rollout.properties.duration, { type: "integer", enum: [60, 600] });
  assert.deepEqual(Typed.enumeration(60, 60.5), { type: "number", enum: [60, 60.5] });
  assert.deepEqual(Typed.enumeration(false, true), { type: "boolean", enum: [false, true] });
  assert.deepEqual(Typed.enumeration("auto", "fixed"), { type: "string", enum: ["auto", "fixed"] });
  assert.deepEqual(Typed.enumeration("auto", 60), { enum: ["auto", 60] });
});

test("nested separate advertises own-side child IDs and rejects illegal IDs before using them as hull references", () => {
  const { orders } = Registry.planning({ commitFields: {}, duration: Commands.command.properties.duration });
  const fleet = orders.inputSchema.properties.changes.items.anyOf.find(row => !row.properties.hulls);
  const separate = fleet.properties.actions.items.anyOf.find(row => row.properties.action.enum.includes("separate"));
  assert.match(separate.properties.childId.description, /a- or b-.*1–40 ASCII.*server checks history.*automatic allocation/);

  for (const [side, foreign] of [["a", "b"], ["b", "a"]]) {
    const shipId = `${side}-1`, knownHullIds = new Set([shipId, `${side}-split-1`]);
    const splitScope = { side, ownHullIds: new Set([shipId]), knownHullIds,
      project: () => assert.fail("Rejected child IDs must not reach topology projection.") };
    const split = childId => ({ action: "separate", shipId, moduleIds: ["d1"], childId });
    const args = childId => ({ snapshotId: "s1", stage: true, changes: [
      { actions: [{ action: "rollout", duration: 600 }, split(childId), { ...split(`${side}-split-2`), moduleIds: ["d2"] }] },
      ...(childId ? [{ hulls: [childId], actions: [{ action: "coast" }] }] : []),
    ] });
    const path = "input.changes[0].actions[1].childId";
    for (const childId of ["dart-vanguard", `${foreign}-dart`, "", `${side}-`, `${side}-bad.name`,
      `${side}-bad\n`, `${side}-${"x".repeat(41)}`, `${side}-split-1`]) {
      const { field } = issue(orders, args(childId), path, splitScope);
      assert.equal(field.code, "CHILD_ID");
      assert.equal(field.exampleChildId, `${side}-split-3`, "skip known and later batch IDs without claiming history");
      assert.match(field.recovery, /update any references.*server checks ID history/);
    }
    const { project, ...decoderScope } = splitScope;
    const accepted = orders.decode(args(`${side}-split-3`), decoderScope);
    assert.deepEqual(accepted.steps[0].reconfigure.map(row => row.childId), [`${side}-split-3`, `${side}-split-2`]);
    assert.deepEqual(accepted.steps[1], { shipId: `${side}-split-3`, patch: { flight: { mode: "coast" } } });
    const duplicate = issue(orders, args(`${side}-split-2`), "input.changes[0].actions[2].childId", splitScope);
    assert.equal(duplicate.field.code, "CHILD_ID");
    assert.doesNotThrow(() => orders.decode(args(`${side}-Az_9-${"x".repeat(35)}`), decoderScope));
    const { childId: _, ...auto } = split(`${side}-unused`);
    assert.equal(orders.decode({ snapshotId: "s1", changes: [{ actions: [auto] }] }, decoderScope)
      .steps[0].reconfigure[0].childId, undefined);
  }
});

test("registered order schemas close nested authored records and do not contain dynamic keys", () => {
  const surfaces = [
    Registry.deployment(), Registry.planning(), Registry.planning({ advanced: true }),
    Registry.planning({ commitFields: { hypotheses: Commands.hypotheses },
      duration: Commands.command.properties.duration, continueWindows: Commands.command.properties.continueWindows }),
    Registry.captain({ authority: {
      flightModes: Commands.captain.properties.authority.properties.flightModes.items.enum,
      systems: ["laser", "shield", "sensor", "deceiver"], moduleMissions: true, separate: true,
      amendOrders: true, communicate: true,
    }, advanced: true }),
    Registry.captain({ planning: true, compile: true, advanced: true }),
  ];
  for (const surface of surfaces) for (const { inputSchema: root } of Object.values(surface)) {
    const seen = new Set();
    function walk(node) {
      if (!node || typeof node !== "object" || seen.has(node)) return;
      seen.add(node);
      if (node.type === "object" && node.properties || node.properties && !Object.values(node.properties).includes(false) && node.type)
        assert.equal(node.additionalProperties, false);
      if (node.type === "object" && !node.properties)
        assert.ok(node.anyOf?.length || node.oneOf?.length, "An object union must have closed variants.");
      if (node.$ref) {
        assert.ok(root.$defs[node.$ref.slice(8)], node.$ref);
        walk(root.$defs[node.$ref.slice(8)]);
      }
      for (const [k, child] of Object.entries(node)) if (k !== "$defs")
        for (const row of Array.isArray(child) ? child : [child]) walk(row);
    }
    walk(root);
  }
});

test("a standalone capture timeout is rejected and offers the equivalent clocked leg", () => {
  const args = input({ action: "capture", bodyId: "site", timeout: 600 });
  const { field, error } = issue(core, args, "input.changes[0].actions[0].timeout");
  assert.ok(field.allowedFields.includes("bodyId"));
  assert.ok(!field.allowedFields.includes("timeout"));
  const corrected = error.correctiveCall;
  assert.equal(corrected.tool, "edit_actions");
  const flight = core.decode(corrected.arguments).steps[0].patch.flight;
  assert.deepEqual(flight, { mode: "sequence", legs: [{ mode: "capture", bodyId: "site", timeout: 600 }] });
  Commands.validate(flight, Commands.flight);
  assert.equal(args.changes[0].actions[0].timeout, 600);
});

test("registered orbit station actions accept an implicit current site or an explicit point", () => {
  const orbit = { action: "orbit", bodyId: "site", altitude: 80 };
  assert.doesNotThrow(() => core.decode(input(orbit), scope));
  assert.doesNotThrow(() => core.decode(input({ ...orbit, hold: "station", arrivalAngle: 0 }), scope));
  assert.deepEqual(core.decode(input({ action: "orbit", bodyId: "site", hold: "station" }), scope).steps[0].patch.flight,
    { mode: "orbit", bodyId: "site", hold: "station" });
});

test("the broker returns path-level rejection and the corrected example before invoking the action", async () => {
  const { serveTools } = require("../officer-acp.cjs");
  const handled = [];
  const broker = await serveTools({ [core.name]: { description: core.description, inputSchema: core.inputSchema,
    validate: core.validate, call: args => {
      handled.push(core.decodeValidated(args, scope));
      return { staged: true };
    } } }, AbortSignal.timeout(10000), 4);
  try {
    const request = async args => (await (await fetch(broker.config.url, { method: "POST",
      headers: { ...broker.config.headers, "Content-Type": "application/json" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call",
        params: { name: core.name, arguments: args } }) })).json()).result;
    const bad = await request(input({ action: "capture", bodyId: "site", timeout: 600 }));
    assert.equal(bad.isError, true);
    assert.equal(handled.length, 0);
    const detail = JSON.parse(bad.content[0].text);
    assert.equal(detail.issues[0].path, "input.changes[0].actions[0].timeout");
    assert.ok(detail.issues[0].allowedFields.includes("bodyId"));
    assert.equal(detail.correctiveCall.tool, core.name);
    Typed.validate(detail.correctiveCall.arguments, broker.schemas[0].inputSchema);
    const good = await request(detail.correctiveCall.arguments);
    assert.equal(good.isError, undefined);
    assert.equal(handled[0].steps[0].patch.flight.legs[0].timeout, 600);
  } finally { await broker.close(); }
});

test("the broker publishes only registered recovery calls in summaries and retained pages", async () => {
  const { serveTools } = require("../officer-acp.cjs");
  const { forRegistry } = require("../tool-recovery.cjs");
  const args = input({ action: "coast" });
  const recover = forRegistry({ [core.name]: core });
  assert.equal(recover.call("draft_edit", args), undefined);
  const valid = recover.call(core.name, args);
  const nested = { correction: valid, correctiveCall: { tool: "draft_edit", arguments: args },
    recovery: { tool: "set_captain_orders", snapshotId: "s1" }, arbitrary: [{ recipe: { tool: "draft_edit" } }] };
  const { ResultStore } = require("../officer-context.cjs");
  const store = new ResultStore();
  const olderResultId = store.retain(nested);
  const bridge = await serveTools({ [core.name]: { ...core, summary: () => nested,
    call: async input => {
      if (input.snapshotId === "rejection") throw Object.assign(new Error("Correct your draft."), {
        code: "INVALID_COMMAND", issues: [{ code: "INVALID_ACTION", arbitrary: nested }] });
      return { nested, filler: "x".repeat(9000) };
    } } }, undefined, 4, store);
  try {
    const rpc = async (method, params) => (await (await fetch(bridge.config.url, { method: "POST",
      headers: { ...bridge.config.headers, "Content-Type": "application/json" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }) })).json()).result;
    const registered = new Set((await rpc("tools/list")).tools.map(tool => tool.name));
    const assertRegistered = value => {
      if (!value || typeof value !== "object") return;
      for (const [key, child] of Object.entries(value)) {
        if (key === "tool" && typeof child === "string") assert.ok(registered.has(child), `Unregistered tool ${child}`);
        assertRegistered(child);
      }
    };
    const request = async (name, args) => {
      const value = JSON.parse((await rpc("tools/call", { name, arguments: args })).content[0].text);
      assertRegistered(value);
      return value;
    };
    const summary = await request(core.name, args);
    assert.deepEqual(summary.correction, valid);
    assert.ok(!JSON.stringify(summary).includes("draft_edit"));
    assert.ok(!JSON.stringify(summary).includes("set_captain_orders"));
    const page = await request("read_context_result", { resultId: summary.resultId, path: ["nested"] });
    assert.deepEqual(page.items.map(({ key, value }) => [key, value]), [["correction", valid], ["arbitrary", [{ recipe: {} }]]]);
    const historical = await request("read_context_result", { resultId: olderResultId, keyPath: [1] });
    assert.equal(historical.value, null, "inactive tips are tombstoned without shifting other saved paths");
    const rejection = await request(core.name, { ...args, snapshotId: "rejection" });
    assert.equal(rejection.issues[0].arbitrary.correction.tool, core.name);
    for (const call of [summary.correction, page.items[0].value]) {
      assert.equal(call.tool, core.name);
      core.validate(call.arguments);
    }
  } finally { await bridge.close(); }
});

test("unknown nested fields, unknown enums and required leg operands are diagnosed against the selected branch", () => {
  const modePath = "input.changes[0].actions[0].legs[0].mode";
  const wrongMode = issue(core, input({ action: "sequence", legs: [{ mode: "tranlsate", nodeId: "g1", timeout: 90 }] }), modePath);
  assert.ok(wrongMode.field.allowedValues.includes("translate"));
  assert.equal(wrongMode.error.correctiveCall.arguments.changes[0].actions[0].legs[0].mode, "translate");

  const missing = issue(core, input({ action: "sequence", legs: [{ mode: "orbit", bodyId: "site" }] }),
    "input.changes[0].actions[0].legs[0].timeout");
  assert.equal(missing.error.correctiveCall, undefined);
  assert.ok(missing.field.allowedFields.includes("arrivalAngle"));

  const typo = issue(core, input({ action: "fire", settings: { mode: "track", targetId: "c1", enabled: false, firePolciy: "standard" } }),
    "input.changes[0].actions[0].settings.firePolciy");
  assert.ok(typo.field.allowedFields.includes("firePolicy"));
  assert.deepEqual(core.decode(typo.error.correctiveCall.arguments).steps[0].patch.systems.laser,
    { mode: "track", targetId: "c1", enabled: false, firePolicy: "standard" });

  const alias = issue(core, input({ action: "translate", targetId: "g1" }), "input.changes[0].actions[0].targetId");
  assert.ok(alias.field.allowedFields.includes("nodeId"));
  assert.equal(alias.error.correctiveCall.arguments.changes[0].actions[0].nodeId, "g1");
  const mixed = issue(core, input({ action: "capture", bodyId: "site", cargoId: "c1" }), "input.changes[0].actions[0]");
  assert.match(mixed.field.message, /bodyId, cargoId/);
});

test("commander actions compile to canonical edits, topology order, and separate captain directives", () => {
  const args = { ...input({ action: "fire", settings: { enabled: false } },
    { action: "fire", settings: { mode: "track", targetId: "c1" } },
    { action: "module", mission: { moduleId: "s1", kind: "shield", settings: { strategy: "steady" } } },
    { action: "captain", program: { briefing: "Screen the carrier.", presets: [{ name: "steady-shield" }] } }),
  draftId: "d1" };
  args.changes.push({ hulls: ["a-2"], actions: [{ action: "hold", purpose: "Guard the route.", reviewAfterSeconds: 240 }] },
    { actions: [{ action: "separate", shipId: "a-1", childId: "a-3", moduleIds: ["l1"] },
      { action: "dock", shipId: "a-3", targetId: "a-2" }, { action: "rollout", duration: 600, continueWindows: 2 }] });
  const { changes: _, ...decoded } = core.decode(args, scope);
  assert.deepEqual(decoded, { snapshotId: "s1", draftId: "d1",
    programs: [{ ships: ["a-1"], preset: "steady-shield", params: {} }],
    steps: [
      { reconfigure: [{ kind: "separate", shipId: "a-1", childId: "a-3", moduleIds: ["l1"] },
        { kind: "dock", shipId: "a-3", targetId: "a-2" }], rollout: { duration: 600, continueWindows: 2 } },
      { shipId: "a-1", patch: { systems: { laser: { enabled: false, mode: "track", targetId: "c1" } },
        moduleMissions: { s1: { strategy: "steady" } }, briefing: "Screen the carrier." } },
      { hold: [{ shipIds: ["a-2"], purpose: "Guard the route.", reviewAfterSeconds: 240 }] },
    ] });
  for (const step of decoded.steps)
    Commands.validate({ snapshotId: decoded.snapshotId, ...step }, Commands.edit);
  for (const program of decoded.programs)
    Commands.validate({ snapshotId: decoded.snapshotId, ...program }, Commands.setCaptainOrders);
});

test("receiver-local membership stays out of the grammar, and rejected IDs list only permitted alternatives", () => {
  const args = input({ action: "module", mission: { moduleId: "enemy-laser", kind: "laser", settings: { enabled: false } } });
  core.validate(args);
  assert.deepEqual(issue(core, args, "input.changes[0].actions[0].mission.moduleId", scope).field.alternatives, ["l1"]);
  const mismatched = input({ action: "module", mission: { moduleId: "l1", kind: "shield", settings: { enabled: false } } });
  assert.deepEqual(issue(core, mismatched, "input.changes[0].actions[0].mission.moduleId", scope).field.alternatives, ["s1"]);
  const badHull = { ...args, changes: [{ ...args.changes[0], hulls: ["b-1"] }] };
  assert.deepEqual(issue(core, badHull, "input.changes[0].hulls[0]", scope).field.alternatives, ["a-1", "a-2"]);
  const duplicated = input({ action: "orbit", bodyId: "ahead" }, { action: "capture", bodyId: "near" });
  assert.match(issue(core, duplicated, "input.changes[0].actions[1]").field.message, /one flight/);
  const arbitrary = JSON.parse('{"snapshotId":"s1","changes":[{"hulls":["a-1"],"actions":[{"action":"fire","settings":{"__proto__":{}}}]}]}');
  issue(core, arbitrary, "input.changes[0].actions[0].settings.__proto__");
});

test("rendezvous requires a unique target in both standalone and sequenced flight", () => {
  const path = "input.changes[0].actions[0]";
  assert.match(issue(core, input({ action: "rendezvous" }), path).field.message, /bodyId, shipId/);
  issue(core, input({ action: "sequence", legs: [{ mode: "rendezvous", timeout: 80 }] }), `${path}.legs[0]`);
  issue(core, input({ action: "rendezvous", bodyId: "moon", shipId: "a-2" }), path);
  assert.deepEqual(core.decode(input({ action: "rendezvous", shipId: "a-2" })).steps[0].patch.flight,
    { mode: "rendezvous", shipId: "a-2" });
});

test("a captain receives only actions and leg modes within its authority", () => {
  const authority = { flightModes: ["burn", "sequence"], systems: ["laser"], moduleMissions: true, communicate: true };
  const surface = Registry.captain({ authority });
  const stage = surface.stage_actions;
  assert.equal(surface.open_program_editor, undefined);
  const raw = { changes: [
    { action: "sequence", legs: [{ mode: "burn", heading: 1.5, power: .4, duration: 15 }] },
    { action: "fire", settings: { enabled: false } },
    { action: "module", mission: { moduleId: "l1", kind: "reset" } },
    { action: "message", to: "a-2", text: "Holding." },
  ] };
  const decoded = stage.decode(raw, { shipId: "a-1", modulesFor: scope.modulesFor });
  assert.equal(decoded.orders.systems.laser.enabled, false);
  assert.deepEqual(decoded.orders.moduleMissions, { l1: null });
  assert.deepEqual(decoded.orders.messages, [{ to: "a-2", text: "Holding." }]);
  Commands.validate(decoded.orders, Commands.scopedOrders);
  const denied = issue(stage, { changes: [{ action: "sensor", settings: { mode: "auto" } }] }, "input.changes[0].action");
  assert.ok(denied.field.allowedValues.includes("fire"));
  assert.ok(!denied.field.allowedValues.includes("sensor"));
  const mode = issue(stage, { changes: [{ action: "sequence", legs: [{ mode: "orbit", bodyId: "x", timeout: 10 }] }] }, "input.changes[0].legs[0].mode");
  assert.deepEqual(mode.field.allowedValues, ["burn"]);
  assert.deepEqual(stage.decode({ changes: [{ action: "reset" }] }), { reset: true, orders: {} });
  assert.deepEqual(Object.keys(Registry.captain({ authority: { ...authority, evasion: true }, planning: true })), []);
  const jammer = Registry.captain({ authority: { ...authority, systems: ["deceiver"] } }).stage_actions;
  const settings = { mode: "jam", targetId: "c1", width: .35, enabled: false,
    schedule: { period: 10, duty: .5, phase: 0 } };
  assert.deepEqual(jammer.decode({ changes: [{ action: "deceiver", settings }] }).orders.systems, { deceiver: settings });
});

test("advanced authoring is registered only on explicit open and compiles closed response module rows", () => {
  assert.deepEqual(Object.keys(Registry.planning()), ["edit_actions", "open_program_editor"]);
  const editor = Registry.planning({ advanced: true }).edit_program;
  const tuned = { name: "steady-shield", params: { rangeKm: 200 } };
  const inline = core.decode(input({ action: "captain", program: { presets: [tuned] } }), scope);
  assert.deepEqual({ name: inline.programs[0].preset, params: inline.programs[0].params }, tuned);
  const preset = editor.decode({ snapshotId: "s1", hulls: ["a-1"], program: { presets: [tuned] } }, scope);
  assert.deepEqual({ name: preset.preset, params: preset.params }, tuned);
  const args = { snapshotId: "s1", hulls: ["a-1"], program: { responses: [{ id: "shield", when: "damage",
    description: "Raise reserve shield", orders: { moduleMissions: [{ moduleId: "s1", kind: "shield", settings: { strategy: "steady" } }] } }] } };
  const program = editor.decode(args, scope);
  assert.deepEqual(program.responses[0].orders.moduleMissions, { s1: { strategy: "steady" } });
  Commands.validate(program, Commands.setCaptainOrders);
  const invalid = structuredClone(args);
  invalid.program.responses[0].orders.moduleMissions[0].settings.stratgey = "steady";
  issue(editor, invalid, "input.program.responses[0].orders.moduleMissions[0].settings.stratgey");
  const mismatched = structuredClone(args);
  mismatched.program.responses[0].orders.moduleMissions[0].moduleId = "l1";
  assert.deepEqual(issue(editor, mismatched, "input.program.responses[0].orders.moduleMissions[0].moduleId", scope)
    .field.alternatives, ["s1"]);
  const captain = Registry.captain({ planning: true, compile: true, authority: {
    flightModes: ["burn"], systems: ["shield"], moduleMissions: true,
  } });
  assert.deepEqual(Object.keys(captain), ["open_program_editor"]);
  const watch = Registry.captain({ planning: true, compile: true, advanced: true,
    authority: { flightModes: ["burn"], systems: ["shield"], moduleMissions: true } }).revise_watch;
  assert.deepEqual(watch.decode({ program: args.program }).responses[0].orders.moduleMissions, { s1: { strategy: "steady" } });
});

test("commander authoring advertises only nested watch while the compiler accepts legacy fields", () => {
  const { edit_actions, edit_program } = Registry.planning({ advanced: true });
  const Captain = require("../captain-orders.js");
  const programArgs = program => ({ snapshotId: "s1", hulls: ["a-1"], program });
  const inlineArgs = program => input({ action: "captain", program });
  const watch = {
    options: [{ id: "shield", label: "Steady shield", chooseWhen: "Under fire",
      change: { systems: { shield: { strategy: "steady" } } } }],
    wakeWhen: [{ id: "damage", condition: { type: "hp-loss", amount: 1 } }],
    points: [{ id: "station", name: "Station", x: 10, y: 0, vx: 0, vy: 0, layer: 0 }],
  };
  const nested = { watch };
  assert.deepEqual(edit_program.decode(programArgs(nested), scope).watch, watch);
  assert.doesNotThrow(() => edit_actions.decode(inlineArgs(nested), scope));
  const invalid = structuredClone(nested);
  invalid.watch.options[0].change.systems.shield.stratgey = "steady";
  assert.throws(() => edit_actions.validate(inlineArgs(invalid)), error =>
    error.issues[0].path === "input.changes[0].actions[0].program.watch.options[0].change.systems.shield.stratgey");
  for (const key of Object.keys(watch)) {
    const legacy = { [key]: watch[key] };
    issue(edit_program, programArgs(legacy), `input.program.${key}`, scope);
    issue(edit_actions, inlineArgs(legacy), `input.changes[0].actions[0].program.${key}`, scope);
  }
  const ship = { id: "a-1", inventory: [{ id: "s1", type: "shield", hp: 10 }] };
  const compiled = Captain.compile(nested, ship);
  assert.deepEqual(compiled.watch, watch);
  assert.deepEqual(Captain.compile(watch, ship), compiled);
  assert.throws(() => Captain.compile({ watch, ...watch }, ship), { code: "CAPTAIN_PROGRAM", field: "watch" });
});

test("captain module delegation and separation constrain both staged and nested watch orders", () => {
  const restricted = { systems: ["shield"], moduleMissions: true, moduleSystems: ["laser"], amendOrders: true };
  const { stage_actions: stage, revise_watch: watch } = Registry.captain({ authority: restricted, advanced: true });
  const reset = kind => ({ action: "reset-module-kind", kinds: [kind] });
  const bound = { shipId: "a-1", modulesFor: scope.modulesFor };
  const shield = { moduleId: "s1", kind: "shield", settings: { enabled: false } };
  issue(stage, { changes: [{ action: "module", mission: shield }] }, "input.changes[0].mission.kind");
  issue(stage, { changes: [reset("shield")] }, "input.changes[0].kinds[0]");
  assert.deepEqual(stage.decode({ changes: [reset("laser")] }, bound).orders.resetModuleMissions, ["laser"]);
  const option = change => ({ program: { watch: { options: [{ id: "change", label: "Change", chooseWhen: "Damage", change }] } } });
  const path = "input.program.watch.options[0].change";
  issue(watch, option({ moduleMissions: [shield] }), `${path}.moduleMissions[0].kind`);
  issue(watch, option({ separations: [{ childId: "a-3", moduleIds: ["l1"] }] }), `${path}.separations`);
  issue(watch, option({ resetModuleMissions: ["shield"] }), `${path}.resetModuleMissions[0]`);
  const laser = { moduleId: "l1", kind: "laser", settings: { enabled: false } };
  assert.deepEqual(watch.decode(option({ moduleMissions: [laser] }), bound).watch.options[0].change.moduleMissions,
    { l1: { enabled: false } });
  const hullOnly = Registry.captain({ authority: { ...restricted, moduleMissions: false } }).stage_actions;
  assert.ok(!issue(hullOnly, { changes: [reset("shield")] }, "input.changes[0].action").field.allowedValues.includes("reset-module-kind"));
});

test("captain tool witnesses and runtime authorization agree across generated scopes", () => {
  const Captain = require("../captain-model.js");
  const inventory = Object.entries({ d1: "drive", l1: "laser", s1: "shield", c1: "capture" }).map(([id, type]) => ({ id, type }));
  const bound = { shipId: "a-1", modulesFor: () => new Map(inventory.map(({ id, type }) => [id, type])) };
  const accepted = run => {
    try { run(); return true; }
    catch (error) {
      assert.match(error.code, /^(CAPTAIN_AUTHORITY|CAPTAIN_PROGRAM|INVALID_COMMAND)$/);
      return false;
    }
  };
  const flightFields = { coast: {}, burn: { heading: 0, power: .5, duration: 5 }, escape: { heading: 0 },
    evasive: { duration: 5 }, orbit: { bodyId: "body" }, waypoint: { point: { x: 0, y: 0, vx: 0, vy: 0, layer: 0 } },
    station: { bodyId: "body", offset: { x: 0, y: 0 } }, intercept: { contactId: "contact" },
    strike: { contactId: "contact" }, rendezvous: { bodyId: "body" }, translate: { nodeId: "gate" },
    "crash-translate": { toLayer: 1 }, "breach-intercept": { contactId: "contact" },
    capture: { bodyId: "body" }, sequence: { legs: [{ mode: "coast", duration: 5 }] } };
  assert.deepEqual(new Set(Object.keys(flightFields)), new Set(Captain.flightModeNames));
  const actions = [
    ...Captain.flightModeNames.map(mode => [{ action: mode, ...flightFields[mode] }, { flight: { mode, ...flightFields[mode] } }]),
    ...Captain.programGuide().systems.map(kind => [{ action: kind === "laser" ? "fire" : kind, settings: { heading: 0 } },
      { systems: { [kind]: { heading: 0 } } }]),
    ...inventory.map(({ id }) => [{ action: "module", mission: { moduleId: id, kind: "reset" } }, { moduleMissions: { [id]: null } }]),
    ...["laser", "shield", "drive"].map(kind => [{ action: "reset-module-kind", kinds: [kind] }, { resetModuleMissions: [kind] }]),
    [{ action: "message", to: "a-2", text: "Withdraw" }, { messages: [{ to: "a-2", text: "Withdraw" }] }],
    [{ action: "separate", childId: "a-3", moduleIds: ["l1"], orders: { resetModuleMissions: ["laser"] } },
      { separations: [{ childId: "a-3", moduleIds: ["l1"], orders: { resetModuleMissions: ["laser"] } }] }],
  ];
  const templates = [
    { verb: "evade", from: "bearing:incoming" },
    ...["break-off", "rendezvous"].flatMap(verb => [{ verb, to: "body:b1", altitude: 100 }, { verb, to: "point:p1" }]),
    { verb: "resume-capture", site: "current" }, { verb: "abandon-capture" },
    { verb: "hold-fire" }, { verb: "weapons-free", targets: "nearestContact" },
    { verb: "shield-schedule", preset: "alternate-pairs", period: 10 },
    { verb: "sensor", mode: "fixed", heading: 0 }, { verb: "rejoin", ship: "a-2" },
    { verb: "screen", ship: "a-2", rangeKm: 50 }, { verb: "orbit", bodyId: "b1" },
    { verb: "intercept", target: "nearestContact" }, { verb: "tail", target: "nearestContact" },
    ...["laser", "shield", "sensor", "deceiver"].map(system => ({ verb: "point", system, target: "body:b1" })),
  ];
  const runtimeOrders = require("../captain-orders.js");
  const binding = runtimeOrders.bindActions.toString().split("const changeFor = a =>")[1].split('unavailable("unsupported-action")')[0];
  const runtimeVerbs = new Set([...binding.matchAll(/verb === "([^"]+)"|\[([^\n]+)\]\.includes\(verb\)/g)]
    .flatMap(([, single, group]) => single ? [single] : [...group.matchAll(/"([^"]+)"/g)].map(([, verb]) => verb)));
  assert.deepEqual(new Set(templates.map(row => row.verb)), runtimeVerbs);
  const flights = Captain.flightModeNames;
  const systems = Captain.programGuide().systems;
  for (let i = 0; i < 32; i++) {
    const authority = {
      flightModes: flights.filter((_, n) => i & (1 << n % 5)),
      systems: systems.filter((_, n) => i & (1 << (n + 2) % 5)),
      moduleMissions: !!(i & 1), moduleSystems: [[], ["drive"], ["laser"], ["shield", "capture"], undefined][i % 5],
      communicate: !!(i & 2), separate: !!(i & 4), amendOrders: true,
    };
    if (authority.moduleSystems === undefined) delete authority.moduleSystems;
    const { stage_actions: stage, revise_watch: watch } = Registry.captain({ authority, advanced: true });
    const standingOrders = { authority, orders: "Keep station", reviewSeconds: 5, responses: [], fallback: "continue" };
    const packet = { standingOrders, own: { inventory }, intelligence: { friendly: [{ id: "a-2" }] } };
    const authorize = orders => Captain.authorize({ kind: "propose", orders }, packet);
    for (const [action, orders] of actions) {
      const allowed = accepted(() => authorize(orders));
      const valid = !!stage && accepted(() => stage.validate({ changes: [action] }));
      const decoded = valid && accepted(() => authorize(stage.decode({ changes: [action] }, bound).orders));
      assert.equal(decoded, allowed, `scope ${i}: ${JSON.stringify(action)}`);
      if (valid && !Object.hasOwn(action.mission || {}, "moduleId")) assert.equal(valid, allowed, `scope ${i}: schema offers ${action.action}`);
    }
    for (const action of templates) {
      const program = { watch: { options: [{ id: "option", label: "Option", chooseWhen: "Relevant", action }] } };
      const allowed = accepted(() => Captain.validateProgram({ ...standingOrders, ...program }));
      const valid = accepted(() => watch.validate({ program }));
      assert.equal(valid, allowed, `scope ${i}: ${JSON.stringify(action)}`);
      if (valid) Captain.validateProgram({ ...standingOrders, ...watch.decode({ program }, bound) });
    }
  }
});

test("captain program element authority agrees with runtime response and watch dispatch", () => {
  const Captain = require("../captain-model.js"), Orders = require("../captain-orders.js"), Reflexes = require("../captain-reflexes.js");
  const ship = { id: "a-1", flight: { mode: "coast" }, inventory:
    ["drive", "laser", "sensor", "shield", "deceiver", "warhead"].map(type => ({ id: type, type, hp: 1 })) };
  const presets = {
    laneClearance: ["clear-fire-lane"], launch: ["launch-on-threat"], ranging: ["range-the-shooter"],
    payloadDefense: ["payload-defense", { evade: true }], steadyShield: ["steady-shield"], protectedTerminal: ["protected-terminal"],
    fireQuality: ["fire-quality", { probabilityFloor: .22, belowSeconds: 2, actions: ["hold-fire", "range", "lateral"],
      sensorModuleIds: ["sensor"], lateral: { side: 1, seconds: 4, power: .5, maxDisplacementKm: 10 } }],
    coldHunter: ["cold-hunter", { isolationKm: 100, maxSigmaKm: 1, rangeKm: 1500, minClosingKmS: 1,
      sensorModuleIds: ["sensor"] }],
    mutualAid: ["mutual-aid"], evasion: ["evade-on-fire"], heatGuard: ["heat-guard"], pickupEscape: ["escape-on-pickup"],
  };
  const dynamicEvents = Object.entries(Reflexes.kinds);
  assert.deepEqual(new Set(Object.keys(presets)), new Set([...dynamicEvents.map(([kind]) => kind), "mutualAid", "evasion", "heatGuard"]));
  const compiled = new Map(), accepted = run => {
    try { run(); return true; }
    catch (error) {
      assert.match(error.code, /^(CAPTAIN_AUTHORITY|CAPTAIN_PROGRAM|INVALID_COMMAND)$/);
      return false;
    }
  };
  for (const [kind, [preset, params]] of Object.entries(presets)) {
    const own = kind === "steadyShield" ? { ...ship, inventory: ship.inventory.filter(m => m.type !== "laser") } :
      kind === "pickupEscape" ? { ...ship, inventory: [...ship.inventory, { id: "capture", type: "capture", hp: 1 }] } : ship;
    const program = Orders.compile({ preset, params }, own);
    compiled.set(kind, { own, program, response: program.responses.find(r => r[kind] !== undefined) });
  }
  for (const [kind, { own, program, response }] of compiled) {
    assert.ok(response, `runtime compiler witness for ${kind}`);
    const base = { ...program.authority, amendOrders: true };
    const scopes = [base, { flightModes: [], systems: ["shield"], amendOrders: true },
      ...base.flightModes.map(mode => ({ ...base, flightModes: base.flightModes.filter(m => m !== mode) })),
      ...base.systems.map(type => ({ ...base, systems: base.systems.filter(s => s !== type) })),
      ...(base.moduleSystems || []).map(type => ({ ...base, moduleSystems: base.moduleSystems.filter(s => s !== type) })),
      ...["dock", "communicate", "moduleMissions"].map(permission => ({ ...base, [permission]: false }))];
    for (const authority of scopes) {
      const { revise_watch: watch } = Registry.captain({ authority, packet: { own }, advanced: true });
      const testProgram = { responses: [response] };
      const check = changes => {
        const complete = { ...program, ...changes, authority };
        Captain.validateProgram(complete);
        Orders.validateHardware(complete, own);
      };
      const allowed = accepted(() => check(testProgram));
      const valid = accepted(() => watch.validate({ program: testProgram }));
      const bound = { shipId: own.id, modulesFor: () => new Map(own.inventory.map(m => [m.id, m.type])) };
      const decoded = valid && accepted(() => watch.decode({ program: testProgram }, bound));
      assert.equal(decoded, allowed, `${kind}: ${JSON.stringify(authority)}`);
      if (decoded) check(watch.decode({ program: testProgram }, bound));
    }
    if (Reflexes.kinds[kind]) {
      const { revise_watch: watch } = Registry.captain({ authority: base, packet: { own }, advanced: true });
      for (const [path, limits] of [[[], Commands.reflexNumbers[kind] || {}],
        ...(kind === "fireQuality" ? [[["lateral"], Commands.lateralNumbers]] : [])]) {
        for (const [field, { maximum, type }] of Object.entries(limits)) {
          const row = structuredClone(response);
          const target = path.reduce((value, key) => value[key], row[kind]);
          target[field] = maximum;
          Reflexes.validate(row);
          watch.decode({ program: { responses: [row] } });
          target[field] += type === "integer" ? 1 : .001;
          assert.throws(() => Reflexes.validate(row), { code: "CAPTAIN_PROGRAM" });
          issue(watch, { program: { responses: [row] } }, `input.program.responses[0].${[kind, ...path, field].join(".")}`);
        }
      }
    }
  }
  const byEvent = new Map([...compiled.values()].map(({ response, own, program }) => [response.when, { response, own, program }]));
  for (const preset of ["sustained-cover", "depletion-under-fire"]) {
    const own = ship, program = Orders.compile({ preset, orders: "Keep station" }, own);
    const response = program.responses.find(r => r.when === preset);
    byEvent.set(preset, { own, program, response });
  }
  const extra = {
    "shield-low": { shieldBelow: .5 }, "shield-draining": { secondsToEmpty: 10 },
    "coverage-loss": { coverageBelow: .3 }, "contact-band": { contactBand: { band: "laser", minConfidence: .5, maxAgeSeconds: 30 } },
  };
  for (const when of Captain.programGuide().events) {
    const installed = byEvent.get(when), own = installed?.own || ship;
    const program = installed?.program || { orders: "Keep station", reviewSeconds: 5, fallback: "continue",
      authority: { flightModes: [], systems: ["shield"], amendOrders: true } };
    const authority = { ...program.authority, amendOrders: true };
    const response = installed?.response || { id: "shield", when, description: "Raise own shield",
      orders: { systems: { shield: { enabled: true } } }, ...extra[when] };
    const { revise_watch: watch } = Registry.captain({ authority, packet: { own }, advanced: true });
    const changed = watch.decode({ program: { responses: [response] } });
    Captain.validateProgram({ ...program, ...changed, authority });
    Orders.validateHardware({ ...program, ...changed, authority }, own);
  }
  for (const [preset, params] of [
    ["sustained-cover", { bodyId: "body" }],
    ["sustained-cover", { point: { x: 1, y: 0, vx: 0, vy: 0, layer: 0 } }],
    ["evade-and-shield", { bodyId: "body" }],
    ["evade-and-shield", {}],
  ]) {
    const installed = Orders.compile({ preset, params, orders: "Keep station" }, ship);
    for (const authority of [{ ...installed.authority, amendOrders: true },
      { ...installed.authority, moduleMissions: false, amendOrders: true }]) {
      const { revise_watch: watch } = Registry.captain({ authority, packet: { own: ship }, advanced: true });
      const program = { responses: installed.responses };
      const check = changes => {
        const complete = { ...installed, ...changes, authority };
        Captain.validateProgram(complete);
        Orders.validateHardware(complete, ship);
      };
      const allowed = accepted(() => check(program));
      assert.equal(accepted(() => watch.validate({ program })), allowed, `${preset}: ${JSON.stringify(params)}`);
      if (allowed) check(watch.decode({ program }));
    }
  }
  const authority = { flightModes: [], systems: ["shield"], amendOrders: true };
  const named = { id: "hold", source: "s=>s.hold()" };
  const standingOrders = { authority, orders: "Keep station", reviewSeconds: 5, responses: [], fallback: "continue", doctrines: [named], doctrine: named.id };
  const packet = { own: ship, standingOrders, time: 20 };
  const watch = Registry.captain({ authority, packet, advanced: true }).revise_watch;
  const options = { action: { verb: "point", system: "shield", target: "bearing:incoming" },
    change: { systems: { shield: { enabled: false } } }, doctrine: named.id };
  assert.deepEqual(new Set(Object.keys(options)), new Set(Orders.optionKinds));
  for (const kind of Orders.optionKinds) {
    const value = options[kind];
    const program = { watch: { options: [{ id: "choice", label: "Choice", chooseWhen: "Relevant", [kind]: value }] } };
    Captain.validateProgram({ ...standingOrders, ...watch.decode({ program }) });
  }
  const fields = { "hp-loss": { amount: 1 }, "shield-below": { fraction: .5 }, "capability-lost": { capability: "drive" },
    "cargo-picked-up": {}, "cargo-lost": {}, "flight-failed": {}, "incoming-beams": {},
    "contact-within": { rangeKm: 100 }, "contact-at-site": { bodyId: "body", rangeKm: 100, seconds: 5 },
    "contact-band": { band: "laser", minConfidence: .5, maxAgeSeconds: 30 }, text: { text: "Relevant" } };
  assert.deepEqual(new Set(Object.keys(fields)), new Set(Captain.programGuide().wakeTypes));
  for (const type of Captain.programGuide().wakeTypes) {
    const program = { watch: { wakeWhen: [{ id: "wake", condition: { type, ...fields[type] }, authority }] } };
    Captain.validateProgram({ ...standingOrders, ...watch.decode({ program }) });
  }
  const evasion = { maxBurnSeconds: 10, maxPower: .5, maxAwaySeconds: 90, maxCouplingLossSeconds: 30,
    maxObjectiveDelaySeconds: 100, maxDisplacementKm: 20, maxHeat: 2, minClearanceKm: 1 };
  const bounded = { ...authority, flightModes: ["burn"], moduleMissions: true, moduleSystems: ["shield"], evasion };
  const editor = Registry.captain({ authority: bounded, packet, advanced: true }).revise_watch;
  for (const narrowing of [
    { flightModes: [], systems: [] }, bounded,
    { ...bounded, evasion: { ...evasion, minClearanceKm: 2, maxBurnSeconds: 9 } },
    { ...bounded, evasion: { ...evasion, minClearanceKm: 0 } },
    { ...bounded, evasion: { ...evasion, maxBurnSeconds: 11 } },
    { ...bounded, evasion: undefined }, { ...bounded, flightModes: ["orbit"] },
    { ...bounded, flightModes: [], moduleSystems: ["drive"] }, { ...bounded, moduleSystems: undefined },
    { ...bounded, communicate: true },
  ]) {
    const program = { watch: { wakeWhen: [{ id: "wake", condition: { type: "hp-loss", amount: 1 },
      authority: Object.fromEntries(Object.entries(narrowing).filter(([, value]) => value !== undefined)) }] } };
    const allowed = accepted(() => Captain.validateProgram({ ...standingOrders, ...program, authority: bounded }));
    assert.equal(accepted(() => editor.validate({ program })), allowed, JSON.stringify(narrowing));
    if (allowed) Captain.validateProgram({ ...standingOrders, ...editor.decode({ program }), authority: bounded });
  }
});

test("protected-terminal checks operational hardware at decode without changing the registered schema", () => {
  const Captain = require("../captain-model.js"), Orders = require("../captain-orders.js");
  const ship = { id: "a-1", flight: { mode: "coast" }, inventory:
    ["drive", "warhead", "deceiver", "laser"].map(type => ({ id: type, type, hp: type === "laser" ? 0 : 1 })) };
  const compiled = Orders.compile({ preset: "protected-terminal" }, ship);
  const authority = { ...compiled.authority, amendOrders: true };
  assert.ok(!authority.systems.includes("laser"));
  const args = { program: { responses: compiled.responses } };
  const editor = own => Registry.captain({ authority, packet: { own }, advanced: true }).revise_watch;
  const intact = editor({ ...ship, inventory: ship.inventory.map(m => ({ ...m, hp: 1 })) });
  const damaged = editor(ship);
  assert.equal(JSON.stringify(intact.inputSchema), JSON.stringify(damaged.inputSchema));
  assert.equal(intact.validate(args), args);
  const program = { ...compiled, ...damaged.decode(args), authority };
  Captain.validateProgram(program);
  Orders.validateHardware(program, ship);
  assert.match(issue(intact, args, "input.program.responses[0].protectedTerminal").field.message, /operational systems/);
  const noDeceiver = editor({ ...ship, inventory: ship.inventory.filter(m => m.type !== "deceiver") });
  assert.equal(issue(noDeceiver, args, "input.program.responses[0].protectedTerminal").field.missingHardware, "deceiver");
});

test("payload-defense requires authority only for the enabled operands with operational hardware", () => {
  const Orders = require("../captain-orders.js");
  const own = { id: "a-1", flight: { mode: "coast" }, inventory:
    [{ id: "drive", type: "drive", hp: 1 }, { id: "laser", type: "laser", hp: 0 }] };
  const program = Orders.compile({ preset: "payload-defense", params: { evade: true } }, own);
  const authority = { ...program.authority, amendOrders: true };
  assert.ok(program.responses[0].payloadDefense.laser && !authority.systems.includes("laser"));
  const args = { program: { responses: program.responses } };
  const editor = ship => Registry.captain({ authority, packet: { own: ship }, advanced: true }).revise_watch;
  assert.deepEqual(editor(own).decode(args), args.program);
  const repaired = editor({ ...own, inventory: own.inventory.map(m => ({ ...m, hp: 1 })) });
  assert.match(issue(repaired, args, "input.program.responses[0].payloadDefense").field.message, /needs laser/);
});

test("captain decode honors each runtime evasion limit, including nested burn and wake authority", () => {
  const Captain = require("../captain-model.js"), Orders = require("../captain-orders.js");
  const own = { id: "a-1", flight: { mode: "coast" }, inventory:
    ["drive", "shield", "laser"].map(type => ({ id: type, type, hp: 1 })) };
  const budget = { maxBurnSeconds: 10, maxPower: .5, maxAwaySeconds: 90, maxCouplingLossSeconds: 30,
    maxObjectiveDelaySeconds: 100, maxDisplacementKm: 20, maxHeat: 2, minClearanceKm: 1 };
  assert.deepEqual(Object.keys(budget), Object.keys(Commands.evasionBudget.properties));
  const boot = Orders.compile({ preset: "evade-and-return", params: { budget, trigger: "incoming-beams" } }, own);
  const authority = { ...boot.authority, evasion: budget, amendOrders: true, systems: ["shield", "laser"] };
  const { revise_watch: watch } = Registry.captain({ authority, packet: { own }, advanced: true });
  const admit = program => Captain.validateProgram({ ...boot, ...program, authority });
  const testBound = (program, path, limit, increment, label) => {
    const at = path.slice(0, -1).reduce((row, key) => row[key], program), field = path.at(-1);
    at[field] = limit;
    admit(program);
    watch.decode({ program });
    at[field] += increment;
    assert.throws(() => admit(program), { code: "CAPTAIN_PROGRAM" }, label);
    assert.throws(() => watch.decode({ program }), error =>
      error.issues.some(entry => entry.path.endsWith(`.${field}`)), label);
  };
  for (const [field, { minimum, maximum }] of Object.entries(Commands.delegatedBounds(budget))) {
    const value = minimum ?? maximum, step = minimum === undefined ? .001 : -.001;
    testBound({ responses: structuredClone(boot.responses) }, ["responses", 0, "evasion", "budget", field], value, step, field);
    testBound({ watch: { wakeWhen: [{ id: "wake", condition: { type: "hp-loss", amount: 1 },
      authority: structuredClone(authority) }] } }, ["watch", "wakeWhen", 0, "authority", "evasion", field], value, step, field);
  }
  for (const [field, { maximum, type }] of Object.entries(Commands.evasionNumbers)) {
    const response = structuredClone(boot.responses[0]);
    delete response.evasion.budget;
    response.when = "depletion-under-fire";
    response.depletion = Orders.depletionDefaults;
    testBound({ responses: [response] }, ["responses", 0, "evasion", field], maximum, type === "integer" ? 1 : .001, field);
  }
  for (const { path, maximum, field } of Commands.authoredBurnBounds(budget, Commands.evasionBurn))
    testBound({ responses: structuredClone(boot.responses) }, ["responses", 0, "evasion", ...path], maximum, .001, field);
  const responses = structuredClone(boot.responses);
  responses[0].evasion.budget.maxBurnSeconds = 5;
  testBound({ responses }, ["responses", 0, "evasion", "duration"], 5, .001, "authored burn budget");
  const payload = Orders.compile({ preset: "payload-defense", params: { evade: true } }, own).responses[0];
  assert.ok(payload.payloadDefense.evade);
  payload.payloadDefense.power = .5;
  payload.payloadDefense.return = { maxAwaySeconds: 60 };
  for (const { path, maximum, field } of Commands.authoredBurnBounds(budget, Commands.payloadBurn))
    testBound({ responses: [structuredClone(payload)] }, ["responses", 0, "payloadDefense", ...path], maximum, .001, field);
});

test("drive-only module delegation does not offer resets or suggest drive IDs", () => {
  const authority = { systems: ["shield"], moduleMissions: true, moduleSystems: ["drive"] };
  const { stage_actions: stage } = Registry.captain({ authority });
  const reset = { changes: [{ action: "module", mission: { moduleId: "d1", kind: "reset" } }] };
  assert.deepEqual(issue(stage, reset, "input.changes[0].action").field.allowedValues, ["shield", "collision-avoidance", "reset"]);
  const { stage_actions: mixed } = Registry.captain({ authority: { ...authority, moduleSystems: ["drive", "shield"] } });
  assert.deepEqual(issue(mixed, reset, "input.changes[0].mission.moduleId", { shipId: "a-1",
    modulesFor: () => new Map([["d1", "drive"], ["s1", "shield"]]) }).field.alternatives, ["s1"]);
});

test("the advanced editor exposes exactly the compiler's presets and accepted parameters", () => {
  const Captain = require("../captain-orders.js");
  const editor = Registry.planning({ advanced: true }).edit_program;
  const root = editor.inputSchema;
  const resolve = row => row.$ref ? resolve(root.$defs[row.$ref.slice(8)]) : row;
  const program = resolve(resolve(root.anyOf[0]).properties.program);
  const selection = resolve(program.properties.presets);
  assert.match(selection.description, /"presets": \["escape-on-pickup"\]/);
  const [bare, ...variants] = resolve(selection.items).anyOf.map(resolve);
  assert.deepEqual(bare.enum, Captain.presets);
  assert.deepEqual(variants.map(row => row.properties.name.enum[0]), Captain.presets);
  for (const { properties: { name, params } } of variants)
    assert.deepEqual(Object.keys(resolve(params).properties).sort(), Captain.presetParams(name.enum[0]).sort());
  const presets = [{ name: "evade-and-return", params: { preserveWorkerId: "a-1", trigger: "incoming-beams",
    budget: { maxBurnSeconds: 10, maxPower: .5, maxAwaySeconds: 90, maxCouplingLossSeconds: 60,
      maxObjectiveDelaySeconds: 100, maxDisplacementKm: 20, maxHeat: 2, minClearanceKm: 1 } } }];
  const decoded = editor.decode({ snapshotId: "s1", hulls: ["a-1"], program: { presets } }, scope);
  const compiled = Captain.compile(decoded, { id: "a-1", inventory: [{ id: "d1", type: "drive", hp: 10 }], flight: { mode: "coast" } });
  assert.equal(compiled.preset, "evade-and-return");
  assert.equal(compiled.responses[0].whileExtracting, "hold");
  const args = { snapshotId: "s1", hulls: ["a-1"], program: { presets: [
    { name: "withdraw-on-fire", params: { evadeSeconds: 10, shieldBasis: "any-facing", return: true } }
  ] } };
  assert.equal(editor.decode(args, scope).preset, "withdraw-on-fire");
  args.program.presets[0].params.evadeSeconds = 181;
  assert.throws(() => editor.decode(args, scope));
  args.program.presets[0] = { name: "escape-on-pickup", params: { heading: 0.3 } };
  const pickup = editor.decode(args, scope);
  assert.equal(pickup.preset, "escape-on-pickup");
  assert.equal(pickup.params.heading, 0.3);
});

test("inline and advanced captain programs accept both preset spellings and show the repair example", () => {
  const { edit_program } = Registry.planning({ advanced: true });
  const { orders } = Registry.planning({ commitFields: {}, duration: Commands.command.properties.duration });
  const inline = program => ({ ...input({ action: "captain", program }), stage: true });
  const editor = program => ({ snapshotId: "s1", hulls: ["a-1"], program });
  for (const entry of ["escape-on-pickup", { name: "escape-on-pickup" }]) {
    const program = { presets: [entry] };
    assert.equal(orders.decode(inline(program), scope).programs[0].preset, "escape-on-pickup");
    assert.equal(edit_program.decode(editor(program), scope).preset, "escape-on-pickup");
  }
  for (const [tool, makeArgs, path] of [[orders, inline, "input.changes[0].actions[0].program"],
    [edit_program, editor, "input.program"]]) {
    for (const value of [{ preset: "escape-on-pickup" }, { presets: "escape-on-pickup" }]) {
      const { error, field } = issue(tool, makeArgs(value), `${path}.${Object.keys(value)[0]}`);
      for (const recovery of [field.recovery, error.recovery])
        assert.match(recovery, /"presets": \["escape-on-pickup"\]/);
    }
  }
});

test("assembly is a phase-specific budget-independent vocabulary with no mission settings", () => {
  const { assemble } = Registry.deployment();
  assert.deepEqual(assemble.decode({ snapshotId: "s0", action: "preset", doctrineId: "armed-pathfinders" }),
    { snapshotId: "s0", doctrineId: "armed-pathfinders" });
  const args = { snapshotId: "s0", action: "fit", plan: { arrivalGroups: [{ id: "g", entryBearing: 0, heading: 3.14, speed: 240 }],
    ships: [{ id: "a-1", name: "Picket", offset: 0, arrivalGroup: "g", modules: { drive: 2, laser: 1 } }] } };
  const fit = assemble.decode(args);
  Commands.validate(fit, Commands.edit);
  args.plan.ships[0].systems = { laser: { enabled: true } };
  issue(assemble, args, "input.plan.ships[0].systems");
});
