"use strict";
const { replaceDeliveredContacts } = require("./helpers/delivered-contact.cjs");
const Fleet = require("../fleet-intelligence.js");
const test = require("node:test"), assert = require("node:assert/strict");
const S = require("../system-model.js"), F = require("../system-formation.js");
const Commands = require("../play-commands.js"), Play = require("../play-state.js");
function fixture() {
  const w = S.create(1573, 12, { rulesVersion: 21 });
  for (const side of ["a", "b"]) {
    const plan = S.initialPlan(side, w.entryBearings[side], w.arrival);
    plan.speed = 0; plan.ships = plan.ships.slice(0, side === "a" ? 3 : 1);
    plan.ships.forEach((s, i) => {
      s.modules = { drive: i ? 1 : 2, capture: 1 };
      s.systems.sensor.mode = "off"; s.systems.laser.enabled = false;
    });
    S.deploy(w, side, plan);
  }
  w.ships.filter(s => s.side === "a").forEach((s, i) => Object.assign(s,
    { x: -i * 1700, y: i * 300, vx: i * 2, vy: -i, layer: 2 }));
  return w;
}
const flight = (extra = {}) => {
  const f = { mode: "formation", id: "approach", pattern: "wedge", spacing: 300,
    approachBearing: .4, objective: { point: { x: 12000, y: 2000, vx: 4, vy: 1, layer: 2 } }, timeout: 900, ...extra };
  if (f.pattern === "custom" && !Object.hasOwn(extra, "spacing")) delete f.spacing;
  return f;
};
const command = (f = flight()) => ({ duration: 600, groups: [{ shipIds: ["a-1", "a-2", "a-3"], flight: f }] });
const sequence = (...legs) => command({ mode: "sequence", legs });
const ownHulls = w => w.ships.filter(s => s.side === "a");
test("formation validation keeps future formation peers in one component", () => {
  const w = fixture(), c = sequence({ mode: "coast", duration: 5 }, flight());
  const transitions = result => result.forecast.map(path => path.transitions);
  const reference = transitions(S.validateSubmission(w, "a", c));
  const reserve = { ...structuredClone(w.ships.find(s => s.side === "b")), id: "a-reserve", side: "a", layer: 1 };
  w.ships.push(reserve);
  const result = S.validateSubmission(w, "a", { ...c, continue: [reserve.id] });
  assert.ok(reference.every(legs => legs.some(leg => leg.mode === "formation")));
  assert.deepEqual(transitions(result), reference);
});

for (const mode of ["burn", "translate"]) test(`Form up → ${mode} forecasts and executes both legs`, async () => {
  const w = fixture();
  const gateway = S.observe(w, "a").gateways.find(g => g.layer === 2);
  const formation = mode === "burn" ? flight() : flight({ pattern: "line", approachBearing: 0,
    objective: { point: { x: gateway.x, y: gateway.y, vx: 0, vy: 0, layer: 2 } } });
  if (mode === "translate") for (const [i, s] of ownHulls(w).entries()) Object.assign(s,
    { x: gateway.x - 9500 - i * 1200, y: gateway.y + i * 200 });
  const next = mode === "burn" ? { mode, heading: 0, power: .3, duration: 15 } :
    { mode, nodeId: gateway.id, toLayer: gateway.toLayer, timeout: 900 };
  const c = sequence(formation, next);
  assert.doesNotThrow(() => Commands.validate(c.groups[0].flight, Commands.flight));
  assert.doesNotThrow(() => S.validateCommands(w, "a", c));
  const forecast = S.preview(w, "a", c, { horizon: 600 });
  const shared = forecast.formations.find(f => f.legIndex === 0);
  assert.equal(shared.allArrived, true);
  assert.equal(shared.actualArrivalSpreadSeconds, 0);
  for (const p of forecast.paths.filter(p => p.formation)) {
    assert.ok(p.formation.propulsiveDeltaV > 0);
    assert.deepEqual(p.transitions.map(t => t.mode), ["formation", mode]);
  }
  S.applyCommands(w, "a", c);
  try {
    await S.advance(w, 600);
    for (const s of ownHulls(w)) {
      assert.deepEqual(s.flightProgress.transitions.map(t => t.mode), ["formation", mode]);
      assert.equal(s.flightProgress.transitions[0].time, forecast.paths.find(p => p.id === s.id).formation.arrivalAt);
      if (mode === "translate") assert.equal(s.layer, gateway.toLayer);
    }
  } finally { require("../system-battle.js").discard(w); }
});

