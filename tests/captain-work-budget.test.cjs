"use strict";
require("../dev-flags.cjs").setDevFlags({ experiment: true });
const test = require("node:test"), assert = require("node:assert/strict");
const S = require("../system-model.js"), C = require("../captain-model.js"), O = require("../officer-policy.cjs");
const { createWorkBudget } = require("../officer-work-budget.cjs");
const { shipStage } = require("./helpers/order-tool-input.cjs");
const counts = (choiceRequests = 0, conversations = 0, toolCalls = 0) => ({ choiceRequests, conversations, toolCalls });
function world({ aShips = 1, bShips = 1 } = {}) {
  const w = S.create(1573, 12, { rulesVersion: 21 });
  for (const side of ["a", "b"]) {
    const plan = S.initialPlan(side, w.entryBearings[side], w.arrival);
    plan.ships = plan.ships.slice(0, side === "a" ? aShips : bShips); plan.speed = 0;
    for (const ship of plan.ships) ship.modules = { drive: 2, sensor: 1, capture: 1 };
    S.deploy(w, side, plan);
  }
  return w;
}
function program() {
  return { ...C.standingOrders(), reviewSeconds: 300,
    authority: { flightModes: ["escape"], systems: [] },
    watch: { verbs: [], points: [], decisionSeconds: 300,
      escalations: [{ when: "orders", description: "Review this delivered directive." }] } };
}
function provider({ choose, converse } = {}) {
  return O.officers({
    decision: { id: "test-choice", version: "1", prepare: ({ states }) => states.next().value,
      async choose(input, context) { await choose?.(input, context); return { action: { choice: "wake-captain" } }; } },
    conversation: { id: "test-conversation", version: "1", async run(input, context) {
      if (converse) return converse(input, context);
      await context.work?.reserve("toolCalls");
      await shipStage(input.tools, { flight: { mode: "escape", heading: 0 } });
      await context.work?.reserve("toolCalls");
      await input.tools.submit_decision.call({ reason: "Execute the explicitly delegated response." });
    } },
  });
}
function budget(window, { quota = counts(2, 2, 4), reservedUrgent = counts(), residence = 1000,
  record = async () => {}, previous, now, onDiagnostic } = {}) {
  return createWorkBudget({ window, previous, record, ...(now ? { now } : {}), ...(onDiagnostic ? { onDiagnostic } : {}),
    profile: { version: 1, officerResidenceMs: residence, cancellationDrainMs: 0,
      sides: Object.fromEntries(["a", "b"].map(side => [side, { limits: quota, reservedUrgent }])) } });
}
const firstWindow = { id: "match/window/0", startTime: 0, endTime: 600 };
const perDecision = counts(1, 1, 2);
const runtime = options => Object.assign(C.createRuntime(options), { turn: 0 });

test("null/absent work configuration preserves all requested intelligence and exact old result/state schemas", async () => {
  const initial = world();
  for (const ship of initial.ships) C.assign(ship, program());
  const plain = S.clone(initial), unconfigured = S.clone(initial);
  let models = 0;
  const strategy = provider({ choose: () => { models++; } });
  const a = runtime({ strategy }), b = runtime({ strategy, workBudgetFor: () => null });
  await C.review(plain, S, a);
  await C.review(unconfigured, S, b);
  assert.equal(models, 4);
  assert.deepEqual(unconfigured, plain);
  assert.deepEqual(b.entries, a.entries);
  assert.ok(a.entries.every(entry => entry.work === undefined));
});

test("an explicit model profile cannot block the built-in deterministic core", async () => {
  const w = world(), work = budget(firstWindow, { quota: counts() });
  const r = runtime({ workBudgetFor: () => ({ budget: work, perDecision }) });
  await C.review(w, S, r);
  assert.ok(r.entries.every(entry => entry.status === "decided" && entry.work === undefined));
  assert.deepEqual(work.status().used, { a: counts(), b: counts() });
});

