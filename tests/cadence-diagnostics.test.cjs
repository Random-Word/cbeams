"use strict";
const { replaceDeliveredContacts } = require("./helpers/delivered-contact.cjs");
const test = require("node:test"), assert = require("node:assert/strict");
const S = require("../system-model.js"), C = require("../play-commands.js"), Play = require("../play-state.js");

function deployed(options = {}) {
  const w = S.create(1573, 12, { rulesVersion: 21, ...options });
  for (const side of ["a", "b"]) {
    const plan = S.initialPlan(side, w.entryBearings[side], w.arrival);
    plan.speed = 0; plan.ships = plan.ships.slice(0, 1);
    plan.ships[0].modules = { drive: 2, laser: 1, capture: 1 };
    plan.ships[0].systems.sensor.mode = "off"; plan.ships[0].systems.laser.enabled = false;
    S.deploy(w, side, plan);
  }
  return w;
}
for (const decisionCadence of ["standard", "extended-tactical", "fixed-planning"])
for (const epoch of [0, 123.25])
test(`${decisionCadence}: opponent-only delivered tracks cannot disclose integration mode through private state at ${epoch}s`, async () => {
  const B = require("../system-battle.js"), { brief } = require("../system-ai.cjs");
  const { commandBrief } = require("../system-acp-player.cjs");
  const { snapshot } = require("../replay-frames.cjs");
  const w = deployed({ decisionCadence, rulesVersion: 21 });
  w.time = epoch;
  for (const ship of w.ships) Object.assign(ship, { x: ship.side === "a" ? 100 : 100000, y: 100, vx: 0, vy: 0 });
  w.history = {}; w.moduleHistory = {}; S.remember(w);
  const detected = S.clone(w);
  detected.pendingReports.push({ type: "contact", side: "b", availableAt: epoch,
    data: { id: "opponents-private-track", ownerId: "b-1", sourceId: "b-1", kind: "track",
      x: 100000, y: 100, vx: 0, vy: 0, layer: 2, epoch, receivedAt: epoch, deliveredAt: epoch } });
  S.deliver(detected);
  assert.deepEqual(S.threatPairs(w), []);
  assert.deepEqual(S.threatPairs(detected), [["b-1"]]);
  function compare() {
    const own = S.observe(w, "a"), refined = S.observe(detected, "a");
    assert.deepEqual(refined, own, "Compare the complete wall-clock-free observation, not a field allowlist.");
    assert.deepEqual(brief(refined), brief(own));
    assert.deepEqual(commandBrief(refined), commandBrief(own));
    assert.deepEqual(Play.situation(Play.commander(refined)), Play.situation(Play.commander(own)));
    assert.deepEqual(C.forObservation(refined), C.forObservation(own), "Tool schemas cannot reveal mode through limits or prose.");
    const profile = { metrics: { observeCalls: 0 }, measure: (_, fn) => fn() };
    const before = snapshot(S, w, null, profile), after = snapshot(S, detected, null, profile);
    assert.deepEqual(after.a, before.a, "Live replay's player perspective uses only its own delivered evidence.");
    assert.equal(Object.hasOwn(after.a, "mode"), false);
    assert.equal(Object.hasOwn(refined, "mode"), false);
    assert.ok(refined.own.every(ship => !Object.hasOwn(ship, "inEncounter")));
    assert.ok(!refined.turnReport?.nextDecision || !Object.hasOwn(refined.turnReport.nextDecision, "mode"));
    assert.ok(!JSON.stringify(refined).includes("opponents-private-track"));
    return after;
  }
  try {
    await B.enter(detected, S, [["b-1"]]);
    assert.equal(compare().truth.mode, "tactical", "Post-match truth/operator diagnostics retain mode.");
    assert.ok(S.observe(detected, "b").contacts.some(c => c.id === "opponents-private-track"));
    const seconds = decisionCadence === "fixed-planning" ? 600 : 60;
    await S.advance(w, seconds); await S.advance(detected, seconds);
    compare();
  } finally { B.discard(detected); }
});

for (const [decisionCadence, deliveryAt, expected] of [
  ["standard", 12, 60], ["extended-tactical", 12, 60], ["fixed-planning", 12, 60],
  ["fixed-planning", 416, 420],
])
test(`${decisionCadence}: a new receiver-local encounter at ${deliveryAt}s interrupts at ${expected}s`, async () => {
  const B = require("../system-battle.js"), w = deployed({ decisionCadence, rulesVersion: 21 });
  for (const ship of w.ships) Object.assign(ship, { x: ship.side === "a" ? 0 : 100000, y: 100, vx: 0, vy: 0 });
  w.history = {}; w.moduleHistory = {}; S.remember(w);
  w.pendingReports.push({ type: "contact", side: "b", availableAt: deliveryAt,
    data: { id: "new-own-track", ownerId: "b-1", sourceId: "b-1", kind: "track",
      x: 100500, y: 100, vx: 0, vy: 0, layer: 2, epoch: deliveryAt, deliveredAt: deliveryAt, receivedAt: deliveryAt } });
  try {
    await S.advance(w, decisionCadence === "fixed-planning" ? 600 : 180);
    assert.equal(w.time, expected);
    assert.ok(w.time >= S.RULES.minimumCommanderWindow);
    const own = S.observe(w, "b"), other = S.observe(w, "a");
    const fixed = decisionCadence === "fixed-planning";
    assert.equal(own.rollout.interrupted, true);
    assert.ok(own.rollout.causes.some(c => c.reason === "reachable-contact" && c.at === deliveryAt));
    if (fixed) assert.equal(other.rollout, null);
    else {
      assert.deepEqual(other.rollout.causes.map(c => c.reason), ["other-side-decision"]);
      assert.deepEqual(other.rollout.deferred, []);
    }
    assert.ok(!JSON.stringify(other).includes("new-own-track"));
    assert.equal(own.rollout.deferred.some(c => c.reason === "reachable-contact"), deliveryAt < expected);
    assert.equal(own.events.filter(e => e.type === "reachable-contact").length, 1);
    await S.advance(w, decisionCadence === "fixed-planning" ? 600 : 60);
    const next = S.observe(w, "b").rollout;
    assert.ok(![...next.causes, ...(next.notices || [])].some(c => c.reason === "reachable-contact"),
      "Retained contact/evidence refresh is not a new decision.");
  } finally { B.discard(w); }
});

