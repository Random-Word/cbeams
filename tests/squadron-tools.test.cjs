"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const path = require("node:path");
const { randomUUID } = require("node:crypto");
const { createGameServer } = require("../game-server.cjs");
const { initialize, playerRuntime } = require("../system-acp-player.cjs");
const { atomicJSON } = require("../durable-store.cjs");
const { serveTools } = require("../officer-acp.cjs");
const { ResultStore } = require("../officer-context.cjs");
const S = require("../system-model.js");
const Fleet = require("../fleet-intelligence.js");
const Schema = require("../squadron-schema.js");

async function fixture(t) {
  const dir = path.resolve(".test-work", `squadron-tools-${randomUUID()}`);
  await fs.mkdir(dir, { recursive: true });
  const server = createGameServer({ logDir: path.join(dir, "logs") });
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  t.after(async () => {
    server.closeAllConnections();
    await new Promise(resolve => server.close(resolve));
    await fs.rm(dir, { recursive: true, force: true });
  });

  const url = `http://127.0.0.1:${server.address().port}`;
  const html = await (await fetch(url + "/system.html")).text();
  const token = JSON.parse(html.match(/window.CBEAMS_BUILD=(\{.*?\});/)[1]).token;
  const post = (route, body, headers = {}) => fetch(route, {
    method: "POST", headers: { "Content-Type": "application/json", ...headers }, body: JSON.stringify(body),
  });
  const json = async response => {
    const body = await response.json();
    assert.ok(response.ok, JSON.stringify(body));
    return body;
  };
  const { matchId, players } = await json(await post(url + "/api/system/matches", { seed: 1573, budget: 75,
    decisionCadence: "standard", controllers: { a: "external", b: "external" } }, { "X-Cbeams-Token": token }));
  const route = `${url}/api/system/matches/${matchId}`;
  const auth = side => ({ Authorization: `Bearer ${players[side].token}` });
  const observe = async side => json(await fetch(route, { headers: auth(side) }));
  const send = async (side, action, body) => json(await post(`${route}/${action}`, body, auth(side)));
  for (const side of ["a", "b"]) await send(side, "deploy", { plan: (await observe(side)).plan });
  const credential = path.join(dir, "credential.json"), controller = path.join(dir, "controller");
  await atomicJSON(credential, { url, matchId, ...players.a });
  await initialize({ dir: controller, playerFile: credential, model: "test" });
  const run = async script => {
    let completed = false;
    const runtime = playerRuntime(controller, { provider: { async run(input) {
      await script(input);
      completed = true;
      return { metadata: { sessionId: "test-squadron-commander" } };
    } } });
    try {
      const state = await runtime.step();
      assert.ok(completed, JSON.stringify(state.lastError));
      return state;
    } finally { await runtime.close(); }
  };
  return { observe, send, run };
}

const X = 2700000, Y = 500000;
function escalationFixture(escalation) {
  const world = S.create(1573, 73, { budget: 30 });
  const setups = {
    a: [{ drive: 1, sensor: 1 }, { drive: 1, sensor: 1 }, { drive: 1, warhead: 1 }, { drive: 19, capture: 1 }],
    b: [{ drive: 27, capture: 1 }],
  };
  for (const side of ["a", "b"]) {
    const plan = S.observe(world, side).plan;
    plan.speed = 0;
    plan.ships = setups[side].map((modules, i) => ({ ...plan.ships[0], id: `${side}-${i + 1}`,
      name: `${side}-${i + 1}`, offset: i * 10, modules }));
    S.deploy(world, side, plan);
  }
  const [lead, backup, striker] = world.ships.filter(s => s.side === "a");
  Object.assign(lead, { x: X, y: Y, vx: 0, vy: 0, layer: 0 });
  Object.assign(backup, { x: X + 100, y: Y, vx: 0, vy: 0, layer: 0 });
  Object.assign(striker, { x: X - 200000, y: Y, vx: 0, vy: 0, layer: 0 });
  delete world.contactBubbles;
  Fleet.settleBubbles(world);
  world.history = {};
  world.moduleHistory = {};
  S.remember(world);
  S.applyCommands(world, "a", { squadrons: [{ op: "upsert", members: [
    { shipId: lead.id, role: "lead" }, { shipId: backup.id, role: "spotter" }, { shipId: striker.id, role: "striker" },
  ], escalation, reviewSeconds: .5, activePhase: "engage", phases: [{ id: "engage" }, { id: "regroup" }],
  blocks: [{ type: "passive-triangulate", params: { staleSeconds: 2 } }, { type: "salvo-release", params: {
    maxAgeSeconds: 2, arriveAfterSeconds: 85,
  } }] }] },
  { assess: false });
  const contact = (ship, id, fields = {}) => Fleet.receive(world, ship, {
    id: `own:${id}:${world.time}`, kind: "contact", receiverLocal: true, originId: ship.id,
    sentAt: world.time, observedAt: world.time, data: { id, ownerId: ship.id, kind: "track", layer: 0,
      x: X + 500, y: Y, vx: 0, vy: 0, epoch: world.time, measurementEpoch: world.time,
      deliveredAt: world.time, receivedAt: world.time, positionSigma: .3, velocitySigma: .01, observations: 4, ...fields },
  }, { at: world.time });
  const lose = ship => {
    ship.alive = false;
    for (const module of ship.inventory) Object.assign(module, { hp: 0, alive: false });
    Fleet.settleBubbles(world);
  };
  return { world, lead, backup, striker, contact, lose, squadron: () => world.squadrons.items[0] };
}

