"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const { randomUUID } = require("node:crypto");
const S = require("../system-model.js");
const Strike = require("../pattern-strike.js");
const Fleet = require("../fleet-intelligence.js");
const Battle = require("../system-battle.js");
const Tools = require("../order-tool-registry.cjs");
const { createSystemService } = require("../system-service.cjs");
const { atomicJSON } = require("../durable-store.cjs");
const { deliverContact, removeContact } = require("./helpers/delivered-contact.cjs");
const { continueUnchanged } = require("./helpers/ship-orders.cjs");
const Inspect = require("../pattern-inspect.js");
const Play = require("../play-state.js");
const strikeNotice = observed => {
  const { mustSee, exceptions } = Play.decisionTurnBrief(Play.commander(observed)).decisionBrief || {};
  return [mustSee, ...exceptions || []].find(w => w?.code === "OWN_STRIKE_OUTCOME");
};
const opts = { rulesVersion: 21, scenario: "skirmish-v3" };
const shape = { assess: false, diagnostics: false, combatWarnings: false };
const bodyId = "planet-4-moon-1";
const standing = { groups: [], duration: 60 };
function world({ sensorDart = false } = {}) {
  const w = S.create(1573, 73, opts);
  for (const side of ["a", "b"]) {
    const { plan } = S.observe(w, side);
    if (side === "b" && sensorDart) {
      const modules = plan.ships[0].modules;
      modules.drive += modules.capture * S.COSTS.capture + (modules.sensor - 1) * S.COSTS.sensor - S.COSTS.warhead;
      delete modules.capture;
      Object.assign(modules, { sensor: 1, warhead: 1 });
    }
    S.deploy(w, side, plan);
  }
  const body = w.bodies.find(b => b.id === bodyId), q = S.bodyPose(w.bodies, body.id, 0);
  const ships = w.ships.filter(s => s.side === "b").slice(0, 2);
  for (const [i, ship] of ships.entries()) Object.assign(ship, { x: q.x + (body.radius + 2000) * (i ? -1 : 1),
    y: q.y, vx: q.vx + (i ? 10 : -10), vy: q.vy });
  return { w, ships, body };
}
function request(ships, target = { kind: "public-body", bodyId }) {
  return { kind: "strike", target, arriveAt: 100, toleranceSeconds: 10, gateRadiusKm: 1000,
    slots: ships.map((s, i) => ({ slotKey: `wing-${i}`, shipId: s.id, role: "escort",
      axisRad: i ? Math.PI : 0, axisToleranceRad: .1, arrivalOffsetSeconds: 0, timedMark: { kind: "sector-gate" },
      ...(S.moduleCount(s, "laser") ? { baselinePresetKey: "hold-fire",
        transition: { when: { kind: "at-offset", secondsFromSlotArrival: -90 }, posturePresetKey: "weapons-free" } } : {}) })) };
}
async function solve(w, choice, command = standing) {
  const plan = Strike.prepare(w, S, "b", command, choice), results = new Map();
  for (const slot of plan.slots) results.set(slot.slotKey, await S.solveStrikeAsync(w, "b", plan, slot));
  return { plan, results };
}
function apply(w, stage) {
  S.applyCommands(w, "b", { ...stage.orders, patternStrikeInstall: stage.install }, shape);
}
const hasIssue = code => e => e.issues?.some(row => row.code === code);

test("private strike preview solves distinct hull axes and does not consult opposing truth", async () => {
  const { w, ships } = world(), asking = request(ships);
  const relay = w.ships.find(s => s.side === "b" && !ships.includes(s));
  const briefing = "Observe the approach and withdraw on critical drive damage.";
  const shared = { shipIds: [ships[0].id, relay.id], briefing };
  const draft = { ...standing, groups: [shared] };
  const first = await solve(w, asking, draft);
  assert.equal(first.results.size, 2);
  for (const r of first.results.values()) { assert.ok(r.flight); assert.ok(Math.abs(r.gate.at - 100) < 1); }
  for (const s of w.ships.filter(s => s.side === "a")) Object.assign(s, { x: ships[0].x, y: ships[0].y, vx: 600, alive: false });
  assert.deepEqual((await solve(w, asking, draft)).results, first.results);
  const compiled = Strike.stage(w, "b", draft, first.plan, first.results);
  assert.deepEqual(compiled.orders.groups.map(g => [g.shipIds, g.briefing, g.flight?.mode]), [
    [[relay.id], briefing, undefined], [[ships[0].id], briefing, "sequence"], [[ships[1].id], undefined, "sequence"],
  ]);
  assert.deepEqual(shared.shipIds, [ships[0].id, relay.id]);
  assert.equal(w.strikes, undefined);
  assert.ok(ships.every(s => s.flight.mode !== "sequence"));
  apply(w, compiled);
  assert.equal(w.strikes.instances[0].slots.length, 2);
  assert.ok(ships.every(s => s.flight.mode === "sequence"));
  assert.equal(S.observe(w, "a").strikePlans.length, 0);
});

test("matching endpoint without an inward crossing cannot stage; an explicit release resolves formed ownership", async () => {
  const { w, ships: [ship], body } = world(), q = S.bodyPose(w.bodies, body.id, 0), input = request([ship]);
  ship.x = q.x + body.radius + 700; ship.vx = q.vx + 3;
  const missed = await solve(w, input);
  assert.equal(missed.results.get("wing-0").issue.code, "ARRIVAL_WINDOW_MISSED");
  assert.throws(() => Strike.stage(w, "b", standing, missed.plan, missed.results), hasIssue("STRIKE_UNRESOLVED"));
  ship.flight = { mode: "station", shipId: "b-2", offset: { x: 100, y: 0 } };
  ship.patternSlot = { instanceId: 7, station: {} };
  w.patterns = { instances: [{ id: 7, side: "b", leadId: "b-2", recall: { beforeLeadFlight: "recall" },
    slots: [{ shipId: ship.id }] }] };
  assert.throws(() => Strike.prepare(w, S, "b", standing, input), hasIssue("STRIKE_RECALL_CONFLICT"));
  assert.doesNotThrow(() => Strike.prepare(w, S, "b", { ...standing, patternRecalls: [{ instanceId: 7, action: "release" }] }, input));
});

test("moving the surface-relative objective point changes the approach gate, not just its annotation", async () => {
  const { w, ships: [ship] } = world();
  const arrival = async bearingRad => {
    const ask = request([ship], { kind: "public-body-point", bodyId, altitudeKm: 100, bearingRad });
    ask.arriveAt = 180;
    ask.slots[0].timedMark = { kind: "objective-pass", maxMissKm: .01 };
    const result = (await solve(w, ask)).results.get("wing-0");
    assert.ok(result.flight, JSON.stringify(result.issue));
    assert.ok(result.gate.at < result.pass.at);
    return result;
  };
  const [a, b] = [await arrival(0), await arrival(.25)];
  assert.notEqual(a.gate.axisRad, b.gate.axisRad);
  assert.ok(Math.abs(a.gate.at - b.gate.at) > .01);
});

test("one-shot posture cursors survive restore; captain amendment and abort do not undo hardware loss", async () => {
  const { w, ships } = world(), one = ships.find(s => S.moduleCount(s, "laser")), two = ships.find(s => s !== one);
  const { plan, results } = await solve(w, request(ships));
  apply(w, Strike.stage(w, "b", standing, plan, results));
  assert.equal(one.systems.laser.enabled, false);
  w.time = 9.5;
  const saved = structuredClone(w);
  for (const branch of [w, saved]) {
    Strike.restore(branch);
    branch.time = 10;
    Strike.settle(branch, S);
    const row = branch.strikes.instances[0].slots.find(s => s.shipId === one.id);
    assert.equal(row.consumedAt, 10);
    assert.equal(branch.ships.find(s => s.id === one.id).systems.laser.enabled, true);
    Strike.restore(branch);
    branch.time += .5;
    Strike.settle(branch, S);
    assert.equal(branch.events.filter(e => e.type === "strike-posture-transition" && e.shipId === one.id).length, 1);
  }
  S.applyCommands(w, "b", { groups: [{ shipIds: [two.id], flight: { mode: "coast" } }] }, { ...shape, captain: true });
  const [a, b] = w.strikes.instances[0].slots;
  assert.equal(w.strikes.instances[0].slots.find(r => r.shipId === two.id).status, "deviated");
  const docked = w.ships.find(s => s.id === one.id), module = docked.inventory.find(m => m.type === "laser");
  module.hp = 0; module.alive = false;
  const instanceId = w.strikes.instances[0].id;
  const rejection = { kind: "abort-strike", instanceId, slots: [{ slotKey: a.slotKey, exit: { kind: "end-role-coast" } },
    { slotKey: b.slotKey, exit: { kind: "replacement-draft", replacementDraftRevision: 1 } }] };
  assert.throws(() => Strike.abort(w, "b", standing, rejection, 2), hasIssue("STRIKE_ABORT_REPLACEMENT"));
  assert.ok(w.strikes.instances[0].slots.every(r => r.status !== "aborted"));
  const reviewed = Strike.abort(w, "b", standing, { ...rejection, slots: rejection.slots.map(r =>
    ({ ...r, exit: { kind: "end-role-coast" } })) }, 2);
  assert.ok(w.strikes.instances[0].slots.every(r => r.status !== "aborted"));
  apply(w, reviewed);
  assert.ok(w.strikes.instances[0].slots.every(r => r.status === "aborted"));
  assert.ok(ships.every(s => s.flight.mode === "coast"));
  assert.equal(module.hp, 0);
  assert.throws(() => Strike.restore({ ...w, strikes: { ...w.strikes, format: "future" } }), { code: "SAVE_PATTERN_SCHEMA" });
});