test("the other side's first track still interrupts after an encounter has already begun", async () => {
  const B = require("../system-battle.js"), w = deployed({ rulesVersion: 21 });
  for (const ship of w.ships) Object.assign(ship, { x: ship.side === "a" ? 0 : 100000, y: 100, vx: 0, vy: 0 });
  const report = (side, time) => ({ type: "contact", side, availableAt: time,
    data: { id: `local-${side}`, ownerId: `${side}-1`, sourceId: `${side}-1`, kind: "track",
      x: side === "a" ? 500 : 100500, y: 100, vx: 0, vy: 0, layer: 2, positionSigma: 1,
      epoch: time, receivedAt: time, deliveredAt: time } });
  w.history = {}; w.moduleHistory = {}; S.remember(w);
  w.pendingReports.push(report("a", 12), report("b", 75));
  try {
    await S.advance(w, 180);
    assert.equal(w.time, 60); assert.equal(w.mode, "tactical");
    await S.advance(w, 180);
    assert.equal(w.time, 120);
    assert.ok(S.observe(w, "b").rollout.causes.some(c => c.reason === "reachable-contact" &&
      c.deliveredAt === 75 && c.at >= 75 && c.at <= 75.5),
    "native delivery at a paused epoch becomes visible by the next half-second exchange");
    assert.deepEqual(S.observe(w, "a").rollout.causes.map(c => c.reason), ["other-side-decision"]);
  } finally { B.discard(w); }
});

test("prepared captain reactions execute inside the commander floor while evidence interrupts wait", async () => {
  const B = require("../system-battle.js"), w = deployed({ decisionCadence: "fixed-planning" }), ship = w.ships[0];
  const review = S.Captains.review;
  S.applyCommands(w, "a", { groups: [{ shipIds: [ship.id], systems: { laser: { enabled: true } }, captain: {
    ...S.Captains.standingOrders(), reviewSeconds: 300, authority: { flightModes: [], systems: ["laser"] },
    responses: [{ id: "hold-fire", when: "damage", minHpLoss: .1, description: "Hold fire on damage.",
      orders: { systems: { laser: { enabled: false } } } }],
  } }] }, { assess: false });
  await B.enter(w, S, [[ship.id]]);
  let incident = false;
  S.Captains.review = async (...args) => {
    if (!incident && w.time >= 12) { incident = true; ship.inventory[0].hp -= 10; }
    return review(...args);
  };
  try {
    await S.advance(w, 600);
    const applied = ship.captain.amendments.find(row => row.orders?.systems?.laser?.enabled === false);
    assert.ok(applied && applied.time >= 12 && applied.time < 60, JSON.stringify(ship.captain.amendments));
    assert.equal(ship.systems.laser.enabled, false);
    assert.ok(w.time >= 60);
    assert.ok(!S.observe(w, "b").turnReport?.notices.some(n => n.actionId === "hold-fire"));
  } finally { S.Captains.review = review; B.discard(w); }
});

test("a real nonterminal blast loss waits for the 60s boundary with an owner-only cause", async () => {
  const w = S.create(71933, 12, { rulesVersion: 21 });
  for (const side of ["a", "b"]) {
    const plan = S.initialPlan(side, w.entryBearings[side], w.arrival);
    plan.speed = 0; plan.ships = plan.ships.slice(0, 2);
    plan.ships[0].modules = side === "a" ? { drive: 1, warhead: 1, deceiver: 1 } :
      { drive: 23, capture: 1, shield: 12, laser: 11, sensor: 6 };
    plan.ships[1].modules = { drive: 1, capture: 1, sensor: 1 };
    for (const s of plan.ships) { s.systems.sensor.mode = "off"; s.systems.laser.enabled = false; }
    S.deploy(w, side, plan);
  }
  w.time = 480;
  const a = w.ships.find(s => s.side === "a"), b = w.ships.find(s => s.side === "b");
  for (const s of w.ships) Object.assign(s, { layer: 0, x: 1000000, y: 1000000 +
    (s.id === a.id || s.id === b.id ? 0 : 10000), vx: 0, vy: 0 });
  Object.assign(a, { x: b.x + 32, y: b.y + 3.6, vx: -10 });
  const track = { id: "delivered-target", ownerId: a.id, kind: "track", layer: 0,
    x: b.x, y: b.y, vx: 0, vy: 0, epoch: 480, measurementEpoch: 480, deliveredAt: 480,
    positionSigma: 1, velocitySigma: 0 };
  replaceDeliveredContacts(w, "a", [track]);
  S.applyCommands(w, "a", { groups: [{ shipIds: [a.id], flight: {
    mode: "strike", contactId: track.id, arm: "immediate", horizon: 60 } }] }, { assess: false });
  w.history = {}; w.moduleHistory = {}; S.remember(w);
  await S.advance(w, 60);
  assert.equal(b.alive, false);
  assert.equal(w.phase, "planning", "A surviving reserve makes this an interrupt, not terminal closeout.");
  assert.equal(w.time, 540);
  const own = S.observe(w, "b"), other = S.observe(w, "a");
  assert.equal(own.commandLimits.interruptPolicy.version, "commander-floor-v2");
  const cause = own.rollout.causes.find(c => c.reason === "own-material-damage" && c.shipId === b.id);
  assert.equal(cause.severeLoss, true); assert.equal(cause.cause, "blast");
  assert.match(cause.message, /blast/); assert.equal(cause.causeBasis, "delivered-own-loss-receipt");
  assert.ok(!JSON.stringify(other.rollout).includes(b.id), "Opposing casualty details stay private.");
  const losses = Play.lossesSinceBoundary(Play.commander(own));
  assert.deepEqual(losses.lossCauses.find(r => r.shipId === b.id).causes, ["blast"]);
});

