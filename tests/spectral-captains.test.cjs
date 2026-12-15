"use strict";
// Rules v18 phase 3: band-aware commands and captain conditions over delivered evidence only.
const test = require("node:test"), assert = require("node:assert/strict");
const S = require("../system-model.js"), C = require("../captain-model.js"), Orders = require("../captain-orders.js");
const O = require("../officer-policy.cjs"), Law = require("../spectral-law.js"), Commands = require("../play-commands.js");

const bands = (kind, epoch, snr = 8) => {
  const values = Array(Law.BAND_COUNT).fill(0), b = Law.bandOf(kind);
  values[b] = snr;
  return Law.fuseBands(null, { snr: values, present: snr >= 3 ? 1 << b : 0, theta: 3 }, epoch, snr + 4);
};
const own = { x: 0, y: 0, vx: 0, vy: 0, layer: 2 };
const contact = (id, extra) => ({ id, kind: "track", layer: 2, x: 500, y: 0, vx: -1, vy: 0, epoch: 10,
  bands: bands("warhead", 10), ...extra });

test("contact-band conditions validate their finite fields and module band", () => {
  const ok = { type: "contact-band", band: "warhead", minConfidence: .5, maxAgeSeconds: 60 };
  Orders.validateCondition(ok, "c");
  Orders.validateCondition({ ...ok, rangeKm: 3000, closing: true, band: "quantum-endpoint" }, "c");
  for (const bad of [{ band: "hull" }, { minConfidence: 0 }, { minConfidence: 1.2 }, { maxAgeSeconds: undefined },
    { maxAgeSeconds: 601 }, { rangeKm: -1 }, { closing: "yes" }, { enemy: true }]) {
    assert.throws(() => Orders.validateCondition({ ...ok, ...bad }, "c"), undefined, JSON.stringify(bad));
  }
});

test("contact-band matches decayed delivered confidence, age, range, closing and hysteresis without hostility", () => {
  const c = { band: "warhead", minConfidence: .5, maxAgeSeconds: 30 };
  assert.deepEqual(Orders.contactBandMatches(c, [contact("t1")], own, 12), ["t1"], "hostility is not required");
  assert.deepEqual(Orders.contactBandMatches(c, [contact("t1", { kind: "friendly" })], own, 12), []);
  assert.deepEqual(Orders.contactBandMatches(c, [contact("t1", { layer: 1 })], own, 12), []);
  assert.deepEqual(Orders.contactBandMatches(c, [contact("t1", { bands: undefined })], own, 12), [], "pre-v18 contacts carry no bands");
  assert.deepEqual(Orders.contactBandMatches({ ...c, band: "drive" }, [contact("t1")], own, 12), []);
  assert.deepEqual(Orders.contactBandMatches(c, [contact("t1")], own, 41), [], "band evidence older than maxAgeSeconds");
  // Linear decay over bandMemorySeconds: confidence ~.9997 at age 0 falls below .5 near age 30.
  assert.deepEqual(Orders.contactBandMatches({ ...c, maxAgeSeconds: 60 }, [contact("t1")], own, 10 + 31), []);
  assert.deepEqual(Orders.contactBandMatches({ ...c, maxAgeSeconds: 60 }, [contact("t1")], own, 10 + 31, new Set(["t1"])), ["t1"],
    "already-matched contacts keep matching inside the 20% confidence hysteresis");
  assert.deepEqual(Orders.contactBandMatches({ ...c, rangeKm: 400 }, [contact("t1")], own, 12), []);
  assert.deepEqual(Orders.contactBandMatches({ ...c, rangeKm: 450 }, [contact("t1")], own, 12, new Set(["t1"])), ["t1"]);
  assert.deepEqual(Orders.contactBandMatches({ ...c, rangeKm: 1000 }, [contact("t1", { kind: "bearing" })], own, 12), [],
    "range needs a ranged estimate");
  assert.deepEqual(Orders.contactBandMatches({ ...c, closing: true }, [contact("t1")], own, 12), ["t1"]);
  assert.deepEqual(Orders.contactBandMatches({ ...c, closing: true }, [contact("t1", { vx: 1 })], own, 12), []);
  const weak = contact("t2", { bands: bands("warhead", 10, 1) });
  assert.equal(weak.bands.warhead.state, "not-detected");
  assert.ok(weak.bands.warhead.upperBound > 0, "a missed band reports an upper bound, never absence");
  assert.deepEqual(Orders.contactBandMatches(c, [weak], own, 12), []);
});

