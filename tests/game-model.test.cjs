"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const G = require("../game-model.js");
const M = require("../combat-model.js");

function duel() {
  const c = M.createFairScenario({ id: "test", budgetPoints: 9,
    units: [{ id: "objective", objective: true, placement: "fleet",
      modules: { hull: 1, drive: 1, sensor: 1, laser: 1, shield: 1 }, doctrine: "coast" }] },
  { id: "target", units: [{ id: "target", modules: { hull: 1, drive: 1, sensor: 1, warhead: 1 }, doctrine: "coast" }] },
  { attackBudgetPoints: 5, duration: 16, proximityRange: 0 });
  Object.assign(c, { mu: 0, ownShieldBlocksFire: true, weaponsFreeAt: 8, hitThreshold: 0 });
  c.bodies.forEach((b, i) => {
    Object.assign(b, { x: 200 + i * 60, y: 0, vx: 0, vy: 0,
      orders: G.defaultOrders({ modules: { laser: 1 }, heading: i ? Math.PI : 0 }) });
    b.orders.navigation.mode = "coast";
    b.orders.laser.mode = "fixed"; b.orders.laser.width = Math.PI / 2;
    b.orders.shield.width = Math.PI / 2;
  });
  return c;
}

test("launch orders accept only the default trigger while preserving omitted-trigger defaults", () => {
  const order = G.defaultOrders();
  assert.equal(order.launch.trigger, undefined);
  assert.doesNotThrow(() => M.validateOrders(order));
  assert.doesNotThrow(() => M.validateOrders({ ...order,
    launch: { ...order.launch, trigger: "delivered-contact" } }));

  assert.throws(() => M.validateOrders({ ...order,
    launch: { ...order.launch, trigger: "any-contact" } }), error => {
    const issue = error.issues?.find(row => row.path === "launch.trigger");
    assert.ok(issue);
    assert.equal(issue.field, "trigger");
    assert.deepEqual(issue.alternatives, ["delivered-contact"]);
    return true;
  });
});

test("all eight authored starters spend their full 14-point allowances on modules", () => {
  for (const s of G.scenarios) for (const role of ["attacker", "defender"]) {
    const plan = G.createPlan(s.id, role), v = G.validatePlan(plan), preview = G.preview(plan);
    assert.equal(v.valid, true, v.errors.join("; "));
    assert.equal(v.budget, 14);
    assert.equal(v.spent, 14);
    assert.equal(plan.ships.reduce((sum, ship) => sum + G.cost(ship), 0), 14, "reserves are counted once");
    assert.equal(preview.contacts.length, 0);
    assert.equal(preview.own.length, plan.ships.length);
    assert.ok(preview.paths.length > 0);
  }
});

test("all operations and roles send fully purchased player and opponent manifests into live recon", async () => {
  const fs = require("node:fs"), path = require("node:path"), vm = require("node:vm");
  const Plans = require("../fair-plans.js"), configs = [];
  // Capture the real adapter's engine boundary without exposing opponent truth through its public API.
  const sandbox = { module: { exports: {} }, require: name => name === "./combat-model.js" ? {
    ...M, createPhasedRun(config, options) {
      configs.push(config);
      return M.createPhasedRun(config, options);
    },
  } : require(path.resolve(__dirname, "..", name)) };
  vm.runInNewContext(fs.readFileSync(path.resolve(__dirname, "../game-model.js"), "utf8"), sandbox);
  const game = sandbox.module.exports;
  const hardwareCost = body => body.modules.reduce((sum, module) => sum + Plans.MODULE_COSTS[module.type], 0) +
    (body.quantumEndpointCount || 0) * Plans.MODULE_COSTS["quantum-endpoint"] +
    (body.payloads || []).reduce((sum, payload) => sum + hardwareCost(payload.body), 0);
  for (const scenario of game.scenarios) for (const role of ["attacker", "defender"]) {
    const plan = game.createPlan(scenario.id, role), { frame } = await game.begin(plan);
    assert.equal(frame.time, 8);
    const config = configs.at(-1);
    for (const [side, team] of [["attacker", "enemy"], ["defender", "friendly"]]) {
      const bill = config.resourceLedger[side], bodies = config.bodies.filter(b => b.team === team);
      assert.equal(bill.budgetPoints, 14, `${scenario.id}/${role}/${side}`);
      assert.equal(bill.spentPoints, 14);
      assert.equal(bill.unspentPoints, 0);
      assert.equal(bodies.reduce((sum, body) => sum + hardwareCost(body), 0), 14, "physical purchases match the bill");
    }
  }
  assert.equal(configs.length, 8);
});

