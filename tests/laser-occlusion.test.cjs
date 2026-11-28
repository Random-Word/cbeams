"use strict";
require("../dev-flags.cjs").setDevFlags({ metrics: true });
const test = require("node:test"), assert = require("node:assert/strict");
const C = require("../combat-model.js"), G = require("../game-model.js");
const S = require("../system-model.js"), I = require("../system-intercept.js");
const clone = x => JSON.parse(JSON.stringify(x));
const rules = { ...C.DEFAULTS, c: 1000, mu: 0, centralRadius: 0, dt: .05 };
const origin = { id: "gun", layer: 0, x: 100, y: 100, vx: 0, vy: 0 };
const track = (id, x, y = 100, extra = {}) => ({ id, kind: "track", ownerId: "gun", layer: 0,
  x, y, vx: 0, vy: 0, epoch: 0, deliveredAt: 0, positionSigma: .1, velocitySigma: 0,
  observations: 3, ...extra });
const intercept = { x: 500, y: 100, range: 400, delay: .4, heading: 0 };
test("coincident friendly envelopes explain why angular clearance is undefined instead of implying a clear rear angle", () => {
  const blocker = C.friendlyBeamObstructions(origin, 0,
    [{ ...origin, id: "friend", x: origin.x - 1e-10, radius: 5, epoch: 0 }], rules)[0];
  assert.equal(blocker.angularStatus, "source-inside-protected-envelope");
  assert.equal(blocker.actualAngleRadians, null);
  assert.equal(blocker.requiredAngleRadians, null);
  assert.ok(blocker.suggestedSeparationKm > 5);
  assert.match(C.friendlyBeamDiagnostic(blocker, "target", 0).recovery, /Move friend laterally/);
});
function obstacle(id, x, y, radius, vx = 0, vy = 0) {
  return (start, end) => [{ id, layer: 0, radius, from: { x: x + vx * start, y: y + vy * start },
    to: { x: x + vx * end, y: y + vy * end } }];
}
test("laser-friendly-prefilter@1 skips discarded coast projections and preserves an approaching friendly obstruction", () => {
  const constructed = new Map();
  const fix = (id, extra = {}) => Object.defineProperty({
    id, layer: 0, x: 300, y: 100, vx: 0, vy: 0, radius: 1.2, epoch: 0, ...extra,
  }, "mass", { enumerable: true, get() {
    constructed.set(id, (constructed.get(id) || 0) + 1); return 1;
  } });
  const fixes = [fix("gun"), fix("other-layer", { layer: 1 }),
    fix("remote", { y: 10000 }), fix("crossing", { y: 620, vy: -100 })];
  const navigation = C.friendlyFireNavigation(origin, 0, fixes, 5, rules);
  assert.deepEqual([...constructed], [["crossing", 1]]);
  assert.deepEqual(navigation.map(q => q.id), ["crossing"]);
  const reference = fixes.map(q => {
    let state = { ...q }, left = 5;
    while (left > 1e-9) { const h = Math.min(.1, left); state = C.integrateStep(state, h, rules.mu); left -= h; }
    return { ...state, navigationAge: 5 };
  });
  const actual = C.friendlyBeamObstructions(origin, 0, navigation, rules);
  assert.equal(actual[0]?.friendlyId, "crossing");
  assert.deepEqual(actual, C.friendlyBeamObstructions(origin, 0, reference, rules));
  assert.deepEqual(navigation[0], reference[3]);
});
test("friendly projection cache rechecks each beam heading and expires at a new evaluation epoch", () => {
  let constructions = 0;
  const fix = Object.defineProperty({ id: "friend", x: 100, y: -1000, vx: 0, vy: 0,
    radius: 1.2, epoch: 0 }, "mass", { enumerable: true, get() { constructions++; return 1; } });
  const cache = new Map();
  assert.deepEqual(C.friendlyFireNavigation(origin, 0, [fix], 5, rules, cache), []);
  assert.equal(constructions, 0);
  const nav = C.friendlyFireNavigation(origin, -Math.PI / 2, [fix], 5, rules, cache);
  assert.equal(C.friendlyBeamObstructions(origin, -Math.PI / 2, nav, rules)[0]?.friendlyId, "friend");
  assert.equal(C.friendlyFireNavigation(origin, -Math.PI / 2, [fix], 5, rules, cache)[0], nav[0]);
  assert.equal(constructions, 1);
  C.friendlyFireNavigation(origin, -Math.PI / 2, [fix], 6, rules, cache);
  assert.equal(constructions, 2);
});
test("exact allied fixes invalidate a same-epoch navigation cache after a pose or ended change", () => {
  const config = { ...rules, rulesVersion: 19 }, cache = new Map();
  const fix = { id: "friend", layer: 0, x: 300, y: 100, vx: 0, vy: 0, radius: 1.2,
    epoch: 5, accelerationBound: 0, ended: false };
  const blocked = () => C.friendlyBeamObstructions(origin, 0,
    C.friendlyFireNavigation(origin, 0, [fix], 5, config, cache), config);
  assert.equal(blocked()[0].friendlyId, fix.id);
  fix.x = 400; fix.y = 101;
  assert.equal(blocked()[0].friendlyId, fix.id);
  assert.equal(cache.get(fix).navigation.x, 400);
  fix.ended = true;
  assert.equal(blocked().length, 0);
});
test("one observation's fire-control forecasts share friendly propagation and pair tests with unchanged results", () => {
  const w = S.create(1573, 12); for (const side of ["a", "b"]) S.deploy(w, side, S.observe(w, side).plan);
  const ship = w.ships.find(s => s.side === "a" && s.inventory.some(m => m.type === "laser"));
  w.time = 20;
  let built = 0;
  const fix = Object.defineProperty({ id: "a-friend", layer: ship.layer, x: ship.x + 400, y: ship.y + 1, vx: 0, vy: 0,
    radius: 1.2, epoch: 0, positionSigma: 0, accelerationBound: 0 }, "mass", { enumerable: true, get() { built++; return 1; } });
  ship.receivedIntel = { ...ship.receivedIntel, friendly: { [fix.id]: fix } };
  const contacts = [["t1", 800, 0], ["t1-echo", 800.5, 0], ["t2", 1100, 50]].map(([id, dx, dy]) => ({ id, ownerId: ship.id,
    kind: "track", layer: ship.layer, x: ship.x + dx, y: ship.y + dy, vx: 0, vy: 0, epoch: 20, deliveredAt: 20,
    positionSigma: 1, velocitySigma: .1, observations: 3 }));
  const calls = [[contacts[0]], [contacts[0], { firePolicy: "eliminate" }], [contacts[2]], [contacts[2], { firePolicy: "standard" }]];
  const run = memo => { built = 0; const out = calls.map(([t, p]) => S.observedFireControl(w, ship, t, contacts, p, undefined, undefined, memo)); return [out, built]; };
  const [plain, plainBuilt] = run(), memo = {}, [cached, cachedBuilt] = run(memo), [again, againBuilt] = run(memo);
  assert.deepEqual(cached, plain); assert.deepEqual(again, plain);
  assert.ok(plain.some(q => q.reasons.includes("friendly-beam-obstruction")) && plain.some(q => q.eligible));
  const battery = plain.flatMap(q => q.batteries).find(b => b.friendlyObstruction);
  assert.ok(battery.moduleIds.every(id => ship.inventory.some(m => m.id === id && m.type === "laser")));
  assert.ok(battery.friendlyObstruction.relation.clearanceKm < battery.friendlyObstruction.relation.requiredClearanceKm);
  assert.ok(plain.some(q => q.batteries.some(b => b.eligible)), "public conditional battery gates retain clear candidates");
  assert.equal(memo.friendlyNavigation.size, 1);
  assert.equal(againBuilt, cachedBuilt - 1, "a warm memo propagates the friendly fix no further");
  assert.ok(plainBuilt > cachedBuilt);
});
test("firing evaluation releases projection keys and values on completion and failure", () => {
  const fix = { id: "friend", x: 300, y: 100, vx: 0, vy: 0, radius: 1.2, epoch: 0 };
  for (const failed of [false, true]) {
    const error = new Error("targeting failed"), result = { emitted: !failed };
    let owner, cache;
    const evaluate = () => C.withFriendlyFireNavigation(context => {
      owner = context; cache = context.cache = new Map();
      C.friendlyFireNavigation(origin, 0, [fix], 5, rules, cache);
      assert.equal(cache.size, 1);
      if (failed) throw error;
      return result;
    });
    if (failed) assert.throws(evaluate, e => e === error);
    else assert.equal(evaluate(), result);
    assert.equal(cache.size, 0);
    assert.equal(owner.cache, null);
  }
});
test("uncertain or gravitational friendly envelopes retain the original projection", () => {
  const fix = { id: "friend", x: 300, y: 10000, vx: 0, vy: 0, radius: 1.2, epoch: 0 };
  for (const [q, config] of [[{ ...fix, positionSigma: 3000 }, rules],
    [{ ...fix, accelerationBound: 1000 }, rules], [fix, { ...rules, mu: 1000 }],
    [{ ...fix, y: 1e13 }, rules], [{ ...fix, vx: "1" }, rules]]) {
    assert.equal(C.friendlyFireNavigation(origin, 0, [q], 5, config).length, 1);
  }
});
test("friendly coast bounds use the fix's speed, not the unrelated game speed cap", () => {
  const fix = { id: "fast-friend", x: 300, y: 3100, vx: 0, vy: -10000,
    radius: 1.2, epoch: 0 };
  const navigation = C.friendlyFireNavigation(origin, 0, [fix], .1, { ...rules, maxSpeed: 18 });
  assert.equal(navigation.length, 1);
  assert.equal(C.friendlyBeamObstructions(origin, 0, navigation, rules)[0]?.friendlyId, fix.id);
});
test("shared finite-light visibility handles clear, tangent, behind-target and moving public geometry", () => {
  const target = track("target", 500);
  const visible = obstacles => C.laserSolutionOcclusion(origin, target, intercept, 0, rules, { obstacles });
  assert.equal(visible(obstacle("planet", 300, 120, 10)).status, "clear");
  assert.equal(visible(obstacle("planet", 300, 110, 10)).reason, "target-occluded");
  assert.equal(visible(obstacle("planet", 300, 110 + 1e-5, 10)).status, "clear");
  assert.equal(visible(obstacle("planet", 600, 100, 10)).status, "clear");
  assert.equal(visible(obstacle("crossing", 300, 120, 5, 0, -100)).reason, "target-occluded");
  assert.equal(visible(obstacle("rising", 300, 100, 5, 0, 100)).status, "clear");
  const otherLayer = (a,b) => obstacle("other-layer",300,100,10)(a,b).map(q=>({...q,layer:1}));
  assert.equal(visible(otherLayer).status, "clear");
});
test("only distinct same-receiver delivered objects can occlude; source hull and intended evidence do not", () => {
  const target = track("target", 500);
  const check = knowledge => C.laserSolutionOcclusion(origin, target, intercept, 0, rules, knowledge);
  {
    const q = track("nearer-local-id", 300, 100, { sourceKey: "hidden-physical-id" });
    const out = check({ contacts: [target,q] });
    assert.equal(out.blocker.id, q.id); assert.equal(out.blocker.kind, "delivered-contact");
    assert.ok(!JSON.stringify(out).includes(q.sourceKey));
  }
  assert.equal(check({ contacts: [target, track("unreceived",300,100,{ownerId:"other-receiver"})] }).status,"clear");
  assert.equal(check({ contacts: [target, track("bearing",300,100,{kind:"bearing"})] }).status,"clear");
  assert.equal(check({ contacts: [target, track("future",300,100,{epoch:1})] }).status,"clear");
  assert.equal(check({ contacts: [target, track("not-delivered",300,100,{deliveredAt:1})] }).status,"clear");
  const measuredTarget={...target,observationId:"received-measurement-1"};
  assert.equal(C.laserSolutionOcclusion(origin,measuredTarget,intercept,0,rules,{
    contacts:[track("alternate-hypothesis",300,100,{observationId:measuredTarget.observationId})],
  }).status,"clear");
  assert.equal(check({ contacts: [target], friendlies: [{...origin,epoch:0,radius:1.2}] }).status,"clear");
  assert.equal(check({ friendlies: [{...track("friend",300),radius:1.2}] }).blocker.kind,"friendly-navigation");
  assert.equal(check({ contacts: [track("behind",600)] }).status,"clear");
});
async function fixture({ second = false, friendly = false, envelopeOnly = false, rime = false, hidden = false, alternative = false, onTruthEvent, lasers = 1, rulesVersion } = {}) {
  const fleet = (id, units) => ({ id, name:id, budgetPoints:75, reportLink:"local",units });
  const unit = (id, modules) => ({id,modules,offset:{x:id==="friend"?100:0,y:0},approachAngle:0,doctrine:"coast",objective:true});
  const cfg = C.createFairScenario(fleet("a",[unit("gun",{drive:1,sensor:2,laser:lasers}),
    ...(friendly?[unit("friend",{drive:1})]:[])]),
  fleet("b",[unit("target",{drive:1}),...(second||hidden?[unit("front",{drive:1})]:[]),
    ...(alternative?[unit("alternative",{drive:1})]:[])]),
  {duration:30,rulesVersion,attackBudgetPoints:((second||hidden?2:1)+ +alternative)*S.COSTS.drive});
  Object.assign(cfg,{moduleGroups:true,mu:0,centralRadius:0,c:299792.458,maxSpeed:600,dt:.05,
    sampleInterval:.5,signalScale:2000000,bearingNoise:0,delayNoise:0,processingLatency:0,
    hitThreshold:0,assumedAcceleration:0,beamWaist:.25,beamDivergence:.0003,
    laserCadence:.8,pulseDuration:.08});
  let ownIndex=0,otherIndex=0;
  cfg.bodies.forEach((b,i)=>{
    b.id=b.team==="friendly"?(ownIndex++?"friend":"gun"):(["target","front","alternative"][otherIndex++]);
    Object.assign(b,{x:100+(i?400:0),y:100,vx:0,vy:0,
      orders:G.defaultOrders(),burns:[],controller:{type:"coast",cadence:.05,parameters:{}}});
    for(const m of b.modules){m.id=`${b.id}:${m.id}`;m.actuationGroup=b.id;}
    S.Physical.allocate(b.modules,b.hullMass,b.signature,b.radius);
    b.orders.laser.enabled=false;b.orders.shield.enabled=false;
    b.orders.sensor.mode="fixed";b.orders.sensor.width=2*Math.PI;b.orders.sensor.active=true;
    if(b.id==="friend"||b.id==="front")b.x=300;
    if(b.id==="friend" && envelopeOnly)b.y += b.radius + .5;
    if(b.id==="alternative"){b.x=400;b.y=140;}
    if(hidden&&b.id==="front"){b.signature=0;for(const m of b.modules)m.coldSignature=0;}
  });
  const source=cfg.bodies.find(b=>b.id==="gun"),target=cfg.bodies.find(b=>b.id==="target");
  if(rime) {
    Object.assign(source,{x:-5244748.480875265,y:1287028.131498386});
    Object.assign(target,{x:-5246424.837944693,y:1287425.54882061});
  }
  for(const team of ["friendly","enemy"])cfg.friendlyKnowledgeByTeam[team]=cfg.bodies.filter(b=>b.team===team)
    .map(b=>({id:b.id,layer:0,x:b.x,y:b.y,vx:0,vy:0,radius:b.radius,epoch:0}));
  let active = null, publicGeometry = true;
  const createRun = runtime => C.createInteractiveRun(cfg, runtime);
  const runtime = {retainContacts:true,beamRange:2000, onTruthEvent,
    obstacles:(a,b)=>active?.(a,b)||[],targetingObstacles:(a,b)=>publicGeometry?active?.(a,b)||[]:[]};
  const run=createRun(runtime);
  await run.start();
  let out,contact;
  for(let i=0;i<60;i++){
    out=await run.advance({},.5);
    contact=out.frame.contacts.filter(q=>q.ownerId===source.id&&q.kind==="track"&&q.observations>=3)
      .sort((a,b)=>Math.hypot(a.x-target.x,a.y-target.y)-Math.hypot(b.x-target.x,b.y-target.y))[0];
    if(contact && Math.hypot(contact.x-target.x,contact.y-target.y)<1 &&
      (!second || out.frame.contacts.some(q=>q.ownerId===source.id&&q.kind==="track"&&q.observations>=3&&Math.abs(q.x-300)<1)) &&
      (!alternative || out.frame.contacts.some(q=>q.ownerId===source.id&&q.kind==="track"&&q.observations>=3&&Math.abs(q.y-140)<1)))break;
    contact=null;
  }
  assert.ok(contact,JSON.stringify({message:"real receiver-local ranging acquired target",target:target.id,
    bodies:cfg.bodies.map(b=>({id:b.id,x:b.x,y:b.y,signature:b.signature})),contacts:out.frame.contacts}));
  const bodies=clone(out.frame.bodies);
  for(const body of bodies){
    body.orders.sensor.active=false;body.orders.sensor.mode="off";
    for(const m of body.modules)if(m.type==="sensor")m.mission=clone(body.orders.sensor);
  }
  const gun=bodies.find(b=>b.id===source.id),laser=gun.modules.find(m=>m.type==="laser");
  laser.mission={...gun.orders.laser,enabled:true,mode:"track",targetId:contact.id,firePolicy:"standard"};
  gun.orders.laser=clone(laser.mission);
  return {cfg,run,out,contact,bodies,gun,laser,createRun,runtime,
    setObstacle:(f,known=true)=>{active=f;publicGeometry=known;}};
}
test("swept friendly envelope retains blocker geometry in receipts, counters and the same-geometry preview", async () => {
  const f = await fixture({ friendly: true, envelopeOnly: true });
  try {
    const out = await f.run.advance(ordersFor(f.bodies), .5, f.bodies);
    const held = out.events.find(e => e.type === "fire-withheld");
    assert.equal(held.reason, "friendly-beam-obstruction");
    assert.equal(held.solution.blocker.id, "friend");
    const geometry = held.solution.relation;
    assert.ok(geometry.clearanceKm < geometry.requiredClearanceKm);
    assert.ok(geometry.actualAngleRadians < geometry.requiredAngleRadians);
    assert.ok(geometry.suggestedSeparationKm > 0);
    assert.match(held.solution.recovery, /Move friend laterally/);
    assert.equal(out.events.some(e => e.type === "fire"), false);
    const counters = out.frame.bodies.find(b => b.id === "gun").fireControlCounters;
    assert.equal(counters.targets.find(t => t.contactId === f.contact.id).friendlyObstruction.blocker.id, "friend");
    const ship = { ...f.gun, inventory: f.gun.modules, systems: f.gun.orders };
    const api = { ...S, SENSOR: { ...S.SENSOR, ...f.cfg } };
    const forecast = I.engagement(ship, f.contact, f.out.frame.time, api, {
      contacts: f.out.frame.contacts.filter(c => c.ownerId === "gun"),
      friendlies: f.cfg.friendlyKnowledgeByTeam.friendly, bodies: [] });
    assert.equal(forecast.modules[0].eligible, false);
    assert.equal(forecast.modules[0].expectedDose, 0);
    assert.equal(forecast.modules[0].friendlyObstruction.blocker.id, "friend");
    assert.ok(!forecast.unchecked.some(r => r.includes("friendly swept")));
  } finally { f.run.close(); }
});
test("destroyed own hull stops blocking fire once its causal loss telemetry is delivered", async () => {
  // Ordinary topology replacement is the available fixture seam for an all-hardware loss.
  const f = await fixture({ friendly: true, envelopeOnly: true });
  try {
    let out = await f.run.advance(ordersFor(f.bodies), .5, f.bodies);
    assert.equal(out.events.find(e => e.type === "fire-withheld")?.reason, "friendly-beam-obstruction");
    const bodies = clone(out.frame.bodies), friend = bodies.find(b => b.id === "friend");
    for (const m of friend.modules) m.hp = 0;
    friend.alive = false;
    const events = [];
    out = await f.run.advance(ordersFor(bodies), .5, bodies); events.push(...out.events);
    for (let i = 0; i < 4 && !events.some(e => e.type === "fire"); i++) {
      out = await f.run.advance(ordersFor(bodies), .5); events.push(...out.events);
    }
    const ended = events.findIndex(e => e.type === "friendly-navigation-ended" && e.actorId === "gun" && e.friendlyId === "friend");
    assert.ok(ended >= 0, JSON.stringify(events.map(e => [e.type, e.reason])));
    assert.ok(!events.slice(ended).some(e => e.type === "fire-withheld" && e.reason === "friendly-beam-obstruction"));
    assert.ok(events.slice(ended).some(e => e.type === "fire"));
  } finally { f.run.close(); }
});
test("v19 friendly fire uses current maneuvered positions and ends obstruction at own loss without a beacon", async t => {
  const f = await fixture({ friendly: true, rulesVersion: 19 });
  t.after(() => f.run.close());
  let out = await f.run.advance(ordersFor(f.bodies), .05, f.bodies);
  assert.ok(out.events.some(e => e.type === "fire-withheld" &&
    ["friendly-beam-obstruction", "target-occluded"].includes(e.reason)));
  let bodies = clone(out.frame.bodies), friend = bodies.find(b => b.id === "friend");
  friend.y += 100; friend.vy = 10;
  out = await f.run.advance(ordersFor(bodies), .05, bodies);
  assert.ok(out.events.some(e => e.type === "fire"), "no navigation cadence or light-delay wait after a maneuver");
  bodies = clone(out.frame.bodies); friend = bodies.find(b => b.id === "friend");
  friend.y = 100; friend.vy = 0;
  for (const m of friend.modules) m.hp = 0;
  friend.alive = false;
  out = await f.run.advance(ordersFor(bodies), 1, bodies);
  assert.ok(out.events.some(e => e.type === "fire"));
  assert.ok(out.events.every(e => !["friendly-navigation", "friendly-navigation-ended"].includes(e.type)));
  assert.ok(!out.events.some(e => e.type === "fire-withheld" &&
    ["friendly-beam-obstruction", "target-occluded"].includes(e.reason)));
});
test("operator truth retains friendly blocker evidence without counting a withheld beam as a shot", async t => {
  const fs = require("node:fs/promises"), path = require("node:path");
  const { createTruthLedger } = require("../truth-ledger-store.cjs"), { query } = require("../truth-ledger.cjs");
  const { hashJSON } = require("../json-hash.cjs");
  await fs.mkdir(".test-work", { recursive: true });
  const dir = await fs.mkdtemp(path.resolve(".test-work/truth-blocker-"));
  const store = createTruthLedger({ logDir: dir, config: true }), sink = store.open({ matchId: "blocker" });
  const runs = [];
  t.after(async () => {
    for (const f of runs) f.run.close();
    await store.close(); await fs.rm(dir, { recursive: true, force: true });
  });
  const on = await fixture({ friendly: true, envelopeOnly: true, onTruthEvent(type, at, details, bodies) {
    sink.combat(at + 17, type, { ...details, timeOrigin: 17 }, bodies);
  } });
  runs.push(on);
  const off = await fixture({ friendly: true, envelopeOnly: true });
  runs.push(off);
  const observed = await on.run.advance(ordersFor(on.bodies), .5, on.bodies);
  const control = await off.run.advance(ordersFor(off.bodies), .5, off.bodies);
  assert.equal(hashJSON(observed), hashJSON(control));
  await store.flush();
  const ledger = path.join(dir, "truth", "blocker");
  const held = (await query(ledger, "timeline", { kind: "fire-withheld" })).rows
    .find(r => r.reason === "friendly-beam-obstruction");
  const receipt = observed.events.find(e => e.type === "fire-withheld");
  assert.ok(held);
  assert.deepEqual(held.solution, receipt.solution);
  assert.equal(held.time, receipt.time + 17);
  assert.equal(held.solution.blocker.id, "friend");
  assert.ok(held.solution.relation.suggestedSeparationKm > 0);
  assert.equal((await query(ledger, "shots")).total, 0);
});
test("opt-in age stop suppresses real emitted pulses without retiring delivered tracks", async () => {
  const f = await fixture();
  try {
    Object.assign(f.laser.mission, { firePolicy: "eliminate", maxEvidenceAge: 0 });
    f.gun.orders.laser = clone(f.laser.mission);
    const stopped = await f.run.advance(ordersFor(f.bodies), 1, f.bodies);
    assert.ok(!stopped.events.some(e => e.type === "fire"));
    const counters = stopped.frame.bodies.find(b => b.id === f.gun.id).fireControlCounters;
    assert.ok(counters.targets.find(t => t.contactId === f.contact.id).withheld["max-evidence-age"] > 0);
    assert.ok(stopped.frame.contacts.some(t => t.id === f.contact.id), "stop is not retirement");
    const bodies = clone(stopped.frame.bodies), gun = bodies.find(b => b.id === f.gun.id);
    gun.fireControlCounters.targets = Array.from({ length: 64 }, (_, i) =>
      ({ contactId: `prior-window-${i}`, pulsesEmitted: 0, evaluated: 1, eligible: 0, withheld: { "stale-track": 1 } }));
    gun.orders.laser.maxEvidenceAge = null;
    gun.modules.find(m => m.id === f.laser.id).mission.maxEvidenceAge = null;
    const resumed = await f.run.advance(ordersFor(bodies), 1, bodies);
    assert.ok(resumed.events.some(e => e.type === "fire"), "null retains ordinary eliminate behavior");
    const resumedCounters = resumed.frame.bodies.find(b => b.id === f.gun.id).fireControlCounters;
    assert.ok(resumedCounters.targets.find(t => t.contactId === f.contact.id).pulsesEmitted > 0);
    const ownShots = resumed.events.filter(e => e.type === "fire" && e.actorId === f.gun.id).length;
    assert.equal(resumedCounters.pulsesEmitted, ownShots);
    assert.equal(resumedCounters.modules[f.laser.id].pulsesEmitted, ownShots);
    assert.equal(resumedCounters.modules[f.laser.id].nextFire, resumed.frame.bodies.find(b => b.id === f.gun.id).modules.find(m => m.id === f.laser.id).nextFire);
    assert.equal(resumedCounters.startedAt, stopped.frame.time, "accepted advances reopen the bounded target window");
  } finally { f.run.close(); }
});
test("G18 actual firing displaces 64 rejected diagnostic targets without losing pulse attribution", async () => {
  const f = await fixture({ lasers: 2 });
  try {
    const missing = Array.from({ length: 64 }, (_, i) => `undelivered-${i}`);
    const firing = f.gun.modules.filter(m => m.type === "laser")[1];
    firing.mission = clone(f.laser.mission);
    Object.assign(f.laser.mission, { targetId: missing[0], targetIds: missing });
    f.gun.orders.laser = clone(f.laser.mission);
    const out = await f.run.advance(ordersFor(f.bodies), 1, f.bodies);
    const pulses = out.events.filter(e => e.type === "fire" && e.actorId === f.gun.id).length;
    assert.ok(pulses > 0);
    const counters = out.frame.bodies.find(b => b.id === f.gun.id).fireControlCounters;
    assert.equal(counters.pulsesEmitted, pulses);
    assert.equal(counters.targets.length, 64);
    assert.equal(counters.targets.find(t => t.contactId === f.contact.id).pulsesEmitted, pulses);
    assert.equal(counters.modules[firing.id].pulsesEmitted, pulses);
  } finally { await f.run.close(); }
});
test("Rime's exact below-horizon geometry emits nothing, spends nothing, and fires immediately when clear", async () => {
  for(const policy of ["standard","eliminate"]){
  const f=await fixture({rime:true});
  try {
    f.laser.mission.firePolicy=policy;f.gun.orders.laser=clone(f.laser.mission);
    const target=f.bodies.find(b=>b.id==="target"),dx=target.x-f.gun.x,dy=target.y-f.gun.y;
    const rx=f.gun.x+5245994.135256798,ry=f.gun.y-1285404.5644820202;
    const fraction=-(rx*dx+ry*dy)/(dx*dx+dy*dy);
    assert.ok(Math.abs(Math.hypot(dx,dy)-1722.8213930135637)<1e-7);
    assert.ok(Math.abs(1966.3642221828923-Math.hypot(rx+fraction*dx,ry+fraction*dy)-99.23934937543936)<1e-7);
    f.setObstacle(obstacle("planet-4",-5245994.135256798,1285404.5644820202,1966.3642221828923));
    const before={nextFire:f.laser.nextFire,shotIndex:f.laser.launchedShotIndex,aimCursor:f.laser.laserAimCursor,
      estimatedDamage:f.contact.estimatedDamage};
    const blocked=await f.run.advance({},1,f.bodies);
    assert.equal(blocked.events.some(e=>e.type==="fire"),false,JSON.stringify({contact:f.contact,gun:f.gun,events:blocked.events.filter(e=>e.type.startsWith("fire"))}));
    const withheld=blocked.events.find(e=>e.type==="fire-withheld");
    const feedback = blocked.frame.bodies.find(b => b.id === f.gun.id).fireControlCounters.targets
      .find(row => row.contactId === f.contact.id);
    assert.ok(feedback.withheld["target-occluded"] > 0);
    assert.equal(feedback.pulsesEmitted, 0);
    assert.equal(feedback.occlusion.recoveryForecast.aroundBodyId, "planet-4");
    assert.equal(withheld.reason,"target-occluded");assert.equal(withheld.solution.blocker.id,"planet-4");
    assert.equal(withheld.solution.status,"no-solution");assert.match(withheld.solution.recovery,/clear line of sight/);
    const after=blocked.frame.bodies.find(b=>b.id===f.gun.id).modules.find(m=>m.id===f.laser.id);
    assert.equal(after.nextFire,before.nextFire);assert.equal(after.launchedShotIndex,before.shotIndex);
    assert.equal(after.laserAimCursor,before.aimCursor);
    assert.equal(blocked.frame.contacts.find(q=>q.id===f.contact.id).estimatedDamage,before.estimatedDamage);
    assert.equal(blocked.events.some(e=>["beam-occulted","damage","shield"].includes(e.type)),false);
    assert.equal(blocked.frame.beams.length,0);
    assert.equal(blocked.frame.emissionEvents.some(e=>e.kind==="laser"),false);
    f.setObstacle(null);
    const clear=await f.run.advance({},.5);
    assert.equal(clear.events.find(e=>e.type==="fire")?.time,blocked.frame.time);
    assert.ok(clear.events.some(e=>["hit","beam-tail"].includes(e.type)));
  } finally {f.run.close();}
  }
});
test("a clear or beyond-target public body does not prevent real pulses", async () => {
  for(const geometry of [obstacle("off-ray",300,120,10),obstacle("behind-target",600,100,10)]){
    const f=await fixture();
    try{
      f.setObstacle(geometry);
      const out=await f.run.advance({},.5,f.bodies);
      assert.ok(out.events.some(e=>e.type==="fire"));
      assert.ok(out.events.some(e=>["hit","beam-tail"].includes(e.type)&&e.bodyId==="target"));
    }finally{f.run.close();}
  }
});
test("v21 collision-avoidance disable does not allow laser fire through a public surface", async () => {
  const f = await fixture({ rulesVersion: 21 });
  try {
    f.gun.orders.surfaceAvoidance = false;
    f.setObstacle(obstacle("limb", 300, 100, 10));
    const output = await f.run.advance({}, .5, f.bodies);
    assert.ok(output.events.some(e => e.type === "fire-withheld" && e.reason === "target-occluded"));
    assert.ok(!output.events.some(e => e.type === "fire"));
  } finally { f.run.close(); }
});
test("public moving occluders, not their starting positions, determine actual emission", async () => {
  for(const [y,vy,blocked]of [[120,-100,true],[100,100,false]]){
    const f=await fixture();
    try{
      const t=f.out.frame.time;
      const geometry=(a,b)=>[{id:"moving-public",layer:0,radius:5,
        from:{x:300,y:y+vy*((a-t)*299792.458/1000)},
        to:{x:300,y:y+vy*((b-t)*299792.458/1000)}}];
      f.setObstacle(geometry);
      const out=await f.run.advance({},.05,f.bodies);
      assert.equal(out.events.some(e=>e.type==="fire"),!blocked);
    }finally{f.run.close();}
  }
});
async function amendTracks(f, mutate = () => {}) {
  const Codec = require("../combat-checkpoint.js"), checkpoint = f.run.checkpoint();
  const state = Codec.unpack(checkpoint.state, v => {
    const random = () => .5; random.checkpoint = () => v; return random;
  });
  for (const obs of state.observers.values()) for (const q of obs.contacts)
    if (q.kind === "track") mutate(q);
  checkpoint.state = Codec.pack(state); f.run.close();
  f.run = f.createRun({ ...f.runtime, restoreCheckpoint: checkpoint });
  f.out = await f.run.start();
  f.contact = f.out.frame.contacts.find(q => q.id === f.contact.id);
}
const ordersFor = bodies => Object.fromEntries(bodies.map(b => [b.id, {
  ...b.orders, moduleMissions: Object.fromEntries(b.modules.filter(m => m.mission).map(m => [m.id, m.mission])),
}]));
test("non-allied interposer uses its own solution for explicit and auto fire", async () => {
  for(const automatic of [false,true])for(const policy of ["standard","eliminate"]){
    const f=await fixture({second:true});
    try{
      await amendTracks(f);
      f.laser.mission.mode=automatic?"auto":"track";f.laser.mission.firePolicy=policy;
      if(automatic&&policy==="eliminate")continue;
      f.gun.orders.laser=clone(f.laser.mission);
      const front=f.out.frame.contacts.filter(q=>q.ownerId==="gun"&&q.kind==="track"&&q.observations>=3)
        .sort((a,b)=>Math.abs(a.x-300)-Math.abs(b.x-300))[0];
      assert.notEqual(front.id,f.contact.id);
      const out=await f.run.advance(ordersFor(f.bodies),.5,f.bodies),shots=out.events.filter(e=>e.type==="fire");
      assert.ok(shots.length,JSON.stringify({automatic,policy,time:out.time,events:out.events,contacts:out.frame.contacts,
        gun:out.frame.bodies.find(b=>b.id==="gun")}));assert.ok(shots.every(e=>e.contactId===front.id));
      if(!automatic){
        assert.deepEqual(shots[0].engagement,{reason:"engaged-interposer",targetId:f.contact.id,interposerId:front.id});
        assert.ok(out.events.some(e=>e.type==="engaged-interposer"&&e.targetId===f.contact.id&&e.interposerId===front.id));
        const ship={...f.gun,inventory:f.gun.modules,systems:f.gun.orders,laserNextFire:f.laser.nextFire};
        const forecast=I.engagement(ship,f.contact,f.out.frame.time,{...S,SENSOR:{...S.SENSOR,...f.cfg}},{
          contacts:f.out.frame.contacts.filter(q=>q.ownerId==="gun"),bodies:[]});
        assert.equal(forecast.modules[0].reason,"engaged-interposer");
        assert.equal(forecast.modules[0].engagedContactId,front.id);
        assert.equal(forecast.modules[0].eligible,true);
      }
    }finally{f.run.close();}
  }
});
test("A>B>C prefers clear B, otherwise engages enemy interposer C", async () => {
  for (const unavailable of [false, true]) for (const policy of ["standard", "eliminate"]) {
  const f=await fixture({second:true,alternative:true});
  try{
    await amendTracks(f,q=>{
      q.aliases=[`alias:${q.id}`];
      if(unavailable&&Math.abs(q.y-140)<1)q.observations=1;
    });
    const contacts=f.out.frame.contacts.filter(q=>q.ownerId==="gun"&&q.kind==="track");
    const front=contacts.find(q=>Math.abs(q.x-300)<1),alternative=contacts.find(q=>Math.abs(q.y-140)<1);
    assert.ok(front&&alternative);
    const resolve=id=>policy==="eliminate"?`alias:${id}`:id;
    const mission={...f.laser.mission,targetId:resolve(f.contact.id),
      targetIds:[f.contact.id,alternative.id,front.id].map(resolve),width:2*Math.PI,firePolicy:policy};
    f.laser.mission=mission;f.gun.orders.laser=clone(mission);
    const ship={...f.gun,inventory:f.gun.modules,systems:f.gun.orders,laserNextFire:f.laser.nextFire};
    const forecast=I.engagement(ship,f.contact,f.out.frame.time,{...S,SENSOR:{...S.SENSOR,...f.cfg}},{contacts,bodies:[]});
    assert.equal(forecast.modules[0].engagedContactId,unavailable?front.id:alternative.id);
    assert.equal(forecast.modules[0].eligible,true);
    const out=await f.run.advance(ordersFor(f.bodies),.5,f.bodies),shots=out.events.filter(e=>e.type==="fire");
    assert.ok(shots.length,JSON.stringify({unavailable,policy,events:out.events,contacts:out.frame.contacts}));
    assert.ok(shots.every(e=>e.contactId===(unavailable?front.id:alternative.id)));
    assert.equal(out.events.some(e=>e.type==="engaged-interposer"),unavailable);
    if(unavailable)assert.deepEqual(shots[0].engagement,{
      reason:"engaged-interposer",targetId:f.contact.id,interposerId:front.id});
  }finally{f.run.close();}
  }
});
test("stale explicit primary falls through only to an authorized priority alternative", async () => {
  for (const listed of [false, true]) {
    const f = await fixture({ second: true, alternative: true });
    try {
      const oldId = f.contact.id;
      await amendTracks(f, q => {
        if (q.id === oldId) q.measurementEpoch = f.out.frame.time - 20;
      });
      const contacts = f.out.frame.contacts.filter(q => q.ownerId === "gun" && q.kind === "track");
      const alternative = contacts.find(q => Math.abs(q.y - 140) < 1);
      assert.ok(alternative);
      const mission = { ...f.laser.mission, targetId: oldId, targetIds: listed ? [oldId, alternative.id] : null,
        width: 2 * Math.PI, firePolicy: "standard" };
      f.laser.mission = mission; f.gun.orders.laser = clone(mission);
      const ship = { ...f.gun, inventory: f.gun.modules, systems: f.gun.orders, laserNextFire: f.laser.nextFire };
      const forecast = I.engagement(ship, f.contact, f.out.frame.time, { ...S, SENSOR: { ...S.SENSOR, ...f.cfg } }, { contacts, bodies: [] });
      assert.equal(forecast.modules[0].eligible, listed);
      if (listed) assert.equal(forecast.modules[0].engagedContactId, alternative.id);
      else assert.ok(forecast.modules[0].withheldReasons.includes("stale-track"));
      const out = await f.run.advance(ordersFor(f.bodies), .5, f.bodies), shots = out.events.filter(e => e.type === "fire");
      assert.equal(shots.length > 0, listed);
      assert.ok(shots.every(e => e.contactId === alternative.id));
    } finally { f.run.close(); }
  }
});
test("a delivered interposer needs no inferred intent classification to engage", async () => {
  const f=await fixture({second:true});
  try{
    await amendTracks(f);
    const before=f.laser.nextFire;
    const out=await f.run.advance({},.5,f.bodies);
    const engagement=out.events.find(e=>e.type==="engaged-interposer");
    assert.ok(engagement);
    assert.ok(out.events.some(e=>e.type==="fire"&&e.contactId===engagement.interposerId));
    const laser=out.frame.bodies.find(b=>b.id==="gun").modules.find(m=>m.id===f.laser.id);
    assert.ok(laser.nextFire>before);
  }finally{f.run.close();}
});
test("known friendly hull occludes without self-occlusion or hidden IDs in actual withheld diagnostics", async () => {
  const f=await fixture({friendly:true});
  try{
    const out=await f.run.advance({},.5,f.bodies);
    assert.equal(out.events.some(e=>e.type==="fire"),false);
    const e=out.events.find(e=>e.type==="fire-withheld");
    assert.equal(e.reason,"target-occluded");assert.equal(e.solution.blocker.id,"friend");
    assert.equal(e.solution.blocker.kind,"friendly-navigation");
  }finally{f.run.close();}
});
test("unreceived physical hulls and nonpublic obstacles cannot prune or silently redirect fire", async () => {
  const emissions=[];
  for(const kind of ["clear","hull","rock"]){
    const hidden=kind==="hull";
    const f=await fixture({hidden});
    try{
      if(kind==="rock")f.setObstacle(obstacle("unknown-rock",300,100,10),false);
      assert.ok(!f.out.frame.contacts.some(q=>q.ownerId==="gun"&&Math.abs(q.x-300)<5));
      const out=await f.run.advance({},.5,f.bodies),shots=out.events.filter(e=>e.type==="fire");
      assert.ok(shots.length);assert.ok(shots.every(e=>e.contactId===f.contact.id));
      const {time,contactId,energy,predictedX,predictedY,hitProbability}=shots[0];
      emissions.push({time,contactId,energy,predictedX,predictedY,hitProbability});
      if(hidden)assert.ok(out.events.some(e=>["hit","beam-tail"].includes(e.type)&&e.bodyId==="front"));
      else if(kind==="rock")assert.ok(out.events.some(e=>e.type==="beam-occulted"&&e.obstacleId==="unknown-rock"));
      assert.ok(!out.events.some(e=>e.type==="fire-withheld"&&e.reason==="target-occluded"));
    }finally{f.run.close();}
  }
  assert.deepEqual(emissions[1],emissions[0]);assert.deepEqual(emissions[2],emissions[0]);
});
test("system engagement preview reuses public-body occlusion and returns structured no-solution", async () => {
  const f=await fixture({rime:true});
  try{
    const ship={...f.gun,inventory:f.gun.modules,systems:f.gun.orders};
    const bodies=[{id:"planet-4",radius:1966.3642221828923}];
    const api={...S,SENSOR:{...f.cfg},bodyPose:()=>({x:-5245994.135256798,y:1285404.5644820202})};
    const result=I.engagement(ship,f.contact,f.out.frame.time,api,{bodies,contacts:[f.contact]});
    assert.equal(result.modules[0].eligible,false);assert.ok(result.withheldReasons.includes("target-occluded"));
    assert.equal(result.modules[0].visibility.blocker.id,"planet-4");
    assert.equal(result.modules[0].expectedDose,0);
    assert.ok(!result.unchecked.includes("body occlusion"));
  }finally{f.run.close();}
});
test("receiver-scoped full-arc forecasts reuse candidates without changing each target's diagnostics", async () => {
  const f = await fixture({ second: true, lasers: 2 });
  try {
    const ship = { ...f.gun, systems: f.gun.orders,
      inventory: f.gun.modules.map(m => m.type === "laser" ? { ...m, mission: {
        ...f.gun.orders.laser, enabled: true, mode: "auto", width: Math.PI * 2,
      } } : m) };
    const contacts = f.out.frame.contacts.filter(q => q.ownerId === ship.id);
    const api = { ...S, SENSOR: f.cfg }, memo = {};
    for (const target of contacts) {
      const knowledge = { contacts, friendlies: [], bodies: [] };
      assert.deepEqual(I.engagement(ship, target, f.out.frame.time, api, { ...knowledge, memo }),
        I.engagement(ship, target, f.out.frame.time, api, knowledge));
    }
    assert.ok(memo.laserCandidates.size > 0);
    const later = f.out.frame.time + .05;
    const target = contacts.find(q => q.kind === "track");
    assert.deepEqual(I.engagement(ship, target, later, api, { contacts, friendlies: [], memo }),
      I.engagement(ship, target, later, api, { contacts, friendlies: [] }));
  } finally { f.run.close(); }
});
test("forecast shares fixed-epoch pointing across aim candidates but picks up changed missions", async () => {
  const f = await fixture({ second: true, lasers: 2 });
  try {
    const mission = { ...f.gun.orders.laser, enabled: true, mode: "auto", width: Math.PI * 2 };
    const ship = { ...f.gun, systems: { ...f.gun.orders, laser: mission },
      inventory: f.gun.modules.map(m => m.type === "laser" ? { ...m, mission } : m) };
    const contacts = f.out.frame.contacts.filter(q => q.ownerId === ship.id);
    const target = contacts.find(q => q.kind === "track");
    const time = f.out.frame.time, knowledge = { contacts, bodies: [], friendlies: [] };
    let projections = 0;
    const api = { ...S, SENSOR: f.cfg, systemPointing(...args) {
      if (args[1] === mission) projections++;
      return S.systemPointing(...args);
    } };
    const open = I.engagement(ship, target, time, api, knowledge);
    assert.ok(open.modules.some(m => m.eligible));
    assert.equal(projections, 1, "two lasers and multiple candidates share the same forecast pointing");
    Object.assign(mission, { mode: "fixed", heading: Math.PI, width: .1 });
    const blocked = I.engagement(ship, target, time, api, knowledge);
    assert.ok(blocked.modules.every(m => m.withheldReasons.includes("pointing-arc")));
    assert.equal(projections, 2, "a later invocation at the same epoch reads the changed mission");
  } finally { f.run.close(); }
});