for (const trigger of ["leader-lost", "heavy-loss", "objective-lost"]) test(`one shared squadron captain reviews ${trigger}`, async () => {
  const { world, lead, backup, striker, contact, lose, squadron } = escalationFixture("captain");
  if (trigger === "leader-lost") lose(lead);
  if (trigger === "heavy-loss") lose(backup);
  contact(trigger === "leader-lost" ? backup : lead, "leader-delivered-cue");
  contact(striker, "remote-members-private-cue");
  const calls = [];
  const id = squadron().id, key = `squadron:${id}`;
  await S.advance(world, 60, { async decide(packet, context) {
    calls.push({ packet, context });
    return { setPhase: "regroup", patchBlocks: [{ type: "salvo-release", enabled: false }] };
  } });
  assert.equal(calls.length, 1, "Do not wake each member or repeat the same material event.");
  const json = JSON.stringify(calls[0]);
  assert.ok(json.includes(key), "The receiver key is stable across leader changes.");
  assert.ok(json.includes(trigger));
  if (trigger !== "objective-lost") assert.ok(json.includes("leader-delivered-cue"));
  assert.ok(!json.includes("remote-members-private-cue"), "Exact member state must not include a member's private picture.");
  assert.equal(squadron().activePhase, "regroup");
  assert.equal(squadron().blocks.find(block => block.type === "salvo-release").enabled, false);
  assert.ok(JSON.stringify(squadron().runtime.recentEvents).includes(trigger));
  assert.ok(Object.keys(squadron().runtime.escalationLedger).length > 0);
});

test("hold posture reports material losses without a provider and pauses qualified salvos", () => {
  for (const posture of ["deterministic", "hold"]) {
    const { world, lead, backup, striker, contact, lose, squadron } = escalationFixture(posture);
    striker.x = X - 600;
    Fleet.settleBubbles(world);
    lose(backup);
    contact(lead, "qualified-cue", { x: X });
    S.Squadrons.review(world, S, world.time, null, []);
    assert.equal(!!squadron().runtime.salvo, posture === "deterministic");
    if (posture === "hold") {
      assert.match(JSON.stringify(squadron().runtime.recentEvents), /heavy-loss/);
      S.applyCommands(world, "a", { squadrons: [{ op: "set-phase", id: squadron().id, phase: "engage" }] }, { assess: false });
      S.Squadrons.review(world, S, world.time, null, []);
      assert.ok(squadron().runtime.salvo, "A sealed update clears the hold without requiring a phase change.");
    }
  }
});