test("a range latch cannot use remote, ambiguous or stale evidence; a fractional exchange consumes it once", async () => {
  const { w, ships: [source, receiver] } = world();
  source.x += 400000;
  w.time = .5;
  Fleet.settleBubbles(w);
  assert.notEqual(Fleet.receiverPicture(source), Fleet.receiverPicture(receiver));
  const track = { id: "local-target", kind: "track", layer: 0, x: receiver.x + 10, y: receiver.y,
    vx: 0, vy: 0, epoch: 0, stateEpoch: 0, measurementEpoch: 0, deliveredAt: 0,
    origin: { observerId: source.id, trackId: "local-target" } };
  source.receivedIntel.contacts[track.id] = track;
  const input = request([receiver], { kind: "delivered-track", sourceHullId: source.id, contactId: track.id });
  input.slots[0].transition = { when: { kind: "on-local-range", maxRangeKm: 20, maxEvidenceAgeSeconds: 2 },
    posturePresetKey: "weapons-free" };
  const plan = Strike.prepare(w, S, "b", standing, input);
  const results = new Map([["wing-0", { flight: { mode: "coast" } }]]);
  apply(w, Strike.stage(w, "b", standing, plan, results));
  const row = w.strikes.instances[0].slots[0], origin = .125, ref = plan.target.reference;
  w.time = .625; Strike.settle(w, S, origin);
  assert.equal(row.consumedAt, undefined, "command briefing is not a local track");
  assert.equal(Strike.deadline(w, () => 1), Infinity, "no local fix must not shorten coast steps");
  const picture = Fleet.receiverPicture(receiver);
  picture.contacts.relay = { ...track, id: "relay" };
  receiver.receivedIntel.originContacts = { [`${source.id}\n${track.id}`]: "relay" };
  picture.contactAliases[ref] = null;
  w.time = 1.125; Strike.settle(w, S, origin);
  assert.equal(row.consumedAt, undefined, "an ambiguous remap invalidates an otherwise matching designation");
  delete picture.contactAliases[ref];
  w.time = 2.125; Strike.settle(w, S, origin);
  assert.equal(row.consumedAt, undefined, "relaying cannot freshen evidence");
  assert.equal(Strike.deadline(w, () => 1), Infinity);
  picture.contacts.relay = { ...track, id: "relay", epoch: 2.2, stateEpoch: 2.2,
    measurementEpoch: 2.2, deliveredAt: 2.4 };
  w.time = 2.5; Strike.settle(w, S, origin);
  assert.equal(row.consumedAt, undefined, "off-lattice partial advances do not trigger it");
  w.time = 2.625; Strike.settle(w, S, origin);
  assert.equal(row.consumedAt, 2.625);
  assert.equal(Strike.facet(w, receiver).target.contactId, undefined);
});

test("a strategic range latch can wake on approach without a new contact publication", () => {
  const { w, ships } = world(), ship = ships.find(s => S.moduleCount(s, "laser"));
  ship.vx = 30; ship.vy = 0;
  const track = { id: "local-target", kind: "track", layer: 0, x: ship.x + 110, y: ship.y,
    vx: 0, vy: 0, epoch: 0, deliveredAt: 0 };
  Fleet.receiverPicture(ship).contacts[track.id] = track;
  const input = request([ship], { kind: "delivered-track", sourceHullId: ship.id, contactId: track.id });
  input.slots[0].transition = { when: { kind: "on-local-range", maxRangeKm: 20, maxEvidenceAgeSeconds: 10 },
    posturePresetKey: "weapons-free" };
  const plan = Strike.prepare(w, S, "b", standing, input);
  apply(w, Strike.stage(w, "b", standing, plan, new Map([["wing-0", { flight: { mode: "coast" } }]])));
  assert.equal(Strike.deadline(w, () => 0), 3);
  w.time = 2.5;
  ship.x += 75;
  Strike.settle(w, S);
  assert.equal(ship.systems.laser.enabled, false);
  const saved = structuredClone(w);
  Strike.restore(saved);
  assert.equal(Strike.deadline(saved, () => 0), 3);
  const resumed = saved.ships.find(s => s.id === ship.id);
  resumed.x += 15;
  saved.time = 3;
  Strike.settle(saved, S);
  assert.equal(saved.strikes.instances[0].slots[0].consumedAt, 3);
  assert.equal(resumed.systems.laser.enabled, true);
  assert.equal(Strike.deadline(saved, () => 0), Infinity);
});

test("quick active posture requires an onboard live sensor at both preview and execution", () => {
  const { w, ships: [dart] } = world({ sensorDart: true });
  const at = 100.2;
  deliverContact(w, { id: "local-target", ownerId: dart.id, kind: "track", layer: 0,
    x: dart.x - 1000, y: dart.y, vx: dart.vx, vy: dart.vy, epoch: 0, deliveredAt: 0, positionSigma: 1 });
  const input = { kind: "missile-strike", shipIds: [dart.id], arriveAt: at, toleranceSeconds: 10,
    target: { kind: "delivered-track", sourceHullId: dart.id, contactId: "local-target" },
    overrides: [{ shipId: dart.id, terminalSensor: "active-at-arrival" }] };
  const tool = Tools.planningPatterns({ strikes: true }).preview_pattern;
  assert.throws(() => tool.decode({ ...input, snapshotId: "snapshot",
    overrides: [{ ...input.overrides[0], terminalSensor: "auto" }] }));

  const sensor = dart.inventory.find(m => m.type === "sensor"), hp = sensor.hp;
  const prepare = () => Strike.prepare(w, S, "b", standing, input);
  const rejected = error => error.issues?.some(row => row.code === "STRIKE_TERMINAL_SENSOR" &&
    row.path === "overrides[0].terminalSensor" && row.shipId === dart.id);
  dart.inventory.splice(dart.inventory.indexOf(sensor), 1);
  assert.throws(prepare, rejected);
  dart.inventory.push(sensor);
  sensor.hp = 0;
  assert.throws(prepare, rejected);
  sensor.hp = hp;
  sensor.payloadId = "attached-payload";
  assert.throws(prepare, rejected);
  delete sensor.payloadId;

  const plan = prepare();
  apply(w, Strike.stage(w, "b", standing, plan, new Map([["slot-1", { flight: { mode: "coast" } }]])));
  w.time = at; Strike.settle(w, S);
  assert.equal(dart.systems.sensor.active, false, "the planned epoch is between SYSTEM exchanges");
  sensor.hp = 0;
  w.time = 100.5; Strike.settle(w, S);
  const [slot] = Strike.ownView(w, "b")[0].slots;
  assert.equal(slot.reason, "posture-hardware-lost");
  assert.equal(slot.transitionAt, undefined, "a failed hardware gate must not report activation");
  assert.equal(dart.systems.sensor.active, false);
  assert.ok(!w.events.some(e => e.type === "strike-posture-transition"));
});