for (const cadence of ["standard", "extended-tactical", "fixed-planning"]) {
  for (const [side, at, expected, kind = "laser"] of [["b", 12, 60], ["a", 20, 60],
    ["a", 75, cadence === "fixed-planning" ? 120 : 75], ["b", 12, 60, "drive"]]) {
    test(`${cadence}: ${side}'s ${kind} loss at ${at}s respects severity, batching and the floor`, async () => {
      const w = deployed({ decisionCadence: cadence }), review = S.Captains.review, ship = w.ships.find(s => s.side === side);
      await require("../system-battle.js").enter(w, S, [[ship.id]]);
      let happened = false;
      S.Captains.review = async (...args) => {
        const result = await review(...args);
        if (!happened && w.time >= at) {
          happened = true; ship.inventory.find(m => m.type === kind).hp = 0;
        }
        return result;
      };
      try { await S.advance(w, cadence === "fixed-planning" ? 600 : 180); }
      finally { S.Captains.review = review; }
      assert.equal(w.time, expected);
      const own = S.observe(w, side), other = S.observe(w, side === "a" ? "b" : "a");
      assert.equal(own.rollout.causes[0].at, at, "The original incident epoch survives deferral.");
      if (cadence === "fixed-planning") assert.equal(other.rollout, null);
      else {
        assert.deepEqual(other.rollout.causes.map(c => c.reason), ["other-side-decision"]);
        assert.deepEqual(other.rollout.deferred, []);
      }
      assert.ok(!JSON.stringify(other.rollout).includes(ship.id));
      if (at < expected) {
        assert.equal(own.rollout.deferred[0].at, at);
        assert.equal(own.rollout.deferred[0].deliveredAt, expected);
        assert.equal(own.rollout.deferred[0].deferredBy, at < 60 ? "minimum-commander-window" : "sixty-second-tick");
        assert.equal(Play.situation(Play.commander(own)).notices.rollout.deferred[0].at, at);
      } else assert.deepEqual(own.rollout.deferred, []);
    });
  }
}
for (const decisionCadence of ["standard", "fixed-planning"])
test(`${decisionCadence}: a terminal victory at 30s ends the commander window immediately`, async () => {
  const w = deployed({ decisionCadence }), review = S.Captains.review;
  S.Captains.review = async (...args) => {
    await review(...args);
    if (w.time === 30) S.concede(w, "b", { phase: "planning", turn: w.turn });
  };
  try { await S.advance(w, decisionCadence === "fixed-planning" ? 600 : 180); }
  finally { S.Captains.review = review; }
  assert.equal(w.time, 30);
  for (const side of ["a", "b"]) {
    const observation = S.observe(w, side);
    assert.equal(observation.outcome.winner, "a");
    assert.equal(observation.outcome.reason, "concession");
    assert.ok(observation.rollout.causes.some(c => c.reason === "match-complete"));
  }
});
test("every cadence rejects a 30s commander request with the floor and recovery", () => {
  const w = deployed();
  for (const cadence of ["standard", "extended-tactical", "fixed-planning"]) for (const mode of ["strategic", "tactical"]) {
    w.decisionCadence = cadence; w.mode = mode;
    assert.equal(S.observe(w, "a").commandLimits.minDuration, S.RULES.minimumCommanderWindow);
    assert.throws(() => S.validateCommands(w, "a", { duration: 30 }), error =>
      error.issues[0].code === "ROLLOUT_DURATION" && /floor is 60/.test(error.issues[0].message) &&
      /Choose a duration within 60-/.test(error.issues[0].recovery));
  }
});

for (const rulesVersion of [21]) for (const tactical of [false, true])
test(`rules${rulesVersion} ${tactical ? "tactical" : "strategic"}: severe-loss cascade coalesces at 60s while captains react in-turn`, async () => {
  const w = deployed({ rulesVersion, decisionCadence: "fixed-planning" }), ship = w.ships[0];
  S.Topology.split(w, ship, [ship.inventory.find(m => m.type === "drive").id,
    ship.inventory.find(m => m.type === "capture").id], "a-reserve");
  S.Captains.assign(ship, { ...S.Captains.standingOrders(), reviewSeconds: 300,
    watch: { verbs: [], points: [], decisionSeconds: 300, escalations: [] } });
  S.applyCommands(w, "a", { groups: [{ shipIds: [ship.id], flight: { mode: "sequence",
    legs: Array.from({ length: 6 }, () => ({ mode: "coast", duration: 10 })) } }] }, { assess: false });
  const initial = new Map(ship.inventory.map(m => [m.id, m.hp]));
  const incidents = [10, 20, 30, 40, 50], reactions = [], review = S.Captains.review;
  if (tactical) await require("../system-battle.js").enter(w, S, [[ship.id]]);
  let next = 0;
  S.Captains.review = async (...args) => {
    if (next < incidents.length && w.time >= incidents[next]) {
      next++;
      for (const m of ship.inventory) m.hp = next === 5 ? 0 : initial.get(m.id) * (.99 - next * .2);
      if (next === 5) ship.alive = false;
      w.topologyRevision++;
      S.record(w, "combat-damage", { side: ship.side, shipId: ship.id, at: w.time });
    }
    return review(...args);
  };
  try {
    await S.advance(w, 600, { strategy: { id: "cascade-reactions", version: "1",
      async decide(packet) {
        if (packet.own.id === ship.id && packet.urgent) reactions.push(packet.time);
        return { kind: "continue" };
      } } });
  } finally { S.Captains.review = review; }
  assert.equal(next, 5);
  assert.equal(w.phase, "planning", "The reserve prevents a terminal loss.");
  assert.equal(w.time, 60);
  assert.equal(w.turn, 1, "The cascade opens one commander decision.");
  const own = S.observe(w, "a"), opponent = S.observe(w, "b");
  const notices = own.rollout.notices.filter(c => c.reason === "own-material-damage");
  assert.deepEqual(notices.map(c => c.at), incidents);
  assert.ok(notices.every(c => c.severeLoss));
  assert.equal(own.rollout.causes[0].severity, "hull-lost", "The stop summarizes the final worsening tier.");
  assert.equal(own.rollout.causes[0].at, 50);
  assert.deepEqual(own.rollout.deferred.filter(c => c.reason === "own-material-damage")
    .map(c => [c.at, c.deliveredAt]), incidents.map(at => [at, 60]));
  assert.deepEqual(own.turnReport.hardwareLoss.map(m => [m.moduleId, m.after]),
    [...initial.keys()].map(id => [id, 0]), "All lost hardware remains in the own loss ledger.");
  assert.ok(reactions.some(at => at >= 10 && at < 60), `Captain reactions: ${JSON.stringify(reactions)}`);
  assert.equal(opponent.rollout, null);
  assert.ok(!JSON.stringify(opponent.rollout).includes(ship.id));
});

test("simultaneous body fixes and pickups retain distinct identities and original epochs through the floor", () => {
  const w = deployed(), ship = w.ships[0], pending = [];
  const notices = [
    ...["planet-1", "planet-2"].map(bodyId => ({ side: "a", reason: "relic-fix", bodyId, at: 10 })),
    ...["cargo-slot-1", "cargo-slot-2"].map(moduleId => ({ side: "a", shipId: ship.id,
      reason: "relic-acquired", moduleId, at: 10 })),
  ];
  w.time = 10;
  assert.deepEqual(S.batchOwnInterrupts(w, notices, 0, 600, pending), []);
  w.time = 50;
  assert.deepEqual(S.batchOwnInterrupts(w, notices, 0, 600, pending), []);
  w.time = 60;
  assert.deepEqual(S.batchOwnInterrupts(w, [], 0, 600, pending), notices);
});