test("injected work admission sees every immutable epoch packet before parallel decisions and record-before-apply", async () => {
  const w = world();
  for (const ship of w.ships) C.assign(ship, program());
  let release, started = 0, admitted = false, recorded;
  const allStarted = new Promise(resolve => { release = resolve; });
  const base = provider({ choose: async () => {
    assert.equal(admitted, true);
    assert.ok(w.ships.every(ship => ship.flight.mode === "coast"));
    if (++started === 2) release();
    await allStarted;
  } });
  const packets = [];
  const strategy = { ...base, workDemand(packet) {
    assert.ok(Object.isFrozen(packet.own.inventory));
    packets.push(packet);
    return base.workDemand(packet);
  } };
  const work = budget(firstWindow, { record: async event => {
    if (event.type === "batch-admission") {
      assert.equal(packets.length, 2); admitted = true;
      assert.ok(w.ships.every(ship => ship.flight.mode === "coast"));
    }
  } });
  const r = runtime({ strategy, workBudgetFor: async epoch => {
    assert.deepEqual(epoch, { turn: 0, time: 0 });
    return { budget: work, perDecision };
  }, record: async entries => {
    assert.ok(w.ships.every(ship => ship.flight.mode === "coast"));
    recorded = S.clone(entries);
  } });
  await C.review(w, S, r);
  assert.equal(started, 2);
  assert.deepEqual(recorded.map(entry => entry.shipId), ["a-1", "b-1"]);
  assert.ok(w.ships.every(ship => ship.flight.mode === "coast" && ship.captain.pending.orders.flight.mode === "escape"));
  assert.ok(recorded.every(entry => entry.work.admitted));
  assert.deepEqual(work.status().used.a, perDecision);
  assert.deepEqual(work.status().used.b, perDecision);
});

test("zero configured model quotas preserve deterministic core responses, pending alerts and next-window eligibility; replay needs no budget factory", async () => {
  const w = world(), a = w.ships[0], b = w.ships[1];
  C.assign(a, program());
  C.assign(b, { ...C.standingOrders(), authority: { flightModes: ["escape"], systems: [] },
    responses: [{ id: "prepared", when: "orders", description: "An explicitly prepared core response.",
      orders: { flight: { mode: "escape", heading: 0 } } }] });
  const initial = S.clone(w), packets = [], base = provider();
  const strategy = { ...base, async decide(packet, context) {
    if (packet.standingOrders.watch) packets.push(packet);
    return base.decide(packet, context);
  } };
  const old = budget(firstWindow, { quota: counts() });
  const next = budget({ id: "match/window/1", startTime: 600, endTime: 1200 });
  const r = runtime({ strategy, workBudgetFor: ({ time }) => ({ budget: time < 600 ? old : next, perDecision }) });
  await C.review(w, S, r);
  assert.equal(a.flight.mode, "coast");
  assert.equal(b.flight.mode, "escape", "Ordinary core control is never subject to model quotas.");
  assert.equal(packets.length, 0);
  assert.equal(a.captain.lastDecision.error.code, "CAPTAIN_WORK_EXHAUSTED");
  assert.ok(a.captainReview.pendingEvents.includes("orders"));
  w.time = 1; a.inventory[0].hp -= .1; await C.review(w, S, r);
  const logSize = w.captainLog.length;
  assert.ok(a.captainReview.reactions.pending.damage);
  assert.equal(a.captainReview.nextOfficerAt, 0);
  w.time = 2; a.inventory[0].hp -= .1; await C.review(w, S, r);
  assert.equal(w.captainLog.length, logSize, "The same rejected alert coalesces instead of producing half-second refusal spam.");
  assert.ok(a.captainReview.reactions.pending.damage.detail.episodeHpLoss > .19);
  w.time = 600; await C.review(w, S, r);
  assert.equal(packets.length, 1);
  assert.ok(packets[0].events.includes("damage"));
  assert.ok(packets[0].events.includes("orders"));
  assert.equal(a.flight.mode, "coast");
  assert.equal(a.captain.pending.orders.flight.mode, "escape");
  assert.deepEqual(a.captainReview.reactions.pending, {});
  assert.equal(a.captainReview.workDeferred, undefined);
  assert.equal(S.observe(w, "b").events.some(e => e.shipId === a.id && e.type === "captain-attention"), false);
  const replay = runtime({ replay: true, entries: S.clone(r.entries),
    strategy: { ...strategy, decide() { assert.fail("Replay cannot invoke a provider."); } },
    workBudgetFor() { assert.fail("Replay cannot open, restore or charge a work budget."); } });
  await C.review(initial, S, replay);
  initial.time = 1; initial.ships[0].inventory[0].hp -= .1; await C.review(initial, S, replay);
  initial.time = 2; initial.ships[0].inventory[0].hp -= .1; await C.review(initial, S, replay);
  initial.time = 600; await C.review(initial, S, replay);
  S.observe(initial, "b");
  assert.deepEqual(S.clone(initial), S.clone(w));
});