test("the paused native runner and SYSTEM save resume a pending posture on their fractional exchange", async t => {
  const { w, ships } = world(), ship = ships.find(s => S.moduleCount(s, "laser"));
  t.after(() => Battle.discard(w));
  w.time = .125;
  const input = request([ship]);
  input.arriveAt += .125;
  input.slots[0].transition.when.secondsFromSlotArrival = -99.8;
  const plan = Strike.prepare(w, S, "b", standing, input);
  apply(w, Strike.stage(w, "b", standing, plan, new Map([["wing-0", { flight: { mode: "coast" } }]])));
  await Battle.enter(w, S, [[ship.id]]);
  const checkpoint = await S.exportRuntime(w), resumed = S.clone(Battle.saveView(w, checkpoint));
  t.after(() => Battle.discard(resumed));
  await S.restoreRuntime(resumed, checkpoint);
  S.restoreStrikePlans(resumed);
  for (const branch of [w, resumed]) {
    await Battle.advance(branch, S, 1);
    const row = branch.strikes.instances[0].slots[0];
    assert.equal(row.consumedAt, .625);
    assert.equal(branch.ships.find(s => s.id === ship.id).systems.laser.enabled, true);
    assert.equal(branch.events.filter(e => e.type === "strike-posture-transition").length, 1);
  }
});

test("native quick and direct strikes report own detonation without a post-loss route failure", async () => {
  async function run(offset, { direct = false } = {}) {
    const w = S.create(1573, 12, { rulesVersion: 21 });
    try {
      for (const side of ["a", "b"]) {
        const { plan } = S.observe(w, side);
        plan.ships = [plan.ships[5], plan.ships[4]];
        plan.ships[0].modules = side === "a" ? { drive: 2, warhead: 1 } : { drive: 2, capture: 1 };
        plan.ships[1].modules = { drive: 1, capture: 1 };
        S.deploy(w, side, plan);
      }
      const missile = w.ships.find(s => s.side === "a"), target = w.ships.find(s => s.side === "b");
      Object.assign(missile, { layer: 0, x: 3500000, y: 600, vx: 240, vy: 0, flight: { mode: "coast", startedAt: 0 } });
      Object.assign(target, { layer: 0, x: 3501760, y: 600 + offset, vx: 20, vy: 0, flight: { mode: "coast", startedAt: 0 } });
      deliverContact(w, { id: "fixture", ownerId: missile.id, kind: "track", layer: 0, x: 3501760, y: 600, vx: 20, vy: 0,
        epoch: 0, measurementEpoch: 0, stateEpoch: 0, deliveredAt: 0, positionSigma: 1, velocitySigma: .05 });
      let solution;
      if (direct) {
        S.applyCommands(w, "a", { ...standing, groups: [{ shipIds: [missile.id],
          flight: { mode: "strike", contactId: "fixture", horizon: 30, arm: "terminal", terminalThrust: "if-needed" } }] },
        { assess: false });
      } else {
        const plan = Strike.prepare(w, S, "a", standing, { kind: "missile-strike", shipIds: [missile.id],
          target: { kind: "delivered-track", sourceHullId: missile.id, contactId: "fixture" }, arriveAt: 7.2, toleranceSeconds: .5 });
        const [slot] = plan.slots;
        solution = await S.solveStrikeAsync(w, "a", plan, slot);
        const stage = Strike.stage(w, "a", standing, plan, new Map([[slot.slotKey, solution]]));
        S.applyCommands(w, "a", { ...stage.orders, patternStrikeInstall: stage.install }, { assess: false });
      }
      await Battle.enter(w, S, [[missile.id, target.id]]);
      if (direct) await S.advance(w, 60);
      else await Battle.advance(w, S, 9);

      const own = S.observe(w, "a"), other = S.observe(w, "b");
      assert.deepEqual(other.strikePlans, []);
      assert.ok(!other.events.some(e => e.shipId === missile.id));
      const receipts = own.events.filter(e => e.shipId === missile.id);
      if (direct) {
        const view = Play.commander(own);
        const { mustSee, exceptions } = Play.decisionTurnBrief(view).decisionBrief;
        const notice = [mustSee, ...exceptions].find(w => w?.code === "OWN_STRIKE_RECEIPTS");
        const row = notice.rows.find(row => row.shipId === missile.id), arm = receipts.find(e => e.type === "warhead-armed");
        const hit = receipts.find(e => e.type === "combat-blast");
        assert.equal(row.events.length, 2);
        const [{ armingEvidence, ...latch }, blast] = row.events;
        assert.deepEqual(latch, { type: arm.type, at: arm.at, mode: arm.mode, contactId: arm.contactId });
        assert.equal(armingEvidence.localContactId, "fixture");
        assert.equal(armingEvidence.observedAt, 0);
        assert.equal(armingEvidence.rangeLimitKm, 100);
        assert.ok(armingEvidence.rangeKm >= 0 && armingEvidence.rangeKm <= 100);
        assert.deepEqual(blast, { type: hit.type, at: hit.at });
        assert.ok(arm.at < hit.at && hit.at < own.time);
        assert.equal(Play.inspect(view, row.inspect.arguments).data.strikeExecution.fuseEvidence, "unavailable");
        assert.equal(Play.ownStrikeExecution(other).status, "no-record");
      }
      if (!direct && offset === 0) {
        assert.equal(missile.alive, false);
        const { index, startedAt, transitions } = S.clone(missile.flightProgress);
        const deadline = startedAt + missile.flight.legs[index].timeout;
        for (let i = 0; i < 4 && w.time <= deadline && w.phase === "planning"; i++)
          await S.advance(w, Math.max(60, Math.ceil(deadline - w.time) + 1));
        assert.ok(w.time > deadline && w.phase === "planning", "the match continues past the destroyed dart's timeout");
        const later = S.observe(w, "a");
        assert.deepEqual(later.events.filter(e => e.shipId === missile.id && e.type === "flight-plan-failed")
          .map(({ code, time }) => ({ code, time })), []);
        assert.deepEqual(missile.flightProgress.transitions, transitions);
        assert.equal(missile.flightProgress.index, index);
        assert.equal(missile.flightProgress.fallbacks?.length ?? 0, 0);
        assert.deepEqual(later.strikePlans[0].slots[0].slotExecution, own.strikePlans[0].slots[0].slotExecution);
      }
      return { missile, solution, slot: own.strikePlans[0]?.slots[0], receipts };
    } finally {
      Battle.discard(w);
    }
  }

  const hit = await run(0), miss = await run(25), direct = await run(0, { direct: true });
  assert.deepEqual(hit.solution, miss.solution, "physical offset is not delivered to the solver");
  assert.deepEqual(hit.slot.forecastGate, miss.slot.forecastGate);
  for (const result of [hit, miss, direct])
    assert.deepEqual(result.receipts.filter(e => e.type === "flight-plan-failed"), []);
  for (const result of [hit, miss]) {
    assert.equal(result.missile.flight.legs[result.missile.flightProgress.index].mode, "strike");
    assert.equal(result.slot.slotExecution.fallback.status, "unavailable");
  }
  const receipt = (result, type) => result.receipts.find(e => e.type === type);
  const blast = receipt(hit, "combat-blast"), armed = receipt(hit, "warhead-armed");
  assert.ok(blast && armed && armed.at < blast.at);
  assert.equal(hit.missile.alive, false);
  assert.equal(receipt(hit, "warhead-fuse-miss"), undefined);
  const { terminal, arming, expenditure, loss } = hit.slot.slotExecution;
  assert.equal(terminal.status, "hull-ended");
  assert.equal(terminal.endedAt, blast.at);
  assert.deepEqual(arming, { status: "armed", at: armed.at, mode: "terminal" });
  assert.deepEqual(expenditure, { status: "detonated", at: blast.at });
  assert.deepEqual(loss, { status: "hull-ended", at: blast.at, cause: "blast" });

  const fuseMiss = receipt(miss, "warhead-fuse-miss");
  assert.ok(fuseMiss && fuseMiss.at > armed.at);
  assert.equal(miss.missile.alive, true);
  assert.equal(receipt(miss, "combat-blast"), undefined);
  assert.equal(miss.slot.slotExecution.terminal.status, "active");
  assert.deepEqual(miss.slot.slotExecution.arming, arming);
  assert.deepEqual(miss.slot.slotExecution.expenditure, { status: "unavailable" });
  assert.equal(miss.slot.slotExecution.loss, undefined);

  const directBlast = receipt(direct, "combat-blast"), directArmed = receipt(direct, "warhead-armed");
  assert.ok(directBlast && directArmed && directArmed.at < directBlast.at);
  assert.equal(directArmed.mode, "terminal");
  assert.equal(direct.missile.flight.mode, "strike");
  assert.equal(direct.missile.alive, false);
});