test("A later Form up activates after translation and has its own forecast on every hull", async t => {
  const w = fixture(), gateways = S.observe(w, "a").gateways;
  const gate = gateways.find(g => g.layer === 2), exit = gateways.find(g => g.id === gate.id && g.layer === gate.toLayer);
  for (const [i, hull] of ownHulls(w).entries()) Object.assign(hull, { x: gate.x - 4000 - i * 1200, y: gate.y + i * 150, vx: 0, vy: 0 });
  const c = sequence(flight({ objective: { point: { x: gate.x, y: gate.y, vx: 0, vy: 0, layer: 2 } } }),
    { mode: "translate", nodeId: gate.id, toLayer: gate.toLayer, timeout: 900 },
    flight({ objective: { point: { x: exit.x + 4500, y: exit.y, vx: 0, vy: 0, layer: gate.toLayer } } }));
  const result = S.preview(w, "a", c, { horizon: 600 });
  assert.deepEqual(result.formations.map(f => [f.legIndex, f.allArrived, f.actualArrivalSpreadSeconds]), [[0, true, 0], [2, true, 0]]);
  for (const p of result.paths.filter(p => p.formation)) {
    assert.equal(p.formation.legIndex, 0);
    assert.equal(p.laterFormations[0].legIndex, 2);
    assert.ok(p.laterFormations[0].propulsiveDeltaV > 0);
  }
  S.applyCommands(w, "a", c);
  t.after(() => require("../system-battle.js").discard(w));
  while (w.time < 600 && w.phase !== "complete") {
    const time = w.time;
    await S.advance(w, 600 - time);
    assert.ok(w.time > time);
  }
  for (const s of ownHulls(w)) {
    assert.equal(s.layer, gate.toLayer);
    assert.deepEqual(s.flightProgress.transitions.map(row => row.mode), ["formation", "translate", "formation"],
      JSON.stringify({ id: s.id, at: w.time, progress: s.flightProgress }));
  }
});

for (const tactical of [false, true]) test(`Burn → Form up resumes a shared clock from a ${tactical ? "SYSTEM/native" : "macro"} save`, async t => {
  const fs = require("node:fs/promises"), { randomUUID } = require("node:crypto");
  const Battle = require("../system-battle.js"), { writeSave, restoreSave } = require("../boundary-store.cjs");
  const w = fixture();
  if (tactical) {
    for (const [i, s] of ownHulls(w).entries()) Object.assign(s, { x: -20 * i, y: 30 * i, vx: 0, vy: 0 });
    Object.assign(w.ships.find(s => s.side === "b"), { x: 0, y: 250, layer: 2, vx: 0, vy: 0 });
  }
  const c = sequence({ mode: "burn", heading: 0, power: .1, duration: 15 }, tactical ?
    flight({ objective: { point: { x: 1000, y: 500, vx: 0, vy: 0, layer: 2 } } }) : flight());
  const dir = `.test-work/formation-sequence-${randomUUID()}`;
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  t.after(() => Battle.discard(w));
  assert.doesNotThrow(() => S.validateCommands(w, "a", c));
  S.applyCommands(w, "a", c);
  assert.ok(ownHulls(w).every(s => !s.flight.legs[1]._formation && s.flight.legs[1]._formationMembers.length === 3));
  if (tactical) await Battle.enter(w, S, [["a-1", "b-1"]]);
  await S.advance(w, 60);
  const plans = ownHulls(w).map(s => s.flight.legs[1]._formation);
  assert.ok(plans.every(p => p.startedAt === 15 && p.arrivalAt === plans[0].arrivalAt));
  const native = w.mode === "tactical" ? await S.exportRuntime(w) : null;
  if (tactical) assert.ok(native, "save includes the native tactical runner");
  const ref = await writeSave(dir, { world: Battle.saveView(w, native), native }, 1);
  const { world: resumed, native: save } = await restoreSave(dir, ref);
  t.after(() => Battle.discard(resumed));
  if (save) await S.restoreRuntime(resumed, save);
  assert.deepEqual(ownHulls(resumed).map(s => s.flight.legs[1]._formation), plans);
  await S.advance(resumed, 540);
  assert.ok(ownHulls(resumed).every(s => s.flightProgress.status === "complete" &&
    s.flightProgress.transitions[1].time === plans[0].arrivalAt));
});