test("underspent saved drafts retain their equipment and remain playable without automatic purchases", async () => {
  for (const role of ["attacker", "defender"]) {
    const plan = G.createPlan("crossing-watch", role);
    for (const ship of plan.ships) ship.modules.drive = 1;
    const saved = JSON.stringify(plan), validation = G.validatePlan(plan);
    assert.equal(validation.valid, true);
    assert.equal(validation.spent, role === "attacker" ? 11 : 12);
    assert.equal(G.preview(plan).own.reduce((sum, ship) => sum + G.cost(ship), 0), validation.spent);
    const { frame } = await G.begin(plan);
    assert.equal(frame.own.reduce((sum, ship) => sum + G.cost(ship), 0), validation.spent);
    assert.equal(JSON.stringify(plan), saved);
  }
});

test("vessel creation and regrouping never change the point cost of the same modules", () => {
  assert.equal("hull" in G.MODULE_COSTS, false, "hulls are not shop modules");
  const missile = { modules: { drive: 1, warhead: 1 } };
  const rest = { modules: { drive: 1, sensor: 1, laser: 1 } };
  const combined = { modules: { drive: 2, sensor: 1, laser: 1, warhead: 1 } };
  assert.equal(G.cost(missile), 2);
  assert.equal(G.cost({ modules: { hull: 1, ...missile.modules } }), 2, "old saved drafts have no hull fee");
  assert.equal(G.cost(combined), G.cost(rest) + G.cost(missile));
  const Plans = require("../fair-plans.js");
  assert.equal(Plans.vehicleCost({ ...rest, payloads: [missile] }), G.cost(combined));
  const plan = G.createPlan("crossing-watch", "defender");
  plan.ships[0].modules = { hull: 1 };
  assert.equal(G.validatePlan(plan).valid, false, "free empty containers are not playable objectives");
  plan.ships[0].modules = { drive: 1, warhead: 1 };
  assert.equal(G.validatePlan(plan).valid, true, "no hull marker is required to assemble a vessel");
});

test("invalid budgets, unowned targeting, overlapping hulls and nested reserves cannot start", () => {
  let plan = G.createPlan("crossing-watch", "attacker");
  plan.ships[0].modules.laser = 8;
  assert.equal(G.validatePlan(plan).valid, false);
  plan = G.createPlan("crossing-watch", "attacker");
  plan.ships[0].orders.navigation.targetId = "secret-enemy";
  assert.equal(G.validatePlan(plan).valid, false);
  plan = G.createPlan("crossing-watch", "defender");
  Object.assign(plan.ships[1], { x: plan.ships[0].x, y: plan.ships[0].y });
  assert.equal(G.validatePlan(plan).valid, false);
  plan.ships.forEach((s, i) => { s.carrierId = plan.ships[1 - i].id; });
  assert.equal(G.validatePlan(plan).valid, false);
});

test("live reconnaissance pauses with contacts and resumes without resetting physics or inference", async () => {
  const c = duel(), run = M.createPhasedRun(c, { pauseAt: 8, playerTeam: "friendly" });
  const phase = await run.start();
  assert.equal(phase.time, 8);
  assert.ok(phase.frame.contacts.some(q => q.ownerId === c.bodies[0].id && q.kind === "track"));
  const end = await run.resume({});
  const uninterrupted = M.runScenario(c);
  // 997da23: resuming opens a new fire-control counter window at the pause; physics is unchanged.
  const physical = frame => ({ ...frame, bodies: frame.bodies.map(({ fireControlCounters, ...body }) => body) });
  assert.deepEqual(physical(end.result.frames.at(-1)), physical(uninterrupted.frames.at(-1)));
  assert.ok(end.result.frames.at(-1).bodies.every(b => b.fireControlCounters.startedAt === 8));
  assert.ok(end.result.events.every(e => !["fire", "blast", "payload-launched"].includes(e.type) || e.time >= 8));
  assert.throws(() => run.resume({}), /not paused/);
});

