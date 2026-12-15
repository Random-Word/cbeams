"use strict";
const test = require("node:test"), assert = require("node:assert/strict");
const S = require("../system-model.js"), C = require("../captain-model.js"), F = require("../fleet-intelligence.js");
const O = require("../officer-policy.cjs"), Providers = require("../officer-providers.cjs"), B = require("../system-battle.js");
const { serveTools, confirm } = require("../officer-acp.cjs");
const Play = require("../play-state.js");
const Orders = require("../captain-orders.js");
const { shipStage, shipRevise } = require("./helpers/order-tool-input.cjs");
const prepare = ({ states }) => states.next().value;
function world() {
  const w = S.create(1573, 12, { rulesVersion: 21, decisionCadence: "fixed-planning" });
  for (const side of ["a", "b"]) {
    const plan = S.initialPlan(side, w.entryBearings[side], w.arrival);
    plan.ships = plan.ships.slice(0, 2); plan.speed = 0;
    for (const ship of plan.ships) {
      ship.modules = { drive: 2, sensor: 1, laser: 1, capture: 1 };
      ship.systems.laser.enabled = false;
    }
    S.deploy(w, side, plan);
  }
  w.nextSense = 1e9;
  return w;
}
function program() {
  return { ...C.standingOrders(), reviewSeconds: .5,
    authority: { flightModes: ["coast", "burn", "orbit", "intercept", "waypoint"],
      systems: ["sensor", "laser"], moduleMissions: true, communicate: true, separate: true, amendOrders: true },
    watch: { verbs: ["orbit", "intercept", "rendezvous", "evade", "tail", "point"],
      points: [], decisionSeconds: 60,
      escalations: [{ when: "orders", description: "Investigate when a new fleet directive needs a plan." }] } };
}
function packet(w) {
  const ship = w.ships[0];
  return { ...C.observation(w, S, ship), standingOrders: ship.captain.program, actions: [], events: ["orders"], hpLoss: 0 };
}
function runtime(strategy, replay, entries) {
  return { ...C.createRuntime({ strategy, replay, entries }), turn: 0 };
}
test("verbatim orders and concrete bound choices reach Decision1; text wake questions reach the scoped captain", async () => {
  const w = world(), ship = w.ships[0], text = "Keep excavating.\n  If the enemy withdraws, reassess; no invented targets. ";
  const p = packet(w);
  p.standingOrders = Orders.compile({ orders: text, options: [
    { id: "quiet", label: "Quiet sensors", chooseWhen: "Emissions no longer help", action: { verb: "sensor", mode: "off" } }],
    wakeWhen: [{ id: "withdrawal", condition: { type: "text", text: "The enemy appears to be withdrawing toward the star." } }] }, ship);
  p.fleetDirective = { program: p.standingOrders };
  let choiceCalls = 0, conversationCalls = 0, wake = false;
  const strategy = O.officers({ decision: { id: "fake", version: "1", prepare,
    async choose({ state, questions }) {
      choiceCalls++;
      assert.equal(state.standingOrders.orders, text);
      assert.deepEqual(state.fleetDirective.program, { sameAs: "standingOrders" });
      if (questions["wake-0"]) {
        assert.deepEqual(Object.keys(questions["wake-0"].options), ["yes", "no"]);
        assert.match(questions["wake-0"].instructions, /withdrawing toward the star/);
        assert.ok(questions.action.options.quiet);
        return { "wake-0": { choice: wake ? "yes" : "no" }, action: { choice: "quiet" } };
      }
      assert.deepEqual(state.actionCatalogue.offered[0].change, { systems: { sensor: { mode: "off" } } });
      assert.ok(questions.action.options.quiet);
      return { action: { choice: "quiet" } };
    } },
    conversation: { id: "fake-captain", version: "1", async run({ prompt, tools }) {
      conversationCalls++;
      const task = JSON.parse(prompt.split("\n")[0]);
      assert.equal(task.mission.orders, text);
      assert.equal(task.mission.orders, text);
      assert.equal(task.wakeReason[0].id, "withdrawal");
      assert.deepEqual(task.authority, p.standingOrders.authority);
      assert.equal(task.state.own.id, p.own.id);
      assert.equal(tools.submit_decision.completion, true);
      await tools.submit_decision.call({ reason: "Review withdrawal from received evidence; retain orders." });
    } } });
  const result = await strategy.decide(p, { tools: {} });
  assert.equal(result.orders.systems.sensor.mode, "off");
  assert.equal(conversationCalls, 0); assert.equal(choiceCalls, 1, "same-snapshot questions share state once");
  wake = true;
  assert.equal((await strategy.decide(p, { tools: {} })).officer, "captain");
  assert.equal(conversationCalls, 1); assert.equal(choiceCalls, 2);
  delete p.standingOrders.watch;
  await strategy.decide(p, {});
  assert.equal(conversationCalls, 1); assert.equal(choiceCalls, 2);
});
test("structured wakes invoke the captain with incoming bearings and narrowed authority, never hidden targets", async () => {
  const w = world(), ship = w.ships[0], p = packet(w);
  p.own.flightProgress = { status: "failed" };
  p.own.incomingBeams = { groups: [{ bearing: .4, lastAt: 0, receipts: 1 }] };
  p.standingOrders = Orders.compile({ orders: "Keep excavating unless guidance fails.", options: [
    { id: "quiet", label: "Quiet", chooseWhen: "Quiet needed", action: { verb: "sensor", mode: "off" } }],
    authority: { flightModes: ["burn"], systems: ["sensor"] },
    wakeWhen: [{ id: "failed", condition: { type: "flight-failed" }, authority: { flightModes: [], systems: ["sensor"] } }] }, ship);
  p.fleetDirective = { program: p.standingOrders };
  let called = false;
  const strategy = O.officers({ decision: { id: "no-choice", version: "1", prepare,
    choose() { assert.fail("A deterministic wake needs no model choice."); } },
  conversation: { id: "captain", version: "1", async run({ prompt, tools }) {
    called = true;
    const task = JSON.parse(prompt.split("\n")[0]);
    assert.equal(task.wakeReason[0].id, "failed");
    assert.deepEqual(task.authority.flightModes, []);
    assert.match(JSON.stringify(await tools.inspect.call({ kind: "ship", id: ship.id, facet: "full" })), /incomingBeams/);
    await assert.rejects(shipStage(tools, { flight: { mode: "burn", heading: 0, duration: 10, power: 1 } }), { code: "INVALID_COMMAND" });
    await tools.submit_decision.call({ reason: "Flight authority is restricted; retain orders and report." });
  } } });
  await strategy.decide(p, { tools: {} });
  assert.equal(called, true);
});
test("new watch decisions and wake state cold-replay without providers and retain compact own history", async () => {
  const initial = world(), own = initial.ships[0];
  C.assign(own, Orders.compile({ orders: "Keep sensors quiet; assess failed guidance.", reviewSeconds: 15,
    options: [{ id: "quiet", label: "Quiet", chooseWhen: "No active survey is needed", action: { verb: "sensor", mode: "off" } }],
    wakeWhen: [{ id: "failure", condition: { type: "flight-failed" } }] }, own));
  own.captain.compilation = { status: "compiled", options: 1, wakes: 1 };
  own.captain.program.watch.decisionSeconds = 30;
  own.flightProgress = { status: "failed" };
  let choices = 0, conversations = 0;
  const strategy = O.officers({ decision: { id: "fixture", version: "1", prepare, async choose({ questions }) {
    assert.ok(questions.action.options.quiet);
    choices++; return { action: { choice: "continue" } };
  } }, conversation: { id: "fixture-captain", version: "1", async run({ tools }) {
    conversations++; await tools.submit_decision.call({ reason: "Retain the commander's standing course." });
  } } });
  const live = S.clone(initial), r = runtime(strategy);
  for (let i = 0; i < 28; i++) { live.time = i * 15; await C.review(live, S, r); }
  assert.equal(conversations, 1); assert.equal(choices, 7);
  assert.equal(live.ships[0].captain.md1Ledger.suppressed.routine, 6);
  assert.equal(live.ships[0].captain.decisions.length, 12);
  const replay = S.clone(initial), offline = runtime(undefined, true, r.entries);
  for (let i = 0; i < 28; i++) { replay.time = i * 15; await C.review(replay, S, offline); }
  assert.equal(C.hash(replay), C.hash(live));
  assert.equal(conversations, 1); assert.equal(choices, 7);
  const status = Play.inspect(Play.commander(S.observe(live, "a")), { kind: "officers", id: own.id }).data;
  assert.equal(status.installed, "watch");
  assert.ok(status.recent.length <= 3);
  assert.ok(Play.inspect(Play.commander(S.observe(live, "a")), { kind: "officers", id: own.id, facet: "history" }).data.recent.length);
  assert.equal(JSON.stringify(Play.situation(Play.commander(S.observe(live, "b")))).includes(initial.ships[0].captain.program.orders), false);
});
test("a failed text-wake provider cannot suppress an independently satisfied structured wake", async () => {
  const w = world(), p = packet(w);
  p.own.flightProgress = { status: "failed" };
  p.standingOrders = Orders.compile({ orders: "Assess failed guidance within the assigned mission.", wakeWhen: [
    { id: "failed", condition: { type: "flight-failed" } },
    { id: "text", condition: { type: "text", text: "The enemy is withdrawing." } },
  ] }, w.ships[0]);
  let routing, called = false;
  const strategy = O.officers({ decision: { id: "unavailable-choice", version: "1", prepare,
    choose: async () => { throw Object.assign(new Error("Fixture transport failure"), { code: "CAPTAIN_TRANSPORT" }); } },
  conversation: { id: "captain", version: "1", async run({ prompt, tools }) {
    called = true;
    assert.equal(JSON.parse(prompt.split("\n")[0]).wakeReason[0].id, "failed");
    await tools.submit_decision.call({ reason: "Guidance failed; retain the bounded mission." });
  } } });
  await strategy.decide(p, { recordRouting: value => { routing = S.clone(value); } });
  assert.equal(called, true);
  assert.deepEqual(routing.textWakeFailure, { code: "CAPTAIN_TRANSPORT", evaluation: "unavailable" });
});
test("opt-in aided captain prompts and real MCP tools contain only receiver missions, never commander assembly or commitment", async t => {
  const w = world();
  S.applyCommands(w, "a", { groups: [{ shipIds: [w.ships[0].id], captain: program() }] });
  const p = packet(w);
  p.fleetDirective.program.orders = "RECEIVER_DELIVERED_MISSION";
  p.commanderSecret = "UNDELIVERED_FLEET_STATE";
  let inspected = false;
  const strategy = O.officers({ precompute: true, decision: { id: "choice", version: "1", prepare,
    async choose() { return { action: { choice: "wake-captain" } }; } },
  conversation: { id: "conversation", version: "1", async run({ prompt, publicBriefing, tools }) {
    inspected = true;
    const task = JSON.parse(prompt.split("\n")[0]);
    assert.equal(task.role, "ship captain");
    assert.equal(task.mission.orders, "RECEIVER_DELIVERED_MISSION");
    assert.deepEqual(task.authority, p.standingOrders.authority);
    assert.equal(task.state.own.id, p.own.id);
    assert.equal(task.state.commit, undefined);
    assert.equal(task.state.score, undefined);
    assert.equal(task.resources, undefined);
    // The prompt carries task state; exact facets stay receiver-local and inspectable.
    assert.equal(task.decisionAid.receiverId, p.own.id);
    assert.deepEqual(task.detail.own, { kind: "ship", id: p.own.id });
    assert.equal(task.ownOrders, undefined);
    assert.deepEqual(task.mission.directive, { kind: "officers", id: p.own.id, facet: "directive" });
    assert.deepEqual(task.detail.modules, { kind: "modules", id: p.own.id });
    for (const other of w.ships.filter(s => s.id !== p.own.id)) assert.equal(prompt.includes(`"${other.id}`), false, other.id);
    assert.doesNotMatch(prompt + publicBriefing, /fleet commander|draft_edit|seal_draft|assembly|deployment|\bREADY\b|deadline|reconnect|finally|UNDELIVERED_FLEET_STATE|avoid loud|essay/i);
    assert.doesNotMatch(publicBriefing, /RECEIVER_DELIVERED_MISSION/);
    assert.match(publicBriefing, /one hull using its delivered evidence only/);
    const bridge = await serveTools(tools, AbortSignal.timeout(5000), 6);
    try {
      const rpc = async (method, params) => (await (await fetch(bridge.config.url, { method: "POST",
        headers: { ...bridge.config.headers, "Content-Type": "application/json" },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }) })).json()).result;
      const schemas = (await rpc("tools/list")).tools, listed = schemas.map(t => t.name);
      assert.ok(listed.includes("stage_actions") && listed.includes("submit_decision"));
      assert.equal(listed.includes("draft_edit"), false);
      assert.equal(listed.includes("seal_draft"), false);
      assert.doesNotMatch(JSON.stringify(schemas.find(t => t.name === "inspect").inputSchema), /deployment/);
      const assembly = await rpc("tools/call", { name: "inspect", arguments: { kind: "map", facet: "deployment" } });
      assert.equal(assembly.isError, true);
      assert.equal(JSON.parse(assembly.content[0].text).issues[0].path, "input.facet");
      const rejected = await rpc("tools/call", { name: "stage_actions", arguments: { changes: [{ action: "escape", heading: 0 }] } });
      assert.equal(rejected.isError, true);
      const error = JSON.parse(rejected.content[0].text);
      assert.equal(error.code, "INVALID_COMMAND");
      assert.equal(error.issues[0].path, "input.changes[0].action");
      assert.ok(!error.issues[0].allowedValues.includes("escape"));
      const directive = await rpc("tools/call", { name: "inspect", arguments: { kind: "officers", id: p.own.id, facet: "directive" } });
      assert.deepEqual(JSON.parse(directive.content[0].text).data, p.fleetDirective);
      await rpc("tools/call", { name: "submit_decision", arguments: { reason: "Retain assigned mission." } });
    } finally { await bridge.close(); }
    t.diagnostic(`Captain public=${Buffer.byteLength(publicBriefing)} bytes; receiver task=${Buffer.byteLength(prompt)} bytes; own hulls=1.`);
  } } });
  const result = await strategy.decide(p, { tools: { async validate() {} }, signal: AbortSignal.timeout(5000) });
  assert.equal(inspected, true);
  assert.equal(result.kind, "continue");
});
test("captain inspect views use scoped per-receiver publications and exact MCP event pages without changing orders", async t => {
  const w = world(), ships = w.ships.slice(0, 2), first = new Map(), snapshots = new Map();
  let largestMcpReplyBytes = 0;
  const make = (ship, epoch) => ({ ...C.observation(w, S, ship), time: epoch,
    own: { ...C.observation(w, S, ship).own, flight: { mode: epoch ? "burn" : "coast", heading: 0, power: .5, duration: 60 } },
    standingOrders: program(), events: ["orders"], hpLoss: 0, actions: [],
    alerts: Array.from({ length: 20 }, (_, i) => ({ type: "warning", reason: "resource", shipId: ship.id,
      time: 0, exact: `delivered-${ship.id}-${i}` })) });
  const strategy = O.officers({ conversationScope: "actual-match/a", decision: { id: "choice", version: "1", prepare,
    async choose() { return { action: { choice: "wake-captain" } }; } },
  conversation: { id: "scoped-tools", version: "1", async run({ tools, prompt }) {
    const briefing = JSON.parse(prompt.split("\n")[0]), shipId = briefing.state.own.id;
    const bridge = await serveTools(tools, AbortSignal.timeout(5000), 12);
    try {
      const call = async (name, args) => {
        const response = await (await fetch(bridge.config.url, { method: "POST",
          headers: { ...bridge.config.headers, "Content-Type": "application/json" },
          body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } }) })).json();
        assert.equal(response.result.isError, undefined);
        largestMcpReplyBytes = Math.max(largestMcpReplyBytes, Buffer.byteLength(JSON.stringify(response)));
        return JSON.parse(response.result.content[0].text);
      };
      const delta = await call("inspect", { kind: "changes" });
      if (!first.has(shipId)) {
        assert.equal(delta.data.status, "unavailable");
        assert.equal(delta.publication.reason, "first-publication");
        first.set(shipId, delta.snapshotId);
      } else {
        assert.equal(delta.data.baselineId, first.get(shipId));
        assert.notEqual(delta.data.baselineId, first.get(ships.find(ship => ship.id !== shipId).id));
      }
      assert.ok((await call("inspect", { kind: "ship", id: shipId, facet: "conditions" })).data);
      assert.ok((await call("inspect", { kind: "ship", id: shipId, facet: "resources" })).data);
      const grouped = await call("inspect", { kind: "events", facet: "groups" });
      const group = grouped.data.find(row => row.shipId === shipId);
      assert.equal(group.count, 20);
      const members = [];
      let next = { kind: "events", id: group.id, facet: "history", snapshotId: grouped.snapshotId };
      while (next) { const page = await call("inspect", next); members.push(...page.data); next = page.next; }
      assert.deepEqual(members.map(row => row.event.exact), Array.from({ length: 20 }, (_, i) => `delivered-${shipId}-${i}`));
      snapshots.set(shipId, delta.snapshotId);
      await call("submit_decision", { reason: "Retain current receiver mission." });
      return {};
    } finally { await bridge.close(); }
  } } });
  try {
    for (const epoch of [0, 1]) {
      const packets = ships.map(ship => make(ship, epoch)), original = S.clone(packets);
      const results = await Promise.all(packets.map(p => strategy.decide(p, { tools: {} })));
      assert.ok(results.every(result => result.kind === "continue"));
      assert.deepEqual(packets, original);
    }
    assert.equal(snapshots.size, 2);
    t.diagnostic(`Largest serialized captain MCP reply including footer/envelope: ${largestMcpReplyBytes} bytes.`);
  } finally { await strategy.close(); }
});
test("captain host cache evicts receiver histories beyond its bounded64 entries", async () => {
  const w = world(), p = packet(w);
  p.standingOrders = program();
  let last;
  const strategy = O.officers({ conversationScope: "bounded-match/a",
    decision: { id: "choice", version: "1", prepare, async choose() {
      return { action: { choice: "wake-captain" } };
    } }, conversation: { id: "fixture", version: "1", async run({ tools }) {
      last = await tools.inspect.call({ kind: "changes" });
      await tools.submit_decision.call({ reason: "Retain mission." });
      return {};
    } } });
  const received = (id, time) => ({ ...p, time, own: { ...p.own, id } });
  try {
    for (let n = 0; n < 65; n++) await strategy.decide(received(`receiver-${n}`, 0), { tools: {} });
    await strategy.decide(received("receiver-0", 1), { tools: {} });
    assert.equal(last.data.baselineId, null);
    assert.equal(last.publication.reason, "first-publication");
    await strategy.decide(received("receiver-64", 1), { tools: {} });
    assert.ok(last.data.baselineId);
  } finally { await strategy.close(); }
});
test("unscoped shared captain strategies never infer a cross-match baseline from a repeated hull ID", async () => {
  const w = world(), p = packet(w);
  p.standingOrders = program();
  const observed = [];
  const strategy = O.officers({ decision: { id: "choice", version: "1", prepare, async choose() {
    return { action: { choice: "wake-captain" } };
  } }, conversation: { id: "legacy-shared", version: "1", async run({ tools }) {
    const delta = await tools.inspect.call({ kind: "changes" });
    observed.push(delta.publication.reason);
    assert.equal(delta.data.baselineId, null);
    assert.ok((await tools.inspect.call({ kind: "ship", id: p.own.id, facet: "conditions" })).data);
    assert.ok((await tools.inspect.call({ kind: "ship", id: p.own.id, facet: "resources" })).data);
    assert.ok((await tools.inspect.call({ kind: "events", facet: "groups" })).data);
    await tools.submit_decision.call({ reason: "Retain current mission." });
    return {};
  } } });
  try {
    await strategy.decide(p, { tools: {} });
    await strategy.decide({ ...p, time: p.time + 10 }, { tools: {} });
    assert.deepEqual(observed, ["scope-unavailable", "scope-unavailable"]);
  } finally { await strategy.close(); }
});
test("fleet reports arrive at moving receivers, retain observation age and do not reach other layers or sides", () => {
  const w = world(), [a, b, enemy] = w.ships, c = S.RULES.lightSpeed;
  Object.assign(a, { x: 0, y: 0, layer: 1 });
  const start = 2.5 * c, vx = 200;
  Object.assign(b, { x: start, y: 0, vx, layer: 1 });
  const data = { id: "original", sourceId: a.id, layer: 1, kind: "track", x: 30, y: 40,
    vx: 1, vy: 0, epoch: -5, receivedAt: 0 };
  F.transmit(w, S, a, "contact", data);
  const report = S.clone(w.fleetRadio.pending.find(p => p.receiverId === b.id));
  w.time = 2; b.x = start + vx * w.time; F.advance(w, S);
  assert.equal(F.snapshot(b).contacts.length, 0);
  w.time = 3; b.x = start + vx * w.time; F.advance(w, S);
  const received = F.snapshot(b).contacts[0];
  assert.equal(received.epoch, -5); assert.equal(received.receivedAt, 0); assert.equal(received.deliveredAt, 2.5);
  assert.equal(received.provenance.originId, a.id);
  w.time = 4; assert.equal(F.receive(w, b, report), false, "duplicate reports cannot refresh age or corroborate themselves");
  assert.deepEqual(F.snapshot(b).contacts, [received]);
  assert.equal(F.snapshot(enemy).contacts.length, 0);
  assert.ok(C.observation(w, S, b).contacts.some(q => q.id === received.id));
  b.layer = 2;
  F.transmit(w, S, a, "message", { from: a.id, to: b.id, text: "Cross-layer test", epoch: w.time }, [b.id]);
  w.time = 100; F.advance(w, S);
  assert.equal(F.snapshot(b).messages.length, 0);
});
test("processed sensor reports, not pending evidence or pooled fixes, feed captain intelligence", () => {
  const w = world(), a = w.ships[0], b = w.ships[1];
  Object.assign(a, { x: 0, y: 0 }); Object.assign(b, { x: S.RULES.lightSpeed * 5, y: 0 });
  w.pendingReports.push({ type: "contact", side: "a", availableAt: 2, data: {
    ownerId: a.id, sourceId: a.id, layer: a.layer, kind: "bearing", bearing: 1, bearingSigma: .01, epoch: 0 } });
  w.intel.a.bodyEvidence = { "secret-pooled": { status: "surveyed" } };
  S.deliver(w);
  assert.equal(C.observation(w, S, a).intelligence.contacts.length, 0);
  w.time = 2; S.deliver(w);
  assert.equal(C.observation(w, S, a).intelligence.contacts.length, 1);
  assert.equal(C.observation(w, S, b).intelligence.contacts.length, 0);
  assert.doesNotMatch(JSON.stringify(C.observation(w, S, b)), /secret-pooled/);
  w.time = 7; F.advance(w, S);
  assert.equal(C.observation(w, S, b).intelligence.contacts.length, 1);
});
test("Decision1 protocol batches independent typed questions without knowing any game actions", async () => {
  let body;
  const p = Providers.decision1({ endpoint: "http://localhost/decision", model: "test", headers: async () => ({}),
    limiter: { acquire: async () => {} }, fetch: async (_, opts) => {
      body = JSON.parse(opts.body);
      return Response.json({ answers: { a: { type: "choice", choice: "yes" }, b: { type: "choice", choice: "blue" } } });
    } });
  const result = await p.choose({ state: { arbitrary: true }, questions: {
    a: { instructions: "Choose", options: { yes: "Yes", no: "No" } }, b: { instructions: "Choose", options: { blue: "Blue", red: "Red" } },
  } }, { signal: AbortSignal.timeout(1000) });
  assert.equal(body.questions.a.type, "choice"); assert.equal(body.questions.b.criteria.blue, "Blue");
  assert.deepEqual(result, { a: { choice: "yes" }, b: { choice: "blue" } });
});
test("watch policy chooses legal verb/argument pairs and can be swapped independently of providers", async () => {
  const w = world(), ship = w.ships[0];
  C.assign(ship, program());
  const p = packet(w); p.own.layer = 0;
  let calls = 0;
  const strategy = O.officers({ decision: { id: "fake-choice", version: "1", prepare, async choose({ questions }) {
    calls++;
    assert.deepEqual(Object.keys(questions), ["action"]);
    const offered = Object.keys(questions.action.options);
    const orbit = offered.find(id => id.startsWith("@orbit:"));
    assert.ok(orbit);
    return { action: { choice: orbit } };
  } }, conversation: { id: "unused", version: "1", async run() { assert.fail("No escalation was chosen."); } } });
  const result = await strategy.decide(p, {});
  assert.equal(result.orders.flight.mode, "orbit"); assert.ok(p.bodies.some(b => b.id === result.orders.flight.bodyId));
  assert.equal(calls, 1, "One finite question selects the complete executable action.");
  assert.ok(O.catalogue(p).filter(a => a.verb === "orbit").every(a => a.decision.orders.flight.bodyId));
});
test("captain MCP tools retain original fleet orders and reject undelegated authority", async () => {
  const w = world(), a = w.ships[0], initial = program();
  S.applyCommands(w, "a", { groups: [{ shipIds: [a.id], captain: initial }] });
  const p = packet(w), c = O.toolsFor(p, { tools: { validate: async () => {}, preview: async () => ({}) } });
  await shipRevise(c.tools, { reviewSeconds: 15 }, c.readTools);
  await shipRevise(c.tools, { responses: [] }, c.readTools);
  const wakeWhen = [1, 2, 3, 4].map(i => ({ id: `text-${i}`, condition: { type: "text", text: "A delivered enemy approaches." } }));
  const watch = { ...initial.watch, wakeWhen, reserveDecisions: 2, reserveSignals: ["contact-within"] };
  await shipRevise(c.tools, { watch }, c.readTools);
  assert.equal(O.programFit({ ...initial, watch: { ...initial.watch, wakeWhen } }).fits, true,
    "Batching four small questions no longer pays for four duplicate state/framing envelopes.");
  await shipStage(c.tools, { systems: { sensor: { active: false } } });
  await assert.rejects(shipStage(c.tools, { systems: { sensor: { arc: 1 } } }), { code: "INVALID_COMMAND" });
  await shipStage(c.tools, { systems: { sensor: { width: 1 } } });
  await c.tools.submit_decision.call({ reason: "Quiet transit preserves the fleet mission." });
  const result = c.decision();
  assert.equal(result.officer, "captain");
  assert.deepEqual(p.fleetDirective.program, initial);
  assert.deepEqual(result.orders.captain.authority, initial.authority);
  assert.equal(result.orders.captain.orders, initial.orders);
  assert.deepEqual(result.orders.captain.watch, watch);
  assert.deepEqual(result.orders.systems.sensor, { active: false, width: 1 });
  assert.throws(() => C.authorize({ kind: "propose", orders: { captain: {
    ...initial, authority: { ...initial.authority, flightModes: [...initial.authority.flightModes, "crash-translate"] } } } }, p),
  { code: "CAPTAIN_AUTHORITY" });
  await assert.rejects(shipStage(c.tools, { systems: { sensor: { active: true } } }), { code: "CAPTAIN_TOOL" });
});
test("only planning compilation skips sizing; live compilations and amendments must fit alongside the original", async () => {
  const w = world(), a = w.ships[0];
  const original = { ...program(), reviewSeconds: 30, orders: "o".repeat(4000), watch: { options: [], wakeWhen: [] } };
  S.applyCommands(w, "a", { groups: [{ shipIds: [a.id], captain: original }] }, { assess: false });
  const p = packet(w), directive = p.fleetDirective;
  let watch, both;
  for (let length = 200; length <= 500; length += 10) {
    watch = { ...original.watch, wakeWhen: Array.from({ length: 12 }, (_, i) => ({ id: `wake-${i}`,
      condition: { type: "text", text: "w".repeat(length) } })) };
    const replacement = { ...original, watch };
    both = O.programFit(replacement, { directive, author: "captain" });
    if (!both.fits && O.programFit(replacement, { directive: { ...directive, program: replacement } }).fits) break;
  }
  assert.equal(both.fits, false);
  let validations = 0;
  const ctx = { tools: { validate: async () => { validations++; }, preview: async () => ({}) } };
  const planning = O.toolsFor({ ...p, captainTask: { compile: true, planning: true } }, ctx);
  await shipRevise(planning.tools, { watch }, planning.readTools);
  await planning.tools.submit_decision.call({ reason: "Replace the planning watch." });
  assert.equal(validations, 1);
  for (const compile of [false, true]) {
    const live = O.toolsFor({ ...p, captainTask: { compile } }, ctx);
    await shipRevise(live.tools, { watch }, live.readTools);
    await assert.rejects(live.tools.submit_decision.call({ reason: "Update the live watch." }), error => {
      assert.equal(error.code, "CAPTAIN_INPUT_LIMIT");
      assert.equal(error.inputBytes, both.issues[0].actual);
      assert.equal(error.limitBytes, both.issues[0].budget);
      return true;
    });
  }
  assert.equal(validations, 1);
});
test("captain briefing stays small while paged tools recover every field of the received snapshot", async () => {
  const w = world(), a = w.ships[0];
  C.assign(a, program());
  const p = packet(w);
  p.intelligence.messages = Array.from({ length: 40 }, (_, i) => ({ text: "z".repeat(4000), index: i }));
  const c = O.toolsFor(p, {});
  const brief = await c.tools.situation.call({});
  assert.ok(JSON.stringify(brief).length < 5000);
  assert.equal(c.tools.observe, undefined); assert.equal(c.tools.read_observation, undefined);
  const index = await c.tools.inspect.call({ kind: "evidence" });
  assert.equal(index.data.find(row => row.facet === "messages").count, 40);
  const messages = []; let next = { kind: "evidence", facet: "messages" };
  do {
    const result = await c.tools.inspect.call(next);
    assert.ok(JSON.stringify(result).length < 12000);
    messages.push(...result.data); next = result.next;
  } while (next);
  assert.deepEqual(messages, p.intelligence.messages);
  assert.deepEqual((await c.tools.inspect.call({ kind: "evidence", facet: "full" })).data, p);
  await assert.rejects(c.tools.inspect.call({ kind: "__proto__" }), { code: "INVALID_COMMAND" });
  await assert.rejects(c.tools.inspect.call({ kind: "evidence", cursor: -1 }), { code: "INVALID_COMMAND" });
  await assert.rejects(c.tools.stage_actions.call({ changes: [{ action: "sensor", settings: null }] }), { code: "INVALID_COMMAND" });
  await assert.rejects(c.tools.stage_actions.call({ changes: [{ action: "module", mission: null }] }), { code: "INVALID_COMMAND" });
});
test("routine watch inputs keep derived evidence and every contact without duplicating raw history", () => {
  const w = world(), a = w.ships[0];
  C.assign(a, program());
  const p = packet(w), ray = { evidence: "x".repeat(3000) };
  p.contacts = [{ id: "received-contact", epoch: -5, provenance: { originId: "ally" } }];
  p.intelligence.contacts = S.clone(p.contacts);
  p.intelligence.bearings = Array.from({ length: 1024 }, () => ray);
  p.intelligence.survey = { anchored: { bearings: p.intelligence.bearings,
    fixes: [{ bodyId: "planet-1", epoch: -5, confidence: 1 }] } };
  const state = O.watchState(p);
  assert.deepEqual(state.contacts, p.contacts);
  assert.deepEqual(state.intelligence.survey.anchored.fixes, p.intelligence.survey.anchored.fixes);
  assert.equal(state.intelligence.rawBearingCount, 1024);
  assert.equal(state.public, undefined);
  assert.ok(JSON.stringify(state).length < 16000);
  assert.equal(p.intelligence.bearings.length, 1024, "captain raw access is unchanged");
});
test("radio and officer histories stay out of the half-second physical guidance journal", async () => {
  const w = world(), a = w.ships[0];
  for (const [i, ship] of w.ships.entries()) Object.assign(ship, { layer: 1, x: 100000 + i * 10000, y: 0, vx: 0, vy: 0 });
  F.ensure(a).messages = Array.from({ length: 32 }, (_, index) =>
    ({ index, text: `radio-history-${index}:` + "x".repeat(2000) }));
  const adapter = { ...S, afterStep(world, dt) {
    S.afterStep(world, dt);
    const messages = world.ships[0].receivedIntel.messages;
    messages.push(messages.shift());
  } };
  await B.enter(w, adapter, [["a-1", "b-1"]]);
  const initial = S.clone(w), entries = [];
  await B.advance(w, adapter, 20, runtime(C.algorithms, false, entries));
  const journal = JSON.stringify(w.engagement);
  assert.doesNotMatch(journal, /radio-history|receivedIntel|captainReview/);
  assert.ok(journal.length < 200000, `Journal grew to ${journal.length} characters.`);
  assert.equal(a.receivedIntel.messages.length, 32);
  await B.advance(initial, adapter, 20, runtime(C.algorithms, true, S.clone(entries)));
  assert.equal(C.hash(initial), C.hash(w));
});
test("Decision1 HTTP failures expose only safe provider and status diagnostics", async () => {
  const p = Providers.decision1({ endpoint: "http://localhost/decision", model: "test", headers: async () => ({}),
    limiter: { acquire: async () => {} }, fetch: async () => new Response("private provider detail", { status: 422 }) });
  await assert.rejects(p.choose({ state: {}, questions: { duty: { instructions: "Choose", options: { continue: "Continue", captain: "Escalate" } } } },
    { signal: AbortSignal.timeout(1000) }), error => {
    assert.equal(error.code, "CAPTAIN_HTTP");
    assert.equal(error.provider, "decision1"); assert.equal(error.httpStatus, 422);
    assert.doesNotMatch(error.message, /private provider detail/);
    return true;
  });
});
test("Decision1 resolves forced choices locally and rejects oversized inputs without truncation or HTTP", async () => {
  let calls = 0;
  const p = Providers.decision1({ endpoint: "http://localhost/decision", model: "test", headers: async () => ({}),
    limiter: { acquire: async () => {} }, fetch: async () => { calls++; throw new Error("No request expected."); } });
  const state = { evidence: "x".repeat(32768) }, signal = AbortSignal.timeout(1000);
  assert.deepEqual(await p.choose({ state, questions: {
    duty: { instructions: "Choose", options: { continue: "Continue" } },
  } }, { signal }), { duty: { choice: "continue" } });
  await assert.rejects(p.choose({ state, questions: {
    duty: { instructions: "Choose", options: { continue: "Continue", captain: "Escalate" } },
  } }, { signal }), { code: "CAPTAIN_INPUT_LIMIT", provider: "decision1", limitBytes: 24575 });
  assert.equal(calls, 0);
  assert.equal(state.evidence.length, 32768);
});
test("same-epoch captain division reaches tactical hardware and replays without providers", async () => {
  const w = world(), a = w.ships[0];
  for (const [i, ship] of w.ships.entries()) Object.assign(ship, { layer: 1, x: 100000 + i * 10000, y: 0, vx: 0, vy: 0 });
  S.applyCommands(w, "a", { groups: [{ shipIds: [a.id], captain: program() }] });
  await B.enter(w, S, [["a-1", "b-1"]]);
  const initial = S.clone(w);
  const strategy = { id: "divide-test", version: "1", async decide(p) {
    if (p.own.id !== a.id || !p.events.includes("orders")) return { kind: "continue" };
    return { kind: "propose", officer: "captain", reason: "Detach a quiet picket.",
      orders: { separations: [{ moduleIds: [a.inventory.find(m => m.type === "sensor").id],
        childId: "a-picket", orders: { flight: { mode: "coast" } } }] } };
  } };
  const entries = [];
  await B.advance(w, S, 2, runtime(strategy, false, entries));
  assert.ok(w.ships.some(s => s.id === "a-picket"));
  assert.equal(w.ships.flatMap(s => s.inventory).length, initial.ships.flatMap(s => s.inventory).length);
  assert.ok(entries.some(e => e.decision.orders?.separations && e.time > 0));
  await B.advance(initial, S, 2, runtime(strategy, true, S.clone(entries)));
  assert.equal(C.hash(initial), C.hash(w));
});
test("officer escalation applies attributed amendments and physically delayed messages, then replays exactly", async () => {
  const w = world(), [a, b] = w.ships, initialProgram = program();
  Object.assign(a, { x: 0, y: 0, layer: 1 });
  Object.assign(b, { x: 2 * S.RULES.lightSpeed, y: 0, layer: 1 });
  w.time = -3;
  F.transmit(w, S, b, "friendly", { id: b.id, epoch: -3 }, [a.id]);
  w.time = 0; F.advance(w, S);
  S.applyCommands(w, "a", { groups: [{ shipIds: [a.id], captain: initialProgram }] });
  const initial = S.clone(w), entries = [];
  const strategy = O.officers({
    decision: { id: "choice", version: "1", prepare, async choose({ questions }) {
      return { action: { choice: "wake-captain" } };
    } },
    conversation: { id: "conversation", version: "1", async run({ tools, readTools }) {
      const [brief] = await Promise.all([tools.situation.call({}), tools.open_program_editor.call({})]);
      assert.equal(brief.ships[0].id, a.id);
      await tools.inspect.call({ kind: "officers", id: a.id, facet: "standing" });
      await shipRevise(tools, { reviewSeconds: 15 }, readTools);
      await shipStage(tools, { systems: { sensor: { active: false } } });
      await tools.stage_actions.call({ changes: [{ action: "message", to: b.id, text: "I am retaining quiet transit." }] });
      await tools.submit_decision.call({ reason: "Acknowledge the new directive without changing trajectory." });
      return { metadata: { provider: "copilot-sdk", sessionId: "scoped-captain",
        runtime: { sdkVersion: "1.0.22", runtimeVersion: "1.0.98", nativeHash: "fixture-native" },
        contract: { systemMessageMode: "replace", exposedTools: ["ship-submit_decision"] } } };
    } },
  });
  await C.review(w, S, runtime(strategy, false, entries));
  assert.equal(entries.find(e => e.shipId === a.id).status, "decided");
  assert.equal(entries.find(e => e.shipId === a.id).providerMetadata.sessionId, "scoped-captain");
  assert.deepEqual(a.captain.fleetDirective.program, initialProgram);
  assert.equal(a.captain.pending.entry.thinking.rounds, 6);
  assert.equal(a.captain.pending.applyAt, 30);
  w.time = 30; await C.review(w, S, runtime(strategy, false, entries));
  assert.equal(a.captain.amendments[0].officer, "captain");
  assert.equal(a.captain.program.orders, initialProgram.orders);
  assert.equal(F.snapshot(b).messages.length, 0);
  await C.review(initial, S, runtime({ ...strategy, decide() { assert.fail("Replay cannot call providers."); } }, true, S.clone(entries)));
  initial.time = 30;
  await C.review(initial, S, runtime({ ...strategy, decide() { assert.fail("Replay cannot call providers."); } }, true, S.clone(entries)));
  w.time = initial.time = 32;
  F.advance(w, S); F.advance(initial, S);
  assert.equal(F.snapshot(b).messages[0].provenance.arrivedAt, 32);
  assert.equal(C.hash(initial), C.hash(w));
});
test("same-epoch captain splits cannot allocate the same child identity twice", async () => {
  const w = world(), [a, b] = w.ships;
  for (const ship of [a, b]) C.assign(ship, program());
  const r = runtime({ id: "collision", version: "1", async decide(p) {
    if (![a.id, b.id].includes(p.own.id)) return { kind: "continue" };
    return { kind: "propose", orders: { separations: [{ childId: "a-picket",
      moduleIds: [p.own.inventory.find(m => m.type === "sensor").id] }] } };
  } });
  await C.review(w, S, r);
  assert.equal(w.ships.filter(s => s.id === "a-picket").length, 1);
  assert.equal(r.entries.find(e => e.shipId === b.id).error.code, "CAPTAIN_INVALID_ORDERS");
});
test("first damage bypasses watch cooldown; further ordinary damage coalesces until the next review", async () => {
  const w = world(), a = w.ships[0], seen = [];
  C.assign(a, program());
  const r = runtime({ id: "events", version: "1", async decide(p) { if (p.own.id === a.id) seen.push(p.events); return { kind: "continue" }; } });
  await C.review(w, S, r);
  w.time = 1; a.inventory[0].hp -= 1; await C.review(w, S, r);
  w.time = 2; a.inventory[0].hp -= .1; await C.review(w, S, r);
  assert.equal(seen.length, 2); assert.ok(seen[1].includes("damage"));
  w.time = 61; await C.review(w, S, r);
  assert.equal(seen.length, 3); assert.ok(seen[2].includes("damage"));
});
test("ACP role/model confirmation is mandatory, not an optimistic process flag", async () => {
  await confirm(async (method, params) => {
    assert.equal(method, "session/set_config_option");
    return { configOptions: [{ id: params.configId, currentValue: params.value }] };
  }, "session", "agent", "cbeams-captain");
  await assert.rejects(confirm(async () => ({ configOptions: [] }), "session", "agent", "cbeams-captain"),
    { code: "CAPTAIN_CONFIGURATION" });
});
test("MCP bridge exposes only injected capabilities and closes access at review cancellation", async () => {
  const controller = new AbortController();
  const bridge = await serveTools({ observe: { description: "Private observation", inputSchema: { type: "object" },
    call: async () => ({ own: "a-1" }) } }, controller.signal, 1);
  try {
    const call = (method, params) => fetch(bridge.config.url, { method: "POST", headers: {
      "Content-Type": "application/json", ...bridge.config.headers }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }) });
    const list = await (await call("tools/list")).json();
    assert.deepEqual(list.result.tools.map(t => t.name), ["observe", "read_context_result"]);
    const result = await (await call("tools/call", { name: "observe" })).json();
    assert.equal(JSON.parse(result.result.content[0].text).own, "a-1");
    assert.equal((await (await call("tools/call", { name: "bash" })).json()).result.isError, true);
    assert.equal((await (await call("tools/call", { name: "observe" })).json()).result.isError, true);
    controller.abort();
    assert.equal((await call("tools/list")).status, 410);
  } finally { await bridge.close(); }
});
test("captain browsing cannot consume the final explicit submission call", async () => {
  const w = world(), a = w.ships[0];
  C.assign(a, program());
  const capability = O.toolsFor(packet(w), { tools: { validate: async () => {} } });
  const bridge = await serveTools(capability.tools, new AbortController().signal, 3);
  try {
    const list = await (await fetch(bridge.config.url, { method: "POST",
      headers: { "Content-Type": "application/json", ...bridge.config.headers },
      body: JSON.stringify({ jsonrpc: "2.0", id: 0, method: "tools/list" }) })).json();
    const names = list.result.tools.map(t => t.name);
    assert.ok(names.includes("situation") && names.includes("inspect") && names.includes("get_rules"));
    assert.ok(!names.includes("observe") && !names.includes("read_observation"));
    assert.equal(list.result.tools.find(t => t.name === "inspect").inputSchema.properties.path, undefined);
    const call = async (name, args = {}) => (await (await fetch(bridge.config.url, {
      method: "POST", headers: { "Content-Type": "application/json", ...bridge.config.headers },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } }),
    })).json()).result;
    const read = await call("situation");
    assert.equal(JSON.parse(read.content[1].text).remainingNonCompletionCalls, 1);
    const badPath = await call("inspect", { kind: "ship", id: "missing" });
    assert.equal(badPath.isError, true);
    assert.equal(JSON.parse(badPath.content[0].text).remainingNonCompletionCalls, 0);
    for (const result of await Promise.all([call("situation"), call("stage_actions", { changes: [{ action: "coast" }] })])) {
      assert.equal(result.isError, true);
      const detail = JSON.parse(result.content[0].text);
      assert.equal(detail.code, "CAPTAIN_TOOL_BUDGET");
      if (detail.remainingToolCalls !== undefined) assert.equal(detail.remainingToolCalls, 1);
      if (detail.completionTools !== undefined) assert.deepEqual(detail.completionTools, ["submit_decision"]);
    }
    assert.equal(bridge.calls.length, 2);
    assert.throws(() => capability.decision(), { code: "CAPTAIN_RESPONSE" }, "budget rejection must not auto-submit");
    const submitted = await call("submit_decision", { reason: "Retain the fleet mission; insufficient evidence for a change." });
    assert.equal(submitted.isError, undefined);
    assert.deepEqual(JSON.parse(submitted.content[1].text), { invocationComplete: true });
    assert.equal(capability.decision().kind, "continue");
    assert.equal(bridge.calls.length, 3);
    bridge.check();
    assert.equal((await call("submit_decision", { reason: "Duplicate" })).isError, true);
    assert.equal(bridge.calls.length, 3);
  } finally { await bridge.close(); }
});
test("completion reservation is provider-independent and cannot bypass validation or the total budget", async () => {
  let validated = 0;
  const bridge = await serveTools({ finish: { completion: true, description: "Finish explicitly",
    inputSchema: { type: "object" }, call: async () => {
      validated++;
      throw C.fail("CAPTAIN_INVALID_ORDERS", "Invalid proposed orders.");
    } } }, new AbortController().signal, 1);
  try {
    const call = async () => (await (await fetch(bridge.config.url, {
      method: "POST", headers: { "Content-Type": "application/json", ...bridge.config.headers },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "finish" } }),
    })).json()).result;
    assert.equal(JSON.parse((await call()).content[0].text).code, "CAPTAIN_INVALID_ORDERS");
    assert.throws(() => bridge.check(), { code: "CAPTAIN_TOOL_BUDGET" });
    assert.equal(JSON.parse((await call()).content[0].text).code, "CAPTAIN_TOOL_BUDGET");
    assert.equal(validated, 1);
  } finally { await bridge.close(); }
});
test("an unlimited bridge still observes wall deadlines and explicit work reservations", async () => {
  const tools = {
    inspect: { description: "Read.", call: async () => ({ own: true }) },
    finish: { description: "Finish.", completion: true, call: async () => ({ submitted: true }) },
  };
  const bridge = await serveTools(tools, undefined, null);
  const call = async name => (await (await fetch(bridge.config.url, {
    method: "POST", headers: { "Content-Type": "application/json", ...bridge.config.headers },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name } }),
  })).json()).result;
  try {
    bridge.setDeadline(Date.now() + 10000);
    assert.doesNotMatch(bridge.budgetText(), /Tool-call budget:/);
    const warning = JSON.parse((await call("inspect")).content[1].text);
    assert.match(warning.deadline, /Under 20 wall seconds/);
    assert.deepEqual(warning.completionTools, ["finish"]);
    assert.equal(warning.remainingToolCalls, undefined);
    assert.equal(warning.remainingNonCompletionCalls, undefined);
    let used = 0;
    await bridge.update(tools, undefined, { diagnostics: () => ({ limits: { toolCalls: 2 }, used: { toolCalls: used } }),
      async reserve() { used++; } });
    assert.match(bridge.budgetText(), /Tool-call budget: 2 calls.*last is reserved/);
    await call("inspect");
    assert.equal(JSON.parse((await call("inspect")).content[0].text).code, "CAPTAIN_TOOL_BUDGET");
    assert.equal((await call("finish")).isError, undefined);
    assert.equal(used, 2);
  } finally { await bridge.close(); }
});