test("reusing a host-restored window ledger never resets charges per review or pending restart", async () => {
  const w = world();
  C.assign(w.ships[0], program());
  const strategy = provider(), first = budget(firstWindow, { quota: perDecision });
  const r = runtime({ strategy, workBudgetFor: () => ({ budget: first, perDecision }) });
  await C.review(w, S, r);
  w.time = 10; await C.review(w, S, r);
  const used = first.status().used;
  const restored = budget(firstWindow, { quota: perDecision, previous: first.snapshot() });
  w.time = 300; w.ships[0].captainReview.pendingEvents = ["orders"];
  const resumed = runtime({ strategy, entries: r.entries, workBudgetFor: () => ({ budget: restored, perDecision }) });
  await C.review(w, S, resumed);
  assert.equal(w.ships[0].captain.lastDecision.error.code, "CAPTAIN_WORK_EXHAUSTED");
  assert.deepEqual(restored.status().used, used);
});

test("a pending restart consumes retained result prefixes without readmitting, recharging or querying models", async () => {
  const w = world();
  C.assign(w.ships[0], program());
  const accepted = S.clone(w), work = budget(firstWindow);
  let calls = 0;
  const strategy = provider({ choose: () => { calls++; } });
  const original = runtime({ strategy, workBudgetFor: () => ({ budget: work, perDecision }) });
  await C.review(w, S, original);
  const snapshot = work.snapshot(), restored = budget(firstWindow, { previous: snapshot });
  const resumed = runtime({ strategy, entries: S.clone(original.entries),
    workBudgetFor: () => ({ budget: restored, perDecision }),
    record: async () => assert.fail("Existing prefix results cannot be re-recorded.") });
  await C.review(accepted, S, resumed);
  assert.equal(calls, 1);
  assert.deepEqual(restored.snapshot(), snapshot);
  assert.deepEqual(S.clone(accepted), S.clone(w));
});

test("replay follows exact recorded results when the host starts a new window before the prior requested end", async () => {
  const w = world();
  C.assign(w.ships[0], program());
  const initial = S.clone(w), old = budget(firstWindow, { quota: counts() });
  const next = budget({ id: "match/interrupted-next-window", startTime: 60, endTime: 660 });
  const strategy = provider();
  const original = runtime({ strategy, workBudgetFor: ({ turn }) => ({ budget: turn === 0 ? old : next, perDecision }) });
  await C.review(w, S, original);
  w.time = 60; original.turn = 1; await C.review(w, S, original);
  assert.equal(w.ships[0].captain.pending.orders.flight.mode, "escape");
  const replay = runtime({ replay: true, entries: original.entries, strategy,
    workBudgetFor() { assert.fail("Recorded window identity never requires a live host budget."); } });
  await C.review(initial, S, replay);
  initial.time = 60; replay.turn = 1; await C.review(initial, S, replay);
  assert.deepEqual(S.clone(initial), S.clone(w));
});

test("failed durable decision recording cannot apply a budget-admitted order", async () => {
  const w = world();
  C.assign(w.ships[0], program());
  const work = budget(firstWindow);
  await assert.rejects(C.review(w, S, runtime({ strategy: provider(),
    workBudgetFor: () => ({ budget: work, perDecision }),
    record: async () => { throw new Error("synthetic result recording failure"); } })), /result recording failure/);
  assert.ok(w.ships.every(ship => ship.flight.mode === "coast"));
});

test("core reaction admissions use the protected urgent quota without enabling unrelated hulls", async () => {
  const w = world({ aShips: 2 }), own = w.ships.filter(ship => ship.side === "a");
  for (const ship of own) C.assign(ship, { ...program(), reviewSeconds: .5 });
  const work = budget(firstWindow, { quota: perDecision, reservedUrgent: perDecision });
  let calls = 0;
  const r = runtime({ strategy: provider({ choose: () => { calls++; } }),
    workBudgetFor: () => ({ budget: work, perDecision }) });
  await C.review(w, S, r);
  assert.equal(calls, 0);
  w.time = 1; own[1].inventory[0].hp -= 1;
  await C.review(w, S, r);
  assert.equal(calls, 1);
  assert.equal(own[0].flight.mode, "coast");
  assert.equal(own[1].captain.pending.orders.flight.mode, "escape");
  assert.equal(own[1].captain.lastDecision.urgent, true);
  assert.deepEqual(work.status().routineUsed.a, counts());
  assert.equal(w.ships.find(ship => ship.side === "b").captain.program.watch, undefined);
});

