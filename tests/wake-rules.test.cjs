"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const System = require("../system-model.js");
const WakeRules = require("../wake-rules.js");
const restore = require("./helpers/native-boundary.cjs");
const { deliverContact } = require("./helpers/delivered-contact.cjs");

function world(fleets = 1) {
  const w = System.create(1573, 12, { rulesVersion: 21, decisionCadence: "fixed-planning" });
  for (const side of ["a", "b"]) {
    const plan = System.initialPlan(side, w.entryBearings[side], w.arrival);
    plan.speed = 0;
    plan.ships = plan.ships.slice(0, fleets);
    for (const ship of plan.ships) ship.modules = { drive: 2, capture: 1 };
    System.deploy(w, side, plan);
  }
  w.nextSense = 1e9;
  return w;
}
const own = (w, side = "a") => w.ships.filter(s => s.side === side);
const apply = (w, command, side = "a") => System.applyCommands(w, side, command, { assess: false });
const advance = w => System.advance(w, 600);
const view = (w, side = "a") => System.observe(w, side);

function injectDeliveredEvidence(t, inject) {
  const original = System.Captains.review, injected = new WeakSet();
  System.Captains.review = async (w, ...args) => {
    if (w.time > 0 && !injected.has(w)) {
      injected.add(w);
      inject(w);
    }
    return original(w, ...args);
  };
  t.after(() => { System.Captains.review = original; });
}
function surveyBody(w) {
  const publicSites = new Set((view(w).publicRelicSites || []).map(site => site.bodyId));
  return w.bodies.find(body => !publicSites.has(body.id)).id;
}
function beacon(w) {
  const ship = own(w)[0];
  w.pendingReports.push({ type: "beacon", side: "a", availableAt: 12,
    data: { observerId: ship.id, x: ship.x, y: ship.y, receivedAt: 10, anchored: false, bearing: 0, sigma: .001 } });
}
const completion = shipId => ({ shipIds: [shipId], flight: { mode: "sequence", legs: [{ mode: "coast", duration: 30 }] } });

test("wake patch operations and generated IDs are deterministic, scoped and detached", () => {
  const defaults = WakeRules.defaultRules();
  const currentRules = WakeRules.applyPatch(defaults, { replace: [] });
  const patch = { resetDefault: true, replace: [{ event: "survey-evidence", bodyIds: ["body"] },
    { event: "flight-plan-complete", id: "untouched", shipIds: ["owned"] }, { event: "cargo-fix", id: "remove" }],
  remove: ["remove"], toggle: [{ id: "untouched", enabled: false }],
  add: [{ event: "reachable-contact", id: "wake-1", rangedOnly: true, maxRangeKm: 50 }, { event: "drive-burnout" }] };
  const scope = { currentRules, ownShipIds: ["owned"], bodyIds: ["body"] };
  const rules = WakeRules.validatePatch(patch, scope);
  assert.deepEqual(rules.map(({ id, enabled }) => [id, enabled]),
    [["wake-2", true], ["untouched", false], ["wake-1", true], ["wake-3", true]]);
  assert.deepEqual(WakeRules.validatePatch(patch, scope), rules);
  rules[0].bodyIds[0] = "changed";
  assert.equal(patch.replace[0].bodyIds[0], "body");
  assert.deepEqual(currentRules, []);
  for (const bad of [{ unexpected: true }, { add: [{ event: "match-complete" }] },
    { add: [{ event: "survey-evidence", shipIds: ["owned"] }] },
    { add: [{ event: "survey-evidence", bodyIds: ["unknown"] }] },
    { add: [{ event: "flight-plan-complete", shipIds: ["enemy"] }] },
    { add: [{ event: "cargo-fix", id: "relic-fix" }] },
    { add: [{ event: "reachable-contact", maxRangeKm: -1 }] },
    { add: [{ event: "reachable-contact", maxRangeKm: Infinity }] },
    { toggle: [{ id: "unknown", enabled: false }] },
    { add: Array.from({ length: 9 }, () => ({ event: "cargo-fix" })) }]) {
    assert.throws(() => WakeRules.validatePatch(bad, { ...scope, currentRules: defaults }),
      err => err.code === "INVALID_COMMAND" && err.issues[0].path.startsWith("wakeRules"));
  }
});

