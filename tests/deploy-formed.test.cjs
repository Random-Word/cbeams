"use strict";
const test = require("node:test"), assert = require("node:assert/strict");
const { rm } = require("node:fs/promises"), path = require("node:path"), { randomUUID } = require("node:crypto");
const S = require("../system-model.js"), F = require("./fixtures/pattern-sortie.cjs");
const C = require("../play-commands.js"), { lower } = require("../pattern-compile.cjs");
const { deployment } = require("../order-tool-registry.cjs");
const { createLibrary } = require("../pattern-library.cjs");
const { createSystemService } = require("../system-service.cjs");
const { createReplayService } = require("../replay-service.cjs");
const { atomicJSON } = require("../durable-store.cjs");
const { gunzipSync } = require("node:zlib");
const Game = require("../game-model.js");
const PatternFlight = require("../pattern-flight.js");

const fit = (side, bearing) => {
  const plan = F.deployment("a", bearing);
  for (const ship of plan.ships) ship.id = side + ship.id.slice(1);
  return plan;
};
const ref = (id = randomUUID(), revision = 1) => ({ patternId: id, revision, formation: "box" });
const defs = (plan, bundle) => {
  const { id, deployFormed: { patternId, revision } } = plan.ships[0];
  return new Map([[id, { lowered: lower(bundle), source: { id: patternId, revision } }]]);
};

test("v21 formed deployment uses the same closed fit for human and AI and preserves pose, hardware and links at t=0", () => {
  const w = S.create(1573, 83, { deploymentBudgetPolicy: "exact-v1", rulesVersion: 21 }), entries = {};
  for (const side of ["a", "b"]) {
    const plan = fit(side, w.entryBearings[side]), carrier = plan.ships[0];
    plan.speed = 240; plan.heading += Math.PI;
    delete carrier.systems;
    carrier.deployFormed = ref();
    const args = { snapshotId: "deployment", action: "fit", plan };
    const tool = deployment({ patterns: true }).assemble;
    const expanded = C.compose({ phase: "deployment", plan: S.observe(w, side).plan }, tool.decode(args),
      { systemDefaults: Game.defaultOrders() }).plan;
    const human = { ...plan, ships: plan.ships.map(s => ({ ...s, systems: Game.defaultOrders() })) };
    assert.deepEqual(expanded.ships[0].deployFormed, C.validate(human, C.deployment).ships[0].deployFormed);
    assert.throws(() => tool.validate({ ...args, plan: { ...plan, ships: [{ ...carrier,
      deployFormed: { ...carrier.deployFormed, hidden: true } }, ...plan.ships.slice(1)] } }), { code: "INVALID_COMMAND" });
    const bundle = F.linkedBundle();
    bundle.nodes[0].formations[0].frame = { kind: "leadVelocity" };
    const definitions = defs(plan, bundle);
    const prepared = S.prepareDeployment(w, side, expanded, definitions);
    assert.deepEqual(prepared.review.formed, S.validateDeployment(w, side, human, definitions).formed);
    entries[side] = prepared.review.formed[0];
    S.deploy(w, side, plan, prepared);
  }
  assert.equal(w.phase, "planning");
  assert.equal(w.time, 0);
  for (const [side, entry] of Object.entries(entries)) {
    const own = S.observe(w, side), lead = w.ships.find(s => s.id === entry.shipId), instance = own.patternInstances[0];
    assert.equal(own.patternInstances.length, 1);
    assert.ok(instance.grants.length > 0);
    assert.ok(instance.slots.every(s => s.status === "onStation" && s.station.arrivedAt === 0 && s.link === "baseline"));
    const cohort = [lead, ...entry.slots.map(slot => w.ships.find(s => s.id === slot.shipId))];
    assert.deepEqual(cohort.flatMap(s => s.inventory).reduce((out, m) => { out[m.type] = (out[m.type] || 0) + 1; return out; }, {}),
      { drive: 5, laser: 4, sensor: 4, deceiver: 4, shield: 1, capture: 1 });
    for (const { member, shipId, x, y } of entry.slots) {
      const child = cohort.find(s => s.id === shipId);
      assert.deepEqual([child.x, child.y, child.vx, child.vy], [x, y, lead.vx, lead.vy]);
      const expectedForward = member.startsWith("n") ? 80 : -80;
      const forward = ((child.x - lead.x) * lead.vx + (child.y - lead.y) * lead.vy) / Math.hypot(lead.vx, lead.vy);
      assert.ok(Math.abs(forward - expectedForward) < 1e-8, `${side}/${member}: ${forward}`);
      const target = PatternFlight.targetInto(child.patternSlot.station, child, lead, w.bodies, 0, 0, S.bodyPose, {});
      assert.ok(Math.hypot(child.x - target.x, child.y - target.y) < 1e-8, `${side}/${member} live station`);
      assert.ok(child.inventory.every(m => m.id.startsWith(`${lead.id}:`) && Number.isInteger(m.serial)));
      const laser = child.inventory.find(m => m.type === "laser");
      assert.equal(laser.nextFire, 0);
      assert.equal(laser.actuationGroup, lead.id);
    }
    assert.equal(cohort.flatMap(s => s.inventory).find(m => m.type === "shield").shieldCharge, lead.shieldBank);
  }
});

