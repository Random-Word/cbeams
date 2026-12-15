"use strict";
const test = require("node:test"), assert = require("node:assert/strict");
const S = require("../system-model.js"), C = require("../captain-model.js");
const O = require("../officer-policy.cjs"), Play = require("../play-state.js");
const { SnapshotHistory } = require("../agent-snapshots.cjs");
const { serveTools } = require("../officer-acp.cjs");

function packet() {
  const world = S.create(1573, 12);
  for (const side of ["a", "b"])
    S.deploy(world, side, S.initialPlan(side, world.entryBearings[side], world.arrival));
  const ship = world.ships[0];
  return { ...C.observation(world, S, ship), standingOrders: ship.captain.program,
    actions: [], events: ["orders"], hpLoss: 0 };
}
function capability(p, options = {}) {
  return O.toolsFor(p, { tools: { validate: async () => {} } }, options);
}

test("captain inspection defaults to own effective orders and offers kind-specific facets", async () => {
  const p = packet(), { tools } = capability(p);
  const implicit = await tools.inspect.call({ kind: "orders" });
  const explicit = await tools.inspect.call({ kind: "orders", id: p.own.id });
  assert.deepEqual(implicit, explicit);
  assert.ok(tools.inspect.inputSchema.anyOf.some(branch => branch.properties.facet.enum.includes("authority")));
  assert.ok(tools.get_rules.inputSchema.properties.topic.enum.includes("tactics"));
});

test("captain MCP delivers the public tactics recipes inline without losing them to default result paging", async () => {
  const p = packet(), { tools } = capability(p), { ResultStore } = require("../officer-context.cjs");
  const context = new ResultStore(), bridge = await serveTools(tools, AbortSignal.timeout(5000), 8, context);
  try {
    const response = await fetch(bridge.config.url, { method: "POST",
      headers: { ...bridge.config.headers, "Content-Type": "application/json" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call",
        params: { name: "get_rules", arguments: { topic: "tactics" } } }) });
    const body = await response.json(), delivered = JSON.parse(body.result.content[0].text);
    assert.equal(body.result.isError, undefined);
    assert.equal(delivered.compacted, undefined);
    assert.deepEqual(delivered.recipes, Play.rules(Play.captain(p), "tactics").recipes);
    assert.ok(Buffer.byteLength(body.result.content[0].text) <= 16384);
    assert.equal(context.stats().pagedResults, 0);
  } finally { await bridge.close(); }
});

test("failed inspection replies provide executable receiver-local recovery without an extra discovery guess", async () => {
  const p = packet(), { tools } = capability(p);
  const bridge = await serveTools(tools, AbortSignal.timeout(5000), 16);
  const call = async args => {
    const response = await (await fetch(bridge.config.url, { method: "POST",
      headers: { ...bridge.config.headers, "Content-Type": "application/json" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call",
        params: { name: "inspect", arguments: args } }) })).json();
    return response.result;
  };
  try {
    for (const [args, next] of [
      [{ kind: "orders", id: p.own.id, facet: "bodies" }, { tool: "inspect", kind: "orders", id: p.own.id, facet: "summary" }],
      [{ kind: "ship", id: "not-delivered" }, { tool: "inspect", kind: "ship" }],
      [{ kind: "events", id: "unseen-group", facet: "history", snapshotId: "stale" },
        { tool: "inspect", kind: "events", facet: "groups" }],
    ]) {
      const failed = await call(args);
      assert.equal(failed.isError, true);
      const error = JSON.parse(failed.content[0].text);
      const { tool: expectedTool, ...expectedArguments } = next;
      assert.deepEqual(error.correctiveCall, { tool: expectedTool, arguments: expectedArguments });
      assert.equal(typeof error.remainingToolCalls, "number");
      const recovery = error.correctiveCall.arguments;
      const result = await call(recovery);
      assert.equal(result.isError, undefined);
      const data = require("../agent-surface-format.cjs").expand(JSON.parse(result.content[0].text));
      if (args.kind === "orders") {
        const expected = Object.fromEntries(Object.entries(p.own.systems)
          .filter(([type]) => type === "navigation" || p.own.inventory.some(module => module.type === type))
          .map(([type, settings]) => [type, Object.fromEntries(Object.entries(settings).map(([key, value]) =>
            [key, /heading|bearing|width|angle/i.test(key) && Number.isFinite(value) ? Number(value.toFixed(4)) : value]))]));
        assert.deepEqual(data.data.systems, expected);
      }
      if (args.kind === "ship") assert.equal(data.data.id, p.own.id);
    }
    assert.equal(p.own.flight.mode, "coast");
  } finally { await bridge.close(); }
});