test("shared residence overrun discards otherwise successful staged orders and durably records fallback before apply", async () => {
  const w = world(), ship = w.ships[0];
  C.assign(ship, program());
  let clock = 0, receipt;
  const work = budget(firstWindow, { now: () => clock });
  const strategy = provider({ converse: async ({ tools }, context) => {
    await context.work.reserve("toolCalls");
    await shipStage(tools, { flight: { mode: "escape", heading: 0 } });
    await context.work.reserve("toolCalls");
    await tools.submit_decision.call({ reason: "A valid proposal arriving after the shared allowance." });
    clock = 1100;
  } });
  await C.review(w, S, runtime({ strategy, workBudgetFor: () => ({ budget: work, perDecision }),
    record: async entries => {
      assert.equal(ship.flight.mode, "coast");
      receipt = entries.find(entry => entry.shipId === ship.id);
      assert.equal(receipt.error.code, "CAPTAIN_WORK_TIMEOUT");
      assert.equal(receipt.error.work.overrunMs, 100);
    } }));
  assert.equal(ship.flight.mode, "coast");
  assert.equal(receipt.decision.kind, "continue");
  assert.equal(receipt.attemptedDecision.kind, "propose");
  assert.equal(receipt.inboxAcknowledged, false);
  assert.ok(ship.captainReview.pendingEvents.includes("orders"));
  assert.equal(work.status().officerResidenceMs, 1100);
});

test("runtime parent cancellation records retained orders while underlying provider drain remains quarantined", async () => {
  const w = world(), ship = w.ships[0], controller = new AbortController();
  C.assign(ship, program());
  let release, drained, receipt;
  const waiting = new Promise(resolve => { release = resolve; });
  const done = new Promise(resolve => { drained = resolve; });
  const work = budget(firstWindow, { onDiagnostic: value => {
    if (value.code === "CAPTAIN_WORK_LATE_DRAIN") drained();
  } });
  const strategy = provider({ converse: async ({ tools }, context) => {
    await context.work.reserve("toolCalls");
    await shipStage(tools, { flight: { mode: "escape", heading: 0 } });
    controller.abort();
    await waiting;
    await assert.rejects(tools.submit_decision.call({ reason: "Late results cannot submit." }), { code: "CAPTAIN_ABORTED" });
  } });
  await assert.rejects(C.review(w, S, runtime({ strategy, signal: controller.signal,
    workBudgetFor: () => ({ budget: work, perDecision }), record: async entries => {
      assert.equal(ship.flight.mode, "coast");
      receipt = entries.find(entry => entry.shipId === ship.id);
    } })), { code: "CAPTAIN_ABORTED" });
  assert.equal(receipt.error.code, "CAPTAIN_WORK_CANCELLED");
  assert.equal(receipt.error.work.draining, true);
  assert.equal("batchId" in receipt.error.work, false, "Shared operator batch identity is not receiver feedback.");
  assert.equal(work.status().active.status, "draining");
  assert.ok(ship.captainReview.pendingEvents.includes("orders"));
  release(); await done;
  assert.equal(ship.flight.mode, "coast");
  assert.equal(work.status().active, null);
});

test("receiver fallback receipts project only same-scope fields, not operator quota totals or batch admissions", async () => {
  const w = world({ aShips: 2 }), events = [], quota = perDecision;
  for (const ship of w.ships) C.assign(ship, program());
  const work = createWorkBudget({ window: firstWindow,
    profile: { version: 1, officerResidenceMs: 1000, cancellationDrainMs: 0, sides: {
      a: { limits: quota, reservedUrgent: counts() },
      b: { limits: counts(0, 997, 999), reservedUrgent: counts() },
    } },
    record: async (event, snapshot) => events.push({ event, snapshot }),
  });
  await C.review(w, S, runtime({ strategy: provider(), workBudgetFor: () => ({ budget: work, perDecision }) }));
  for (const ship of w.ships.filter(ship => ship.captain.lastDecision.status === "fallback")) {
    const entry = ship.captain.lastDecision;
    assert.equal(entry.error.code, "CAPTAIN_WORK_EXHAUSTED");
    assert.deepEqual(Object.keys(entry.error.work).sort(), ["dimension", "receiverId", "recovery", "requested", "windowId"]);
    assert.equal(entry.error.work.receiverId, ship.id);
    assert.deepEqual(entry.work.limits, perDecision);
    const receipt = JSON.stringify(entry), attention = JSON.stringify(w.events.find(event =>
      event.type === "captain-attention" && event.shipId === ship.id));
    for (const other of w.ships.filter(other => other.id !== ship.id)) {
      assert.equal(receipt.includes(other.id), false);
      assert.equal(attention.includes(other.id), false);
    }
    for (const key of ["batchId", "batchReserved", "reservedUrgent", "limit", "used", "sides", "profile", "admittedReceivers"])
      assert.equal(JSON.stringify(entry.error.work).includes(`"${key}":`), false);
  }
  const admission = events.find(({ event }) => event.type === "batch-admission");
  assert.equal(admission.event.admitted.length, 1);
  assert.equal(admission.event.rejections.length, 2);
  assert.equal(admission.event.rejections.find(r => r.receiverId === "a-2").batchReserved, 1);
  assert.equal(admission.snapshot.active.reservations[0].receiverId, "a-1");
});