test("unchanged delivered evidence gives identical encounter eligibility despite unseen motion and hardware", () => {
  const w = deployed(), [a, b] = w.ships;
  Object.assign(a, { x: 0, y: 0, vx: 0, vy: 0 });
  Object.assign(b, { x: 1000, y: 0, vx: 0, vy: 0 });
  replaceDeliveredContacts(w, "a", [{ id: "far-delivered", ownerId: a.id, kind: "track", layer: 2,
    x: 500000, y: 0, vx: 0, vy: 0, epoch: 0, deliveredAt: 0, receivedAt: 0,
    positionSigma: 1, velocitySigma: 1 }]);
  const observation = S.observe(w, "a"), near = S.threatPairs(w);
  assert.ok(S.threatPairs(w, false).length, "The original hidden-world counterexample is physically close.");
  Object.assign(b, { x: 100000, vx: 600 });
  b.inventory.forEach(m => { m.hp = 0; });
  assert.deepEqual(S.observe(w, "a"), observation);
  assert.deepEqual(S.threatPairs(w), near);
  assert.deepEqual(near, [], "An unrelated far track cannot authorize a close encounter.");
  w.intel.a.contacts[0].x = 1000;
  replaceDeliveredContacts(w, "a", w.intel.a.contacts);
  assert.deepEqual(S.threatPairs(w), [[a.id]], "Delivered geometry, not an actual opponent identity, seeds entry.");
});

test("encounter evidence includes delivered relays, propagates age and uncertainty, and rejects bare bearings", () => {
  const w = deployed(), a = w.ships[0];
  Object.assign(a, { x: 0, y: 0, vx: 0, vy: 0 });
  w.time = 10;
  const c = { id: "relay", ownerId: a.id, kind: "track", layer: 2, x: 40000, y: 0, vx: -3000, vy: 0,
    epoch: 0, deliveredAt: 10, positionSigma: 1, velocitySigma: 1 };
  const pairs = () => {
    replaceDeliveredContacts(w, "a", [c]);
    return S.threatPairs(w);
  };
  assert.deepEqual(pairs(), [[a.id]]);
  c.vx = 0;
  assert.deepEqual(pairs(), []);
  c.positionSigma = 10000;
  assert.deepEqual(pairs(), [[a.id]]);
  c.epoch = -181;
  assert.deepEqual(pairs(), [], "A fresh relay does not freshen an old observation.");
  Object.assign(c, { epoch: 10, x: 100, kind: "bearing" });
  assert.deepEqual(S.threatPairs(w), [], "A bearing supplies no ranged encounter geometry.");
});

test("already planned encounter geometry cannot manufacture a new decision when unseen hulls move", async () => {
  const w = deployed(), [a, b] = w.ships;
  Object.assign(a, { x: 0, y: 0, vx: 0, vy: 0 });
  Object.assign(b, { x: 1000, y: 0, vx: 0, vy: 0 });
  replaceDeliveredContacts(w, "a", [{ id: "received-track", ownerId: a.id, kind: "track", layer: 2,
    x: 1000, y: 0, vx: 0, vy: 0, epoch: 0, deliveredAt: 0, receivedAt: 0,
    positionSigma: 1, velocitySigma: 1 }]);
  const far = JSON.parse(JSON.stringify(w));
  far.ships[1].x = 100000;
  assert.deepEqual(S.observe(w, "a"), S.observe(far, "a"));
  for (const world of [w, far]) {
    world.history = {}; world.moduleHistory = {}; S.remember(world);
    await S.advance(world, 60);
  }
  assert.deepEqual(S.observe(w, "a").rollout, S.observe(far, "a").rollout);
  assert.equal(w.lastAdvance.actualDuration, 60);
  assert.equal(w.lastAdvance.causes[0].reason, "agreed-window");
  for (const world of [w, far]) {
    await S.advance(world, 60);
  }
  assert.equal(w.mode, "strategic", "Expired delivered evidence, not real enemy proximity, permits quiet resumption.");
  assert.equal(far.mode, w.mode);
  assert.deepEqual(S.observe(w, "a").rollout, S.observe(far, "a").rollout);
});

test("public-site surveys coalesce but first operation evidence remains relevant, not its parent association", () => {
  const w = deployed(), intel = w.intel.a, bodyId = "planet-4-moon-1";
  w.publicStartingSites = [{ bodyId, initialEpoch: 0, knowledge: "public-starting-site" }];
  const before = S.decisionState(w);
  intel.candidates = [{ bodyId, status: "ambiguous", confidence: .3 }];
  assert.deepEqual(S.decisionPoints(w, before), []);
  intel.anchored = { fixes: [{ kind: "body", bodyId, epoch: 15 }] };
  intel.fix = { kind: "body", bodyId, epoch: 15 };
  assert.deepEqual(S.decisionPoints(w, before), []);
  intel.operations = [{ bodyId, evidenceId: "operation-bearing", observerId: "a-1", bearing: .1, receivedAt: 15 }];
  const first = S.decisionPoints(w, before);
  assert.deepEqual(first.map(c => [c.side, c.reason, c.bodyId]), [["a", "extraction-observed", bodyId]]);
  const known = S.decisionState(w);
  intel.operations.push({ ...intel.operations[0], bodyId: w.bodies.find(b => b.id === bodyId).parentId,
    evidenceId: "later-parent-association", receivedAt: 30 });
  assert.deepEqual(S.decisionPoints(w, known), []);
  assert.equal(S.observe(w, "a").relic.operations.length, 2, "Coalescing never removes delivered hypotheses.");
  intel.operations.push({ bodyId: "planet-1", evidenceId: "independent-bearing", receivedAt: 30 });
  assert.ok(S.decisionPoints(w, known).some(c => c.reason === "extraction-observed" && c.bodyId === "planet-1"));
  const hidden = w.bodies.find(b => !w.publicStartingSites.some(site => site.bodyId === b.id)).id;
  intel.anchored.fixes.push({ kind: "body", bodyId: hidden, epoch: 30 });
  assert.ok(S.decisionPoints(w, known).some(c => c.reason === "relic-fix" && c.bodyId === hidden));
});