test("scoped bubble frames defer hull views while retaining exact old-frame evidence", async () => {
  const f = await fixture({ friendly: true, rulesVersion: 20 });
  const reference = f.createRun({ retainContacts: true, publishDiagnostics: false, frameHistory: false });
  const scoped = f.createRun({ retainContacts: true, publishDiagnostics: false, frameHistory: false, scopedFrames: true });
  try {
    await reference.start(); await scoped.start();
    const expected = await reference.advance({}, 1), retained = await scoped.advance({}, 1);
    const prior = clone(expected.frame);
    assert.ok(C.sharedFrameContacts(retained.frame).length < prior.contacts.length);
    const imports = new Map();
    for (const q of prior.contacts) imports.set(q.id, Object.assign(imports.get(q.id) || {}, q));
    assert.deepEqual(clone(C.lastFrameContacts(retained.frame)), [...imports.values()]);
    await reference.advance({}, .5); await scoped.advance({}, .5);
    assert.deepEqual(clone(retained.frame), prior);
    assert.deepEqual(C.sharedFrameContacts(retained.frame).filter(q => q.ownerId === "gun"),
      retained.frame.contacts.filter(q => q.ownerId === "gun"));
  } finally { reference.close(); scoped.close(); f.run.close(); }
});
test("public orbit broad phase retains moving and tangent bodies but skips remote geometry", () => {
  const bodies = [
    { id: "star", radius: 1 },
    { id: "crossing", parentId: "star", radius: 2, orbitRadius: 100, period: 4, phase: Math.PI / 2, direction: 1 },
    { id: "remote", parentId: "star", radius: 2, orbitRadius: 10000, period: 1000, phase: 0, direction: 1 },
  ];
  const beam = { from: { x: 90, y: -5 }, to: { x: 110, y: -5 } };
  const candidates = S.publicBeamObstacles(bodies, 0, 1, 0, beam);
  assert.deepEqual(candidates.map(q => q.id), ["crossing"]);
  assert.deepEqual(candidates[0].to, S.bodyPose(bodies, "crossing", 1));
  const tangent = { from: { x: -10, y: 1 }, to: { x: 10, y: 1 } };
  assert.ok(S.publicBeamObstacles(bodies, 0, .001, 0, tangent).some(q => q.id === "star"));
  assert.deepEqual(S.publicBeamObstacles(bodies, 0, 1, 2, beam), []);
});
test("blocked-to-clear firing and private diagnostics are pause-invariant", async () => {
  const Feedback = require("../fire-control-feedback.js");
  async function history(parts){
    const f=await fixture();
    try{
      const t=f.out.frame.time,events=[];
      const w={time:t,ships:clone(f.out.frame.bodies)};
      Feedback.begin(w);
      f.setObstacle(obstacle("moving-public",300,100-200*t,10,0,200));
      let out;
      for(const [i,seconds]of parts.entries()){
        out=await f.run.advance({},seconds,i===0?f.bodies:undefined);
        events.push(...out.events.filter(e=>e.type!=="orders-locked"));
        w.time=out.frame.time;
        for(const body of out.frame.bodies) Feedback.accept(w,w.ships.find(s=>s.id===body.id),body.fireControlCounters);
      }
      return {events,bodies:out.frame.bodies.map(({fireControlCounters,...body})=>body),
        contacts:out.frame.contacts,fireControl:w.ships.map(s=>s.fireControl)};
    }finally{f.run.close();}
  }
  assert.deepEqual(await history(Array(20).fill(.05)),await history([1]));
});
