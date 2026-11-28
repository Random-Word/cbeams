"use strict";
require("../dev-flags.cjs").setDevFlags({ experiment: true });
const test = require("node:test"), assert = require("node:assert/strict");
const { createWorkBudget, recoverInterruptedBudget } = require("../officer-work-budget.cjs");

const counts = (choiceRequests = 0, conversations = 0, toolCalls = 0) => ({ choiceRequests, conversations, toolCalls });
function fixture(options = {}) {
  const events = [], diagnostics = [];
  const profile = { version: 1, officerResidenceMs: 1000, cancellationDrainMs: 0,
    sides: Object.fromEntries(["a", "b"].map(side =>
      [side, { limits: counts(3, 3, 6), reservedUrgent: counts(1, 1, 2) }])) };
  const window = { id: "match/execution/7", startTime: 4200, endTime: 4800 };
  const budget = createWorkBudget({ profile, window,
    record: async (event, snapshot) => { events.push({ event, snapshot }); },
    onDiagnostic: value => diagnostics.push(value), ...options });
  return { budget, profile, window, events, diagnostics };
}
function receiver(receiverId, { side = "a", urgent = false, pendingSince = 4200, limits = counts(1, 1, 2) } = {}) {
  return { receiverId, side, urgent, pendingSince, limits };
}
const admit = (budget, receivers, time = 4200) => budget.admitBatch(receivers, { time });

test("work budgets have no implicit activation, profile, numeric limits or window identity", () => {
  assert.throws(() => createWorkBudget(), { code: "CAPTAIN_CONFIGURATION" });
  const f = fixture();
  assert.equal(f.events.length, 0);
  assert.deepEqual(f.budget.status().providerInternalUsage, { modelRounds: null, inputTokens: null, outputTokens: null });
  assert.throws(() => createWorkBudget({ profile: f.profile, window: { ...f.window, endTime: 4801 }, record() {} }),
    { code: "CAPTAIN_CONFIGURATION" });
});

test("fair batch reservations are deterministic, receiver scoped and protect each side's urgent quota", async () => {
  const f = fixture();
  const first = await admit(f.budget, [receiver("a-3"), receiver("a-1"), receiver("b-1", { side: "b" }), receiver("a-2")]);
  assert.deepEqual([...first.leases.keys()], ["a-1", "a-2", "b-1"]);
  assert.deepEqual(first.rejections.map(r => r.receiverId), ["a-3"]);
  assert.equal(first.rejections[0].dimension, "choiceRequests");
  assert.ok(!JSON.stringify(first.rejections[0]).includes("b-1"));
  await first.run(async leases => {
    for (const lease of leases.values()) await lease.reserve("choiceRequests");
  });
  const next = await admit(f.budget, [receiver("a-1"), receiver("a-2"), receiver("a-3")], 4201);
  assert.equal(next.leases.size, 0);
  assert.equal(next.rejections.length, 3);
  await next.run(async () => {});
  const urgent = await admit(f.budget, [receiver("a-3", { urgent: true })], 4202);
  assert.equal(urgent.leases.size, 1);
  await urgent.run(async leases => { await leases.get("a-3").reserve("choiceRequests"); });
  assert.equal(f.budget.status().used.a.choiceRequests, 3);
  assert.equal(f.budget.status().routineUsed.a.choiceRequests, 2);
});

test("an unserved receiver wins the next available reservation independent of caller order", async () => {
  const f = fixture();
  const first = await admit(f.budget, [receiver("a-1"), receiver("a-2"), receiver("a-3")]);
  await first.run(async () => {});
  const next = await admit(f.budget, [receiver("a-2"), receiver("a-1"), receiver("a-3")], 4201);
  assert.deepEqual([...next.leases.keys()], ["a-3", "a-1"]);
  await next.run(async () => {});
});