test("a just-sealed capture approach does not interrupt on its initial pause, but a later lost orbit does", () => {
  const w = deployed(), ship = w.ships[0], bodyId = w.relics[0].bodyId;
  w.publicStartingSites = [{ bodyId, initialEpoch: 0, knowledge: "public-starting-site" }];
  const body = w.bodies.find(b => b.id === bodyId), pose = S.bodyPose(w.bodies, bodyId, 0);
  Object.assign(ship, { layer: 0, x: pose.x + body.radius + 1000, y: pose.y, vx: pose.vx, vy: pose.vy });
  S.applyCommands(w, "a", { groups: [{ shipIds: [ship.id], flight: { mode: "capture", bodyId } }] }, { assess: false });
  const before = S.decisionState(w);
  w.time = .5; S.capture(w, .5);
  assert.equal(ship.extraction.status, "paused");
  assert.equal(ship.extraction.reason, "outside-operating-conditions");
  assert.deepEqual(S.decisionPoints(w, before), []);
  w.time = 1;
  const p = S.bodyPose(w.bodies, bodyId, w.time), radius = body.radius + 80;
  Object.assign(ship, { x: p.x + radius, y: p.y, vx: p.vx, vy: p.vy + Math.sqrt(body.mu / radius) });
  S.capture(w, .5);
  assert.equal(ship.extraction.status, "working");
  const working = S.decisionState(w);
  w.time = 1.5; ship.x += 1000; S.capture(w, .5);
  const causes = S.decisionPoints(w, working);
  assert.deepEqual(causes.map(c => [c.reason, c.shipId, c.status]), [["extraction-state-changed", ship.id, "paused"]]);
});

test("regrouping retires an empty hull without reporting destruction, but real hull loss still interrupts", () => {
  const w = deployed(), parent = w.ships[0];
  const child = S.Topology.split(w, parent, [parent.inventory[0].id], "a-detached");
  let before = S.decisionState(w);
  assert.deepEqual(S.decisionPoints(w, before), []);
  before = S.decisionState(w);
  S.Topology.merge(w, child, parent);
  assert.equal(child.alive, false);
  assert.equal(child.inventory.length, 0);
  assert.deepEqual(S.decisionPoints(w, before), []);
  before = S.decisionState(w);
  parent.inventory.forEach(module => { module.hp = 0; });
  parent.alive = false;
  const killed = S.decisionPoints(w, before);
  assert.deepEqual(killed.map(c => [c.shipId, c.reason]), [[parent.id, "own-physical-change"], [parent.id, "own-material-damage"]]);
  assert.equal(killed[1].severeLoss, true);
});

test("first own damage and first loss interrupt once per episode and re-arm only after quiet", () => {
  let w = deployed(), ship = w.ships[0], before = S.decisionState(w);
  const incident = (at, damage) => {
    w.time = at; damage();
    const causes = S.decisionPoints(w, before);
    S.finishAdvance(w, { time: at - .5, mode: w.mode }, 30, causes);
    before = S.decisionState(w);
    return causes;
  };
  assert.deepEqual(incident(.5, () => { ship.inventory[0].hp -= .1; }).map(c =>
    [c.side, c.reason, c.shipId, c.eventType]), [["a", "own-physical-change", ship.id, "combat-damage"]]);
  assert.deepEqual(S.observe(w, "b").rollout.causes.map(c => c.reason), ["other-side-decision"]);
  for (const at of [10, 30, 59, 80]) assert.deepEqual(incident(at, () => { ship.inventory[0].hp -= .1; }), []);
  assert.equal(incident(81, () => { ship.inventory[0].hp = 0; }).length, 1, "First loss is material even during ongoing damage.");
  const critical = incident(82, () => { ship.inventory[1].hp = 0; });
  assert.equal(critical.length, 1);
  assert.equal(critical[0].severeLoss, true);
  assert.deepEqual(critical[0].criticalCapabilitiesLost, ["drive"]);
  w = JSON.parse(JSON.stringify(w)); ship = w.ships[0];
  assert.deepEqual(incident(100, () => { ship.inventory[2].hp -= .1; }), [], "Episode state survives a world round trip.");
  assert.equal(incident(160, () => { ship.inventory[2].hp -= .1; }).length, 1);
  before = S.decisionState(w); w.time = 161; ship.inventory[2].hp -= .1;
  assert.deepEqual(S.decisionPoints(w, before), []);
  ship.inventory[3].hp = 0;
  const captureLoss = S.decisionPoints(w, before);
  assert.equal(captureLoss.filter(c => c.reason === "own-physical-change").length, 1);
  assert.ok(captureLoss.some(c => c.severeLoss && c.criticalCapabilitiesLost.includes("capture")));
  ship.alive = false;
  assert.ok(S.decisionPoints(w, before).every(c => c.reason !== "own-physical-change"),
    "At most one own-physical-change cause per side at this boundary; severe escalation remains independent.");
});

test("fixed planning coalesces minor own physical notices without a mid-window wake", async () => {
  const w = deployed({ decisionCadence: "fixed-planning" }), ship = w.ships[0], review = S.Captains.review, incidents = [30, 90];
  try {
    S.Captains.review = async (...args) => {
      const result = await review(...args);
      if (incidents.length && w.time >= incidents[0]) {
        incidents.shift(); ship.inventory[0].hp -= .1;
      }
      return result;
    };
    await S.advance(w, 600);
  } finally { S.Captains.review = review; }
  assert.equal(incidents.length, 0);
  assert.equal(w.time, 600, "Own damage does not create fixed-planning micro-turns.");
  assert.equal(S.observe(w, "a").rollout.notices.filter(c => c.reason === "own-physical-change").length, 1);
});

