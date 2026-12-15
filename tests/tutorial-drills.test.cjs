"use strict";
const { test } = require("node:test");
const assert = require("node:assert/strict");
const { randomUUID } = require("node:crypto");
const fs = require("node:fs/promises");
const path = require("node:path");
const { setTimeout: delay } = require("node:timers/promises");
const { atomicJSON } = require("../durable-store.cjs");
const { createSystemService } = require("../system-service.cjs");
const CaptainOrders = require("../captain-orders.js");
const Commands = require("../play-commands.js");
const End = require("../end-conditions.js");
const System = require("../system-model.js");
const Tutorial = require("../tutorial-scenario.js");
const Drills = require("../tutorial-drills.js");
const Director = require("../tutorial-director.cjs");

const presets = ["drill-nav-regroup-v1", Tutorial.FOLD_SPACE_ID, "drill-sensors-v1", "drill-flank-cloak-v1", "drill-blockade-v1", "drill-shields-weapons-v1",
  "drill-captains-v1", Tutorial.AI_CAPTAINS_ID, Tutorial.MISSILE_DEFENSE_ID, Tutorial.MISSILE_ATTACK_ID, Tutorial.PRESET_ID];
const combatPresets = ["drill-shields-weapons-v1", "drill-captains-v1", Tutorial.AI_CAPTAINS_ID];
const hidden = /Beacon Drone|Shade|Picket (?:North|South)|Corsair|Raider|Spotter|Jammer Escort|Breaker [12]|Mirage Dart|Bulwark|b-training-\d/;
const stats = (view, hull) => view.turnReport.ships[hull.id].counts;
const burn = (heading, power, duration) => ({ mode: "burn", heading, power, duration });
const step = (hull, fields) => ({ shipIds: [hull.id], ...fields });
const distance = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);
const source = contact => contact.provenance?.originId;
const evidence = (view, priorState) => Tutorial.evaluateMilestones({ view, priorState });
const clear = ({ simulation, ...observation }) => assert.doesNotMatch(JSON.stringify(observation), hidden);
function completed(view, priorState, ...ids) {
  const progress = evidence(view, priorState);
  assert.deepEqual(progress.observedIds, ids);
  assert.equal(progress.activeStepId, null);
  return progress;
}

async function open(t, preset, names, options = {}) {
  const simulation = Tutorial.getSimulation(preset);
  const logDir = path.resolve(".test-work", `drill-${randomUUID()}`);
  const start = () => createSystemService({ logDir, atomicJSON, liveReplay: false, ...options });
  let host = start();
  t.after(async () => { try { await host.close(); } finally { await fs.rm(logDir, { recursive: true, force: true }); } });
  const { matchId, players } = await host.create({ preset });
  const api = (action = "", body) => host.request(matchId, players.a.token, action, body);
  assert.deepEqual(Object.keys(players), ["a"]);
  const initial = await api();
  assert.equal(initial.preset, preset);
  assert.deepEqual(initial.simulation, simulation);
  assert.equal(initial.side, "a");
  assert.equal(initial.phase, "planning");
  assert.equal(initial.turn, 1);
  assert.equal(initial.time, 8);
  assert.equal(initial.turnReport, null);
  assert.equal(initial.rules.version, 21);
  assert.equal(initial.decisionCadence, "standard");
  assert.equal(initial.commandLimits.defaultDuration, simulation.config.executionWindow);
  assert.deepEqual(initial.readiness, { a: false, b: true });
  assert.equal(initial.saved, true);
  assert.equal(initial.objectives.total, 0);
  assert.deepEqual(initial.own.map(s => s.name), names);
  assert.ok(initial.own.every(s => s.layer === (simulation.arena?.layer ?? 0) && s.alive &&
    s.inventory.length > 0 && s.inventory.every(m => m.hp > 0)));
  assert.ok(initial.own.filter(s => s.layer === 0).every(s => initial.bodies.every(b => distance(b, s) - b.radius > 4000)));
  clear(initial);
  clear(await api("planning-world"));
  const seal = async (before, groups = [], reconfigure) => {
    const merging = ship => reconfigure?.some(op => op.kind === "dock" && !op.moduleIds && op.shipId === ship.id &&
      ship.localFleet?.members.some(member => member.shipId === op.targetId && member.ready));
    const continued = before.own.filter(s => s.editable && !merging(s) && !groups.some(g => g.shipIds.includes(s.id))).map(s => s.id);
    for (const op of reconfigure ?? []) if (op.kind === "separate") continued.push(op.childId);
    await api("orders", { turn: before.turn,
      command: { duration: before.commandLimits.defaultDuration, groups, continue: continued, reconfigure } });
    for (let reads = 0; reads < 500; reads++) {
      const after = await api();
      assert.equal(after.transitionFailure, null, JSON.stringify(after.transitionFailure));
      if (after.saved && !after.resolving && (after.turn === before.turn + 1 || after.phase === "complete")) {
        assert.ok(after.time > before.time);
        assert.equal(after.turnReport.startTime, before.time);
        assert.equal(after.preset, before.preset);
        if (after.phase !== "complete") clear(after);
        return after;
      }
      await delay(25);
    }
    assert.fail(`Turn ${before.turn} did not reach a durable boundary`);
  };
  const reload = async before => {
    await host.close();
    host = start();
    const restored = await api();
    for (const field of ["phase", "preset", "boundaryRevision", "readiness", "saved", "time", "turn"])
      assert.deepEqual(restored[field], before[field], field);
    const own = view => view.own.map(s => [s.id, s.layer, s.x, s.y, s.flight, s.systems, s.captain?.fleetDirective]);
    assert.deepEqual(own(restored), own(before));
    assert.deepEqual(evidence(restored).observedIds, evidence(before).observedIds);
    clear(restored);
    return restored;
  };
  return { initial, reload, seal };
}

test("the ordered tutorial catalog preserves Ember Watch and pins v21 drill settings", async t => {
  assert.deepEqual(Tutorial.CURRICULUM.map(d => d.id), presets);
  assert.ok(presets.every(Tutorial.isTutorialPreset));
  assert.equal(Tutorial.getSimulation(Tutorial.PRESET_ID).milestones, Tutorial.MILESTONES);
  assert.equal(Tutorial.getSimulation(Tutorial.PRESET_ID).complete, Tutorial.COMPLETE);
  const host = createSystemService({ logDir: path.resolve(".test-work", `drill-options-${randomUUID()}`), atomicJSON, liveReplay: false });
  t.after(() => host.close());
  await assert.rejects(host.create({ preset: "drill-unknown-v1" }), { status: 400 });
  await assert.rejects(host.create({ preset: presets[0], rulesVersion: 20 }), { status: 400 });
  await assert.rejects(host.create({ preset: presets[0], signalPropagation: "instant-v1" }), { status: 400 });
  await assert.rejects(host.create({ preset: presets[0], executionWindow: 300 }), { status: 400 });
});