test("accepted terminal entry survives flight replacement and hull loss without borrowing later receipts", async t => {
  const w = S.create(1573, 12, { rulesVersion: 21 });
  t.after(() => Battle.discard(w));
  for (const side of ["a", "b"]) {
    const { plan } = S.observe(w, side);
    plan.ships = [plan.ships[5], plan.ships[4]];
    plan.ships[0].modules = side === "b" ? { drive: 2, warhead: 1 } : { drive: 2, capture: 1 };
    plan.ships[1].modules = { drive: 1, capture: 1 };
    S.deploy(w, side, plan);
  }
  const dart = w.ships.find(s => s.side === "b"), target = w.ships.find(s => s.side === "a");
  Object.assign(dart, { layer: 0, x: 3500000, y: 600, vx: 40, vy: 0, flight: { mode: "coast", startedAt: 0 } });
  Object.assign(target, { layer: 0, x: 3502200, y: 600, vx: 20, vy: 0, flight: { mode: "coast", startedAt: 0 } });
  deliverContact(w, { id: "fixture", ownerId: dart.id, kind: "track", layer: 0, x: target.x, y: target.y, vx: target.vx, vy: 0,
    epoch: 0, deliveredAt: 0, positionSigma: 1, velocitySigma: .05 });
  const entry = 30.25;
  const plan = Strike.prepare(w, S, "b", standing, { kind: "missile-strike", shipIds: [dart.id],
    target: { kind: "delivered-track", sourceHullId: dart.id, contactId: "fixture" }, arriveAt: entry });
  const [slot] = plan.slots;
  const terminal = { ...slot.terminal, timeout: 180 };
  const flight = { mode: "sequence", legs: [{ mode: "burn", heading: 0, power: .1, duration: .25 },
    { mode: "coast", duration: entry - .25 }, terminal, { mode: "coast", duration: 60 }] };
  apply(w, Strike.stage(w, "b", standing, plan, new Map([[slot.slotKey, { flight }]])));
  const args = { kind: "pattern", facet: "slots", id: "strike:1" };
  const read = world => Inspect.inspect(Play.commander(S.observe(world, "b")), args).rows[0];
  assert.deepEqual(read(w).terminal, { status: "not-reached", armPolicy: "terminal" });
  await S.advance(w, 60);
  assert.equal(w.phase, "planning");
  assert.deepEqual(read(w).terminal, { status: "active", armPolicy: "terminal", startedAt: entry });
  assert.throws(() => Inspect.inspect(Play.commander(S.observe(w, "a")), args), hasIssue("PATTERN_INSTANCE"));

  const { writeSave, restoreSave } = require("../boundary-store.cjs");
  const directory = `.test-work/strike-terminal-${randomUUID()}`;
  t.after(() => fs.rm(directory, { recursive: true, force: true }));
  async function restore(world, revision) {
    const checkpoint = await S.exportRuntime(world);
    const ref = await writeSave(directory, { world: Battle.saveView(world, checkpoint), native: checkpoint }, revision);
    const { world: resumed, native } = await restoreSave(directory, ref);
    t.after(() => Battle.discard(resumed));
    await S.restoreRuntime(resumed, native);
    S.restoreStrikePlans(resumed);
    return resumed;
  }

  const replacement = await restore(w, 1);
  S.applyCommands(replacement, "b", { ...standing, groups: [{ shipIds: [dart.id],
    flight: { mode: "strike", contactId: terminal.contactId, horizon: 180, arm: "immediate" } }] }, shape);
  const historical = { status: "historical", startedAt: entry };
  const deviated = read(replacement);
  assert.equal(deviated.reason, "flight-superseded");
  assert.deepEqual(deviated.terminal, historical);
  await S.advance(replacement, 60);
  const replacementReceipts = S.observe(replacement, "b").events.filter(e => e.shipId === dart.id && e.at > w.time);
  assert.ok(replacementReceipts.some(e => e.type === "warhead-armed" && e.mode === "immediate"));
  assert.ok(replacementReceipts.some(e => e.type === "combat-blast"));
  const restored = await restore(replacement, 2);
  for (const branch of [replacement, restored]) {
    const row = read(branch);
    assert.deepEqual(row.terminal, historical);
    assert.deepEqual(row.arming, { status: "unavailable" });
    assert.deepEqual(row.expenditure, { status: "unavailable" });
    assert.deepEqual(row.fallback, { status: "unavailable" });
    assert.equal(row.loss, undefined, "destruction on the replacement flight does not close the original slot as a loss");
    assert.equal(row.reason, "flight-superseded");
    assert.equal(row.liveReview, undefined);
  }
  delete restored.strikes.instances[0].slots[0].execution.terminalStartedAt;
  assert.deepEqual(read(restored).terminal, { status: "unavailable" }, "an older save without the checkpoint cannot recover a superseded entry");

  await S.advance(w, 60);
  assert.equal(dart.alive, false);
  const lost = read(w);
  assert.equal(lost.reason, "hull-ended");
  assert.equal(lost.terminal.startedAt, entry);
  delete dart.flightProgress; // Exercise the inspection after the native progress is no longer available.
  assert.deepEqual(read(w).terminal, historical);
  const restoredLoss = read(await restore(w, 3));
  assert.deepEqual(restoredLoss.terminal, historical);
  assert.deepEqual(restoredLoss.loss, lost.loss);
});

test("strike slots separate terminal progress from own arming, expenditure and retained loss receipts", () => {
  const { w, ships: [ship] } = world();
  const input = request([ship]);
  const plan = Strike.prepare(w, S, "b", standing, input);
  const flight = { mode: "sequence", legs: [{ mode: "coast", duration: 100 }, { mode: "coast", duration: 1 }] };
  const stage = Strike.stage(w, "b", standing, plan, new Map([["wing-0", { flight }]]));
  apply(w, stage);
  // Arrange retained execution from a boost/coast/terminal sequence.
  const instance = w.strikes.instances[0], row = instance.slots[0];
  row.terminal = true;
  row.execution = { reviewed: true, gate: { at: 100, axisRad: 0 } };
  ship.flight = { mode: "sequence", legs: [
    { mode: "coast", duration: 100 }, { mode: "strike" }, { mode: "burn", onFailure: 3 }, { mode: "coast" },
  ] };
  ship.flightProgress = { index: 1, startedAt: 100, status: "failed",
    failure: { legIndex: 1, time: 114, code: "STRIKE_TERMINATED", terminalReason: "propulsion-lost" } };
  w.time = 120;
  const args = { kind: "pattern", facet: "slots", id: "strike:1" };
  const read = () => Inspect.inspect(Play.commander(S.observe(w, "b")), args).rows[0];
  S.record(w, "combat-blast", { side: "a", shipId: ship.id, at: 113 });
  S.record(w, "warhead-armed", { side: "b", shipId: ship.id, at: 99, mode: "immediate" });
  let slot = read();
  assert.equal(slot.gate.planned.at, 100);
  assert.deepEqual(slot.gate.observed, { at: 100, axisRad: 0 });
  assert.equal(slot.gate.review, "within-tolerance");
  assert.deepEqual(slot.terminal, { status: "failed", armPolicy: "terminal", startedAt: 100,
    endedAt: 114, reason: "propulsion-lost" });
  assert.deepEqual(slot.fallback, { plannedMode: "burn", status: "coasting-after-failure",
    at: 114, reason: "propulsion-lost" });
  assert.deepEqual(slot.arming, { status: "unavailable" });
  assert.deepEqual(slot.expenditure, { status: "unavailable" });
  const outcome = () => strikeNotice({ ...S.observe(w, "b"), turnReport: { startTime: 60, endTime: 120 } });
  assert.deepEqual(outcome().rows[0].terminal, { status: "failed", endedAt: 114, reason: "propulsion-lost" });
  assert.equal(outcome().rows[0].expenditure, undefined, "an unavailable receipt is not an outcome");
  const terminalFailure = ship.flightProgress;
  ship.flightProgress = { index: 0, startedAt: 0, status: "failed", failure: { legIndex: 0, time: 114, code: "PROPULSION_LOST" } };
  assert.deepEqual(outcome().rows[0].fallback, { status: "coasting-after-failure", at: 114, reason: "PROPULSION_LOST" });
  ship.flightProgress = terminalFailure;
  const failed = ship.flightProgress;
  ship.flightProgress = { index: 3, startedAt: 117, status: "running",
    transitions: [{ index: 0, time: 100, mode: "coast" }, { index: 1, time: 111, mode: "strike" }],
    fallbacks: [{ fromLeg: 2, toLeg: 3, at: 117, failure: { legIndex: 2, time: 117, code: "PROPULSION_LOST" } }] };
  assert.deepEqual(read().terminal, { status: "completed", armPolicy: "terminal", startedAt: 100, endedAt: 111 });
  assert.deepEqual(read().fallback, { plannedMode: "burn", status: "exit-entered", at: 111, mode: "burn" });
  assert.equal(outcome().rows[0].fallback, undefined, "a later leg's fallback is not a terminal failure");
  ship.flightProgress = failed;
  S.record(w, "warhead-armed", { side: "b", shipId: ship.id, at: 109, mode: "terminal" });
  S.record(w, "combat-blast", { side: "b", shipId: ship.id, at: 113, opposingHit: "not own telemetry" });
  S.record(w, "combat-kill", { side: "b", shipId: ship.id, at: 113, cause: "blast" });
  ship.alive = false;
  slot = read();
  assert.deepEqual(slot.arming, { status: "armed", at: 109, mode: "terminal" });
  assert.deepEqual(slot.expenditure, { status: "detonated", at: 113 });
  assert.deepEqual(slot.loss, { status: "hull-ended", at: 113, cause: "blast" });
  assert.equal(slot.terminal.status, "hull-ended");
  assert.equal(slot.fallback.status, "unavailable");
  assert.equal(Strike.ownView(w, "b")[0].slots[0].slotExecution, undefined, "replay view is unchanged");
  assert.throws(() => Inspect.inspect({ scope: "receiver", source: S.observe(w, "b") }, args), hasIssue("PATTERN_INSTANCE"));
  w.events = [];
  assert.deepEqual(read().loss, { status: "hull-ended" });
  assert.deepEqual(read().expenditure, { status: "unavailable" });
  ship.flightRevision++;
  S.record(w, "warhead-armed", { side: "b", shipId: ship.id, at: 110, mode: "terminal" });
  assert.deepEqual(read().arming, { status: "unavailable" }, "a later flight cannot lend its receipts");
});