test("own shield blocks covered outgoing rays until explicitly disabled", async () => {
  const c = duel(), id = c.bodies[0].id;
  const blocked = M.runScenario(c);
  assert.equal(blocked.events.filter(e => e.type === "fire" && e.actorId === id).length, 0);
  assert.ok(blocked.events.some(e => e.type === "fire-inhibited" && /Own active shield/.test(e.reason)));
  const run = M.createPhasedRun(c, { pauseAt: 8, playerTeam: "friendly" });
  await run.start();
  const order = structuredClone(c.bodies[0].orders); order.shield.enabled = false;
  const clear = await run.resume({ [id]: order });
  assert.ok(clear.result.events.some(e => e.type === "fire" && e.actorId === id));
  assert.equal(clear.result.frames.at(-1).bodies[0].shield.up, false);
});

test("a shield facing away permits fire, but a disjoint laser targeting arc suppresses it", () => {
  const c = duel(), id = c.bodies[0].id;
  c.bodies[0].orders.shield.heading = Math.PI;
  assert.ok(M.runScenario(c).events.some(e => e.type === "fire" && e.actorId === id));
  c.bodies[0].orders.laser.heading = Math.PI;
  assert.equal(M.runScenario(c).events.some(e => e.type === "fire" && e.actorId === id), false);
});

test("phase updates reject opposing vessels and unavailable contacts without consuming the pause", async () => {
  const c = duel(), run = M.createPhasedRun(c, { pauseAt: 8, playerTeam: "friendly" });
  await run.start();
  assert.throws(() => run.resume({ [c.bodies[1].id]: c.bodies[1].orders }), /purchased/);
  const order = structuredClone(c.bodies[0].orders); order.navigation.targetId = "hidden-real-enemy";
  assert.throws(() => run.resume({ [c.bodies[0].id]: order }), /delivered contact/);
  assert.equal((await run.resume({})).phase, "complete");
});

test("sensor off and passive-only orders alter actual exposure channels", () => {
  const c = duel(), id = c.bodies[0].id;
  c.bodies[0].orders.sensor.active = false;
  const passive = M.runScenario(c);
  assert.ok(passive.observations.some(o => o.observerId === id && o.channel === "scout"));
  assert.equal(passive.observations.some(o => o.observerId === id && o.channel === "targeter"), false);
  c.bodies[0].orders.sensor.mode = "off";
  assert.equal(M.runScenario(c).observations.some(o => o.observerId === id), false);
});

test("contact tracking steers shield and sensor from a selected delivered estimate", async () => {
  const c = duel(), id = c.bodies[0].id;
  c.bodies[1].y = 10;
  const run = M.createPhasedRun(c, { pauseAt: 8, playerTeam: "friendly" }), phase = await run.start();
  const target = phase.frame.contacts.find(q => q.ownerId === id && q.kind === "track");
  assert.ok(target);
  const order = structuredClone(c.bodies[0].orders);
  for (const key of ["shield", "sensor"]) Object.assign(order[key], { mode: "track", targetId: target.id });
  const { result } = await run.resume({ [id]: order }), last = result.frames.at(-1);
  assert.ok(last.bodies[0].shield.heading > 0.1 && last.bodies[0].shield.heading < 0.3);
  assert.ok(last.windows.filter(w => w.ownerId === id).every(w => Math.abs(w.heading - last.bodies[0].shield.heading) < 1e-8));
});

test("a selected intercept retains its ranged report after sensors go dark", async () => {
  const c = duel();
  c.duration = 32; c.weaponsFreeAt = 32;
  c.bodies[1].vx = -1;
  const id = c.bodies[0].id, run = M.createPhasedRun(c, { pauseAt: 8, playerTeam: "friendly" });
  const { frame } = await run.start(), target = frame.contacts.find(q => q.ownerId === id && q.kind === "track");
  assert.ok(target);
  const order = structuredClone(c.bodies[0].orders);
  order.sensor.mode = "off"; order.navigation.mode = "guided"; order.navigation.targetId = target.id;
  const { result } = await run.resume({ [id]: order });
  const remembered = result.frames.at(-1).contacts.find(q => q.ownerId === id && q.id === target.id);
  assert.ok(remembered?.stale && remembered.reportAge > 10);
  const commands = result.events.filter(e => e.type === "guidance" && e.actorId === id && e.time > 25);
  assert.ok(commands.length && commands.every(e => e.trackId === target.id && e.lastKnown));
});