test("Navigation milestones accept non-east burns and a direct dock without a rendezvous receipt", () => {
  const preset = presets[0], { x, y } = Tutorial.getSimulation(preset).arena;
  const pathfinder = { id: "pathfinder", side: "a", name: "Pathfinder", alive: true, x, y, vx: 0, vy: 0,
    flight: { mode: "coast" } };
  const view = { preset, side: "a", turn: 2, time: 68, turnReport: { startTime: 8, endTime: 68 }, own: [pathfinder] };
  assert.deepEqual(evidence(view).observedIds, [], "stationary Pathfinder has not burned");
  for (const [label, motion] of [
    ["westward displacement", { x: x - 12 }],
    ["northward displacement", { y: y + 12 }],
    ["short northward burn", { y: y + 2, vy: 0.2 }],
  ]) {
    assert.deepEqual(evidence({ ...view, own: [{ ...pathfinder, ...motion }] }).observedIds, ["burn-plotted"], label);
  }
  const directDock = { ...view, own: [{ ...pathfinder, x: x - 12 },
    { id: "tender", side: "a", name: "Tender", alive: true },
    { id: "detached", side: "a", name: "Tender / detached", alive: false }],
    events: [{ type: "modules-separated", shipId: "tender", childId: "detached", time: 8 },
      { type: "groups-merged", shipId: "detached", targetId: "pathfinder", time: 64 }] };
  completed(directDock, undefined, "burn-plotted", "hull-separated", "fleet-rendezvous", "hulls-docked");
});

test("Navigation & Fleet Regrouping burns, detaches, matches velocity and docks in three turns", async t => {
  const { initial, seal } = await open(t, "drill-nav-regroup-v1", ["Pathfinder", "Tender"]);
  const [pathfinder, tender] = initial.own;
  assert.equal(pathfinder.contactPictureOwnerId, tender.contactPictureOwnerId, "shared sensor bubble");
  assert.equal(pathfinder.localFleet, null, "a sensor bubble is not a local docking fleet");
  const ids = [...tender.inventory.filter(m => m.type === "drive").slice(0, 2),
    tender.inventory.find(m => m.type === "sensor")].map(m => m.id);
  const first = await seal(initial, [step(pathfinder, { flight: burn(0, .1, 20) })],
    [{ kind: "separate", shipId: tender.id, childId: "a-detached-1", moduleIds: ids }]);
  const child = first.own.find(s => s.id === "a-detached-1");
  assert.deepEqual(child.inventory.map(m => m.id), ids);
  assert.ok(first.own[0].vx > pathfinder.vx);
  const progress = evidence(first);
  assert.deepEqual(progress.observedIds, ["burn-plotted", "hull-separated"]);
  const second = await seal(first, [step(child, { flight: { mode: "rendezvous", shipId: pathfinder.id } })]);
  const matched = second.own.find(s => s.id === child.id);
  const leader = second.own.find(s => s.id === pathfinder.id);
  assert.ok(distance(matched, leader) <= 1);
  assert.ok(Math.hypot(matched.vx - leader.vx, matched.vy - leader.vy) <= .1);
  assert.ok(matched.localFleet?.id);
  assert.equal(matched.localFleet.id, leader.localFleet?.id, JSON.stringify(second.own.map(s =>
    [s.id, s.localFleet, s.docking, s.friendlyArrival])));
  const joined = evidence(second, progress);
  assert.deepEqual(joined.observedIds, ["burn-plotted", "hull-separated", "fleet-rendezvous"]);
  const third = await seal(second, [], [{ kind: "dock", shipId: child.id, targetId: pathfinder.id }]);
  assert.ok(third.own.find(s => s.id === pathfinder.id).inventory.every(m => m.hp === m.maxHp));
  assert.ok(ids.every(id => third.own.find(s => s.id === pathfinder.id).inventory.some(m => m.id === id)));
  completed(third, joined, "burn-plotted", "hull-separated", "fleet-rendezvous", "hulls-docked");
});

test("Navigation drill recovers from docking Pathfinder into Tender before separating", async t => {
  const { initial, seal } = await open(t, Tutorial.NAV_REGROUP_ID, ["Pathfinder", "Tender"]);
  const [pathfinder, tender] = initial.own;
  const mergedFirst = await seal(initial, [], [{ kind: "dock", shipId: pathfinder.id, targetId: tender.id }]);
  assert.equal(mergedFirst.own.find(s => s.id === pathfinder.id).alive, false);
  const afterMistake = evidence(mergedFirst);
  assert.deepEqual(afterMistake.observedIds, [], "stationary Tender and the premature merge earn no credit");
  assert.equal(afterMistake.blockerCode, null, "one properly equipped hull can recover");

  const survivor = mergedFirst.own.find(s => s.id === tender.id);
  const moduleIds = survivor.inventory.filter(m => m.type === "drive").slice(0, 2).map(m => m.id);
  const childId = "a-detached-recovery";
  const split = await seal(mergedFirst, [step(survivor, { flight: burn(0, .1, 20) })],
    [{ kind: "separate", shipId: survivor.id, childId, moduleIds }]);
  const detached = evidence(split, afterMistake);
  assert.deepEqual(detached.observedIds, ["burn-plotted", "hull-separated"]);
  assert.deepEqual(detached.separatedFrom, { [childId]: survivor.id });
  const matched = await seal(split, [step(survivor, { flight: { mode: "rendezvous", shipId: childId } })]);
  const joined = evidence({ ...matched, events: [], turnReport: { ...matched.turnReport, notices: [] } }, detached);
  assert.deepEqual(joined.observedIds, ["burn-plotted", "hull-separated", "fleet-rendezvous"],
    "reverse rendezvous still works after the separation receipt ages out");
  const reverseDock = await seal(matched, [], [{ kind: "dock", shipId: survivor.id, targetId: childId }]);
  assert.equal(reverseDock.own.find(s => s.id === survivor.id).alive, false);
  completed(reverseDock, joined, "burn-plotted", "hull-separated", "fleet-rendezvous", "hulls-docked");
});