test("nearestBand binds the nearest qualifying ranged contact or reports band-track-unavailable", () => {
  assert.doesNotThrow(() => Orders.validateAction({ verb: "intercept", target: "nearestBand:capture", rangeKm: 50 }, "a"));
  assert.doesNotThrow(() => Orders.validateAction({ verb: "weapons-free", targets: "nearestBand:warhead" }, "a"));
  assert.throws(() => Orders.validateAction({ verb: "intercept", target: "nearestBand:hull", rangeKm: 50 }, "a"), /nearestBand/);
  const f = fixture(), packet = C.observation(f.w, S, f.ship);
  const layer = packet.own.layer, at = packet.time, x = packet.own.x, y = packet.own.y;
  const seen = (id, dx, kind) => ({ id, kind: "track", layer, x: x + dx, y, vx: packet.own.vx, vy: packet.own.vy,
    epoch: at, bands: bands(kind, at) });
  const program = Orders.compile({ orders: "Point sensors at a capture band.", options: [
    { id: "look", label: "Look", chooseWhen: "Capture band", action: { verb: "point", system: "sensor", target: "nearestBand:capture" } }] }, f.ship);
  packet.contacts = [seen("far", 900, "capture"), seen("near", 300, "capture"), seen("closer-warhead", 100, "warhead")];
  const bound = Orders.bindActions(program, packet, () => {});
  assert.equal(bound.actions[0]?.decision.orders.systems.sensor.targetId, "near", JSON.stringify(bound));
  packet.contacts = [seen("w", 100, "warhead")];
  assert.deepEqual(Orders.bindActions(program, packet, () => {}).omitted, [{ id: "look", reason: "band-track-unavailable" }]);
});

test("deception band tasking is conceal-only, bounded and cleared by a non-conceal patch", () => {
  const issues = (w, patch) => {
    const ship = w.ships.find(s => s.side === "b");
    try { S.validateCommands(w, "b", { groups: [{ shipIds: [ship.id], systems: { deceiver: patch } }] }); return []; }
    catch (error) {
      assert.equal(error.code, "INVALID_COMMAND");
      assert.ok(error.issues.every(i => i.path.startsWith("groups[0].systems.deceiver")));
      return error.issues.map(i => i.message);
    }
  };
  const deployed = options => {
    const w = S.create(1573, 73, options);
    for (const side of ["a", "b"]) S.deploy(w, side, S.observe(w, side).plan);
    return w;
  };
  const v18 = deployed({});
  assert.deepEqual(issues(v18, { effect: "conceal", concealBands: ["drive", "laser"], projectBands: ["capture"] }), []);
  assert.match(issues(v18, { effect: "jam", concealBands: ["drive"] })[0], /effect:'conceal'/);
  assert.ok(issues(v18, { effect: "conceal", projectBands: ["quantum-endpoint"] }).length > 0);
  assert.ok(issues(v18, { effect: "conceal", concealBands: ["drive", "drive"] }).length > 0);
  const ship = v18.ships.find(s => s.side === "b");
  S.applyCommands(v18, "b", { groups: [{ shipIds: [ship.id], systems: { deceiver: { effect: "conceal", concealBands: ["drive"], projectBands: ["capture"] } } }] });
  assert.deepEqual([ship.systems.deceiver.concealBands, ship.systems.deceiver.projectBands], [["drive"], ["capture"]]);
  S.applyCommands(v18, "b", { groups: [{ shipIds: [ship.id], systems: { deceiver: { effect: "jam" } } }] });
  assert.deepEqual([ship.systems.deceiver.concealBands, ship.systems.deceiver.projectBands], [null, null]);
  assert.equal(S.observe(v18, "a").rules.signatureLaw, Law.LAW.id);
});

test("machine schemas publish contact-band conditions, responses and planning-only deception bands", () => {
  const text = JSON.stringify(Commands.command);
  assert.match(text, /"concealBands"/);
  assert.match(text, /"contact-band"/);
  assert.match(text, /"contactBand"/);
  assert.doesNotMatch(JSON.stringify(Commands.deployment), /concealBands|projectBands/,
    "assembly does not publish deception band tasking");
});

function fixture(options = {}, modules = { drive: 2, sensor: 1, shield: 1, capture: 1 }) {
  const w = S.create(1573, 12, { decisionCadence: "fixed-planning", ...options });
  for (const side of ["a", "b"]) {
    const plan = S.initialPlan(side, w.entryBearings[side], w.arrival);
    plan.speed = 0; plan.ships = plan.ships.slice(0, 1);
    plan.ships[0].modules = modules;
    S.deploy(w, side, plan);
  }
  const ship = w.ships[0], calls = { captain: 0, events: [] };
  ship.captain = { program: C.standingOrders(), revision: 0 };
  delete ship.captainReview;
  const strategy = O.officers({
    decision: { id: "stub", version: "1", prepare: ({ states }) => states.next().value,
      async choose() { return { action: { choice: "continue" } }; } },
    conversation: { id: "stub", version: "1", async run({ tools }) {
      calls.captain++;
      await tools.submit_decision.call({ reason: "Reviewed the delivered band evidence; retain the assigned task." });
      return {};
    } },
  });

  const runtime = Object.assign(C.createRuntime({ strategy }), { turn: 0, defaultCaptains: true });
  return { w, ship, runtime, calls };
}
const review = async (f, time) => { f.w.time = time; return C.review(f.w, S, f.runtime); };
const deliver = (f, entries) => {
  const Fleet = require("../fleet-intelligence.js"), picture = Fleet.ensure(f.ship);
  for (const id of Object.keys(picture.contacts)) Fleet.deleteContact(picture, id);
  for (const contact of entries) Fleet.setContact(picture, contact.id, { ...contact, ownerId: f.ship.id });
};