test("plotting an intercept produces an editable bounded burn that reaches the predicted trajectory", () => {
  const ship = { id: "missile", x: 200, y: 40, vx: 1, vy: 0, mass: 3, alive: true, modules: { drive: 2, warhead: 1 } };
  const target = { id: "local", ownerId: ship.id, kind: "track", x: 260, y: 20, vx: -1, vy: 0,
    epoch: 8, receivedAt: 8, deliveredAt: 8 };
  const view = { time: 8, own: [ship], contacts: [target] }, burn = G.interceptBurn(view, ship.id, target.id);
  assert.equal(burn.mode, "burn");
  assert.equal(burn.targetId, null);
  assert.ok(burn.power >= 0 && burn.power <= 1 && burn.duration > 0 && burn.duration <= 112);
  let own = { ...ship }, goal = { ...target };
  const rated = M.driveRatedForce(2), force = { x: Math.cos(burn.heading) * rated * burn.power, y: Math.sin(burn.heading) * rated * burn.power };
  for (let t = 0; t < burn.duration;) {
    const dt = Math.min(.05, burn.duration - t);
    own = M.integrateStep(own, dt, M.DEFAULTS.mu, force, ship.mass, M.DEFAULTS.maxSpeed);
    goal = M.integrateStep(goal, dt, M.DEFAULTS.mu); t += dt;
  }
  assert.ok(Math.hypot(own.x - goal.x, own.y - goal.y) < 1, "burn reaches the extrapolated target without velocity matching");
  assert.throws(() => G.interceptBurn({ ...view, contacts: [] }, ship.id, target.id), /ranged report/);
  assert.throws(() => G.interceptBurn({ ...view, contacts: [{ ...target, kind: "bearing" }] }, ship.id, target.id), /ranged report/);
});

test("paired paid quantum endpoints do not create duplicate traffic within a shared bubble", () => {
  const c = M.createFairScenario({ id: "links", budgetPoints: 12, reportLink: "em", units: [
    { id: "a", objective: true, placement: "fleet", modules: { hull: 1, sensor: 1, "quantum-endpoint": 1 }, doctrine: "coast" },
    { id: "b", placement: "wing", modules: { hull: 1, drive: 1, "quantum-endpoint": 1 }, doctrine: "coast" },
    { id: "c", placement: "escort", modules: { hull: 1, sensor: 1 }, doctrine: "coast" },
  ] }, { id: "target", units: [{ id: "t", modules: { hull: 1, sensor: 1 }, doctrine: "coast" }] },
  { attackBudgetPoints: 3, duration: 12 });
  Object.assign(c, { hybridQuantum: true, mu: 0, centralRadius: 0, minSNR: .001 });
  c.bodies.forEach((body, i) => {
    Object.assign(body, { x: i === 3 ? 270 : 200, y: i * 5, vx: 0, vy: 0 });
    body.orders = G.defaultOrders({ modules: i === 1 ? {} : { sensor: 1 } });
    Object.assign(body.orders.sensor, { mode: "fixed", active: true, heading: 0, width: 1 });
  });
  const result = M.runScenario(c), ids = c.bodies.slice(0, 3).map(b => b.id);
  assert.equal(result.events.some(e => e.type === "report-sent" && ids.includes(e.sourceId) && ids.includes(e.receiverId)), false);
  const frame = result.frames.find(f => ids.every(id => f.contacts.some(q => q.ownerId === id && q.kind === "track")));
  assert.ok(frame, "every member receives the bubble ranging evidence");
  const contactsFor = id => frame.contacts.filter(q => q.ownerId === id && q.kind === "track").map(q => q.id);
  for (const id of ids.slice(1)) assert.deepEqual(contactsFor(id), contactsFor(ids[0]));
});