test("Only remaining navigation tasks can block recovery; total loss also blocks other drills", () => {
  const preset = Tutorial.NAV_REGROUP_ID;
  const view = { preset, side: "a", turn: 1, own: [{ id: "tender", name: "Tender", side: "a", alive: true,
    inventory: [{ type: "drive", hp: 0 }, { type: "sensor", hp: 1 }] }] };
  assert.equal(evidence(view).blockerCode, "DRILL_DRIVES_LOST");
  assert.equal(evidence(view, { observedIds: ["burn-plotted"] }).blockerCode, "DRILL_MODULES_LOST");
  view.own[0].inventory.push({ type: "sensor", hp: 1 });
  assert.equal(evidence(view, { observedIds: ["burn-plotted"] }).blockerCode, null,
    "unpowered hulls can still split and dock in place if the burn was already done");
  view.own[0].alive = false;
  assert.equal(evidence(view).blockerCode, "DRILL_HULL_LOST");
  assert.equal(evidence({ ...view, preset: "drill-sensors-v1" }).blockerCode, "DRILL_HULL_LOST");
  assert.equal(evidence(view, { observedIds: Tutorial.getSimulation(preset).milestones.map(s => s.id) }).blockerCode, null);
});

const firstGateway = { mode: "translate", nodeId: "gate-1-2-0-0", toLayer: 1 };
const normalGateway = { mode: "translate", nodeId: "gate-0-1-0-0", toLayer: 0 };
const crashFlight = { mode: "crash-translate", toLayer: 1 };
const foldMilestones = ["gateway-transit", "descend-normal-space", "crash-transit"];
const translation = (view, ship, toLayer) => view.events.find(e =>
  e.type === "translation" && e.side === "a" && e.shipId === ship.id && e.toLayer === toLayer);

test("Fold Space & Layer Transit crosses two gateways and crash-translates after reload", async t => {
  const { initial, reload, seal } = await open(t, Tutorial.FOLD_SPACE_ID, ["Courier", "Outrider"]);
  const [courier, outrider] = initial.own;
  assert.deepEqual([courier.id, courier.x, courier.y, courier.vx, courier.vy], ["a-training-1", 66600, 0, -300, 0]);
  assert.deepEqual([outrider.id, outrider.x, outrider.y, outrider.vx, outrider.vy], ["a-training-2", 58000, 6000, 0, 0]);
  const arrival = initial.gateways.find(g => g.id === normalGateway.nodeId && g.layer === 0);
  const approach = initial.gateways.find(g => g.id === normalGateway.nodeId && g.layer === 1);
  for (let at = initial.time; at <= 1800; at++)
    for (const body of initial.bodies) {
      const pose = System.bodyPose(initial.bodies, body.id, at);
      assert.ok(distance(arrival, pose) > body.radius + 4 * approach.aperture + 600,
        `${body.id} must clear the full mapped arrival aperture at ${at}`);
    }

  const first = await seal(initial, [step(courier, { flight: firstGateway })]);
  assert.deepEqual(evidence(first).observedIds, [foldMilestones[0]]);
  assert.deepEqual(first.own.map(s => [s.layer, s.modules.drive]), [[1, 6], [2, 6]]);
  const fold = translation(first, courier, 1);
  assert.equal(fold.emergency, false);
  assert.deepEqual(fold.lostDrives, []);
  assert.deepEqual([first.own[0].vx, first.own[0].vy], [fold.before.vx, fold.before.vy]);
  const restored = await reload(first);

  const second = await seal(restored, [step(courier, { flight: normalGateway })]);
  assert.deepEqual(evidence(second).observedIds, foldMilestones.slice(0, 2));
  assert.deepEqual(second.own.map(s => [s.layer, s.modules.drive]), [[0, 6], [2, 6]]);
  assert.equal(translation(second, courier, 0).nodeId, normalGateway.nodeId);

  const third = await seal(second, [step(outrider, { flight: crashFlight })]);
  const crash = translation(third, outrider, 1);
  const [, survivor] = third.own;
  assert.equal(crash.emergency, true);
  assert.equal(crash.nodeId, null);
  assert.equal(crash.lostDrives.length, 3);
  assert.deepEqual([survivor.layer, survivor.x, survivor.y, survivor.modules.drive], [1, 4 * outrider.x, 4 * outrider.y, 3]);
  assert.equal(survivor.inventory.filter(m => m.type === "drive" && m.hp <= 0).length, 3);
  assert.equal(third.phase, "complete");
  assert.equal(third.outcome.reason, "drill-fold-space-complete");
  completed(await reload(third), {}, ...foldMilestones);
});

test("Fold Space saves an early crash and resumes a chained gateway itinerary", async t => {
  const { initial, reload, seal } = await open(t, Tutorial.FOLD_SPACE_ID, ["Courier", "Outrider"]);
  const [courier, outrider] = initial.own;
  const first = await seal(initial, [step(outrider, { flight: crashFlight }), step(courier, {
    flight: { mode: "sequence", legs: [{ ...firstGateway, timeout: 600 }, { ...normalGateway, timeout: 600 }] },
  })]);
  assert.equal(first.phase, "planning");
  assert.deepEqual(evidence(first).observedIds, ["gateway-transit", "crash-transit"]);
  assert.equal(evidence(first).activeStepId, "descend-normal-space");
  const restored = await reload(first);
  const next = await seal(restored);
  assert.equal(next.phase, "complete");
  completed(next, {}, ...foldMilestones);
});

for (const passive of [true, false]) test(`Sensor Localization gains a real ${passive ? "passive cross-fix" : "active echo"}`, async t => {
  const { initial, seal } = await open(t, "drill-sensors-v1", ["Scout Alpha", "Scout Beta"]);
  const [alpha, beta] = initial.own;
  assert.ok(initial.contacts.length > 0);
  assert.ok(initial.contacts.every(c => c.kind === "bearing" && c.channel === "scout" &&
    !Number.isFinite(c.x) && !Number.isFinite(c.range) && c.deliveredAt <= initial.time));
  const bearing = initial.contacts.find(c => source(c) === alpha.id).bearing;
  const prior = Tutorial.evaluateMilestones({ view: { ...initial, preset: undefined }, presetId: initial.preset });
  assert.deepEqual(prior.observedIds, ["bearing-observed"]);
  assert.deepEqual(evidence({ ...initial, side: "b" }).observedIds, []);
  const orders = passive ? step(beta, { flight: burn(Math.PI / 2, .8, 35) }) : step(alpha,
    { systems: { sensor: { mode: "fixed", active: true, heading: bearing, width: .35 } } });
  const after = await seal(initial, [orders]);
  const channel = passive ? "passive-cross-fix" : "targeter";
  const fix = after.contacts.find(c => c.kind === "track" && c.channel === channel);
  assert.ok(fix?.deliveredAt > initial.time && fix.deliveredAt <= after.time);
  const range = distance(fix, after.own[0]);
  assert.ok(range > 800 && range < 900);
  if (passive) {
    assert.equal(fix.crossFix.originCount, 2);
    assert.ok(fix.crossFix.baselineKm > distance(alpha, beta));
    assert.ok(after.own.every(s => !s.effectiveSensors.some(sensor => sensor.active)));
  } else {
    assert.equal(source(fix), alpha.id);
    assert.ok(after.own[0].effectiveSensors.some(s => s.active && s.width < 1));
  }
  assert.equal(completed(after, prior, "bearing-observed", "ranged-fix").evidenceLabels["ranged-fix"],
    passive ? "Passive cross-fix" : "Active echo");
  t.diagnostic(`${channel}: ${range.toFixed(1)} km in 1 turn (${after.time - initial.time} s)`);
});

