"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { randomUUID } = require("node:crypto");
const fs = require("node:fs/promises");
const path = require("node:path");
const { setImmediate: tick, setTimeout: delay } = require("node:timers/promises");
const { createWatchReviewer } = require("../captain-watch-review.cjs");
const { createGameServer } = require("../game-server.cjs");
const Officers = require("../officer-policy.cjs");
const C = require("../captain-model.js");
const S = require("../system-model.js");
const Play = require("../play-state.js");
const Tools = require("../order-tool-registry.cjs");

const strategyFor = decide => ({ id: "review-stub", version: "1", capabilities: { conversation: true }, decide });
const pose = { x: 0, y: 0, vx: 0, vy: 0, layer: 0 };
const hull = (id, patch) => ({ id, alive: true, editable: true, inventory: [], ...pose,
  captain: { program: C.standingOrders() }, flight: { mode: "coast" }, ...patch });
const input = (own, turnReport, fields) => ({ matchId: "review-fixture", side: "a",
  observation: { phase: "planning", turn: 1, time: 600, boundaryRevision: 3, own, turnReport, ...fields } });
const proposal = (packet, patch) => ({ kind: "propose", reason: "Wake less often while keeping the assigned route.",
  orders: { captain: { ...packet.standingOrders, reviewSeconds: 35, ...patch } } });
const snapshot = (review, scope) => review.snapshot({ ...scope, boundaryRevision: scope.observation.boundaryRevision });
async function until(read, timeout = 10000) {
  const end = Date.now() + timeout;
  for (;;) {
    const value = await read();
    if (value) return value;
    if (Date.now() > end) assert.fail("Timed out waiting for watch-review fixture");
    await delay(10);
  }
}

test("post-watch admission is synchronous, receiver-only and deduplicated; only noteworthy editable hulls reach Luna", async t => {
  const calls = [];
  const strategy = strategyFor((packet, { signal }) => {
    calls.push({ packet, signal });
    return { kind: "continue", reason: "Watch served the assigned mission." };
  });
  const scope = input([hull("quiet"), hull("damaged"), hull("intervened"), hull("failed", { flightProgress: { status: "failed" } }),
    hull("hold", { captain: { program: { ...C.standingOrders(), mode: "hold" } } }),
    hull("local", { officerRouting: { mode: "deterministic-only" } }), hull("pattern", { patternSlot: { id: "p" } }),
    hull("locked", { editable: false })], {
    hardwareLoss: [{ shipIdAtStart: "damaged", hpLost: 2, after: 0 }, { shipIdAtStart: "hold", hpLost: 1, after: 1 }],
    captainActivity: Object.fromEntries(["intervened", "local", "pattern", "locked"].map(id =>
      [id, { entries: [{ id: `${id}-only`, trigger: { event: "damage" } }] }])),
  }, { contacts: [{ ownerId: "damaged", id: "own-return" }, { ownerId: "quiet", id: "other-hull-only" }],
    hiddenTruth: "opponent-secret" });
  const reviewer = createWatchReviewer({ strategy, enabled: true });
  t.after(() => reviewer.close());
  assert.equal(reviewer.schedule(scope), undefined);
  assert.equal(calls.length, 0);
  reviewer.schedule(scope);
  assert.deepEqual(Object.keys(snapshot(reviewer, scope)), ["damaged", "intervened", "failed"]);
  await until(() => Object.values(snapshot(reviewer, scope)).every(row => row.status === "keep"));
  reviewer.schedule(scope);
  await tick();
  assert.deepEqual(calls.map(({ packet }) => packet.own.id), ["damaged", "intervened", "failed"]);
  const { packet } = calls[0];
  assert.deepEqual(packet.contacts.map(row => row.id), ["own-return"]);
  assert.equal(packet.captainTask.watchReview, true);
  assert.equal(packet.captainTask.lastWindow.damage.modulesLost, 1);
  assert.equal(packet.captainTask.lastWindow.damage.hpLost, 2);
  assert.doesNotMatch(JSON.stringify(packet), /other-hull-only|opponent-secret|intervened-only/);
  assert.equal(snapshot(reviewer, scope).damaged.note, "Watch served the assigned mission.");
  assert.equal(Object.isFrozen(snapshot(reviewer, scope)), true);
});

test("authority expansion or omission never becomes a watch-review proposal", async t => {
  const ship = hull("ship"), scope = input([ship], { ships: { ship: { counts: { "combat-shield": 1 } } } });
  const reviewer = createWatchReviewer({ enabled: true, strategy: strategyFor(packet => proposal(packet, {
    authority: { ...packet.standingOrders.authority, flightModes: ["burn"], separate: true },
  })) });
  t.after(() => reviewer.close());
  reviewer.schedule(scope);
  await until(() => snapshot(reviewer, scope).ship?.status === "failed");
  assert.equal(reviewer.decide({ ...scope, boundaryRevision: 3, shipId: ship.id, decision: "applied" }), null);
  const next = { ...scope, observation: { ...scope.observation, boundaryRevision: 4 } };
  reviewer.schedule({ ...next, matchStrategy: strategyFor(packet => proposal(packet, { authority: undefined })) });
  await until(() => snapshot(reviewer, next).ship?.status === "failed");
  assert.deepEqual(ship.captain.program.authority, { flightModes: [], systems: [] });
  assert.deepEqual(Object.keys(snapshot(reviewer, scope)), []);
});