test("a sensorless missile guides on ranged bubble evidence without local measurements", () => {
  const c = M.createFairScenario({ id: "network", budgetPoints: 4, reportLink: "em", units: [
    { id: "eye", objective: true, placement: "fleet", modules: { sensor: 1 }, doctrine: "coast" },
    { id: "missile", placement: "escort", modules: { drive: 1, warhead: 1 } },
  ] }, { id: "target", units: [
    { id: "target", modules: { sensor: 1, drive: 1, warhead: 1 }, doctrine: "coast" },
  ] }, { attackBudgetPoints: 4, duration: 12 });
  Object.assign(c, { mu: 0, weaponsFreeAt: 12 });
  c.bodies.forEach((b, i) => {
    Object.assign(b, { x: i === 2 ? 270 : 200, y: i === 1 ? 20 : 0, vx: i === 2 ? -2 : 0, vy: 0 });
    b.orders = G.defaultOrders({ modules: i === 1 ? { drive: 1, warhead: 1 } : { sensor: 1 } });
    Object.assign(b.orders.sensor, { mode: "fixed", heading: i === 2 ? Math.PI : 0, width: 1 });
  });
  const id = c.bodies[1].id, eye = c.bodies[0].id;
  assert.equal(c.bodies[1].controller.type, "guided");
  assert.equal(c.bodies[1].orders.navigation.mode, "guided");
  const r = M.runScenario(c);
  const guide = r.events.find(e => e.type === "guidance" && e.actorId === id && e.trackId);
  assert.ok(guide, "delivered ranged evidence produces a selected intercept");
  assert.ok(Math.hypot(guide.fx, guide.fy) > 0, "guidance actually applies drive force");
  const deliveries = r.observations.filter(o => o.receiverId === eye && o.kind === "track");
  assert.ok(deliveries.length);
  assert.ok(guide.time >= deliveries[0].deliveredAt);
  assert.equal(r.observations.some(o => o.observerId === id), false, "no free local exposure");
  assert.equal(r.frames.some(f => f.windows.some(w => w.ownerId === id && w.active)), false);
  const shared = r.frames.find(f => f.contacts.some(q => q.ownerId === id && q.kind === "track"));
  const source = shared.contacts.find(q => q.ownerId === eye && q.kind === "track");
  const local = G.deliveredContact(shared, id, source.id);
  assert.ok(local);
  assert.equal(local.id, source.id, "bubble members share the delivered track address");
  assert.equal(G.deliveredContact({ contacts: [source] }, id, source.id), null, "undelivered evidence is not a target");
  c.shareSensorReportsByTeam.friendly = false;
  assert.ok(M.runScenario(c).events.some(e => e.type === "guidance" && e.actorId === id && e.trackId),
    "disabling radio does not split a shared picture");
});

test("changing a deceiver orientation affects distant sensors only after propagation", async () => {
  const c = M.createFairScenario({ id: "observer", budgetPoints: 3, units: [
    { id: "objective", objective: true, placement: "fleet", modules: { hull: 1, sensor: 1 }, doctrine: "coast" },
  ] }, { id: "concealed", units: [
    { id: "projector", modules: { hull: 1, deceiver: 1 }, doctrine: "coast", deceptionMode: "conceal" },
  ] }, { attackBudgetPoints: 3, duration: 12 });
  Object.assign(c, { mu: 0, concealFactor: 0, weaponsFreeAt: 8 });
  c.bodies.forEach((b, i) => {
    Object.assign(b, { x: 200 + 40 * i, y: 0, vx: 0, vy: 0, orders: G.defaultOrders() });
    b.orders.sensor.active = false;
  });
  const emitter = c.bodies[1];
  Object.assign(emitter.orders.deceiver, { effect: "conceal", heading: Math.PI, width: 1 });
  const run = M.createPhasedRun(c, { pauseAt: 8, playerTeam: "enemy" });
  await run.start();
  const order = structuredClone(emitter.orders); order.deceiver.heading = 0;
  const { result } = await run.resume({ [emitter.id]: order });
  const observations = result.observations.filter(o => o.observerId === c.bodies[0].id);
  assert.ok(observations.length > 0);
  assert.ok(observations.every(o => o.receivedAt >= 8.5 - 1e-8));
  assert.ok(observations.some(o => o.receivedAt <= 9.5));
});

