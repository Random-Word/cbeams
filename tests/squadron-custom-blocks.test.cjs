"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { rm } = require("node:fs/promises");
const { randomUUID } = require("node:crypto");
const S = require("../system-model.js");
const Fleet = require("../fleet-intelligence.js");
const Play = require("../play-state.js");
const Boundary = require("../boundary-store.cjs");
const State = require("../boundary-state.cjs");
const Battle = require("../system-battle.js");
const { createFrameSampler } = require("../replay-frames.cjs");
const { runSquadronBlock } = require("../captain-doctrine.cjs");
const { Squadrons: SQ, SquadronSchema: Schema } = S;

const X = 2700000, Y = 500000;
const custom = (source, fields, params) => ({ id: "script", type: "custom", ...fields, params: { source, ...params } });
const configure = (w, mutation) => S.applyCommands(w, "a", { squadrons: [{ kind: "upsert", ...mutation }] }, { assess: false });
const squadron = w => w.squadrons.items[0];
function fixture(aFits, bFits = []) {
  const w = S.create(1573, 73, { budget: 35 });
  const deploy = (side, fits) => {
    const plan = S.observe(w, side).plan, template = plan.ships[0];
    const cost = fits.reduce((sum, modules) => sum + Object.entries(modules)
      .reduce((n, [type, count]) => n + S.COSTS[type] * count, 0), 0);
    const reserve = { drive: 35 - cost - S.COSTS.capture, capture: 1 };
    plan.speed = 0;
    plan.ships = [...fits, reserve].map((modules, i) => ({
      ...structuredClone(template), id: `${side}-${i + 1}`, name: `${side}-${i + 1}`, offset: i * 10, modules,
    }));
    S.deploy(w, side, plan);
  };
  deploy("a", aFits); deploy("b", bFits);
  const [a, b] = ["a", "b"].map(side => w.ships.filter(s => s.side === side).slice(0, -1));
  for (const [i, ship] of a.entries()) Object.assign(ship, { x: X - 600, y: Y + i * 25, vx: 0, vy: 0, layer: 0 });
  for (const [i, ship] of b.entries()) Object.assign(ship, { x: X, y: Y + i * 25, vx: 0, vy: 0, layer: 0 });
  function reset() {
    Fleet.settleBubbles(w);
    w.history = {}; w.moduleHistory = {};
    S.remember(w);
  }
  reset();
  return { w, a, b, reset };
}
function delivered(w, ship, id, fields = {}) {
  Fleet.receive(w, ship, {
    id: `${ship.id}:${id}:${w.time}`, kind: "contact", receiverLocal: true, originId: ship.id,
    sentAt: w.time, observedAt: w.time, data: { id, ownerId: ship.id, kind: "track", layer: 0, x: X, y: Y,
      vx: 0, vy: 0, epoch: w.time, measurementEpoch: w.time, deliveredAt: w.time, receivedAt: w.time,
      positionSigma: .3, velocitySigma: .01, observations: 4, ...fields },
  }, { at: w.time });
}
function review(w, at) {
  w.time = at;
  SQ.review(w, S, at, null, []);
  if (w.turnReport) w.turnReport.endTime = at;
}
const log = (world, suffix) => world.events.filter(e => e.type === `squadron-block-${suffix}`);
const startReport = w => { w.turnReport = { startTime: w.time, endTime: w.time,
  sides: Object.fromEntries(["a", "b"].map(side => [side, { counts: {}, ships: {}, notices: [], omittedNotices: 0 }])) }; };