test("capture hull filters combine with severity and can qualify flight completion", () => {
  const w = world(2), [carrier, scout] = own(w);
  scout.inventory = scout.inventory.filter(module => module.type !== "capture");
  const [damage, arrival] = WakeRules.validatePatch({ replace: [
    { event: "own-material-damage", minSeverity: "critical", captureOnly: true },
    { event: "flight-plan-complete", captureOnly: true },
  ] });
  const matches = (rule, ship, detail) => WakeRules.matchesRule(rule, {
    reason: rule.event, side: ship.side, shipId: ship.id, ...detail,
  }, w);
  assert.ok(matches(damage, carrier, { severeLoss: true }));
  assert.ok(!matches(damage, scout, { severity: "hull-lost" }));
  assert.ok(!matches(damage, carrier, { severeLoss: false }));
  assert.ok(matches(arrival, carrier));
  assert.ok(!matches(arrival, scout));
});

test("survey and beacon notices remain in the sync report unless a matching scoped rule wakes command", async t => {
  injectDeliveredEvidence(t, w => {
    w.intel.a.candidates = [{ bodyId: surveyBody(w), confidence: .3, status: "candidate" }];
  });
  for (const scope of ["default", "other-body", "right-body"]) {
    const w = world(), bodyId = surveyBody(w);
    beacon(w);
    apply(w, { continueWindows: 6, ...(scope === "default" ? {} : { wakeRules: { add: [{ id: "site-watch",
      event: "survey-evidence", bodyIds: [scope === "right-body" ? bodyId : w.bodies.find(b => b.id !== bodyId).id] }] } }) });
    await advance(w);
    const observation = view(w);
    assert.equal(w.time, scope === "right-body" ? 60 : 600);
    const notices = observation.turnReport.rollout.notices;
    assert.equal(notices.find(n => n.reason === "survey-evidence").bodyId, bodyId);
    if (scope === "right-body") {
      assert.deepEqual(observation.rollout.triggeredWakeRules, ["site-watch"]);
      assert.equal(view(w, "b").rollout, null);
    } else {
      assert.ok(notices.some(n => n.reason === "beacon-state-changed"));
      assert.ok(!observation.rollout.causes.some(c => ["beacon-state-changed", "survey-evidence"].includes(c.reason)));
    }
  }
});

test("one-shot flight completion opens only the requesting side, consumes privately, and survives restore", async () => {
  let w = world(2);
  const [first, second] = own(w);
  const rule = { id: "only-second", event: "flight-plan-complete", once: true, shipIds: [second.id] };
  const disabled = { id: "ignore-first", event: "flight-plan-complete", enabled: false, shipIds: [first.id] };
  apply(w, { groups: [completion(first.id)], wakeRules: { replace: [rule, disabled] } });
  assert.equal(view(w, "a").wakeRules.length, 2);
  assert.ok(!view(w, "b").wakeRules.some(r => r.id === rule.id));
  const snapshot = view(w);
  snapshot.wakeRules[0].shipIds.push("not-ours");
  assert.deepEqual(view(w).wakeRules[0].shipIds, [second.id]);
  w = await restore(w);
  await advance(w);
  assert.equal(w.time, 600, "completion on a different hull, even with its own disabled rule, waits for sync");
  apply(w, { groups: [completion(second.id)] });
  const installed = own(w)[1].flight;
  apply(w, { wakeRules: { add: [{ id: "any-completion", event: "flight-plan-complete" }] } });
  assert.equal(own(w)[1].flight, installed, "wake-only edits do not rewrite the installed flight");
  await advance(w);
  assert.equal(w.time, 660);
  assert.deepEqual(view(w).rollout.triggeredWakeRules, ["only-second", "any-completion"]);
  assert.deepEqual(view(w).rollout.consumedWakeRules, ["only-second"]);
  assert.equal(view(w, "b").rollout.consumedWakeRules, undefined);
  w = await restore(w);
  assert.deepEqual(view(w).wakeRules.map(r => r.id), ["ignore-first", "any-completion"]);
  assert.deepEqual(view(w).rollout.consumedWakeRules, ["only-second"]);
  apply(w, { wakeRules: { remove: ["any-completion"] } });
  apply(w, { groups: [completion(second.id)] });
  await advance(w);
  assert.equal(w.time, 1200, "the spent flight rule does not re-arm on restore");
});