test("Flanking a Cloak gets a real passive cross-fix from two off-axis receivers", async t => {
  const { initial, seal } = await open(t, "drill-flank-cloak-v1", ["Vanguard", "Outrider", "Far Probe"]);
  const [vanguard, outrider, probe] = initial.own;
  assert.equal(initial.contacts.length, 0);
  assert.deepEqual(evidence(initial).observedIds, []);
  const after = await seal(initial, [step(outrider, { flight: burn(Math.PI / 2, .6, 25) }),
    step(probe, { systems: { sensor: { active: false, mode: "fixed", heading: Math.atan2(6800, 2600), width: 50 * Math.PI / 180 } } })]);
  const flank = after.own.find(s => s.id === outrider.id), anchor = after.own.find(s => s.id === vanguard.id);
  assert.ok(flank.y - outrider.y > 450);
  assert.ok(distance(vanguard, anchor) < 1);
  const fix = after.contacts.find(c => c.kind === "track" && c.channel === "passive-cross-fix");
  assert.ok(fix?.deliveredAt > initial.time && fix.crossFix.originCount === 2, JSON.stringify(after.contacts));
  assert.ok([outrider, probe].every(s => fix.crossFix.members.some(id => id.startsWith(`contact-${s.id}-`))));
  assert.ok(!after.contacts.some(c => source(c) === vanguard.id));
  assert.equal(completed(after, undefined, "flank-maneuver", "cloak-spotted").evidenceLabels["cloak-spotted"],
    "Passive cross-fix · 2 receivers");
  t.diagnostic(`Passive cross-fix after ${Math.round(flank.y - outrider.y)} km lateral movement in 1 turn`);
});

test("Flanking a Cloak accepts either search hull or delivered range, but needs a two-receiver passive fix", () => {
  const preset = "drill-flank-cloak-v1", { arena } = Tutorial.getSimulation(preset);
  const own = ["Vanguard", "Outrider", "Far Probe"].map(name => ({ id: name, name, side: "a", layer: 0, y: arena.y }));
  own[2].y -= 6800;
  const view = { preset, side: "a", turn: 2, time: 68, turnReport: { startTime: 8, endTime: 68 }, own };
  assert.deepEqual(evidence(view).observedIds, [], "Far Probe was already off-axis at deployment");
  for (const name of ["Vanguard", "Outrider"]) {
    const flanking = own.map(s => s.name === name ? { ...s, y: arena.y + 360 } : s);
    assert.deepEqual(evidence({ ...view, own: flanking }).observedIds, ["flank-maneuver"], name);
  }
  const track = { ownerId: own[0].id, layer: 0, kind: "track", range: 1200, deliveredAt: 50 };
  const crossFix = { ...track, channel: "passive-cross-fix", crossFix: { originCount: 2 } };
  assert.deepEqual(evidence({ ...view, contacts: [{ ...track, channel: "targeter" }] }).observedIds, ["flank-maneuver"]);
  assert.deepEqual(evidence({ ...view, contacts: [{ ...crossFix, crossFix: { originCount: 1 } }] }).observedIds, ["flank-maneuver"]);
  completed({ ...view, contacts: [crossFix] }, undefined, "flank-maneuver", "cloak-spotted");
});

test("Running the Blockade survives a mid-drill restart, then clears the public line", async t => {
  const { initial, reload, seal } = await open(t, "drill-blockade-v1", ["Courier", "Watch North", "Watch South"]);
  const [courier] = initial.own, { arena, rallyLine } = initial.simulation;
  const fixes = initial.contacts.filter(c => c.kind === "track" && c.channel === "passive-cross-fix");
  const picks = [fixes.find(c => c.y > arena.y + 100), fixes.find(c => c.y < arena.y - 100)];
  assert.ok(picks.every(Boolean), JSON.stringify(initial.contacts.map(c => [c.id, c.kind, c.channel, c.x, c.y, c.bearing])));
  const modules = courier.inventory.filter(m => m.type === "deceiver");
  const moduleMissions = Object.fromEntries(modules.map((m, i) => [m.id, {
    effect: "conceal", allocation: "cloak-vessel", mode: "track", targetId: picks[i].id, width: .7,
  }]));
  const first = await seal(initial, [step(courier, { moduleMissions })]);
  assert.equal(first.phase, "planning", JSON.stringify({ outcome: first.outcome, time: first.time,
    counts: stats(first, courier), pose: first.own[0].x - arena.x, missions: first.own[0].systems.deceiver }));
  const prior = evidence(first);
  assert.deepEqual(prior.observedIds, ["cloak-aimed"]);
  assert.ok(first.own[0].x < arena.x && Math.abs(first.own[0].vx - courier.vx) < .001);
  const restored = await reload(first);
  let after = await seal(restored);
  while (after.phase === "planning" && after.own[0].x < rallyLine.x && after.turn <= 4) after = await seal(after);
  const [through] = after.own;
  assert.ok(through.x > rallyLine.x && through.alive && through.inventory.every(m => m.hp === m.maxHp),
    JSON.stringify({ outcome: after.outcome, time: after.time, turn: after.turn, x: through.x - arena.x, counts: stats(after, courier) }));
  assert.ok(Math.abs(through.vx - restored.own[0].vx) < .001, "Courier remains on the original coast after restore");
  completed(after, prior, "cloak-aimed", "blockade-cleared");
  t.diagnostic(`Rally line +${rallyLine.x - arena.x} km; intact Courier ended at +${Math.round(through.x - arena.x)} km after ${after.turn - 1} turns`);
});

test("Running the Blockade accepts fixed headings on separate delivered pickets", async t => {
  const { initial, seal } = await open(t, "drill-blockade-v1", ["Courier", "Watch North", "Watch South"]);
  const [courier] = initial.own;
  const moduleMissions = Object.fromEntries(courier.inventory.filter(m => m.type === "deceiver").map((m, i) => [m.id, {
    effect: "conceal", allocation: "cloak-vessel", mode: "fixed", heading: i ? -.28 : .28, width: 100 * Math.PI / 180,
  }]));
  const after = await seal(initial, [step(courier, { moduleMissions })]);
  assert.deepEqual(evidence(after).observedIds, ["cloak-aimed"]);
});