test("a quick strike's ordinary timeout fallback is inspectable and flagged in its accepted window", () => {
  const { w, ships: [ship] } = world({ sensorDart: true });
  w.time = 780;
  deliverContact(w, { id: "fixture", ownerId: ship.id, kind: "track", layer: ship.layer,
    x: ship.x - 1000, y: ship.y, vx: ship.vx, vy: ship.vy, epoch: w.time, deliveredAt: w.time,
    positionSigma: 1, velocitySigma: .05 });
  const plan = Strike.prepare(w, S, "b", standing, { kind: "missile-strike", shipIds: [ship.id],
    target: { kind: "delivered-track", sourceHullId: ship.id, contactId: "fixture" }, arriveAt: 840 });
  const [slot] = plan.slots;
  const flight = { mode: "sequence", legs: [{ mode: "burn", heading: 0, power: .5, duration: 10 },
    { mode: "coast", duration: 50 }, { ...slot.terminal, timeout: 180 }, { mode: "coast", duration: 60 }] };
  apply(w, Strike.stage(w, "b", standing, plan, new Map([[slot.slotKey, { flight }]])));
  assert.equal(S.activeFlight(ship, ship.flight, w.bodies, 840).mode, "strike");
  const armedAt = 845.75;
  w.time = armedAt;
  S.record(w, "warhead-armed", { side: "b", shipId: ship.id, at: armedAt, mode: "terminal" });
  const end = 1020.0000000000001;
  w.time = end;
  assert.equal(S.activeFlight(ship, ship.flight, w.bodies, end).mode, "coast");
  const args = { kind: "pattern", facet: "slots", id: "strike:1" };
  const observe = (side, startTime) => ({ ...S.observe(w, side), turnReport: { startTime, endTime: w.time } });
  const view = Play.commander(observe("b", 960));
  const [result] = Inspect.inspect(view, args).rows;
  assert.equal(Play.decisionTurnBrief(view).decisionBrief.activeStrikeReview, undefined,
    "an entered terminal leg in fallback is no longer live");
  assert.deepEqual(result.terminal, { status: "failed", armPolicy: "terminal", startedAt: 840,
    endedAt: end, reason: "GOAL_TIMEOUT" });
  assert.deepEqual(result.fallback, { plannedMode: "coast", status: "fallback-entered", at: end, mode: "coast", reason: "GOAL_TIMEOUT" });
  assert.deepEqual(result.arming, { status: "armed", at: armedAt, mode: "terminal" });
  assert.deepEqual(result.expenditure, { status: "unavailable" });
  const notice = strikeNotice(view.source);
  assert.deepEqual(notice.inspect, { tool: "inspect", arguments: { ...args, snapshotId: Play.snapshot(view) } });
  assert.deepEqual(notice.rows, [{ shipId: ship.id, slotKey: slot.slotKey,
    terminal: { status: "failed", endedAt: 1020, reason: "GOAL_TIMEOUT" },
    fallback: { status: "fallback-entered", at: 1020, mode: "coast", reason: "GOAL_TIMEOUT" } }]);
  assert.equal(strikeNotice(observe("a", 960)), undefined);
  assert.throws(() => Inspect.inspect(Play.commander(observe("a", 960)), args), hasIssue("PATTERN_INSTANCE"));
  w.time = end + 60;
  assert.equal(strikeNotice(observe("b", end)), undefined, "the next window does not repeat a retained fallback");
  ship.flightRevision++;
  w.time = end;
  assert.equal(Inspect.inspect(Play.commander(observe("b", 960)), args).rows[0].fallback.status, "unavailable");
  assert.equal(strikeNotice(observe("b", 960)), undefined, "a replacement flight cannot lend its fallback receipt");

  ship.flightRevision--;
  ship.alive = false;
  w.time = end + 1;
  S.afterStep(w, 0);
  const failures = S.observe(w, "b").events.filter(e => e.type === "flight-plan-failed" && e.shipId === ship.id);
  assert.deepEqual(failures.map(({ time, code, fallback }) => ({ time, code, fallback })), [
    { time: end, code: "GOAL_TIMEOUT", fallback: { legIndex: 3, startedAt: end, explicitlyAuthored: true } },
  ], "settlement still publishes a timeout and fallback that actually happened before loss");
  w.time = end + 60;
  const prior = w.events;
  for (const [at, status, endedAt] of [[end + 1, "failed", end], [end - 1, "hull-ended", end - 1], [839, "not-reached"]]) {
    w.events = [...prior, { type: "combat-kill", side: "b", shipId: ship.id, at }];
    const [afterLoss] = Inspect.inspect(Play.commander(observe("b", end)), args).rows;
    assert.equal(afterLoss.terminal.status, status);
    assert.equal(afterLoss.terminal.endedAt, endedAt);
    assert.equal(afterLoss.fallback.status, at > end ? "fallback-entered" : "unavailable");
  }
});