test("formed hulls disclose installed laser posture and omitted slot settings use weapons free", () => {
  const w = S.create(1573, 83), a = fit("a", w.entryBearings.a), b = fit("b", w.entryBearings.b);
  const bundle = F.bundle(), picket = bundle.roles[1];
  const free = structuredClone(picket);
  free.key = "free";
  free.program.systems.find(s => s.system === "laser").enabled = true;
  const omitted = structuredClone(picket);
  omitted.key = "default";
  delete omitted.program.systems.find(s => s.system === "laser").enabled;
  omitted.program.systems.find(s => s.system === "laser").width = 2;
  bundle.roles.push(free, omitted);
  bundle.nodes[0].members[1].part.role = free.key;
  bundle.nodes[0].members[2].part.role = omitted.key;
  a.ships[0].deployFormed = ref();
  a.ships[0].modules.laser++;
  a.ships.at(-1).modules.drive -= S.COSTS.laser;
  a.ships[0].systems.laser.enabled = false;
  const prepared = S.prepareDeployment(w, "a", a, defs(a, bundle));
  const [formed] = prepared.review.formed;
  const preview = require("../play-state.js").validationSummary(prepared.review);
  assert.deepEqual(preview.formedDeployment.weapons, {
    [formed.shipId]: "hold-fire",
    ...Object.fromEntries(formed.slots.map(({ shipId, member }) =>
      [shipId, ["nw", "se"].includes(member) ? "weapons-free" : "hold-fire"])),
  });
  S.deploy(w, "a", a, prepared);
  S.deploy(w, "b", b);
  for (const [id, posture] of Object.entries(preview.formedDeployment.weapons)) {
    const hull = w.ships.find(s => s.id === id);
    assert.equal(hull.systems.laser.enabled, posture === "weapons-free");
    for (const laser of hull.inventory.filter(m => m.type === "laser"))
      assert.equal(C.moduleSettings(hull, laser).enabled, posture === "weapons-free");
  }
  const child = w.ships.find(s => s.id === formed.slots.find(s => s.member === "se").shipId);
  assert.equal(child.systems.laser.width, 2, "preserve explicitly saved laser fields");
});

test("formed slots report the actual public arc, radial excess and separation limits", () => {
  const w = S.create(1573, 83), a = fit("a", w.entryBearings.a), bundle = F.bundle();
  a.ships[0].deployFormed = ref();
  a.bearing += Math.PI / 4;
  bundle.nodes[0].formations[0].frame.angleRad = Math.atan2(Math.sin(a.bearing), Math.cos(a.bearing));
  assert.throws(() => S.prepareDeployment(w, "a", a, defs(a, bundle)), e =>
    e.issues[0].slot === "ne" && e.issues[0].field === "bearing" && e.issues[0].max === Math.PI / 4);
  a.bearing = w.entryBearings.a;
  const outer = structuredClone(bundle), outerForm = outer.nodes[0].formations[0];
  const halfDepth = 100000 * S.Space.scale(w.arrival.layer);
  outerForm.frame.angleRad = Math.atan2(Math.sin(a.bearing), Math.cos(a.bearing));
  outerForm.zone.halfForwardKm = halfDepth + 100;
  Object.assign(outerForm.slots[0], { forwardKm: halfDepth + 25, lateralKm: 0 });
  assert.throws(() => S.prepareDeployment(w, "a", a, defs(a, outer)), e => {
    const [{ code, slot, field, actual, min, max, radialExcessKm, recovery }] = e.issues;
    return code === "ARRIVAL_FORMED_SLOT" && slot === "ne" && field === "radiusKm" &&
      min === w.arrival.radius - halfDepth && max === w.arrival.radius + halfDepth &&
      Math.abs(actual - max - 25) < 1e-8 && Math.abs(radialExcessKm - 25) < 1e-8 &&
      /Move the slot at least 25 km inward/.test(recovery);
  });
  a.arrivalGroups = ["G1", "G2"].map(id => ({ id, entryBearing: a.bearing, heading: a.bearing, speed: 0 }));
  a.ships.forEach((s, i) => { s.arrivalGroup = i ? "G2" : "G1"; });
  a.ships[1].offset = 1280;
  bundle.nodes[0].formations[0].frame.angleRad = Math.atan2(Math.sin(a.bearing), Math.cos(a.bearing));
  Object.assign(bundle.nodes[0].formations[0].slots[0], { forwardKm: 0, lateralKm: 80 });
  assert.throws(() => S.prepareDeployment(w, "a", a, defs(a, bundle)), e =>
    e.issues[0].otherShipId === "a-1" && e.issues[0].field === "separationKm" && e.issues[0].min === 2.4);
  assert.equal(w.plans.a, null);
});