test("fixed planning stops early once per worsening material own-damage tier, privately and coalesced", async () => {
  const w = deployed({ decisionCadence: "fixed-planning" }), ship = w.ships[0], review = S.Captains.review;
  const drive = ship.inventory.find(m => m.type === "drive"), capture = ship.inventory.find(m => m.type === "capture");
  const laser = ship.inventory.find(m => m.type === "laser");
  let incidents = [], detectedAt;
  S.Captains.review = async (...args) => {
    const result = await review(...args);
    while (incidents.length && w.time >= incidents[0].at) incidents.shift().apply();
    return result;
  };
  try {
    // A burst: one destroyed module, then more damage inside the coalescing span.
    incidents = [{ at: 303, apply: () => { drive.hp = 0; detectedAt = w.time; } }, { at: 307, apply: () => { laser.hp /= 2; } }];
    await S.advance(w, 600);
    assert.equal(w.time, 360);
    const own = S.observe(w, "a").rollout, other = S.observe(w, "b").rollout;
    assert.equal(own.interrupted, true);
    assert.equal(own.causes.find(c => c.reason === "own-material-damage" && c.shipId === ship.id).severity, "hardware-lost");
    assert.ok(detectedAt >= 303 && detectedAt < w.time);
    assert.ok(own.notices.some(c => c.reason === "own-material-damage" && c.at === detectedAt));
    assert.equal(other, null, "The opponent does not receive a rollout.");
    assert.ok(!JSON.stringify(other).includes("material"));
    // Further damage in the same episode below the next 20% tier does not create a micro-turn.
    const resumed = w.time;
    incidents = [{ at: resumed + 20, apply: () => { laser.hp -= 1; } }];
    await S.advance(w, 600);
    assert.equal(w.time, 600, "Equal severity in the same episode waits for the grid.");
    // A new damage episode after quiet re-arms.
    incidents = [{ at: w.time + 100, apply: () => { laser.hp = 0; } }];
    const third = w.time;
    await S.advance(w, 600);
    assert.equal(w.time, third + 120, "A new episode's first hardware loss wakes the commander on the next tick.");
    assert.equal(S.observe(w, "a").rollout.causes[0].reason, "own-material-damage");
    // Worsening into the next 20% hardware-HP tier of that episode stops again.
    const fourth = w.time;
    incidents = [{ at: fourth + 5, apply: () => { capture.hp -= 30; } }];
    await S.advance(w, 600);
    assert.equal(w.time, fourth + 60, "Worsening severe loss waits for this window's floor.");
    assert.equal(S.observe(w, "a").rollout.causes[0].severeLoss, true);
    assert.ok(S.observe(w, "a").rollout.causes[0].hpLostFraction >= .4);
  } finally { S.Captains.review = review; }
});
test("G18 severe own losses upgrade a minor destruction before the floor, privately and without repeated alerts", async () => {
  for (const [decisionCadence, failure] of [["standard", "all-drives"], ["fixed-planning", "all-capture"], ["fixed-planning", "hp-tier"]]) {
    const w = deployed({ decisionCadence }), ship = w.ships[0], review = S.Captains.review;
    const drives = ship.inventory.filter(m => m.type === "drive"), capture = ship.inventory.find(m => m.type === "capture"),
      laser = ship.inventory.find(m => m.type === "laser");
    laser.hp = 1;
    if (failure === "all-drives") for (const m of drives) m.hp = 1;
    if (failure === "all-capture") capture.hp = 1;
    await require("../system-battle.js").enter(w, S, [[ship.id]]);
    let firstAt = null, severeAt = null;
    S.Captains.review = async (...args) => {
      const result = await review(...args);
      const ownShip = w.ships.find(s => s.id === ship.id), hardware = id => ownShip.inventory.find(m => m.id === id);
      if (firstAt === null && w.time >= 5) {
        hardware(laser.id).hp = 0; firstAt = w.time; w.topologyRevision++;
      }
      else if (firstAt !== null && severeAt === null && w.time >= firstAt + 5) {
        severeAt = w.time;
        if (failure === "all-drives") for (const m of drives) hardware(m.id).hp = 0;
        else if (failure === "all-capture") hardware(capture.id).hp = 0;
        else hardware(capture.id).hp -= 30;
        w.topologyRevision++;
      }
      return result;
    };
    const duration = decisionCadence === "fixed-planning" ? 600 : 180;
    try { await S.advance(w, duration); } finally { S.Captains.review = review; }
    assert.equal(w.time, 60, `${failure}: stopped at the hard floor`);
    const own = S.observe(w, "a").rollout, opponent = S.observe(w, "b").rollout;
    const cause = own.causes.find(c => c.reason === "own-material-damage");
    assert.equal(cause.severeLoss, true);
    assert.equal(cause.at, severeAt);
    if (failure !== "hp-tier") assert.ok(cause.criticalCapabilitiesLost.includes(failure === "all-drives" ? "drive" : "capture"));
    assert.ok(own.deferred.some(c => c.severeLoss && c.at === severeAt && c.deliveredAt === 60));
    if (decisionCadence === "fixed-planning") assert.equal(opponent, null);
    else {
      assert.deepEqual(opponent.causes.map(c => c.reason), ["other-side-decision"]);
      assert.deepEqual(opponent.deferred, []);
    }
    assert.ok(!JSON.stringify(opponent).includes("criticalCapabilities"));
    const resume = w.time;
    await S.advance(w, duration);
    assert.equal(w.time, decisionCadence === "fixed-planning" ? 600 : resume + duration,
      "The same loss cannot repeatedly create short turns.");
  }
});
test("a capture hull's own drive burnout stops fixed planning without revealing its cause to the opponent", async () => {
  const w = deployed({ decisionCadence: "fixed-planning" }), ship = w.ships[0], review = S.Captains.review;
  const drive = ship.inventory.find(m => m.type === "drive");
  let burnt = false, burntAt;
  S.Captains.review = async (...args) => {
    const result = await review(...args);
    if (!burnt && w.time >= 50) {
      burnt = true; burntAt = w.time; drive.hp = 0; drive.burnedOutAt = w.time;
      S.record(w, "drive-burnout", { side: ship.side, shipId: ship.id, moduleId: drive.id, at: w.time });
    }
    return result;
  };
  try { await S.advance(w, 600); }
  finally { S.Captains.review = review; }
  assert.equal(w.time, Math.max(60, Math.ceil(burntAt / 60) * 60));
  assert.equal(S.observe(w, "a").turnReport.rollout.causes[0].reason, "drive-burnout");
  assert.equal(S.observe(w, "b").turnReport, null);
  await S.advance(w, 600);
  assert.equal(w.time, 600, "A previously reported burnout cannot repeatedly interrupt.");
});
test("losing capture hardware still interrupts after an earlier same-tier material loss", async () => {
  const w = deployed({ decisionCadence: "fixed-planning" }), ship = w.ships[0], review = S.Captains.review;
  const laser = ship.inventory.find(m => m.type === "laser"), capture = ship.inventory.find(m => m.type === "capture");
  ship.inventory.push({ ...capture, id: "spare-capture" });
  laser.hp = capture.hp = 1;
  S.Topology.derive(ship);
  let incident = () => { laser.hp = 0; };
  S.Captains.review = async (...args) => {
    const result = await review(...args);
    if (incident && w.time >= at) { const apply = incident; incident = null; apply(); }
    return result;
  };
  let at = 50;
  try {
    await S.advance(w, 600);
    assert.equal(S.observe(w, "a").rollout.causes[0].reason, "own-material-damage");
    at = w.time + 5; incident = () => { capture.hp = 0; };
    const start = w.time;
    await S.advance(w, 600);
    assert.ok(w.time < start + 65);
    const own = S.observe(w, "a").turnReport.rollout.causes;
    assert.ok(own.some(c => c.reason === "own-capture-hardware-lost" && c.moduleIds.includes(capture.id)));
    assert.equal(S.observe(w, "b").turnReport, null);
  } finally { S.Captains.review = review; }
});