test("native surface safety preserves only the original slot's resumed route and fallback", async t => {
  const w = S.create(1573, 12, { rulesVersion: 21 });
  t.after(() => Battle.discard(w));
  for (const side of ["a", "b"]) {
    const { plan } = S.observe(w, side);
    plan.ships = [plan.ships[5], plan.ships[4]];
    plan.ships.forEach((s, i) => { s.modules = side === "b" ? { drive: 3, sensor: 1, warhead: 1 } :
      { drive: i ? 4 : 2, capture: 1 }; });
    S.deploy(w, side, plan);
  }
  const [dart, wing] = w.ships.filter(s => s.side === "b"), body = w.bodies.find(b => b.id === bodyId);
  const q = S.bodyPose(w.bodies, bodyId, w.time);
  Object.assign(dart, { layer: 0, x: q.x + body.radius + 63, y: q.y, vx: q.vx - 8, vy: q.vy });
  Object.assign(wing, { layer: 0, x: dart.x + 250000, y: dart.y, vx: q.vx, vy: q.vy });
  for (const ship of [dart, wing]) deliverContact(w, { id: "fixture", ownerId: ship.id, kind: "track", layer: 0,
    x: dart.x + 50000, y: dart.y, vx: q.vx + 200, vy: q.vy, epoch: w.time, deliveredAt: w.time, positionSigma: 1 });
  const entry = .2, timeout = 40, fallbackLegs = [{ mode: "coast", duration: 60 }];
  const plan = Strike.prepare(w, S, "b", standing, { kind: "missile-strike", shipIds: [dart.id, wing.id],
    target: { kind: "delivered-track", sourceHullId: dart.id, contactId: "fixture" }, arriveAt: 10,
    overrides: [{ shipId: dart.id, terminalSensor: "active-at-arrival", fallbackLegs }] });
  const results = new Map(plan.slots.map((slot, i) => [slot.slotKey, { flight: { mode: "sequence", legs: [
    { mode: "burn", heading: 0, power: .01, duration: .1 }, { mode: "coast", duration: i ? 20 : .1 },
    { ...slot.terminal, timeout }, ...fallbackLegs,
  ] } }]));
  apply(w, Strike.stage(w, "b", standing, plan, results));
  const args = { kind: "pattern", facet: "slots", id: "strike:1" };
  const read = world => Inspect.inspect(Play.commander(S.observe(world, "b")), args).rows;
  const runtime = S.Captains.createRuntime();
  await Battle.enter(w, S, [[dart.id], [wing.id]]);
  await Battle.advance(w, S, 1, runtime);
  const takeover = w.events.find(e => e.shipId === dart.id && e.decision?.actionId === "surface-safety");
  assert.ok(takeover, JSON.stringify(w.events.filter(e => e.shipId === dart.id)));
  assert.equal(read(w)[0].reason, "flight-temporarily-overridden");
  assert.deepEqual(read(w)[0].route, { status: "temporarily-overridden", overriddenAt: takeover.time,
    overriddenBy: "surface-safety" });
  assert.deepEqual(read(w)[0].terminal, { status: "historical", startedAt: entry });
  assert.equal(w.strikes.instances[0].slots[0].consumedAt, undefined);
  assert.equal(read(w)[1].route, undefined);

  const { writeSave, restoreSave } = require("../boundary-store.cjs");
  const directory = `.test-work/strike-route-${randomUUID()}`;
  t.after(() => fs.rm(directory, { recursive: true, force: true }));
  async function restore(world, revision) {
    const checkpoint = await S.exportRuntime(world);
    const ref = await writeSave(directory, { world: Battle.saveView(world, checkpoint), native: checkpoint }, revision);
    const { world: resumed, native } = await restoreSave(directory, ref);
    t.after(() => Battle.discard(resumed));
    await S.restoreRuntime(resumed, native);
    S.restoreStrikePlans(resumed);
    return resumed;
  }
  const resumed = await restore(w, 1);
  assert.deepEqual(read(resumed), read(w));
  const legacy = await restore(w, 2);
  const legacyDart = legacy.ships.find(s => s.id === dart.id), legacySlot = legacy.strikes.instances[0].slots[0];
  delete legacySlot.execution.route;
  delete legacyDart.flightLayers.order.base.value.savedFlightRevision;
  legacySlot.reason = "flight-superseded";
  assert.deepEqual(read(legacy)[0].route, { status: "unproven" });
  await S.advance(legacy, 60);
  assert.equal(legacyDart.flightProgress.fallbacks[0].at, entry + timeout);
  assert.deepEqual(read(legacy)[0].route, { status: "unproven" });
  assert.deepEqual(read(legacy)[0].fallback, { status: "unavailable" });

  for (const branch of [w, resumed]) {
    await S.advance(branch, 60);
    const release = branch.events.find(e => e.shipId === dart.id && e.decision?.actionId === "surface-safety-release");
    assert.ok(release);
    const [slot, other] = read(branch);
    assert.equal(slot.reason, "flight-resumed");
    assert.deepEqual(slot.route, { status: "resumed", overriddenAt: takeover.time, overriddenBy: "surface-safety", resumedAt: release.time });
    assert.deepEqual(slot.terminal, { status: "failed", armPolicy: "terminal", startedAt: entry,
      endedAt: entry + timeout, reason: "GOAL_TIMEOUT" });
    assert.deepEqual(slot.fallback, { plannedMode: "coast", status: "fallback-entered", mode: "coast",
      at: entry + timeout, reason: "GOAL_TIMEOUT" });
    const ownDart = branch.ships.find(s => s.id === dart.id);
    assert.equal(ownDart.flight.startedAt, 0);
    assert.equal(ownDart.flightProgress.startedAt, entry + timeout);
    assert.notEqual(other.terminal.startedAt, slot.terminal.startedAt);
    assert.equal(other.route, undefined);
    assert.equal(branch.strikes.instances[0].slots[0].consumedAt, undefined, "a resumed route does not re-enable a cancelled latch");
    assert.throws(() => Inspect.inspect(Play.commander(S.observe(branch, "a")), args), hasIssue("PATTERN_INSTANCE"));
  }
  const [original, originalWing] = read(resumed), replacementAt = resumed.time;
  S.applyCommands(resumed, "b", { ...standing, groups: [{ shipIds: [dart.id],
    flight: { mode: "strike", contactId: "fixture", horizon: 180, arm: "immediate" } }] }, shape);
  for (const side of ["b", "a"]) {
    S.record(resumed, "warhead-armed", { side, shipId: dart.id, at: replacementAt, mode: "immediate" });
    S.record(resumed, "combat-blast", { side, shipId: dart.id, at: replacementAt });
  }
  const final = read(resumed)[0];
  assert.equal(final.reason, "flight-superseded");
  assert.deepEqual(final.route, { ...original.route, status: "superseded", supersededAt: replacementAt });
  assert.deepEqual(final.fallback, original.fallback);
  assert.deepEqual(final.terminal, { status: "historical", startedAt: entry });
  assert.deepEqual(final.arming, { status: "unavailable" });
  assert.deepEqual(final.expenditure, { status: "unavailable" });
  assert.deepEqual(read(resumed)[1], originalWing);
  assert.deepEqual(read(await restore(resumed, 3))[0], final);
});

