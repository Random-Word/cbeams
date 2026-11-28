"use strict";
const test = require("node:test"), assert = require("node:assert/strict");
const fs = require("node:fs/promises"), path = require("node:path"), crypto = require("node:crypto");
const S = require("../system-model.js"), C = require("../captain-model.js");
const Orders = require("../captain-orders.js"), Officers = require("../officer-policy.cjs");
const { createPlanningCompiler, receiverPacket } = require("../captain-planning.cjs");
const { standingPath } = require("../captain-safety.js");
function fixture() {
  const world = S.create(1573, 73, { decisionCadence: "fixed-planning" });
  for (const side of ["a", "b"]) {
    const plan = S.observe(world, side).plan;
    plan.speed = 0; plan.ships = plan.ships.slice(0, 1);
    plan.ships[0].modules = { drive: 2, sensor: 1, shield: 1 };
    S.deploy(world, side, plan);
  }
  const ship = world.ships[0], program = Orders.compile({ orders: "Keep sensors passive; defend this hull." }, ship);
  return { world, ship, program, matchId: crypto.randomUUID() };
}
async function compiler(t, options) {
  const logDir = path.resolve(".test-work", "captain-planning-" + crypto.randomUUID());
  const instance = createPlanningCompiler({ logDir, ...options });
  t.after(async () => { await instance.close(); await fs.rm(logDir, { recursive: true, force: true }); });
  return { instance, logDir };
}
async function poll(instance, request, ready = status => status.status !== "compiling") {
  for (let i = 0; i < 100; i++) {
    const status = await instance.request(request);
    if (ready(status)) return status;
    await new Promise(resolve => setTimeout(resolve, 5));
  }
  assert.fail("Planning compiler did not reach a bounded result");
}
test("captain planning and commander preview predict the same skirmish pickup from public starting work", () => {
  const w = S.create(1573, 73, { scenario: "skirmish-v2", budget: 25 });
  for (const side of ["a", "b"]) S.deploy(w, side, S.observe(w, side).plan);
  const side = w.skirmish.defenderSide, observation = S.observe(w, side);
  const ship = observation.own.find(s => s.inventory.some(m => m.type === "capture"));
  const flight = { mode: "capture", bodyId: w.skirmish.bodyId };
  const commander = S.preview(w, side, { groups: [{ shipIds: [ship.id], flight }] }, { horizon: 970 })
    .paths.find(p => p.id === ship.id);
  assert.ok(commander.milestones.pickupAt > 940 && commander.milestones.pickupAt <= 965,
    `expected skirmish pickup near 952 s, got ${commander.milestones.pickupAt}`);
  const packet = receiverPacket(observation, ship.id, { mode: "hold" });
  const captain = standingPath(packet, { flight, horizon: 970 });
  assert.ok(Math.abs(captain.milestones.pickupAt - commander.milestones.pickupAt) < 1e-6,
    `commander pickup at ${commander.milestones.pickupAt}, captain pickup at ${captain.milestones.pickupAt}`);
  assert.equal(captain.phases.operation.remainingWorkSeconds, commander.phases.operation.remainingWorkSeconds);
});
test("G23 planning compilation returns immediately, uses receiver-local zero-time tools, records before installation and never recompiles on seal", async t => {
  const f = fixture();
  delete f.program.watch;
  let release, calls = 0;
  const gate = new Promise(resolve => { release = resolve; });
  const strategy = Officers.officers({ decision: { id: "stub", version: "1",
    prepare({ states }) { return states.next().value; },
    async choose() { return { action: { choice: "continue" } }; } },
    conversation: { id: "stub", version: "1", async run({ tools, readTools, prompt }, context) {
      calls++;
      assert.equal(context.timeoutMs, 150000);
      assert.match(prompt, /Planning compilation: no simulated time/);
      assert.equal(tools.stage_actions, undefined);
      await gate;
      const situation = await tools.situation.call({});
      assert.equal(situation.thinking.elapsedSeconds, 0);
      await tools.open_program_editor.call({});
      await readTools().revise_watch.call({ program: { watch: { options: [{ id: "quiet", label: "Passive",
        chooseWhen: "Always", change: { systems: { sensor: { active: false } } } }], wakeWhen: [] } } });
      await tools.submit_decision.call({ reason: "Compiled passive sensing and own-hull defence." });
      return {};
    } } });
  const { instance, logDir } = await compiler(t, { strategy });
  const observation = S.observe(f.world, "a");
  observation.contacts = [{ id: "foreign", ownerId: "a-other", kind: "track", secret: "not-delivered" },
    { id: "local", ownerId: f.ship.id, kind: "track", epoch: 0 }];
  observation.own[0].receivedIntel = { contacts: { local: { id: "local", epoch: -1 } },
    operations: {}, friendly: {}, bearings: [], messages: [] };
  const packet = receiverPacket(observation, f.ship.id, f.program);
  assert.equal(packet.contacts.some(c => c.id === "foreign"), false);
  assert.equal(packet.contacts.find(c => c.id === "local").epoch, 0, "an older relay cannot replace fresh own evidence");
  assert.equal(packet.own.id, f.ship.id);
  const request = { ...f, observation, shipId: f.ship.id };
  const [started, duplicate] = await Promise.all([instance.request(request), instance.request(request)]);
  assert.equal(started.status, "compiling");
  assert.equal(duplicate.id, started.id);
  assert.equal(f.world.time, 0);
  assert.equal(f.ship.captain.program.orders, C.standingOrders().orders);
  release();
  const completed = await poll(instance, request);
  assert.equal(completed.status, "compiled");
  assert.equal(calls, 1);
  const recorded = JSON.parse(await fs.readFile(path.join(logDir, "captain-planning", f.matchId, "a", completed.id + ".complete.json")));
  assert.equal(recorded.status, "compiled");
  assert.deepEqual(recorded.program, completed.program);
  const reopened = createPlanningCompiler({ logDir, strategy });
  assert.deepEqual((await reopened.request(request)).program, completed.program);
  assert.equal(calls, 1, "cold polling consumes the durable result without another provider call");
  await reopened.close();
  S.applyCommands(f.world, "a", { groups: [{ shipIds: [f.ship.id], captain: completed.program }] }, { assess: false });
  assert.equal(f.ship.captain.compilation.phase, "planning");
  assert.doesNotThrow(() => C.validateProgram(Object.fromEntries(Object.entries(completed.program).reverse())),
    "archive object-key order is not program identity");
  const runtime = C.createRuntime({ strategy });
  await C.review(f.world, S, runtime);
  assert.equal(calls, 1, "an installed compiled program does not spend another captain wake");
  const changed = S.clone(completed.program); changed.orders += " New intent.";
  assert.throws(() => C.validateProgram(changed), error => error.field === "compiled");
  const rawMarked = { ...f.program, compiled: { id: completed.id, policyHash: C.policyHash(f.program) } };
  assert.throws(() => C.validateProgram(rawMarked), error => error.field === "compiled",
    "a compilation marker cannot bypass implicit-watch normalization");
});
test("G23 superseding a compile cancels its result but drains the same receiver's provider before reuse", async t => {
  const f = fixture();
  let release, enter, calls = 0;
  const entered = new Promise(resolve => { enter = resolve; }), gate = new Promise(resolve => { release = resolve; });
  const strategy = { capabilities: { conversation: true }, async decide(packet) {
    calls++;
    if (calls === 1) { enter(); await gate; }
    return { kind: "propose", orders: { captain: packet.standingOrders } };
  } };
  const { instance, logDir } = await compiler(t, { strategy });
  t.after(() => release());
  const request = { ...f, observation: S.observe(f.world, "a"), shipId: f.ship.id };
  const first = await instance.request(request); await entered;
  const next = { ...request, program: { ...f.program, orders: f.program.orders + " Retain course." } };
  await instance.request(next);
  const file = path.join(logDir, "captain-planning", f.matchId, "a", first.id + ".complete.json");
  for (let i = 0; i < 100; i++) {
    if (await fs.stat(file).catch(() => false)) break;
    await new Promise(resolve => setTimeout(resolve, 5));
  }
  assert.equal(JSON.parse(await fs.readFile(file)).status, "failed");
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(calls, 1, "cancellation cannot overlap invocations in the receiver's retained conversation");
  release();
  assert.equal((await poll(instance, next)).status, "compiled");
  assert.equal(calls, 2);
});
test("G23 authenticated compile endpoint records a private result without advancing or installing", async t => {
  const logDir = path.resolve(".test-work", "captain-compile-host-" + crypto.randomUUID());
  let calls = 0;
  const strategy = { id: "planning-stub", version: "1", capabilities: { choice: false, conversation: true },
    async decide(packet) { calls++; return { kind: "propose", orders: { captain: packet.standingOrders } }; } };
  const server = require("../game-server.cjs").createGameServer({ logDir, captainStrategy: strategy });
  t.after(async () => { await server.shutdown(); await fs.rm(logDir, { recursive: true, force: true }); });
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  const url = `http://127.0.0.1:${server.address().port}`;
  const html = await (await fetch(url + "/system.html")).text();
  const token = JSON.parse(html.match(/window.CBEAMS_BUILD=(\{.*?\});/)[1]).token;
  const made = await (await fetch(url + "/api/system/matches", { method: "POST",
    headers: { "Content-Type": "application/json", "X-Cbeams-Token": token },
    body: JSON.stringify({ seed: 1573, budget: 25, decisionCadence: "fixed-planning",
      controllers: { a: "external", b: "external" } }) })).json();
  async function call(side, action = "", body) {
    const response = await fetch(`${url}/api/system/matches/${made.matchId}${action ? "/" + action : ""}`, {
      method: body ? "POST" : "GET", headers: { Authorization: `Bearer ${made.players[side].token}`,
        "Content-Type": "application/json" }, ...(body ? { body: JSON.stringify(body) } : {}) });
    return { status: response.status, value: await response.json() };
  }
  for (const side of ["a", "b"]) {
    const observation = (await call(side)).value;
    assert.equal((await call(side, "deploy", { plan: observation.plan })).status, 200);
  }
  const before = (await call("a")).value, ship = before.own[0];
  const body = { turn: before.turn, shipId: ship.id, program: Orders.compile({ orders: "Retain course and defend." }, ship) };
  const started = await call("a", "compile", body);
  assert.equal(started.status, 200);
  assert.equal(started.value.status, "compiling");
  let complete;
  for (let i = 0; i < 50; i++) {
    complete = (await call("a", "compile", body)).value;
    if (complete.status === "compiled") break;
    await new Promise(resolve => setTimeout(resolve, 5));
  }
  assert.equal(complete.status, "compiled");
  assert.equal(calls, 1);
  const after = (await call("a")).value;
  assert.equal(after.time, before.time);
  assert.deepEqual(after.own[0].captain.program, before.own[0].captain.program);
  const foreign = await call("b", "compile", body);
  assert.equal(foreign.value.code, "CAPTAIN_COMPILE_SHIP");
  assert.equal(calls, 1);
});
test("G23 planning timeouts and recording failures retain installed fallback without publishing compiled success", async t => {
  for (const storageFailure of [false, true]) {
    const f = fixture();
    const strategy = { capabilities: { conversation: true }, async decide(packet, { signal }) {
      if (!storageFailure) return new Promise((_, reject) => signal.addEventListener("abort", () => reject(new Error("cancelled")), { once: true }));
      return { kind: "propose", orders: { captain: packet.standingOrders } };
    } };
    const { instance } = await compiler(t, { strategy, timeoutMs: 20,
      ...(storageFailure ? { write: async () => { throw Object.assign(new Error(), { code: "ENOSPC" }); } } : {}) });
    const request = { ...f, observation: S.observe(f.world, "a"), shipId: f.ship.id };
    await instance.request(request);
    const failed = await poll(instance, request);
    assert.equal(failed.status, "failed");
    assert.equal(failed.error.code, storageFailure ? "CAPTAIN_COMPILE_STORAGE" : "CAPTAIN_COMPILE_TIMEOUT");
    assert.equal(failed.program, undefined);
    assert.equal(f.ship.captain.program.orders, C.standingOrders().orders);
    assert.match(failed.fallback, /unchanged/);
  }
});
test("G23 a watch with missing fresh hooks reports zero executable options and skips no-op MD1 calls", async () => {
  const f = fixture();
  const program = Orders.compile({ orders: "Track a delivered enemy when available.", options: [{
    id: "track", label: "Track", chooseWhen: "A fresh enemy is available",
    action: { verb: "sensor", mode: "track", target: "contact:local" } }] }, f.ship);
  C.assign(f.ship, program); f.ship.captain.compilation = { status: "compiled" };
  let choices = 0;
  const strategy = Officers.officers({ decision: { id: "stub", version: "1",
    prepare({ states }) { return states.next().value; },
    async choose() { choices++; return { action: { choice: "continue" } }; } } });
  const runtime = C.createRuntime({ strategy });
  const policy = C.policyView(f.world, S, f.ship, program);
  assert.equal(policy.watchReadiness.executable, 0);
  assert.match(policy.watchReadiness.reason, /(track|contact|navigation)-unavailable/);
  await C.review(f.world, S, runtime);
  assert.equal(choices, 0);
  assert.equal(f.ship.captain.lastDecision.routing.reason, "watch-no-executable-options");
  const legacy = { ...C.observation(f.world, S, f.ship), standingOrders: S.clone(program), actions: [] };
  delete legacy.standingOrders.watch.options;
  legacy.standingOrders.watch.verbs = [];
  await strategy.decide(legacy, {});
  assert.equal(choices, 0, "an empty generated catalogue also skips a no-op-only consult");
  require("../fleet-intelligence.js").ensure(f.ship);
  f.ship.receivedIntel.contacts = { local: { id: "local", kind: "track", layer: f.ship.layer,
    x: f.ship.x + 100, y: f.ship.y, vx: 0, vy: 0, epoch: 15 } };
  f.world.time = 15; await C.review(f.world, S, runtime);
  assert.equal(choices, 1, "fresh delivered hooks re-enable a meaningful watch decision");
});