test("Running the Blockade credits intact concealed passage, not an unaimed or disabled cloak", () => {
  const preset = "drill-blockade-v1", { arena, rallyLine } = Tutorial.getSimulation(preset);
  const cloak = { effect: "conceal", mode: "fixed", heading: Math.PI, width: 2 * Math.PI, signalTargetId: "self" };
  const courier = { id: "courier", name: "Courier", side: "a", layer: 0, x: rallyLine.x, y: arena.y,
    inventory: [{ type: "deceiver", hp: 100, maxHp: 100 }], systems: { deceiver: cloak } };
  const view = { preset, side: "a", turn: 2, time: 68, turnReport: { startTime: 8, endTime: 68 }, own: [courier] };
  completed(view, undefined, "cloak-aimed", "blockade-cleared");
  assert.deepEqual(evidence({ ...view, own: [{ ...courier, x: rallyLine.x - 1 }] }).observedIds, []);
  assert.deepEqual(evidence({ ...view, own: [{ ...courier, inventory: [{ ...courier.inventory[0], hp: 99 }] }] }).observedIds, []);
  const disabled = { ...courier, systems: { deceiver: { ...cloak, enabled: false } } };
  assert.deepEqual(evidence({ ...view, own: [disabled] }).observedIds, ["blockade-cleared"]);
});

test("a visible burn toward the blockade puts Courier under real laser fire", async t => {
  const { initial, seal } = await open(t, "drill-blockade-v1", ["Courier", "Watch North", "Watch South"]);
  const [courier] = initial.own;
  let after = await seal(initial, [step(courier, { flight: burn(.18, 1, 120) })]);
  for (let i = 0; i < 2 && !after.outcome; i++) after = await seal(after);
  assert.equal(after.outcome?.reason, "drill-courier-damaged");
  assert.equal(after.outcome.winner, "b");
  assert.ok(stats(after, courier)["combat-light-received"] > 0);
  assert.ok(stats(after, courier)["combat-damage"] > 0);
  assert.ok(after.own[0].inventory.some(m => m.hp < m.maxHp));
  assert.ok(!evidence(after).observedIds.includes("blockade-cleared"));
});

test("Shields & Fire Control receives incoming light, absorbs shots and fires through an opening", async t => {
  const { initial, seal } = await open(t, "drill-shields-weapons-v1", ["Aegis", "Dart"]);
  const [aegis] = initial.own;
  const fix = initial.contacts.find(c => c.kind === "track" && c.channel === "targeter" && source(c) === aegis.id);
  assert.ok(fix);
  const range = distance(fix, aegis);
  assert.ok(range > 280 && range < 290);
  assert.equal(aegis.systems.laser.enabled, true);
  assert.equal(aegis.systems.shield.strategy, "sync-open");
  assert.equal(aegis.systems.shield.syncSystem, "laser");
  let after = await seal(initial, [step(aegis, { systems: { shield: { enabled: true, mode: "track", targetId: fix.id,
    width: 1.2 } } })]);
  assert.ok(stats(after, aegis)["combat-light-received"] > 0);
  assert.ok(stats(after, aegis)["combat-shield"] > 0);
  assert.ok(stats(after, aegis)["combat-fire"] > 0);
  completed(after, undefined, "shield-angled", "weapons-engaged");
  if (after.phase === "planning") after = await seal(after);
  assert.equal(after.outcome?.reason, "drill-threat-neutralized");
  assert.equal(after.outcome.winner, "a");
  assert.ok(after.own[0].inventory.some(m => m.type === "drive" && m.hp > 0));
  t.diagnostic(`${range.toFixed(1)} km initial range; ${stats(after, aegis)["combat-shield"]} shield receipts, ` +
    `${stats(after, aegis)["combat-fire"]} laser pulses in 1 turn`);
});

test("the public drill outcome distinguishes weapons lost from a time limit", () => {
  const simulation = Tutorial.getSimulation("drill-shields-weapons-v1");
  for (const destroy of [true, false]) {
    const world = System.create(1548, 1548, { ...simulation.config, timeLimit: 21600,
      tutorialDrill: (world, createHull, defaultOrders) => Drills.configure(world, simulation, createHull, defaultOrders) });
    if (destroy) for (const ship of world.ships.filter(s => s.side === "a")) ship.alive = false;
    world.time = destroy ? 30 : world.rules.timeLimit;
    assert.ok(End.adjudicate(world, System.COSTS));
    const { phase, outcome } = System.observe(world, "a");
    assert.equal(phase, "complete");
    assert.equal(outcome.reason, destroy ? "drill-weapons-lost" : "drill-time-limit");
    assert.match(outcome.message, destroy ? /lost all operational weapons/ : /time limit was reached/);
  }
});

test("combat drills finish when the last enemy weapon is disabled, without killing Spotter", () => {
  for (const preset of combatPresets) for (const draw of [false, true]) {
    const simulation = Tutorial.getSimulation(preset);
    const world = System.create(1548, 1548, { ...simulation.config,
      tutorialDrill: (world, createHull, defaultOrders) => Drills.configure(world, simulation, createHull, defaultOrders) });
    for (const ship of world.ships)
      if (ship.side === "b" || draw) for (const module of ship.inventory)
        if (["laser", "warhead", "missile"].includes(module.type)) module.hp = 0;
    assert.ok(world.ships.some(s => s.side === "b" && s.alive && s.inventory.some(m => m.hp > 0)));
    assert.ok(End.adjudicate(world, System.COSTS));
    const { outcome } = System.observe(world, "a");
    assert.equal(outcome.reason, draw ? "drill-stalemate" : "drill-threat-neutralized");
    assert.equal(outcome.winner, draw ? "draw" : "a");
  }
});

test("armed drill opponents leave the first turn scripted, then intercept or range their own contacts", async () => {
  const ship = { id: "b-1", alive: true, x: 0, y: 0, vx: 0, vy: 0, layer: 0, contactPictureOwnerId: "b-owner",
    systems: { laser: { enabled: true } }, modules: { laser: 1, drive: 1, sensor: 1, shield: 1 },
    inventory: [{ type: "laser", hp: 1 }, { type: "drive", hp: 1 }] };
  const track = { id: "local", kind: "track", ownerId: "b-owner", layer: 0, x: 200, y: 0, vx: -1, vy: 0 };
  const input = { side: "b", own: [ship], commandLimits: { defaultDuration: 60 },
    contacts: [track, { ...track, x: 20, ownerId: "other-picture" }] };
  for (const preset of combatPresets) {
    const send = async (turn, contacts = input.contacts) => (await Director.submit({ ...input, turn, contacts },
      row => row, preset)).command;
    assert.equal((await send(1)).groups[0]?.flight, undefined);
    const [closed] = (await send(2)).groups;
    assert.equal(closed.flight.contactId, "local");
    assert.equal(closed.flight.mode, "intercept");
    assert.equal(closed.systems.shield.heading, 0);
    const [scouted] = (await send(2, [{ ...track, stale: true }, { ...track, kind: "bearing", bearing: .8 }])).groups;
    assert.deepEqual(scouted.flight, burn(.8, .4, 120));
    assert.deepEqual(scouted.systems.sensor, { mode: "fixed", heading: .8, active: true });
    assert.deepEqual((await send(2, [{ ...track, layer: 1 }])).continue, [ship.id]);
  }
});