test("ordinary cadence diagnostics use only applicable fields and limits", () => {
  for (const cadence of ["standard", "extended-tactical"]) for (const mode of ["strategic", "tactical"]) {
    const w = S.create(1573, 12, { rulesVersion: 21, decisionCadence: cadence });
    w.phase = "planning"; w.mode = mode;
    const observation = S.observe(w, "a"), schemas = C.forObservation(observation);
    assert.equal(observation.flybyWindows, undefined);
    assert.equal(schemas.command.properties.continueWindows, undefined);
    assert.equal(schemas.edit.properties.rollout.properties.continueWindows, undefined);
    assert.throws(() => S.validateCommands(w, "a", { continueWindows: 1 }), error =>
      error.issues[0].code === "CONTINUATION_WINDOWS" && error.issues[0].cadence === cadence &&
      /does not apply/.test(error.issues[0].message) && /Omit continueWindows/.test(error.issues[0].recovery));
    const max = cadence === "standard" ? 3600 : 180;
    assert.equal(schemas.command.properties.duration.maximum, max);
    assert.throws(() => S.validateCommands(w, "a", { duration: max + 1 }), error =>
      error.issues[0].max === max && !error.issues[0].message.includes(mode));
  }
  const w = S.create(1573, 12, { rulesVersion: 21, decisionCadence: "fixed-planning" });
  w.phase = "planning";
  const observation = S.observe(w, "a"), schemas = C.forObservation(observation);
  assert.ok(schemas.command.properties.continueWindows);
  assert.deepEqual(schemas.command.properties.duration.enum, [600]);
  assert.throws(() => S.validateCommands(w, "a", { duration: 60 }), error => error.issues[0].code === "FLYBY_WINDOW_REQUIRED");
  assert.equal(S.validateCommands(w, "a", { duration: 600, continueWindows: 2 }).duration, 600);
  assert.deepEqual(C.forObservation({ ...observation, flybyWindows: [{ contactId: "delivered" }] })
    .command.properties.duration.enum, [600], "The authoritative current legal set, not a separately supplied eligibility hint, governs schemas.");
});

test("ordinary fixed duration choices track current private flyby eligibility", () => {
    const w = deployed({ decisionCadence: "fixed-planning" }), ship = w.ships.find(s => s.side === "a");
    Object.assign(ship, { layer: 2, x: 0, y: 0, vx: 0, vy: 0 });
    replaceDeliveredContacts(w, "a", [...w.intel.a.contacts, { id: "own-delivered-pass", ownerId: ship.id, kind: "track", layer: 2,
      x: 4000, y: 0, vx: -50, vy: 0, epoch: 0, measurementEpoch: 0, deliveredAt: 0,
      observations: 4, positionSigma: 1, velocitySigma: .1 }]);
    const choices = side => {
      const observation = S.observe(w, side), view = Play.commander(observation), limits = observation.commandLimits;
      assert.deepEqual(Play.situation(view).limits.durations, limits.durations);
      assert.deepEqual(Play.decisionSituation(view).commandLimits.durations, limits.durations);
      for (const schema of [C.forObservation(observation).command.properties.duration,
        C.forObservation(observation).edit.properties.rollout.properties.duration])
        assert.deepEqual(schema.enum, limits.durations);
      assert.equal(limits.minDuration, S.RULES.minimumCommanderWindow);
      return observation;
    };
    const eligible = choices("a");
    assert.deepEqual(eligible.commandLimits.durations, [S.RULES.minimumCommanderWindow, S.RULES.fixedPlanningWindow]);
    assert.equal(S.validateCommands(w, "a", { duration: S.RULES.minimumCommanderWindow }).duration, S.RULES.minimumCommanderWindow);
    assert.deepEqual(choices("b").commandLimits.durations, [S.RULES.fixedPlanningWindow], "The opponent cannot borrow private eligibility.");
    w.time = eligible.flybyWindows[0].exit + 1;
    const lapsed = choices("a");
    assert.deepEqual(lapsed.flybyWindows, []);
    assert.deepEqual(lapsed.commandLimits.durations, [S.RULES.fixedPlanningWindow]);
    assert.equal(lapsed.commandLimits.fastAvailable, false);
    assert.throws(() => S.validateCommands(w, "a", { duration: S.RULES.minimumCommanderWindow }), error => {
      const issue = error.issues[0];
      assert.equal(issue.code, "FLYBY_WINDOW_REQUIRED");
      assert.deepEqual(issue.legalDurations, lapsed.commandLimits.durations);
      assert.match(issue.message, /60 seconds is not currently available.*No current delivered.*passes that have ended.*Choose 600/);
      assert.match(issue.recovery, /duration:600.*current observation.flybyWindows.*revalidate/);
      return true;
    });
  });

test("reachable contact interrupts identify only the recipient's delivered evidence and public planning limits", async () => {
  const w = S.create(1573, 12, { rulesVersion: 21 });
  for (const side of ["a", "b"]) {
    const plan = S.initialPlan(side, w.entryBearings[side], w.arrival);
    plan.speed = 0; plan.ships = plan.ships.slice(0, 1);
    plan.ships[0].modules = { drive: 2, laser: 1, capture: 1 };
    plan.ships[0].systems.sensor.mode = "off"; plan.ships[0].systems.laser.enabled = false;
    S.deploy(w, side, plan);
  }
  for (const s of w.ships) Object.assign(s, { x: s.side === "a" ? 0 : 500, y: 0, vx: 1, vy: 0 });
  w.pendingReports.push({ type: "contact", side: "a", availableAt: 2,
    data: { id: "private-received-contact", kind: "track", ownerId: "a-1", sourceId: "a-1", sourceKey: "b-1",
      layer: 2, x: 500, y: 0, vx: 1, vy: 0, epoch: 0, deliveredAt: 2, receivedAt: 0 } });
  w.history = {}; w.moduleHistory = {}; S.remember(w);
  S.applyCommands(w, "a", { duration: 600, groups: [] });
  S.applyCommands(w, "b", { duration: 300, groups: [] });
  await S.advance(w, 300);
  const a = S.observe(w, "a"), b = S.observe(w, "b");
  const cause = a.rollout.causes.find(c => c.reason === "reachable-contact");
  assert.ok(cause);
  assert.equal(cause.contactId, "private-received-contact");
  assert.equal(cause.shipId, "a-1");
  assert.equal(cause.sourceKey, undefined);
  assert.equal(a.rollout.requestedDuration, 600);
  assert.equal(a.rollout.agreedDuration, 300);
  assert.equal(a.rollout.shortenedByAgreement, true);
  assert.equal(a.rollout.requests, undefined);
  assert.equal(b.rollout.requestedDuration, 300);
  assert.equal(a.rollout.actualDuration, w.time);
  assert.ok(a.rollout.actualDuration < a.rollout.agreedDuration);
  assert.deepEqual(a.turnReport.rollout, a.rollout);
  assert.equal(Object.hasOwn(a.turnReport.nextDecision, "mode"), false);
  assert.equal(a.turnReport.nextDecision.limits.maxDuration, 3600);
  assert.deepEqual(b.rollout.causes.map(c => c.reason), ["other-side-decision"]);
  assert.ok(!JSON.stringify(b.turnReport).includes(cause.contactId));
  const compact = Play.situation(Play.commander({ matchId: "test", ...a }));
  assert.equal(Object.hasOwn(compact, "mode"), false);
  assert.deepEqual(compact.notices.rollout.causes.map(({ message, ...cause }) => cause),
    a.rollout.causes.map(({ message, ...cause }) => cause));
  assert.match(compact.notices.rollout.causes[0].message, /reachable encounter envelope.*not confirmation of current weapon range/);
  const many = { ...a, rollout: { ...a.rollout, causes: Array.from({ length: 20 }, () => cause) } };
  const bounded = Play.situation(Play.commander({ matchId: "test", ...many }));
  assert.equal(bounded.notices.rollout.causes.length, 8);
  assert.equal(bounded.notices.rollout.omittedCauses, 12);
  assert.equal(many.rollout.causes.length, 20, "The compact view never trims source evidence.");
});