test("post-watch review exposes the advanced editor directly and can keep standing orders without staging", async t => {
  let choiceCalls = 0, conversationCalls = 0;
  const strategy = Officers.officers({ decision: { id: "stub", version: "1", prepare: () => ({}), choose: async () => { choiceCalls++; } },
    conversation: { id: "stub", version: "1", async run({ tools, prompt }, context) {
      conversationCalls++;
      assert.equal(context.watchReview, true);
      assert.match(prompt, /completed window/);
      assert.match(prompt, /"shieldHits":1/);
      assert.equal(tools.stage_actions, undefined);
      assert.ok(tools.revise_watch);
      if (conversationCalls === 2) await tools.revise_watch.call({ program: { reviewSeconds: 35 } });
      await tools.submit_decision.call({ reason: conversationCalls === 1 ? "No change." : "Reduce routine review cadence." });
      return {};
    } } });
  const scope = input([hull("ship")], { ships: { ship: { counts: { "combat-shield": 1 } } } });
  const reviewer = createWatchReviewer({ strategy, enabled: true });
  t.after(() => reviewer.close());
  reviewer.schedule(scope);
  await until(() => snapshot(reviewer, scope).ship?.status === "keep");
  const ship = hull("ship");
  const authored = C.executableProgram({ ...ship.captain.program, orders: "Retain the assigned route and listen." });
  ship.captain.program = { ...authored, compiled: { id: "a".repeat(64), policyHash: C.policyHash(authored) } };
  const next = { ...scope, observation: { ...scope.observation, own: [ship], boundaryRevision: 4 } };
  reviewer.schedule(next);
  const result = await until(() => {
    const row = snapshot(reviewer, next).ship;
    return row && row.status !== "reviewing" && row;
  });
  assert.equal(result.status, "proposal");
  assert.equal(result.program.reviewSeconds, 35);
  assert.notEqual(result.program.compiled.id, ship.captain.program.compiled.id);
  require("../captain-planning.cjs").assertReady({ groups: [{ shipIds: [ship.id], captain: result.program }] }, strategy.capabilities);
  assert.equal(choiceCalls, 0);
});

test("timeout and boundary replacement abort active reviews; late provider results cannot publish", async t => {
  let release, signal;
  const reviewer = createWatchReviewer({ enabled: true, timeoutMs: 20, maxConcurrent: 1, strategy: strategyFor((packet, context) => {
    signal = context.signal;
    return new Promise(resolve => { release = () => resolve(proposal(packet)); });
  }) });
  t.after(() => { reviewer.close(); release?.(); });
  const scope = input([hull("ship")], { ships: { ship: { counts: { "combat-light-received": 1 } } } });
  reviewer.schedule(scope);
  await until(() => snapshot(reviewer, scope).ship?.status === "failed");
  assert.equal(signal.aborted, true);
  reviewer.cancel({ matchId: scope.matchId, side: scope.side });
  release();
  await tick();
  assert.deepEqual(Object.keys(snapshot(reviewer, scope)), []);
});