test("Captain Reflexes covers Surveyor with synced shields and return fire", async t => {
  const { initial, seal } = await open(t, "drill-captains-v1", ["Sentinel", "Surveyor"]);
  const [sentinel, surveyor] = initial.own;
  assert.equal(sentinel.incomingBeams, undefined);
  assert.equal(sentinel.systems.shield.enabled, false);
  assert.equal(sentinel.systems.laser.enabled, true);
  assert.equal(sentinel.systems.sensor.active, true);
  assert.deepEqual(evidence(initial).observedIds, []);
  const captain = CaptainOrders.compile({ preset: "shield-on-fire" }, sentinel);
  const after = await seal(initial, [step(sentinel, { captain }),
    step(surveyor, { captain: CaptainOrders.compile({ preset: "evade-and-shield", params: { allowFlightChange: true } }, surveyor) })]);
  assert.equal(after.own[0].captain.fleetDirective.program.briefing, undefined);
  const response = after.turnReport.notices.find(e => e.type === "captain-decision" && e.shipId === sentinel.id &&
    e.activity?.id === "shield-on-fire" && e.activity.applied?.includes("systems:shield"));
  assert.ok(response?.time > initial.time && response.time < after.time, JSON.stringify(after.turnReport));
  assert.equal(response.activity.source, "response:incoming-beams");
  assert.ok(stats(after, sentinel)["combat-light-received"] > 0 && stats(after, sentinel)["combat-shield"] > 0 &&
    stats(after, sentinel)["combat-fire"] > 0, JSON.stringify(stats(after, sentinel)));
  const progress = evidence(after);
  assert.deepEqual(progress.observedIds, ["program-configured", "captain-reacted"]);
  assert.equal(after.phase, "planning");
  assert.equal(progress.evidenceLabels["captain-reacted"],
    `Sentinel · Shield on fire · T+${response.time} s`);
  const unapplied = { ...response, activity: { ...response.activity, applied: undefined } };
  assert.deepEqual(evidence({ ...after, events: [], turnReport: { ...after.turnReport, notices: [unapplied] } }).observedIds,
    progress.observedIds.filter(id => id !== "captain-reacted"));
  const end = await seal(after);
  completed(end, progress, "program-configured", "captain-reacted", "threat-neutralized");
  assert.equal(end.outcome?.winner, "a");
  assert.ok(end.own[0].alive && end.own[1].alive);
  t.diagnostic(`Shield on fire at t=${response.time} s; first window ended at t=${after.time} s (${after.phase}); screen held at t=${end.time} s.`);
});

for (const [description, online, watchIndex] of [
  ["the offline shield reflex", false, 0],
  ["the offline shield reflex when Skirmisher has the watch", false, 1],
  ["the Luna provider route", true, 0],
]) test(`AI Captains completes with ${description}`, async t => {
  const calls = [], failures = [], setup = online ? require("../skirmish-officers.cjs").composePatternCaptains(
    path.resolve(".test-work", "captains-test-providers"), path.resolve(".test-work"), { defaultHost: true,
      createProvider(options) {
        assert.equal(options.model, "gpt-6-luna");
        return { async run({ tools, prompt, receiverId }) {
          calls.push({ briefing: JSON.parse(prompt.split("\n")[0]).mission?.orders, receiverId: JSON.parse(receiverId)[1] });
          try {
            await tools.stage_actions.call({ changes: [{ action: "sensor", settings: { active: true, mode: "fixed", heading: .12, width: .9 } }] });
            await tools.submit_decision.call({ reason: "Sweep across the north edge of the screen." });
          } catch (error) { failures.push(error.message); throw error; }
          return { metadata: { provider: "scripted-sdk", model: options.model } };
        }, async close() {} };
      },
    }) : {};
  t.after(() => setup.captainStrategy?.close?.());
  const { initial, seal } = await open(t, Tutorial.AI_CAPTAINS_ID, ["Vanguard", "Skirmisher"], setup);
  const staff = Tutorial.staffScreenOrders(initial, CaptainOrders.compile);
  const draft = staff.groups[watchIndex], watcher = initial.own[watchIndex], vanguard = initial.own[0];
  assert.equal(vanguard.officerRouting.available.conversation, online);
  const staged = Tutorial.evaluateMilestones({ view: initial, uiContext: { captainDrafts: staff.groups, staffDraft: true } });
  assert.deepEqual(staged.observedIds, ["adjutant-drafted"]);
  assert.match(initial.simulation.milestones.find(step => step.id === "ai-captain-briefed").conceptNotes[0], /\bVanguard\b.*\bAI Captain\b/);
  draft.captain = CaptainOrders.compileContactWatch(watcher);
  draft.briefing = "Screen Skirmisher. Range east. Keep weapons free. Break west after twenty percent hull damage.";
  const briefed = Tutorial.evaluateMilestones({ view: initial, priorState: staged, uiContext: { captainDrafts: staff.groups } });
  assert.deepEqual(briefed.observedIds, ["adjutant-drafted", "ai-captain-briefed"]);
  assert.equal(CaptainOrders.needsCompile(draft.captain), false);
  Commands.validate({ duration: initial.commandLimits.defaultDuration, groups: staff.groups }, Commands.command);
  const after = await seal(initial, staff.groups);
  assert.equal(after.own[watchIndex].captain.fleetDirective.program.briefing, draft.briefing);
  assert.equal(after.own[watchIndex].officerRouting.mode, "watch-enabled");
  const reaction = after.turnReport.notices.find(e => e.shipId === vanguard.id && e.activity?.id === "shield-on-fire");
  assert.ok(reaction?.activity?.applied.includes("systems:shield"), JSON.stringify(after.turnReport));
  if (watchIndex === 1) {
    assert.ok(!CaptainOrders.isContactWatch(after.own[0].captain.fleetDirective.program));
    assert.ok(!after.turnReport.notices.some(e => e.shipId === watcher.id && e.type === "captain-decision" && e.activity?.applied));
  }
  assert.ok(after.own[0].x > vanguard.x && after.own[1].y > initial.own[1].y);
  if (online) {
    assert.deepEqual(failures, []);
    assert.ok(calls.length && calls.every(c => c.receiverId === vanguard.id && c.briefing === draft.briefing),
      JSON.stringify({ calls, routing: after.own[0].officerRouting, decisions: after.turnReport.notices
        .filter(e => e.shipId === vanguard.id && /^captain-/.test(e.type)).slice(-8).map(e => [e.time, e.type, e.error, e.activity?.source]) }));
    assert.ok(after.turnReport.notices.some(e => e.shipId === vanguard.id && e.activity?.officer === "captain" &&
      e.activity.applied?.includes("systems:sensor")), JSON.stringify(after.turnReport.notices
        .filter(e => e.shipId === vanguard.id && /^captain-/.test(e.type)).map(e => [e.time, e.type, e.activity?.applied, e.reason])));
  }
  assert.equal(after.phase, "complete", "Disabling the last armed hull ends the drill on the first seal");
  assert.equal(after.outcome?.reason, "drill-threat-neutralized");
  const first = completed(after, briefed, "adjutant-drafted", "ai-captain-briefed", "orders-executed");
  assert.match(first.evidenceLabels["orders-executed"], /Vanguard · /);
});