test("playable adapter exposes only own ships and delivered contacts during either role's orders phase", async () => {
  for (const role of ["attacker", "defender"]) {
    const plan = G.createPlan("crossing-watch", role), { encounter, frame } = await G.begin(plan);
    assert.equal(frame.time, 8);
    assert.deepEqual(Object.keys(encounter), []);
    assert.ok(frame.own.every(b => plan.ships.some(s => s.id === b.id)));
    assert.ok(frame.contacts.every(c => frame.own.some(b => b.id === c.ownerId)));
    assert.ok(frame.contacts.every(c => !("truthBodyId" in c) && !("targetId" in c)));
    const orders = Object.fromEntries(plan.ships.map(s => [s.id, structuredClone(s.orders)]));
    const preview = G.previewOrders(encounter, orders);
    assert.equal(preview.time, 8);
    const result = await G.resolve(encounter, orders);
    assert.equal(result.frames.at(-1).time, 120);
    assert.ok(result.frames.every(f => f.own.every(b => b.team === (role === "attacker" ? "enemy" : "friendly"))));
    assert.ok(result.truthFrames.at(-1).own.some(b => b.enemy));
    assert.equal(result.opponentFrames.length, result.frames.length);
    const otherTeam = role === "attacker" ? "friendly" : "enemy";
    assert.ok(result.opponentFrames.every(f => f.own.every(b => b.team === otherTeam && !b.enemy)));
    for (const frames of [result.frames, result.opponentFrames]) for (const f of frames) {
      const own = new Set(f.own.map(b => b.id));
      assert.ok(f.contacts.every(q => own.has(q.ownerId) && !("truthBodyId" in q)));
      assert.ok(f.beams.every(b => own.has(b.actorId)));
      assert.ok(f.blasts.every(b => own.has(b.actorId)));
      assert.ok(f.contacts.every(q => q.evidenceIds.length <= 32));
    }
    const beams = result.truthFrames.flatMap(f => f.beams);
    assert.ok(beams.some(b => b.aimTrace && b.age > .5), "brief firing events remain visible between snapshots");
    assert.ok(beams.every(b => [b.from.x, b.from.y, b.headPos.x, b.headPos.y].every(Number.isFinite)));
    assert.ok(beams.filter(b => !b.aimTrace).every(b => Math.hypot(b.headPos.x - b.from.x, b.headPos.y - b.from.y) <= 10),
      "physical pulse segments remain short instead of drawing the entire traveled path");
    const kills = result.debriefEvents.filter(e => e.type === "kill");
    assert.ok(kills.length);
    assert.ok(kills.every(e => e.cause && /destroyed|detonated/.test(e.text)));
    assert.ok(kills.filter(e => e.cause === "laser").every(e => e.actorId && /laser fire from/.test(e.text)));
    assert.equal(typeof result.summary.won, "boolean");
    assert.ok(result.debriefFire.some(f => f.team === "friendly" && f.shots > 1),
      "Crossing Watch defenders continue firing after the player acquires contacts");
    await assert.rejects(G.resolve(encounter, orders), /already run/);
  }
});

test("opponent reserves and lingering blast effects are retained in debrief snapshots", async () => {
  const plan = G.createPlan("shield-break", "defender");
  plan.ships.forEach(s => { s.orders.laser.enabled = false; });
  const { encounter } = await G.begin(plan), result = await G.resolve(encounter, {});
  const blasts = result.truthFrames.flatMap(f => f.blasts);
  assert.ok(blasts.length);
  assert.ok(blasts.every(b => [b.x, b.y, b.radius, b.age].every(Number.isFinite)));
  assert.ok(blasts.some(b => b.age > 1), "blast rings linger beyond their old one-second window");
  assert.ok(result.debriefEvents.some(e => e.type === "blast" && /detonation/.test(e.text)));
  assert.ok(result.debriefEvents.filter(e => e.cause === "blast").every(e => e.actorId && e.trigger));
  const attack = G.createPlan("shield-break", "attacker");
  const other = await G.begin(attack), replay = await G.resolve(other.encounter, {});
  const reserve = replay.opponentFrames[0].own.find(s => s.carrierId);
  assert.ok(reserve, "opponent view includes purchased mounted reserves before release");
  assert.equal(reserve.team, "friendly");
  assert.ok(reserve.modules.warhead);
});

test("purchased attached interceptors survive assembly and remain editable at the phase boundary", async () => {
  const plan = G.createPlan("shield-break", "defender"), { encounter, frame } = await G.begin(plan);
  const reserve = frame.own.find(s => s.carrierId);
  assert.ok(reserve);
  const orders = Object.fromEntries(plan.ships.map(s => [s.id, structuredClone(s.orders)]));
  orders[plan.ships[0].id].shield.enabled = false;
  const result = await G.resolve(encounter, orders);
  assert.ok(result.events.some(e => e.type === "payload-launched"));
  assert.ok(result.frames.some(f => f.own.some(s => s.id === reserve.id && !s.carrierId)));
  assert.ok(result.laserTargets.some(s => s.fullyDeflected > 0 && s.damageEnergy === 0),
    "debrief distinguishes a struck shielded hull from a damaging hit");
});