test("immutable receiver invocations compute their semantic projection once without changing publications, evidence or reads", async t => {
  const p = C.immutable(packet()), original = JSON.stringify(p);
  const originalProjection = Play.semanticSnapshot;
  let projections = 0;
  t.mock.method(Play, "semanticSnapshot", (...args) => { projections++; return originalProjection(...args); });
  const scopeId = "same-match/a/receiver", history = new SnapshotHistory({
    scope: { receiverId: p.own.id }, scopeId });
  const { tools, publish } = capability(p, { history, scopeId });
  const expected = Play.inspect(Play.captain(p), { kind: "orders", id: p.own.id });
  const briefing = await publish(() => Play.briefing(Play.captain(p)));
  for (let i = 0; i < 8; i++) {
    const current = await tools.inspect.call({ kind: "orders", id: p.own.id });
    assert.deepEqual(require("../agent-surface-format.cjs").expand(current).data, expected.data);
    assert.equal(current.publication, undefined);
    assert.equal(current.snapshotId, briefing.state.snapshotId);
  }
  assert.equal(projections, 1);
  const evidence = await tools.inspect.call({ kind: "evidence", facet: "full" });
  for (const key of ["own", "contacts", "intelligence", "standingOrders"])
    assert.deepEqual(evidence.data[key], p[key]);
  assert.equal(projections, 1);
  assert.equal(JSON.stringify(p), original);
});

test("separate invocations never reuse receiver projections; mutable direct-tool callers keep their existing refresh behavior", async t => {
  const p = packet(), originalProjection = Play.semanticSnapshot;
  let projections = 0;
  t.mock.method(Play, "semanticSnapshot", (...args) => { projections++; return originalProjection(...args); });
  const mutable = capability(p);
  await mutable.tools.situation.call({});
  p.time++;
  await mutable.tools.situation.call({});
  assert.equal(projections, 2);
  const frozen = C.immutable(packet());
  await capability(frozen).tools.situation.call({});
  await capability(frozen).tools.situation.call({});
  assert.equal(projections, 4);
});

test("cancelled receiver callbacks cannot stage or submit a late result", async () => {
  const p = packet(), controller = new AbortController();
  p.standingOrders = { ...p.standingOrders, authority: { flightModes: [], systems: ["sensor"] } };
  const cap = O.toolsFor(p, { signal: controller.signal, tools: { validate: async () => assert.fail("No late validation.") } });
  controller.abort();
  for (const [name, args] of [["stage_actions", { changes: [{ action: "reset" }] }], ["submit_decision", { reason: "Too late." }], ["situation", {}]])
    await assert.rejects(cap.tools[name].call(args), { code: "CAPTAIN_ABORTED" });
  assert.throws(() => cap.decision(), { code: "CAPTAIN_RESPONSE" });
});