test("only receiver range and own material severity decide matching, never opposing geometry", async t => {
  injectDeliveredEvidence(t, w => {
    const ship = own(w)[0];
    if (w.testDamage) {
      ship.inventory.find(m => m.type === "drive").hp = 0;
      return;
    }
    deliverContact(w, { id: "own-track", ownerId: ship.id, kind: w.testBearing ? "bearing" : "track",
      epoch: w.time, layer: ship.layer, x: ship.x + 123, y: ship.y, vx: ship.vx, vy: ship.vy,
      bearing: 0, bearingSigma: .001, positionSigma: 1, velocitySigma: .01 });
  });
  for (const [rule, evidence, expected] of [
    [{ event: "reachable-contact", rangedOnly: true, maxRangeKm: 122 }, {}, 600],
    [{ event: "reachable-contact", rangedOnly: true, maxRangeKm: 124 }, { testBearing: true }, 600],
    [{ event: "reachable-contact", rangedOnly: true, maxRangeKm: 124 }, {}, 60],
    [{ event: "own-material-damage", minSeverity: "hull-lost" }, { testDamage: true }, 600],
    [{ event: "own-material-damage", minSeverity: "critical" }, { testDamage: true }, 60],
  ]) {
    const w = Object.assign(world(), evidence);
    apply(w, { wakeRules: { replace: [rule] } });
    await advance(w);
    assert.equal(w.time, expected, JSON.stringify({ rule, evidence }));
    if (expected !== 60) continue;
    const cause = view(w).rollout.causes.find(c => c.reason === rule.event);
    if (evidence.testDamage) {
      assert.equal(cause.severity, "hardware-lost");
      assert.equal(cause.severeLoss, true);
    } else {
      assert.equal(cause.contactId, "own-track");
      assert.ok(Math.abs(cause.rangeKm - 123) < 1e-6);
      const [receiver] = own(w), [enemy] = own(w, "b");
      assert.ok(Math.hypot(receiver.x - enemy.x, receiver.y - enemy.y) > 124);
    }
  }
});

test("a one-shot is not spent at a sync stop when the wake budget is exhausted", async () => {
  const w = world();
  const [ship] = own(w);
  w.planningSchedule.a.midWindowWakes = System.RULES.maxMidWindowWakes;
  apply(w, { groups: [completion(ship.id)],
    wakeRules: { add: [{ id: "until-wake", event: "flight-plan-complete", once: true }] } });
  await advance(w);
  assert.equal(w.time, 600);
  assert.equal(view(w).rollout.consumedWakeRules, undefined);
  assert.ok(view(w).wakeRules.some(rule => rule.id === "until-wake"));
});

test("SYSTEM admits separation children in the same seal and rejects foreign filters atomically", () => {
  const w = world(), [ship] = own(w), childId = "a-scout";
  const bad = { add: [{ event: "flight-plan-failed", shipIds: [own(w, "b")[0].id] }] };
  assert.throws(() => apply(w, { groups: [completion(ship.id)], wakeRules: bad }),
    error => error.issues?.[0]?.path === "wakeRules.add[0].shipIds[0]");
  assert.equal(ship.flight.mode, "coast");
  assert.deepEqual(view(w).wakeRules, WakeRules.defaultRules());
  apply(w, { reconfigure: [{ kind: "separate", shipId: ship.id, childId,
    moduleIds: [ship.inventory.find(m => m.type === "drive").id] }],
  wakeRules: { add: [{ event: "flight-plan-failed", shipIds: [childId] }] } });
  assert.ok(own(w).some(s => s.id === childId));
  assert.deepEqual(view(w).wakeRules.at(-1).shipIds, [childId]);
});