test("new windows carry durable receiver fairness without carrying spent per-window quotas", async () => {
  const first = fixture();
  const batch = await admit(first.budget, [receiver("a-1"), receiver("a-2"), receiver("a-3")]);
  await batch.run(async leases => {
    for (const lease of leases.values()) await lease.reserve("choiceRequests");
  });
  const second = fixture({ window: { id: "match/execution/8", startTime: 4800, endTime: 5400 },
    previousWindow: first.budget.snapshot() });
  const next = await admit(second.budget, [receiver("a-1"), receiver("a-2"), receiver("a-3")], 4800);
  assert.deepEqual([...next.leases.keys()], ["a-3", "a-1"]);
  assert.equal(second.budget.status().used.a.choiceRequests, 0);
  assert.equal(first.budget.status().used.a.choiceRequests, 2);
  await next.run(async () => {});
  assert.throws(() => fixture({ previousWindow: first.budget.snapshot() }), { code: "CAPTAIN_CONFIGURATION" });
});

test("admissions persist before dispatch, resource charges persist before provider work, and inputs are unchanged", async () => {
  let release, recorded;
  const waiting = new Promise(resolve => { release = resolve; });
  const f = fixture({ record: async event => { recorded = event; if (event.type === "work-admission") await waiting; } });
  const requests = [receiver("a-1")], original = JSON.parse(JSON.stringify(requests));
  const batch = await admit(f.budget, requests);
  assert.equal(recorded.type, "batch-admission");
  let dispatched = false, reserveStarted;
  const started = new Promise(resolve => { reserveStarted = resolve; });
  const running = batch.run(async leases => {
    const pending = leases.get("a-1").reserve("conversations");
    reserveStarted(); await pending; dispatched = true;
  });
  await started;
  assert.equal(dispatched, false);
  release(); await running;
  assert.equal(dispatched, true);
  assert.deepEqual(requests, original);
  assert.equal(f.budget.status().used.a.conversations, 1);
});

test("parallel receivers share one deadline and overlapping work is not summed; physics gaps consume nothing", async () => {
  let clock = 0;
  const f = fixture({ now: () => clock });
  const batch = await admit(f.budget, [receiver("a-1"), receiver("b-1", { side: "b" })]);
  await batch.run(async (leases, context) => {
    assert.equal(context.deadline, 1000);
    assert.equal(leases.get("a-1").deadline, leases.get("b-1").deadline);
    let release;
    const bothStarted = new Promise(resolve => { release = resolve; });
    let started = 0;
    await Promise.all([...leases.values()].map(async lease => {
      await lease.reserve("choiceRequests");
      if (++started === 2) release();
      await bothStarted;
    }));
    clock = 200;
  });
  assert.equal(f.budget.status().officerResidenceMs, 200);
  clock += 100000;
  const later = await admit(f.budget, [receiver("a-1")], 4500);
  await later.run(async (_leases, context) => {
    assert.equal(context.deadline - clock, 800);
    clock += 50;
  });
  assert.equal(f.budget.status().officerResidenceMs, 250);
});

test("per-receiver reservations cannot be exceeded or borrowed, even concurrently", async () => {
  const f = fixture(), batch = await admit(f.budget, [receiver("a-1", { limits: counts(1) })]);
  await batch.run(async leases => {
    const lease = leases.get("a-1");
    const calls = await Promise.allSettled([lease.reserve("choiceRequests"), lease.reserve("choiceRequests")]);
    assert.equal(calls.filter(c => c.status === "fulfilled").length, 1);
    assert.equal(calls.find(c => c.status === "rejected").reason.code, "CAPTAIN_WORK_EXHAUSTED");
    await assert.rejects(lease.reserve("conversations"), { code: "CAPTAIN_WORK_EXHAUSTED" });
  });
  assert.equal(f.budget.status().used.a.choiceRequests, 1);
  assert.equal(f.budget.status().used.a.conversations, 0);
});