test("Resubmitting a formation inside split command rows keeps its clock only with the same cohort", () => {
  const w = fixture(), a = "a-1", b = "a-2";
  const orders = (leadId, other = true) => ({ groups: [
    { shipIds: [a], flight: { mode: "sequence", legs: [flight(leadId ? { leadId } : {})] } },
    ...(other ? [{ shipIds: [b], flight: { mode: "sequence", legs: [flight(leadId ? { leadId } : {}),
      { mode: "coast", duration: 30 }] } }] : []),
  ] });
  S.applyCommands(w, "a", orders(), { assess: false });
  w.time = 10;
  S.applyCommands(w, "a", orders(a), { assess: false });
  assert.deepEqual(ownHulls(w).slice(0, 2).map(s => s.flight.startedAt), [0, 0]);
  S.applyCommands(w, "a", orders(a, false), { assess: false });
  assert.deepEqual(ownHulls(w).slice(0, 2).map(s => s.flight.startedAt), [10, 0]);
  assert.deepEqual(ownHulls(w)[0].flight.legs[0]._formation.members, [a]);
});

test("Staggered entry into one Form up preserves the authored echelon across missing slots", async t => {
  const w = fixture(), turns = [8, 2, 4], formation = flight({ echelonSeconds: 10, arrivalAfter: 450 });
  const c = { groups: ownHulls(w).map((ship, i) => ({ shipIds: [ship.id], flight: { mode: "sequence", legs: [
    { mode: "burn", heading: 0, power: .1, duration: turns[i] }, formation,
  ] } })) };
  const result = S.preview(w, "a", c, { horizon: 600 });
  assert.deepEqual(result.formations.map(f => [f.memberOrder, f.actualArrivalSpreadSeconds]),
    [[["a-1", "a-2", "a-3"], 20]]);
  S.applyCommands(w, "a", c);
  t.after(() => require("../system-battle.js").discard(w));
  await S.advance(w, 60);
  const plans = ownHulls(w).map(s => s.flight.legs[1]._formation);
  assert.deepEqual(plans.map(p => p.startedAt), turns);
  assert.deepEqual(plans.map(p => p.arrivalAt), [452, 462, 472]);
});
test("selecting a partially replanned standing formation retains every surviving slot", () => {
  const ids = ["a-1", "a-2", "a-3"];
  for (const pattern of ["wedge", "custom"]) for (let mask = 1; mask < 7; mask++) {
    const w = fixture(), spec = flight(pattern === "custom" ? { pattern,
      offsets: [{ forward: 0, lateral: 0 }, { forward: -150, lateral: 250 }, { forward: -430, lateral: -210 }] } : { pattern });
    const survivors = ids.filter((id, i) => mask & (1 << i));
    S.applyCommands(w, "a", command(spec), { assess: false });
    const original = new Map(w.ships.filter(s => s.side === "a").map(s => [s.id, s.flight._formation.slot]));
    w.time = 10;
    S.applyCommands(w, "a", { groups: [{ shipIds: ids.filter(id => !survivors.includes(id)),
      flight: { mode: "coast" } }] }, { assess: false });
    const { own } = S.observe(w, "a");
    for (const id of survivors) {
      const selected = own.find(s => s.id === id);
      const standing = F.standingSlots(own, selected.flight);
      assert.deepEqual(standing, survivors.map(id => ({ id, index: ids.indexOf(id), offset: original.get(id) })));
    }
  }
});
test("live formation continuation requires the same ordered membership and effective lead", async t => {
  const [a, b, c] = ["a-1", "a-2", "a-3"];
  for (const [name, before, after, priorLead, nextLead, continues] of [
    ["add with implicit lead", [a, b], [a, b, c]],
    ["add with explicit lead", [a, b], [a, b, c], a, a],
    ["remove", [a, b, c], [a, b], a, a],
    ["reorder while keeping the same slot order", [a, b, c], [b, a, c], b, b],
    ["change lead", [a, b, c], [a, b, c], a, b],
    ["repeat", [a, b, c], [a, b, c], a, a, true],
    ["name the implicit lead", [a, b, c], [a, b, c], undefined, a, true],
    ["omit the equivalent explicit lead", [a, b, c], [a, b, c], a, undefined, true],
  ]) await t.test(name, () => {
    const w = fixture();
    const order = (shipIds, leadId) => ({ duration: 60, groups: [{ shipIds,
      flight: flight(leadId === undefined ? {} : { leadId }) }] });
    S.applyCommands(w, "a", order(before, priorLead), { assess: false });
    w.time = 10;
    const revisions = new Map(w.ships.map(s => [s.id, s.flightRevision ?? 0])), submitted = order(after, nextLead);
    const lead = nextLead ?? after[0], members = [lead, ...after.filter(id => id !== lead)];
    const validation = S.validateCommands(w, "a", submitted, { assess: false });
    if (continues) assert.equal(validation.formations, undefined);
    else assert.deepEqual(validation.formations[0].hulls.map(h => h.shipId), members);
    const observation = S.observe(w, "a"), view = Play.commander(observation);
    const observed = observation.own.find(hull => hull.id === after[0]);
    const staged = S.planningProjection(observation,
      { live: observed, patch: submitted.groups[0], classify: true }, submitted).staged;
    const inspect = { kind: "officers", facet: "rehearsal", id: after[0] };
    const rehearsal = Play.inspect(view, inspect, { command: submitted }).data;
    if (continues) assert.deepEqual(rehearsal, Play.inspect(view, inspect).data);
    else assert.equal(rehearsal.status, "draft-not-installed");
    if (name === "remove") {
      const { formations } = S.preview(w, "a", submitted, { horizon: 10, mandatorySafety: false });
      assert.deepEqual(formations.map(plan => plan.shipIds), [[a, b], [c]],
        "the omitted hull retains its own standing plan, not a slot in the edited instance");
      assert.deepEqual(F.forecastFor(formations.slice().reverse(), submitted.groups[0].flight.id, after)?.shipIds, [a, b],
        "the panel must find the edited instance even when the omitted hull is listed first");
      const { startedAt, _formation, ...editable } = S.observe(w, "a").own.find(s => s.id === a).flight;
      assert.deepEqual(editable, submitted.groups[0].flight, "standing-flight editor does not receive internal group metadata");
    }
    S.applyCommands(w, "a", submitted, { assess: false });
    for (const ship of w.ships.filter(s => s.side === "a")) {
      const replanned = !continues && after.includes(ship.id);
      assert.equal(ship.flightRevision ?? 0, revisions.get(ship.id) + Number(replanned), ship.id);
      if (!after.includes(ship.id)) continue;
      assert.equal(ship.flight.startedAt, continues ? 0 : 10);
      assert.deepEqual(ship.flight._formation.members, members);
      if (ship.id === staged.id)
        assert.deepEqual(staged.flight._formation, ship.flight._formation, "rehearsal installs the same formation geometry");
    }
  });
});
test("timed group approach arrives together using each hull's own propulsion", async () => {
  const w = fixture();
  const c = command(flight({ maintainStation: true })), preview = S.preview(w, "a", c, { horizon: 600 });
  const group = preview.formations[0];
  assert.equal(group.allArrived, true);
  assert.ok(group.actualArrivalSpreadSeconds <= 1, JSON.stringify(group));
  assert.ok(group.maxArrivalPositionErrorKm < 2);
  assert.notEqual(group.slowestHull, "a-1", "heavier propulsion ratio is not averaged across the fleet");
  const plans = preview.paths.filter(p => p.formation);
  assert.ok(plans.every(p => p.propulsion.deltaV > 0 && p.formation.feasible));
  S.applyCommands(w, "a", c);
  await S.advance(w, 600);
  const own = w.ships.filter(s => s.side === "a");
  for (const s of own) {
    assert.equal(s.flightProgress.status, "station-keeping", JSON.stringify(s.flightProgress));
    const target = F.target(s.flight._formation, w.time);
    assert.ok(Math.hypot(s.x - target.x, s.y - target.y) < 2, s.id);
    assert.ok(Math.hypot(s.vx - target.vx, s.vy - target.vy) < .5, s.id);
  }
  const clock = own[0].flight.startedAt;
  S.applyCommands(w, "a", { groups: [{ shipIds: ["a-1"], systems: { sensor: { active: false } } }] });
  assert.equal(own[0].flight.startedAt, clock, "system patches preserve the shared arrival clock");
  S.applyCommands(w, "a", { groups: [{ shipIds: ["a-1"],
    flight: { mode: "burn", heading: .4, power: .05, duration: 10 } }] });
  await S.advance(w, 60);
  for (const follower of own.slice(1)) {
    assert.equal(follower.flightProgress.status, "station-keeping");
    const target = F.stationTarget(follower, follower.flight, w.time);
    assert.ok(Math.hypot(follower.x - target.x, follower.y - target.y) < 10,
      `${follower.id} follows the manoeuvring lead through actual delivered reports`);
  }
  await S.advance(w, 60);
  const lead = w.ships.find(s => s.id === "a-1");
  for (const follower of own.slice(1)) {
    assert.ok(Math.hypot(follower.x - lead.x - follower.flight._formation.leadOffset.x,
      follower.y - lead.y - follower.flight._formation.leadOffset.y) < 10,
      "station accuracy recovers after the next actual friendly navigation report");
  }
});
test("explicit echelon and custom slots preserve ordering", () => {
  const w = fixture(), c = command(flight({ pattern: "custom",
    offsets: [{ forward: 0, lateral: 0 }, { forward: -200, lateral: 450 }, { forward: -400, lateral: -450 }],
    arrivalAfter: 500, echelonSeconds: 30 }));
  const p = S.preview(w, "a", c, { horizon: 650 });
  assert.deepEqual(p.paths.filter(p => p.formation).map(p => p.formation.actualArrivalAt), [500, 530, 560]);
  assert.equal(p.formations[0].actualArrivalSpreadSeconds, 60);
  assert.ok(p.formations[0].maxArrivalPositionErrorKm < 2);
});
test("station keeping follows delivered lead navigation, never hidden truth", () => {
  const w = fixture(), c = command(flight({ maintainStation: true, arrivalAfter: 500 }));
  S.applyCommands(w, "a", c, { assess: false });
  const follower = w.ships[1], lead = w.ships[0], spec = follower.flight, at = 600;
  follower.flightProgress.arrivedAt = 500;
  const fix = { id: lead.id, x: 30000, y: 7000, vx: 8, vy: -3, epoch: at, layer: 2 };
  follower.receivedIntel ||= {}; follower.receivedIntel.friendly = { [lead.id]: fix };
  const slot = spec._formation.leadOffset;
  Object.assign(follower, { x: fix.x + slot.x - 100, y: fix.y + slot.y, vx: fix.vx, vy: fix.vy });
  for (let time = at; time < at + 60; time += .1) {
    const force = S.navigation(follower, spec, w.bodies, time);
    Object.assign(follower, S.integrate(w.bodies, follower, time, .1, force));
  }
  const end = F.stationTarget(follower, spec, at + 60);
  assert.ok(Math.hypot(follower.x - end.x, follower.y - end.y) < 1);
  lead.x = -999999; lead.y = -999999;
  assert.deepEqual(F.stationTarget(follower, spec, at + 60), end, "hidden current lead pose cannot freshen a report");
  S.activeFlight(follower, spec, w.bodies, at + 121);
  assert.equal(follower.flightProgress.failure.code, "FORMATION_LEAD_UNAVAILABLE");
});
test("formation diagnostics distinguish hardware, timing, slot schema and delivered-evidence failures", () => {
  const w = fixture();
  for (const [extra, code] of [
    [{ arrivalAfter: 5 }, "FORMATION_TIMING"],
    [{ pattern: "custom", offsets: [{ forward: 0, lateral: 0 }] }, "FORMATION_SLOTS"],
    [{ objective: { contactId: "hidden-ship" } }, "FORMATION_CONTACT"],
    [{ objective: { point: { x: 0, y: 0, vx: 0, vy: 0, layer: 1 } } }, "FORMATION_LAYER"],
    [{ leadId: "b-1" }, "FORMATION_LEAD"],
    [{ objective: { point: { x: 12000, y: 0, vx: 700, vy: 0, layer: 2 } } }, "FORMATION_VELOCITY_LIMIT"],
  ]) assert.throws(() => S.validateCommands(w, "a", command(flight(extra)), { assess: false }),
    e => e.issues?.some(i => i.code === code && i.recovery), code);
  w.ships[1].inventory.filter(m => m.type === "drive").forEach(m => { m.hp = 0; });
  assert.throws(() => S.preview(w, "a", command()), e => e.issues?.some(i => i.code === "NO_PROPULSION"));
});
test("inapplicable formation controls reject instead of silently ignoring slot and station settings", () => {
  const w = fixture(), offsets = [{ forward: 0, lateral: 0 }, { forward: 1, lateral: 2 }, { forward: 3, lateral: 4 }];
  for (const [extra, field, alternative] of [
    [{ offsets }, "offsets", /custom/],
    [{ pattern: "custom", offsets, spacing: 300 }, "spacing", /line, column or wedge/],
    [{ leadMaxAge: 60 }, "leadMaxAge", /maintainStation:true/],
  ]) assert.throws(() => S.validateCommands(w, "a", command(flight(extra)), { assess: false }),
    e => e.issues?.some(i => i.path.endsWith("." + field) && alternative.test(i.recovery)));
  assert.doesNotThrow(() => S.validateCommands(w, "a", command(flight({ pattern: "custom", offsets })), { assess: false }));
  assert.doesNotThrow(() => S.validateCommands(w, "a", command(flight({ maintainStation: true, leadMaxAge: 60 })), { assess: false }));
});
test("formation shape fields retain exact diagnostics; equivalent specifications ignore property insertion order", () => {
  const w = fixture(), invalid = flight({ objective: { point: { x: 0, y: NaN, vx: 0, vy: 0, layer: 2 } } });
  assert.throws(() => S.validateCommands(w, "a", command(invalid), { assess: false }),
    e => e.issues?.some(i => i.code === "FORMATION_SHAPE" && i.shipId === "a-1" &&
      i.path === "groups[0].flight.objective.point.y" && i.recovery));
  const f = flight(), reordered = Object.fromEntries(Object.entries(f).reverse());
  S.validateCommands(w, "a", { groups: [{ shipIds: ["a-1"], flight: f },
    { shipIds: ["a-2", "a-3"], flight: reordered }] }, { assess: false });
  const other = { ...reordered, spacing: 301 };
  assert.throws(() => S.validateCommands(w, "a", { groups: [{ shipIds: ["a-1"], flight: f },
    { shipIds: ["a-2", "a-3"], flight: other }] }, { assess: false }),
    e => e.issues?.some(i => i.code === "FORMATION_CONFLICT"));
});
test("accepted contact approaches freeze delivered kinematics; failures stop guidance with explicit recovery", () => {
  const w = fixture();
  replaceDeliveredContacts(w, "a", [...w.intel.a.contacts, { id: "received", kind: "track", ownerId: "a-1", layer: 2,
    x: 14000, y: 2000, vx: 2, vy: 0, epoch: 0 }]);
  S.applyCommands(w, "a", command(flight({ objective: { contactId: "received" } })), { assess: false });
  const ship = w.ships[0], target = F.target(ship.flight._formation, 600);
  Object.assign(w.intel.a.contacts[0], { x: 999999, vx: -100 });
  Object.assign(w.ships.find(s => s.side === "b"), { x: 888888, vx: -300 });
  assert.deepEqual(F.target(ship.flight._formation, 600), target);
  S.activeFlight(ship, ship.flight, w.bodies, 901);
  assert.equal(ship.flightProgress.status, "failed");
  assert.equal(ship.flightProgress.failure.code, "FORMATION_TIMEOUT");
  assert.ok(ship.flightProgress.failure.recovery);
});
test("one formation objective resolves a bubble alias without splitting the shared specification", () => {
  const w = fixture();
  const ship = w.ships[0];
  replaceDeliveredContacts(w, "a", [{ id: "local-a", kind: "track", ownerId: ship.id, layer: 2,
    x: 14000, y: 2000, vx: 2, vy: 0, epoch: 0 }]);
  Fleet.setAlias(Fleet.ensure(ship), "old", "local-a");
  S.applyCommands(w, "a", command(flight({ objective: { contactId: "old" } })), { assess: false });
  const own = w.ships.filter(s => s.side === "a");
  assert.ok(own.every(s => s.flight.objective.contactId === "old"));
  assert.ok(own.every(s => s.flight._formation.reference.contactId === "local-a"));
  assert.ok(own.every(s => s.flight._formation.members.length === 3));
});
test("commander group edits preserve individual system patches; previews expose costs and delivered-track assumptions", () => {
  const w = fixture();
  const f = flight();
  const first = { phase: "orders", turn: 0, command: { groups: [{ shipIds: ["a-1"], systems: { sensor: { active: false } } }] } };
  const draft = Commands.compose(first, { shipIds: ["a-1", "a-2", "a-3"], patch: { flight: f } });
  assert.equal(draft.command.groups[0].systems.sensor.active, false);
  assert.equal(draft.command.groups.length, 3);
  assert.equal(first.command.groups[0].flight, undefined);
  const reconfigure = [{ kind: "dock", shipId: "a-1", targetId: "a-2", moduleIds: ["example"] }];
  assert.throws(() => Commands.compose(first, { shipIds: ["a-1", "a-2", "a-3"], patch: { flight: f }, continue: ["a-1", "a-3"], reconfigure }),
    error => error.issues[0].code === "ACKNOWLEDGEMENT_REPLACES_PATCH" && error.issues[0].shipIds.join() === "a-1" &&
      JSON.stringify(error.issues[0].correctiveCall) === JSON.stringify({ tool: "draft_edit", reconfigure, continue: ["a-3"],
        shipIds: ["a-1", "a-2", "a-3"], patch: { flight: f } }), "continue never silently discards a-1's staged systems patch");
  const combined = Commands.compose(first, { shipIds: ["a-1", "a-2", "a-3"], patch: { flight: f },
    continue: ["a-1", "a-3"], replaceStaged: true, reconfigure });
  assert.equal(combined.command.groups.length, 3, "the selected patches supersede continuation once, not per member");
  assert.deepEqual(combined.command.continue, []);
  assert.equal(combined.command.reconfigure.length, 1, "shared topology is composed only once");
  replaceDeliveredContacts(w, "a", [...w.intel.a.contacts, { id: "delivered", kind: "track", ownerId: "a-1", layer: 2,
    x: 14000, y: 2000, vx: 0, vy: 0, epoch: 0, positionSigma: 100, velocitySigma: 3 }]);
  const preview = S.preview(w, "a", draft.command, { horizon: 600 });
  const summary = Play.compactAgentPreview(preview, { command: draft.command });
  assert.equal(summary.formations[0].allArrived, true);
  const path = summary.paths.find(p => p.id === "a-1");
  assert.equal(path.fuel.modeled, false);
  assert.equal(path.encounters[0].contactId, "delivered");
  assert.ok(path.encounters[0].weaponRangeEntryAt > 0);
  assert.match(path.encounters[0].assumption, /constant velocity/);
  assert.ok(path.heat);
});
test("body-relative slots use public ephemerides; contact-relative objectives freeze only delivered ranged state", () => {
  const w = fixture();
  w.ships.filter(s => s.side === "a").forEach(s => { s.layer = 0; s.x = 3900000; });
  const body = w.bodies.find(b => b.kind === "planet"), pose = S.bodyPose(w.bodies, body.id, 0);
  w.ships.filter(s => s.side === "a").forEach((s, i) => Object.assign(s,
    { x: pose.x + body.radius + 10000 + 100 * i, y: pose.y, vx: pose.vx, vy: pose.vy }));
  S.applyCommands(w, "a", command(flight({ objective: { bodyId: body.id, offset: { forward: body.radius + 8000, lateral: 0 } },
    approachBearing: 0, timeout: 3600 })), { assess: false });
  const plan = w.ships[0].flight._formation, later = S.bodyPose(w.bodies, body.id, 500);
  assert.equal(F.target(plan, 500, (id, at) => S.bodyPose(w.bodies, id, at)).x, later.x + body.radius + 8000);
});
test("formation timing reports rated and emergency earliest arrival with emergency heat; installs neither estimate", () => {
  const w = fixture();
  const issues = extra => { try { S.validateCommands(w, "a", command(flight(extra)), { assess: false }); return []; } catch (e) { return e.issues; } };
  const fast = issues({ arrivalAfter: 5 }).filter(i => i.code === "FORMATION_TIMING");
  assert.equal(fast.length, 3);
  for (const i of fast) {
    assert.ok(i.emergencyEarliestAfter < i.ratedEarliestAfter, JSON.stringify(i));
    assert.equal(i.emergencyCost.feasibleAtRequested, false);
    assert.ok(i.emergencyCost.peakHeat > 0 && i.emergencyCost.burnoutProbability >= 0);
  }
  const by = Object.fromEntries(fast.map(i => [i.shipId, i])), clock = Math.ceil(by["a-2"].emergencyEarliestAfter) + 5;
  assert.ok(clock < by["a-2"].ratedEarliestAfter);
  const rated = issues({ arrivalAfter: clock }).find(i => i.code === "FORMATION_TIMING" && i.shipId === "a-2");
  assert.equal(rated.emergencyCost.feasibleAtRequested, true);
  assert.match(rated.recovery, /emergencyPower:true .*burnout probability/);
  assert.deepEqual(issues({ arrivalAfter: Math.ceil(by["a-3"].emergencyEarliestAfter) + 5, emergencyPower: true }), []);
  S.applyCommands(w, "a", command(flight()));
  for (const ship of w.ships.filter(s => s.side === "a")) {
    assert.ok(ship.flight._formation.earliestAfter > 0);
    for (const key of ["ratedEarliestAfter", "emergencyEarliestAfter", "emergencyCost"]) assert.equal(key in ship.flight._formation, false);
  }
});