test("active timed-strike review uses original receiver-local measurement epochs and a sampled boundary pass", () => {
  const { w, ships: [dart, picket] } = world({ sensorDart: true });
  Object.assign(dart, { layer: 0, x: 3500000, y: 600, vx: 0, vy: 0 });
  Object.assign(picket, { layer: 0, x: 3100000, y: 600, vx: 0, vy: 0 });
  const contactId = "review-track";
  const track = { id: contactId, ownerId: dart.id, kind: "track", layer: 0, x: dart.x + 1500, y: dart.y + 300,
    vx: -5, vy: 0, epoch: 0, measurementEpoch: 0, deliveredAt: 0, positionSigma: 1 };
  deliverContact(w, track);
  const target = { kind: "delivered-track", sourceHullId: dart.id, contactId };
  const plan = Strike.prepare(w, S, "b", standing, { kind: "missile-strike", shipIds: [dart.id], target, arriveAt: 60 });
  const [slot] = plan.slots;
  const flight = { mode: "sequence", legs: [{ mode: "burn", heading: 0, power: .1, duration: 10 },
    { mode: "coast", duration: 50 }, { ...slot.terminal, timeout: 600 }, { mode: "coast", duration: 60 }] };
  const activeReview = observation => Play.decisionTurnBrief(Play.commander(observation)).decisionBrief.activeStrikeReview;
  const observe = () => S.observe(w, "b");
  assert.equal(activeReview(observe()), undefined, "a preview is not an installed strike");
  apply(w, Strike.stage(w, "b", standing, plan, new Map([[slot.slotKey, { flight }]])));

  w.time = 15;
  assert.equal(S.activeFlight(dart, dart.flight, w.bodies, w.time).mode, "coast");
  deliverContact(w, { ...track, epoch: 14, deliveredAt: 15 });
  const [coast] = activeReview(observe()).rows;
  assert.equal(coast.phase, "preterminal-coast");
  assert.equal(coast.terminalStartedAt, undefined);
  assert.equal(coast.heldCvPassOutsideEffect, undefined);
  assert.deepEqual(coast.designation, { status: "range-aging", launchComparison: "unchanged", launchMeasuredAt: 0,
    contactId, measuredAt: 0, ageSeconds: 15, measuredAfterInstall: false }, "a newer pose or relay does not refresh the original measurement");

  w.time = 60.25;
  assert.equal(S.activeFlight(dart, dart.flight, w.bodies, w.time).mode, "strike");
  deliverContact(w, { ...track, epoch: 59.875, measurementEpoch: 59.875, deliveredAt: 60 });
  const observation = observe(), review = activeReview(observation), [terminal] = review.rows;
  assert.equal(terminal.phase, "terminal-entered");
  assert.equal(terminal.terminalStartedAt, observation.strikePlans[0].slots[0].slotExecution.terminal.startedAt);
  assert.deepEqual(terminal.designation, { status: "range-current", launchComparison: "newer", launchMeasuredAt: 0,
    contactId, measuredAt: 59.875, ageSeconds: .375, measuredAfterInstall: true });
  assert.equal(terminal.heldCvPassOutsideEffect.estimatedMissKm, 300);
  assert.match(review.meaning, /not arming or detonation.*not a guidance forecast or hit/);
  const exact = Inspect.inspect(Play.commander(observation), terminal.inspect.arguments).rows[0];
  assert.equal(exact.slotKey, terminal.slotKey);
  assert.equal(exact.terminal.startedAt, terminal.terminalStartedAt);
  assert.deepEqual(exact.liveReview.designation, { ...terminal.designation, requestedId: contactId });
  assert.equal(exact.arming.status, "unavailable");
  assert.equal(exact.expenditure.status, "unavailable");

  const planView = observation.strikePlans[0];
  const [slotView] = planView.slots;
  const withoutProgress = { ...observation, strikePlans: [{ ...planView, slots: [{ ...slotView, slotExecution: undefined }] }] };
  assert.equal(activeReview(withoutProgress), undefined, "a retained slot with no bound execution does not supply a stage");
  const withoutBaseline = { ...observation, strikePlans: [{ ...planView, target: { ...planView.target, sourceHullId: picket.id } }] };
  const uncertain = activeReview(withoutBaseline).rows[0].designation;
  assert.equal(uncertain.launchComparison, "unknown");
  assert.equal(uncertain.launchMeasuredAt, undefined);
  assert.equal(uncertain.measuredAfterInstall, true);
  assert.match(activeReview(withoutBaseline).meaning, /measuredAfterInstall compares the local measurement to installation time, even when launchComparison is unknown/);

  const hull = observation.own.find(ship => ship.id === dart.id);
  const unsupplied = [1, 2, 3].map(n => `b-isolated-${n}`);
  const crowded = activeReview({ ...observation,
    own: [...observation.own, ...unsupplied.map(id => ({ ...hull, id, contactPictureOwnerId: id, receivedIntel: { contacts: {} } }))],
    strikePlans: [{ ...planView, slots: [slotView, ...unsupplied.map(shipId => ({ ...slotView, shipId, slotKey: shipId }))] }],
  });
  assert.equal(crowded.omitted, 1);
  assert.deepEqual(crowded.rows.map(row => row.shipId), unsupplied, "missing range takes precedence over a held CV pass");
  assert.deepEqual(crowded.rows.map(row => row.inspect.arguments.cursor), [1, 2, 3], "each read starts at the selected slot");

  w.time = 241;
  deliverContact(w, { ...track, ownerId: picket.id, epoch: 240.5, measurementEpoch: 240.5, deliveredAt: 241 });
  assert.notEqual(Fleet.receiverPicture(dart), Fleet.receiverPicture(picket));
  const [stale] = activeReview(observe()).rows;
  assert.equal(stale.designation.status, "range-stale");
  assert.equal(stale.designation.measuredAt, 59.875, "a precise off-picture range is not this slot's evidence");
  assert.equal(stale.heldCvPassOutsideEffect, undefined);
  removeContact(w, dart.id, contactId);
  const [missing] = activeReview(observe()).rows;
  assert.deepEqual(missing.designation, { status: "range-unavailable", launchComparison: "unknown" });
  assert.equal(activeReview(S.observe(w, "a")), undefined);
  dart.flightRevision++;
  assert.equal(activeReview(observe()), undefined, "the current flight cannot lend progress to a superseded slot");
});

test("native layered quick strike reports a propulsion-loss fallback once across settlement and restore", async t => {
  const { w, ships: [ship] } = world({ sensorDart: true });
  t.after(() => Battle.discard(w));
  w.time = 238.25;
  const entry = w.time + 2;
  for (const [i, other] of w.ships.entries()) if (other !== ship)
    Object.assign(other, { layer: 2, x: (i + 1) * 100000, y: 0, vx: 0, vy: 0, flight: { mode: "coast" } });
  Object.assign(ship, { layer: 0, x: 3500000, y: 600, vx: 0, vy: 0 });
  deliverContact(w, { id: "fixture", ownerId: ship.id, kind: "track", layer: 0, x: ship.x + 1500, y: ship.y,
    vx: 0, vy: 0, epoch: w.time, deliveredAt: w.time, positionSigma: 1, velocitySigma: .05 });
  const fallbackLegs = [{ mode: "coast", duration: 70 }, { mode: "coast", duration: 5 }];
  const plan = Strike.prepare(w, S, "b", standing, { kind: "missile-strike", shipIds: [ship.id],
    target: { kind: "delivered-track", sourceHullId: ship.id, contactId: "fixture" }, arriveAt: entry,
    overrides: [{ shipId: ship.id, fallbackLegs }] });
  const [slot] = plan.slots;
  const flight = { mode: "sequence", legs: [{ mode: "burn", heading: 0, power: .5, duration: 1 },
    { mode: "coast", duration: 1 }, { ...slot.terminal, timeout: 180 }, ...fallbackLegs] };
  apply(w, Strike.stage(w, "b", standing, plan, new Map([[slot.slotKey, { flight }]])));
  S.Captains.assign(ship, require("../captain-orders.js").compile({ mode: "hold" }, ship));
  const owner = { ownerShipId: ship.id, ownerKind: "doctrine", ownerId: "test-layer" };
  S.commitMissionFlight(ship, S.planMissionFlight(ship, { add: owner },
    { flight: ship.flight }), w);
  w.time = entry;
  assert.equal(S.activeFlight(ship, ship.flight, w.bodies, w.time).mode, "strike");
  assert.ok(ship.flightLayers);
  for (const drive of ship.inventory.filter(m => m.type === "drive")) drive.hp = 0;
  S.Topology.geometry(ship);
  await Battle.enter(w, S, [[ship.id]]);
  await S.advance(w, 60);
  const failures = observation => observation.turnReport.notices.filter(e => e.type === "flight-plan-failed" && e.shipId === ship.id)
    .map(({ code, legIndex, time, fallback }) => ({ code, legIndex, time, fallback }));
  const first = S.observe(w, "b");
  assert.equal(w.time, entry + 60);
  assert.equal(first.turnReport.ships[ship.id].counts["flight-plan-failed"], 1);
  assert.deepEqual(failures(first), [{ code: "PROPULSION_LOST", legIndex: 2, time: entry,
    fallback: { legIndex: 3, startedAt: entry, explicitlyAuthored: true } }]);
  assert.deepEqual(failures(S.observe(w, "a")), []);
  assert.ok(ship.alive);
  assert.equal(ship.flightProgress.index, 3);

  assert.equal(w.mode, "tactical");
  const { writeSave, restoreSave } = require("../boundary-store.cjs");
  const directory = `.test-work/strike-fallback-${randomUUID()}`;
  t.after(() => fs.rm(directory, { recursive: true, force: true }));
  const checkpoint = await S.exportRuntime(w);
  const ref = await writeSave(directory, { world: Battle.saveView(w, checkpoint), native: checkpoint }, 1);
  const { world: resumed, native } = await restoreSave(directory, ref);
  t.after(() => Battle.discard(resumed));
  await S.restoreRuntime(resumed, native);
  S.restoreStrikePlans(resumed);
  await S.advance(resumed, 60);
  const second = S.observe(resumed, "b");
  const progress = second.own.find(hull => hull.id === ship.id).flightProgress;
  assert.equal(progress.status, "complete");
  assert.deepEqual(progress.transitions.slice(-2).map(({ index, time }) => [index, time]), [[3, entry + 70], [4, entry + 75]]);
  assert.equal(second.turnReport.ships[ship.id].counts["flight-plan-failed"], undefined);
  assert.deepEqual(failures(second), []);
  assert.deepEqual(failures(S.observe(resumed, "a")), []);
});