test("custom geometry and systems compose with a playbook and yield to priority and keep", () => {
  const { w, a: [lead, escort] } = fixture([{ drive: 2, sensor: 1 }, { drive: 2, sensor: 1 }]);
  const source = `sq => {
    const orders = {};
    for (const m of sq.members)
      orders[m.id] = {flight:{mode:"waypoint", point:sq.offset(sq.leader, Math.PI/2, sq.params.gap)},
        sensor:m.isLeader ? sq.keep() : {active:true}};
    return {orders, state:{roleCount:sq.role("escort").length}};
  }`;
  configure(w, { playbook: "recon-net", leaderId: lead.id,
    members: [{ shipId: lead.id, role: "spotter" }, { shipId: escort.id, role: "escort" }],
    extraBlocks: [custom(source, {}, { config: { gap: 900 } })] });
  review(w, 0);
  assert.equal(escort.flight.mode, "waypoint");
  assert.equal(escort.flight.point.y, Y + 900);
  assert.equal(escort.systems.sensor.active, true);
  assert.equal(lead.systems.sensor.active, true);
  assert.equal(squadron(w).runtime.issued[lead.id].sensor, undefined);
  assert.deepEqual(squadron(w).runtime.customState.script, { roleCount: 1 });
  escort.inventory[0].hp *= .1;
  review(w, 5);
  assert.equal(squadron(w).runtime.issued[escort.id].flight.blockType, "withdraw-reposition");
  assert.equal(escort.systems.sensor.active, true, "Withdrawal arbitrates flight without stealing sensor intent.");
});

test("custom directives respect manual writes, captain flight lock, roles and light delay", () => {
  const { w, a: [lead, remote, locked, excluded], reset } = fixture(Array.from({ length: 4 }, () =>
    ({ drive: 1, laser: 1 })));
  const start = w.time = .5;
  remote.x -= 210000; reset();
  const source = `sq => {
    const orders = {};
    for (const m of sq.members) orders[m.id] = {flight:{mode:"escape", heading:0}, laser:{enabled:false}};
    return {orders, state:{locks:sq.members.map(m=>m.flightLocked), total:sq.allMembers.length}};
  }`;
  configure(w, { leaderId: lead.id, members: [lead, remote, locked, excluded].map((s, i) =>
    ({ shipId: s.id, role: i === 3 ? "screen" : "escort" })), blocks: [custom(source, { roles: ["escort"] })] });
  S.applyCommands(w, "a", { groups: [{ shipIds: [lead.id], systems: { laser: { enabled: true } },
    flight: { mode: "burn", heading: 0, power: .5, duration: 35 } }] }, { assess: false });
  S.installSquadronFlight(w, locked, { mode: "burn", heading: 0, power: .5, duration: 35, captainFlightLock: "until-pass" });
  review(w, start);
  assert.deepEqual(squadron(w).runtime.customState.script, { locks: [true, false, true], total: 4 });
  assert.equal(locked.flight.mode, "burn");
  assert.equal(locked.systems.laser.enabled, false);
  assert.equal(lead.systems.laser.enabled, true);
  assert.equal(lead.flight.mode, "burn");
  assert.equal(excluded.systems.laser.enabled, true);
  const [pending] = squadron(w).pendingDirectives;
  assert.equal(pending.shipId, remote.id);
  assert.equal(pending.deliverAt, start + .5 + Math.hypot(remote.x - lead.x, remote.y - lead.y) / S.RULES.lightSpeed);
  review(w, pending.deliverAt - .01);
  assert.equal(remote.systems.laser.enabled, true);
  review(w, pending.deliverAt);
  assert.equal(remote.systems.laser.enabled, false);
});