test("the private HTTP proposal is inspectable, marks decisions, and seal never waits for a hung review", async t => {
  const logDir = path.resolve(".test-work", "watch-review-" + randomUUID());
  let release, blockedSignal;
  const strategy = { ...strategyFor((packet, context) => {
    if (!packet.captainTask?.watchReview) return { kind: "continue" };
    if (packet.own.id === "a-3") {
      blockedSignal = context.signal;
      return new Promise(resolve => { release = () => resolve(proposal(packet)); });
    }
    return proposal(packet);
  }), coreReflexes: true };
  const systemModel = { ...S, async advance(world, duration, options) {
    await S.advance(world, duration, options);
    if (world.turn === 1) {
      const report = world.turnReport.sides.a;
      for (const id of ["a-1", "a-2", "a-3"])
        report.ships[id] = { counts: { "combat-light-received": 1 } };
    }
  } };
  const server = createGameServer({ logDir, captainStrategy: strategy, systemModel });
  t.after(async () => { release?.(); await server.shutdown(); await fs.rm(logDir, { recursive: true, force: true }); });
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  const host = `http://127.0.0.1:${server.address().port}`, root = host + "/api/system/matches";
  const html = await (await fetch(host + "/system.html")).text();
  const token = JSON.parse(html.match(/window.CBEAMS_BUILD=(\{.*?\});/)[1]).token;
  const created = await fetch(root, { method: "POST", headers: { "X-Cbeams-Token": token, "Content-Type": "application/json" },
    body: JSON.stringify({ seed: 1573, budget: 75, decisionCadence: "fixed-planning",
      controllers: { a: "external", b: "external" } }) });
  const match = await created.json();
  assert.equal(created.status, 201, JSON.stringify(match));
  async function call(side, action = "", body) {
    const response = await fetch(`${root}/${match.matchId}${action ? "/" + action : ""}`, {
      method: body ? "POST" : "GET",
      headers: { Authorization: `Bearer ${match.players[side].token}`, "Content-Type": "application/json" },
      ...(body ? { body: JSON.stringify(body) } : {}),
    });
    return { status: response.status, value: await response.json() };
  }
  const seal = o => ({ turn: o.turn, command: { groups: [], continue: o.own.filter(s => s.editable).map(s => s.id) } });
  for (const side of ["a", "b"]) {
    const { value } = await call(side);
    const deployed = await call(side, "deploy", { plan: value.plan });
    assert.equal(deployed.status, 200, JSON.stringify(deployed.value));
  }
  for (const side of ["a", "b"]) {
    const { value } = await call(side);
    const sealed = await call(side, "orders", seal(value));
    assert.equal(sealed.status, 200, JSON.stringify(sealed.value));
  }
  const a = await until(async () => {
    const { value } = await call("a");
    return value.turn === 1 && value.saved && blockedSignal &&
      value.own.filter(s => s.captain?.watchReview?.status === "proposal").length === 2 && value;
  });
  const b = (await call("b")).value;
  assert.ok(b.own.every(s => !s.captain?.watchReview));
  const view = Play.commander(a);
  const reviews = Play.decisionTurnBrief(view).decisionBrief.watchReviews;
  assert.deepEqual(reviews.map(row => row.shipId), ["a-1", "a-2"]);
  assert.equal(Play.decisionSituation(view).decisionBrief.watchReviews.length, 2);
  const compact = Play.situationSummary({ phase: "planning", watchReviews: Array(12).fill(reviews[0]) }, 500);
  assert.ok(compact.watchReviews.length < 12 && Buffer.byteLength(JSON.stringify(compact)) <= 500);
  const inspected = await call("a", "inspect", { kind: "officers", id: "a-1" });
  assert.equal(inspected.status, 200, JSON.stringify(inspected.value));
  const { proposedProgram } = inspected.value.data.watchReview;
  const program = JSON.parse(proposedProgram);
  assert.equal(program.reviewSeconds, 35);
  assert.equal(inspected.value.data.watchReview.status, "proposal");
  assert.equal(a.own[0].captain.program.reviewSeconds, 30, "proposal does not install");
  const actions = Tools.planning({ fixed: true }).edit_actions;
  const stage = value => actions.decode({ snapshotId: "fixture", changes: [{ hulls: ["a-1"],
    actions: [{ action: "captain", proposedProgram: value }] }] }, { ownHullIds: new Set(["a-1"]) });
  const decoded = stage(proposedProgram);
  assert.deepEqual(decoded.steps[0].patch, { captain: program });
  assert.throws(() => stage("{"), error =>
    error.issues[0].path === "input.changes[0].actions[0].proposedProgram");
  assert.throws(() => stage(JSON.stringify({ ...program, authority: { ...program.authority, extra: true } })), error =>
    error.issues[0].path === "input.changes[0].actions[0].proposedProgram.authority.extra");
  const apply = { shipId: "a-1", boundaryRevision: a.boundaryRevision, decision: "applied" };
  assert.equal((await call("b", "watch-review", apply)).status, 404);
  assert.equal((await call("a", "watch-review", { ...apply, boundaryRevision: a.boundaryRevision - 1 })).status, 409);
  assert.equal((await call("a", "watch-review", apply)).value.status, "applied");
  assert.equal((await call("a", "watch-review", { ...apply, shipId: "a-2", decision: "dismiss" })).value.status, "dismissed");
  const reviewed = (await call("a")).value;
  assert.equal(reviewed.own[0].captain.watchReview.status, "applied");
  assert.equal(reviewed.own[1].captain.watchReview.status, "dismissed");
  assert.equal(blockedSignal.aborted, false);
  const order = seal(a);
  order.command.continue = order.command.continue.filter(id => id !== "a-1");
  order.command.groups.push({ shipIds: ["a-1"], captain: program });
  const sealed = await Promise.race([call("a", "orders", order),
    delay(3000, undefined, { ref: false }).then(() => assert.fail("Seal waited for the review"))]);
  assert.equal(sealed.status, 200, JSON.stringify(sealed.value));
  assert.equal(blockedSignal.aborted, true);
  assert.equal(sealed.value.submitted, true);
  assert.equal(sealed.value.ownPending.groups[0].captain.reviewSeconds, 35);
});