test("authenticated commander can inspect the exact strike after its last slot dies, until the next install prunes it", async t => {
  const logs = `.test-work/strike-inspection-${randomUUID()}`;
  let destroyed;
  const model = { ...S,
    observe(w, side) {
      const observed = S.observe(w, side);
      return { ...observed, patternInstances: [{ id: 1, title: "Own formation", leadId: observed.own.at(-1)?.id,
        formation: "screen", omissions: [], slots: [{ path: "escort" }] }] };
    },
    async advance(w, seconds, captains) {
      const first = w.time === 0;
      const ships = w.ships.filter(s => s.side === "b" && s.alive).slice(0, first ? 2 : 1);
      const body = w.bodies.find(b => b.id === bodyId), q = S.bodyPose(w.bodies, bodyId, w.time);
      for (const [i, ship] of ships.entries()) {
        const sign = i ? -1 : 1;
        Object.assign(ship, { layer: 0, x: q.x + sign * (body.radius + (first ? 300 : 10000)),
          y: q.y, vx: q.vx - (first ? 45 * sign : 0), vy: q.vy });
      }
      if (first) destroyed = ships.map(s => s.id);
      const choice = request(ships);
      choice.arriveAt += w.time;
      const plan = Strike.prepare(w, S, "b", standing, choice);
      const flight = { mode: "sequence", legs: [{ mode: "coast", duration: 100 }] };
      apply(w, Strike.stage(w, "b", standing, plan, new Map(plan.slots.map(s =>
        [s.slotKey, { flight }]))));
      return S.advance(w, seconds, captains);
    },
  };
  const host = createSystemService({ logDir: logs, atomicJSON, liveReplay: false, model });
  t.after(async () => { await host.close(); await fs.rm(logs, { recursive: true, force: true }); });
  const match = await host.create({ ...opts, seed: 1573, relicSeed: 73, budget: 35,
    controllers: { a: "external", b: "external" } });
  const api = (side, action = "", body) => host.request(match.matchId, match.players[side].token, action, body);
  await api("a", "deploy", { plan: (await api("a")).plan });
  const { plan } = await api("b");
  plan.ships[2].modules.capture = plan.ships[0].modules.capture;
  delete plan.ships[0].modules.capture;
  await api("b", "deploy", { plan });
  async function advance() {
    const turn = (await api("b")).turn;
    for (const side of ["a", "b"]) {
      const before = await api(side);
      await api(side, "orders", { turn, command: continueUnchanged(before, standing) });
    }
    for (let i = 0; i < 200; i++) {
      const boundary = await api("b");
      if (boundary.turn > turn && boundary.saved) return boundary;
      if (boundary.transitionFailure) assert.fail(JSON.stringify(boundary.transitionFailure));
      await new Promise(resolve => setTimeout(resolve, 10));
    }
    assert.fail("No durable planning boundary");
  }
  const args = { kind: "pattern", facet: "slots", id: "strike:1" };
  const first = await advance(), listed = await api("b", "inspect", { kind: "pattern", facet: "state" });
  assert.ok(destroyed.every(id => first.own.find(ship => ship.id === id)?.alive === false));
  assert.ok(listed.rows.some(row => row.id === args.id));
  const page = await api("b", "inspect", args);
  assert.equal(page.id, args.id);
  assert.deepEqual(page.rows.map(slot => slot.shipId), destroyed);
  assert.ok(page.rows.every(slot => slot.loss?.cause === "surface" && Number.isFinite(slot.loss.at)), JSON.stringify(page));
  const notice = strikeNotice(first);
  assert.deepEqual(notice.inspect, { tool: "inspect", arguments: { ...args, snapshotId: Play.snapshot(Play.commander(first)) } });
  assert.deepEqual((await api("b", notice.inspect.tool, notice.inspect.arguments)).rows, page.rows);
  assert.deepEqual(notice.rows.map(({ shipId, loss }) => [shipId, loss]).sort(),
    page.rows.map(({ shipId, loss }) => [shipId, { ...loss, at: Number(loss.at.toFixed(3)) }]).sort());
  assert.equal(strikeNotice(await api("a")), undefined);
  assert.equal(strikeNotice({ ...first, phase: "complete" }), undefined);
  const nextTime = first.time + 60;
  assert.equal(strikeNotice({ ...first, time: nextTime, turnReport: { startTime: first.time, endTime: nextTime } }), undefined,
    "retained receipts are not new outcomes on a later turn");
  assert.deepEqual((await api("b", "inspect", { ...args, id: "1" })).rows, [{ path: "escort" }]);
  await assert.rejects(api("a", "inspect", args), hasIssue("PATTERN_INSTANCE"));
  await advance();
  await assert.rejects(api("b", "inspect", args), hasIssue("PATTERN_INSTANCE"));
  assert.equal((await api("b", "inspect", { ...args, id: "strike:2" })).count, 1);
});

test("v21 registry is closed and the heuristic-match owner rejects stale preview/draft tokens", async t => {
  const r = Tools.planningPatterns({ sorties: false, strikes: true });
  const example = { ...request([{ id: "b-1", inventory: [] }]), snapshotId: "seen", draftId: "wanted" };
  assert.equal(r.preview_pattern.decode(example).kind, "strike");
  assert.throws(() => r.preview_pattern.decode({ ...example, slots: [{ ...example.slots[0], guessedEnemy: "hidden" }] }));
  const logs = await fs.mkdtemp(".test-strike-");
  const host = createSystemService({ logDir: logs, atomicJSON, liveReplay: false });
  t.after(async () => { await host.close(); await fs.rm(logs, { recursive: true, force: true }); });
  const match = await host.create({ ...opts, seed: 1573, controllers: { a: "heuristic", b: "external" } });
  const api = (action = "", body) => host.request(match.matchId, match.players.b.token, action, body);
  const deployed = await api("deploy", { plan: (await api()).plan });
  assert.equal(deployed.phase, "planning");
  const hull = deployed.own.find(s => s.editable), arrival = 600;
  const envelope = { snapshotId: "seen", draftId: "wanted", turn: deployed.turn, boundaryRevision: deployed.boundaryRevision,
    draftRevision: 1, command: standing };
  const choice = request([{ ...hull, inventory: [] }]);
  choice.arriveAt = arrival;
  const old = await api("pattern", { ...envelope, request: choice });
  const next = await api("pattern", { ...envelope, draftRevision: 2, request: { ...choice, gateRadiusKm: 1200 } });
  await assert.rejects(api("pattern", { ...envelope, request: { kind: "solve-slot", proposalId: old.proposalId, slotKey: "wing-0" } }),
    hasIssue("STRIKE_STALE"));
  await assert.rejects(api("pattern", { ...envelope, draftRevision: 2, request: { kind: "stage-strike", proposalId: next.proposalId } }),
    hasIssue("STRIKE_UNRESOLVED"));
  assert.equal((await api()).strikePlans.length, 0);
});

test("a minimal missile and unpowered picket stage and seal only the settings their hardware supports", async t => {
  const logs = await fs.mkdtemp(".test-strike-");
  const host = createSystemService({ logDir: logs, atomicJSON, liveReplay: false });
  t.after(async () => { await host.close(); await fs.rm(logs, { recursive: true, force: true }); });
  const match = await host.create({ ...opts, seed: 1573, controllers: { a: "external", b: "external" } });
  const api = (side, action = "", body) => host.request(match.matchId, match.players[side].token, action, body);
  await api("a", "deploy", { plan: (await api("a")).plan });
  const { plan } = await api("b"), [missile, picket, ballast] = plan.ships;
  const cost = ship => Object.entries(ship.modules).reduce((sum, [type, count]) => sum + S.COSTS[type] * count, 0);
  ballast.modules.drive += cost(missile) + cost(picket) - 5;
  missile.modules = { drive: 2, warhead: 1 }; missile.systems = { launch: missile.systems.launch };
  picket.modules = { sensor: 1 }; picket.systems = { sensor: picket.systems.sensor };
  const before = await api("b", "deploy", { plan });
  const envelope = { snapshotId: "seen", draftId: "wanted", turn: before.turn, boundaryRevision: before.boundaryRevision };
  const staged = await api("b", "pattern", { ...envelope, draftRevision: 1, command: continueUnchanged(before, standing),
    request: { kind: "formation-role", shipId: missile.id, presetKey: "missile" } });
  assert.deepEqual(staged.command.groups, [{ shipIds: [missile.id], systems: { surfaceAvoidance: false } }]);
  assert.deepEqual(staged.assignments[0].notApplicable, ["sensor", "deceiver", "laser", "terminalFlight.arm"]);
  const withPicket = await api("b", "pattern", { ...envelope, draftRevision: 2, command: staged.command,
    request: { kind: "formation-role", shipId: picket.id, presetKey: "picket" } });
  assert.deepEqual(withPicket.assignments[0].notApplicable, ["flight"]);
  assert.equal(withPicket.command.groups[1].flight, undefined);
  assert.equal(withPicket.command.groups[1].systems.sensor.active, false);
  assert.deepEqual((await api("b")).own, before.own);
  const input = { turn: before.turn, command: withPicket.command };
  await api("b", "validate", { ...input, phase: "orders" });
  assert.equal((await api("b", "orders", input)).submitted, true);
});
