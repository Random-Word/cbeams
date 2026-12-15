"use strict";
const test = require("node:test"), assert = require("node:assert/strict");
const S = require("../system-model.js"), C = require("../captain-model.js"), P = require("../play-state.js");
const O = require("../officer-policy.cjs"), Commands = require("../play-commands.js");
const { serveTools } = require("../officer-acp.cjs");
function packet() {
  const w = S.create(1573, 25);
  for (const side of ["a", "b"]) S.deploy(w, side, S.initialPlan(side, w.entryBearings[side], w.arrival));
  const p = C.observation(w, S, w.ships[0]);
  return { ...p, actions: [], events: [], hpLoss: 0 };
}
test("ACP captain opens a closed watch editor inside the same decision", async () => {
  const p = packet();
  p.standingOrders = C.standingOrders();
  p.captainTask = { compile: true, planning: true };
  const { tools, readTools } = O.toolsFor(p, { tools: { validate: async () => {} } });
  const broker = await serveTools(tools, undefined, 5, undefined, undefined, readTools);
  try {
    const request = async (method, params) => (await (await fetch(broker.config.url, { method: "POST",
      headers: { ...broker.config.headers, "Content-Type": "application/json" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }) })).json()).result;
    const list = async () => (await request("tools/list")).tools.map(t => t.name);
    const call = (name, args) => request("tools/call", { name, arguments: args });
    const before = await list();
    assert.ok(before.includes("open_program_editor"));
    assert.ok(!before.includes("describe") && !before.includes("revise_watch") && !before.includes("stage_actions"));
    await call("open_program_editor", {});
    assert.deepEqual((await list()).filter(name => !before.includes(name)), ["revise_watch"]);
    const rejection = await call("revise_watch", { program: { reviewSecond: 15 } });
    assert.equal(rejection.isError, true);
    const details = JSON.parse(rejection.content[0].text);
    assert.equal(details.issues[0].path, "input.program.reviewSecond");
    assert.ok(details.issues[0].allowedFields.includes("reviewSeconds"));
    assert.deepEqual(details.correctiveCall, { tool: "revise_watch", arguments: { program: { reviewSeconds: 15 } } });
    assert.equal((await call("revise_watch", details.correctiveCall.arguments)).isError, undefined);
  } finally { await broker.close(); }
});
test("captain defaults inspect to own hull, rejects board and exposes only authorized actions", async () => {
  const p = packet();
  p.standingOrders = { ...p.standingOrders, authority: { flightModes: [], systems: ["shield"], amendOrders: false } };
  const { tools } = O.toolsFor(p, { tools: {} });
  assert.equal((await tools.inspect.call({ kind: "ship" })).data.id, p.own.id);
  const facets = (await tools.inspect.call({ kind: "rules", facet: "facets" })).data;
  for (const kind of ["board", "wakes", "squadron"]) {
    assert.ok(!tools.inspect.inputSchema.properties.kind.enum.includes(kind));
    assert.ok(!Object.hasOwn(facets, kind));
    await assert.rejects(tools.inspect.call({ kind }), error => error.correctiveCall.arguments.kind === "ship");
  }
  assert.ok(!tools.open_program_editor);
  await assert.rejects(tools.stage_actions.call({ changes: [{ action: "burn", heading: 0, power: .1, duration: 10 }] }),
    error => error.issues[0].allowedValues.includes("shield") && !error.issues[0].allowedValues.includes("burn"));
});
test("stale validated drafts never advertise valid/sealable state; idle hulls precede acquisition", () => {
  const p = packet(), o = { phase: "planning", side: "a", turn: 3, time: p.time, rules: p.public.rules,
    own: [{ ...p.own, alive: true }], bodies: p.bodies, contacts: [] };
  const v = P.commander(o), draft = { id: "old", valid: true,
    snapshotId: P.snapshot(P.commander({ ...o, turn: 1 })), input: { phase: "orders", turn: 1 } };
  const context = { draft, decisionEnded: true, acceptedTurn: 2 };
  const b = P.decisionTurnBrief(v, context);
  assert.equal(b.decisionBrief.commitment.valid, false);
  assert.equal(b.decisionBrief.commitment.stale, true);
  assert.equal(b.decisionBrief.commitment.next.tool, "orders");
  assert.equal(P.unsealedDecision(v, context), null, "an older draft is not the current decision, regardless of which draft was accepted");
  assert.ok([b.decisionBrief.mustSee, ...b.decisionBrief.exceptions].every(w => w?.code !== "DECISION_NOT_SEALED"));
  const current = P.decisionTurnBrief(v, { ...context, draft: { ...draft, snapshotId: P.snapshot(v), input: { ...draft.input, turn: 3 } } });
  assert.equal(current.decisionBrief.mustSee.code, "DECISION_NOT_SEALED");
  const idle = P.decisionTurnBrief(v);
  const codes = [idle.decisionBrief.mustSee, ...idle.decisionBrief.exceptions].filter(Boolean).map(w => w.code);
  if (codes.includes("ACQUISITION_BLOCKED")) assert.ok(codes.indexOf("OWN_HULLS_WITHOUT_TASK") < codes.indexOf("ACQUISITION_BLOCKED"));
  assert.ok(P.snapshot(v).length < 40);
  assert.notEqual(P.snapshot(v), P.snapshot(P.commander({ ...o, turn: 2 })));
});
test("payload warnings point to the exact receiver-local risk rather than the board", () => {
  const warning = P.incomingPayloadWarning([{ contactId: "local", receiverId: "own",
    exposed: [{ shipId: "own", tcaSeconds: 30, closestApproachKm: 5 }], evidence: { warhead: { state: "weak" } } }]);
  assert.deepEqual(warning.inspect, { tool: "inspect", kind: "contact", id: "local", shipId: "own", facet: "payload-risk" });
});
test("captain forecasts name actual stage/submit tools and preserve exact raw forecast access", () => {
  const raw = { start: 0, end: 60, paths: [], assumptions: "Complete retained assumptions.",
    validation: { scope: "shape-and-preview-horizon", sealingValidated: false,
      message: "Use validate before sealing." } };
  const access = { tool: "read_context_result", resultId: "retained-forecast" };
  const projection = P.receiverPreview(raw, access);
  assert.match(projection.validation.message, /stage_actions then submit_decision/);
  assert.doesNotMatch(JSON.stringify(projection), /inspect_preview|before sealing/);
  assert.equal(raw.validation.message, "Use validate before sealing.");
  assert.equal(raw.assumptions, "Complete retained assumptions.");
});
test("commander hull indexes expose kind-specific installed state and exact detail selectors", () => {
  const p = packet(), own = p.own;
  own.flight = { mode: "sequence", legs: [{ mode: "burn", duration: 10 }, { mode: "coast" }] };
  own.flightProgress = { index: 1, status: "active" };
  own.inventory[0].hp = 0;
  own.captain = { program: { ...C.standingOrders(), briefing: "Protect the delivered site.",
    authority: { flightModes: ["burn"], systems: ["shield"] } } };
  const view = P.commander({ phase: "planning", side: "a", turn: 1, time: p.time, rules: p.public.rules,
    own: [own], bodies: p.bodies, contacts: [] });
  const flight = P.inspect(view, { kind: "flight" }).data[0];
  assert.equal(flight.mode, "coast");
  assert.equal(flight.legIndex, 1);
  assert.equal(flight.legCount, 2);
  const modules = P.inspect(view, { kind: "modules" }).data[0];
  assert.equal(modules.byType[own.inventory[0].type].destroyed, 1);
  assert.deepEqual(modules.next, { kind: "modules", id: own.id, facet: "summary" });
  const orders = P.inspect(view, { kind: "orders" }, { command: { groups: [{ shipIds: [own.id] }] } }).data[0];
  assert.equal(orders.flight, "sequence");
  assert.equal(orders.drafted, true);
  const officers = P.inspect(view, { kind: "officers" }).data[0];
  assert.equal(officers.program.briefingPresent, true);
  assert.deepEqual(officers.program.authority.flightModes, ["burn"]);
});
test("default-wake prose follows effective authority and compilation includes verbatim source", async () => {
  for (const compile of [false, true]) {
    const p = packet(), text = "Keep the exact spacing.\n  Review only delivered danger.";
    p.standingOrders = { ...C.standingOrders(), orders: text, watch: {},
      authority: { flightModes: ["burn"], systems: ["sensor"], amendOrders: false } };
    p.fleetDirective = { program: p.standingOrders };
    p.captainTask = compile ? { compile: true, planning: true } : { defaultWake: [{ id: "own-alert" }] };
    let seen = false;
    const strategy = O.officers({ decision: { prepare: ({ states }) => states.next().value,
      choose: async () => assert.fail("This is a captain invocation.") },
      conversation: { id: "fixture", async run({ prompt, tools, readTools }) {
        seen = true;
        assert.doesNotMatch(prompt, /navigation is not delegated|do not evade/);
        const brief = JSON.parse(prompt.split("\n")[0]);
        assert.deepEqual(brief.authority.flightModes, ["burn"]);
        if (compile) {
          assert.equal(brief.compileInput.orders, text);
          assert.deepEqual(brief.example, { tool: "open_program_editor", arguments: {} });
          assert.ok(!tools.stage_actions);
          await tools[brief.example.tool].call(brief.example.arguments);
          await readTools().revise_watch.call({ program: {} });
        }
        await tools.submit_decision.call({ reason: "Retain the assigned task." });
      } } });
    await strategy.decide(p, { tools: { validate: async () => {} } });
    assert.ok(seen);
  }
});
test("Decision1 excludes operator metadata without altering the received source or evidence", () => {
  const p = packet();
  p.operatorResources = { rss: 123 };
  p.own.fireControl = { evaluationCoverage: "operator-only", pulsesEmitted: 2 };
  p.own.nextFire = -1000000000;
  const projected = O.watchState(p);
  assert.equal(projected.operatorResources, undefined);
  assert.deepEqual(projected.own.fireControl, { pulsesEmitted: 2 });
  assert.equal(projected.own.nextFire, null);
  assert.equal(p.own.nextFire, -1000000000);
  assert.deepEqual(projected.contacts, p.contacts);
});
test("oversized Decision1 choices retain every legal action through bounded explicit groups", async () => {
  const p = packet();
  p.standingOrders = require("../captain-orders.js").compile({ orders: "Use a quiet watch when justified.",
    authority: { flightModes: ["orbit"], systems: ["sensor"] },
    options: Array.from({ length: 16 }, (_, i) => ({ id: `quiet-${i}`, label: `Quiet ${i}`,
      chooseWhen: "Quiet is justified", action: { verb: "sensor", mode: "off" } })) }, p.own);
  p.standingOrders.watch.verbs = ["orbit"];
  p.own.layer = 0;
  delete p.captainTask;
  p.fleetDirective = { program: p.standingOrders };
  const offered = O.catalogue(p);
  assert.ok(offered.length > 16);
  let requests = 0;
  const strategy = O.officers({ decision: { id: "bounded-fixture",
    prepare({ states, questions }) {
      if (Object.keys(questions.action.options).length > 18) throw C.fail("CAPTAIN_INPUT_LIMIT", "Fixture request limit.");
      return states.next().value;
    },
    async choose({ state, questions }) {
      requests++;
      const options = questions.action.options;
      if (options["group:0"]) {
        assert.equal(state.actionCatalogue.total, offered.length);
        const labels = Object.values(options).join("\n");
        for (const action of offered) assert.ok(labels.includes(action.verb === "option" ?
          action.target : `@${action.verb}:${action.target}`));
        return { action: { choice: "group:0" } };
      }
      assert.ok(options["quiet-15"]);
      return { action: { choice: "quiet-15" } };
    } } });
  const result = await strategy.decide(p, {});
  assert.equal(requests, 2);
  assert.match(result.reason, /Option quiet-15:/);
  assert.deepEqual(result.orders, offered.find(action => action.target === "quiet-15").decision.orders);
});