// G20: side a's text compile had amendOrders:false, so no compile tool existed; side b's
// captains spent their rounds on commander-oriented recovery and unattributed verb slots.
test("text compilation is possible without amendOrders and its repairs speak to the captain", async () => {
  const p = packet();
  p.standingOrders = { ...p.standingOrders, watch: {},
    authority: { ...p.standingOrders.authority, systems: ["shield"], amendOrders: false } };
  p.fleetDirective = { ...p.fleetDirective, program: p.standingOrders };
  assert.equal(capability(p).tools.open_program_editor, undefined);
  p.captainTask = { compile: true };
  const cap = capability(p), { tools } = cap;
  await tools.open_program_editor.call({});
  const revise = program => cap.readTools().revise_watch.call({ program });
  const reject = async (program, path) => {
    const error = await revise(program).then(() => assert.fail("accepted"), e => e);
    assert.equal(error.issues?.[0]?.path, path, error.stack);
    assert.doesNotMatch(error.recovery, /set_captain_orders|seal_draft/);
    return error;
  };
  await reject({ wakeWhen: [{ id: "beams", condition: { type: "incoming-beams" } }] }, "input.program.wakeWhen");
  await reject({ watch: { responses: [] } }, "input.program.watch.responses");
  await reject({ watch: { escalations: [{ when: "incoming-beams", description: "x" }] } }, "input.program.watch.escalations[0].when");
  await reject({ watch: { wakeWhen: [{ id: "hit", condition: { type: "hp-loss" } }] } }, "input.program.watch.wakeWhen[0].condition.amount");
  const largeWatch = { watch: { verbs: ["orbit", "evade", "intercept", "point"],
    options: Array.from({ length: 16 }, (_, i) => ({ id: `hold-${i}`, label: "Hold", chooseWhen: "x".repeat(600),
      change: { systems: { shield: { enabled: true } } } })) } };
  await revise(largeWatch);
  await revise({ watch: { wakeWhen: [{ id: "beams", condition: { type: "incoming-beams" } }] } });
  await tools.submit_decision.call({ reason: "compiled" });
  const orders = C.authorize(cap.decision(), p);
  assert.equal(orders.captain.orders, p.standingOrders.orders);
  assert.deepEqual(orders.captain.watch.wakeWhen.map(w => w.id), ["beams"]);
  delete p.captainTask;
  assert.throws(() => C.authorize(cap.decision(), p), { code: "CAPTAIN_AUTHORITY" });

  const amendable = { ...p.standingOrders, authority: { ...p.standingOrders.authority, amendOrders: true } };
  const live = capability({ ...p, standingOrders: amendable, fleetDirective: { ...p.fleetDirective, program: amendable } });
  await live.tools.open_program_editor.call({});
  await live.readTools().revise_watch.call({ program: largeWatch });
  await assert.rejects(live.tools.submit_decision.call({ reason: "Amend the active watch." }), limit => {
    assert.equal(limit.code, "CAPTAIN_INPUT_LIMIT");
    assert.match(limit.recovery, /Shorten your own watch additions.*watch\.verbs \(\d+ generated action slots\).*Removing watch\.verbs/);
    assert.doesNotMatch(limit.recovery, /set_captain_orders|seal_draft/);
    assert.ok(limit.issues[0].fields[0].bytes > limit.issues[0].overBy, "verb slots are the largest attributed field");
    return true;
  });
});

test("captain preview delivers the whole compact forecast inline instead of a page index", async () => {
  const Orders = require("../captain-orders.js");
  const w = S.create(27319, 21, { scenario: "skirmish-v2", budget: 125 });
  for (const side of ["a", "b"]) S.deploy(w, side, S.observe(w, side).plan);
  const ship = w.ships.find(s => s.side === "b");
  w.ships = w.ships.filter(s => s.side === "a" || s === ship);
  C.assign(ship, Orders.compile({ orders: "Approach the nearest relic site." }, ship));
  let reply;
  const strategy = O.officers({
    decision: { id: "fixture", version: "1", prepare({ states }) { return states.next().value; },
      async choose({ questions }) { return Object.fromEntries(Object.keys(questions).map(k => [k, { choice: "wake-captain" }])); } },
    conversation: { id: "fixture", version: "1", async run({ tools }) {
      const bridge = await serveTools(tools, AbortSignal.timeout(5000), 4);
      try {
        const response = await (await fetch(bridge.config.url, { method: "POST",
          headers: { ...bridge.config.headers, "Content-Type": "application/json" },
          body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "preview_orders",
            arguments: {} } }) })).json();
        reply = response.result;
        assert.equal(bridge.calls[0].status, "ok");
      } finally { await bridge.close(); }
      return {};
    } } });
  await C.review(w, S, Object.assign(C.createRuntime({ strategy }), { turn: 0 })).catch(() => {});
  const text = reply.content[0].text, body = JSON.parse(text);
  assert.ok(Buffer.byteLength(text) <= 16384, "the unchanged-order forecast fits its explicit inline publication bound");
  assert.equal(body.paths.length, 1);
  assert.equal(body.representation, "numerical-forecast-summary");
  assert.equal(body.rawAccess.tool, "read_context_result");
  assert.doesNotMatch(text, /inspect_preview/);
});