const activeBeam = (heading, width = Math.PI / 4) => ({ active: true, mode: "fixed", heading, width });
const attackNames = ["Hammer 1", "Hammer 2", "Phantom", "Static"];
const defenseNames = ["Bastion", "Outpost"];
const activeFix = (contact, hull) => contact.kind === "track" && contact.channel === "targeter" &&
  !contact.stale && contact.provenance?.originId === hull.id;
const draftEvidence = (view, groups) => Tutorial.evaluateMilestones({ view, uiContext: { captainDrafts: groups } });

test("Missile Defence ranges through jam at the 60° coaching threshold and stops the entire salvo", async t => {
  const { initial, seal } = await open(t, Tutorial.MISSILE_DEFENSE_ID, defenseNames);
  const [bastion, outpost] = initial.own;
  assert.equal(bastion.systems.shield.strategy, "sync-open");
  assert.equal(bastion.systems.laser.enabled, true);
  assert.equal(bastion.contactPictureOwnerId, outpost.contactPictureOwnerId);
  assert.ok(!initial.contacts.some(c => activeFix(c, bastion)));
  const groups = [step(bastion, { systems: { sensor: activeBeam(0, Math.PI / 3) } }),
    step(outpost, { systems: { sensor: activeBeam(.65) } })];
  assert.deepEqual(draftEvidence(initial, [groups[0]]).observedIds, []);
  const ready = draftEvidence(initial, groups);
  assert.deepEqual(ready.observedIds, ["salvo-countered"]);
  const first = await seal(initial, groups);
  assert.equal(first.phase, "planning");
  assert.ok(first.own[0].alive);
  assert.ok([bastion, outpost].every(s => first.contacts.some(c => activeFix(c, s))));
  assert.ok(stats(first, bastion)["combat-fire"] > 10);
  const engaged = evidence(first, ready);
  assert.deepEqual(engaged.observedIds, ["salvo-countered", "warheads-engaged"]);
  const last = await seal(first);
  assert.equal(last.outcome.reason, "drill-salvo-defeated");
  assert.equal(last.outcome.winner, "a");
  assert.ok(last.own[0].inventory.every(m => m.hp === m.maxHp));
  completed(last, engaged, "salvo-countered", "warheads-engaged", "salvo-defeated");
});

async function missileWorld(id, systems) {
  const sim = Tutorial.getSimulation(id);
  const world = System.create(sim.config.seed, sim.config.relicSeed, { ...sim.config,
    tutorialDrill(w, makeHull, defaults) {
      Drills.configure(w, sim, makeHull, defaults);
      systems?.(w.ships);
    } });
  await System.warmTutorialDrill(world);
  return world;
}
async function missileWindow(world, groups = [], legacyHorizon) {
  const [a, b] = ["a", "b"].map(side => System.observe(world, side));
  const duration = a.commandLimits.defaultDuration;
  await System.applyCommandsAsync(world, "a", { groups, duration,
    continue: a.own.filter(s => s.editable && !groups.some(g => g.shipIds.includes(s.id))).map(s => s.id) });
  const enemy = await Director.submit(b, async ({ command }) => {
    const orders = legacyHorizon === undefined ? command : { ...command, groups: command.groups.map(group => ({
      ...group, flight: { ...group.flight, horizon: legacyHorizon },
    })) };
    await System.applyCommandsAsync(world, "b", orders);
    return command;
  }, world.tutorialDrill);
  await System.advance(world, duration);
  return enemy;
}
test("wide Bastion loses echoes to the jammer and can be hit by a live strike", async () => {
  const preset = Tutorial.MISSILE_DEFENSE_ID;
  const quiet = await missileWorld(preset, ships => {
    ships.find(s => s.name === "Jammer Escort").systems.deceiver.effect = "none";
  });
  const jammed = await missileWorld(preset);
  const a = System.observe(jammed, "a");
  assert.ok(!a.contacts.some(c => activeFix(c, a.own[0])), "same aperture loses range under jam");
  await missileWindow(quiet);
  const clearAir = System.observe(quiet, "a");
  await missileWindow(jammed);
  const underJam = System.observe(jammed, "a");
  assert.ok(stats(clearAir, clearAir.own[0])["combat-fire"] > stats(underJam, a.own[0])["combat-fire"] * 2,
    "without the eastbound noise, the same wide aperture supports more point-defence shots");
  assert.ok(System.observe(jammed, "b").turnReport.notices.some(e => e.type === "warhead-armed"));
  await missileWindow(jammed);
  const last = System.observe(jammed, "a");
  assert.equal(last.outcome.reason, "drill-bastion-lost");
  assert.equal(last.outcome.winner, "b");
  assert.ok(last.turnReport.notices.some(e => e.type === "combat-kill" && e.shipId === a.own[0].id && e.cause === "blast"));
});