test("custom context exposes only delivered leader evidence; ineligible writes are atomic", () => {
  const { w, a: [lead, remote], b: [hidden], reset } = fixture([{ drive: 1, sensor: 1 }, { drive: 1, laser: 1 }],
    [{ drive: 1, deceiver: 1 }]);
  w.time = .5;
  remote.x -= 210000; reset();
  delivered(w, remote, "remote-only");
  delivered(w, lead, "leader-only");
  const source = `sq => ({state:{contacts:sq.contacts.map(c=>c.id), keys:Object.keys(sq.leader),
    target:sq.target?.id ?? null, count:sq.members.length}})`;
  configure(w, { leaderId: lead.id, members: [lead.id, remote.id],
    blocks: [custom(source, { roles: ["lead"] }), custom(`sq=>({orders:{[sq.leader.id]:{sensor:{active:false}},
      ["${hidden.id}"]:{laser:{enabled:false}}}, state:{wrong:true}})`, { id: "foreign" })] });
  review(w, .5);
  const state = squadron(w).runtime.customState.script;
  assert.deepEqual(state.contacts, ["leader-only"]);
  assert.equal(state.target, "leader-only");
  assert.equal(state.count, 1);
  assert.deepEqual(state.keys, ["id", "role", "isLeader", "layer", "x", "y", "vx", "vy", "speed", "linkStatus", "flightLocked",
    "damageFraction", "shieldFraction", "carrying", "has", "modules", "sensorHealth", "systems", "flightMode"]);
  assert.equal(squadron(w).runtime.customState.foreign, undefined);
  assert.equal(squadron(w).runtime.customErrors.foreign.code, "SQUADRON_BLOCK_OUTPUT");
  assert.equal(lead.systems.sensor.active, true);
});

test("custom salvo, phase changes and per-block state survive a boundary restore", async t => {
  const { w, a: [lead, striker] } = fixture([{ drive: 1, sensor: 1 }, { drive: 2, warhead: 1 }], [{ sensor: 1, drive: 1 }]);
  t.after(() => Battle.discard(w));
  const dir = `.test-work/custom-squadron-${randomUUID()}`;
  t.after(() => rm(dir, { recursive: true, force: true }));
  delivered(w, lead, "known-target");
  configure(w, { leaderId: lead.id, members: [lead.id, striker.id], reviewSeconds: 30,
    phases: [{ id: "inbound" }, { id: "egress" }],
    blocks: [custom(`sq => sq.state.count === undefined ?
      {salvo:{targetId:sq.target.id, shipIds:[sq.members[0].id], arriveAfterSeconds:85}, setPhase:"egress", state:{count:1}} :
      {state:{count:sq.state.count+1}}`, { roles: ["striker"] })] });
  await S.advance(w, 60);
  assert.equal(squadron(w).activePhase, "egress");
  assert.equal(squadron(w).runtime.salvo?.targetContactId, "known-target");
  assert.deepEqual(squadron(w).runtime.salvo.strikerIds, [striker.id]);
  assert.ok(squadron(w).runtime.customState.script.count > 1);
  const native = await S.exportRuntime(w), modules = await State.capture(w);
  const ref = await Boundary.writeSave(dir, { world: Battle.saveView(w, native), native, modules }, 1);
  const payload = await Boundary.restoreSave(dir, ref), restored = payload.world;
  t.after(() => Battle.discard(restored));
  SQ.restore(restored);
  await State.restore(restored, payload.modules);
  Fleet.settleBubbles(restored);
  await S.restoreRuntime(restored, payload.native);
  assert.deepEqual(squadron(restored), squadron(w));
  await S.advance(w, 60);
  await S.advance(restored, 60);
  assert.deepEqual(squadron(restored).runtime.customState, squadron(w).runtime.customState);
});