test("parent cancellation retains conservative charges, quarantines undrained work and records late overrun", async () => {
  const controller = new AbortController();
  let clock = 0, release, lateDone;
  const waiting = new Promise(resolve => { release = resolve; });
  const done = new Promise(resolve => { lateDone = resolve; });
  const f = fixture({ signal: controller.signal, now: () => clock,
    onDiagnostic: value => { if (value.code === "CAPTAIN_WORK_LATE_DRAIN") lateDone(value); } });
  const batch = await admit(f.budget, [receiver("a-1")]);
  await assert.rejects(batch.run(async leases => {
    await leases.get("a-1").reserve("conversations");
    clock = 100; controller.abort(); await waiting;
  }), { code: "CAPTAIN_WORK_CANCELLED" });
  assert.equal(f.budget.status().active.status, "draining");
  await assert.rejects(admit(f.budget, [receiver("a-2")]), { code: "CAPTAIN_WORK_DRAINING" });
  clock = 1200; release();
  const late = await done;
  assert.equal(late.overrunMs, 200);
  assert.equal(f.budget.status().active, null);
  assert.equal(f.budget.status().officerResidenceMs, 1200);
  assert.equal(f.budget.status().used.a.conversations, 1);
  assert.equal(f.events.at(-1).event.type, "batch-drained");
});

test("a non-preemptible overrun is reported as timeout, not a successful result or hard realtime guarantee", async () => {
  let clock = 0;
  const f = fixture({ now: () => clock }), batch = await admit(f.budget, [receiver("a-1")]);
  await assert.rejects(batch.run(async () => { clock = 1100; return "late model result"; }),
    error => error.code === "CAPTAIN_WORK_TIMEOUT" && error.diagnostic.overrunMs === 100);
  assert.equal(f.budget.status().officerResidenceMs, 1100);
  const next = await admit(f.budget, [receiver("a-2")], 4201);
  assert.equal(next.rejections[0].dimension, "officerResidenceMs");
  await next.run(async () => {});
});

test("durable identity and quotas survive restart without replacing existing captain result records", async () => {
  const first = fixture(), batch = await admit(first.budget, [receiver("a-1")]);
  await batch.run(async leases => { await leases.get("a-1").reserve("choiceRequests"); });
  const snapshot = first.budget.snapshot();
  const resumed = fixture({ previous: snapshot });
  assert.equal(resumed.budget.status().used.a.choiceRequests, 1);
  assert.throws(() => fixture({ previous: { ...snapshot, window: { ...snapshot.window, id: "other" } } }),
    { code: "CAPTAIN_CONFIGURATION" });
  const active = await admit(resumed.budget, [receiver("a-2")], 4201);
  assert.throws(() => fixture({ previous: resumed.budget.snapshot() }), { code: "CAPTAIN_WORK_RECOVERY" });
  await active.run(async () => {});
  assert.equal(snapshot.schemaVersion, 1);
  assert.equal(snapshot.captainDecisions, undefined);
});

test("failed durable recording never dispatches work or silently refunds an uncertain charge", async () => {
  const f = fixture({ record: async event => {
    if (event.type === "work-admission") throw new Error("synthetic durable write failure");
  } });
  const batch = await admit(f.budget, [receiver("a-1")]);
  let dispatched = false;
  await assert.rejects(batch.run(async leases => {
    await leases.get("a-1").reserve("conversations"); dispatched = true;
  }), { code: "CAPTAIN_WORK_STORAGE" });
  assert.equal(dispatched, false);
  assert.equal(f.budget.status().used.a.conversations, 1);
  assert.equal(f.budget.status().storageError, "CAPTAIN_WORK_STORAGE");
  await assert.rejects(admit(f.budget, [receiver("a-2")]), { code: "CAPTAIN_WORK_STORAGE" });
});