test("a persistent blocked salvo produces one durable decision and rejects a mixed authorized and unauthorized edit", async () => {
  const setup = () => {
    const f = escalationFixture("captain");
    const block = f.squadron().blocks.find(block => block.type === "salvo-release");
    block.params.maxAgeSeconds = 120;
    block.params.minStrikers = 2;
    f.contact(f.lead, "blocked-target");
    return f;
  };
  const recorded = [];
  const denied = setup();
  await S.advance(denied.world, 60, {
    async decide(packet) {
      assert.deepEqual(packet.events, ["salvo-blocked"]);
      return { setPhase: "regroup", patchBlocks: [{ type: "off-axis-jam", enabled: true }] };
    },
    async recordProvider(rows) {
      assert.equal(denied.squadron().activePhase, "engage");
      recorded.push(...rows);
    },
  });
  assert.equal(recorded.length, 1);
  assert.equal(recorded[0].error.code, "CAPTAIN_SQUADRON_DECISION");
  assert.equal(denied.squadron().activePhase, "engage");
  const restored = setup();
  await S.advance(restored.world, 60, {
    entries: recorded,
    async decide() { assert.fail("A durable squadron result must be reused."); },
  });
  assert.deepEqual(restored.squadron().runtime.escalationLedger, denied.squadron().runtime.escalationLedger);
});

test("the configured conversational provider gets its own squadron receiver and one bounded completion tool", async () => {
  const { world, lead, lose, squadron } = escalationFixture("captain");
  lose(lead);
  const expected = `squadron:${squadron().id}`, calls = [];
  const strategy = require("../officer-policy.cjs").officers({
    decision: { id: "unused", version: "1", choose: () => assert.fail("Not a ship choice."), prepare() {} },
    conversationScope: "test-match",
    conversation: { id: "test-conversation", version: "1", persistent: true, async run(input) {
      calls.push(input.receiverId);
      assert.deepEqual(Object.keys(input.tools), ["submit_decision"]);
      await assert.rejects(input.tools.submit_decision.call({ setPhase: "not-an-own-phase" }), { code: "INVALID_COMMAND" });
      await input.tools.submit_decision.call({ setPhase: "regroup" });
    } },
  });
  await S.advance(world, 60, { strategy });
  assert.deepEqual(calls, [JSON.stringify(["test-match", expected])]);
  assert.equal(squadron().activePhase, "regroup");
});

test("squadron MD-1 composes a leader's objective and sensor changes without Luna", async () => {
  const { world, lead, squadron } = escalationFixture("captain"), calls = [], receipts = [];
  S.applyCommands(world, "a", { squadrons: [{ op: "upsert", id: squadron().id,
    objective: { kind: "contact", contactId: "lost-pin" } }] }, { assess: false });
  const strategy = require("../officer-policy.cjs").officers({
    decision: { id: "decision1:fixture", version: "1", prepare: ({ states }) => states.next().value,
      async choose({ state, questions }) {
        calls.push(state.leaderId);
        assert.deepEqual(Object.keys(questions).sort(), ["escalate", "sensor", "target"]);
        return { escalate: { choice: "continue" }, sensor: { choice: "listen-wide" }, target: { choice: "release-stale-pin" } };
      } },
    conversation: { id: "unused", version: "1", run: () => assert.fail("MD-1 retained the review.") },
  });
  await S.advance(world, 60, { strategy, record: entries => receipts.push(...entries) });
  assert.deepEqual(calls, [lead.id]);
  assert.equal(squadron().objective, null);
  assert.equal(squadron().blocks.find(b => b.type === "passive-triangulate").params.preferNarrow, false);
  assert.equal(receipts.find(e => e.shipId === `squadron:${squadron().id}`).routing.reason, "squadron-choice-selected");
});