test("default warhead wakes require nearby delivered evidence and a feasible defensive response", async () => {
  for (const [range, modules, message] of [
    [12000, undefined, "far beyond the defensive range"],
    [3000, { drive: 2, sensor: 1, warhead: 1 }, "no live defensive hardware or delegated flight"],
  ]) {
    const f = fixture({}, modules);
    await review(f, 0);
    deliver(f, [{ id: "w", kind: "track", layer: S.Space.layer(f.ship), x: f.ship.x + range, y: f.ship.y,
      vx: f.ship.vx - 5, vy: f.ship.vy, epoch: 1, bands: bands("warhead", 1) }]);
    await review(f, 2);
    assert.equal(f.calls.captain, 0, message);
  }
});

test("a warhead carrier keeps its default captain until committed to a strike leg or salvo squadron", async () => {
  for (const posture of ["carrier", "strike", "salvo"]) {
    const f = fixture({}, { drive: 2, warhead: 1, shield: 1 });
    if (posture === "strike") {
      f.ship.flight = { mode: "sequence", legs: [{ mode: "coast", duration: 1 }, { mode: "strike", contactId: "w" }] };
      f.ship.flightProgress = { status: "running", index: 1 };
    }
    if (posture === "salvo") S.applyCommands(f.w, "a", { squadrons: [{ op: "upsert",
      members: [{ shipId: f.ship.id, role: "striker" }], playbook: "standoff-salvo" }] }, { assess: false });
    await review(f, 0);
    f.ship.inventory.find(m => m.type === "drive").hp -= 1;
    await review(f, 1);
    assert.equal(f.calls.captain, posture === "carrier" ? 1 : 0, posture);
  }
});

test("a closing warhead-band contact wakes a captain but a receding contact does not", async () => {
  for (const version of [21]) {
    const f = fixture();
    await review(f, 0);
    const before = S.clone(f.ship.flight);
    deliver(f, [{ id: "w", kind: "track", layer: S.Space.layer(f.ship), x: f.ship.x + 3000, y: f.ship.y,
      vx: f.ship.vx - 5, vy: f.ship.vy, epoch: 1, bands: bands("warhead", 1) }]);
    await review(f, 2);
    assert.equal(f.calls.captain, 1);
    assert.ok(f.ship.captain.lastDecision.routing.wakeConditions.some(c => c.id === "warhead-band-closing"));
    assert.deepEqual(f.ship.flight, before, "the wake does not mandate evasion");
    const receding = fixture();
    await review(receding, 0);
    deliver(receding, [{ id: "w", kind: "track", layer: S.Space.layer(receding.ship), x: receding.ship.x + 3000, y: receding.ship.y,
      vx: receding.ship.vx + 5, vy: receding.ship.vy, epoch: 1, bands: bands("warhead", 1) }]);
    await review(receding, 2);
    assert.equal(receding.calls.captain, 0);
  }
});

test("a contact-band prepared response fires once per episode and re-arms when no contact qualifies", async () => {
  const f = fixture();
  C.assign(f.ship, Orders.compile({ orders: "Raise shields if a capture band appears.", responses: [{
    id: "capture-shields", when: "contact-band", contactBand: { band: "capture", minConfidence: .5, maxAgeSeconds: 20 },
    description: "Raise shields.", orders: { systems: { shield: { enabled: true } } } }] }, f.ship));
  assert.throws(() => C.validateProgram({ ...f.ship.captain.program, responses: [{ ...f.ship.captain.program.responses[0], contactBand: undefined }] }),
    /contactBand/);
  assert.throws(() => C.validateProgram({ ...f.ship.captain.program, responses: [{ ...f.ship.captain.program.responses[0], when: "damage" }] }),
    /contactBand/);
  f.ship.systems.shield.enabled = false;
  await review(f, 0);
  assert.equal(f.ship.systems.shield.enabled, false);
  const sighting = epoch => deliver(f, [{ id: "c", kind: "track", layer: S.Space.layer(f.ship), x: f.ship.x + 9000, y: f.ship.y,
    vx: f.ship.vx, vy: f.ship.vy, epoch, bands: bands("capture", epoch) }]);
  sighting(1);
  await review(f, 2);
  assert.equal(f.ship.systems.shield.enabled, true);
  assert.equal(f.ship.captainReview.responses["capture-shields"].bandMet, true);
  f.ship.systems.shield.enabled = false;
  sighting(3);
  await review(f, 4);
  assert.equal(f.ship.systems.shield.enabled, false, "latched within one episode");
  deliver(f, []);
  await review(f, 30);
  assert.ok(!f.ship.captainReview.responses["capture-shields"]?.bandMet, "re-armed once no contact qualifies");
  sighting(31);
  await review(f, 32);
  assert.equal(f.ship.systems.shield.enabled, true, "a new episode fires again");
});