test("optional officer leases reserve actual choice/conversation boundaries without imposing internal round limits", async () => {
  const S = require("../system-model.js"), C = require("../captain-model.js"), O = require("../officer-policy.cjs");
  const w = S.create(1573, 12);
  for (const side of ["a", "b"]) S.deploy(w, side, S.initialPlan(side, w.entryBearings[side], w.arrival));
  const ship = w.ships[0];
  const standingOrders = { ...C.standingOrders(),
    watch: { verbs: [], points: [], decisionSeconds: 300,
      escalations: [{ when: "orders", description: "Review delivered orders." }] } };
  const p = C.immutable({ ...C.observation(w, S, ship), standingOrders, actions: [], events: ["orders"], hpLoss: 0 });
  let choices = 0, conversations = 0;
  const strategy = O.officers({
    decision: { id: "synthetic", version: "1", prepare: ({ states }) => states.next().value,
      choose: async () => { choices++; return { action: { choice: "wake-captain" } }; } },
    conversation: { id: "synthetic", version: "1", async run({ tools }) {
      conversations++; await tools.submit_decision.call({ reason: "Retain delivered orders." });
    } },
  });
  const result = await strategy.decide(p, { tools: {} });
  assert.equal(result.kind, "continue");
  assert.equal(choices, 1); assert.equal(conversations, 1);
  const f = fixture(), batch = await admit(f.budget, [receiver(ship.id, { limits: counts(1) })]);
  await batch.run(async leases => {
    await assert.rejects(strategy.decide(p, { tools: {}, work: leases.get(ship.id) }), { code: "CAPTAIN_WORK_EXHAUSTED" });
  });
  assert.equal(choices, 2);
  assert.equal(conversations, 1, "A rejected conversation admission must never dispatch its provider.");
  assert.deepEqual(f.budget.status().used.a, counts(1));
});

test("MCP honors an optional aggregate tool reservation and still protects its final explicit completion", async () => {
  const { serveTools } = require("../officer-acp.cjs");
  const f = fixture(), batch = await admit(f.budget, [receiver("a-1", { limits: counts(0, 0, 2) })]);
  let completions = 0, reads = 0;
  await batch.run(async leases => {
    const lease = leases.get("a-1");
    const bridge = await serveTools({
      inspect: { description: "Receiver inspection", inputSchema: { type: "object" }, call: async () => { reads++; return {}; } },
      finish: { completion: true, description: "Complete explicitly", inputSchema: { type: "object" },
        call: async () => { completions++; return { submitted: true }; } },
    }, lease.signal, 16, undefined, lease);
    const call = async name => {
      const response = await (await fetch(bridge.config.url, { method: "POST",
        headers: { ...bridge.config.headers, "Content-Type": "application/json" },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: {} } }) })).json();
      return response.result;
    };
    try {
      const first = await call("inspect");
      assert.equal(JSON.parse(first.content[1].text).remainingToolCalls, 1);
      const rejected = await call("inspect"), error = JSON.parse(rejected.content[0].text);
      assert.equal(rejected.isError, true);
      assert.equal(error.code, "CAPTAIN_TOOL_BUDGET");
      assert.equal(error.remainingToolCalls, undefined, "Unchanged budget fields use the previous footer.");
      assert.equal(JSON.parse(first.content[1].text).workBudget.used.toolCalls, 1);
      await call("finish");
      const exhausted = JSON.parse((await call("inspect")).content[0].text);
      assert.equal(exhausted.code, "CAPTAIN_WORK_EXHAUSTED");
      assert.match(exhausted.recovery, /Retain standing orders/);
    } finally { await bridge.close(); }
  });
  assert.equal(reads, 1); assert.equal(completions, 1);
  assert.equal(f.budget.status().used.a.toolCalls, 2);
});

test("interrupted-owner recovery preserves charged work, conservatively reserves uncertainty, and never invents measured usage", async () => {
  const f = fixture();
  await admit(f.budget, [receiver("a-1")]);
  const previous = f.budget.snapshot(), recorded = [];
  await assert.rejects(recoverInterruptedBudget({ profile: f.profile, window: f.window, previous, record: async () => {} }),
    { code: "CAPTAIN_CONFIGURATION" });
  const recovered = await recoverInterruptedBudget({ profile: f.profile, window: f.window, previous,
    previousOwnerStopped: true, record: async (event, snapshot) => { recorded.push({ event, snapshot }); } });
  const resumed = fixture({ previous: recovered });
  assert.equal(resumed.budget.status().officerResidenceMs, 0, "Unknown elapsed time is not actual elapsed time.");
  assert.equal(resumed.budget.status().unmeasuredResidenceReservationMs, 1000);
  assert.equal(resumed.budget.status().remainingOfficerResidenceMs, 0);
  assert.deepEqual(resumed.budget.status().used.a, counts(1, 1, 2));
  assert.equal(recorded[0].event.type, "batch-recovered");
  assert.equal(recorded[0].event.actualProviderUsage, null);
  assert.equal(recorded[0].snapshot.active, null);
  assert.notEqual(previous.active, null, "Recovery does not mutate the original durable event.");
  const rejected = await admit(resumed.budget, [receiver("a-2")]);
  assert.equal(rejected.rejections[0].dimension, "officerResidenceMs");
  await rejected.run(async () => assert.fail("Recovery never silently redispatches provider work."));
});