test("the planning squadron catalog fits its declared MCP result cap, with both filters", async t => {
  const f = await fixture(t);
  await f.run(async ({ tools }) => {
    const bridge = await serveTools(tools, AbortSignal.timeout(10000), 12, new ResultStore());
    try {
      const query = async args => {
        const response = await fetch(bridge.config.url, { method: "POST",
          headers: { ...bridge.config.headers, "Content-Type": "application/json" },
          body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call",
            params: { name: "list_squadron_playbooks", arguments: args } }),
        });
        const rpc = await response.json();
        assert.ok(!rpc.error && !rpc.result.isError, JSON.stringify(rpc));
        const output = rpc.result.content[0].text;
        const { remainingToolCalls, remainingNonCompletionCalls, ...payload } = JSON.parse(output);
        assert.ok(Number.isInteger(remainingToolCalls) || remainingToolCalls === undefined);
        assert.ok(Number.isInteger(remainingNonCompletionCalls) || remainingNonCompletionCalls === undefined);
        assert.ok(Buffer.byteLength(JSON.stringify(payload)) <= (tools.list_squadron_playbooks.resultBytes ?? 4096));
        assert.equal(payload.compacted, undefined, "The compact catalog is returned inline.");
        return payload;
      };
      const catalog = await query({});
      for (const id of Object.keys(Schema.PLAYBOOKS)) assert.ok(JSON.stringify(catalog).includes(id), id);
      for (const type of Object.keys(Schema.BLOCK_CATALOG)) assert.ok(JSON.stringify(catalog).includes(type), type);
      const salvo = await query({ block: "salvo-release" });
      assert.match(JSON.stringify(salvo), /maxSigmaKm/);
      assert.doesNotMatch(JSON.stringify(salvo), /"screen-formation"/);
      const escort = await query({ playbook: "escort-task-force" });
      assert.match(JSON.stringify(escort), /capture-escort-cycle/);
      assert.doesNotMatch(JSON.stringify(escort), /"standoff-salvo"/);
      const custom = await query({ block: "custom" });
      assert.equal(custom.block.type, "custom");
      assert.match(custom.api.sq.evidence, /leader's delivered picture only/);
      assert.match(custom.api.result.orders, /waypoint/);
    } finally { await bridge.close(); }
  });
});