test("staging a captain flight returns its compact forecast inline; system-only staging adds no forecast", async () => {
  const Orders = require("../captain-orders.js");
  const w = S.create(27319, 21, { scenario: "skirmish-v2", budget: 125 });
  for (const side of ["a", "b"]) S.deploy(w, side, S.observe(w, side).plan);
  const ship = w.ships.find(s => s.side === "b");
  w.ships = w.ships.filter(s => s.side === "a" || s === ship);
  C.assign(ship, Orders.compile({ orders: "Approach the nearest relic site." }, ship));
  const replies = [];
  const strategy = O.officers({
    decision: { id: "fixture", version: "1", prepare({ states }) { return states.next().value; },
      async choose({ questions }) { return Object.fromEntries(Object.keys(questions).map(k => [k, { choice: "wake-captain" }])); } },
    conversation: { id: "fixture", version: "1", async run({ tools }) {
      const bridge = await serveTools(tools, AbortSignal.timeout(5000), 4);
      try {
        for (const [id, args] of [[1, { changes: [{ action: "orbit", bodyId: "planet-1" }] }],
          [2, { changes: [{ action: "sensor", settings: { active: false } }] }]]) {
          const response = await (await fetch(bridge.config.url, { method: "POST",
            headers: { ...bridge.config.headers, "Content-Type": "application/json" },
            body: JSON.stringify({ jsonrpc: "2.0", id, method: "tools/call", params: { name: "stage_actions", arguments: args } }) })).json();
          replies.push(JSON.parse(response.result.content[0].text));
        }
        assert.deepEqual(bridge.calls.map(c => c.status), ["ok", "ok"]);
      } finally { await bridge.close(); }
      return {};
    } } });
  await C.review(w, S, Object.assign(C.createRuntime({ strategy }), { turn: 0 })).catch(() => {});
  const [flight, systems] = replies;
  assert.equal(flight.staged, true);
  assert.equal(flight.executed, false);
  assert.equal(flight.forecast.representation, "numerical-forecast-summary");
  assert.doesNotMatch(JSON.stringify(flight), /inspect_preview/);
  assert.equal(flight.paths, undefined, "the forecast is delivered inline, not as a page index");
  assert.equal(systems.staged, true);
  assert.equal(systems.forecast, undefined);
});
test("G29 captain tool budgets state elapsed/remaining wall time and never submit for the captain", async t => {
  let submitted = 0, now = Date.now();
  const start = now;
  t.mock.method(Date, "now", () => now);
  const bridge = await serveTools({
    read: { description: "r", inputSchema: { type: "object" }, call: async () => ({ ok: true }) },
    submit_decision: { description: "s", completion: true, inputSchema: { type: "object" }, call: async () => { submitted++; return {}; } },
  }, AbortSignal.timeout(5000), 6);
  try {
    const readBudget = async () => {
      const body = await (await fetch(bridge.config.url, { method: "POST",
        headers: { ...bridge.config.headers, "Content-Type": "application/json" },
        body: JSON.stringify({ jsonrpc: "2.0", id: bridge.calls.length + 1, method: "tools/call",
          params: { name: "read", arguments: {} } }) })).json();
      assert.equal(body.result.isError, undefined);
      return JSON.parse(body.result.content[1].text);
    };
    const untimed = bridge.budgetText("ship-");
    assert.doesNotMatch(untimed, /Wall-clock/);
    assert.match(untimed, /Batch independent reads in parallel to save rounds and wall time/);
    bridge.setDeadline(start + 45000);
    let budget = await readBudget();
    assert.equal(budget.wallSecondsElapsed, 0);
    assert.equal(budget.wallSecondsRemaining, 45);
    assert.match(budget.wallTimeScope, /whole decision invocation.*not this tool's latency/);
    assert.deepEqual(budget.completionTools, ["submit_decision"]);
    now += 7000;
    budget = await readBudget();
    assert.equal(budget.wallSecondsElapsed, 7);
    assert.equal(budget.wallSecondsRemaining, 38, "Reading tools does not renew the absolute deadline.");
    assert.equal(budget.remainingNonCompletionCalls, budget.remainingToolCalls - 1);
    const text = bridge.budgetText("ship-");
    assert.match(text, /\b7s\b/); assert.match(text, /\b38s\b/);
    assert.match(text, /Nothing applies until ship-submit_decision completes/);
    assert.match(text, /batch independent reads in parallel/);
    assert.doesNotMatch(text, /submit early/);
    now += 29000;
    budget = await readBudget();
    assert.equal(budget.wallSecondsRemaining, 9);
    assert.match(budget.deadline, /submit_decision/);
    assert.match(bridge.completionReminder("ship-"), /\b9s\b/);
    now += 20000;
    budget = await readBudget();
    assert.equal(budget.wallSecondsRemaining, 0, "Expired advisory budgets never report negative time.");
    assert.equal(budget.wallSecondsElapsed, 56);
    bridge.setDeadline(null);
    assert.doesNotMatch(bridge.budgetText("ship-"), /Wall-clock/);
    assert.equal(submitted, 0);
    assert.deepEqual(bridge.calls.map(c => c.name), ["read", "read", "read", "read"]);
  } finally { await bridge.close(); }
});