test("logs are bounded, private, deduplicated and absent from retained replay", () => {
  const { w, a: [lead] } = fixture([{ drive: 1 }]);
  startReport(w);
  configure(w, { members: [lead.id], reviewSeconds: 1, blocks: [custom(`sq => {
    if (sq.time <= 10) { sq.log("identical", "__" + "proto__"); return {log:{message:"changing "+sq.time,key:"__"+"proto__"}}; }
    return {log:{message:"private "+sq.time,key:"k"+sq.time}};
  }`)] });
  for (const at of [0, 1, 5, 10, 11, 12, 16, 21, 26, 31, 36]) review(w, at);
  assert.deepEqual(log(w, "log").map(e => e.at), [0, 11, 16, 21, 26, 31]);
  assert.equal(squadron(w).runtime.logState.lastByKey.__proto__.message, "identical");
  w.turn++;
  review(w, 40);
  assert.equal(log(w, "log").length, 7);
  for (const at of [50, 60, 70, 80, 90, 100, 110, 120, 130, 140, 150, 160, 170, 180, 190, 200, 210, 220, 230, 240]) {
    w.turn++;
    review(w, at);
  }
  assert.equal(Object.keys(squadron(w).runtime.logState.lastByKey).length, 16);
  assert.equal(Object.hasOwn(squadron(w).runtime.logState.lastByKey, "__proto__"), false);
  const own = S.observe(w, "a"), other = S.observe(w, "b");
  assert.equal(own.turnReport.counts["squadron-block-log"], 27);
  assert.doesNotMatch(JSON.stringify(other), /squadron-block-log|private 240/);
  const view = Play.commander(own), notices = Play.situation(view).notices.squadronNotices;
  assert.equal(notices.rows.at(-1).message, "private 240");
  assert.deepEqual(Play.inspect(view, { ...notices.inspect, since: 240 }).data.map(row => row.event.message), ["private 240"]);
  const frames = [], archiveEvents = [];
  createFrameSampler({ game: S, onFrame: row => frames.push(row), onEvent: e => archiveEvents.push(e) }).sample(w, true);
  assert.doesNotMatch(JSON.stringify({ frames, archiveEvents }), /squadron-block-log|private 240/);
});

test("changed directives bypass log spacing but not identical-message deduplication", () => {
  const { w, a: [lead] } = fixture([{ drive: 1, laser: 1 }]);
  configure(w, { members: [lead.id], reviewSeconds: 1, blocks: [custom(`sq => ({
    orders:{[sq.leader.id]:{laser:{enabled:sq.time>=2 && sq.time<3}}},
    log:{key:"posture", message:sq.time===0 ? "initial" : "posture changed"}
  })`)] });
  for (const at of [0, 1, 2, 3, 32, 301, 302]) review(w, at);
  assert.deepEqual(log(w, "log").map(({ at, changedOrders }) => [at, changedOrders]),
    [[0, true], [2, true], [302, false]]);
});

test("invalid outputs and exhausted scripts retain standing intents, recover, and emit one notice per signature", () => {
  const { w, a: [lead] } = fixture([{ drive: 1, laser: 1 }]);
  startReport(w);
  configure(w, { members: [lead.id], reviewSeconds: .5, blocks: [
    custom(`sq => {if (sq.time === 1) return null; sq.log("discarded"); while (true) {}}`, { priority: 90 }),
    custom(`sq => ({orders:{[sq.leader.id]:{laser:{enabled:false}}}, state:{x:Infinity}})`, { id: "invalid" }),
    { type: "focus-fire-cue", roles: ["*"], params: { holdFire: true } },
  ] });
  for (const at of [0, .5, 1, 1.5, 2]) {
    review(w, at);
    if (at === 1) assert.equal(squadron(w).runtime.customErrors.script, undefined);
  }
  assert.equal(lead.systems.laser.enabled, false);
  assert.equal(squadron(w).runtime.issued[lead.id].laser.blockType, "focus-fire-cue");
  assert.deepEqual(log(w, "error").map(e => e.code).sort(), ["BUDGET_EXCEEDED", "SQUADRON_BLOCK_OUTPUT"].sort());
  assert.equal(log(w, "log").length, 0);
  assert.equal(S.observe(w, "a").turnReport.counts["squadron-block-error"], 2);
  assert.equal(S.observe(w, "b").turnReport.counts["squadron-block-error"], undefined);
  const archived = [];
  createFrameSampler({ game: S, onFrame: row => archived.push(row), onEvent: e => archived.push(e) }).sample(w, true);
  assert.doesNotMatch(JSON.stringify(archived), /squadron-block-error|fuel budget exceeded/);
  configure(w, { id: squadron(w).id, blocks: Schema.patchBlocks(squadron(w).blocks,
    [{ id: "script", type: "custom", params: { source: "sq=>null" } }]) });
  assert.equal(squadron(w).runtime.customErrors.script, undefined);
  assert.ok(squadron(w).runtime.customErrors.invalid);
  const compact = SQ.ownView(w, "a")[0];
  assert.equal(compact.blocks[0].params.source, undefined);
  assert.equal(compact.blocks[0].params.name, "custom");
  assert.equal(Play.inspect(Play.commander(S.observe(w, "a")), { kind: "squadron", id: compact.id })
    .data.active.blocks[0].params.source, "sq=>null");
});