test("the director restarts powered strikes that time out after Bastion's lateral burn", async () => {
  const world = await missileWorld(Tutorial.MISSILE_DEFENSE_ID);
  const first = await missileWindow(world, [step(world.ships[0], { flight: burn(-Math.PI / 2, 1, 60) })], 120);
  assert.ok(first.groups.length && first.groups.every(g => g.flight.horizon >= 240));
  const underway = await missileWindow(world);
  assert.equal(underway.groups.length, 0, "an in-flight strike must retain its clocks");
  const enemy = System.observe(world, "b");
  const timedOut = enemy.own.filter(s => s.alive && s.modules.drive && s.modules.warhead &&
    s.interceptPlan?.execution?.terminalReason === "timeout");
  assert.ok(timedOut.length, "the older 120-second pursuit must actually expire");

  const renewed = await missileWindow(world);
  assert.deepEqual(renewed.groups.flatMap(g => g.shipIds), timedOut.map(s => s.id));
  assert.ok(renewed.groups.every(g => g.flight.mode === "strike" && g.flight.horizon >= 240));
  assert.ok(System.observe(world, "b").own.some(s => timedOut.some(before => before.id === s.id) &&
    s.flightProgress?.targetBinding?.at >= enemy.time), "a renewed strike reacquired delivered range");
  for (let window = 0; window < 5 && world.phase !== "complete"; window++) await missileWindow(world);
  const { phase, outcome } = System.observe(world, "a");
  assert.equal(phase, "complete");
  assert.notEqual(outcome.reason, "drill-time-limit", "the retasked salvo must resolve without relying on the backstop");
});

test("a drive-killed missile remains a threat while closing and counts as defeated after its miss", async () => {
  const world = await missileWorld(Tutorial.MISSILE_DEFENSE_ID, ([bastion, outpost, , lead, wing, dart]) => {
    Object.assign(lead, { x: bastion.x + 1800, y: bastion.y + 75, vx: -25, vy: 0 });
    for (const module of lead.inventory) if (module.type === "drive") module.hp = 0;
    for (const module of [...wing.inventory, ...dart.inventory]) if (module.type === "warhead") module.hp = 0;
    bastion.systems.laser.enabled = false;
    outpost.systems.laser.enabled = false;
  });
  const lead = () => System.observe(world, "b").own.find(s => s.name === "Breaker 1");
  const first = await missileWindow(world);
  assert.equal(first.groups.length, 0, "the director cannot retask an unpowered hull");
  assert.equal(world.phase, "planning");
  assert.ok(lead().x > System.observe(world, "a").own[0].x, "the warheads are still approaching");

  await missileWindow(world);
  const { phase, outcome, own: [bastion] } = System.observe(world, "a");
  assert.equal(phase, "complete");
  assert.equal(outcome.reason, "drill-salvo-defeated");
  assert.equal(outcome.winner, "a");
  const missile = lead();
  assert.ok(missile.alive && missile.modules.warhead > 0 && missile.modules.drive === 0);
  assert.ok(missile.x < bastion.x && distance(missile, bastion) > System.SENSOR.blastRadius + bastion.radius);
});

test("Missile Defence has a bounded fallback even with a powered threat still present", async () => {
  const world = await missileWorld(Tutorial.MISSILE_DEFENSE_ID);
  const { timeLimit } = System.observe(world, "a");
  assert.ok(Number.isFinite(timeLimit) && timeLimit > 3 * 60);
  world.time = timeLimit - 1;
  assert.equal(System.executionEnd(world, 60), timeLimit);
  assert.equal(End.adjudicate(world, System.COSTS), false);
  world.time = timeLimit;
  assert.equal(End.adjudicate(world, System.COSTS), true);
  assert.equal(System.observe(world, "a").outcome.reason, "drill-time-limit");
});

test("Missile Attack uses Static's shared range to arm a coordinated salvo and hit Bulwark", async t => {
  const { initial, seal } = await open(t, Tutorial.MISSILE_ATTACK_ID, attackNames);
  const [lead, second, phantom, spotter] = initial.own;
  assert.equal(initial.rules.fusePolicy, "strike-armed-v1");
  assert.ok(initial.own.every(s => s.contactPictureOwnerId === spotter.contactPictureOwnerId));
  const target = initial.contacts.find(c => activeFix(c, spotter));
  const flight = { mode: "strike", contactId: target.id, arm: "terminal", horizon: initial.simulation.strikeHorizon };
  const groups = [
    step(lead, { flight, systems: { shield: { enabled: true, heading: 0 } } }),
    step(second, { flight }),
    step(phantom, { flight, systems: { deceiver: { effect: "conceal", allocation: "cloak-vessel", heading: 0, width: Math.PI / 4 } } }),
    step(spotter, { systems: { deceiver: { effect: "jam", heading: 0, width: Math.PI / 4 } } }),
  ];
  assert.deepEqual(evidence(initial).observedIds, []);
  const ready = draftEvidence(initial, groups);
  assert.deepEqual(ready.observedIds, ["ew-and-shield-set"]);
  const first = await seal(initial, groups);
  assert.deepEqual(first.own.slice(0, 3).map(s => s.flight.mode), ["strike", "strike", "strike"]);
  assert.equal(first.own[3].flight.mode, "coast");
  const launched = evidence(first, ready);
  assert.deepEqual(launched.observedIds, ["ew-and-shield-set", "salvo-launched"]);
  assert.equal(first.turnReport.counts["warhead-armed"] ?? 0, 0);
  const last = await seal(first);
  assert.ok(stats(last, lead)["combat-shield"] > 0, "Hammer 1 absorbed point-defence fire on its nose shield");
  const armed = last.turnReport.notices.find(e => e.type === "warhead-armed");
  assert.equal(armed.mode, "terminal");
  assert.equal(armed.armingEvidence.localContactId, target.id);
  assert.equal(armed.armingEvidence.rangeLimitKm, 100);
  assert.ok(armed.armingEvidence.rangeKm < 100);
  assert.ok(armed.armingEvidence.observedAt > first.time && armed.armingEvidence.observedAt < armed.time);
  assert.ok(last.turnReport.notices.some(e => e.type === "combat-blast" && e.shipId === armed.shipId && e.time > armed.time));
  assert.equal(last.outcome.winner, "a");
  completed(last, launched, "ew-and-shield-set", "salvo-launched", "target-struck");
});

test("Bulwark strips the warheads from a lone unescorted strike before it can arm", async () => {
  const world = await missileWorld(Tutorial.MISSILE_ATTACK_ID);
  const view = System.observe(world, "a"), ship = view.own[1], spotter = view.own[3];
  const target = view.contacts.find(c => activeFix(c, spotter));
  await missileWindow(world, [step(ship, { flight: { mode: "strike", contactId: target.id, horizon: 120 } })]);
  const after = System.observe(world, "a");
  assert.ok(!after.own.find(s => s.id === ship.id).inventory.some(m => m.type === "warhead" && m.hp > 0));
  assert.equal(after.turnReport.ships[ship.id].counts["warhead-armed"] ?? 0, 0);
  const defender = System.observe(world, "b");
  assert.ok(defender.own[0].alive && stats(defender, defender.own[0])["combat-fire"] > 0);
});
