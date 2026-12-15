"use strict";
const test = require("node:test"), assert = require("node:assert/strict");
const fs = require("node:fs/promises"), path = require("node:path");
const S = require("../system-model.js"), C = require("../captain-model.js"), O = require("../officer-policy.cjs");
const Play = require("../play-state.js"), { officerPreflight } = require("../system-experiment-run.cjs");
const Orders = require("../captain-orders.js");
const { replaceDeliveredContacts } = require("./helpers/delivered-contact.cjs");
function world(extraModules = {}) {
  const w = S.create(1573, 12, { decisionCadence: "fixed-planning" });
  for (const side of ["a", "b"]) {
    const plan = S.initialPlan(side, w.entryBearings[side], w.arrival);
    plan.speed = 0; plan.ships = plan.ships.slice(0, 1);
    plan.ships[0].modules = { drive: 2, sensor: 1, capture: 1, ...extraModules };
    S.deploy(w, side, plan);
  }
  return w;
}
function md1(select, inspect, options = {}) {
  const calls = { choice: 0, luna: 0 };
  const strategy = O.officers({
    decision: { id: "decision1:fixture", version: "1", prepare: ({ states }) => states.next().value,
      async choose({ questions }) {
        calls.choice++;
        const selected = select(questions);
        return Object.fromEntries(Object.keys(questions).map(axis => [axis, { choice: selected[axis] || "continue" }]));
      } },
    conversation: { id: "luna:fixture", version: "1", async run({ tools, prompt }) {
      calls.luna++;
      inspect?.(prompt);
      await tools.submit_decision.call({ reason: "Preserve the assigned mission." });
      return {};
    } },
  });
  return { calls, runtime: Object.assign(C.createRuntime({ strategy, ...options }), { turn: 0 }) };
}
function program(escalations = []) {
  return { ...C.standingOrders(), reviewSeconds: 300,
    watch: { verbs: [], points: [], decisionSeconds: 300, escalations } };
}
function providers({ duty = "continue", inspect } = {}) {
  const calls = { choice: 0, conversation: 0 }, seen = [];
  const strategy = O.officers({
    decision: { id: "fake-choice", version: "1",
      prepare({ states }) { const state = states.next().value; seen.push(state); return state; },
      async choose({ questions }) {
        calls.choice++;
        return { [questions.action ? "action" : "duty"]: { choice: typeof duty === "function" ? duty(questions) : duty },
          ...(questions.verb ? { verb: { choice: "continue" } } : {}) };
      } },
    conversation: { id: "fake-conversation", version: "1", async run({ tools, prompt, receiverId }) {
      calls.conversation++;
      await inspect?.({ tools, prompt, receiverId });
      await tools.submit_decision.call({ reason: "Retain the explicitly assigned mission." });
      return { metadata: { provider: "synthetic", model: "fake-captain", receiverId } };
    } },
  });
  return { strategy, calls, seen, runtime: Object.assign(C.createRuntime({ strategy }), { turn: 0 }) };
}
function install(w, orders) { S.applyCommands(w, "a", { groups: [{ shipIds: [w.ships[0].id], captain: orders }] }); }
test("one MD-1 review switches doctrine and retargets atomically", async () => {
  const w = world({ laser: 1 }), ship = w.ships[0];
  const programme = Orders.compile({ doctrine: "keep", doctrineDwellSeconds: 30,
    doctrines: ["keep", "screen"].map(id => ({ id, source: "s=>s.hold()" })),
    watch: { options: [
      { id: "switch", label: "Screen", chooseWhen: "The new screening profile is needed.", doctrine: "screen" },
      { id: "prioritize", axis: "target", label: "Prioritize", chooseWhen: "This delivered contact merits priority.",
        action: { verb: "point", system: "laser", target: "nearestContact" } },
    ] } }, ship);
  C.assign(ship, programme, 0);
  w.time = 31;
  replaceDeliveredContacts(w, "a", [{ id: "priority", ownerId: ship.id, kind: "track", layer: ship.layer,
    x: ship.x + 20, y: ship.y, vx: ship.vx, vy: ship.vy, epoch: 31, measurementEpoch: 31, deliveredAt: 31,
    observations: 12, positionSigma: .01, velocitySigma: .001 }]);
  const f = md1(questions => {
    assert.deepEqual(Object.keys(questions).sort(), ["doctrine", "escalate", "target"]);
    assert.ok(questions.doctrine.options.continue && questions.target.options.continue);
    assert.equal(ship.captain.doctrineState.active, "keep");
    assert.notEqual(ship.systems.laser.targetId, "priority");
    return { doctrine: "switch", target: "prioritize" };
  });
  await C.review(w, S, f.runtime);
  assert.deepEqual(f.calls, { choice: 1, luna: 0 });
  assert.equal(ship.captain.doctrineState.active, "screen");
  assert.equal(ship.systems.laser.targetId, "priority");
  assert.deepEqual(ship.captain.lastDecision.routing.selectedByAxis, { doctrine: "switch", target: "prioritize", escalate: "continue" });
});
test("conflicting MD-1 choices retain all orders and report the shared field", async () => {
  const w = world(), ship = w.ships[0];
  ship.systems.sensor.mode = "fixed";
  const options = ["sensing", "posture"].map((axis, i) => ({
    id: `option-${i}`, axis, label: axis, chooseWhen: "Test the alternative.",
    action: { verb: "sensor", mode: i ? "auto" : "off" },
  }));
  C.assign(ship, Orders.compile({ watch: { options } }, ship));
  const f = md1(() => ({ sensing: "option-0", posture: "option-1" }));
  const before = S.clone(ship.systems);
  await C.review(w, S, f.runtime);
  assert.deepEqual(f.calls, { choice: 1, luna: 0 });
  assert.deepEqual(ship.systems, before);
  assert.equal(ship.captain.lastDecision.routing.reason, "watch-composition-rejected");
  assert.equal(ship.captain.lastDecision.routing.conflictField, "systems.sensor.mode");
});
test("default and watch-absent exception wakes consult MD-1 before Luna", async () => {
  for (const installedDoctrine of [false, true]) {
    const w = world({ shield: 1 }), ship = w.ships[0];
    ship.systems.shield.strategy = "cycle";
    if (installedDoctrine) C.assign(ship, Orders.compile({
      doctrine: "keep", doctrines: [{ id: "keep", source: "s=>s.hold()" }],
    }, ship));
    const f = md1(questions => {
      assert.ok(questions.sensor.options["default-passive"]);
      assert.ok(questions.shield.options["default-steady"]);
      return { escalate: installedDoctrine ? "wake-captain" : "continue" };
    }, prompt => assert.match(prompt, /"watchSelection".*"escalate":"wake-captain"/));
    await C.review(w, S, f.runtime);
    assert.deepEqual(f.calls, { choice: 0, luna: 0 });
    ship.inventory.find(m => m.type === "drive").hp -= 1;
    w.time = 1;
    await C.review(w, S, f.runtime);
    assert.deepEqual(f.calls, { choice: 1, luna: Number(installedDoctrine) });
    assert.equal(ship.captain.lastDecision.routing.choiceInvoked, true);
  }
});
test("quiet 600-second rollouts keep deterministic presets and authored hybrid watches off MD-1", async () => {
  const options = [{ id: "quiet", label: "Quiet sensors", chooseWhen: "Maintaining concealment matters.",
    action: { verb: "sensor", mode: "off" } }];
  for (const preset of ["extractor-evac", "armed-escort", "protected-terminal", "range-the-shooter", "payload-defense"]) {
    const w = world({ shield: 1, laser: 1, deceiver: 1, warhead: 1 }), ship = w.ships[0];
    const authored = ["range-the-shooter", "payload-defense"].includes(preset);
    const programme = Orders.compile({ preset, ...(authored ? { watch: { options } } : {}),
      ...(preset === "protected-terminal" ? { params: { allowFlightChange: true } } : {}),
      ...(preset === "range-the-shooter" ? { doctrine: "keep", doctrines: [{ id: "keep", source: "s=>s.hold()" }] } : {}),
    }, ship);
    assert.equal(!!programme.watch, authored, preset);
    C.assign(ship, programme, 0);
    const f = md1(() => ({}));
    w.nextSense = 1e9;
    await S.advance(w, 600, { strategy: f.runtime.strategy });
    assert.equal(w.time, 600, preset);
    assert.deepEqual(f.calls, { choice: 0, luna: 0 }, preset);
  }
});
test("deterministic escort and extractor presets still escalate new unhandled damage through MD-1", async () => {
  for (const preset of ["extractor-evac", "armed-escort"]) {
    const w = world({ shield: 1, laser: 1 }), ship = w.ships[0];
    const programme = Orders.compile({ preset }, ship);
    assert.equal(programme.watch, undefined);
    assert.ok(programme.authority.systems.includes("shield"));
    if (preset === "armed-escort") assert.ok(programme.authority.systems.includes("sensor"));
    C.assign(ship, programme, 0);
    const f = md1(() => ({ escalate: "wake-captain" }), prompt => assert.match(prompt, /"damage"/));
    await C.review(w, S, f.runtime);
    ship.inventory.find(m => m.type === "drive").hp -= 1;
    w.time = 1;
    await C.review(w, S, f.runtime);
    assert.deepEqual(f.calls, { choice: 1, luna: 1 }, preset);
    assert.equal(ship.captain.lastDecision.routing.selectedByAxis.escalate, "wake-captain");
  }
});
test("acknowledged damage bands and lost capability do not keep a hybrid watch live", async () => {
  const w = world(), ship = w.ships[0], callsAt = [];
  C.assign(ship, Orders.compile({ doctrine: "keep", doctrines: [{ id: "keep", source: "s=>s.hold()" }],
    watch: { options: [{ id: "quiet", label: "Quiet sensors", chooseWhen: "Reduce emissions.",
      action: { verb: "sensor", mode: "off" } }], wakeWhen: [
      { id: "hp", condition: { type: "hp-loss", amount: .5 } },
      { id: "cap", condition: { type: "capability-lost", capability: "sensor" } },
    ] } }, ship), 0);
  const f = md1(() => { callsAt.push(w.time); return {}; });
  const [drive, sensor] = ["drive", "sensor"].map(type => ship.inventory.find(m => m.type === type));
  for (const at of [0, 1, 6, 31, 36, 45, 50, 75, 80, 110, 141, 146, 176, 211]) {
    if (at === 1 || at === 45) drive.hp -= .5;
    if (at === 110) sensor.hp = 0;
    w.time = at;
    await C.review(w, S, f.runtime);
    assert.equal(ship.captainReview.triggers.live, false, `T+${at}`);
    if (at === 1 || at === 45) assert.deepEqual(ship.captainReview.triggers.ack.met, [`wake:hp:${at === 1 ? 1 : 2}`]);
    if (at === 110) assert.ok(ship.captainReview.triggers.ack.met.includes("wake:cap"));
  }
  assert.deepEqual(callsAt, [1, 45, 110]);
});
test("an authored hybrid watch re-asks only on qualified evidence at its own cadence", async () => {
  for (const decisionSeconds of [undefined, 15]) {
    const w = world(), ship = w.ships[0], callsAt = [];
    C.assign(ship, Orders.compile({ preset: "range-the-shooter", watch: { decisionSeconds, options: [
      { id: "quiet", label: "Quiet sensors", chooseWhen: "Reduce emissions.", action: { verb: "sensor", mode: "off" } },
    ] } }, ship), 0);
    const f = md1(() => { callsAt.push(w.time); return {}; });
    for (const at of [0, 5, 10, 15, 20, 25, 30, 35, 40, 45]) {
      w.time = at;
      replaceDeliveredContacts(w, "a", [{ id: "track", ownerId: ship.id, kind: "track", layer: ship.layer,
        x: ship.x + (at < 15 ? 12000 : 200), y: ship.y, vx: ship.vx, vy: ship.vy, epoch: at, measurementEpoch: at,
        positionSigma: at < 15 ? 12000 : .1, velocitySigma: .01 }]);
      await C.review(w, S, f.runtime);
    }
    assert.deepEqual(callsAt, decisionSeconds ? [15, 30, 45] : [15, 45]);
  }
});
test("MD-1 watch cadence and reserve settings validate in commander tools and installed programs", () => {
  const Commands = require("../play-commands.js"), ship = world().ships[0];
  const { setCaptainOrders } = Commands;
  const args = { ships: [ship.id], snapshotId: "fixture" };
  for (const [watch, field] of [
    [{ decisionSeconds: 14.99 }, "decisionSeconds"], [{ decisionSeconds: 601 }, "decisionSeconds"],
    [{ reserveDecisions: -1 }, "reserveDecisions"], [{ reserveDecisions: 11 }, "reserveDecisions"],
    [{ reserveDecisions: 1.5 }, "reserveDecisions"], [{ reserveSignals: ["hidden-truth"] }, "reserveSignals"],
    [{ reserveSignals: ["damage", "damage"] }, "reserveSignals"], [{ reserveSignals: [] }, "reserveSignals"],
    [{ reserveDecisions: 1, reserveSignals: [] }, "reserveSignals"],
  ]) {
    assert.throws(() => Orders.compile({ ...args, watch }, ship), { field: `watch.${field}` });
    assert.throws(() => Commands.validate({ ...args, watch }, setCaptainOrders),
      error => error.issues.some(issue => issue.path.includes(`watch.${field}`)));
    assert.throws(() => C.validateProgram({ ...program(), watch }), { field: `watch.${field}` });
  }
  for (const watch of [
    { decisionSeconds: 15, reserveDecisions: 0, reserveSignals: [] },
    { decisionSeconds: 600, reserveDecisions: 10, reserveSignals: ["damage", "contact-within"] },
  ]) {
    assert.doesNotThrow(() => Commands.validate({ ...args, watch }, setCaptainOrders));
    const compiled = Orders.compile({ ...args, watch }, ship);
    assert.deepEqual(compiled.watch, { options: [], wakeWhen: [], ...watch });
    const wire = JSON.parse(JSON.stringify(compiled));
    assert.doesNotThrow(() => C.validateProgram(wire));
    assert.doesNotThrow(() => Commands.validate(wire, Commands.captain));
  }
  for (const md1TurnLimit of [0, 101, 1.5]) assert.throws(() => C.createRuntime({ md1TurnLimit }), { code: "CAPTAIN_CONFIGURATION" });
});
function budgetWatch(w, watch = {}) {
  install(w, Orders.compile({ orders: C.standingOrders().orders, watch: { decisionSeconds: 15,
    options: [{ id: "quiet", label: "Quiet sensors", chooseWhen: "Reduce emissions.",
      action: { verb: "sensor", mode: "off" } }], ...watch },
  }, w.ships[0]));
}
async function budgetReview(w, runtime, at, { range = 250, fire = false, damage = false } = {}) {
  const ship = w.ships[0];
  w.time = at;
  replaceDeliveredContacts(w, "a", [{ id: "budget-track", ownerId: ship.id, kind: "track", layer: ship.layer,
    x: ship.x + range, y: ship.y, vx: ship.vx, vy: ship.vy, epoch: at, measurementEpoch: at, positionSigma: .1, velocitySigma: .01 }]);
  if (fire) S.record(w, "combat-light-received", { side: ship.side, shipId: ship.id, at, incidenceBearing: 0, energy: 1 });
  if (damage) ship.inventory[0].hp -= 1;
  await C.review(w, S, runtime);
  return ship.captain.lastDecision.routing;
}
test("MD-1 caps each hull at seven routine and ten total calls per own turn; the completed turn warns once", async () => {
  let w = world();
  const { runtime, calls } = md1(() => ({}));
  budgetWatch(w);
  for (let at = 0; at <= 90; at += 15) {
    const routing = await budgetReview(w, runtime, at);
    assert.equal(routing.choiceLane, "routine", `T+${at}`);
    assert.equal(routing.choiceCalls, 1);
  }
  assert.equal(calls.choice, 7);
  const routineExhausted = "md1-routine-budget-exhausted", totalExhausted = "md1-turn-budget-exhausted";
  assert.equal((await budgetReview(w, runtime, 105)).reason, routineExhausted);
  assert.equal(calls.choice, 7);
  w = S.clone(w);
  w.planningSchedule.b.sideTurn++;
  runtime.turn++;
  budgetWatch(w, { decisionSeconds: 16 });
  assert.equal((await budgetReview(w, runtime, 120)).reason, routineExhausted);
  assert.equal(calls.choice, 7, "neither an opponent wake nor a new watch renews the budget");
  for (const [at, event] of [[136, "incoming-beams"], [168, "damage"], [184, "damage"]]) {
    const routing = await budgetReview(w, runtime, at, event === "damage" ? { damage: true } : { fire: true });
    assert.equal(routing.choiceLane, "reserve", `T+${at}`);
    assert.ok(routing.choiceSignals.includes(event), `T+${at}`);
  }
  assert.equal(calls.choice, 10);
  const routing = await budgetReview(w, runtime, 200, { damage: true });
  assert.equal(routing.suppressedChoice.reason, totalExhausted);
  assert.equal(routing.suppressedChoice.budget.used, 10);
  assert.equal(calls.choice, 10);
  const [ship] = w.ships, report = w.planningSchedule.a;
  const finished = (startTime, endTime) => {
    report.sideTurn++;
    report.turnReport = { startTime, endTime, counts: {}, ships: {}, notices: [], hardwareLoss: [] };
    w.time = endTime;
    return Play.commander(S.observe(w, "a"));
  };
  assert.deepEqual(w.events.filter(e => e.type === "captain-md1-suppressed").map(e => [e.side, e.reason]),
    [["a", routineExhausted], ["a", totalExhausted]]);
  assert.ok(!S.observe(w, "b").events.some(e => e.type === "captain-md1-suppressed"));
  const view = finished(0, 200), situation = Play.decisionSituation(view);
  const warn = state => [state.decisionBrief.mustSee, ...(state.decisionBrief.alsoMustSee || [])]
    .find(warning => warning?.code === "MD1_BUDGET_EXHAUSTED");
  const { rows: [row], total } = situation.notices.md1Budget;
  assert.equal(total, 1);
  assert.deepEqual(Play.situation(view).notices.md1Budget, situation.notices.md1Budget);
  assert.deepEqual([row.shipId, row.used, row.routineUsed, row.reserveUsed, row.suppressed.routine, row.suppressed.reserve],
    [ship.id, 10, 7, 3, 2, 1]);
  assert.deepEqual(warn(situation).shipIds, [ship.id]);
  assert.match(warn(situation).message, /10\/10.*2 routine \+ 1 reserve/);
  const policy = Play.inspect(view, { kind: "officers", id: ship.id, facet: "policy" }).data.md1Budget;
  assert.deepEqual(policy, { limit: 10, reserveDecisions: 3, reserveSignals: row.reserveSignals, decisionSeconds: 16 });
  const trace = Play.inspect(view, { ...row.inspect, cursor: 1 }).data;
  assert.ok(trace.some(r => r.record === "md1-budget" && r.used === 10));
  const quiet = Play.decisionSituation(finished(200, 260));
  assert.equal(quiet.notices.md1Budget, undefined, "the shared report endpoint must not re-alert next turn");
  assert.equal(warn(quiet), undefined);
  const next = await budgetReview(w, runtime, 275);
  assert.equal(next.choiceLane, "routine");
  assert.equal(calls.choice, 11);
  assert.deepEqual(ship.captain.md1Ledger, { turn: report.sideTurn, used: 1, routineUsed: 1, reserveUsed: 0,
    lastAt: 275, suppressed: { routine: 0, reserve: 0, total: 0 } });
});
test("custom reserve signals protect calls for matching evidence; exhausted MD-1 leaves structured Luna wakes eligible", async () => {
  const w = world(), ship = w.ships[0];
  const briefs = [];
  const f = md1(() => ({}), prompt => briefs.push(JSON.parse(prompt.split("\n")[0])), { md1TurnLimit: 2 });
  budgetWatch(w, { reserveDecisions: 1, reserveSignals: ["contact-within"],
    wakeWhen: [{ id: "near-contact", condition: { type: "contact-within", rangeKm: 400 } }] });
  assert.equal((await budgetReview(w, f.runtime, 0, { range: 12000 })).choiceLane, "routine");
  assert.equal((await budgetReview(w, f.runtime, 15, { range: 12000, fire: true })).suppressedChoice.reason,
    "md1-routine-budget-exhausted", "beams do not match this reserve policy");
  const near = await budgetReview(w, f.runtime, 30);
  assert.deepEqual(near.choiceSignals, ["contact-within"]);
  assert.equal(near.choiceLane, "reserve");
  assert.deepEqual(ship.captain.lastDecision.rules.md1Budget, { limit: 2, reserve: 1 });
  assert.deepEqual(f.calls, { choice: 2, luna: 1 }, "the earlier beam exception still reached Luna");
  await budgetReview(w, f.runtime, 75, { range: 12000 });
  const exhausted = await budgetReview(w, f.runtime, 90);
  assert.equal(exhausted.suppressedChoice.reason, "md1-turn-budget-exhausted");
  assert.equal(exhausted.conversationInvoked, true);
  assert.deepEqual(f.calls, { choice: 2, luna: 2 });
  assert.ok(briefs.at(-1).wakeReason.some(wake => wake.id === "near-contact"));
  assert.equal(ship.captain.md1Ledger.used, 2);
});
test("a grouped MD-1 choice spends each consult, with no unbudgeted second round", async () => {
  for (const limit of [1, 2]) {
    const w = world(), ship = w.ships[0], calls = [];
    install(w, { ...program(), authority: { flightModes: [], systems: ["sensor"] },
      watch: { verbs: ["point"], reserveDecisions: 0 } });
    replaceDeliveredContacts(w, "a", Array.from({ length: 18 }, (_, i) => ({
      id: `point-${i}`, ownerId: ship.id, kind: "track", layer: ship.layer,
      x: ship.x + 250, y: ship.y + i * 20, vx: ship.vx, vy: ship.vy, epoch: 0, positionSigma: .1, velocitySigma: .01,
    })));
    const strategy = O.officers({ decision: { id: "decision1:grouped", version: "1",
      prepare({ states, questions }) {
        if (Object.keys(questions.action.options).length > 17)
          throw C.fail("CAPTAIN_INPUT_LIMIT", "Full catalogue does not fit.");
        return states.next().value;
      },
      async choose({ questions }) {
        const selection = Object.keys(questions.action.options).find(id => id.startsWith("group:")) || "continue";
        calls.push(selection);
        return { action: { choice: selection } };
      },
    } });
    const runtime = Object.assign(C.createRuntime({ strategy, md1TurnLimit: limit }), { turn: 0 });
    await C.review(w, S, runtime);
    assert.deepEqual(calls, limit === 1 ? ["group:0"] : ["group:0", "continue"]);
    const { routing } = ship.captain.lastDecision;
    assert.equal(routing.choiceCalls, limit);
    assert.equal(ship.captain.md1Ledger.used, limit);
    if (limit === 1) {
      assert.equal(routing.suppressedChoice.reason, "md1-turn-budget-exhausted");
      assert.equal(routing.suppressedChoice.budget.used, 1);
    } else assert.equal(routing.suppressedChoice, undefined);
  }
});
test("a text wake waits for a fresh same-layer non-friendly contact", async () => {
  const w = world(), ship = w.ships[0], callsAt = [];
  C.assign(ship, Orders.compile({ preset: "range-the-shooter", watch: { wakeWhen: [
    { id: "bearing", condition: { type: "text", text: "Does the delivered bearing require investigation?" } },
  ] } }, ship), 0);
  const f = md1(() => { callsAt.push(w.time); return { "wake-0": "no" }; });
  for (const at of [0, 5, 10, 15, 45]) {
    w.time = at;
    replaceDeliveredContacts(w, "a", [{ id: "bearing", ownerId: ship.id, kind: "bearing",
      bearing: 0, layer: at === 5 ? (ship.layer + 1) % 3 : ship.layer, epoch: at === 45 ? 10 : at === 10 ? 15 : at,
      ...(at === 0 ? { kind: "friendly" } : {}) }]);
    await C.review(w, S, f.runtime);
  }
  assert.deepEqual(callsAt, [15]);
});
test("strictly unchanged hull and module options are omitted and don't call MD-1", async () => {
  const w = world({ shield: 1, laser: 1 }), ship = w.ships[0];
  S.applyCommands(w, "a", { groups: [{ shipIds: [ship.id], systems: {
    sensor: { active: false }, laser: { enabled: false },
  } }] }, { assess: false });
  const shield = ship.inventory.find(m => m.type === "shield");
  const choices = {
    steady: { change: { systems: { shield: { strategy: "steady" } } } },
    wide: { change: { systems: { sensor: { width: 2 * Math.PI, active: false, mode: "auto" } } } },
    "hold-fire": { action: { verb: "hold-fire" } },
    coast: { change: { flight: { mode: "coast" } } },
    bank: { change: { moduleMissions: { [shield.id]: { schedule: { ...shield.mission.schedule } } } } },
    reset: { change: { resetModuleMissions: ["shield"] } },
  };
  const programme = Orders.compile({ watch: { options: Object.entries(choices).map(([id, choice]) =>
    ({ id, label: id, chooseWhen: "Use the requested posture.", ...choice })) } }, ship);
  C.assign(ship, programme, 0);
  const f = md1(() => ({}));
  await C.review(w, S, f.runtime);
  assert.deepEqual(f.calls, { choice: 0, luna: 0 });
  const routing = ship.captain.lastDecision.routing;
  assert.equal(routing.reason, "watch-no-executable-options");
  assert.deepEqual(routing.catalogue.omitted.map(o => o.id).sort(), Object.keys(choices).sort());
  assert.ok(routing.catalogue.omitted.every(o => o.reason === "option-already-active"));
  shield.mission = { ...shield.mission, strategy: "cycle" };
  const bound = Orders.bindActions(programme, C.observation(w, S, ship), () => {});
  assert.deepEqual(bound.actions.map(a => a.target), ["reset", "steady"]);
});
test("an installed single-axis watch offers Luna on its existing action question", async () => {
  const w = world(), ship = w.ships[0];
  ship.systems.sensor.mode = "fixed";
  C.assign(ship, Orders.compile({ watch: {
    options: [{ id: "listen", label: "Listen", chooseWhen: "Quiet listening is preferable.",
      action: { verb: "sensor", mode: "auto" } }],
    wakeWhen: [{ id: "hull-damage", condition: { type: "hp-loss", amount: .5 } }],
  } }, ship));
  const f = md1(questions => {
    assert.deepEqual(Object.keys(questions), ["action"]);
    assert.ok(questions.action.options.listen && questions.action.options["wake-captain"]);
    return { action: w.time > 0 ? "wake-captain" : "continue" };
  });
  await C.review(w, S, f.runtime);
  ship.inventory.find(m => m.type === "drive").hp -= 1;
  w.time = 1;
  await C.review(w, S, f.runtime);
  assert.deepEqual(f.calls, { choice: 2, luna: 1 });
  assert.deepEqual(ship.captain.lastDecision.routing.selectedByAxis, { action: "wake-captain" });
});
test("a real MD-1 route leaves unhandled flight failures to Luna", async () => {
  const w = world(), ship = w.ships[0];
  const f = md1(() => assert.fail("A failed flight requires captain judgment."), prompt => assert.match(prompt, /"flight-failed"/));
  await C.review(w, S, f.runtime);
  ship.flightProgress = { status: "failed" };
  w.time = 1;
  await C.review(w, S, f.runtime);
  assert.deepEqual(f.calls, { choice: 0, luna: 1 });
  assert.equal(ship.captain.lastDecision.routing.wakeConditions[0].id, "flight-failed");
});
test("configured Luna standing watch makes no model calls without a material event", async () => {
  const w = world(), f = providers();
  let report = officerPreflight(w, { strategy: f.strategy, side: "a", requireConversation: true });
  assert.deepEqual(report.available, { choice: true, conversation: true });
  assert.equal(report.ships[0].availabilityBasis, "operator-configuration");
  const unknown = officerPreflight(w, { side: "a", requireConversation: true });
  assert.equal(unknown.available, null);
  assert.ok(unknown.reasons.includes("provider-availability-unknown"));
  assert.equal(report.installedWatches, 0); assert.equal(report.ok, false);
  assert.equal(report.modelCaptainExercised, false);
  install(w, { ...C.standingOrders(), reviewSeconds: 600 });
  await C.review(w, S, f.runtime);
  assert.deepEqual(f.calls, { choice: 0, conversation: 0 });
  report = officerPreflight(w, { strategy: f.strategy, side: "a", requireConversation: true });
  assert.equal(report.ships[0].mode, "captain-default");
  assert.equal(report.ships[0].lastReason, "material-event-watch");
  assert.equal(report.defaultCaptains, 1);
  assert.equal(report.ok, false);
  const observed = S.observe(w, "a");
  observed.own[0].officerRouting = C.routingStatus(w.ships[0], f.strategy.capabilities);
  const p = Play.commander(observed);
  const detail = Play.inspect(p, { kind: "officers", id: w.ships[0].id, facet: "summary" }).data;
  assert.equal(detail.routing.modelEnabled, true);
  assert.equal(detail.routing.lastInvoked.conversation, false);
  assert.equal(detail.routing.availabilityBasis, "operator-configuration");
  const detached = C.routingStatus(w.ships[0], f.strategy.capabilities);
  detached.available.choice = false;
  assert.equal(f.strategy.capabilities.choice, true);
  const rules = Play.rules(p, "officers").text;
  assert.match(rules, /MD-1 skips a no-op-only watch/);
  assert.match(rules, /Standing \(JS \+ MD-1 \+ Luna\).*Contact watch \(MD-1 \+ Luna\).*Hold \(commander only\)/);
});
test("installed watch without authored alternatives consults Decision1; reflexes run first", async () => {
  const w = world(), quiet = providers();
  install(w, program()); await C.review(w, S, quiet.runtime);
  assert.deepEqual(quiet.calls, { choice: 1, conversation: 0 });
  assert.equal(w.ships[0].captain.lastDecision.routing.reason, "choice-retained-orders");
  const allowed = { ...program(), reviewSeconds: .5,
    authority: { flightModes: ["coast"], systems: [] },
    responses: [{ id: "hold", when: "orders", description: "Retain coast.", orders: { flight: { mode: "coast" } } }] };
  const invalid = providers({ duty: "captain" });
  install(w, allowed); w.time = 1; await C.review(w, S, invalid.runtime);
  assert.deepEqual(invalid.calls, { choice: 0, conversation: 0 });
  assert.equal(w.ships[0].captain.lastDecision.status, "decided");
  assert.equal(w.ships[0].flight.mode, "coast");
});
test("a bound MD-1 option handles a material exception without waking Luna", async () => {
  const w = world(), ship = w.ships[0];
  const f = providers({ duty: ({ action }) => Object.hasOwn(action?.options || {}, "recover") && ship.flightProgress?.status === "failed" ?
    "recover" : "continue" });
  install(w, { ...program(), authority: { flightModes: ["coast"], systems: [] },
    watch: { options: [{ id: "recover", label: "Coast", chooseWhen: "Flight failed.", change: { flight: { mode: "coast" } } }] } });
  await C.review(w, S, f.runtime);
  assert.deepEqual(f.calls, { choice: 0, conversation: 0 });
  ship.flightProgress = { status: "failed" }; w.time = 1;
  await C.review(w, S, f.runtime);
  assert.deepEqual(f.calls, { choice: 1, conversation: 0 });
  assert.equal(ship.captain.lastDecision.routing.reason, "watch-action-selected");
  assert.equal(ship.flight.mode, "coast");
  assert.notEqual(ship.flightProgress?.status, "failed");
});
test("actual deployment and installed orders route eligible selected escalation to the receiver-local conversation, then replay makes zero calls", async () => {
  const w = world(), ship = w.ships[0];
  w.intel.a.contacts.push({ id: "NOT_DELIVERED_TO_THIS_RECEIVER", ownerId: "other-ally", kind: "bearing", bearing: 1, epoch: 0 });
  const f = providers({ duty: "captain", async inspect({ tools, prompt, receiverId }) {
    assert.doesNotMatch(prompt, /NOT_DELIVERED_TO_THIS_RECEIVER/);
    assert.equal(JSON.parse(receiverId)[1], ship.id);
    assert.equal(tools.stage_orders, undefined, "No physical authority means no physical editing tool.");
  } });
  install(w, program([{ when: "orders", description: "Review a newly assigned fleet directive." }]));
  const before = S.clone(w), authority = S.clone(ship.captain.program.authority);
  await C.review(w, S, f.runtime);
  assert.deepEqual(f.calls, { choice: 1, conversation: 1 });
  const entry = ship.captain.lastDecision;
  assert.equal(entry.decision.officer, "captain");
  assert.equal(entry.providerMetadata.model, "fake-captain");
  assert.equal(entry.routing.reason, "captain-selected");
  assert.deepEqual(ship.captain.program.authority, authority);
  assert.equal(ship.flight.mode, "coast");
  const report = officerPreflight(w, { strategy: f.strategy, side: "a", requireConversation: true });
  assert.equal(report.ok, true); assert.equal(report.modelCaptainExercised, true);
  assert.deepEqual(report.invoked, f.calls);
  const replay = Object.assign(C.createRuntime({ strategy: { ...f.strategy, async decide() {
    throw new Error("Replay must never dispatch a provider.");
  } }, replay: true, entries: S.clone(f.runtime.entries) }), { turn: 0 });
  await C.review(before, S, replay);
  assert.deepEqual(S.clone(before), S.clone(w));
  assert.equal(replay.consumed.size, f.runtime.entries.length);
  assert.deepEqual(f.calls, { choice: 1, conversation: 1 });
  ship.alive = false;
  const historical = officerPreflight(w, { strategy: f.strategy, side: "a", requireConversation: true });
  assert.equal(historical.installedWatches, 0);
  assert.equal(historical.modelCaptainExercised, true, "destroyed hardware does not erase recorded model use");
  assert.equal(historical.ok, false, "historical invocation does not imply a currently enabled watch");
});
test("eligible escalation can retain orders; first damage bypasses cooldown but repeated alerts coalesce", async () => {
  const w = world(), f = providers({ duty: "continue" }), ship = w.ships[0];
  install(w, program([{ when: "orders", description: "Consider whether this directive needs conversation." },
    { when: "damage", minHpLoss: .05, description: "Consider delivered damage." }]));
  await C.review(w, S, f.runtime);
  assert.deepEqual(f.calls, { choice: 1, conversation: 0 });
  assert.equal(ship.captain.lastDecision.routing.reason, "choice-retained-orders");
  w.time = 1; ship.inventory[0].hp -= .1; await C.review(w, S, f.runtime);
  assert.equal(ship.captain.lastDecision.urgent, true);
  assert.equal(f.calls.choice, 2);
  w.time = 2; ship.inventory[0].hp -= .1; await C.review(w, S, f.runtime);
  assert.equal(f.calls.choice, 2);
  assert.equal(f.calls.conversation, 1, "MD-1 retained orders; Luna reviews the first unhandled damage");
  assert.equal(officerPreflight(w, { strategy: f.strategy, side: "a", requireConversation: true }).ok, true);
});
test("a failed conversation dispatch is an invocation attempt, not completed model-captain exercise", async () => {
  const w = world(), f = providers({ duty: "captain", async inspect() {
    throw Object.assign(new Error("synthetic provider unavailable"), { code: "CAPTAIN_PROVIDER" });
  } });
  install(w, program([{ when: "orders", description: "Review the directive." }]));
  await C.review(w, S, f.runtime);
  const report = officerPreflight(w, { strategy: f.strategy, side: "a", requireConversation: true });
  assert.deepEqual(report.invoked, { choice: 1, conversation: 1 });
  assert.equal(report.completedConversations, 0);
  assert.equal(report.modelCaptainExercised, false);
  assert.equal(report.ok, false);
  assert.ok(report.reasons.includes("captain-conversation-not-completed"));
});
test("a sealed watch proposal that rolls back is not an installed or exercised model captain", async () => {
  const root = path.resolve(".test-work"); await fs.mkdir(root, { recursive: true });
  const dir = await fs.mkdtemp(path.join(root, "officer-install-"));
  const { createSystemService } = require("../system-service.cjs"), f = providers();
  const model = { ...require("../system-model.js"), async advance() {
    throw Object.assign(new Error("synthetic serialization rollback"), { code: "STATE_SERIALIZATION_LIMIT",
      diagnostics: { largestFields: [{ field: "engagement", characters: 600000000 }], complete: true },
      recovery: "Stop resubmitting the same resolution." }); } };
  let service;
  try {
    service = createSystemService({ logDir: dir, captainStrategy: f.strategy, model });
    const made = await service.create({ seed: 1573, controllers: { a: "external", b: "external" }, decisionCadence: "fixed-planning" });
    const call = require("./helpers/ship-orders.cjs").explicitOrders((side, action, body) =>
      service.request(made.matchId, made.players[side].token, action, body));
    for (const side of ["a", "b"]) {
      const state = await call(side), plan = state.plan;
      plan.ships = plan.ships.slice(0, 1); plan.ships[0].modules = { drive: 2, capture: 1 }; plan.speed = 0;
      await call(side, "deploy", { plan: require("./helpers/full-budget-reserve.cjs").withBudgetReserve(plan, state) });
    }
    await call("a", "orders", { turn: 0, command: { groups: [{ shipIds: ["a-1"],
      captain: program([{ when: "orders", description: "Review this directive." }]) }] } });
    let state = await call("a");
    assert.equal(state.own[0].captain?.program?.watch, undefined);
    await call("b", "orders", { turn: 0, command: {} });
    do { await new Promise(setImmediate); state = await call("a"); } while (state.resolving);
    assert.equal(state.transitionFailure.code, "TRANSITION_FAILED");
    assert.equal(state.transitionFailure.cause, "STATE_SERIALIZATION_LIMIT");
    assert.equal(state.transitionFailure.diagnostics.largestFields[0].field, "engagement");
    assert.match(state.transitionFailure.recovery, /Stop resubmitting/);
    assert.equal(state.own[0].captain?.program?.watch, undefined);
    const report = officerPreflight({ ships: state.own }, { strategy: f.strategy, side: "a", requireConversation: true });
    assert.equal(report.installedWatches, 0); assert.equal(report.modelCaptainExercised, false);
    assert.deepEqual(f.calls, { choice: 0, conversation: 0 });
  } finally { await service?.close(); await fs.rm(dir, { recursive: true, force: true }); }
});
test("G14 regression: an installed watch whose choice input does not fit is not reported as watch-absent", async () => {
  const w = world(), a = w.ships[0];
  const strategy = O.officers({
    decision: { id: "too-large", version: "1", prepare() {
      throw Object.assign(new Error("too large"), { code: "CAPTAIN_INPUT_LIMIT", inputBytes: 98368, limitBytes: 24575 });
    }, async choose() { throw new Error("unreachable"); } },
    conversation: { id: "unused", version: "1", async run() { throw new Error("unreachable"); } },
  });
  install(w, program([{ when: "orders", description: "Assess new orders." }]));
  await C.review(w, S, Object.assign(C.createRuntime({ strategy }), { turn: 0 }));
  const last = a.captain.lastDecision;
  assert.equal(last.error.code, "CAPTAIN_INPUT_LIMIT");
  assert.equal(last.routing.reason, "choice-input-unavailable");
  assert.deepEqual(last.routing.failure, { code: "CAPTAIN_INPUT_LIMIT", inputBytes: 98368, limitBytes: 24575 });
  assert.equal(C.routingStatus(a).mode, "watch-enabled");
  assert.equal(C.routingStatus(a).lastReason, "choice-input-unavailable");
  const detail = Play.inspect(Play.commander(S.observe(w, "a")), { kind: "officers", id: a.id, facet: "summary" }).data;
  assert.match(detail.policy, /^Contact watch \(MD-1 \+ Luna\); watch .*!CAPTAIN_INPUT_LIMIT$/);
  assert.equal(detail.failure.code, "CAPTAIN_INPUT_LIMIT");
});
test("G15 regression: validate and orders reject a watch program that cannot fit Decision1 before sealing", async () => {
  const root = path.resolve(".test-work"); await fs.mkdir(root, { recursive: true });
  const dir = await fs.mkdtemp(path.join(root, "officer-fit-"));
  const { createSystemService } = require("../system-service.cjs"), buildId = "e".repeat(64);
  const build = path.join(dir, "builds", buildId);
  await fs.mkdir(build, { recursive: true });
  await fs.writeFile(path.join(build, "system-model.js"), `module.exports = require(${JSON.stringify(path.resolve("system-model.js"))});`);
  await fs.writeFile(path.join(build, "system-policy.js"), "module.exports = {};");
  let service;
  try {
    service = createSystemService({ logDir: dir, captureBuild: async () => ({ id: buildId }),
      atomicJSON: (file, data) => fs.writeFile(file, JSON.stringify(data)) });
    const made = await service.create({ seed: 1573, controllers: { a: "external", b: "external" }, decisionCadence: "fixed-planning" });
    const call = require("./helpers/ship-orders.cjs").explicitOrders((side, action, body) =>
      service.request(made.matchId, made.players[side].token, action, body));
    for (const side of ["a", "b"]) {
      const state = await call(side), plan = state.plan;
      plan.ships = plan.ships.slice(0, 1); plan.ships[0].modules = { drive: 2, capture: 1 }; plan.speed = 0;
      await call(side, "deploy", { plan: require("./helpers/full-budget-reserve.cjs").withBudgetReserve(plan, state) });
    }
    const wakeWhen = Array.from({ length: 16 }, (_, i) => ({ id: `text-${i}`,
      condition: { type: "text", text: "A delivered enemy approaches. " + "Consider delivered evidence. ".repeat(30) } }));
    const command = { groups: [{ shipIds: ["a-1"], captain: { ...program(), watch: { ...program().watch, wakeWhen } } }] };
    const rejected = e => {
      assert.equal(e.code, "INVALID_COMMAND");
      assert.equal(e.issues[0].code, "CAPTAIN_INPUT_LIMIT");
      assert.ok(e.issues[0].path.startsWith("groups[0].captain"));
      assert.ok(e.issues[0].fields.length);
      return true;
    };
    await assert.rejects(call("a", "validate", { phase: "orders", turn: 0, command }), rejected);
    await assert.rejects(call("a", "orders", { turn: 0, command }), rejected);
    assert.equal((await call("a")).own[0].captain?.program?.watch, undefined, "Nothing was sealed.");
    command.groups[0].captain.watch.wakeWhen = [1, 2, 3, 4].map(i => ({ id: `text-${i}`,
      condition: { type: "text", text: "A delivered enemy approaches." } }));
    await call("a", "validate", { phase: "orders", turn: 0, command });
    const watch = command.groups[0].captain.watch;
    watch.wakeWhen = Array.from({ length: 12 }, (_, i) => ({ id: `sized-${i}`,
      condition: { type: "text", text: "w".repeat(350) } }));
    await call("a", "validate", { phase: "orders", turn: 0, command });
    const briefing = "界".repeat(1000);
    const tooLarge = { groups: [{ ...command.groups[0], briefing }] };
    const bracket = e => {
      const issue = e.issues?.[0];
      assert.equal(issue?.code, "CAPTAIN_INPUT_LIMIT");
      assert.equal(issue.path, "groups[0].briefing");
      assert.ok(issue.actual > issue.budget && issue.overBy === issue.actual - issue.budget);
      assert.ok(issue.fields.some(f => f.path === "groups[0].briefing" && f.bytes === Buffer.byteLength(JSON.stringify(briefing))));
      return true;
    };
    await assert.rejects(call("a", "validate", { phase: "orders", turn: 0, command: tooLarge }), bracket);
    await assert.rejects(call("a", "orders", { turn: 0, command: tooLarge }), bracket);
    const authored = command.groups[0].captain;
    const compiled = { id: "c".repeat(64), policyHash: C.policyHash(authored) };
    const embedded = "Report changes in coverage.";
    command.groups[0].captain = { ...authored, briefing: embedded, compiled };
    await assert.rejects(call("a", "orders", { turn: 0, command }), error =>
      error.code === "INVALID_COMMAND" && error.issues?.some(issue => issue.path === "groups[0].captain.compiled"));
    compiled.policyHash = C.policyHash({ ...authored, briefing: embedded });
    const payload = { turn: 0, command: require("./helpers/ship-orders.cjs").continueUnchanged(await call("a"), command) };
    const accepted = await call("a", "orders", payload);
    assert.equal(accepted.ownPending.groups[0].captain.briefing, undefined);
    assert.equal(accepted.ownPending.groups[0].briefing, embedded);
    assert.equal((await call("a", "orders", payload)).submitted, true);
    const hash = require("../json-hash.cjs").hashJSON(payload);
    const receipt = await call("a", "receipt", { action: "orders", turn: 0, hash });
    assert.equal(receipt.hash, hash, "The raw payload still owns its exact receipt.");
    await call("b", "orders", { turn: 0, command: { groups: [] } });
    let next = await call("a");
    for (const deadline = Date.now() + 10000; next.resolving && Date.now() < deadline; next = await call("a"))
      await new Promise(resolve => setTimeout(resolve, 5));
    assert.equal(next.turn, 1);
    assert.equal(next.own[0].captain.program.watch.wakeWhen.length, 12);
    const briefOnly = { groups: [{ shipIds: ["a-1"], briefing }] };
    await assert.rejects(call("a", "validate", { phase: "orders", turn: next.turn, command: briefOnly }), bracket);
    await assert.rejects(call("a", "orders", { turn: next.turn, command: briefOnly }), bracket);
    briefOnly.groups[0].briefing = "Report new bearings.";
    await call("a", "orders", { turn: next.turn, command: briefOnly });
  } finally { await service?.close(); await fs.rm(dir, { recursive: true, force: true }); }
});
test("briefing admission counts both the installed amendment and its original directive", () => {
  const directive = program();
  directive.watch.wakeWhen = [{ id: "one", condition: { type: "text", text: "Notice new bearings." } }];
  const amended = { ...directive, watch: { ...directive.watch,
    wakeWhen: Array.from({ length: 12 }, (_, i) => ({ id: `text-${i}`,
      condition: { type: "text", text: "w".repeat(275) } })) } };
  const ship = { id: "a-1", flight: { mode: "coast" }, systems: {},
    captain: { program: amended, fleetDirective: { program: directive } } };
  const briefing = "界".repeat(1000), group = { shipIds: [ship.id], briefing };
  const { directive: baseline } = require("../play-commands.js").effectiveCaptainDirective(ship, {}, 0);
  const fit = (standing, original) => O.programFit(standing, { directive: { ...baseline, revision: 1, program: original } });
  assert.ok(fit({ ...amended, briefing }, directive).fits, "Adding the brief to only one copy fits.");
  const both = fit({ ...amended, briefing }, { ...directive, briefing });
  const [issue] = O.commandProgramIssues({ groups: [group] }, () => ship);
  assert.equal(issue?.path, "groups[0].briefing");
  assert.deepEqual([issue.actual, issue.budget], [both.issues[0].actual, both.issues[0].budget]);
});
for (const reset of [false, true]) test(`watch admission matches the installed directive after ${reset ? "resetting" : "propagating"} overrides`, () => {
  const Commands = require("../play-commands.js"), w = S.create(1573, 125, { decisionCadence: "fixed-planning" });
  for (const side of ["a", "b"]) {
    const plan = S.initialPlan(side, w.entryBearings[side], w.arrival);
    plan.speed = 0; plan.ships = plan.ships.slice(0, 1);
    plan.ships[0].modules = { drive: 2, laser: 8 };
    S.deploy(w, side, plan);
  }
  const ship = w.ships.find(s => s.side === "a"), shipIds = [ship.id];
  const moduleMissions = Object.fromEntries(ship.inventory.filter(m => m.type === "laser")
    .map(m => [m.id, { enabled: false, mode: "fixed", heading: 1 }]));
  S.applyCommands(w, "a", { groups: [{ shipIds, moduleMissions }] }, { assess: false });
  const captain = { ...C.standingOrders(), reviewSeconds: 300, watch: { options: [],
    wakeWhen: Array.from({ length: 12 }, (_, i) => ({ id: `sized-${i}`,
      condition: { type: "text", text: "w".repeat(reset ? 385 : 355) } })) } };
  const schedule = { period: 12, duty: .5, phase: .1 }, group = { shipIds, captain, briefing: "Report coverage.",
    systems: { laser: { schedule } }, ...(reset ? { resetModuleMissions: ["laser"] } : {}) };
  const command = { groups: [group] }, projected = Commands.effectiveCaptainDirective(ship, group, w.time);
  const expected = O.programFit(projected.program, { directive: projected.directive });
  if (reset) assert.equal(S.validateSubmission(w, "a", command).valid, true);
  else assert.throws(() => S.validateSubmission(w, "a", command), error =>
    error.issues?.[0]?.code === "CAPTAIN_INPUT_LIMIT" && error.issues[0].actual === expected.reviews[0].largestBytes);
  const sandbox = S.clone(w);
  S.applyCommands(sandbox, "a", command, { assess: false });
  const installed = sandbox.ships.find(s => s.id === ship.id).captain;
  assert.deepEqual(installed.fleetDirective.moduleMissions, reset ? {} :
    Object.fromEntries(Object.entries(moduleMissions).map(([id, mission]) => [id, { ...mission, schedule }])));
  assert.deepEqual(installed.fleetDirective, projected.directive);
  const measured = O.programFit(installed.program, { directive: installed.fleetDirective });
  assert.deepEqual(expected.reviews, measured.reviews);
  assert.equal(measured.fits, reset);
});
test("successive laser and shield patches retain the previous module fields, while capture retasks replace them", () => {
  const Commands = require("../play-commands.js"), w = S.create(1573, 125);
  for (const side of ["a", "b"]) {
    const plan = S.initialPlan(side, w.entryBearings[side], w.arrival);
    plan.ships = plan.ships.slice(0, 1); plan.ships[0].modules = { drive: 2, laser: 1, shield: 1, capture: 1 };
    S.deploy(w, side, plan);
  }
  const ship = w.ships.find(s => s.side === "a"), shipIds = [ship.id];
  const id = type => ship.inventory.find(m => m.type === type).id;
  const laser = id("laser"), shield = id("shield"), capture = id("capture");
  const apply = patch => S.applyCommands(w, "a", { groups: [{ shipIds, ...patch }] }, { assess: false });
  apply({ moduleMissions: { [laser]: { enabled: false }, [shield]: { enabled: false } } });
  apply({ moduleMissions: { [laser]: { width: 1 }, [shield]: { width: 1 } } });
  for (const m of ship.inventory.filter(m => [laser, shield].includes(m.id))) {
    assert.equal(m.mission.enabled, false);
    assert.equal(ship.captain.fleetDirective.moduleMissions[m.id].enabled, false);
    assert.equal(ship.captain.fleetDirective.moduleMissions[m.id].width, 1);
  }
  const staged = { phase: "orders", turn: 1, command: { groups: [{ shipIds,
    moduleMissions: { [capture]: { mode: "capture", bodyId: "previous-body" } } }] } };
  const group = Commands.compose(staged, { shipId: ship.id, patch: { moduleMissions: {
    [capture]: { mode: "capture", cargoId: "new-cargo" },
  } } }).command.groups[0];
  assert.deepEqual(group.moduleMissions[capture], { mode: "capture", cargoId: "new-cargo" });
  staged.command.groups[0].moduleMissions[laser] = { enabled: false };
  const reset = Commands.compose(staged, { shipId: ship.id, patch: { moduleMissions: {
    [laser]: { width: 1 },
  }, resetModuleMissions: ["laser"] } }, { own: [ship] }).command.groups[0];
  assert.deepEqual(reset.moduleMissions[laser], { width: 1 });
});
test("effective order rows show the projected authored and live values after resetting a module", () => {
  const Commands = require("../play-commands.js"), ship = { id: "a-1", flight: { mode: "coast" },
    systems: { laser: { enabled: false, width: 2, mode: "auto" } },
    inventory: [{ id: "laser", type: "laser", hp: 1, mission: { enabled: false, width: 2, mode: "fixed" } }],
    captain: { program: C.standingOrders(), fleetDirective: {
      systems: { laser: { enabled: true, width: 2, mode: "auto" } },
      moduleMissions: { laser: { enabled: false, mode: "fixed" } },
    } } };
  const patch = { resetModuleMissions: ["laser"], moduleMissions: { laser: { width: 1 } } };
  const [row] = Commands.effectiveOrderTable(ship, { patch }).rows;
  assert.deepEqual(row.authored, { enabled: true, width: 1, mode: "auto" });
  assert.deepEqual(row.effective, { enabled: false, width: 1, mode: "auto" });
});
test("G16 regression: status says what each captain will do; deliberate deterministic or inert programs are not routing anomalies", async () => {
  const w = world(), f = providers(), a = w.ships[0];
  const protect = { id: "protect", when: "shield-low", shieldBelow: .5, description: "Protect.", orders: { flight: { mode: "evasive", duration: 30 } } };
  install(w, { ...C.standingOrders(), reviewSeconds: 15, responses: [protect] });
  await C.review(w, S, f.runtime);
  assert.equal(C.routingStatus(a).lastReason, "watch-absent", "raw operator routing is unchanged");
  const summary = () => Play.inspect(Play.commander(S.observe(w, "a")), { kind: "officers", id: a.id, facet: "summary" }).data;
  let detail = summary();
  assert.match(detail.policy, /^Standing \(MD-1 \+ Luna\); .*shield<50% → protect$/);
  assert.equal(detail.installed, "deterministic");
  assert.deepEqual(detail.responses, ["protect armed (shield<50%)"]);
  assert.ok(!JSON.stringify(detail).includes("watch-absent"), "a deterministic program by design is not reported as watch-absent");
  assert.match(detail.routing.lastReason, /deterministic reflexes armed.*model watch not configured/);
  install(w, { ...C.standingOrders(), reviewSeconds: 15, watch: { verbs: [], points: [], options: [], wakeWhen: [] } });
  w.time += 30; await C.review(w, S, f.runtime);
  detail = summary();
  assert.match(detail.policy, /^Contact watch \(MD-1 \+ Luna\); watch 0 options, 0 wakes; Decision1 reviews/);
  assert.equal(detail.installed, "watch");
  assert.ok(!JSON.stringify(detail).includes("no-authorized-alternatives"));
  assert.equal(f.calls.choice + f.calls.conversation, 1);
  install(w, { ...C.standingOrders(), reviewSeconds: 15 });
  assert.match(summary().policy, /^Standing \(MD-1 \+ Luna\): material events only/);
  install(w, { ...C.standingOrders(), orders: "Fire at confident enemy tracks.", reviewSeconds: 15 });
  detail = summary();
  assert.match(detail.policy, /prose compilation pending; installed flight, systems and reflexes act now; watch/);
  assert.equal(detail.installed, "watch");
  const orderRow = Play.decisionSituation(Play.commander(S.observe(w, "a"))).ownHulls.rows.find(r => r[0] === a.id);
  assert.match(orderRow.at(-1), /prose compilation pending/);
  const coverage = Play.decisionSituation(Play.commander(S.observe(w, "a"))).captainCoverage;
  assert.equal(coverage.counts.none, 0);
  assert.equal(coverage.counts.md1, 1);
});
test("the first-party watch-absent route is local, but injected callbacks keep durable receipts", async () => {
  const { strategy, calls } = providers();
  for (const trusted of [true, false]) {
    const w = world(), a = w.ships[0], saved = [];
    install(w, { ...C.standingOrders(), reviewSeconds: 15,
      responses: [{ id: "protect", when: "shield-low", shieldBelow: .5, description: "Protect.",
        orders: { flight: { mode: "evasive", duration: 30 } } }] });
    const composed = { ...strategy, maxConcurrentDecisions: 2,
      ...(!trusted ? { decide: (packet, context) => strategy.decide(packet, context) } : {}) };
    const runtime = Object.assign(C.createRuntime({ strategy: composed,
      recordProvider(entries) { saved.push(...entries); } }), { turn: 0 });
    await C.review(w, S, runtime);
    const entry = w.captainLog.find(entry => entry.shipId === a.id);
    assert.equal(entry.routing.reason, "watch-absent");
    assert.equal(entry.decision.kind, "continue");
    if (trusted) {
      assert.equal(entry.requestHash, undefined);
      assert.ok(!saved.some(receipt => receipt.shipId === a.id));
    } else {
      const receipt = saved.find(receipt => receipt.shipId === a.id);
      assert.match(receipt.requestHash, /^[a-f0-9]{64}$/);
    }
  }
  assert.deepEqual(calls, { choice: 0, conversation: 0 });
});