test("skirmish formed slots have symmetric radial depth clipped at the defender's public surface", () => {
  for (const side of ["a", "b"]) {
    const sk = S.create(1573, 83, { scenario: "skirmish-v2", defenderSide: "b" });
    const plan = fit(side, sk.entryBearings[side]);
    plan.ships[0].deployFormed = ref();
    const local = F.bundle(), form = local.nodes[0].formations[0];
    form.frame.angleRad = Math.atan2(Math.sin(plan.bearing), Math.cos(plan.bearing));
    form.zone.halfForwardKm = 500;
    form.slots[0].forwardKm = 400;
    const arrival = S.observe(sk, side).arrival, surface = sk.bodies.find(b => b.id === sk.skirmish.bodyId).radius;
    assert.throws(() => S.prepareDeployment(sk, side, plan, defs(plan, local)), e =>
      e.issues[0].slot === "ne" && e.issues[0].field === "radiusKm" &&
      Math.abs(e.issues[0].max - (arrival.radius + 100)) < 1e-6 &&
      Math.abs(e.issues[0].min - (side === "a" ? arrival.radius - 100 : surface)) < 1e-6);
    plan.ships = plan.ships.slice(0, 1);
    const fitModules = plan.ships[0].modules;
    fitModules.drive += 125 - Object.entries(fitModules).reduce((sum, [kind, count]) => sum + S.COSTS[kind] * count, 0);
    for (const [i, slot] of form.slots.entries()) Object.assign(slot, { forwardKm: 0, lateralKm: [8, 16, -8, -16][i] });
    const [{ lead, slots }] = S.prepareDeployment(sk, side, plan, defs(plan, local)).review.formed;
    assert.ok(slots.every(s => s.vx === lead.vx && s.vy === lead.vy));
    if (side === "b") {
      Object.assign(form.slots[0], { forwardKm: -40, lateralKm: 0 });
      const { slots: formed } = S.prepareDeployment(sk, side, plan, defs(plan, local)).review.formed[0];
      assert.ok(Math.abs(Math.hypot(formed[0].x - arrival.origin.x, formed[0].y - arrival.origin.y) - (arrival.radius - 40)) < 1e-8);
      form.slots[0].forwardKm = -90; // Inside the body, even though within 100 km of the ring.
      assert.throws(() => S.prepareDeployment(sk, side, plan, defs(plan, local)), e => {
        const [issue] = e.issues;
        return issue.slot === "ne" && issue.field === "radiusKm" &&
          Math.abs(issue.radialExcessKm + 10) < 1e-8 && /10 km outward/.test(issue.recovery);
      });
    }
  }
});

test("formed deployment restores and appears in live replay after library deletion", async t => {
  const dir = path.resolve(".test-work", "formed-" + randomUUID()), logs = path.join(dir, "logs"), profile = path.join(dir, "profile");
  const library = createLibrary(profile), saved = await library.save({ expectedRevision: 0, bundle: F.linkedBundle() });
  const open = () => createSystemService({ logDir: logs, atomicJSON, liveReplay: true });
  let host = open();
  const replay = createReplayService({ logDir: logs });
  t.after(async () => { await host.close(); await replay.close(); await rm(dir, { recursive: true, force: true }); });
  const match = await host.create({ controllers: { a: "external", b: "external" }, patternSorties: true });
  const send = (side, action = "", body = {}, access = false) => host.request(match.matchId, match.players[side].token, action, body,
    access ? { patternLibrary: () => library } : {});
  const plan = fit("a", (await send("a")).arrival.bearing);
  plan.ships[0].deployFormed = ref(saved.id, saved.revision);
  const review = await send("a", "validate", { phase: "deployment", plan }, true);
  assert.equal(review.formed[0].slots.length, 4);
  assert.equal((await send("a", "deploy", { plan }, true)).submitted, true);
  assert.equal((await send("b")).plan.ships.some(s => s.deployFormed), false);
  await host.close();
  await rm(profile, { recursive: true, force: true });
  host = open();
  assert.equal((await send("a")).submitted, true);
  await send("b", "deploy", { plan: F.deployment("b", (await send("b")).arrival.bearing) });
  const accepted = await send("a");
  assert.ok(accepted.patternInstances[0].slots.every(s => s.status === "onStation"));
  await host.waitForLiveReplay();
  const { index } = await replay.status(match.matchId, { operator: true });
  for (const side of ["a", "b"]) {
    const chunk = await replay.chunk(match.matchId, side, index.chunks.length - 1, { operator: true });
    const frame = JSON.parse(gunzipSync(chunk)).at(-1);
    assert.equal(frame.time, 0);
    assert.ok(frame.ships.every(s => s.side === side));
    if (side === "a") for (const { shipId, x, y } of review.formed[0].slots) {
      const ship = frame.ships.find(s => s.id === shipId);
      assert.deepEqual([ship.x, ship.y], [x, y]);
    }
  }
  await host.close();
  host = open();
  const restored = await send("a");
  assert.deepEqual(restored.patternInstances, accepted.patternInstances);
  assert.equal(restored.boundaryRevision, accepted.boundaryRevision);
  await send("a", "orders", { turn: 0, command: { continue: restored.own.map(s => s.id),
    patternRecalls: [{ instanceId: restored.patternInstances[0].id, action: "release" }] } });
});