test("receiver MCP success/error budgets expose only its lease, never operator membership, other admissions or opposite quotas", async () => {
  const { serveTools } = require("../officer-acp.cjs");
  const profile = { version: 1, officerResidenceMs: 1000, cancellationDrainMs: 0, sides: {
    a: { limits: counts(17, 23, 31), reservedUrgent: counts(2, 3, 5) },
    b: { limits: counts(991, 997, 999), reservedUrgent: counts(11, 13, 19) },
  } };
  const f = fixture({ profile }), otherOwn = "OTHER-OWN-RECEIVER-PRIVATE", opposing = "OPPOSITE-RECEIVER-PRIVATE";
  const batch = await admit(f.budget, [receiver("own-receiver"), receiver(otherOwn),
    receiver(opposing, { side: "b" })]);
  const operatorBatchId = f.budget.snapshot().active.id;
  const assertPrivate = value => {
    const json = JSON.stringify(value);
    for (const secret of [otherOwn, opposing, operatorBatchId]) assert.equal(json.includes(secret), false);
    for (const key of ["sides", "profile", "batchId", "reservations", "admitted", "rejections",
      "routineUsed", "reservedUrgent", "batchReserved", "grants", "lastGranted"])
      assert.equal(json.includes(`"${key}":`), false, `Receiver reply exposed operator field ${key}.`);
  };
  await batch.run(async leases => {
    const own = leases.get("own-receiver");
    for (const key of ["snapshot", "status", "admitBatch", "leases", "rejections", "profile"])
      assert.equal(key in own, false);
    await Promise.all([own.reserve("choiceRequests"), leases.get(otherOwn).reserve("choiceRequests"),
      leases.get(opposing).reserve("conversations")]);
    const diagnostics = own.diagnostics();
    assertPrivate(diagnostics);
    assert.deepEqual(diagnostics.limits, counts(1, 1, 2));
    assert.deepEqual(diagnostics.used, counts(1));
    assert.equal(f.budget.status().used.a.choiceRequests, 2, "Operator totals include other receivers but the lease must not.");
    assert.equal(f.budget.status().used.b.conversations, 1);
    const bridge = await serveTools({
      inspect: { description: "Own inspection", inputSchema: { type: "object" }, call: async () => ({ own: "own-receiver" }) },
      finish: { completion: true, description: "Explicit completion", inputSchema: { type: "object" }, call: async () => ({ done: true }) },
    }, own.signal, 16, undefined, own);
    const call = async name => {
      const response = await (await fetch(bridge.config.url, { method: "POST",
        headers: { ...bridge.config.headers, "Content-Type": "application/json" },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: {} } }) })).json();
      assertPrivate(response);
      for (const content of response.result.content) if (content.type === "text") assertPrivate(JSON.parse(content.text));
      return response.result;
    };
    try {
      const success = await call("inspect");
      assert.deepEqual(JSON.parse(success.content[1].text).workBudget.used, counts(1, 0, 1));
      const reserved = await call("inspect");
      assert.equal(reserved.isError, true);
      assert.equal(JSON.parse(reserved.content[0].text).workBudget, undefined);
      assert.deepEqual(JSON.parse(success.content[1].text).workBudget.limits, counts(1, 1, 2));
      await call("finish");
      const exhausted = await call("inspect");
      assert.equal(JSON.parse(exhausted.content[0].text).code, "CAPTAIN_WORK_EXHAUSTED");
    } finally { await bridge.close(); }
  });
  const operator = JSON.stringify(f.events);
  assert.ok(operator.includes(otherOwn));
  assert.ok(operator.includes(opposing));
  assert.deepEqual(f.budget.status().used.a, counts(2, 0, 2));
});