test("the commander stages, validates and seals squashable squadron edits without exposing the other side", async t => {
  const f = await fixture(t);
  const a = await f.observe("a"), b = await f.observe("b");
  assert.ok(a.own.length >= 3 && b.own.length >= 1);
  const [first, second, third] = a.own.map(s => s.id);
  const source = `sq => ({state:{decision:sq.params.watch ? "watch" : "rest"}})`;
  let finalId;
  await f.run(async ({ tools }) => {
    const { snapshotId } = await tools.situation.call({});
    const create = args => tools.configure_squadron.call({ snapshotId, op: "upsert", ...args });
    const discarded = await create({ name: "Discard this squadron", shipIds: [first] });
    const reset = await tools.orders.call({ snapshotId, draftId: discarded.draftId, stage: true, changes: [{ actions: [{ action: "reset" }] }] });
    assert.equal((await tools.read_draft.call({ draftId: reset.draftId, facet: "input" })).input.command.squadrons, undefined);
    assert.equal((await tools.situation.call({})).squadrons, undefined);
    const created = await create({ name: "Own survey array", playbook: "standoff-salvo", shipIds: [first, second] });
    const { id, draftId } = created;
    finalId = id;
    const binding = { snapshotId, draftId };
    const exact = async () => (await tools.read_draft.call({ draftId, facet: "input" })).input.command;
    const inspect = args => tools.inspect.call({ kind: "squadron", snapshotId, ...args });
    assert.ok(id && draftId);
    assert.deepEqual(created.members, Schema.inferRoles(a.own.slice(0, 2)).members);
    assert.ok(created.members.some(m => m.shipId === created.leaderId));
    assert.match(JSON.stringify(created.blocks), /salvo-release/);
    assert.match(JSON.stringify(await inspect({})), /Own survey array/);
    assert.match(JSON.stringify(await tools.situation.call({})), /Own survey array/);
    const before = await exact();
    for (const bad of [
      { shipIds: [b.own[0].id], playbook: "recon-net" },
      { shipIds: [first], playbook: "recon-net" },
      { shipIds: [first], blocks: [{ type: "imaginary-block" }] },
    ]) {
      await assert.rejects(create(bad), error =>
        error.code === "INVALID_COMMAND" && error.issues?.length && typeof error.recovery === "string");
      assert.deepEqual(await exact(), before, "A rejected mutation must not affect the draft.");
    }

    await create({ draftId, id, blocks: [{ type: "salvo-release", params: { maxSigmaKm: 8 } }] });
    const withBuiltins = await exact();
    for (const source of ["sq => {", "sq => Date.now()"]) {
      await assert.rejects(create({ draftId, id, blocks: [{ type: "custom", params: { source } }] }), error =>
        error.code === "INVALID_COMMAND" && error.issues?.some(issue => issue.path.endsWith(".params.source")));
      assert.deepEqual(await exact(), withBuiltins);
    }
    const customBlock = { type: "custom", id: "review", params: { name: "Review", source, config: { watch: false } } };
    const configure = tools.configure_squadron;
    await configure.call(configure.validate({ ...binding, op: "upsert", id, blocks: [customBlock] }));
    await configure.call(configure.validate({ ...binding, op: "upsert", id,
      blocks: [{ type: "custom", id: "review", priority: 52, params: { config: { watch: true } } }] }));
    const shifted = await tools.configure_squadron.call({ ...binding, id, op: "set-phase", phase: "engage" });
    assert.ok((shifted.draftRevision ?? shifted.revision) > (created.draftRevision ?? created.revision));
    const draftSquadrons = (await exact()).squadrons;
    assert.equal(draftSquadrons.length, 1, "Updates to a draft creation are coalesced.");
    assert.match(JSON.stringify(draftSquadrons[0]), /"maxSigmaKm":8/);
    assert.match(JSON.stringify(draftSquadrons[0]), /"activePhase":"engage"/);
    const installedCustom = draftSquadrons[0].blocks.find(b => b.id === "review");
    assert.deepEqual(installedCustom.params, { name: "Review", source, config: { watch: true } });
    assert.equal(installedCustom.priority, 52);
    const temporary = await create({ draftId, name: "Temporary", shipIds: [third] });
    await tools.configure_squadron.call({ ...binding, id: temporary.id, op: "remove" });
    assert.deepEqual((await exact()).squadrons, draftSquadrons, "Removing a staged creation restores the original draft intent.");
    await tools.orders.call({ ...binding, stage: true, changes: [
      { hulls: a.own.map(s => s.id), actions: [{ action: "continue" }] },
      { actions: [{ action: "rollout", duration: 60 }] },
    ] });
    const validated = await tools.validate_draft.call({ ...binding, detail: true });
    assert.equal(validated.valid, true);
    assert.match(JSON.stringify(await tools.read_draft.call({ draftId })), /squadron/);
    await tools.seal_draft.call({ ...binding, validate: true,
      briefAll: "Protect the formation, maintain watch and report delivered threats; withhold fire on allied hulls and withdraw if damaged.",
      hold: [{ shipIds: a.own.map(s => s.id), purpose: "Maintain the arrival coast unless the squadron issues a directive; review at the next boundary.", untilTurn: a.turn + 1 }],
      hypotheses: [{ claim: "The opposing fleet may scout the approaches.", test: "Review delivered reports." }] });
  });
  assert.ok((await f.observe("a")).submitted, "The real game server accepted the sealed draft.");
  assert.doesNotMatch(JSON.stringify(await f.observe("b")), new RegExp(finalId));
  await f.send("b", "orders", { turn: b.turn, command: { duration: 60, continue: b.own.map(s => s.id),
    squadrons: [{ op: "upsert", name: "Opponent squadron", playbook: "recon-net", members: [b.own[0].id] }] } });
  let active;
  for (let i = 0; i < 100; i++) {
    active = await f.observe("a");
    if (active.turn > a.turn && !active.resolving && active.saved !== false) break;
    await new Promise(resolve => setTimeout(resolve, 25));
  }
  assert.ok(active.turn > a.turn, "The server published the next accepted boundary.");
  assert.equal(active.squadrons?.[0]?.id, finalId);
  assert.equal((await f.observe("b")).squadrons?.[0]?.name, "Opponent squadron");
  await f.run(async ({ tools }) => {
    const view = await tools.situation.call({});
    assert.match(JSON.stringify(view), /Own survey array/);
    assert.doesNotMatch(JSON.stringify(view), /Opponent squadron/);
    assert.doesNotMatch(JSON.stringify(view), /sq\.params\.watch/);
    const detail = await tools.inspect.call({ kind: "squadron", id: finalId, snapshotId: view.snapshotId });
    const privateDetail = JSON.stringify(detail);
    for (const key of ["members", "leaderId", "activePhase", "recentEvents", "overriddenFields"])
      assert.match(privateDetail, new RegExp(`"${key}"`));
    assert.doesNotMatch(privateDetail, /Opponent squadron/);
    assert.equal(detail.data.active.blocks.find(b => b.id === "review").params.source, source);
    await assert.rejects(tools.inspect.call({ kind: "squadron", id: "b-squadron-1" }), error =>
      error.code === "INVALID_COMMAND" && !JSON.stringify(error).includes("Opponent squadron"));
  });
});