test("ordinary extractor interrupts name own ship, body and condition", () => {
  const w = S.create(1573, 12, { rulesVersion: 21 });
  w.ships.push({ id: "a-own", side: "a", inventory: [], extraction: { bodyId: "public-body", status: "working" } });
  const before = S.decisionState(w);
  w.time = 18;
  Object.assign(w.ships[0].extraction, { status: "paused", reason: "outside-capture-limits" });
  const causes = S.decisionPoints(w, before);
  assert.deepEqual(causes.map(c => [c.side, c.reason, c.shipId, c.bodyId, c.status, c.at]),
    [["a", "extraction-state-changed", "a-own", "public-body", "paused", 18]]);
  S.finishAdvance(w, { time: 0, mode: "strategic" }, 30, causes);
  assert.deepEqual(S.observe(w, "b").rollout.causes.map(c => c.reason), ["other-side-decision"]);
});

test("fractional tactical epochs do not falsely report a shorter agreed window", () => {
  const w = S.create(1573, 12, { rulesVersion: 21 });
  const start = 484.9663050808154;
  w.time = start + 60;
  S.finishAdvance(w, { time: start, mode: "tactical", requests: { a: 60, b: 60 } },
    w.time - start, []);
  const a = S.observe(w, "a");
  assert.ok(a.rollout.agreedDuration < 60, "The fixture reproduces subtraction roundoff.");
  assert.equal(a.rollout.shortenedByAgreement, false);
  w.lastAdvance.requests.b = 61;
  assert.equal(S.observe(w, "b").rollout.shortenedByAgreement, true);
});
test("fixed planning advises once when a mobile hull's shield reserve depletes under sustained fire", async () => {
  const run = async ({ drives = true } = {}) => {
    const w = S.create(1573, 12, { rulesVersion: 21, decisionCadence: "fixed-planning" });
    for (const side of ["a", "b"]) {
      const plan = S.initialPlan(side, w.entryBearings[side], w.arrival);
      // A second mobile hull keeps an immobile shield hull from ending the match.
      plan.speed = 0; plan.ships = plan.ships.slice(0, 2);
      for (const ship of plan.ships) {
        ship.modules = { drive: 2, laser: 1, shield: 2, capture: 1 };
        ship.systems.sensor.mode = "off"; ship.systems.laser.enabled = false;
      }
      S.deploy(w, side, plan);
    }
    const ship = w.ships[0], shields = ship.inventory.filter(m => m.type === "shield");
    const full = shields[0].shieldCharge;
    assert.ok(full > 0);
    if (!drives) for (const m of ship.inventory.filter(m => m.type === "drive")) m.hp = 0;
    // From 120 s, continuing incoming energy holds both banks at 10% and keeps off recharge.
    S.Captains.review = async (...args) => {
      const result = await review(...args);
      if (w.time >= 120) for (const m of shields) { m.shieldCharge = Math.min(m.shieldCharge, full * .1); m.lastHit = w.time + 60; }
      return result;
    };
    const reasons = [];
    while (w.time < 600 && w.phase !== "complete") {
      await S.advance(w, 600);
      reasons.push(...(S.observe(w, "a").rollout?.causes ?? []).map(c => c.reason));
      if (drives) break;
    }
    return { w, ship, reasons };
  };
  const review = S.Captains.review;
  try {
    const { w, ship } = await run();
    assert.ok(w.time === 120 || w.time === 180, `stopped on the first tick with delivered depletion, not ${w.time}`);
    const own = S.observe(w, "a").turnReport.rollout.causes, other = S.observe(w, "b").turnReport;
    const cause = own.find(c => c.reason === "own-shield-depleting");
    assert.ok(cause && cause.shipId === ship.id && cause.shieldFraction <= .25 && cause.operationalDrives === 2);
    assert.match(cause.message, /not an order/);
    assert.equal(other, null);
    assert.ok(!JSON.stringify(other).includes("shield"));
    // The commander decision projection summarizes own shield state compactly.
    const decision = Play.decisionSituation(Play.commander({ matchId: "test", ...S.observe(w, "a") }));
    const row = decision.combat.shields.hulls.find(r => r.shipId === ship.id);
    assert.deepEqual(row.charge, [26, 260]);
    assert.equal(row.fraction, .1);
    assert.ok(row.trend[0] <= -234, "the trend shows the drain since the window start");
    assert.deepEqual(row.facing[0].slice(2), ["hull", 2]);
    assert.equal(row.drives, 2);
    assert.equal(decision.window.causes[0].reason, "own-shield-depleting");
    assert.ok(!JSON.stringify(Play.decisionSituation(Play.commander({ matchId: "test", ...S.observe(w, "b") }))).includes("own-shield"));
    // Remaining depleted does not re-interrupt until the reserve recovers above 50%.
    await S.advance(w, 600);
    assert.equal(w.time, 600, "A disarmed depletion advisory waits for recovery.");
    // Without working propulsion the hull cannot withdraw; no advisory stops the window.
    const immobile = await run({ drives: false });
    assert.ok(immobile.w.time >= 600 - 1e-6 && !immobile.reasons.includes("own-shield-depleting"), immobile.reasons.join());
  } finally { S.Captains.review = review; }
});