test("the deterministic meter bounds the whole squadron second and freezes member, config and state inputs", () => {
  const source = custom("sq=>{while(true){}}");
  const meter = {}, context = { time: 0, leader: { id: "own" }, state: { count: 1 }, params: { threshold: 1 } };
  for (let i = 0; i < 10; i++) assert.equal(runSquadronBlock(source, context, meter).error.field, "fuel");
  assert.equal(runSquadronBlock(custom("sq=>null"), context, meter).error.field, "fuelPerSecond");
  context.time = 1;
  assert.equal(runSquadronBlock(custom("sq=>null"), context, meter).value, null);
  for (const field of ["leader.id", "state.count", "params.threshold"]) {
    const result = runSquadronBlock(custom(`sq=>{sq.${field} = 99; return null}`), context, {});
    assert.equal(result.error.code, "SQUADRON_BLOCK_EXCEPTION");
  }
  assert.equal(runSquadronBlock(custom("sq=>{function f(){return f()}return f()}"), context, {}).error.field, "functionDepth");
  assert.deepEqual(context, { time: 1, leader: { id: "own" }, state: { count: 1 }, params: { threshold: 1 } });
});

test("schema enforces bounded config and stages only synchronous sandboxed source", () => {
  const { w, a: [lead] } = fixture([{ drive: 1 }]);
  const validate = block => SQ.validateMutations(w, "a", [{ kind: "upsert", members: [lead.id], blocks: [block] }]);
  for (const source of ["", "sq => {", "async sq => null", "sq => Date.now()", "sq => Math.random()", "sq => process.env",
    "sq => Object.getPrototypeOf(sq)"])
    assert.equal(validate(custom(source)).errors[0].path, "squadrons[0].blocks[0].params.source", source);
  for (const config of [[], { x: { y: { z: { w: {} } } } }, { x: "é".repeat(2050) },
    { x: { y: Infinity } }, JSON.parse('{"nested":{"__proto__":0}}')])
    assert.match(validate(custom("sq=>null", {}, { config })).errors[0].path, /params\.config/);
  assert.equal(validate(custom("sq=>null", {}, { config: { nested: [1, null, { x: true }] } })).ok, true);
  const badExtra = SQ.validateMutations(w, "a", [{ op: "upsert", members: [lead.id],
    playbook: "recon-net", extraBlocks: [custom("sq=>Date.now()")] }]);
  assert.equal(badExtra.errors[0].path, "squadrons[0].extraBlocks[0].params.source");
});

test("squadron escalation patches preserve source and reject invalid replacement syntax", async () => {
  const { w, a: [lead, wing] } = fixture([{ drive: 1 }, { drive: 1 }]);
  const source = "sq=>({state:{gap:sq.params.gap}})";
  configure(w, { leaderId: lead.id, members: [lead.id, wing.id], escalation: "captain",
    blocks: [custom(source, {}, { config: { gap: 120 } })] });
  lead.alive = false;
  for (const module of lead.inventory) module.hp = 0;
  let jobs = 0;
  await SQ.review(w, S, 0, null, [], async job => {
    jobs++;
    const patch = params => ({ patchBlocks: [{ id: "script", type: "custom", params }] });
    assert.throws(() => job.prepare(patch({ source: "sq=>{" })), { path: "decision.patchBlocks[0].params.source" });
    const { config } = job.prepare(patch({ config: { gap: 180 } }));
    return { status: "applied", config };
  });
  assert.equal(jobs, 1);
  assert.equal(squadron(w).blocks[0].params.source, source);
  assert.deepEqual(squadron(w).runtime.customState.script, { gap: 180 });
});
