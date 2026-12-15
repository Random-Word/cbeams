"use strict";
const { replaceDeliveredContacts } = require("./helpers/delivered-contact.cjs");
const test = require("node:test"), assert = require("node:assert/strict");
const D = require("../captain-doctrine.cjs"), S = require("../system-model.js");
const C = require("../captain-model.js"), Orders = require("../captain-orders.js");
const Commands = require("../play-commands.js"), Law = require("../spectral-law.js"), Play = require("../play-state.js");
const { flightResponse } = require("../mission-ledger.cjs");
const SHIELDS = `(s) => {
  const targets = s.contacts.filter(c => c.layer === s.own.layer && c.ranged && c.age <= 30 && c.has("laser"))
    .sort((a,b) => a.range - b.range);
  return s.merge(s.modules("shield").map((m,i) => targets[i] ? m.aim(targets[i], {width:.2}) : {}));
}`;
function track(id, x = 500, y = 0, band = "laser") {
  const snr = Array(Law.BAND_COUNT).fill(0), index = Law.bandOf(band);
  snr[index] = 15;
  return { id, kind: "track", layer: 2, x, y, vx: -1, vy: 0, epoch: 0, measurementEpoch: 0,
    deliveredAt: 0, observations: 10, positionSigma: .1, velocitySigma: .01,
    bands: Law.fuseBands(null, { snr, present: 1 << index, theta: 3 }, 0, 16) };
}
function fixture(source = SHIELDS, extra = {}, rulesVersion = 21, extraModules = {}) {
  const w = S.create(1573, 12, { rulesVersion });
  for (const side of ["a", "b"]) {
    const plan = S.initialPlan(side, w.entryBearings[side], w.arrival);
    plan.speed = 0; plan.ships = plan.ships.slice(0, 1);
    plan.ships[0].modules = { drive: 2, shield: 3, laser: 1, sensor: 2, capture: 1, ...extraModules };
    S.deploy(w, side, plan);
  }
  const ship = w.ships[0];
  for (const [i, s] of w.ships.entries()) Object.assign(s, { x: i * 100000, y: 0, vx: 0, vy: 0, layer: 2 });
  const program = Orders.compile({ doctrine: "defend", doctrines: [{ id: "defend", source }], ...extra }, ship);
  C.assign(ship, program, 0);
  const packet = () => ({ ...C.observation(w, S, ship), standingOrders: program });
  const runtime = Object.assign(C.createRuntime({ strategy: C.algorithms }), { turn: 0 });
  const review = async at => { w.time = at; await C.review(w, S, runtime); };
  return { w, ship, program, packet, runtime, review };
}
const doctrineLogs = w => w.events.filter(e => e.type === "captain-doctrine-log");
function startReport(w) {
  w.turnReport = { startTime: w.time, endTime: w.time, sides: Object.fromEntries(["a", "b"].map(side =>
    [side, { counts: {}, ships: {}, notices: [], omittedNotices: 0 }])) };
}
test("doctrine logging normalizes and strips metadata, and still meters calls over the two-entry limit", () => {
  const { packet } = fixture(), view = packet();
  const message = "m".repeat(180), key = "k".repeat(60);
  const source = `s=>{s.log(null);s.log("   ");s.log(" ${message} ", " ${key} ");s.log(" hold ");s.log("discarded");
    return {log:"also discarded", systems:{laser:{enabled:false}}}}`;
  const first = D.run({ id: "log", source }, view, null, patch => assert.deepEqual(patch, { systems: { laser: { enabled: false } } }));
  assert.deepEqual(first.logs, [{ key: key.slice(0, 48), message: message.slice(0, 160) }, { key: "hold", message: "hold" }]);
  assert.deepEqual(D.run({ id: "log", source }, view), first);
  assert.deepEqual(D.run({ id: "patch-log", source: `s=>({log:{message:" Rest ",key:" "}})` }, view).logs,
    [{ key: "Rest", message: "Rest" }]);
  for (const log of ["17", "{}", "{message:s.hold}", "[]"]) {
    const result = D.run({ id: "bad-log", source: `s=>({log:${log}})` }, view);
    assert.deepEqual(result.patch, {});
    assert.deepEqual(result.logs, []);
  }
  for (const source of [
    `s=>{s.log("first");s.log("second");s.log("${message}");return s.hold()}`,
    `s=>{const log=s.log;log("message","${key}");return s.hold()}`,
    `s=>({log:"${message}"})`,
  ]) {
    const result = D.run({ id: "fuel-log", source, fuel: 50 }, view);
    assert.equal(result.error.code, "BUDGET_EXCEEDED");
    assert.equal(result.fuel, 50);
    assert.deepEqual(result.logs, []);
  }
});
test("doctrine notes on holds and applied patches reach only own-side turn and officer views", async () => {
  const f = fixture(`s=>{if(s.time===0){s.log(" Deferred shot ", " roe ");return s.hold()}
    return {systems:{laser:{enabled:false}},log:" Holding fire "}}`, { reviewSeconds: 5 });
  startReport(f.w);
  for (const at of [0, 5, 10]) {
    await f.review(at);
    f.w.turnReport.endTime = at;
  }
  const logs = doctrineLogs(f.w), own = S.observe(f.w, "a"), other = S.observe(f.w, "b");
  assert.deepEqual(logs.map(({ at, key, message, changedOrders }) => [at, key, message, changedOrders]),
    [[0, "roe", "Deferred shot", false], [5, "Holding fire", "Holding fire", true]]);
  assert.equal(f.ship.systems.laser.enabled, false);
  assert.deepEqual(f.ship.captain.doctrineState.lastPatch, { systems: { laser: { enabled: false } } });
  assert.deepEqual(own.turnReport.notices.filter(e => e.type === "captain-doctrine-log"), logs);
  const activity = own.turnReport.captainActivity[f.ship.id];
  assert.deepEqual(activity.entries.filter(e => e.source === "doctrine:log").map(({ status, ...entry }) => {
    assert.equal(status, null);
    return entry;
  }), logs.map(e => ({ at: e.at, ...e.activity })));
  assert.equal(activity.intervention, undefined);
  const view = Play.commander(own), notices = Play.situation(view).notices;
  assert.deepEqual(notices.doctrineLogs.rows.map(row => row.message), ["Deferred shot", "Holding fire"]);
  assert.deepEqual(Play.inspect(view, notices.doctrineLogs.inspect).data.map(row => row.event), logs);
  assert.deepEqual(Play.decisionTurnBrief(view).history.doctrineLogs, notices.doctrineLogs);
  assert.ok(notices.warnings.every(row => row.type !== "captain-doctrine-log"));
  for (const [kind, facet] of [["officers", "trace"], ["ship", "doctrine"]]) {
    const inspect = { kind, id: f.ship.id, facet };
    for (const privateView of [view, Play.captain(f.packet())]) {
      const page = Play.inspect(privateView, { kind, facet });
      const rows = page.history ? Play.inspect(privateView, page.history).data : page.data;
      assert.deepEqual(rows.filter(e => e.record === "doctrine-log").map(e => e.message), ["Holding fire", "Deferred shot"]);
    }
    assert.throws(() => Play.inspect(Play.commander(other), inspect));
  }
  assert.equal(JSON.stringify(other).includes("Deferred shot"), false);
  assert.equal(other.events.some(e => e.type === "captain-doctrine-log"), false);
  assert.equal(other.turnReport.notices.some(e => e.type === "captain-doctrine-log"), false);
  const { createFrameSampler } = require("../replay-frames.cjs");
  const frames = [], archiveEvents = [];
  createFrameSampler({ game: S, onFrame: row => frames.push(row), onEvent: e => archiveEvents.push(e) }).sample(f.w, true);
  assert.equal(archiveEvents.some(e => e.type === "captain-doctrine-log"), false);
  assert.equal(JSON.stringify(frames).includes("Deferred shot"), false);
});
test("doctrine notes deduplicate across reviews and permit changed messages early only for applied orders", async () => {
  const f = fixture(`s=>({ systems:{laser:{enabled:s.time===10}}, log:{
    key:"range", message:s.time===15?"range 10":"range "+s.time } })`, { reviewSeconds: 5 });
  for (const at of [0, 5, 10, 15, 20, 40]) await f.review(at);
  assert.deepEqual(doctrineLogs(f.w).map(e => [e.at, e.message, e.changedOrders]),
    [[0, "range 0", true], [10, "range 10", true], [40, "range 40", false]]);
});
test("doctrine logging spaces holds, caps each hull turn and evicts the oldest key", async () => {
  const f = fixture(`s=>{s.log("first "+s.time);s.log("second "+s.time);return s.hold()}`, { reviewSeconds: 5 });
  for (let at = 0; at <= 35; at += 5) await f.review(at);
  const ledger = f.ship.captain.doctrineState.logState;
  assert.deepEqual(doctrineLogs(f.w).map(e => e.message), [0, 5, 10, 15, 20, 25].map(at => `first ${at}`));
  assert.equal(ledger.windowCount, 6);
  assert.equal(ledger.windowSuppressed, 4);
  for (const start of [40, 70]) {
    f.w.turn++;
    for (let at = start; at < start + 30; at += 5) await f.review(at);
  }
  assert.equal(ledger.turn, f.w.turn);
  assert.equal(ledger.windowSuppressed, 0);
  assert.equal(doctrineLogs(f.w).length, 18);
  assert.equal(Object.keys(ledger.lastByKey).length, 16);
  assert.equal(Object.hasOwn(ledger.lastByKey, "first 5"), false);
  assert.equal(Object.hasOwn(ledger.lastByKey, "first 10"), true);
  C.assign(f.ship, Orders.compile({ doctrine: "second", doctrines: [{ id: "second", source: `s=>({log:"new"})` }] }, f.ship), 100);
  await f.review(100);
  const replacement = f.ship.captain.doctrineState.logState;
  assert.deepEqual(replacement.lastByKey, {});
  assert.equal(replacement.windowSuppressed, 1, "reinstalling does not renew the hull's turn quota");
});
test("doctrine dry runs and preview are silent, and logging does not invalidate unchanged inputs", async () => {
  const f = fixture(`s=>{s.log("Dry run is private");return {log:"also private"}}`, { reviewSeconds: 5 });
  startReport(f.w);
  const command = C.commandFor(f.ship.id, { captain: f.program });
  S.validateCommands(f.w, "a", command, { assess: false });
  assert.equal(JSON.stringify(S.preview(f.w, "a", command, { horizon: 60 })).includes("Dry run is private"), false);
  assert.deepEqual(doctrineLogs(f.w), []);
  assert.equal(f.ship.captain.doctrineState.logState, undefined);
  D.evaluationMode(f.w, "evaluate-only");
  await f.review(0);
  assert.deepEqual(doctrineLogs(f.w), []);
  assert.equal(f.ship.captain.doctrineState.logState, undefined);
  const active = fixture(`s=>{s.log("Memoized");return s.hold()}`, { reviewSeconds: 5 });
  await active.review(0);
  active.w.turn++;
  await active.review(305);
  assert.equal(active.ship.captain.doctrineState.lastAt, 0);
  assert.equal(active.ship.captain.doctrineState.logState.windowCount, 0);
  assert.equal(doctrineLogs(active.w).length, 1, "dedup already expired, but unchanged inputs skip execution");
});
test("boundary saves restore doctrine log state and deduplication across turns", async t => {
  const f = fixture(`s=>{s.time;return {log:{message:"Waiting for range",key:"toString"}}}`, { reviewSeconds: 5 });
  await f.review(0);
  const ledger = f.ship.captain.doctrineState.logState;
  assert.deepEqual(JSON.parse(JSON.stringify(ledger)), ledger);
  const { saveView } = require("../system-battle.js");
  const { world } = await roundTrip(t, saveView(f.w, null));
  const ship = world.ships.find(s => s.id === f.ship.id);
  assert.deepEqual(ship.captain.doctrineState.logState, ledger);
  const runtime = Object.assign(C.createRuntime({ strategy: C.algorithms }), { turn: ++world.turn });
  world.time = 60;
  await C.review(world, S, runtime);
  assert.deepEqual(doctrineLogs(world).map(e => e.at), [0]);
  assert.equal(ship.captain.doctrineState.logState.windowCount, 0);
  world.time = 300;
  await C.review(world, S, runtime);
  assert.deepEqual(doctrineLogs(world).map(e => e.at), [0, 300]);
});
test("user shield doctrine assigns operational shields to closest delivered laser-band estimates, not bearings/hidden truth", () => {
  const f = fixture(), packet = f.packet(), shields = f.ship.inventory.filter(m => m.type === "shield");
  packet.own.inventory.find(m => m.id === shields[2].id).hp = 0;
  packet.contacts = [track("far", 900), track("near", 0, 100), track("middle", -300),
    track("no-laser", 1, 0, "sensor"), { ...track("unranged"), kind: "bearing", bearing: -.6 },
    { ...track("undelivered"), deliveredAt: 100 }, { ...track("other-layer", 1), layer: 1 }];
  const before = structuredClone(packet), result = D.run(f.program.doctrines[0], packet);
  assert.equal(result.error, undefined);
  assert.deepEqual(result.patch.moduleMissions, {
    [shields[0].id]: { mode: "fixed", heading: Math.PI / 2, width: .2 },
    [shields[1].id]: { mode: "fixed", heading: Math.PI, width: .2 },
  });
  assert.deepEqual(packet, before);
  assert.ok(result.fuel < D.DEFAULT_FUEL);
  packet.time = 100;
  assert.deepEqual(D.run(f.program.doctrines[0], packet).patch, {});
});
test("fuel meters every loop, function entry, callbacks, recursion and native lengths deterministically", () => {
  const packet = fixture().packet();
  for (const source of [
    "s=>{while(true){}}", "s=>{for(;;);}", "s=>{do {} while(true)}",
    "s=>{function again(){return again()}return again()}",
    "s=>{const f=()=>f();return [1,2].map(f)}",
    "s=>{for(let x of [1]) while(true) {}}",
    "s=>{try {while(true){}} catch(e) {} return {}}",
    's=>({systems:{laser:{enabled:"x".repeat(1000000000)}}})',
    "s=>Array.from({length:1000000000},()=>({}))", "s=>Array(1000000000)",
    "s=>{const a=[1];a.push(a,a,a);return a.flat(1000000)}",
    's=>{let text="x";for(let i=0;i<1000;i++)text+=text;return {}}',
    's=>{const a={text:"x"};for(let i=0;i<1000;i++)a.text+=a.text;return {}}',
    's=>{let text="x";for(let i=0;i<1000;i++)text=`${text}${text}`;return {}}',
  ]) {
    const a = D.run({ id: "fuel", source, fuel: 80 }, packet);
    const b = D.run({ id: "fuel", source, fuel: 80 }, packet);
    assert.equal(a.error?.code, "BUDGET_EXCEEDED", source);
    assert.equal(a.error.field, "fuel");
    assert.equal(a.fuel, 80);
    assert.deepEqual(a, b);
  }
  for (const source of ["s=>{let i=0;while(i++<2);return {}}",
    "s=>{for(let i=0;i<2;i++) if(i) continue;return {}}",
    "s=>{for(const k in {a:1,b:2}) {}return {}}",
    "function(s){return [1,2].reduce((a,b)=>a+b,0)>0?{}:null}",
    "s => s.own.captureTarget?.status ? {} : s.hold()",
    's=>{let x="a";x+="b";return `${x}-2`==="ab-2"?{}:false}',
    "s=>{const a={x:1};let calls=0;const at=()=>{calls++;return a;};at().x+=2;return calls===1&&a.x===3?{}:false}"])
    assert.deepEqual(D.run({ id: "finite", source }, packet).patch, {}, source);
  const recursion = D.run({ id:"depth", source:"s=>{function f(){return f()}return f()}",fuel:10000 },packet);
  assert.equal(recursion.error.code,"BUDGET_EXCEEDED");
  assert.equal(recursion.error.field,"functionDepth"); assert.equal(recursion.error.functionDepthBudget,64);
  const large=fixture().packet();
  large.contacts=Array.from({length:200},(_,i)=>track("many-"+i));
  large.own.flight={points:Array.from({length:200},()=>({x:1,y:2}))};
  for(const source of ["s=>{s.contacts[0];return {}}","s=>{s.own.flight;return {}}"]) {
    const definition={id:"projection",source,fuel:80};
    assert.equal(D.run(definition,large).error.code,"BUDGET_EXCEEDED");
    assert.deepEqual(D.run(definition,large),D.run(definition,large));
  }
  assert.deepEqual(D.run({id:"unread",source:"s=>s.hold()",fuel:80},large).patch,{});
  assert.equal(D.run({id:"spread",source:"s=>{let o={};for(let i=0;i<20;i++)o={...o,[i]:i};return {}}",fuel:80},large).error.code,"BUDGET_EXCEEDED");
});
test("lazy facets skip unused state without reusing stale time, own kinematics or hardware", () => {
  const f=fixture(),packet=f.packet();
  for(const key of ["bodies","public","intelligence"])
    Object.defineProperty(packet,key,{get(){throw Error("unused "+key);}});
  Object.defineProperty(packet.own,"flight",{get(){throw Error("unused flight");}});
  packet.contacts=[track("received",500,0)];
  const definition=f.program.doctrines[0],shield=packet.own.inventory.find(m=>m.type==="shield");
  assert.equal(D.run(definition,packet).patch.moduleMissions[shield.id].heading,0);
  packet.time=10;packet.own.y=100;
  assert.ok(D.run(definition,packet).patch.moduleMissions[shield.id].heading<0);
  packet.time=100;
  assert.deepEqual(D.run(definition,packet).patch,{});
  packet.time=0;shield.hp=0;
  assert.equal(D.run(definition,packet).patch.moduleMissions?.[shield.id],undefined);
  const contact=D.buildView(packet).contacts[0];
  assert.equal(contact.has("laser"),contact.bands.laser.confidence>=.5);
  assert.ok(Object.isFrozen(contact.bands)&&Object.isFrozen(contact.bands.laser));
});
test("doctrine globals are deterministic, data is frozen, and only explicit packet fields enter the view", () => {
  const f = fixture(), p = f.packet();
  p.hiddenWorld = f.w; p.own.hiddenSecret = "not observable"; p.contacts = [{ ...track("local"), truthId: "secret" }];
  p.bodies[0].hiddenOccupancy = ["secret"];
  const view = D.buildView(p);
  assert.ok(Object.isFrozen(view) && Object.isFrozen(view.own) && Object.isFrozen(view.inventory[0].settings));
  assert.equal(view.own.hiddenSecret, undefined);
  assert.equal(view.contacts[0].truthId, undefined);
  assert.equal(view.bodies[0].hiddenOccupancy, undefined);
  for (const source of ["s=>require('node:fs')", "s=>Date.now()", "s=>Math.random()", "s=>process", "s=>globalThis",
    "s=>setTimeout(()=>{},1)", "async s=>({})", "s=>new Array(1)", "s=>/x/.test('x')"])
    assert.throws(() => D.compile(source), e => e.code === "CAPTAIN_DOCTRINE_COMPILE", source);
  assert.match(D.run({ id: "write", source: "s=>{s.own.x=99;return {}}" }, p).error.code, /EXCEPTION/);
  const bearing = { ...track("bearing"), kind: "bearing", bearing: .8 };
  p.contacts = [bearing];
  const c = D.buildView(p).contacts[0];
  assert.deepEqual([c.range, c.pose, c.closing, c.tca], [null, null, null, null]);
});
test("runtime errors retain standing orders and appear in own captain packet, commander situation and complete turn report", async () => {
  const f = fixture("s=>{while(true){}}");
  const prior = structuredClone(f.ship.systems);
  f.w.turnReport = { startTime: 0, endTime: 0, sides: Object.fromEntries(["a", "b"].map(side =>
    [side, { counts: {}, ships: {}, notices: [], omittedNotices: 0 }])) };
  await f.review(0);
  assert.deepEqual(f.ship.systems, prior);
  const d = f.ship.captain.doctrineState.error;
  assert.equal(d.code, "BUDGET_EXCEEDED"); assert.equal(d.shipId, f.ship.id);
  assert.equal(d.programId, "defend"); assert.equal(d.budget, 2000); assert.match(d.recovery, /validate_draft/);
  assert.deepEqual(f.packet().own.doctrineState.error, d);
  const own = S.observe(f.w, "a"), other = S.observe(f.w, "b");
  assert.deepEqual(Play.situation(Play.commander(own)).notices.doctrineErrors.rows[0], d);
  assert.equal(own.turnReport.captainAttention[f.ship.id].diagnostic.programId, "defend");
  assert.equal(JSON.stringify(other).includes("BUDGET_EXCEEDED"), false);
});
test("doctrine output is recomputed in replay; quiet restores exact prior fields and newer commander edits survive", async () => {
  const f = fixture("s=>s.time<10?s.merge(s.modules('shield').map(m=>m.aim(.6,{width:.2}))):s.hold()");
  const original = f.ship.inventory.filter(m => m.type === "shield").map(m => Commands.moduleSettings(f.ship, m));
  const before = S.clone(f.w);
  await f.review(0); await f.review(5);
  assert.equal(f.ship.inventory.find(m => m.type === "shield").mission.heading, .6);
  const shield = f.ship.inventory.find(m => m.type === "shield");
  S.applyCommands(f.w, "a", { groups: [{ shipIds: [f.ship.id], moduleMissions: { [shield.id]: { heading: 1 } } }] }, { assess: false });
  await f.review(10);
  const settings = f.ship.inventory.filter(m => m.type === "shield").map(m => Commands.moduleSettings(f.ship, m));
  assert.equal(settings[0].heading, 1);
  assert.deepEqual(settings.slice(1), original.slice(1));
  const live = fixture("s=>s.time<10?s.merge(s.modules('shield').map(m=>m.aim(.6,{width:.2}))):s.hold()");
  const initial = S.clone(live.w);
  for (const at of [0, 5, 10]) await live.review(at);
  const replayRuntime = Object.assign(C.createRuntime({ replay: true, entries: S.clone(live.runtime.entries) }), { turn: 0 });
  for (const at of [0, 5, 10]) { initial.time = at; await C.review(initial, S, replayRuntime); }
  assert.deepEqual(initial, live.w);
  assert.ok(before.ships[0].captain.program.doctrines);
});
test("temporary pointing and width restore native laser priorities and hull and group focus clamps", async () => {
  const f = fixture(`s=>s.time<10?{systems:{
    laser:{mode:'track',targetId:s.time<5?'cue-1':'cue-2'},sensor:{width:.3}}}:{}`, { reviewSeconds: 5 });
  const { ship } = f;
  const laser = ship.inventory.find(m => m.type === "laser"), sensors = ship.inventory.filter(m => m.type === "sensor");
  const groups = sensors.map((m, i) => ({ id: `sensor-${i}`, name: `Sensor ${i}`, moduleIds: [m.id],
    mode: "fixed", heading: 0, active: true, width: 1, focusWidth: .5 + i * .1, policy: "coverage" }));
  S.applySystemPatch(f.w, ship, { systems: {
    laser: { mode: "track", targetId: "primary", targetIds: ["primary", "secondary"] },
    sensor: { width: 1, focusWidth: .7, groups },
  }, moduleMissions: { [laser.id]: { targetId: "module-primary", targetIds: ["module-primary", "module-secondary"] } } });
  for (const [at, id] of [[0, "cue-1"], [5, "cue-2"]]) {
    await f.review(at);
    for (const settings of [ship.systems.laser, laser.mission]) {
      assert.equal(settings.targetId, id);
      assert.equal(settings.targetIds, null);
    }
    assert.equal(ship.systems.sensor.focusWidth, .3);
    assert.deepEqual(ship.systems.sensor.groups.map(g => g.focusWidth), [.3, .3]);
  }
  await f.review(10);
  assert.deepEqual(ship.systems.laser.targetIds, ["primary", "secondary"]);
  assert.deepEqual(laser.mission.targetIds, ["module-primary", "module-secondary"]);
  assert.equal(ship.systems.sensor.focusWidth, .7);
  assert.deepEqual(ship.systems.sensor.groups, groups);
});
test("commander laser retarget and task-group focus survive doctrine expiry", async () => {
  const f = fixture(`s=>s.time<10?{systems:{
    laser:{mode:'track',targetId:'cue'},sensor:{width:.3}}}:{}`, { reviewSeconds: 5 });
  const { ship } = f, sensors = ship.inventory.filter(m => m.type === "sensor"), laser = ship.inventory.find(m => m.type === "laser");
  const groups = sensors.map((m, i) => ({ id: `sensor-${i}`, name: `Sensor ${i}`, moduleIds: [m.id],
    mode: "fixed", heading: 0, active: true, width: 1, focusWidth: i ? .6 : .5, policy: "coverage" }));
  S.applySystemPatch(f.w, ship, { systems: {
    laser: { mode: "track", targetId: "a", targetIds: ["a", "b"] }, sensor: { width: 1, focusWidth: .7, groups },
  } });
  await f.review(0);
  assert.equal(ship.systems.sensor.focusWidth, .3);
  assert.deepEqual(ship.systems.sensor.groups.map(g => g.focusWidth), [.3, .3]);
  assert.equal(ship.systems.laser.targetIds, null);
  const Fleet = require("../fleet-intelligence.js");
  Fleet.ensure(ship).contacts.commander = Fleet.storeRecord(track("commander"));
  const commanderGroups = groups.map((g, i) => i ? g : { ...g, focusWidth: .1 });
  S.applyCommands(f.w, "a", { groups: [{ shipIds: [ship.id], systems: {
    laser: { mode: "track", targetId: "commander" }, sensor: { groups: commanderGroups },
  } }] },
    { assess: false, diagnostics: false });
  await f.review(10);
  for (const settings of [ship.systems.laser, laser.mission]) {
    assert.equal(settings.targetId, "commander");
    assert.equal(settings.targetIds, null);
  }
  assert.equal(ship.systems.sensor.width, 1);
  assert.equal(ship.systems.sensor.focusWidth, .7);
  assert.deepEqual(ship.systems.sensor.groups, commanderGroups);
});
test("widening a doctrine sensor derives focus from the displaced hull and group settings", async () => {
  const f = fixture(`s=>({systems:{sensor:{width:s.time<5?.3:.9}}})`, { reviewSeconds: 5 });
  const sensors = f.ship.inventory.filter(m => m.type === "sensor");
  const groups = [{ id: "pair", name: "Pair", moduleIds: sensors.map(m => m.id), mode: "fixed",
    heading: 0, active: true, width: 1, focusWidth: .6, policy: "coverage" }];
  S.applySystemPatch(f.w, f.ship, { systems: { sensor: { width: 1, focusWidth: .7, groups } } });
  await f.review(0);
  assert.equal(f.ship.systems.sensor.focusWidth, .3);
  assert.equal(f.ship.systems.sensor.groups[0].focusWidth, .3);
  await f.review(5);
  assert.equal(f.ship.systems.sensor.focusWidth, .7);
  assert.equal(f.ship.systems.sensor.groups[0].focusWidth, .6);
});
test("expiry restores nullable deception bands after a boundary save and restore", async t => {
  const f = fixture(`s=>s.time<5?{systems:{deceiver:{concealBands:['drive'],projectBands:['laser']}}}:{}`,
    { reviewSeconds: 5 }, 21, { deceiver: 1 });
  S.applySystemPatch(f.w, f.ship, { systems: { deceiver: { effect: "conceal", concealBands: null, projectBands: null } } });
  await f.review(0);
  assert.deepEqual(f.ship.systems.deceiver.concealBands, ["drive"]);
  assert.deepEqual(f.ship.systems.deceiver.projectBands, ["laser"]);
  const fs = require("node:fs/promises"), path = require("node:path"), { randomUUID } = require("node:crypto");
  const { writeSave, restoreSave } = require("../boundary-store.cjs");
  const { saveView } = require("../system-battle.js");
  const dir = path.join(__dirname, `.doctrine-save-${randomUUID()}`);
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const saved = await writeSave(dir, { world: saveView(f.w, null), native: null }, 1);
  const { world } = await restoreSave(dir, saved);
  world.time = 5;
  await C.review(world, S, f.runtime);
  assert.equal(world.ships[0].systems.deceiver.concealBands, null);
  assert.equal(world.ships[0].systems.deceiver.projectBands, null);
});
test("response recovery reveals the base after the covered doctrine expires", async () => {
  const f = fixture(`s=>s.time<5?{systems:{laser:{enabled:false}}}:{}`, { reviewSeconds: 5,
    responses: [{ id: "return-fire", when: "damage", minHpLoss: 1, description: "Return fire temporarily.",
      orders: { systems: { laser: { enabled: true } } },
      revert: { afterSeconds: 10, quiet: "damage", restore: "pre-response" } }] });
  const laser = f.ship.inventory.find(m => m.type === "laser");
  await f.review(0);
  assert.equal(laser.mission.enabled, false);
  f.ship.inventory.find(m => m.type === "drive").hp -= 1;
  await f.review(1);
  assert.equal(laser.mission.enabled, true);
  assert.equal(laser.missionOwners.enabled.id, "return-fire");
  await f.review(5);
  assert.equal(laser.missionOwners.enabled.id, "return-fire");
  await f.review(11);
  assert.equal(f.ship.captainReview.responses["return-fire"].revertedAt, 11);
  assert.equal(f.ship.systems.laser.enabled, true);
  assert.equal(laser.mission.enabled, true);
  assert.equal(laser.missionOwners?.enabled?.id, undefined);
});
test("after a save, evasion ending at t=9 never resurrects the doctrine burn that expired at t=5", async t => {
  const f = fixture(`s=>s.time<5?{flight:{mode:"burn",heading:0,power:.2,duration:20}}:{}`,
    { reviewSeconds: 5, preset: "payload-defense",
      params: { band: "any", uncertaintySigma: 3, laser: false, shield: false, evade: true, evadeSeconds: 6, allowFlightChange: true } });
  await f.review(0);
  assert.equal(f.ship.flightOwner.id, "$doctrine:defend");
  replaceDeliveredContacts(f.w, "a", [{
    ...track("payload", 50, 0, "warhead"), ownerId: f.ship.id, vx: -10,
    measurementEpoch: 3, epoch: 3, deliveredAt: 3,
  }]);
  await f.review(3);
  assert.equal(f.ship.flight.startedAt, 3, JSON.stringify(f.ship.captain.trace));
  assert.equal(flightResponse(f.ship, "evasion").expiry.at, 9);
  const { world } = await roundTrip(t, f.w);
  const ship = world.ships[0];
  world.time = 5;
  await C.review(world, S, f.runtime);
  assert.equal(ship.flight.startedAt, 3, "buried retirement must not reset the evasion");
  world.time = 9;
  await C.review(world, S, f.runtime);
  assert.equal(ship.flight.mode, "coast");
  assert.equal(ship.flightLayers, undefined);
});
function withdrawals(extraModules) {
  const response = (id, when, seconds) => ({ id, when, description: "Withdraw temporarily.", orders: {},
    escape: { alternatives: [{ from: "bearing:incoming", offset: Math.PI / 2, seconds },
      { from: "nearestContact", offset: Math.PI, seconds }], sustainSeconds: 10, return: { quietSeconds: 30, maxAwaySeconds: 30 } } });
  const f = fixture(`s=>({})`, { reviewSeconds: 5, responses: [
    { ...response("first", "damage", 10), minHpLoss: 1 }, response("second", "incoming-beams", 7),
  ] }, 21, extraModules);
  const fire = at => {
    f.w.time = at;
    replaceDeliveredContacts(f.w, "a", [{ ...track("new-pressure", -500), ownerId: f.ship.id, vx: 1, epoch: at, measurementEpoch: at, deliveredAt: at }]);
    S.record(f.w, "combat-light-received", {
      time: at, side: f.ship.side, shipId: f.ship.id, incidenceBearing: Math.PI, incidenceBearingSigma: .01, energy: 1,
    });
  };
  const damage = () => {
    f.ship.inventory.find(m => m.type === "sensor").hp -= 2;
    replaceDeliveredContacts(f.w, "a", [{ ...track("pressure", 500), ownerId: f.ship.id }]);
  };
  return { ...f, fire, damage };
}
test("overlapping withdrawals retain independent 30-second limits across restore", async t => {
  const f = withdrawals();
  const base = f.ship.flight;
  await f.review(0);
  f.damage(); await f.review(1);
  assert.equal(flightResponse(f.ship, "withdrawal", "first")?.expiry.at, 31, JSON.stringify(f.ship.captain.trace));
  f.fire(3); await f.review(3);
  assert.equal(flightResponse(f.ship, "withdrawal", "second")?.expiry.at, 33,
    JSON.stringify(f.ship.captain.trace.entries.map(({ id, at, status, reason }) => [id, at, status, reason])));
  assert.equal(flightResponse(f.ship, "withdrawal", "first").expiry.at, 31);
  const { world } = await roundTrip(t, f.w), ship = world.ships.find(s => s.id === f.ship.id);
  assert.deepEqual(world, f.w);
  world.time = 31;
  await C.review(world, S, f.runtime);
  assert.equal(flightResponse(ship, "withdrawal", "first"), undefined);
  assert.equal(ship.flight.startedAt, 3, "Retiring a buried withdrawal does not restart the other.");
  world.time = 41;
  await C.review(world, S, f.runtime);
  assert.deepEqual(ship.flight, base);
  assert.equal(flightResponse(ship, "withdrawal"), undefined);
});
test("a withdrawal retires on drive loss and cannot resume when drives are restored", async () => {
  const f = withdrawals(), base = f.ship.flight;
  await f.review(0);
  f.damage(); await f.review(1);
  assert.ok(flightResponse(f.ship, "withdrawal"), JSON.stringify(f.ship.captain.trace));
  const drives = f.ship.inventory.filter(m => m.type === "drive"), hp = drives.map(m => m.hp);
  for (const m of drives) m.hp = 0;
  await f.review(3);
  assert.deepEqual(f.ship.flight, base);
  assert.equal(flightResponse(f.ship, "withdrawal"), undefined);
  drives.forEach((m, i) => { m.hp = hp[i]; });
  await f.review(7);
  await f.review(41);
  assert.deepEqual(f.ship.flight, base);
  assert.equal(f.ship.flightLayers, undefined);
});
test("hardware revalidates an unchanged cached doctrine and retires a burn with no propulsion", async () => {
  const f = fixture(`s=>({flight:{mode:"burn",heading:0,power:.2,duration:20}})`, {
    reviewSeconds: 30, authority: { flightModes: ["burn"], systems: [] },
  });
  await f.review(0);
  assert.equal(f.ship.flight.mode, "burn");
  for (const m of f.ship.inventory.filter(m => m.type === "drive")) m.hp = 0;
  await f.review(.5);
  assert.equal(f.ship.flight.mode, "coast");
  assert.equal(f.ship.flightLayers, undefined);
  assert.match(JSON.stringify(f.ship.captain.doctrineState.error), /NO_PROPULSION|operational drive/);
});
test("temporary doctrine capture-module assignments never start persistent work", async () => {
  const f = fixture(`s=>s.time<5?{moduleMissions:{"a-1:capture-1":{mode:"capture",bodyId:"planet-1-moon-1"}}}:{}`, {
    reviewSeconds: 5, authority: { flightModes: ["capture"], systems: [], moduleMissions: true, moduleSystems: ["capture"] },
  });
  const moon = f.w.bodies.find(b => b.id === "planet-1-moon-1"), pose = S.bodyPose(f.w.bodies, moon.id, f.w.time);
  const r = moon.radius + 100;
  Object.assign(f.ship, { layer: 0, x: pose.x + r, y: pose.y, vx: pose.vx, vy: pose.vy + Math.sqrt(moon.mu / r) });
  const module = f.ship.inventory.find(m => m.type === "capture");
  const task = { moduleMissions: { [module.id]: { mode: "capture", bodyId: moon.id } } };
  assert.throws(() => S.applyCommands(f.w, f.ship.side, { groups: [{ shipIds: [f.ship.id], ...task }] }, {
    captain: true, assess: false, missionOperation: { add: { ownerShipId: f.ship.id, ownerKind: "response", ownerId: "test-capture" } },
  }), error => error.issues?.[0]?.code === "TEMPORARY_CAPTURE_MISSION");
  await f.review(0);
  assert.match(f.ship.captain.doctrineState.error?.message, /Temporary capture-module assignments/);
  assert.equal(module.captureState, undefined);
  await f.review(5);
  assert.equal(module.captureState, undefined);
});
function publicRoute(f) {
  const route = ["2-1", "1-0"].map((pair, i) => {
    const from = 2 - i, toLayer = from - 1;
    const gateway = S.Space.nodes(f.w).find(g => S.Space.destination(g, from) === toLayer);
    assert.ok(gateway, pair);
    return { mode: "translate", nodeId: gateway.id, toLayer, timeout: 3000 };
  });
  return route;
}
test("main-admitted command and route corpus is admitted by native doctrine", async () => {
  const bodyId = "planet-1-moon-1", burn = { mode: "burn", heading: 0, power: .2, duration: 30 };
  const cases = [
    () => burn,
    () => ({ mode: "sequence", legs: [burn, { mode: "coast", duration: 25 }, { ...burn, heading: 1 }] }),
    f => ({ mode: "sequence", legs: [publicRoute(f)[0], burn] }),
    f => ({ mode: "sequence", legs: [...publicRoute(f), { mode: "capture", bodyId, timeout: 12000 }] }),
    f => ({ mode: "sequence", legs: [...publicRoute(f), { mode: "orbit", bodyId, altitude: 80, timeout: 12000 },
      { mode: "capture", bodyId, timeout: 12000 }] }),
  ];
  for (const route of cases) {
    const f = fixture(`s=>({})`);
    const flight = route(f), { ship, w } = f;
    w.intel.a.bodyEvidence = { [bodyId]: { bodyId, status: "surveyed", epoch: 0 } };
    require("../fleet-intelligence.js").ensure(ship).survey = { bodyEvidence: structuredClone(w.intel.a.bodyEvidence) };
    const program = Orders.compile({ doctrine: "defend", doctrines: [{ id: "defend", source: `s=>(${JSON.stringify({ flight })})` }],
      authority: { flightModes: ["sequence", "translate", "burn", "orbit", "capture", "coast"], systems: [] } }, ship);
    C.assign(ship, program, 0);
    assert.doesNotThrow(() => S.validateCommands(w, "a", { groups: [{ shipIds: [ship.id], flight }] }, { assess: false }));
    await f.review(0);
    assert.equal(ship.captain.doctrineState.error, undefined, JSON.stringify(ship.captain.doctrineState.error));
    assert.deepEqual(S.authoredFlight(ship.flight), flight);
  }
});
async function restoreTranslation(t, first) {
  const f = fixture(`s=>({})`), { w, ship } = f;
  const flight = { mode: "sequence", legs: [...publicRoute(f), { mode: "burn", heading: 0, power: .2, duration: 20 }] };
  C.assign(ship, Orders.compile({ doctrine: "defend", doctrines: [{ id: "defend", source: `s=>(${JSON.stringify({ flight })})` }],
    authority: { flightModes: ["translate", "sequence", "burn"], systems: [] } }, ship), 0);
  await f.review(0);
  assert.equal(ship.flight.legs[0].fromLayer, 2);
  assert.equal(ship.flight.legs[1].fromLayer, 1);
  if (!first) {
    ship.layer = 1;
    ship.flightProgress = { index: 1, startedAt: 10, status: "running", transitions: [{ index: 0, time: 10, mode: "translate" }] };
    require("../mission-ledger.cjs").syncFlightProgress(ship);
  }
  w.time = 20;
  const { world } = await roundTrip(t, w);
  assert.deepEqual(world.ships[0].flight, ship.flight);
  assert.deepEqual(world.ships[0].flightProgress, ship.flightProgress);
  assert.equal(world.ships[0].captain.flightRecovery, undefined);
}
test("restore continues an installed translation without replaying completed gateways", async t => {
  await restoreTranslation(t, true);
  await restoreTranslation(t, false);
});
test("top-layer retirement cannot expose a surface-colliding coast", () => {
  const f = withdrawals(), ship = f.ship;
  const moon = f.w.bodies.find(b => b.kind === "moon"), pose = S.bodyPose(f.w.bodies, moon.id, f.w.time);
  Object.assign(ship, { layer: 0, x: pose.x + moon.radius + 100, y: pose.y, vx: pose.vx - 3, vy: pose.vy });
  const base = ship.flight, owner = { ownerShipId: ship.id, ownerKind: "flight-response", ownerId: "test-return" };
  S.commitMissionFlight(ship, S.planMissionFlight(ship, { add: { ...owner, purpose: "withdrawal", startedAt: 0, expiry: { at: 1 } } },
    { flight: { mode: "burn", heading: 0, power: 1, duration: 10, startedAt: 0 } }), f.w);
  S.applySystemPatch(f.w, ship, { systems: { laser: { enabled: false } } }, { missionOperation: {
    add: { ...owner, ownerKind: "response", expiry: { kind: "cue", at: 5 } },
  } });
  f.w.time = 1;
  S.retireDoctrineMissions(ship, f.w, owner);
  assert.notDeepEqual(ship.flight, base);
  assert.equal(ship.flightLayers, undefined);
  assert.equal(ship.systems.laser.enabled, true);
  assert.equal(ship.captain.flightRecovery?.issues[0]?.code, "PREDICTED_SURFACE_IMPACT");
});
test("restoring a boundary does not publish an active temporary burn on dead drives", async t => {
  const f = fixture(`s=>({flight:{mode:"burn",heading:0,power:.2,duration:20}})`,
    { authority: { flightModes: ["burn"], systems: [] } });
  await f.review(0);
  assert.equal(f.ship.flight.mode, "burn");
  for (const m of f.ship.inventory.filter(m => m.type === "drive")) m.hp = 0;
  const { world } = await roundTrip(t, f.w), restored = world.ships[0];
  assert.equal(restored.flight.mode, "coast");
  assert.equal(restored.flightLayers, undefined);
});
test("seeded flight lifecycle sequences keep only live layers across regrouping and saves", async t => {
  const f = withdrawals({ deceiver: 1 }), ledger = require("../mission-ledger.cjs"), Safety = require("../captain-safety.js");
  let w = f.w, seed = 0x85e1, childId, sequence = 0;
  const random = n => ((seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) >>> 12) % n;
  const shipId = f.ship.id;
  let base = f.ship.flight;
  const apply = (ship, orders) => S.applyCommands(w, ship.side, { groups: [{ shipIds: [ship.id], ...orders }] }, { assess: false });
  const install = (ship, request) => C.installCaptainProgram(ship, Commands.effectiveCaptainDirective(ship, {
    captain: Orders.compile({ orders: "Run the scripted response.", ...request }, ship),
  }, w.time), w.time, S.rulesFor(w), w);
  const fire = (ship, incidenceBearing) => S.record(w, "combat-light-received", {
    time: w.time, side: ship.side, shipId: ship.id, incidenceBearing, incidenceBearingSigma: .01, energy: 1,
  });
  const add = (ship, ownerId, purpose, duration) => {
    const owner = { ownerShipId: ship.id, ownerKind: "flight-response", ownerId };
    const layer = { ...owner, purpose, startedAt: w.time, expiry: { kind: purpose, at: w.time + duration },
      owner: { kind: "reflex", id: ownerId, at: w.time },
      ...(purpose === "withdrawal" ? { spec: { quietSeconds: duration, maxAwaySeconds: duration },
        burnEndsAt: w.time + 3 } : {}) };
    S.commitMissionFlight(ship, S.planMissionFlight(ship, { remove: owner, add: layer }, {
      flight: { mode: "burn", heading: random(5) - 2, power: .2, duration: 3, startedAt: w.time },
    }), w);
  };
  const reviewCloned = async () => {
    const cold = structuredClone(w);
    for (const hull of w.ships) {
      const peer = cold.ships.find(s => s.id === hull.id);
      assert.equal(C.responseDeadline(peer, cold.time - 1, cold), C.responseDeadline(hull, w.time - 1, w));
    }
    await C.review(w, S, f.runtime);
    const replay = Object.assign(C.createRuntime({ replay: true, entries: f.runtime.entries }), { turn: 0 });
    await C.review(cold, S, replay);
    assert.deepEqual(cold, w);
  };
  const kinds = ["sensor", "drive", "capture", "laser", "deceiver"];
  const events = ["doctrine", "expire", "evasion", "withdrawals", "split", "merge", "commander", "save", "bad-exposure", "no-return", "cue",
    "cloned-review", "amend", "capture-doctrine", "surface-near", "partial-target", "saved-translation",
    ...kinds.flatMap(type => [`lose-${type}`, `restore-${type}`])];
  for (let cycle = 0; cycle < 5; cycle++) {
    const bag = events.slice();
    while (bag.length) {
      const [event] = bag.splice(random(bag.length), 1);
      w.time += 1 + random(3);
      const ship = w.ships.find(s => s.id === shipId);
      const drives = ship.inventory.filter(m => m.type === "drive");
      const hardware = /^(lose|restore)-(.+)$/.exec(event);
      if (hardware) for (const hull of w.ships.filter(s => s.side === ship.side))
        for (const m of hull.inventory.filter(m => m.type === hardware[2])) m.hp = hardware[1] === "lose" ? 0 : m.maxHp;
      switch (event) {
        case "saved-translation": await restoreTranslation(t, !!random(2)); break;
        case "doctrine":
          if (!drives.some(m => m.hp > 0)) break;
          C.installCaptainProgram(ship, Commands.effectiveCaptainDirective(ship, {
            captain: Orders.compile({ doctrine: "defend", doctrines: [{ id: "defend",
              source: `s=>s.time<${w.time + 5}?{flight:{mode:"burn",heading:0,power:.2,duration:4}}:{}` }],
              reviewSeconds: 5, authority: { flightModes: ["coast", "burn"], systems: [] } }, ship),
          }, w.time), w.time, S.rulesFor(w), w);
          break;
        case "expire": w.time += 30; break;
        case "cloned-review":
          await reviewCloned();
          w.time++;
          break;
        case "amend": {
          if (!ship.inventory.some(m => m.type === "laser" && m.hp > 0)) break;
          apply(ship, { captain: Orders.compile({ responses: [{ id: "quiet", when: "damage", minHpLoss: 1, description: "Hold fire.",
            orders: { systems: { laser: { enabled: false } } }, revert: { afterSeconds: 30, restore: "pre-response" } }],
          authority: { flightModes: [], systems: ["laser"], amendOrders: true } }, ship) });
          await C.review(w, S, f.runtime);
          w.time++;
          ship.inventory.find(m => m.type === "shield" && m.hp > 2).hp -= 2;
          await C.review(w, S, f.runtime);
          assert.ok(ledger.responseExpiry(ship, "quiet", w));
          w.time++;
          const program = ship.captain.program, decision = { kind: "propose", orders: { captain: { ...program, responses: [] } } };
          const packet = { ...C.observation(w, S, ship), standingOrders: program, actions: [] };
          const orders = C.authorize(decision, packet);
          C.applyReview(w, S, { at: w.time, results: [{ ship, packet, orders,
            entry: { decision, strategy: { id: "test" }, status: "decided" } }] });
          break;
        }
        case "capture-doctrine": {
          const module = ship.inventory.find(m => m.type === "capture" && m.hp > 0);
          if (!module) break;
          install(ship, { doctrine: "defend", doctrines: [{ id: "defend",
            source: `s=>({moduleMissions:{${JSON.stringify(module.id)}:{mode:"capture",bodyId:"planet-1-moon-1"}}})` }],
          authority: { flightModes: [], systems: [], moduleMissions: true, moduleSystems: ["capture"] } });
          await C.review(w, S, f.runtime);
          assert.match(ship.captain.doctrineState.error?.message, /Temporary capture-module assignments/);
          w.time++;
          break;
        }
        case "surface-near": {
          const moon = w.bodies.find(b => b.kind === "moon"), pose = S.bodyPose(w.bodies, moon.id, w.time);
          const r = moon.radius + 1000;
          Object.assign(ship, { layer: 0, x: pose.x + r, y: pose.y, vx: pose.vx, vy: pose.vy + Math.sqrt(moon.mu / r) });
          apply(ship, { flight: { mode: "coast" } });
          base = ship.flight;
          break;
        }
        case "partial-target": {
          const [a, b] = ship.inventory.filter(m => m.type === "sensor" && m.hp > 0);
          if (!b) break;
          const settings = { width: .9, focusWidth: .5, policy: "coverage", heading: 1.2, active: false,
            schedule: { period: 2, duty: .5, phase: 0 } };
          const search = { ...settings, id: "search", name: "Search", mode: "fixed", targetId: null, moduleIds: [b.id] };
          S.applySystemPatch(w, ship, { systems: { sensor: { groups: [
            { ...settings, id: "cue", name: "Cue", mode: "track", targetId: "unavailable", moduleIds: [a.id] }, search,
          ] } } });
          install(ship, { preset: "range-the-shooter", params: { duration: 5, maxCount: 1, groupIds: ["cue"] } });
          await C.review(w, S, f.runtime);
          assert.equal(ship.systems.sensor.groups.find(g => g.id === "cue")?.mode, "fixed");
          w.time += 5;
          await reviewCloned();
          assert.deepEqual(ship.systems.sensor.groups.find(g => g.id === "search"), search);
          assert.equal(ship.systems.sensor.groups.find(g => g.id === "cue")?.targetId, "unavailable");
          w.time++;
          break;
        }
        case "evasion": if (drives.some(m => m.hp > 0)) add(ship, "seed-evade", "evasion", 3 + random(9)); break;
        case "withdrawals":
          if (drives.some(m => m.hp > 0)) {
            add(ship, "first", "withdrawal", 15);
            w.time++;
            add(ship, "second", "withdrawal", 15);
          }
          break;
        case "bad-exposure": {
          if (!drives.some(m => m.hp > 0) || !ship.inventory.some(m => m.type === "capture" && m.hp > 0)) break;
          const moon = w.bodies.find(b => b.kind === "moon"), pose = S.bodyPose(w.bodies, moon.id, w.time);
          Object.assign(ship, { layer: 0, x: pose.x + moon.radius + 100, y: pose.y, vx: pose.vx,
            vy: pose.vy + Math.sqrt(moon.mu / (moon.radius + 100)) });
          install(ship, { orders: "No new reactions." });
          apply(ship, { flight: { mode: "capture", bodyId: moon.id } });
          add(ship, "seed-expiry", "withdrawal", 2);
          for (const m of ship.inventory.filter(m => m.type === "capture")) m.hp = 0;
          w.time += 2;
          await C.review(w, S, f.runtime);
          assert.ok(ship.captain.flightRecovery?.issues.some(i => i.code === "CAPTURE_HARDWARE"));
          assert.equal(ship.flightLayers, undefined);
          base = ship.flight;
          w.time++;
          break;
        }
        case "no-return": {
          if (!drives.some(m => m.hp > 0)) break;
          install(ship, { preset: "sustained-cover", params: { return: false, clearSeconds: 5, evadeSeconds: 5, allowFlightChange: true } });
          apply(ship, { flight: { mode: "coast" } });
          for (const m of ship.inventory.filter(m => m.type === "shield")) m.shieldCharge = 1;
          fire(ship, 0); await C.review(w, S, f.runtime);
          const startedAt = ship.flight.startedAt;
          assert.equal(flightResponse(ship, "cover-no-return")?.phase, "withdraw");
          if (cycle === 0) {
            const legacy = S.clone(w), old = legacy.ships.find(hull => hull.id === shipId);
            delete old.flightLayers;
            Object.assign(old.captainReview.reactions.cover["sustained-cover"], { phase: "cover", appliedPhase: "cover" });
            const restored = (await roundTrip(t, legacy)).world.ships.find(hull => hull.id === shipId);
            assert.deepEqual(restored.flightLayers, ship.flightLayers);
            assert.equal(restored.captainReview.reactions.cover["sustained-cover"].phase, undefined);
          }
          for (let i = 0; i < 3; i++) {
            w.time += 5;
            fire(ship, i % 2 ? .4 : 0);
            await C.review(w, S, f.runtime);
            assert.equal(ship.flight.startedAt, startedAt);
          }
          w.time += 6;
          await C.review(w, S, f.runtime);
          assert.equal(flightResponse(ship, "cover-no-return"), undefined);
          apply(ship, { flight: { mode: "coast" } });
          base = ship.flight;
          w.time++;
          break;
        }
        case "cue":
          if (!ship.inventory.some(m => m.type === "sensor" && m.hp > 0)) break;
          install(ship, { preset: "range-the-shooter", params: { duration: 5, maxCount: 1 } });
          fire(ship, random(3) - 1);
          await C.review(w, S, f.runtime);
          assert.equal(ledger.responseExpiry(ship, "range-the-shooter", w)?.at, w.time + 5,
            JSON.stringify({ cycle, time: w.time, entry: ship.captain.lastDecision?.decision,
              response: ship.captainReview.responses?.["range-the-shooter"] }));
          w.time += 5;
          await reviewCloned();
          w.time++;
          break;
        case "split":
          if (!childId) {
            childId = `seed-child-${sequence++}`;
            const sensor = ship.inventory.find(m => m.type === "sensor");
            S.Topology.split(w, ship, [sensor.id], childId);
            const child = w.ships.find(hull => hull.id === childId), [group] = child.systems.sensor.groups || [];
            if (group) assert.deepEqual(group.moduleIds, [sensor.id]);
          }
          break;
        case "merge":
          if (childId) {
            const child = w.ships.find(s => s.id === childId);
            const donor = ship.inventory.find(m => m.type === "sensor"), receiver = child.inventory.find(m => m.type === "sensor");
            donor.hp = donor.maxHp; // Exercise remapped live synchronization rather than the hardware fallback.
            const shield = ship.inventory.find(m => m.type === "shield");
            const task = { id: "seed-paint", name: "Paint", mode: "fixed", heading: 0, width: 1, focusWidth: .5,
              policy: "coverage", active: true, schedule: { period: 2, duty: .5, phase: 0 }, targetId: null };
            const paint = module => ({ sensor: { groups: [{ ...task, moduleIds: [module.id] }] } });
            S.applySystemPatch(w, child, { systems: paint(receiver) });
            S.applySystemPatch(w, ship, { systems: paint(donor), moduleMissions: {
              [shield.id]: { strategy: "sync-open", syncSystem: "sensor", syncGroupId: task.id },
            } });
            const owner = { ownerShipId: ship.id, ownerKind: "doctrine", ownerId: "seed-binding" };
            S.applySystemPatch(w, ship, { moduleMissions: { [shield.id]: { strategy: "steady", syncGroupId: null } } },
              { missionOperation: { add: { ...owner, expiry: { kind: "doctrine-review" } } } });
            S.Topology.transfer(w, ship, child, [donor.id, shield.id]);
            S.retireDoctrineMissions(ship, w, owner);
            assert.deepEqual(child.systems.sensor.groups.find(g => g.id === shield.mission.syncGroupId)?.moduleIds, [donor.id]);
            S.Topology.merge(w, child, ship);
            childId = undefined;
          }
          break;
        case "commander":
          apply(ship, { flight: { mode: "coast" } });
          base = ship.flight;
          break;
      }
      await C.review(w, S, f.runtime);
      if (event === "save") {
        const { world } = await roundTrip(t, w);
        assert.deepEqual(world, w);
        w = world;
      }
      for (const hull of w.ships) {
        const row = hull.flightLayers?.order, context = `${cycle}:${event}:${hull.id}@${w.time}`;
        for (const layer of row?.layers || [])
          assert.ok(!Number.isFinite(layer.expiry.at) || layer.expiry.at > w.time, context);
        const owners = ledger.issued(w, hull);
        if (owners) for (const { expiry, ownerKind, ownerId } of owners.values()) {
          assert.ok(!Number.isFinite(expiry.at) || expiry.at > w.time, context);
          if (ownerKind === "response") assert.ok(hull.captain.program.responses.some(r => r.id === ownerId), context);
        }
        const effective = row?.layers.at(-1)?.value ?? row?.base.value;
        if (effective) {
          assert.deepEqual(hull.flight, effective.flight, context);
          assert.deepEqual(hull.flightProgress, effective.progress, context);
        }
        if (hull.id === shipId) {
          if (hull.flightOwner?.id === "flight-recovery" && hull.captain.flightRecovery?.at === w.time) base = hull.flight;
          assert.deepEqual(row?.base.value.flight ?? hull.flight, base, context);
        }
        for (const key of ["evasion", "escapeReturn", "surfaceSafety"])
          assert.equal(Object.hasOwn(hull.captainReview?.reactions || {}, key), false, context);
        assert.equal(hull.captainReview?.timedActionEnd, undefined, context);
        for (const state of Object.values(hull.captainReview?.responses || {}))
          for (const key of ["cueEndsAt", "revertPending", "preResponse", "escapeStartedAt"])
            assert.equal(Object.hasOwn(state, key), false, context);
        if (hull.alive && hull.inventory.some(m => m.hp > 0)) {
          const { startedAt, ...flight } = hull.flight;
          const validate = () => S.validateCommands(w, hull.side, { groups: [{ shipIds: [hull.id], flight }] }, { assess: false });
          assert.doesNotThrow(() => {
            if (!row) return validate();
            return Safety.flightExposure(C.observation(w, S, hull), { mode: "continuation", own: hull, flight,
              validate: (_, saved) => S.validateMissionContinuation(w, hull, saved),
              restoreFlightState: { flight: hull.flight, progress: hull.flightProgress } });
          }, context);
          const systems = Object.fromEntries(Object.entries(hull.systems).filter(([type]) =>
            hull.inventory.some(m => m.type === type && m.hp > 0)));
          assert.doesNotThrow(() => S.validateReflexSystems(w, hull, { systems }), context);
        }
        if (hardware?.[1] === "restore" && owners) for (const { expiry } of owners.values())
          assert.ok(!expiry.requires?.includes(hardware[2]) || expiry.startedAt >= w.time, context);
      }
    }
  }
});
test("merging away the issuer retires its laser layer on transferred hardware", async () => {
  const f = fixture(`s=>({systems:{laser:{enabled:false}}})`);
  const receiver = S.Topology.split(f.w, f.ship, [f.ship.inventory[0].id], "receiver");
  const laser = f.ship.inventory.find(m => m.type === "laser");
  await f.review(0);
  S.Topology.transfer(f.w, f.ship, receiver, [laser.id]);
  assert.equal(laser.mission.enabled, false);
  S.Topology.merge(f.w, f.ship, receiver);
  assert.equal(f.ship.alive, false);
  assert.equal(laser.mission.enabled, true);
  assert.equal(laser.missionLayers, undefined);
});
test("coupled focus projects under the surviving response width after doctrine expiry", async () => {
  const f = fixture(`s=>s.time<5?{systems:{sensor:{width:.3}}}:{}`, { reviewSeconds: 5,
    responses: [{ id: "narrow", when: "damage", minHpLoss: 1, description: "Narrow coverage.",
      orders: { systems: { sensor: { width: .5 } } }, revert: { afterSeconds: 10, quiet: "damage", restore: "pre-response" } }] });
  S.applySystemPatch(f.w, f.ship, { systems: { sensor: { width: 1, focusWidth: .7 } } });
  await f.review(0);
  assert.equal(f.ship.systems.sensor.focusWidth, .3);
  f.ship.inventory.find(m => m.type === "drive").hp -= 1;
  await f.review(1);
  assert.equal(f.ship.systems.sensor.focusWidth, .5);
  await f.review(5);
  assert.deepEqual([f.ship.systems.sensor.width, f.ship.systems.sensor.focusWidth], [.5, .5]);
  await f.review(11);
  assert.deepEqual([f.ship.systems.sensor.width, f.ship.systems.sensor.focusWidth], [1, .7]);
});
test("focus is constrained after every add and remove permutation of three layers", () => {
  const L = require("../mission-ledger.cjs");
  const entries = [
    { ownerShipId: "a", ownerId: "doctrine", ownerKind: "doctrine", field: "width", value: .3 },
    { ownerShipId: "a", ownerId: "response", ownerKind: "response", field: "width", value: .5 },
    { ownerShipId: "a", ownerId: "pointing", ownerKind: "response", field: "focusWidth", value: .6 },
  ];
  const search = (next, stacks, states) => {
    const width = states[1] === 1 ? .5 : states[0] === 1 ? .3 : 1;
    assert.deepEqual(next, { width, focusWidth: Math.min(width, states[2] === 1 ? .6 : .7) });
    if (states.every(state => state === 2)) assert.equal(stacks, undefined);
    for (const [i, owner] of entries.entries()) {
      if (states[i] === 2) continue;
      const adding = states[i] === 0;
      const result = L.plan(next, stacks, adding ? ((base, write) => {
        write(owner.field); return { ...base, [owner.field]: owner.value };
      }) : null, adding ? { add: owner } : { remove: owner }, {}, L.constrainSensor);
      search(result.next, result.stacks, states.map((state, j) => i === j ? state + 1 : state));
    }
  };
  search({ width: 1, focusWidth: .7 }, undefined, [0, 0, 0]);
});
test("unchanged review does not allocate ownership work or build retirement lists", async t => {
  const f = fixture(`s=>({systems:{laser:{enabled:false}}})`, { reviewSeconds: 5 });
  await f.review(0);
  const L = require("../mission-ledger.cjs");
  const hooks = ["plan", "reindex", "remoteTargets", "queueRetirement"].map(key => t.mock.method(L, key));
  await f.review(5);
  assert.deepEqual(hooks.map(fn => fn.mock.callCount()), [0, 0, 0, 0]);
});
test("commander reset inherits the standing hull mission, not a temporary layer", async () => {
  const f = fixture(`s=>s.time<5?{systems:{laser:{enabled:false}}}:{}`, { reviewSeconds: 5 });
  const laser = f.ship.inventory.find(m => m.type === "laser");
  await f.review(0);
  assert.equal(laser.mission.enabled, false);
  S.applyCommands(f.w, "a", { groups: [{ shipIds: [f.ship.id],
    moduleMissions: { [laser.id]: null } }] }, { assess: false });
  assert.equal(f.ship.systems.laser.enabled, false);
  assert.equal(laser.mission.enabled, true);
  await f.review(5);
  assert.equal(f.ship.systems.laser.enabled, true);
  assert.equal(laser.mission.enabled, true);
});
test("split and merge preserve physical sensor layers, with or without moving a sensor", async () => {
  const Topology = require("../module-topology.js");
  for (const merge of [false, true]) for (const moveSensor of [false, true]) {
    const f = fixture(`s=>s.time<5?{systems:{sensor:{width:.3}}}:{}`, { reviewSeconds: 5 });
    const drives = f.ship.inventory.filter(m => m.type === "drive");
    const sensors = f.ship.inventory.filter(m => m.type === "sensor");
    const groups = sensors.map((m, i) => ({ id: `sensor-${i}`, name: `Sensor ${i}`, moduleIds: [m.id],
      mode: "fixed", heading: 0, active: true, width: 1, focusWidth: .5 + i * .1, policy: "coverage" }));
    S.applySystemPatch(f.w, f.ship, { systems: { sensor: { width: 1, focusWidth: .7, groups } } });
    const receiver = merge ? Topology.split(f.w, f.ship, [drives[1].id], "merge-target") : null;
    await f.review(0);
    const child = Topology.split(f.w, f.ship,
      [drives[0].id, ...(moveSensor ? [sensors[0].id] : [])], "split-child");
    if (merge) Topology.merge(f.w, child, receiver);
    const settings = () => sensors.map(m => {
      const owner = f.w.ships.find(s => s.inventory.includes(m));
      return Commands.moduleSettings(owner, m);
    });
    assert.deepEqual(settings().map(x => x.width), [.3, .3]);
    await f.review(5);
    assert.equal(f.ship.systems.sensor.width, 1);
    assert.deepEqual(settings().map(x => [x.width, x.focusWidth]), [[1, .5], [1, .6]]);
  }
});
test("commander cannot set a focus that would be invalid after temporary width expires", async () => {
  const f = fixture(`s=>s.time<5?{systems:{sensor:{width:1}}}:{}`, { reviewSeconds: 5 });
  S.applySystemPatch(f.w, f.ship, { systems: { sensor: { width: .4, focusWidth: .2 } } });
  await f.review(0);
  assert.equal(f.ship.systems.sensor.width, 1);
  assert.throws(() => S.applyCommands(f.w, "a", { groups: [{ shipIds: [f.ship.id],
    systems: { sensor: { focusWidth: .8 } } }] }, { assess: false, diagnostics: false }),
  e => e.issues?.some(issue => issue.path.endsWith("sensor.focusWidth") && issue.recovery));
  await f.review(5);
  assert.equal(f.ship.systems.sensor.width, .4);
  assert.equal(f.ship.systems.sensor.focusWidth, .2);
  assert.equal(f.ship.captain.doctrineState.error, undefined);
});
async function roundTrip(t, world) {
  const fs = require("node:fs/promises"), path = require("node:path"), { randomUUID } = require("node:crypto");
  const { writeSave, restoreSave } = require("../boundary-store.cjs");
  const dir = path.join(__dirname, `.doctrine-save-${randomUUID()}`);
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  return restoreSave(dir, await writeSave(dir, { world, native: null }, 1));
}
test("a main-format save rejects live doctrineState.held but accepts settled ownership", async t => {
  const { w, ship } = fixture();
  const layer = { kind: "reflex", id: "$doctrine:defend", at: 0 };
  ship.systems.laser.enabled = false;
  ship.systemOwners = { laser: { enabled: layer } };
  ship.captain.doctrineState.held = { hull: { laser: { enabled: {
    before: true, beforeOwner: null, after: false, afterOwner: layer,
  } } }, modules: {} };
  await assert.rejects(roundTrip(t, w), { code: "SAVE_SCHEMA", message: /original build/ });
  ship.captain.doctrineState.held = { hull: {}, modules: {} };
  ship.systems.laser.enabled = true;
  ship.captainReview = { timedActionEnd: 10, reactions: { evasion: { count: 1, startedAt: 0, active: false } } };
  const restored = (await roundTrip(t, w)).world.ships[0];
  assert.equal(restored.systems.laser.enabled, true);
  assert.deepEqual(restored.captainReview, { evasionHistory: { count: 1, startedAt: 0 }, reactions: {} });
});
test("replacing a doctrine returns only fields the old program still owns", async () => {
  const f = fixture(`s=>({systems:{laser:{enabled:false},shield:{width:.2}}})`);
  const shield = f.ship.inventory.find(m => m.type === "shield");
  S.applySystemPatch(f.w, f.ship, { systems: { laser: { enabled: true }, shield: { width: .8 } } });
  await f.review(0);
  assert.equal(f.ship.systems.laser.enabled, false);
  assert.equal(shield.mission.width, .2);
  S.applyCommands(f.w, "a", { groups: [{ shipIds: [f.ship.id], moduleMissions: { [shield.id]: { width: .4 } } }] },
    { captain: true, assess: false, diagnostics: false });
  C.assign(f.ship, Orders.compile({ doctrine: "safe", doctrines: [{ id: "safe", source: `s=>({})` }] }, f.ship), 1);
  assert.equal(f.ship.systems.laser.enabled, true);
  assert.equal(f.ship.systems.shield.width, .8);
  assert.equal(shield.mission.width, .4);
});
test("cadence skips unchanged half-second reviews, with bounded per-hull per-sim-second fuel", async () => {
  const f = fixture("s=>s.hold()");
  D.timing(true);
  for (const at of [0, .5, 1, 1.5, 2, 4.5, 5]) await f.review(at);
  assert.equal(D.timing().calls, 1);
  D.timing(false);
  const state = {}, def = { id: "cap", source: "s=>{while(true){}}", fuel: 10000 };
  assert.equal(D.run(def, f.packet(), state).error.field, "fuel");
  assert.equal(D.run(def, f.packet(), state).error.field, "fuel");
  assert.equal(D.run(def, f.packet(), state).error.field, "fuelPerSecond");
  const material = fixture(`s=>s.own.flight.mode==='burn'?{systems:{shield:{enabled:false}}}:{}`);
  await material.review(0);
  S.applyCommands(material.w,"a",{groups:[{shipIds:[material.ship.id],flight:{mode:"burn",heading:0,power:1,duration:60}}]},{assess:false});
  await material.review(1);
  assert.equal(material.ship.systems.shield.enabled,false);
  assert.equal(material.ship.captain.doctrineState.lastAt,1);
});
test("changing hull writes and partial quiet cannot resurrect module pins or retain retired field ownership", async () => {
  const f = fixture(`s=>s.time<10?{systems:{shield:{enabled:true,strategy:'steady'}}}:
    s.time<20?{systems:{shield:{enabled:false}}}:{}`);
  const before = f.ship.inventory.filter(m => m.type === "shield").map(m => Commands.moduleSettings(f.ship, m));
  const owner = structuredClone(f.ship.systemOwners?.shield?.strategy ?? null);
  await f.review(0); await f.review(10);
  for (const m of f.ship.inventory.filter(m => m.type === "shield")) assert.equal(Commands.moduleSettings(f.ship, m).enabled, false);
  assert.deepEqual(f.ship.systemOwners?.shield?.strategy ?? null, owner);
  await f.review(20);
  assert.deepEqual(f.ship.inventory.filter(m => m.type === "shield").map(m => Commands.moduleSettings(f.ship,m)), before);
});
test("direct deterministic cues need no decision dispatch, validation world or flight forecast for systems", async () => {
  const f=fixture(`s=>s.time<10?{systems:{shield:{enabled:false}}}:{}`);
  const calls={systems:0,flight:0};
  const api={...S,validateReflexSystems(...args){calls.systems++;return S.validateReflexSystems(...args);},
    validateCommands(){calls.flight++;throw Error("unexpected flight forecast");},
    applyCommands(){throw Error("unexpected command/validation-world path");}};
  for(const time of [0,5,10]){f.w.time=time;await C.review(f.w,api,f.runtime);}
  assert.equal(calls.systems,2);assert.equal(calls.flight,0);
  assert.equal(f.ship.systems.shield.enabled,true);
  assert.equal(f.runtime.entries.some(e=>e.decision.actionId?.startsWith("$doctrine:")),false);
});
test("memo survives a cold copy and skips unchanged inputs; own settings/resource reads invalidate it", async () => {
  const f=fixture(`s=>s.merge(s.modules("shield").map(m=>m.aim(.6)))`);
  await f.review(0);
  const cold=S.clone(f.w),runtime=Object.assign(C.createRuntime({replay:true,entries:S.clone(f.runtime.entries)}),{turn:0});
  D.timing(true);
  try {
    await f.review(5);cold.time=5;await C.review(cold,S,runtime);
    assert.equal(D.timing().calls,0);
    assert.deepEqual(S.clone(cold),S.clone(f.w));
  } finally {D.timing(false);}
  const g=fixture(`s=>s.modules("shield")[0].resources.shieldCharge>10?{systems:{laser:{enabled:false}}}:{}`);
  const module=g.ship.inventory.find(m=>m.type==="shield");
  module.shieldCharge=0;await g.review(0);module.shieldCharge=20;await g.review(5);
  assert.equal(g.ship.systems.laser.enabled,false);
  const h=fixture(`s=>{if(s.own.resources.shieldBank>10)throw "test fault";return s.hold()}`);
  h.ship.shieldBank=0;await h.review(0);
  h.ship.shieldBank=20;await h.review(5);
  assert.equal(h.ship.captain.doctrineState.error.code,"CAPTAIN_DOCTRINE_EXCEPTION");
  h.ship.shieldBank=0;await h.review(10);
  assert.equal(h.ship.captain.doctrineState.error,undefined,"returning to cached successful inputs clears an intervening error");
});
test("same-epoch delivered replacement wakes doctrine without a captain snapshot or hidden world access", async () => {
  const f=fixture(),Fleet=require("../fleet-intelligence.js");
  await f.review(0);
  for(const [at,x,y] of [[1,0,100],[2,-100,0]]) {
    f.w.time=at;
    Fleet.receive(f.w,f.ship,{id:"delivery-"+at,kind:"contact",originId:f.ship.id,receiverLocal:true,
      data:{...track("delivered",x,y),deliveredAt:at}},{at});
    await f.review(at);
    assert.equal(f.ship.captain.doctrineState.lastAt,at);
    const delivered=Fleet.receiverContacts(f.ship)[0],dt=at-delivered.epoch;
    assert.equal(f.ship.inventory.find(m=>m.type==="shield").mission.heading,
      Math.atan2(delivered.y+(delivered.vy||0)*dt,delivered.x+(delivered.vx||0)*dt));
  }
  const source=Object.values(Fleet.ensure(f.ship).contacts)[0];
  assert.equal(Fleet.receiverContacts(f.ship)[0],source);
});
test("evaluate-only retains identical physical state and orders while computing and validating output", async () => {
  const f=fixture(),Fleet=require("../fleet-intelligence.js");
  Fleet.ensure(f.ship).contacts.local=Fleet.storeRecord(track("local",0,100));
  const before=structuredClone(f.ship.inventory),systems=structuredClone(f.ship.systems);
  D.evaluationMode(f.w,"evaluate-only");D.timing(true);
  try {
    await f.review(0);await f.review(5);
    assert.equal(D.timing().calls,2);assert.ok(D.timing().integratedMicros>0);
    assert.deepEqual(f.ship.inventory,before);assert.deepEqual(f.ship.systems,systems);
    assert.ok(f.ship.captain.doctrineState.lastPatch.moduleMissions);
    assert.equal(f.ship.captain.doctrineState.held,undefined);
  } finally {D.timing(false);}
});
test("unchanged flight output never restarts or takes back a newer commander route", async () => {
  const f=fixture(`s=>s.time<10?s.merge(s.evade(0,{seconds:60}),{systems:{shield:{enabled:s.time<5}}}):{}`);
  await f.review(0);
  S.applyCommands(f.w,"a",{groups:[{shipIds:[f.ship.id],flight:{mode:"burn",heading:1,power:.5,duration:120}}]},{assess:false});
  const commanded=structuredClone(f.ship.flight);
  await f.review(5);assert.deepEqual(f.ship.flight,commanded);
  await f.review(10);assert.deepEqual(f.ship.flight,commanded);
});
test("unchanged validated output cannot bypass withdrawn module authority", async () => {
  const f=fixture(`s=>s.merge(s.modules("shield").map(m=>m.aim(.6,{width:.2})))`);
  await f.review(0);await f.review(5);
  assert.equal(f.ship.captain.doctrineState.error,undefined);
  const program=f.ship.captain.program;
  f.ship.captain.program={...program,authority:{...program.authority,moduleSystems:[]}};
  await f.review(10);
  assert.equal(f.ship.captain.doctrineState.error?.code,"CAPTAIN_AUTHORITY");
  f.ship.captain.program={...program,authority:{...program.authority,moduleSystems:["shield"]}};
  await f.review(15);
  assert.equal(f.ship.captain.doctrineState.error,undefined);
});
test("sensor helpers compose exact module tasks and restore other fields without losing assignments", async () => {
  const f = fixture(`s=>s.time<10?s.merge(s.modules('sensor').map((m,i)=>m.set({mode:'fixed',heading:i,width:.2,active:false}))):{}`);
  const before = f.ship.inventory.filter(m => m.type === "sensor").map(m => Commands.moduleSettings(f.ship,m));
  await f.review(0);
  f.ship.inventory.filter(m => m.type === "sensor").forEach((m,i) => {
    const settings = Commands.moduleSettings(f.ship,m);
    assert.equal(settings.heading,i); assert.equal(settings.width,.2); assert.equal(settings.active,false);
  });
  await f.review(10);
  f.ship.inventory.filter(m => m.type === "sensor").forEach((m,i) =>
    assert.deepEqual(Object.fromEntries(Object.keys(before[i]).map(k => [k,Commands.moduleSettings(f.ship,m)[k]])),before[i]));
});
test("unchanged evasion does not restart when systems change; exceptions retain cue, quiet restores original flight clocks", async () => {
  const f = fixture(`s=>{if(s.time===10) {while(true) {}}
    return s.time<20?s.merge(s.evade(0,{seconds:60}),{systems:{shield:{enabled:s.time<5}}}):{};}`);
  const before = structuredClone(f.ship.flight), progress = structuredClone(f.ship.flightProgress);
  await f.review(0);
  assert.equal(f.ship.flight.startedAt,0);
  await f.review(5);
  assert.equal(f.ship.flight.startedAt,0);
  const during = structuredClone(f.ship.flight);
  await f.review(10);
  assert.equal(f.ship.captain.doctrineState.error.code,"BUDGET_EXCEEDED");
  assert.deepEqual(f.ship.flight,during);
  await f.review(20);
  assert.deepEqual(f.ship.flight,before); assert.deepEqual(f.ship.flightProgress,progress);
});
test("doctrine expiry atomically retires its settings and recovers an invalid exposed flight", async () => {
  const f = fixture(`s=>s.time<10?{flight:{mode:'coast'},systems:{shield:{enabled:false}}}:{}`);
  f.ship.flight = { mode:"burn",heading:0,power:1,duration:100,startedAt:-5 };
  await f.review(0);
  for (const m of f.ship.inventory.filter(m=>m.type==="drive")) m.hp = 0;
  await f.review(10);
  assert.equal(f.ship.flight.mode,"coast");
  assert.equal(f.ship.systems.shield.enabled,true);
  assert.equal(f.ship.flightLayers,undefined);
  assert.ok(f.ship.captain.flightRecovery?.issues.some(i => i.code === "NO_PROPULSION"));
});
test("realm builtins cannot retain mutable state across live or replay invocations", () => {
  const packet = fixture().packet(), definition = { id:"stateful", source:"s=>{Object.counter=(Object.counter||0)+1;return {}}" };
  assert.equal(D.run(definition,packet).error.code,"CAPTAIN_DOCTRINE_EXCEPTION");
  assert.deepEqual(D.run(definition,packet),D.run(definition,packet));
  assert.equal(D.run({id:"named",source:"function f(s){f.counter=1;return {}}"},packet).error.code,"CAPTAIN_DOCTRINE_EXCEPTION");
  assert.equal(D.run({id:"shadow",source:"s=>{if(false){const fetch=1;}return fetch('local');}"},packet).error.code,"CAPTAIN_DOCTRINE_EXCEPTION");
  assert.equal(Object.counter,undefined);
  for(const thrown of ["null","undefined","0",'"unavailable"'])
    assert.equal(D.run({id:"throws",source:`s=>{throw ${thrown}}`},packet).error.code,"CAPTAIN_DOCTRINE_EXCEPTION");
});
test("validity-only command checks preserve rejection and physical application without building planning reports", () => {
  const f=fixture(),command={groups:[{shipIds:[f.ship.id],systems:{shield:{width:.2}}}]};
  const ordinary=S.clone(f.w),lean=S.clone(f.w);
  const invalid={groups:[{shipIds:[f.ship.id],systems:{shield:{width:-1}}}]};
  for(const diagnostics of [true,false])
    assert.throws(()=>S.validateCommands(f.w,"a",invalid,{assess:false,diagnostics}),e=>e.code==="INVALID_COMMAND");
  assert.equal(S.validateCommands(f.w,"a",command,{assess:false,diagnostics:false}).captainPolicy,undefined);
  S.applyCommands(ordinary,"a",command,{assess:false,captain:true});
  S.applyCommands(lean,"a",command,{assess:false,captain:true,diagnostics:false});
  assert.deepEqual(lean,ordinary);
});
test("development wall backstop is opt-in; production uses deterministic fuel, not elapsed pauses", () => {
  const { performance } = require("node:perf_hooks"), original = Object.getOwnPropertyDescriptor(performance,"now"), warning = process.emitWarning;
  const definition = { id:"backstop", source:"s=>({})" }, packet = fixture().packet(), warnings = [];
  D.compile(definition.source);
  try {
    process.emitWarning = (...args) => warnings.push(args);
    let clock = 0;
    Object.defineProperty(performance,"now",{configurable:true,value:()=>clock++*100});
    assert.equal(D.wallDiagnostics(),false);
    assert.deepEqual(D.run(definition,packet).patch,{});
    D.wallDiagnostics(true);
    assert.throws(() => D.run(definition,packet), e => e.code === "DOCTRINE_METERING_FAULT" &&
      e.diagnostic.shipId === packet.own.id && e.diagnostic.programId === "backstop" && e.diagnostic.budget === 2000);
    assert.equal(warnings.length,1);
  } finally {
    D.wallDiagnostics(false);
    if(original)Object.defineProperty(performance,"now",original);else delete performance.now;
    process.emitWarning = warning;
  }
});
test("validateCommands (validate_draft/seal authority) dry-runs every named doctrine without actuating", () => {
  const f = fixture(), before = S.clone(f.w);
  assert.throws(() => Orders.compile({ doctrines:[{source:"s=>({})"}] },f.ship),e=>e.code==="CAPTAIN_DOCTRINE_COMPILE");
  assert.doesNotThrow(() => S.validateCommands(f.w, "a", C.commandFor(f.ship.id, { captain: f.program }), { assess: false }));
  for (const source of ['s=>({moduleMissions:{"not-owned":{heading:0}}})',
    's=>({systems:{shield:{width:-1}}})', "s=>{while(true){}}", "s=>s.contacts[999].id",
    "s=>false", 's=>""', "s=>0"]) {
    const program = Orders.compile({ doctrine: "bad", doctrines: [{ id: "bad", source }] }, f.ship);
    assert.throws(() => S.validateCommands(f.w, "a", { groups: [{ shipIds: [f.ship.id], captain: program }] }, { assess: false }),
      e => e.code === "INVALID_COMMAND" && e.issues.some(i => /doctrines/.test(i.path)), source);
  }
  assert.deepEqual(f.w, before);
  const narrow = Orders.compile({ doctrine: "deny", doctrines: [{ id: "deny", source: SHIELDS }],
    authority: { flightModes: [], systems: [], moduleMissions: true, moduleSystems: ["shield"] } }, f.ship);
  const p = { ...f.packet(), contacts: [track("local")], standingOrders: narrow };
  assert.equal(D.run(narrow.doctrines[0], p).error.code, "CAPTAIN_AUTHORITY");
});
test("install validation uses the incoming doctrine's module authority, not the outgoing program", async () => {
  const f = fixture("s=>s.hold()", { authority: { flightModes: [], systems: [] } });
  const program = Orders.compile({ doctrine: "quiet", doctrines: [{
    id: "quiet", source: 's=>s.merge(s.modules("laser").map(m=>m.set({enabled:false})))' }],
    authority: { flightModes: [], systems: ["laser"], moduleMissions: true, moduleSystems: ["laser"] } }, f.ship);
  S.applyCommands(f.w, "a", { groups: [{ shipIds: [f.ship.id], captain: program }] }, { assess: false });
  const prepared = await C.review(f.w, S, f.runtime, undefined, { deferApply: true });
  assert.ok(C.applyReview(f.w, S, prepared).includes(f.ship.id));
  assert.equal(f.ship.inventory.find(m => m.type === "laser").mission.enabled, false);
  const denied = Orders.compile({ ...program, authority: { flightModes: [], systems: [] } }, f.ship);
  assert.throws(() => S.validateCommands(f.w, "a", { groups: [{ shipIds: [f.ship.id], captain: denied }] }, { assess: false }),
    e => e.code === "INVALID_COMMAND");
});
test("Decision1 may switch only named doctrines after minimum dwell, retaining prior cue until the next review", async () => {
  const f = fixture("s=>s.hold()", { doctrineDwellSeconds: 5, doctrines: [
    { id: "defend", source: "s=>s.hold()" }, { id: "quiet", source: "s=>({systems:{laser:{enabled:false}}})" }],
    options: [{ id: "go-quiet", label: "Quiet", chooseWhen: "Always", doctrine: "quiet" }] });
  const Policy = require("../officer-policy.cjs");
  let choices = 0;
  f.runtime.strategy = Policy.officers({ decision: { id: "choice", version: "1",
    prepare: ({ states }) => states.next().value,
    async choose({ questions }) {
      choices++; assert.match(JSON.stringify(questions), /go-quiet/);
      return { action: { choice: "go-quiet" } };
    } } });
  await f.review(0);
  assert.equal(choices, 0); assert.equal(f.ship.captain.doctrineState.active, "defend");
  replaceDeliveredContacts(f.w, "a", [{ ...track("delivered-threat"), ownerId: f.ship.id, epoch: 5, measurementEpoch: 5, deliveredAt: 5 }]);
  await f.review(5);
  assert.equal(choices, 1); assert.equal(f.ship.captain.doctrineState.active, "quiet", JSON.stringify(f.ship.captain.lastDecision));
  await f.review(6);
  assert.equal(f.ship.systems.laser.enabled, false);
  const p = f.packet(); p.own.doctrineState = { active: "quiet", switchedAt: 5 }; p.time = 6;
  assert.throws(() => C.authorize({ kind: "propose", orders: { doctrine: "defend" } }, p), /dwell/);
  assert.throws(() => C.authorize({ kind: "propose", orders: { doctrine: "uninstalled" } }, p), /named/);
  const switchBack = { changes: [{ action: "switch-doctrine", doctrineId: "defend" }] };
  p.actions = [];
  p.standingOrders = { ...p.standingOrders, watch: undefined,
    authority: { ...p.standingOrders.authority, amendOrders: true } };
  const context = { tools: { validate: async () => ({ valid: true }) } };
  const early = Policy.toolsFor(p, context);
  const definitions = tools => JSON.stringify(Object.fromEntries(Object.entries(tools.readTools())
    .map(([name, { inputSchema }]) => [name, inputSchema])));
  const before = definitions(early);
  await assert.rejects(early.tools.stage_actions.call(switchBack), error => {
    assert.deepEqual(error.issues.map(({ code, path, eligibleAt }) => ({ code, path, eligibleAt })),
      [{ code: "DOCTRINE_DWELL", path: "input.changes[0].doctrineId", eligibleAt: 10 }]);
    assert.match(error.message, /eligible at t=10s/);
    return true;
  });
  const later = { ...p, time: 10, contacts: [], own: { ...p.own, inventory: p.own.inventory.map(m => ({ ...m, hp: 0 })) } };
  const officer = Policy.toolsFor(later, context, { boundActions: [] });
  assert.equal(definitions(officer), before);
  await early.tools.open_program_editor.call({});
  await officer.tools.open_program_editor.call({});
  assert.equal(definitions(officer), definitions(early));
  await assert.rejects(officer.tools.stage_actions.call({ changes: [{ action: "switch-doctrine", doctrineId: "uninstalled" }] }), /installed doctrine/);
  await officer.tools.stage_actions.call(switchBack);
  await officer.tools.submit_decision.call({ reason: "Return to the installed defense doctrine." });
  assert.deepEqual(officer.decision().orders, { doctrine: "defend" });
});
test("doctrine descriptions round-trip through validation and distinguish the active doctrine in own views", () => {
  const doctrines = [
    { id: "defend", source: "s=>s.hold()" },
    { id: "silent", source: "s=>s.hold()", description: "Retain orders while guarding the site.", fuel: 200 },
  ];
  const f = fixture(undefined, { doctrines });
  assert.deepEqual(f.program.doctrines, doctrines);
  const change = captain => ({ groups: [{ shipIds: [f.ship.id], captain }] });
  S.validateCommands(f.w, "a", change(f.program), { assess: false });
  for (const description of ["", "x".repeat(241), 1]) {
    const invalid = { ...f.program, doctrines: [{ ...doctrines[0], description }] };
    assert.throws(() => D.validate(invalid), { field: "doctrines[0].description" });
    assert.throws(() => S.validateCommands(f.w, "a", change(invalid), { assess: false }), error =>
      error.issues?.some(issue => issue.path.endsWith("doctrines[0].description") || issue.path.endsWith("doctrines.0.description")));
  }
  f.ship.captain.doctrineState.active = "silent";
  const view = Play.commander(S.observe(f.w, "a")), ship = view.own.find(s => s.id === f.ship.id);
  const expected = [{ id: "defend", active: false }, { id: "silent", active: true, description: doctrines[1].description }];
  const card = Orders.compactPolicyCard(ship.captain.program, { doctrineState: ship.captain.doctrineState });
  assert.deepEqual(card.doctrines, expected);
  assert.deepEqual(Commands.effectiveOrderTable(ship).doctrines, expected);
  const review = Play.decisionReview(view, { continue: [ship.id] });
  assert.deepEqual(review.ships[0].effectiveOrders.doctrines, expected);
  assert.deepEqual(Play.validationSummary({ valid: true, review }).doctrines.rows[0].active, expected[1]);
  assert.deepEqual(Play.inspect(view, { kind: "ship", id: ship.id, facet: "summary" }).data.doctrines, expected);
  assert.deepEqual(Play.inspect(view, { kind: "officers", id: ship.id, facet: "summary" }).data.doctrines, expected);
  const ui = require("../system-captain-draft.js");
  assert.equal(ui.activeDoctrineLabel(card), doctrines[1].description);
  assert.deepEqual(ui.policyRows(card).slice(0, 2), [
    ["Installed doctrine", "defend"], ["Active doctrine", doctrines[1].description],
  ]);
  assert.equal(ui.activeDoctrineLabel(Orders.compactPolicyCard(f.program)), "defend");
  const staged = Commands.effectiveOrderTable(ship, { patch: { captain: f.program } });
  assert.equal(staged.status, "draft-not-installed");
  assert.deepEqual(staged.doctrines.map(row => row.active), [true, false]);
});
test("captain advanced editor accepts, dry-runs and stages doctrines through the planning compiler", async () => {
  const f = fixture("s=>s.hold()"), packet = f.packet(), Policy = require("../officer-policy.cjs");
  packet.actions = []; packet.events = ["orders"]; packet.captainTask = { planning: true, compile: true };
  const { tools, readTools, decision } = Policy.toolsFor(packet, { tools: { validate: async () => ({ valid: true }) } });
  assert.match(require("../play-state.js").rules(require("../play-state.js").captain(packet), "officers").doctrineReference, /receiver-local signature/);
  await tools.open_program_editor.call({});
  const revise = program => readTools().revise_watch.call({ program });
  const definition = { id: "authored", description: "Hold laser fire.", source: 's=>({systems:{laser:{enabled:false}}})' };
  const result = await revise({ doctrines: [definition], doctrine: "authored" });
  assert.equal(result.staged, true);
  await assert.rejects(() => revise({ doctrines: [{ id: "bad", source: "s=>{while(true){}}" }], doctrine: "bad" }),
    e => e.code === "CAPTAIN_DOCTRINE");
  await tools.submit_decision.call({ reason: "Use the authored doctrine." });
  assert.deepEqual(decision().orders.captain.doctrines.find(row => row.id === definition.id), definition);
});
module.exports = { fixture, track, SHIELDS };
