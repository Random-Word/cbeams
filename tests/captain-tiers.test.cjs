"use strict";
const { replaceDeliveredContacts } = require("./helpers/delivered-contact.cjs");
const test = require("node:test"), assert = require("node:assert/strict");
const S = require("../system-model.js"), C = require("../captain-model.js");
const O = require("../officer-policy.cjs"), Orders = require("../captain-orders.js"), Commands = require("../play-commands.js");
const { flightResponse } = require("../mission-ledger.cjs");
const { shipStage, shipRevise } = require("./helpers/order-tool-input.cjs");

test("captain schema and orders share presets, classification, and exception routing", () => {
  const Schema = require("../captain-schema.js");
  for (const key of ["presets", "deterministicPresets", "quickPresets", "addOnPresets", "presetParams", "presetOrders",
    "defaultOrders", "defaultCaptainOrders", "holdOrders", "reflexOrders", "defaultProgram", "standingOrders",
    "programClass", "programRouting", "needsCompile", "tacticalBriefing"])
    assert.equal(Orders[key], Schema[key], key);
  const online = { conversation: true, choice: true };
  for (const preset of ["extractor-evac", "armed-escort"]) {
    assert.ok(Schema.presets.includes(preset) && Schema.deterministicPresets.includes(preset));
    const policy = { ...Orders.standingOrders(), preset, orders: Schema.presetOrders[preset] };
    assert.equal(Schema.needsCompile(policy), false);
    assert.deepEqual(Schema.programRouting(policy, online),
      { mode: "deterministic", modelEnabled: true, exceptionFallback: true });
    assert.equal(Schema.programClass(policy, online).posture, "Standing (MD-1 + Luna)");
    assert.equal(Schema.programClass(policy, online).modelWakes, true);
  }
  const watch = { ...Orders.standingOrders(), watch: { options: [], wakeWhen: [] } };
  assert.equal(Schema.programClass(watch, online).posture, "Contact watch (MD-1 + Luna)");
  assert.equal(Schema.programRouting(watch, online).mode, "watch-enabled");
  const local = { ...online, deterministicOnly: true };
  assert.deepEqual(Schema.programRouting(watch, local),
    { mode: "deterministic-only", modelEnabled: false, exceptionFallback: false });
  assert.equal(Schema.programClass(watch, local).modelWakes, false);
  const held = { ...watch, mode: "hold" };
  assert.equal(Schema.programClass(held, online).posture, "Hold (commander only)");
  assert.deepEqual(Schema.programRouting(held, online),
    { mode: "hold/no-captain", modelEnabled: false, exceptionFallback: false });
  const ship = { inventory: [], flight: { mode: "coast" } };
  assert.equal(Commands.effectivePolicy({ ...ship, captain: { program: watch },
    officerRouting: { available: online } }).installed.posture, "Contact watch (MD-1 + Luna)");
});

test("authoring normalizes auto mode and validates programs with or without the legacy fallback", () => {
  const ship = { inventory: [] };
  const request = { watch: { options: [], wakeWhen: [] } };
  const program = Orders.compile(request, ship);
  const auto = Orders.compile({ ...request, mode: "auto" }, ship);
  assert.equal(Object.hasOwn(auto, "mode"), false);
  assert.deepEqual(auto, program);
  assert.equal(C.policyHash(auto), C.policyHash(program));
  assert.equal(Orders.compile({ mode: "hold" }, ship).mode, "hold");
  const { fallback, ...withoutFallback } = program;
  assert.equal(fallback, "continue");
  for (const policy of [program, withoutFallback]) {
    Commands.validate(policy, Commands.captain);
    C.validateProgram(policy);
    C.validateProgram({ ...policy, compiled: { id: "a".repeat(64), policyHash: C.policyHash(policy) } });
  }
  assert.throws(() => C.validateProgram({ ...program, fallback: "hold" }), { field: "fallback" });
  assert.throws(() => C.validateProgram({ ...program, deterministicOnly: true }), { field: "deterministicOnly" });
});

test("legacy generated orders remain reflex instructions, not prose briefings", () => {
  const policy = { ...Orders.standingOrders(), preset: "hold-site",
    orders: `${Orders.presetOrders["hold-site"].slice(0, -1)}; no model.` };
  assert.equal(Orders.needsCompile(policy), false);
  assert.equal(Orders.tacticalBriefing(policy), null);
  assert.equal(Orders.tacticalBriefing({ ...policy, orders: "Keep station while escorting the extractor." }),
    "Keep station while escorting the extractor.");
});

test("tactical briefing composes with deterministic presets without compilation or new authority, survives replacement, and stays receiver-local", () => {
  const f = fixture({ modules: { drive: 2, sensor: 1, shield: 1, laser: 1 } }), Play = require("../play-state.js");
  const briefing = "Escort retrieval as a group; range before closing, watch aft, weapons free; withdraw at low reserve.";
  const program = Orders.compile({ preset: "hold-site", briefing }, f.ship);
  const plain = Orders.compile({ preset: "hold-site" }, f.ship);
  assert.deepEqual(program.authority, plain.authority);
  assert.deepEqual(program.responses, plain.responses);
  assert.equal(Orders.needsCompile(program), false);
  Commands.validate({ ships: [f.ship.id], snapshotId: "current", preset: "hold-site", briefing }, Commands.setCaptainOrders);
  S.applyCommands(f.w, "a", { groups: [{ shipIds: [f.ship.id], captain: program }] });
  const packet = C.observation(f.w, S, f.ship);
  assert.equal(packet.fleetDirective.program.briefing, briefing);
  assert.equal(Play.briefing(Play.captain(packet)).mission.briefing, briefing);
  assert.equal(JSON.stringify(S.observe(f.w, "b")).includes(briefing), false);
  const other = f.w.ships.find(s => s.id !== f.ship.id);
  assert.equal(JSON.stringify(C.observation(f.w, S, other)).includes(briefing), false);
  const briefings = Play.captainBriefings(Play.commander(S.observe(f.w, "a")));
  assert.equal(briefings.rows[0].briefing, briefing);
  assert.equal(briefings.missing.count, 0);
  const updated = Orders.compile({ briefing: "Revised intent: retain escort, report gaps." }, f.ship);
  assert.deepEqual(updated, { ...program, briefing: "Revised intent: retain escort, report gaps." });
  assert.equal(Orders.needsCompile(updated), false);
  const readiness = f.ship.captainReview = { time: 0, responses: { cover: { lastFiredAt: 0, readiness: "spent" } } };
  C.assign(f.ship, updated);
  assert.equal(f.ship.captainReview, readiness, "briefing-only edits preserve reflex readiness and clocks");
  assert.equal(Orders.compile({ preset: "range-the-shooter" }, f.ship).briefing, updated.briefing);
  const directive = structuredClone(f.ship.captain.fleetDirective.program);
  f.ship.captain.program.reviewSeconds += 5;
  const amended = Orders.compile({ briefing: "Retain the local amendment and report gaps." }, f.ship);
  C.assign(f.ship, amended);
  assert.equal(f.ship.captain.program.reviewSeconds, directive.reviewSeconds + 5);
  assert.deepEqual(f.ship.captain.fleetDirective.program, { ...directive, briefing: amended.briefing },
    "briefing edits do not promote captain amendments into the commander directive");
  for (const bad of [" ", "x".repeat(1001), 7])
    assert.throws(() => Orders.compile({ preset: "hold-site", briefing: bad }, f.ship), { code: "CAPTAIN_PROGRAM" });
  assert.throws(() => C.validateProgram({ ...program, briefing: " " }), { code: "CAPTAIN_PROGRAM" });
  const granted = structuredClone(packet);
  granted.standingOrders = { ...program, authority: { ...program.authority, amendOrders: true } };
  granted.fleetDirective.program = granted.standingOrders;
  assert.throws(() => C.authorize({ kind: "propose", orders: {
    captain: { ...granted.standingOrders, briefing: "Rewrite the commander's intent" } } }, granted), { code: "CAPTAIN_AUTHORITY" });
});
test("default material-event captain receives briefing-only intent without delegated navigation", async () => {
  const f = defaultFixture(), briefing = "Maintain the local watch and report gaps; ask the commander before leaving.";
  C.assign(f.ship, Orders.compile({ briefing }, f.ship));
  assert.equal(Orders.needsCompile(f.ship.captain.program), false);
  let received;
  f.runtime.strategy = O.officers({
    decision: { id: "stub", version: "1", prepare: ({ states }) => states.next().value,
      async choose() { return { action: { choice: "continue" } }; } },
    conversation: { id: "stub", version: "1", async run({ tools, prompt }) {
      received = JSON.parse(prompt.split("\n")[0]);
      await tools.submit_decision.call({ reason: "Retain the task and report the received fire." });
      return {};
    } },
  });
  await review(f, 0); beam(f, 1, .7); await review(f, 1);
  assert.equal(received.mission.briefing, briefing);
  assert.deepEqual(received.authority.flightModes, []);
});
test("G29 presets grant only their writers, including module edits after narrowing or topology inheritance", () => {
  const f = fixture({ modules: { drive: 2, sensor: 1, shield: 1, laser: 1, capture: 1 } });
  const program = Orders.compile({ preset: ["hold-site", "range-the-shooter"] }, f.ship);
  assert.deepEqual(program.authority.flightModes, []);
  assert.deepEqual(new Set(program.authority.systems), new Set(["shield", "sensor"]));
  assert.equal(program.authority.separate, false);
  assert.equal(program.authority.amendOrders, false);
  assert.equal(program.authoritySource, "preset-scoped");
  C.validateProgram(program);
  const packet = C.observation(f.w, S, f.ship), laser = f.ship.inventory.find(m => m.type === "laser");
  packet.standingOrders = { ...program, authoritySource: "topology-inherited" };
  for (const orders of [{ systems: { laser: { enabled: false } } },
    { moduleMissions: { [laser.id]: { enabled: false } } }, { resetModuleMissions: ["laser"] },
    { flight: { mode: "coast" } }])
    assert.throws(() => C.authorize({ kind: "propose", orders }, packet), { code: "CAPTAIN_AUTHORITY" });
  const narrow = Orders.intersect(program.authority, { ...program.authority, moduleSystems: ["shield"] });
  assert.deepEqual(narrow.moduleSystems, ["shield"]);
  assert.equal(Orders.subset({ ...narrow, moduleSystems: undefined }, program.authority), false);
  for (const change of [{ moduleMissions: { [laser.id]: { enabled: false } } }, { resetModuleMissions: ["laser"] }])
    assert.throws(() => Orders.compile({ preset: "hold-site", authority: program.authority,
      options: [{ id: "forbidden-laser", label: "Not delegated", chooseWhen: "incoming fire", change }] }, f.ship),
    e => e.code === "CAPTAIN_PROGRAM" && /authority.moduleSystems/.test(e.message));
  const cover = Orders.compile({ preset: "sustained-cover", orders: "Face fire and withdraw before reserve exhaustion.",
    params: { allowFlightChange: true } }, f.ship);
  assert.equal(cover.authority.moduleMissions, true, "Shield facing requires explicit module-writer permission.");
  assert.deepEqual(cover.authority.moduleSystems.filter(type => type !== "capture"), ["shield"]);
  assert.throws(() => Orders.compile({ preset: "sustained-cover", orders: cover.orders, params: { allowFlightChange: true },
    authority: { ...cover.authority, moduleMissions: false } }, f.ship), /requires shield and moduleMissions/);
  C.assign(f.ship, program);
  const Play = require("../play-state.js"), view = Play.commander(S.observe(f.w, f.ship.side));
  const line = Play.situation(view).ships.find(s => s.id === f.ship.id).captainAuthority;
  assert.match(line, /flight commander/);
  assert.match(line, /incoming-beams→/);
  assert.match(JSON.stringify(Play.inspect(view, { kind: "ship", id: f.ship.id, facet: "captain-timeline" })), /Auto shield\/sensor/);
  assert.equal(Orders.autonomySummary(f.ship).authority.moduleSystems.includes("laser"), false);
  const choiceProgram = Orders.compile({ orders: "Use shielding when received fire warrants it.",
    authority: program.authority, options: [{ id: "shield-choice", label: "Protect",
      chooseWhen: "Fresh own received fire warrants protection.", change: { systems: { shield: { enabled: true } } } }] }, f.ship);
  assert.match(Orders.autonomySummary(f.ship, choiceProgram).line, /review:shield-choice.*offer shield/);
  assert.match(Orders.autonomySummary(f.ship, { ...choiceProgram, mode: "hold" }).line, /next none$/);
});
test("G29 sensor and laser loss retains authorized in-place defence without discarding delivered allied estimates", async () => {
  const f = fixture({ modules: { drive: 2, sensor: 1, shield: 1, laser: 1 } });
  f.runtime.strategy = C.algorithms;
  C.assign(f.ship, Orders.compile({ preset: ["hold-site", "range-the-shooter"] }, f.ship));
  await review(f, 0);
  for (const m of f.ship.inventory) if (["sensor", "laser"].includes(m.type)) m.hp = 0;
  const relay = { id: "received-ally-range", ownerId: f.ship.id, originId: "a-ally", kind: "track",
    layer: f.ship.layer, x: f.ship.x + 3000, y: f.ship.y, vx: 0, vy: 0,
    epoch: 1, measurementEpoch: 1, observations: 5, positionSigma: 1, velocitySigma: .1 };
  replaceDeliveredContacts(f.w, "a", [relay]);
  beam(f, 1, .6);
  await review(f, 1);
  assert.deepEqual(f.ship.captain.capabilityRecovery.missing, ["sensor", "laser"]);
  assert.equal(f.ship.systems.shield.strategy, "steady", "A destroyed laser clock cannot strand a sync-open shield.");
  assert.equal(f.ship.systems.shield.enabled, true);
  assert.deepEqual(f.w.intel.a.contacts, [relay]);
  const count = f.w.events.filter(e => e.type === "captain-capability-recovery").length;
  await review(f, 2); await review(f, 3);
  assert.equal(f.w.events.filter(e => e.type === "captain-capability-recovery").length, count);
  assert.equal(S.observe(f.w, "b").events.some(e => e.type === "captain-capability-recovery"), false);
});
test("G29 receiver-only return proof cannot borrow joint docking readiness from commander truth", () => {
  const f = fixture({ modules: { drive: 2, sensor: 1 } }), Safety = require("../captain-safety.js");
  const packet = C.observation(f.w, S, f.ship);
  packet.intelligence.friendly = [{ id: "delivered-friend", layer: packet.own.layer, epoch: 0,
    x: packet.own.x + 10, y: packet.own.y, vx: 0, vy: 0 }];
  const saved = { flight: { mode: "rendezvous", shipId: "delivered-friend", startedAt: 0 } };
  const result = Safety.returnPlan(packet, { saved });
  assert.equal(result.forecast.objectiveShipId, "delivered-friend");
  assert.equal(result.forecast.regainedAt, null);
  assert.equal(result.forecast.rendezvous.jointHullCoverage, false);
  assert.equal(result.forecast.rendezvous.status, "unassessed");
  assert.match(result.forecast.rendezvous.basis, /Ask the commander/);
  assert.deepEqual(Safety.returnPlan({ ...packet, hiddenWorld: f.w }, { saved }).forecast, result.forecast);
});
function currentDetails(view, args) {
  const Play = require("../play-state.js"), result = Play.inspect(view, args);
  while (result.next) {
    const page = Play.inspect(view, result.next);
    result.data.push(...page.data); result.next = page.next;
  }
  result.data = result.data.filter(row => !row[0].includes("/ EFFECTIVE ORDER DIFF"));
  return result;
}
test("G23 escape admission compares the retained route, not body clearance or a least-bad rank", () => {
  const packet = { time: 10, own: { x: 0, y: 0, vx: 0, vy: 0, layer: 0, acceleration: .5,
    inventory: [{ id: "own-drive", type: "drive", hp: 100 }] },
    contacts: [{ id: "local", kind: "track", layer: 0, x: 1000, y: 0, vx: -2, vy: 0,
      epoch: 10, measurementEpoch: 10, positionSigma: 1, velocitySigma: .1 }] };
  const escape = { alternatives: [{ heading: Math.PI, seconds: 8 }] }, clear = () => undefined;
  const useful = Orders.resolveEscape(escape, packet, clear);
  assert.ok(useful.flight);
  assert.equal(useful.ranking.exitSeconds, null, "Useful measured relief need not promise leaving nominal weapon range.");
  assert.ok(useful.ranking.admission.netSeparationImprovementKm >= 25);
  const unchanged = { points: [{ time: 10, x: 0, y: 0 }, { time: 138, x: -496, y: 0 }] };
  const sameRoute = () => unchanged;
  sameRoute.standing = () => unchanged;
  const saved = structuredClone(packet), rejected = Orders.resolveEscape(escape, packet, sameRoute);
  assert.equal(rejected.flight, null);
  assert.equal(rejected.blocked.at(-1).reason, "minimum-escape-benefit-not-met");
  assert.deepEqual(packet, saved);
  sameRoute.standing = () => null;
  assert.equal(Orders.resolveEscape(escape, packet, sameRoute).blocked.at(-1).reason, "standing-forecast-unavailable");
  assert.equal(Orders.escapeRank({ mode: "burn", heading: Math.PI, duration: 8 }, packet, null).admission.reason,
    "escape-forecast-unavailable");
  const unknown = structuredClone(packet); delete unknown.contacts[0].positionSigma;
  assert.match(Orders.escapeRank({ mode: "burn", heading: Math.PI, duration: 8 }, unknown).admission.uncertainty,
    /uncertainty is unknown/);
  const fast = structuredClone(packet);
  Object.assign(fast.contacts[0], { vx: -600, positionSigma: .1, velocitySigma: 0 });
  const jink = { points: [{ time: 10, x: 0, y: 0 }, { time: 15, x: 0, y: 30 }, { time: 135, x: 0, y: 0 }] };
  const held = { points: [{ time: 10, x: 0, y: 0 }, { time: 135, x: 0, y: 0 }] };
  const betweenSamples = Orders.escapeRank({ mode: "burn", heading: Math.PI / 2, duration: 5 },
    fast, jink, held, { closingThreat: true }).admission;
  assert.equal(betweenSamples.status, "admitted");
  assert.ok(betweenSamples.closestApproachImprovementKm >= 2, "A delivered fast CPA between samples cannot disappear.");
  packet.contacts[0].measurementEpoch = -100;
  assert.equal(Orders.resolveEscape(escape, packet, clear).flight, null, "A fresh relay cannot freshen the original measurement.");
});
test("G23 an ineffective retreat retains objective flight and permits its in-place protection", async () => {
  const f = fixture({ modules: { drive: 1, shield: 12 } });
  f.runtime.strategy = C.algorithms;
  const before = S.clone(f.ship.flight);
  replaceDeliveredContacts(f.w, "a", [{ id: "local", ownerId: f.ship.id, kind: "track", layer: f.ship.layer,
    x: f.ship.x + 1000, y: f.ship.y, vx: f.ship.vx, vy: f.ship.vy,
    epoch: 0, measurementEpoch: 0, observations: 5, positionSigma: 1, velocitySigma: 0 }]);
  const shield = f.ship.inventory.find(m => m.type === "shield");
  shield.shieldState = { charge: 1, lastHit: 0 };
  C.assign(f.ship, Orders.compile({ responses: [{ id: "tiny-retreat", when: "incoming-beams",
    description: "Protect in place if a short retreat buys no relief.",
    orders: { systems: { shield: { enabled: true } } }, escape: { alternatives: [{ heading: 0, seconds: 1 }] } }] }, f.ship));
  beam(f, 0, 0);
  await review(f, 0);
  assert.deepEqual(f.ship.flight, before);
  assert.equal(f.ship.systems.shield.enabled, true);
  assert.match(JSON.stringify(f.ship.captain.trace), /minimum-escape-benefit-not-met/);
  assert.equal(flightResponse(f.ship, "withdrawal"), undefined);
});
function g18RegressionTests() {
  test("G18 capture defence preserves navigation, capture and unpatched module rotations", async () => {
    const f = fixture({ modules: { drive: 2, capture: 1, sensor: 1, shield: 2, laser: 1 } });
    f.runtime.strategy = C.algorithms;
    const bodyId = f.w.bodies.find(b => b.kind === "moon").id;
    f.ship.layer = 0;
    const body = f.w.bodies.find(b => b.id === bodyId), pose = S.bodyPose(f.w.bodies, bodyId, 0);
    Object.assign(f.ship, { x: pose.x + body.radius + 80, y: pose.y,
      vx: pose.vx, vy: pose.vy + Math.sqrt(body.mu / (body.radius + 80)) });
    S.applyCommands(f.w, f.ship.side, { groups: [{ shipIds: [f.ship.id], flight: { mode: "capture", bodyId } }] }, { assess: false });
    for (const m of f.ship.inventory.filter(m => m.type === "shield"))
      m.mission = { mode: "fixed", heading: 1.2, width: .9, enabled: true, strategy: "cycle",
        schedule: { period: 2, duty: .5, phase: .25 } };
    const before = S.clone(f.ship);
    for (const preset of ["excavate-under-fire", "hold-and-defend"]) {
      const p = Orders.compile({ orders: "Keep excavating; defend in place.", preset }, f.ship);
      assert.ok(!p.watch.options.some(o => o.action?.verb === "evade"));
      assert.ok(!p.responses.some(r => r.orders.flight));
      assert.deepEqual(C.programWarnings(f.ship, p), []);
    }
    const program = Orders.compile({ orders: "Preserve task.", preset: "excavate-under-fire" }, f.ship);
    C.assign(f.ship, program);
    for (const m of f.ship.inventory.filter(m => m.type === "shield")) m.shieldCharge = 1;
    await review(f, 0);
    assert.deepEqual(f.ship.flight, before.flight);
    for (const m of f.ship.inventory) {
      const old = before.inventory.find(x => x.id === m.id);
      if (m.type === "shield") {
        assert.equal(m.mission.heading, old.mission.heading);
        assert.equal(m.mission.width, old.mission.width);
      } else assert.deepEqual(m.mission, old.mission);
    }
    const warningProgram = Orders.compile({ orders: "Leave if necessary.", responses: [{
      id: "evade", when: "damage", description: "Depart.", orders: { flight: { mode: "evasive", duration: 30 } } }] }, f.ship);
    assert.equal(C.programWarnings(f.ship, warningProgram)[0].code, "CAPTAIN_CAPTURE_INTERRUPTION");
    assert.match(C.programWarnings(f.ship, warningProgram)[0].message, /excavation may pause.*coupling resets/);
    const validation = S.validateCommands(f.w, f.ship.side, { groups: [{ shipIds: [f.ship.id], captain: warningProgram }] }, { assess: false });
    assert.ok(validation.warnings.some(w => w.code === "CAPTAIN_CAPTURE_INTERRUPTION"));
    C.assign(f.ship, warningProgram);
    const retained = S.validateCommands(f.w, f.ship.side, { groups: [{ shipIds: [f.ship.id],
      flight: { mode: "capture", bodyId } }] }, { assess: false });
    assert.ok(retained.warnings.some(w => w.code === "CAPTAIN_CAPTURE_INTERRUPTION"), "a new capture task also reviews the retained policy");
  });
  test("G18 sustained cover faces local fire, withdraws on projected reserve, coalesces and optionally resumes", async () => {
    for (const [resume, supersede] of [[true, false], [false, false], [true, true]]) {
      const f = fixture({ modules: { drive: 2, capture: 1, sensor: 1, shield: 2 } });
      f.runtime.strategy = C.algorithms;
      const bodyId = f.w.bodies.find(b => b.kind === "moon").id;
      f.ship.layer = 0;
      const body = f.w.bodies.find(b => b.id === bodyId), pose = S.bodyPose(f.w.bodies, bodyId, 0);
      Object.assign(f.ship, { x: pose.x - body.radius - 80, y: pose.y,
        vx: pose.vx, vy: pose.vy - Math.sqrt(body.mu / (body.radius + 80)) });
      S.applyCommands(f.w, f.ship.side, { groups: [{ shipIds: [f.ship.id], flight: { mode: "capture", bodyId } }] }, { assess: false });
      C.assign(f.ship, Orders.compile({ orders: "Cover, break off before reserve, then return if requested.",
        preset: "sustained-cover", reviewSeconds: 5, params: { shieldFraction: .3, reserveSeconds: 10, clearSeconds: 10, resume, allowFlightChange: true } }, f.ship));
      const at = async (time, fraction, beam = true) => {
        if (beam) f.w.events.push({ type: "combat-light-received", side: f.ship.side, shipId: f.ship.id,
          time, incidenceBearing: 0, incidenceBearingSigma: .01, energy: 1 });
        for (const m of f.ship.inventory.filter(m => m.type === "shield")) m.shieldCharge = fraction * S.SENSOR.shieldCapacity;
        return review(f, time);
      };
      await at(0, 1);
      assert.equal(f.ship.flight.mode, "capture");
      assert.equal(f.ship.inventory.find(m => m.type === "shield").mission.heading, 0);
      await at(5, .8); assert.equal(f.ship.flight.mode, "capture", "12.5s to reserve remains above the 10s threshold");
      await at(10, .5);
      assert.equal(f.ship.flight.mode, "burn", "withdraw before reserve, not only after shield exhaustion");
      assert.ok(Math.abs(f.ship.flight.heading - Math.PI) < 1e-10);
      const started = f.ship.flight.startedAt;
      await at(15, .4); assert.equal(f.ship.flight.startedAt, started, "sustained fire never restarts the withdrawal");
      if (!resume) {
        await at(20, .2); await at(25, .1);
        assert.equal(f.ship.flight.startedAt, started, "return:false also preserves the original flight under sustained fire");
        assert.equal(flightResponse(f.ship, "cover-no-return")?.phase, "withdraw");
        await at(40, .1, false);
        assert.equal(f.ship.flight.startedAt, started, "gunfire clearing does not reinstate the objective");
        assert.equal(flightResponse(f.ship, "cover-no-return"), undefined);
        continue;
      }
      if (supersede) S.applyCommands(f.w, f.ship.side, { groups: [{ shipIds: [f.ship.id], flight: { mode: "coast" } }] }, { assess: false });
      await at(30, .6, false);
      assert.equal(f.ship.flight.mode, supersede ? "coast" : resume ? "capture" : "burn");
    }
  });
  test("C2G3 withdraw-and-return restores the saved capture task with its clocks after quiet+shield or timeout", async () => {
    for (const scenario of ["shield-gate", "timeout", "no-return", "superseded"]) {
      const f = fixture({ modules: { drive: 2, capture: 1, sensor: 1, shield: 2 } });
      f.runtime.strategy = C.algorithms;
      const bodyId = f.w.bodies.find(b => b.kind === "moon").id;
      f.ship.layer = 0;
      const body = f.w.bodies.find(b => b.id === bodyId), pose = S.bodyPose(f.w.bodies, bodyId, 0);
      Object.assign(f.ship, { x: pose.x + body.radius + 80, y: pose.y,
        vx: pose.vx, vy: pose.vy + Math.sqrt(body.mu / (body.radius + 80)) });
      S.applyCommands(f.w, f.ship.side, { groups: [{ shipIds: [f.ship.id], flight: { mode: "capture", bodyId } }] }, { assess: false });
      const captureStarted = f.ship.flight.startedAt;
      const params = { shieldFraction: .3, reserveSeconds: 10, clearSeconds: 10, allowFlightChange: true,
        ...(scenario === "no-return" ? { return: false } : { return: { quietSeconds: 10, shieldAtLeast: .7, maxAwaySeconds: 60 } }) };
      const program = Orders.compile({ orders: "Cover; withdraw before reserve; come back.", preset: "sustained-cover", reviewSeconds: 5, params }, f.ship);
      const cover = program.responses[0].cover;
      assert.equal(cover.resume, false);
      if (scenario === "no-return") assert.equal(cover.return, undefined);
      else assert.deepEqual(cover.return, { quietSeconds: 10, shieldAtLeast: .7, maxAwaySeconds: 60 });
      const until = Commands.effectivePolicy(f.ship, { program }).flight.overrides.find(o => o.id === "sustained-cover").until;
      assert.match(until, scenario === "no-return" ? /departs; no automatic return/ :
        /returns to the saved flight\/task after 10s without received fire and aggregate shield ≥70%, or after 60s away regardless/);
      C.assign(f.ship, program);
      const at = async (time, fraction, beam = true) => {
        if (beam) f.w.events.push({ type: "combat-light-received", side: f.ship.side, shipId: f.ship.id,
          time, incidenceBearing: 0, incidenceBearingSigma: .01, energy: 1 });
        for (const m of f.ship.inventory.filter(m => m.type === "shield")) m.shieldCharge = fraction * S.SENSOR.shieldCapacity;
        return review(f, time);
      };
      await at(0, 1); await at(5, .8); await at(10, .5);
      assert.equal(f.ship.flight.mode, "burn", "withdrawal departs before reserve exhaustion");
      const armed = f.w.events.filter(e => e.type === "captain-return-armed");
      assert.equal(armed.length, scenario === "no-return" ? 0 : 1);
      if (scenario === "no-return") {
        await at(30, .9, false); await at(80, .9, false);
        assert.equal(f.ship.flight.mode, "burn", "return:false never comes back");
        continue;
      }
      assert.match(armed[0].activity.reason, /returns to the saved flight\/task/);
      if (scenario === "superseded") {
        S.applyCommands(f.w, f.ship.side, { groups: [{ shipIds: [f.ship.id], flight: { mode: "coast" } }] }, { assess: false });
        await at(30, .9, false);
        assert.equal(f.ship.flight.mode, "coast");
        const cancelled = f.w.events.filter(e => e.type === "captain-return-cancelled");
        assert.equal(cancelled.length, 1);
        assert.match(cancelled[0].activity.trigger.recovery, /resume-capture/);
        continue;
      }
      if (scenario === "shield-gate") {
        await at(25, .5, false);
        assert.equal(f.ship.flight.mode, "burn", "quiet 15 s but shield below 70%: stay withdrawn");
        await at(30, .8, false);
      } else {
        for (const t of [20, 30, 40, 50, 60]) await at(t, .5);
        assert.equal(f.ship.flight.mode, "burn", "still under fire before maxAwaySeconds");
        await at(70, .5);
      }
      assert.equal(f.ship.flight.mode, "capture", "returned to the saved capture task");
      assert.equal(f.ship.flight.startedAt, captureStarted, "saved flight clocks are restored, not restarted");
      assert.equal(flightResponse(f.ship, "withdrawal"), undefined);
      const latch = f.ship.captainReview.responses["sustained-cover"];
      assert.equal(latch.outcome, "returned");
      const decision = f.w.captainLog.filter(e => e.escapeReturn?.returned).at(-1);
      assert.equal(decision.escapeReturn.returned.reason, scenario === "timeout" ? "timeout" : "quiet");
    }
  });
  test("C2G3 heat-guard drops an overheating emergency flight to rated power in-turn with clocks, or records couldNot", async () => {
    for (const scenario of ["rated", "cool", "no-authority", "coast-fallback"]) {
      const f = fixture({ modules: { drive: 2, capture: 1, shield: 1 } });
      f.runtime.strategy = C.algorithms;
      const bodyId = f.w.bodies.find(b => b.kind === "moon").id;
      f.ship.layer = 0;
      const body = f.w.bodies.find(b => b.id === bodyId), pose = S.bodyPose(f.w.bodies, bodyId, 0);
      Object.assign(f.ship, { x: pose.x + body.radius + 80, y: pose.y, vx: pose.vx, vy: pose.vy + Math.sqrt(body.mu / (body.radius + 80)) });
      S.applyCommands(f.w, f.ship.side, { groups: [{ shipIds: [f.ship.id], flight: { mode: "capture", bodyId, emergencyPower: true } }] }, { assess: false });
      assert.equal(f.ship.flight.emergencyPower, true);
      const started = f.ship.flight.startedAt;
      const narrow = scenario === "no-authority" || scenario === "coast-fallback";
      const guard = { heatAbove: 1, ...(scenario === "coast-fallback" ? { fallback: "coast" } : {}) };
      const program = Orders.compile({ orders: "Keep drives alive.", reviewSeconds: 5, ...(narrow ?
        { preset: "heat-guard", params: guard, authority: { flightModes: ["coast"], systems: ["shield"] } } :
        { preset: ["hold-site", "heat-guard"], params: { "heat-guard": guard } }) }, f.ship);
      assert.ok(program.responses.some(r => r.when === "drive-heat"));
      assert.doesNotThrow(() => Commands.validate(program, Commands.captain));
      C.assign(f.ship, program);
      f.w.turnReport = { sides: Object.fromEntries(["a", "b"].map(side => [side, { counts: {}, ships: {}, notices: [], omittedNotices: 0 }])) };
      await review(f, 0);
      assert.equal(f.ship.flight.emergencyPower, true, "cool drives: emergency flight untouched");
      for (const m of f.ship.inventory.filter(m => m.type === "drive")) m.heat = scenario === "cool" ? .5 : 1.2;
      await review(f, 2);
      if (scenario === "cool") { assert.equal(f.ship.flight.emergencyPower, true); continue; }
      if (scenario === "rated") {
        assert.equal(f.ship.flight.mode, "capture");
        assert.equal(f.ship.flight.emergencyPower, undefined, "re-issued at rated power");
        assert.equal(f.ship.flight.startedAt, started, "flight clocks kept");
        const decided = f.w.events.filter(e => e.type === "captain-decision" && e.activity?.id === "heat-guard");
        assert.equal(decided.length, 1, "attributed captain decision recorded");
        assert.equal(decided[0].activity.source, "response:drive-heat");
        assert.equal(decided[0].activity.trigger.driveHeat.peakHeat, 1.2);
        assert.equal(decided[0].activity.trigger.heatGuard.action, "rated");
        assert.match(decided[0].activity.reason, /rated power/);
        for (const m of f.ship.inventory.filter(m => m.type === "drive")) m.heat = 1.3;
        await review(f, 4);
        assert.equal(f.w.events.filter(e => e.type === "captain-decision" && e.activity?.id === "heat-guard").length, 1, "fires once per episode");
        continue;
      }
      if (scenario === "coast-fallback") {
        assert.equal(f.ship.flight.mode, "coast", "rated capture lacks authority; coast fallback applies");
        continue;
      }
      assert.equal(f.ship.flight.emergencyPower, true, "no authority to re-issue capture: flight retained");
      const blocked = f.w.events.filter(e => e.type === "captain-heat-guard-blocked");
      assert.equal(blocked.length, 1);
      assert.match(blocked[0].activity.trigger.couldNot, /flight-authority:capture/);
      assert.match(blocked[0].activity.trigger.recovery, /emergencyPower/);
      await review(f, 4);
      assert.equal(f.w.events.filter(e => e.type === "captain-heat-guard-blocked").length, 1, "couldNot recorded once per episode");
      // Receipt: trigger → action → result with couldNot reason and recovery, plus the unified owner view, in the compact brief.
      const Play = require("../play-state.js");
      const row = Play.decisionSituation(Play.commander(S.observe(f.w, f.ship.side))).notices.captainActivity.rows.find(x => x.shipId === f.ship.id);
      assert.match(row.couldNot[0], /heat-guard \[drive heat 1\.2 ≥ 1 on emergency flight.*tried rated:flight-authority:capture\].*couldNot: rated:flight-authority:capture\. Recovery: Re-issue the flight without emergencyPower/);
      assert.ok(row.owners.some(line => /^flight: .* · triggers heat-guard drive-heat: fired-awaiting-rearm/.test(line)), JSON.stringify(row.owners));
      const status = Play.inspect(Play.commander(S.observe(f.w, f.ship.side)), { kind: "officers", id: f.ship.id, facet: "summary" });
      assert.ok(JSON.stringify(status).includes("triggers heat-guard drive-heat"), "officers summary lists the per-system owner view");
    }
  });
  test("C2G3 return defaults on capture hulls, labels departures honestly and rejects malformed return specs", () => {
    const cap = fixture({ modules: { drive: 2, capture: 1, shield: 1 } }).ship, free = fixture({ modules: { drive: 2, shield: 1 } }).ship;
    const cover = (ship, params) => Orders.compile({ orders: "Cover.", preset: "sustained-cover", params: { allowFlightChange: true, ...params } }, ship).responses[0].cover;
    assert.deepEqual(cover(cap, {}).return, { quietSeconds: 30, maxAwaySeconds: 300 }, "capture hulls never silently abandon the objective");
    assert.equal(cover(free, {}).return, undefined);
    assert.equal(cover(cap, { return: false }).return, undefined);
    assert.match(Orders.returnLabel(null), /^departs; no automatic return \(add return:/);
    for (const bad of [{ quietSeconds: 1 }, { maxAwaySeconds: 10 }, { shieldAtLeast: 2 }, { shieldBasis: "weakest" }, { quietSeconds: 100, maxAwaySeconds: 60 }]) {
      assert.ok(Orders.returnProblem(bad), JSON.stringify(bad));
      assert.throws(() => cover(cap, { return: bad }), JSON.stringify(bad));
    }
    const schema = Commands.schemas?.captainParameters || null;
    if (schema) assert.ok(JSON.stringify(schema).includes("maxAwaySeconds"));
  });
  test("G18 sustained cover validates named destinations and remembers beams beyond the recent-receipt window", () => {
    const f = fixture({ modules: { drive: 2, shield: 1, capture: 1 } }), Commands = require("../play-commands.js");
    const point = { x: 100, y: 200, vx: 0, vy: 0, layer: 0 }, bodyId = f.w.bodies.find(b => b.kind === "moon").id;
    for (const params of [{ point }, { bodyId }, {}]) {
      const p = Orders.compile({ orders: "Cover then depart.", preset: "sustained-cover", params: { ...params, allowFlightChange: true } }, f.ship);
      assert.doesNotThrow(() => Commands.validate(p, Commands.captain));
      assert.doesNotThrow(() => C.validateProgram(p));
      assert.equal(p.responses[0].cover.withdrawal.mode, params.point ? "waypoint" : params.bodyId ? "orbit" : "burn");
    }
    for (const params of [{ shieldFraction: 0 }, { reserveSeconds: 0 }, { clearSeconds: 601 }, { resume: "yes" }])
      assert.throws(() => Orders.compile({ orders: "Cover.", preset: "sustained-cover", params }, f.ship));
    const response = Orders.compile({ orders: "Cover then resume.", preset: "sustained-cover",
      params: { clearSeconds: 120, resume: true, allowFlightChange: true } }, f.ship).responses[0];
    for (const m of f.ship.inventory.filter(m => m.type === "shield")) m.shieldCharge = .1 * S.SENSOR.shieldCapacity;
    const packet = C.observation(f.w, S, f.ship), state = {};
    packet.own.incomingBeams = { groups: [{ bearing: 0, lastAt: 0 }] };
    assert.equal(Orders.coverOrders(response, packet, state, null).flight.mode, "burn");
    delete packet.own.incomingBeams; packet.time = 70;
    assert.equal(Orders.coverOrders(response, packet, state, null), null, "60-second receipt paging is not threat clearance");
    packet.time = 121;
    assert.deepEqual(response.cover.return, { quietSeconds: 120, maxAwaySeconds: 300 }, "resume:true compiles to an engine-validated return");
    assert.equal(Orders.coverOrders(response, packet, state, null), null, "the captain engine performs the validated return, not the cover machine");
    assert.equal(state.phase, "idle");
  });
  test("G18 fire options require current receiver-local fire-control feasibility", () => {
    const f = fixture({ modules: { drive: 2, sensor: 1, laser: 1 } });
    const program = Orders.compile({ orders: "Fire only on feasible solutions.", options: [
      { id: "fire", label: "Fire", chooseWhen: "In range.", action: { verb: "weapons-free", targets: "contact:local" } },
      { id: "quiet", label: "Hold", chooseWhen: "Otherwise.", action: { verb: "hold-fire" } }] }, f.ship);
    const packet = { time: 0, own: f.ship, bodies: [], contacts: [{
      id: "local", kind: "track", ownerId: f.ship.id, layer: f.ship.layer, x: f.ship.x + 100, y: f.ship.y,
      vx: 0, vy: 0, epoch: 0 }] };
    for (const reason of ["pulse-reach", "ranged-track-required", "target-occluded"]) {
      packet.contacts[0].fireControl = { eligible: false, reasons: [reason] };
      const result = Orders.bindActions(program, packet, () => {});
      assert.deepEqual(result.actions.map(a => a.target), ["quiet"]);
      assert.equal(result.omitted[0].reason, `fire-control:${reason}`);
    }
    packet.contacts[0].fireControl = { eligible: true, reasons: [] };
    assert.deepEqual(Orders.bindActions(program, packet, () => {}).actions.map(a => a.target), ["fire", "quiet"]);
  });
  test("G28 Decision-1 packets explain bearing-only fire blockers like fire status and keep the machine code", () => {
    const P = require("../play-state.js"), f = fixture({ modules: { drive: 2, sensor: 1, laser: 1 } });
    const program = Orders.compile({ orders: "Fire on feasible solutions.", options: [
      { id: "fire", label: "Fire", chooseWhen: "In range.", action: { verb: "weapons-free", targets: "auto" } },
      { id: "quiet", label: "Hold", chooseWhen: "Otherwise.", action: { verb: "hold-fire" } }] }, f.ship);
    C.assign(f.ship, program);
    const packet = { version: 1, ...C.observation(f.w, S, f.ship), standingOrders: f.ship.captain.program, events: [], hpLoss: 0,
      actions: [], alerts: [], urgent: false };
    const bearing = (id, reasons) => ({ id, kind: "bearing", ownerId: f.ship.id, sourceId: f.ship.id, layer: f.ship.layer,
      bearing: .5, bearingSigma: .01, epoch: packet.time, deliveredAt: packet.time, fireControl: { eligible: false, reasons } });
    packet.contacts = [bearing("brg-1", ["ranged-track-required"]), bearing("brg-2", ["ranged-track-required", "target-occluded"])];
    const blockers = O.fireBlockers(packet);
    assert.deepEqual(blockers.map(b => [b.contactId, b.code, b.reason]), [["brg-1", "ranged-track-required", "bearing-only-no-range"]],
      "ranked like fire status: an occluded line of fire leads, so it is not a missing-range blocker");
    const view = { scope: "receiver", source: packet, rules: packet.public?.rules || {},
      time: packet.time, own: [{ ...packet.own, alive: true }], bodies: packet.bodies, contacts: packet.contacts };
    const expected = P.bearingRangeDiagnosis(view, packet.contacts[0], { alliedHardware: false });
    assert.equal(blockers[0].summary, expected.summary);
    assert.deepEqual(blockers[0].recoveries, expected.recoveries);
    assert.match(blockers[0].summary, /no range on a bearing-only track/);
    assert.ok(blockers[0].recoveries.some(r => /outside this hull's information/.test(r)), "captains do not know allied hardware");
    assert.ok(blockers[0].recoveries.some(r => /Closing range/.test(r)));
    assert.ok(!blockers[0].recoveries.some(r => /No allied active ranging/.test(r)));
    const both = O.catalogue(packet).omitted.find(o => o.id === "fire");
    assert.equal(both.reason, "fire-control:ranged-track-required,target-occluded");
    assert.equal(both.blocker, undefined, "the ranked lead is the occluded line of fire, as in fire status");
    packet.contacts = packet.contacts.slice(0, 1);
    const omitted = O.catalogue(packet).omitted.find(o => o.id === "fire");
    assert.equal(omitted.reason, "fire-control:ranged-track-required");
    assert.deepEqual(omitted.blocker, { code: "ranged-track-required", reason: "bearing-only-no-range", contactIds: ["brg-1"], detail: "fireBlockers" });
    const states = [...O.watchStates({ ...packet, actionCatalogue: { offered: [], omitted: [omitted], limit: 64 } }, [])];
    for (const { level, state } of states) {
      assert.equal(state.fireBlockers?.[0]?.code, "ranged-track-required", level);
      assert.equal(state.fireBlockers[0].reason, "bearing-only-no-range", level);
      assert.equal(state.fireBlockers[0].summary, expected.summary, level);
    }
  });
  test("G18 resolved policy separates draft, explicit entries and text compilation with exact patch effects", () => {
    const P = require("../play-state.js"), f = fixture({ modules: { drive: 2, sensor: 1, shield: 1, capture: 1 } });
    const original = Orders.compile({ orders: "Hold.", preset: "hold-and-defend", responses: [{
      id: "quiet", when: "damage", minHpLoss: 3, description: "Quiet.", orders: { systems: { sensor: { active: false } } } }] }, f.ship);
    C.assign(f.ship, original);
    f.ship.captain.program.responses.push({ id: "compiled", when: "shield-low", shieldBelow: .4,
      description: "Cover.", orders: { systems: { shield: { enabled: true } } } });
    const draft = Orders.compile({ orders: "New intent.", preset: "excavate-under-fire" }, f.ship);
    const result = P.inspect(P.commander(S.observe(f.w, "a")), { kind: "officers", id: f.ship.id, facet: "policy-detail" },
      { command: { groups: [{ shipIds: [f.ship.id], captain: draft }] } }).data;
    assert.equal(result.draft.status, "draft-not-installed");
    assert.equal(result.installed.reflexes.find(r => r.id === "quiet").source, "commander/explicit");
    const compiled = result.installed.reflexes.find(r => r.id === "compiled");
    assert.equal(compiled.source, "text-compilation/captain-amendment");
    assert.equal(compiled.shieldBelow, .4);
    assert.equal(compiled.effects.preserved.flight, true);
    assert.equal(compiled.effects.preserved.capture, true);
    assert.ok(compiled.effects.preserved.systems.includes("sensor"));
    assert.equal(result.installed.reflexes.find(r => r.id === "shield-protect").source, "preset:hold-and-defend");
    assert.match(result.installed.md1.options[0].condition.kind, /not-hard-gate/);
    const shieldOption = result.draft.md1.options.find(o => o.id === "shields");
    assert.equal(shieldOption.effects.preserved.flight, true);
    assert.equal(shieldOption.effects.preserved.capture, true);
    assert.ok(!shieldOption.effects.preserved.systems.includes("shield"));
    const { ResultStore } = require("../officer-context.cjs"), store = new ResultStore();
    const publication = store.publish(result);
    assert.ok(Buffer.byteLength(JSON.stringify(publication)) <= 4096);
    if (publication.resultId) {
      const index = result.installed.reflexes.findIndex(r => r.id === "compiled");
      const exact = store.readResult({ resultId: publication.resultId, path: ["installed", "reflexes", String(index), "shieldBelow"] });
      assert.equal(exact.value, .4);
    }
  });
  test("G20 resolved policy traces active, superseded, failed and delayed actions with reasons and times", () => {
    const P = require("../play-state.js"), f = fixture({ modules: { drive: 2, sensor: 1, shield: 1, laser: 1 } });
    C.assign(f.ship, Orders.compile({ orders: "Hold the standoff.", responses: [{ id: "shield-reserve", when: "shield-low", shieldBelow: .65,
      description: "Withdraw.", orders: { systems: { laser: { enabled: false } } } }] }, f.ship));
    const captain = f.ship.captain;
    captain.compilation = { status: "failed", reason: "CAPTAIN_RESPONSE", at: 0, revision: captain.revision };
    f.ship.captainReview = { ...f.ship.captainReview, responses: { "shield-reserve": { at: 531.75, shieldLow: true } } };
    captain.decisions = [{ time: 540, status: "partial", decision: { officer: "captain", kind: "propose" }, partial: { omitted: ["flight"] },
      error: { code: "CAPTAIN_PARTIAL_ORDERS", issues: [{ code: "SURFACE_IMPACT", message: "Anchor flight predicts surface impact." }] } }];
    captain.pending = { orders: { systems: { shield: { enabled: true } } }, entry: { time: 540, thinking: { rounds: 5 } }, applyAt: 565 };
    const view = P.commander(S.observe(f.w, "a"));
    const installed = P.inspect(view, { kind: "officers", id: f.ship.id, facet: "policy-detail" }).data.installed;
    const state = what => installed.actions.find(a => a.what === what);
    assert.deepEqual(pick(state("reflex shield-reserve")), ["active", 531.75]);
    assert.deepEqual(pick(state("text compilation")), ["superseded", 0]);
    assert.equal(installed.compilation.superseded, "explicit-program-active");
    assert.deepEqual(pick(state("captain flight")), ["failed", 540]);
    assert.match(state("captain flight").reason, /SURFACE_IMPACT: Anchor flight predicts surface impact/);
    assert.equal(state("captain systems/modules").state, "applied");
    assert.equal(state("captain systems").until, 565);
    assert.match(installed.trace, /captain flight failed \(SURFACE_IMPACT.*t=540; captain systems\/modules applied.*captain systems delayed.*until t=565/);
    delete captain.pending;
    const policy = P.inspect(view, { kind: "officers", id: f.ship.id, facet: "summary" }).data.policy;
    assert.doesNotMatch(P.inspect(P.commander(S.observe(f.w, "a")), { kind: "officers", id: f.ship.id, facet: "summary" }).data.policy,
      /re-seal set_captain_orders to retry/, "a superseded compile failure is not presented as the current state");
    assert.ok(policy);
    function pick(a) { return [a.state, a.at]; }
  });
  test("G18 captain option forecasts use real range/evidence gates and the complete proposed system patch", () => {
    const f = fixture({ modules: { drive: 2, sensor: 1, laser: 1, shield: 1 } });
    const laser = f.ship.inventory.find(m => m.type === "laser"), shield = f.ship.inventory.find(m => m.type === "shield");
    Object.assign(f.ship.systems.laser, { enabled: true, mode: "track", targetId: "local",
      width: 2 * Math.PI, firePolicy: "standard", maxEvidenceAge: 15 });
    Object.assign(f.ship.systems.shield, { enabled: false });
    laser.mission = S.clone(f.ship.systems.laser); shield.mission = S.clone(f.ship.systems.shield);
    shield.shieldCharge = S.SENSOR.shieldCapacity;
    const program = Orders.compile({ orders: "Use feasible fire.", options: [
      { id: "fire", label: "Fire", chooseWhen: "Feasible.", action: { verb: "weapons-free", targets: "contact:local" } },
      { id: "eliminate", label: "Eliminate", chooseWhen: "Feasible.", change: {
        systems: { laser: { enabled: true, mode: "track", targetId: "local", firePolicy: "eliminate" } } } },
      { id: "shield-fire", label: "Shield and fire", chooseWhen: "Feasible.", change: { systems: {
        laser: { enabled: true, mode: "track", targetId: "local" },
        shield: { enabled: true, mode: "fixed", heading: 0, width: Math.PI, strategy: "steady" } } } },
    ] }, f.ship);
    C.assign(f.ship, program);
    const contact = { id: "local", ownerId: f.ship.id, kind: "track", layer: f.ship.layer,
      x: f.ship.x + 100, y: f.ship.y, vx: 0, vy: 0, epoch: 0, measurementEpoch: 0, deliveredAt: 0,
      observations: 3, positionSigma: .001, velocitySigma: .001 };
    replaceDeliveredContacts(f.w, f.ship.side, [contact]);
    const bind = () => Orders.bindActions(program, C.observation(f.w, S, f.ship), () => {});
    assert.deepEqual(bind().actions.map(a => a.target), ["eliminate", "fire"]);
    assert.equal(bind().omitted.find(o => o.id === "shield-fire").reason, "fire-control:own-active-shield");
    contact.x = f.ship.x + 1e9;
    replaceDeliveredContacts(f.w, f.ship.side, [contact]);
    assert.match(bind().omitted.find(o => o.id === "fire").reason, /pulse-reach/);
    contact.x = f.ship.x + 100; contact.observations = 1;
    replaceDeliveredContacts(f.w, f.ship.side, [contact]);
    assert.match(bind().omitted.find(o => o.id === "fire").reason, /ranged-track-required/);
    contact.observations = 3; contact.measurementEpoch = -9;
    replaceDeliveredContacts(f.w, f.ship.side, [contact]);
    assert.deepEqual(bind().actions.map(a => a.target), ["eliminate"], "standard's 8s cap remains real; elimination uses its actual distinct policy");
    f.w.ships.find(s => s.side !== f.ship.side).x += 1e7;
    assert.deepEqual(bind().actions.map(a => a.target), ["eliminate"], "undelivered enemy truth cannot influence binding");
  });
}
g18RegressionTests();
function c2g7Tests() {
  const withdrawing = scenario => {
    const f = fixture({ modules: { drive: 2, capture: 1, sensor: 1, shield: 2 } });
    f.runtime.strategy = C.algorithms;
    const bodyId = f.w.bodies.find(b => b.kind === "moon").id, body = f.w.bodies.find(b => b.id === bodyId);
    const pose = S.bodyPose(f.w.bodies, bodyId, 0);
    f.ship.layer = 0;
    Object.assign(f.ship, { x: pose.x - body.radius - 80, y: pose.y, vx: pose.vx, vy: pose.vy - Math.sqrt(body.mu / (body.radius + 80)) });
    S.applyCommands(f.w, f.ship.side, { groups: [{ shipIds: [f.ship.id], flight: { mode: "capture", bodyId } }] }, { assess: false });
    // G7: the game ended at 1350 s, so every open-ended return forecast in the last 600 s reached the time limit.
    if (scenario.timeLimit) f.w.rules.timeLimit = 400;
    C.assign(f.ship, Orders.compile({ orders: "Withdraw before exhaustion; come back.", reviewSeconds: 5, responses: [{
      id: "withdraw-before-exhaustion", when: "shield-low", shieldBelow: .5, shieldBasis: "aggregate", description: "Withdraw.", orders: {},
      escape: { alternatives: [{ from: "bearing:incoming", seconds: 30 }, { from: "bearing:incoming", offset: Math.PI / 2, seconds: 30 },
        { heading: Math.PI / 2, seconds: 30 }], sustainSeconds: 60,
        return: { quietSeconds: 10, shieldAtLeast: .6, shieldBasis: "aggregate", maxAwaySeconds: 120 } },
      ...(scenario.whileExtracting ? { whileExtracting: scenario.whileExtracting } : {}) }] }, f.ship));
    if (scenario.extracting) f.ship.extraction = { bodyId, active: true, lastAt: 0, excavation: 400, requiredExcavation: 3600,
      coupling: 240, requiredCoupling: 300, complete: false, blockedByOpposing: false };
    const at = async (time, fraction, beam) => {
      if (beam) f.w.events.push({ type: "combat-light-received", side: f.ship.side, shipId: f.ship.id,
        time, incidenceBearing: 0, incidenceBearingSigma: .01, energy: 1 });
      for (const m of f.ship.inventory.filter(m => m.type === "shield")) m.shieldCharge = fraction * S.SENSOR.shieldCapacity;
      return review(f, time);
    };
    return { f, bodyId, at, captureStarted: f.ship.flight.startedAt };
  };
  test("C2G7 explicit escape return restores the saved capture flight, including within the last 600 s of a timed game", async () => {
    for (const timeLimit of [false, true]) {
      const { f, at, captureStarted } = withdrawing({ timeLimit });
      await at(0, 1, true); await at(5, .4, true);
      assert.equal(f.ship.flight.mode, "burn", "shield-low departs");
      assert.ok(flightResponse(f.ship, "withdrawal"));
      await at(10, .4, true); await at(30, .7, false);
      assert.equal(f.ship.flight.mode, "capture", "the return is not re-resolved into another escape burn");
      assert.equal(f.ship.flight.startedAt, captureStarted, "saved clocks restored");
      assert.equal(f.ship.flightOwner?.kind || "commander", "commander", "the objective flight returns to its owner");
      assert.equal(f.w.events.filter(e => e.type === "captain-return-blocked").length, 0);
      const returned = f.w.captainLog.filter(e => e.escapeReturn?.returned).at(-1);
      assert.equal(returned.escapeReturn.returned.variant, "restore");
    }
  });
  test("C2G7 a blocked return reports every bounded alternative with residuals and a draft suggestion, never submitted", async () => {
    const { f, bodyId, at } = withdrawing({});
    await at(0, 1, true); await at(5, .4, true);
    const escape = S.clone(f.ship.flight);
    for (const m of f.ship.inventory.filter(m => m.type === "capture")) m.hp = 0;
    await at(30, .7, false);
    assert.deepEqual(f.ship.flight, escape, "no flight is submitted for the commander");
    const blocked = f.w.events.filter(e => e.type === "captain-return-blocked");
    assert.equal(blocked.length, 1);
    const trigger = blocked[0].activity.trigger;
    assert.deepEqual(trigger.attempts.map(a => a.variant), ["restore", "restart-guidance", "orbit-then-objective"]);
    assert.ok(trigger.attempts.every(a => a.status === "blocked" && a.reason));
    assert.equal(trigger.geometry.bodyId, bodyId);
    assert.ok(Number.isFinite(trigger.geometry.altitudeKm) && Number.isFinite(trigger.geometry.speedResidualKmS));
    assert.deepEqual(trigger.geometry.limits, { altitudeKm: S.RULES.captureAltitude, speedResidualKmS: S.RULES.captureSpeed });
    assert.deepEqual(trigger.suggestion.patch.flight, { mode: "capture", bodyId });
    assert.equal(trigger.suggestion.status, "suggested-not-submitted");
    const monitor = C.responseState(f.ship.captain.program, f.ship.captainReview, f.ship)[0].monitor.reactions.escapeReturn;
    assert.equal(monitor.status, "blocked");
    assert.equal(monitor.report.attempts.length, 3);
    const trace = f.ship.captain.trace.entries;
    assert.match(trace.findLast(e => e.at === 30 && e.trigger === "return").reason, /return-blocked:restore=/);
    assert.ok(trace.some(e => e.at === 30 && e.id === "capability-recovery"),
      "the blocked-return trace coexists with the capture-hardware loss diagnostic");
    await at(125, .7, false);
    assert.equal(flightResponse(f.ship, "withdrawal"), undefined);
    assert.notEqual(f.ship.flight.mode, "capture", "expiry cannot expose a flight that all return branches rejected");
    assert.ok(f.ship.captain.flightRecovery?.issues.some(i => i.code === "CAPTURE_HARDWARE"));
    const { startedAt, ...hold } = f.ship.flight;
    assert.equal(startedAt, 125);
    assert.doesNotThrow(() => S.validateCommands(f.w, f.ship.side, { groups: [{ shipIds: [f.ship.id], flight: hold }] }, { assess: false }));
    for (const m of f.ship.inventory.filter(m => m.type === "capture")) m.hp = m.maxHp;
    await at(130, .7, false);
    assert.equal(f.ship.flight.startedAt, 125, "repair does not restore the retired objective");
  });
  test("C2G7 whileExtracting:hold keeps an extracting hull on site with shields faced at received fire; ordinary escape still departs", async () => {
    const held = withdrawing({ whileExtracting: "hold", extracting: true });
    await held.at(0, 1, true); await held.at(5, .4, true);
    assert.equal(held.f.ship.flight.mode, "capture", "coupling is kept: no departure");
    assert.equal(held.f.ship.flight.startedAt, held.captureStarted);
    assert.equal(flightResponse(held.f.ship, "withdrawal"), undefined, "nothing to return from");
    assert.ok(held.f.ship.inventory.filter(m => m.type === "shield").every(m => m.mission?.mode === "fixed" && Math.abs(m.mission.heading) < 1e-9),
      "every live shield faces the received bearing");
    assert.match(held.f.ship.captain.trace.entries.at(-1).reason, /Held site .*240\/300 s coupling/);
    // Without site work, or without the option, the same response departs.
    for (const scenario of [{ whileExtracting: "hold" }, { extracting: true }]) {
      const { f, at } = withdrawing(scenario);
      await at(0, 1, true); await at(5, .4, true);
      assert.equal(f.ship.flight.mode, "burn", JSON.stringify(scenario));
    }
    assert.throws(() => C.validateProgram(Orders.compile({ responses: [{ id: "x", when: "damage", description: "x", orders: {}, whileExtracting: "hold" }] }, held.f.ship)),
      /whileExtracting applies to a departing response/);
  });
  test("C2G7 departure warnings price the coupling a departure loses and whether another own extractor keeps the site", () => {
    const { f, bodyId } = withdrawing({ extracting: true });
    const other = { id: "b-9", side: f.ship.side, alive: true, extraction: { bodyId, active: true, coupling: 249.75, complete: false } };
    const foreign = { id: "x-1", side: f.ship.side === "a" ? "b" : "a", alive: true, extraction: { bodyId, active: true, coupling: 100 } };
    const warn = fleet => C.programWarnings(f.ship, f.ship.captain.program, {}, { fleet })
      .find(x => x.code === "CAPTAIN_ESCAPE_ABANDONS_SITE");
    const alone = warn([f.ship, foreign]);
    assert.equal(alone.objectiveCost.couplingLost, 240);
    assert.equal(alone.objectiveCost.siteWorkContinues, false, "an opposing hull is never counted");
    assert.match(alone.message, /240\/300 s coupling lost; no other own extractor/);
    assert.match(alone.recovery, /whileExtracting:'hold'/);
    const covered = warn([f.ship, other, foreign]);
    assert.deepEqual(covered.objectiveCost.otherExtractors, [{ shipId: "b-9", coupling: 249.8 }]);
    assert.match(covered.message, /site work continues with b-9/);
  });
  test("C2G7 an installed departure that cannot move the hull is a must-see warning with the exact fix, a blocked trace and control view", async () => {
    const { f } = withdrawing({});
    const clean = { ...f.ship, inventory: f.ship.inventory.filter(m => m.type !== "capture") };
    const program = Orders.compile({ preset: "evade-on-fire", params: { duration: 8, maxCount: 6 } }, clean);
    const free = C.policyView(f.w, S, clean, program, null, false).control.flightPermissions;
    assert.equal(free[0].status, "permitted");
    assert.match(free[0].allowFlightChange, /not-required/, "the default false flag is not a hidden block without capture hardware");
    assert.equal(C.programWarnings(clean, program).filter(x => x.code === "CAPTAIN_FLIGHT_PERMISSION").length, 0);
    // A merge later puts live capture hardware on the hull: the installed evasion is now inert.
    C.assign(f.ship, program);
    const warning = C.programWarnings(f.ship, program).find(x => x.code === "CAPTAIN_FLIGHT_PERMISSION");
    assert.equal(warning.mustSee, true);
    assert.deepEqual(warning.missing, ["allowFlightChange:true"]);
    assert.deepEqual(warning.correctiveCall.params, { duration: 8, maxCount: 6, allowFlightChange: true });
    assert.equal(warning.correctiveCall.preset, "evade-on-fire");
    f.w.events.push({ type: "combat-light-received", side: f.ship.side, shipId: f.ship.id, time: 5, incidenceBearing: 0, incidenceBearingSigma: .01, energy: 1 });
    await review(f, 0); await review(f, 5);
    assert.equal(f.ship.flight.mode, "capture");
    assert.match(f.ship.captain.trace.entries.at(-1).reason, /evasion-not-permitted:allowFlightChange:true/);
    const control = C.policyView(f.w, S, f.ship, program, null, false).control;
    assert.match(control.mustSee[0], /evade-fire: cannot move \(missing allowFlightChange:true\)/);
    assert.equal(control.recentBlocked.at(-1).id, "evade-fire");
  });
  test("C2G7 hold-site escapeBelow adds a forecast-checked lethal-reserve escape with return, gated by explicit departure permission", async () => {
    const { f, at } = withdrawing({});
    assert.throws(() => Orders.compile({ preset: "hold-site", params: { escapeBelow: .15 } }, f.ship), /allowFlightChange/);
    assert.throws(() => Orders.compile({ preset: "hold-site", params: { escapeBelow: .4 } }, f.ship), /below shieldFraction/);
    assert.throws(() => Orders.compile({ preset: "hold-site", params: { evadeSeconds: 20 } }, f.ship), /only with params.escapeBelow/);
    const program = Orders.compile({ preset: "hold-site", params: { escapeBelow: .15, allowFlightChange: true } }, f.ship);
    assert.equal(program.responses[0].id, "hold-site-escape");
    assert.ok(program.responses[0].escape.return, "capture hulls return to the saved task");
    C.assign(f.ship, program);
    await at(0, 1, true); await at(5, .25, true);
    assert.equal(f.ship.flight.mode, "capture", "bank threshold only shields");
    await at(10, .1, true);
    assert.equal(f.ship.flight.mode, "burn", "lethal reserve departs");
    assert.equal(flightResponse(f.ship, "withdrawal").ownerId, "hold-site-escape");
  });
  test("G39 opt-in bank withdrawal is bounded, provider-free and restores only its saved flight", async () => {
    const { f, at, captureStarted } = withdrawing({});
    const withdrawal = { shieldBelow: .25, shieldBasis: "lowest",
      alternatives: [{ from: "bearing:incoming", seconds: 8 }],
      return: { quietSeconds: 10, maxAwaySeconds: 120 } };
    const request = { preset: "hold-site", params: { withdrawal, allowFlightChange: true } };
    assert.throws(() => Orders.compile({ ...request, params: { withdrawal } }, f.ship), /allowFlightChange/);
    for (const [field, value] of [["shieldBelow", 0], ["shieldBasis", "invented"], ["return", {}],
      ["alternatives", [{ from: "bearing:incoming", seconds: 31 }]]])
      assert.throws(() => Orders.compile({ ...request, params: { ...request.params, withdrawal: { ...withdrawal, [field]: value } } }, f.ship),
        e => e.code === "CAPTAIN_PROGRAM" && e.issues?.[0]?.path?.startsWith(`params.withdrawal.${field}`));
    const program = Orders.compile(request, f.ship);
    C.validateProgram(program);
    Commands.validate(program, Commands.captain);
    assert.equal(program.responses[0].id, "hold-site-withdrawal", "withdrawal precedes system-only hold responses");
    assert.equal(program.responses[0].escape.sustainSeconds, 0);
    assert.equal(program.responses[0].escape.authoredOnly, true);
    assert.deepEqual(program.responses[0].orders, {});
    const rehearsed = Orders.rehearse(program, C.observation(f.w, S, f.ship), f.ship.captainReview)
      .find(r => r.id === "hold-site-withdrawal");
    assert.match(rehearsed.writes, /flight:.*escape.*return/);
    assert.match(rehearsed.preserves, /unnamed systems\/module tasks/);
    C.assign(f.ship, program);
    let providerCalls = 0;
    f.runtime.strategy = { id: "g39-no-provider", version: "1", coreReflexes: true,
      async decide() { providerCalls++; return { kind: "continue" }; } };
    await at(0, 1, false);
    const declined = f.ship.captain.trace.entries.findLast(e => e.id === "hold-site-withdrawal").receipt;
    assert.equal(declined.evidenceAt, 0);
    assert.equal(declined.condition.value, 1);
    assert.deepEqual(declined.chosenFields, []);
    const beforeCalls = providerCalls;
    await at(5, 0, true);
    assert.equal(providerCalls, beforeCalls);
    assert.equal(f.ship.flight.mode, "burn", "a depleted bank qualifies even without a remaining reserve");
    assert.equal(f.ship.flight.duration, 8);
    const applied = f.ship.captain.trace.entries.findLast(e => e.id === "hold-site-withdrawal" && e.status === "applied");
    assert.equal(applied.receipt.evaluatedAt, 5);
    assert.equal(applied.receipt.evidenceAt, 5);
    assert.equal(applied.receipt.condition.value, 0);
    assert.equal(applied.receipt.condition.threshold, .25);
    assert.equal(applied.receipt.condition.basis, "lowest");
    assert.deepEqual(applied.receipt.appliedFields, ["flight"]);
    assert.equal(flightResponse(f.ship, "withdrawal").ownerId, "hold-site-withdrawal");
    const sensor = f.ship.inventory.find(m => m.type === "sensor");
    const laser = f.ship.inventory.find(m => m.type === "laser");
    const patch = { systems: { sensor: { active: false } }, ...(laser ? {
      moduleMissions: { [laser.id]: { enabled: false } } } : {}) };
    S.applyCommands(f.w, f.ship.side, { groups: [{ shipIds: [f.ship.id], ...patch }] }, { assess: false });
    await at(30, .7, false);
    assert.equal(f.ship.flight.mode, "capture");
    assert.equal(f.ship.flight.startedAt, captureStarted);
    if (sensor) assert.equal(f.ship.systems.sensor.active, false);
    if (laser) assert.equal(laser.mission.enabled, false);
    const restored = f.ship.captain.trace.entries.findLast(e => e.status === "resumed" || e.status === "restored");
    assert.equal(restored.receipt.restoration.status, "returned");
  });
  test("G39 withdrawal declines without delivered direction and reports lost propulsion without rewriting the program", async () => {
    const { f, at } = withdrawing({});
    const program = Orders.compile({ preset: "hold-site", params: { allowFlightChange: true,
      withdrawal: { shieldBelow: .25, shieldBasis: "lowest", alternatives: [{ from: "bearing:incoming", seconds: 8 }],
        return: { quietSeconds: 10, maxAwaySeconds: 120 } } } }, f.ship);
    C.assign(f.ship, program);
    await at(0, 1, false); await at(5, 0, false);
    assert.equal(f.ship.flight.mode, "capture", "hidden opposing poses cannot supply a missing received bearing");
    const receipt = f.ship.captain.trace.entries.findLast(e => e.id === "hold-site-withdrawal").receipt;
    assert.equal(receipt.condition.value, 0);
    assert.ok(!receipt.chosenFields.includes("flight"));
    const authored = JSON.stringify(f.ship.captain.program);
    for (const drive of f.ship.inventory.filter(m => m.type === "drive")) drive.hp = 0;
    const Play = require("../play-state.js"), view = Play.commander(S.observe(f.w, f.ship.side));
    let page = Play.inspect(view, { kind: "ship", id: f.ship.id, facet: "captain-timeline" }), rows = [...page.data];
    while (page.next) { page = Play.inspect(view, page.next); rows.push(...page.data); }
    const gate = rows.find(row => row.record === "predicate" && row.id === "hold-site-withdrawal");
    assert.equal(gate.wouldFire, false);
    assert.match(gate.reason, /drive|hardware/);
    assert.equal(JSON.stringify(f.ship.captain.program), authored);
  });
}
c2g7Tests();
function fixture({ compile = true, fail = false, authority, choice = "continue", modules } = {}) {
  const w = S.create(1573, 12, { rulesVersion: 21, decisionCadence: "fixed-planning" });
  for (const side of ["a", "b"]) {
    const plan = S.initialPlan(side, w.entryBearings[side], w.arrival);
    plan.speed = 0; plan.ships = plan.ships.slice(0, 1);
    plan.ships[0].modules = modules || { drive: 2, sensor: 1, capture: 1 };
    S.deploy(w, side, plan);
  }
  const ship = w.ships[0], calls = { watch: 0, captain: 0 }, seen = [];
  const program = Orders.compile({ orders: "Keep sensors off; monitor and avoid danger.", authority }, ship);
  C.assign(ship, program);
  if (!compile) ship.captain.compilation = { status: "compiled", options: 0, wakes: 0 };
  const strategy = O.officers({
    decision: { id: "fake", version: "1",
      prepare({ states, questions }) { seen.push(questions); return states.next().value; },
      async choose({ questions }) {
        calls.watch++;
        return Object.fromEntries(Object.keys(questions).map(k => [k, { choice }]));
      } },
    conversation: { id: "fake", version: "1", async run({ tools, readTools, prompt }) {
      calls.captain++;
      assert.match(prompt, /5 simulated seconds/);
      if (fail) throw C.fail(fail === "invalid" ? "CAPTAIN_PROGRAM" : "CAPTAIN_TIMEOUT", "Synthetic compile failure");
      const read = await Promise.all([tools.situation.call({}), tools.get_rules.call({ topic: "basics" }),
        tools.open_program_editor.call({})]);
      assert.equal(read[0].thinking.rounds, 1);
      assert.equal(read[1].thinking.rounds, 1, "parallel reads are one round");
      await shipRevise(tools, {
        watch: { options: [{ id: "quiet", label: "Quiet", chooseWhen: "Always", change: { systems: { sensor: { active: false } } } }],
          wakeWhen: [{ id: "lost", condition: { type: "flight-failed" } }] },
        responses: [],
      }, readTools);
      await shipStage(tools, { systems: { sensor: { active: false } } });
      await tools.submit_decision.call({ reason: "Compiled the text and disabled active emission." });
      return {};
    } },
  });
  const runtime = Object.assign(C.createRuntime({ strategy }), { turn: 0 });
  return { w, ship, runtime, calls, seen };
}
async function review(f, time) { f.w.time = time; return C.review(f.w, S, f.runtime); }
test("G33 shield activity names the written strategy and retained synchronization owner rather than assuming lasers", async () => {
  const f = fixture({ modules: { drive: 2, shield: 1, sensor: 1 } });
  f.runtime.strategy = C.algorithms;
  S.applyCommands(f.w, "a", { groups: [{ shipIds: [f.ship.id],
    systems: { shield: { strategy: "cycle", syncSystem: "sensor", syncGroupId: "sensor-all" } } }] }, { assess: false });
  C.assign(f.ship, Orders.compile({ responses: [{ id: "shield", when: "orders", description: "Synchronize with the assigned system.",
    orders: { systems: { shield: { strategy: "sync-open" } } } }] }, f.ship));
  await review(f, 0);
  assert.equal(f.ship.systems.shield.syncSystem, "sensor");
  const event = f.w.events.findLast(e => e.type === "captain-decision" && e.shipId === f.ship.id);
  assert.ok(event, JSON.stringify(f.ship.captain.lastDecision));
  assert.equal(event.activity.applied, "systems:shield→sensor-synchronized");
});
test("G33 lateral reflex accepts shieldless drives, requires objective departure/burn authority and names hardware alternatives", () => {
  for (const modules of [{ drive: 2 }, { drive: 2, laser: 1 }, { drive: 2, shield: 1 }]) {
    const f = fixture({ modules }), p = Orders.compile({ preset: "evade-on-fire",
      params: { power: .5, duration: 7, cooldown: 40, maxCount: 2 } }, f.ship);
    C.validateProgram(p);
    require("../play-commands.js").validate(p, require("../play-commands.js").captain);
    assert.ok(!p.watch);
    assert.ok(p.responses.every(r => !r.orders.systems && r.evasion.power === .5));
    assert.ok(Orders.reflexPresets(f.ship).includes("evade-on-fire"));
  }
  const capture = fixture({ modules: { drive: 2, capture: 1 } });
  assert.throws(() => Orders.compile({ preset: "evade-on-fire" }, capture.ship),
    e => e.field === "params.allowFlightChange" && /allowFlightChange:true/.test(e.recovery) && /site/.test(e.message));
  assert.doesNotThrow(() => Orders.compile({ preset: "evade-on-fire", params: { allowFlightChange: true } }, capture.ship));
  assert.throws(() => Orders.compile({ preset: "shield-on-fire" }, capture.ship), e =>
    e.missingHardware === "shield" && e.conditionalPresets.some(p => p.preset === "evade-on-fire" && p.params.allowFlightChange === true) &&
      /Only if site departure/.test(e.recovery));
  const armedCapture = fixture({ modules: { drive: 2, capture: 1, shield: 1 } });
  for (const preset of ["evade-and-shield", "sustained-cover"]) {
    const request = { preset, ...(preset === "sustained-cover" ? { orders: "Withdraw before shield exhaustion." } : {}) };
    assert.throws(() => Orders.compile(request, armedCapture.ship), e => e.field === "params.allowFlightChange" && /site/.test(e.recovery));
    assert.throws(() => Orders.compile({ ...request, params: { allowFlightChange: true },
      authority: { flightModes: [], systems: ["shield"] } }, armedCapture.ship), e => e.field === "authority.flightModes" && /burn/.test(e.message));
  }
  const shieldless = fixture({ modules: { drive: 2, laser: 1 } });
  assert.throws(() => Orders.compile({ preset: "evade-on-fire", authority: { flightModes: [], systems: [] } }, shieldless.ship),
    e => e.field === "authority.flightModes" && /burn/.test(e.message));
  assert.throws(() => Orders.compile({ preset: "hold-site" }, shieldless.ship),
    e => e.missingHardware === "shield" && e.compatiblePresets.includes("evade-on-fire") && /shield/.test(e.issues[0].message));
});
test("G38 split retains authored permissions and responses, reports ineligible branches and gives the reserve default provenance", () => {
  const f = fixture({ modules: { drive: 2, capture: 1, sensor: 1, shield: 1 } });
  const Commands = require("../play-commands.js"), Play = require("../play-state.js");
  C.assign(f.ship, Orders.compile({ preset: "evade-on-fire", params: { allowFlightChange: true },
    authority: { flightModes: ["coast", "burn", "orbit", "capture"], systems: ["sensor", "shield"], moduleMissions: true },
    responses: [{ id: "retain-shields", when: "orders", description: "Keep protective shields enabled.",
      orders: { systems: { shield: { enabled: true } } } }] }, f.ship));
  const owner = { ownerKind: "flight-response", ownerId: "evade-fire", ownerShipId: f.ship.id };
  S.commitMissionFlight(f.ship, S.planMissionFlight(f.ship, { add: { ...owner, purpose: "evasion", startedAt: 0,
    expiry: { kind: "timed-flight", at: 5 }, owner: { kind: "preset", id: owner.ownerId, at: 0 } } },
    { flight: { mode: "burn", heading: 0, power: .2, duration: 5, startedAt: 0 } }), f.w);
  f.ship.captainReview = { time: 0, evasionHistory: { count: 1, startedAt: 0 }, reactions: {} };
  const command = { groups: [], reconfigure: [{ kind: "separate", shipId: f.ship.id, childId: "a-reserve",
    moduleIds: f.ship.inventory.filter(m => m.type === "drive").map(m => m.id) }] };
  const own = S.observe(f.w, "a").own, before = structuredClone(own), projected = Commands.projectTopology(own, command);
  assert.deepEqual(own, before, "client preview does not mutate the installed program");
  const validated = S.validateCommands(f.w, "a", command, { assess: false });
  const notice = validated.warnings.find(row => row.code === "CAPTAIN_TOPOLOGY_AUTHORITY" && row.shipId === f.ship.id);
  assert.deepEqual(notice.removedModes, ["burn", "orbit", "capture"]);
  assert.deepEqual(notice.removedEntries.map(row => row.id), ["evade-fire", "evade-damage"]);
  S.applyCommands(f.w, "a", command, { assess: false });
  const child = f.w.ships.find(ship => ship.id === "a-reserve");
  assert.deepEqual(f.ship.captain.program.authority.flightModes, ["coast", "burn", "orbit", "capture"]);
  assert.deepEqual(f.ship.captain.program.responses.map(row => row.id), ["evade-fire", "evade-damage", "retain-shields"]);
  assert.equal(Orders.liveCoverage(f.ship.captain.program, f.ship).eligible, 1);
  assert.equal(flightResponse(f.ship, "evasion"), undefined);
  assert.equal(f.ship.flightLayers, undefined);
  assert.equal(f.ship.flight.mode, "coast");
  assert.ok(f.ship.captain.trace.entries.some(row => row.id === "evade-fire" && row.status === "cancelled"));
  assert.deepEqual(projected.find(ship => ship.id === f.ship.id).captain.program, f.ship.captain.program);
  assert.equal(child.captain.program.authoritySource, "split-default");
  assert.deepEqual(child.captain.program.authority.flightModes, []);
  assert.deepEqual(child.captain.program.responses, []);
  assert.equal(projected.find(ship => ship.id === child.id).captain.topologyAuthority.inheritedFlightPermission, false);
  assert.throws(() => Orders.validateHardware(f.ship.captain.program, f.ship), e => e.missingHardware === "drive",
    "retaining authored intent is not permission to re-install an impossible program");
  const pruned = Orders.projectAuthority(f.ship.captain.program, f.ship).program;
  assert.doesNotThrow(() => S.validateCommands(f.w, "a", { groups: [{ shipIds: [f.ship.id], captain: pruned }] }, { assess: false }));
  let current = currentDetails(Play.commander(S.observe(f.w, "a")), { kind: "officers", id: f.ship.id, facet: "current" });
  assert.match(current.data[0][2], /burn.*orbit.*capture/);
  current = currentDetails(Play.commander(S.observe(f.w, "a")), { kind: "officers", id: child.id, facet: "current" });
  assert.match(current.data[0][2], /split-default.*no parent departure permission/);
  const explicit = Orders.compile({ preset: "evade-on-fire", authority: { flightModes: ["burn"], systems: [] } }, child);
  assert.equal(explicit.authoritySource, "explicit");
  C.assign(child, explicit);
  assert.equal(child.captain.topologyAuthority, undefined, "an explicit replacement removes the current split notice, retaining history");
});
test("G13 withdrawal trace and CURRENT name missing fire and reserve-margin gates instead of an unexplained nondeparture", async () => {
  const f = fixture({ modules: { drive: 2, shield: 1 } }), Play = require("../play-state.js");
  f.runtime.strategy = C.algorithms;
  C.assign(f.ship, Orders.compile({ preset: "sustained-cover", orders: "Withdraw before reserve exhaustion." }, f.ship));
  await review(f, 0);
  let state = C.responseState(f.ship.captain.program, f.ship.captainReview, f.ship)[0];
  assert.equal(state.monitor.reactions.cover["sustained-cover"].gate.reason, "no-fresh-received-fire");
  let current = currentDetails(Play.commander(S.observe(f.w, "a")), { kind: "officers", id: f.ship.id, facet: "current" });
  assert.match(current.data[0][3], /last gate@0:no-fresh-received-fire/);
  beam(f, 1, 0); await review(f, 1);
  state = C.responseState(f.ship.captain.program, f.ship.captainReview, f.ship)[0];
  const gate = state.monitor.reactions.cover["sustained-cover"].gate;
  assert.equal(gate.reason, "reserve-above-withdrawal-margin");
  assert.ok(gate.reserve > gate.reserveFraction);
  assert.ok(f.ship.captain.trace.entries.some(row => row.inputs?.trigger?.reason === gate.reason));
  current = currentDetails(Play.commander(S.observe(f.w, "a")), { kind: "officers", id: f.ship.id, facet: "current" });
  assert.match(current.data[0][3], /reserve-above-withdrawal-margin/);
});
test("evade-and-shield projects the weakest bank's own drain, not the hull's aggregate drain", async () => {
  const f = fixture({ modules: { drive: 2, laser: 1, shield: 2 } });
  f.runtime.strategy = C.algorithms;
  const body = f.w.bodies.find(b => b.kind === "moon"), pose = S.bodyPose(f.w.bodies, body.id, 0);
  Object.assign(f.ship, { layer: 0, x: pose.x - body.radius - 80, y: pose.y,
    vx: pose.vx, vy: pose.vy - Math.sqrt(body.mu / (body.radius + 80)) });
  S.applyCommands(f.w, f.ship.side, { groups: [{ shipIds: [f.ship.id],
    flight: { mode: "orbit", bodyId: body.id, altitude: 80 } }] }, { assess: false });
  C.assign(f.ship, Orders.compile({ preset: "evade-and-shield", reviewSeconds: 5 }, f.ship));
  const at = async (time, weakest, strongest) => {
    const [weak, strong] = f.ship.inventory.filter(m => m.type === "shield");
    weak.shieldCharge = weakest * S.SENSOR.shieldCapacity;
    strong.shieldCharge = strongest * S.SENSOR.shieldCapacity;
    beam(f, time, 0);
    await review(f, time);
    return f.ship.captainReview.reactions.cover["evade-and-shield"].gate;
  };
  await at(0, .6, 1);
  const stable = await at(5, .6, .75);
  assert.equal(stable.at, 5);
  assert.equal(stable.secondsToReserve, null, "drain in another bank does not threaten this reserve");
  assert.equal(f.ship.flight.mode, "orbit");
  const draining = await at(10, .5, .75);
  assert.equal(draining.reason, "reserve-withdrawal-ready");
  assert.ok(Math.abs(draining.secondsToReserve - 10) < 1e-8);
  assert.equal(f.ship.flight.mode, "burn", "the selected bank can require withdrawal before hull-wide charge would");
});
test("G13 regrouping cannot convert a default cover permission into an authorised capture departure", async () => {
  const f = fixture({ modules: { drive: 2, shield: 1, capture: 1 } }), capture = f.ship.inventory.find(m => m.type === "capture");
  capture.hp = 0;
  const program = Orders.compile({ preset: "sustained-cover", orders: "Withdraw before reserve exhaustion." }, f.ship);
  C.assign(f.ship, program); f.runtime.strategy = C.algorithms;
  capture.hp = 10;
  f.ship.extraction = { bodyId: "planet-1", active: true, coupling: 240, requiredCoupling: 300,
    excavation: 3600, requiredExcavation: 3600 };
  capture.captureState = { extraction: S.clone(f.ship.extraction) };
  for (const module of f.ship.inventory.filter(m => m.type === "shield")) module.shieldCharge = .1 * S.SENSOR.shieldCapacity;
  const flight = S.clone(f.ship.flight);
  const policy = C.policyView(f.w, S, f.ship, program, { captain: program }, true);
  assert.equal(policy.reflexes[0].escape.reason, "flight-not-permitted");
  assert.equal(policy.reflexes[0].departurePreview.objectiveCost.couplingLost, 240);
  await review(f, 0); beam(f, 1, 0); await review(f, 1);
  assert.deepEqual(f.ship.flight, flight);
  assert.equal(f.ship.extraction.coupling, 240);
  assert.ok(f.ship.captain.trace.entries.some(row => row.reason === "site-departure-not-authorised"));
  const current = currentDetails(require("../play-state.js").commander(S.observe(f.w, "a")),
    { kind: "officers", id: f.ship.id, facet: "current" });
  assert.match(current.data[0][3], /site-departure-not-authorised.*departure=blocked \(default, required\)/);
});
test("G33 shieldless skirmish reflex physically burns laterally then restores the prior sequence and clocks", async () => {
  const B = require("../system-battle.js");
  const w = S.create(1001, 8, { rulesVersion: 21, scenario: "skirmish-v2", defenderSide: "a", budget: 125 });
  w.deploymentBudgetPolicy = null;
  for (const side of ["a", "b"]) {
    const plan = S.observe(w, side).plan;
    plan.ships = [{ ...plan.ships[0], modules: { drive: 2, laser: 1, capture: 1 } }];
    S.deploy(w, side, plan);
  }
  for (const [i, ship] of w.ships.entries()) {
    Object.assign(ship, { layer: 2, x: i * 100000, y: 0, vx: 0, vy: 0 });
    S.applyCommands(w, ship.side, { groups: [{ shipIds: [ship.id], systems: { laser: { enabled: false } },
      flight: { mode: "sequence", legs: [{ mode: "coast", duration: 100 }, { mode: "burn", heading: 0, power: .2, duration: 5 }] } }] }, { assess: false });
  }
  const ship = w.ships[0], prior = S.clone(ship.flight), progress = S.clone(ship.flightProgress);
  C.assign(ship, Orders.compile({ preset: "evade-on-fire", params: { power: .5, duration: 5, maxCount: 1, allowFlightChange: true } }, ship));
  const initial = S.clone(w);
  const runtime = Object.assign(C.createRuntime({ strategy: C.algorithms }), { turn: 0 });
  await B.enter(w, S, [w.ships.map(s => s.id)]);
  S.record(w, "combat-light-received", { time: w.time, side: ship.side, shipId: ship.id, incidenceBearing: 0, energy: .1 });
  await B.advance(w, S, 8, runtime);
  assert.ok(Math.abs(ship.vy) > .5, `must change physical lateral velocity, got ${ship.vx},${ship.vy}`);
  assert.ok(Math.abs(ship.vx) < .001, "a bearing on +x must not cause an away/radial burn");
  assert.deepEqual(ship.flight, prior);
  assert.equal(ship.flightProgress.startedAt, progress.startedAt);
  assert.equal(ship.flightProgress.index, progress.index);
  assert.equal(ship.captainReview.evasionHistory.count, 1);
  assert.equal(flightResponse(ship, "evasion"), undefined);
  assert.ok(w.events.some(e => e.type === "captain-decision" && e.activity?.applied === "flight:burn"));
  assert.ok(w.events.some(e => e.type === "captain-decision" && /resume prior flight/.test(e.activity?.reason)));
  await B.enter(initial, S, [initial.ships.map(s => s.id)]);
  S.record(initial, "combat-light-received", { time: initial.time, side: ship.side, shipId: ship.id, incidenceBearing: 0, energy: .1 });
  const replay = Object.assign(C.createRuntime({ entries: S.clone(runtime.entries), replay: true }), { turn: 0 });
  await B.advance(initial, S, 8, replay);
  assert.equal(C.hash(initial), C.hash(w), "provider-free replay retains exact physical velocity, restoration, clocks and reflex count");
});
test("G13 native received beams reach evasion and reserve withdrawal inside the same tactical window, with exact replay", async () => {
  const B = require("../system-battle.js");
  for (const preset of ["evade-on-fire", "sustained-cover"]) {
    const f = fixture({ modules: { drive: 2, sensor: 1, shield: 2, laser: 1, capture: 1 } });
    replaceDeliveredContacts(f.w, "b", [{ id: "aim", ownerId: f.w.ships[1].id, kind: "track", layer: 2,
      x: 0, y: 100, vx: 0, vy: 0, epoch: 0, measurementEpoch: 0, deliveredAt: 0,
      positionSigma: .01, velocitySigma: 0, observations: 4 }]);
    for (const [i, ship] of f.w.ships.entries()) {
      Object.assign(ship, { layer: 2, x: i * 400, y: 100, vx: 0, vy: 0 });
      S.applyCommands(f.w, ship.side, { groups: [{ shipIds: [ship.id], flight: { mode: "coast" }, systems: {
        sensor: { mode: "off", active: false }, laser: { enabled: i === 1, mode: i === 1 ? "track" : "auto", targetId: i === 1 ? "aim" : null },
        shield: { enabled: i === 0, strategy: "steady", width: 2 * Math.PI },
      } }] }, { assess: false });
      C.assign(ship, { ...C.standingOrders(), mode: "hold" });
    }
    const program = Orders.compile({ preset, ...(preset === "sustained-cover" ? { orders: "Withdraw before reserve exhaustion." } : {}),
      params: { allowFlightChange: true, ...(preset === "evade-on-fire" ? { duration: 5, cooldown: 20, maxCount: 1 } : {}) } }, f.ship);
    C.assign(f.ship, program);
    if (preset === "sustained-cover")
      for (const module of f.ship.inventory.filter(m => m.type === "shield")) module.shieldCharge = .3 * S.SENSOR.shieldCapacity;
    const initial = S.clone(f.w);
    const runtime = Object.assign(C.createRuntime({ strategy: C.algorithms }), { turn: 0,
      beforeExecutionReview() {
        const receipts = C.observation(f.w, S, f.ship).own.incomingBeams;
        if (receipts) assert.ok(receipts.groups.every(group => group.lastAt <= f.w.time), "no future receipts reach a captain");
      } });
    await B.enter(f.w, S, [f.w.ships.map(ship => ship.id)]);
    await B.advance(f.w, S, 3, runtime);
    const receipts = f.w.events.filter(event => event.type === "combat-light-received" && event.shipId === f.ship.id);
    assert.ok(receipts.length > 0, JSON.stringify({ preset, time: f.w.time,
      events: f.w.events.filter(row => row.type.startsWith("combat-")).map(row => [row.type, row.shipId, row.reason]) }));
    assert.equal(f.w.incomingLight[f.ship.id].length, receipts.length, "each native receipt is published once");
    const departure = f.w.events.find(event => event.type === "captain-decision" && event.shipId === f.ship.id &&
      event.activity?.applied?.includes("flight:burn"));
    assert.ok(departure, `${preset}: ${JSON.stringify({ time: f.w.time, receipts: receipts.map(row => row.at),
      trace: f.ship.captain.trace.entries.map(row => [row.at, row.id, row.status, row.reason]) })}`);
    assert.ok(departure.time >= receipts[0].at && departure.time < f.w.time);
    if (preset === "evade-on-fire") assert.ok(Math.abs(f.ship.vy) > .1, "the maneuver changes actual motion");
    else assert.ok(f.ship.captain.trace.entries.some(row => row.inputs?.trigger?.reason === "reserve-withdrawal-ready"));
    await B.enter(initial, S, [initial.ships.map(ship => ship.id)]);
    const replay = Object.assign(C.createRuntime({ entries: S.clone(runtime.entries), replay: true }), { turn: 0 });
    await B.advance(initial, S, 3, replay);
    assert.equal(C.hash(initial), C.hash(f.w), `${preset}: replay reproduces receipt timing, actuation and state`);
  }
});
test("G33 evasion uses delivered damage direction, shares cooldown/count, never invents direction and keeps newer orders", async () => {
  const f = fixture({ modules: { drive: 2, laser: 1 } });
  f.runtime.strategy = C.algorithms;
  C.assign(f.ship, Orders.compile({ preset: "evade-on-fire", params: { duration: 5, cooldown: 20, maxCount: 2 } }, f.ship));
  const prior = S.clone(f.ship.flight);
  await review(f, 0);
  replaceDeliveredContacts(f.w, "a", [...f.w.intel.a.contacts, { ownerId: "another-hull", id: "undelivered", kind: "track", layer: 2,
    x: f.ship.x + 1000, y: f.ship.y, vx: 0, vy: 0, epoch: 5 }]);
  f.ship.inventory[0].hp -= 1;
  await review(f, 5);
  assert.deepEqual(f.ship.flight, prior);
  assert.ok(f.w.events.some(e => e.type === "captain-escape-blocked" && /no fresh/.test(e.activity.reason)));
  replaceDeliveredContacts(f.w, "a", [...f.w.intel.a.contacts, { ownerId: f.ship.id, id: "local", kind: "track", layer: 2,
    x: f.ship.x + 1000, y: f.ship.y, vx: 0, vy: 0, epoch: 25 }]);
  f.ship.inventory[0].hp -= 1;
  await review(f, 25);
  assert.equal(f.ship.flight.mode, "burn");
  assert.ok(Math.abs(Math.cos(f.ship.flight.heading)) < 1e-8);
  await review(f, 30);
  assert.deepEqual(f.ship.flight, prior);
  beam(f, 35, 0); await review(f, 35);
  assert.equal(f.ship.captainReview.evasionHistory.count, 1, "beam and damage share cooldown");
  assert.ok(C.responseState(f.ship.captain.program, f.ship.captainReview, f.ship).every(r => r.readiness === "re-arm-pending"),
    "both responses expose their shared cooldown, not an apparently armed beam reflex");
  beam(f, 50, 0); await review(f, 50);
  assert.equal(f.ship.captainReview.evasionHistory.count, 2);
  S.applyCommands(f.w, "a", { groups: [{ shipIds: [f.ship.id], flight: { mode: "burn", heading: .4, power: .2, duration: 100 } }] }, { assess: false });
  const newer = S.clone(f.ship.flight);
  await review(f, 60);
  assert.deepEqual(f.ship.flight, newer, "evasion restore cannot overwrite a newer commander flight");
  beam(f, 90, 0); await review(f, 90);
  assert.deepEqual(f.ship.flight, newer, "count cannot reset just because flight changed");
  assert.equal(f.ship.captainReview.evasionHistory.count, 2);
});
test("G30 default captain cannot invent a flight or separation, but delegated navigation remains available", async () => {
  const f = defaultFixture(), initialFlight = S.clone(f.ship.flight), recorded = [];
  f.runtime.strategy = { id: "g30-unasked-burn", version: "1", capabilities: { conversation: true }, async decide(packet) {
    assert.deepEqual(packet.standingOrders.authority.flightModes, []);
    assert.equal(packet.standingOrders.authority.separate, false);
    assert.equal(packet.standingOrders.authority.moduleMissions, false);
    assert.match(packet.standingOrders.orders, /Navigation is not delegated/);
    assert.throws(() => C.authorize({ kind: "propose", orders: { separations: [] } }, packet), e => e.code === "CAPTAIN_AUTHORITY");
    return { kind: "propose", officer: "captain", orders: { flight: { mode: "burn", heading: 1.8, power: 1, duration: 60 } } };
  } };
  f.runtime.record = async entry => {
    assert.deepEqual(f.ship.flight, initialFlight, "recording precedes any actuation");
    recorded.push(...S.clone(entry));
  };
  await review(f, 0); f.ship.inventory[0].hp -= 1; await review(f, 1);
  assert.deepEqual(f.ship.flight, initialFlight);
  assert.equal(f.ship.captain.lastDecision.error.code, "CAPTAIN_AUTHORITY");
  assert.equal(recorded.at(-1).error.code, "CAPTAIN_AUTHORITY");
  const explicit = Orders.compile({ orders: "Evade received fire when needed." }, f.ship);
  assert.ok(explicit.authority.flightModes.includes("burn"));
});
test("G30/G31 hold-station expands into ordinary flight and keeps laser-linked shields open under pressure without a model", async () => {
  const f = fixture({ modules: { drive: 2, laser: 1, shield: 1 } });
  const body = S.observe(f.w, f.ship.side).bodies.find(b => b.kind === "moon");
  const params = { bodyId: body.id, offset: { x: body.radius + 800, y: 120 }, priority: "nearest" };
  const shield = f.ship.inventory.find(m => m.type === "shield");
  shield.mission = { ...shield.mission, heading: .7, schedule: { period: 4, duty: .5, phase: 1 }, strategy: "cycle" };
  shield.missionOwners = { heading: { kind: "commander", at: 0 }, schedule: { kind: "commander", at: 0 } };
  const program = Orders.compile({ preset: "hold-station", params }, f.ship), patch = Orders.presetPatch("hold-station", params, f.ship);
  assert.equal(Orders.needsCompile(program), false);
  assert.equal(program.watch, undefined);
  assert.deepEqual(patch.flight, { mode: "station", bodyId: params.bodyId, offset: params.offset });
  assert.equal(patch.systems.laser.priority, "nearest"); assert.equal(patch.systems.laser.mode, "auto");
  assert.equal(patch.systems.laser.targetId, null); assert.equal(patch.systems.laser.targetIds, null);
  assert.equal(patch.systems.shield.strategy, "sync-open");
  assert.deepEqual(program.responses, [], "no shield-on-fire closure can obstruct own lasers");
  Object.assign(f.ship, { layer: 0, x: body.x + params.offset.x, y: body.y + params.offset.y, vx: body.vx, vy: body.vy });
  const command = { groups: [{ shipIds: [f.ship.id], ...patch, captain: program }] };
  assert.equal(S.validateCommands(f.w, f.ship.side, command).valid, true);
  S.applyCommands(f.w, f.ship.side, command, { assess: false });
  assert.equal(f.ship.flight.mode, "station");
  assert.equal(f.ship.flight.bodyId, params.bodyId);
  assert.equal(f.ship.systems.laser.priority, "nearest");
  const P = require("../play-state.js");
  const schedules = P.inspect(P.commander(S.observe(f.w, f.ship.side)), { kind: "orders", id: f.ship.id, facet: "schedules" });
  const bank = schedules.data.find(m => m.type === "shield");
  assert.match(bank.owners.strategy.source, /preset:hold-station/);
  assert.equal(bank.owners.schedule.source, undefined, "retained commander schedules are not labelled as preset expansions");
  assert.equal(bank.owners.heading.source, undefined);
  assert.deepEqual(bank.schedule, { period: 4, duty: .5, phase: 1 });
  const friendly = Orders.presetPatch("hold-station", { friendlyId: "a-2", offset: { x: 30, y: 0 } }, f.ship);
  assert.equal(friendly.flight.shipId, "a-2");
  assert.throws(() => Orders.compile({ preset: "hold-station", params: { ...params, friendlyId: "a-2" } }, f.ship), /exactly one/);
  assert.throws(() => Orders.compile({ preset: "hold-station", params: { bodyId: params.bodyId } }, f.ship), /offset/);
  const bare = fixture({ modules: { drive: 2 } }).ship;
  assert.deepEqual(Orders.compile({ preset: "hold-station", params }, bare).responses, []);
  assert.deepEqual(Orders.presetPatch("hold-station", params, bare).systems, {});
  f.runtime.strategy = C.algorithms;
  beam(f, 1, .7); f.ship.inventory[0].hp -= 1;
  await review(f, 5);
  assert.equal(f.ship.systems.shield.strategy, "sync-open");
  assert.equal(shield.mission.strategy, "sync-open");
  assert.equal(f.ship.flight.mode, "station");
  assert.equal(f.calls.captain, 0);
});
test("G30 shield response hysteresis and explicit aggregate recovery re-arm deterministically without repeat nagging", async () => {
  const run = async (rearm, replayEntries) => {
    const f = fixture({ modules: { drive: 2, shield: 3 } }), shields = f.ship.inventory.filter(m => m.type === "shield");
    f.runtime = Object.assign(C.createRuntime({ ...(replayEntries ? { replay: true, entries: replayEntries } : { strategy: C.algorithms }) }), { turn: 0 });
    const response = { id: "protect", when: "shield-low", shieldBelow: .3, shieldBasis: "lowest",
      description: "Protect low banks", orders: { systems: { shield: { enabled: true, strategy: "steady" } } }, ...(rearm ? { rearm } : {}) };
    C.assign(f.ship, Orders.compile({ responses: [response], reviewSeconds: 5 }, f.ship));
    const at = async (time, fractions) => { shields.forEach((m, i) => { m.shieldCharge = fractions[i] * S.SENSOR.shieldCapacity; }); await review(f, time); };
    await at(0, [.1, .1, .1]);
    assert.equal(f.ship.captain.amendments.length, 1);
    assert.equal(C.responseState(f.ship.captain.program, f.ship.captainReview)[0].state, "fired-awaiting-rearm");
    await at(5, rearm?.shieldAtLeast ? [0, 1, 1] : [.31, .31, .31]);
    assert.equal(f.ship.captain.amendments.length, rearm?.shieldAtLeast ? 2 : 1);
    await at(10, rearm?.shieldAtLeast ? [0, 1, 1] : [.36, .36, .36]);
    assert.equal(f.ship.captain.amendments.length, rearm?.shieldAtLeast ? 2 : 1, "no repeat while the recovery predicate stays true");
    await at(15, [.1, .1, .1]);
    assert.equal(f.ship.captain.amendments.length, 2);
    return f;
  };
  await run();
  const original = await run({ shieldAtLeast: .6, shieldBasis: "aggregate" });
  const replay = await run({ shieldAtLeast: .6, shieldBasis: "aggregate" }, S.clone(original.runtime.entries));
  assert.deepEqual(replay.ship.captain, original.ship.captain);
  assert.deepEqual(replay.ship.captainReview, original.ship.captainReview);
});
test("G30 cooldown-only shield response repeats at a finite simulated interval and rejects malformed re-arm gates", async () => {
  const f = fixture({ modules: { drive: 2, shield: 1 } }); f.runtime.strategy = C.algorithms;
  const r = { id: "protect", when: "shield-low", shieldBelow: .3, rearm: { cooldownSeconds: 20 },
    description: "Protect", orders: { systems: { shield: { strategy: "steady" } } } };
  C.assign(f.ship, Orders.compile({ responses: [r], reviewSeconds: 5 }, f.ship));
  f.ship.inventory.find(m => m.type === "shield").shieldCharge = 0;
  for (const time of [0, 5, 15, 19]) await review(f, time);
  assert.equal(f.ship.captain.amendments.length, 1);
  await review(f, 20); assert.equal(f.ship.captain.amendments.length, 2);
  assert.match(C.responseState(f.ship.captain.program, f.ship.captainReview)[0].rearm, /20 s/);
  for (const rearm of [{}, { cooldownSeconds: 0 }, { shieldAtLeast: 2 }, { shieldBasis: "lowest" }, { nonsense: 1 }])
    assert.throws(() => C.validateProgram({ ...C.standingOrders(), responses: [{ ...r, rearm }] }), e =>
      e.issues?.some(i => i.path.startsWith("responses[0].rearm")));
  const bare = fixture({ modules: { drive: 2 } }).ship;
  assert.throws(() => Orders.compile({ responses: [{ ...r, when: "damage", shieldBelow: undefined,
    orders: { flight: { mode: "coast" } }, rearm: { shieldAtLeast: .6 } }] }, bare), e => e.missingHardware === "shield");
});
test("shield-low recovery rearming waits for physical recharge, not a 30s response timer", async () => {
  const f = fixture({ modules: { drive: 2, shield: 1 } }); f.runtime.strategy = C.algorithms;
  const shield = f.ship.inventory.find(m => m.type === "shield");
  shield.shieldCharge = 0; shield.lastHit = 0; f.ship.shieldBank = 0;
  C.assign(f.ship, Orders.compile({ responses: [{ id: "protect", when: "shield-low", shieldBelow: .3,
    rearm: { shieldAtLeast: .6, cooldownSeconds: 30 }, description: "Protect",
    orders: { systems: { shield: { strategy: "steady" } } } }], reviewSeconds: 5 }, f.ship));
  await review(f, 0);
  const state = () => C.responseState(f.ship.captain.program, f.ship.captainReview)[0];
  const stepTo = async at => { S.moveShips(f.w, at - f.w.time); await review(f, at); };
  await stepTo(29); await stepTo(30);
  assert.equal(shield.shieldCharge, 0);
  assert.equal(state().state, "fired-awaiting-rearm");
  await stepTo(35);
  assert.equal(shield.shieldCharge, 60);
  assert.equal(state().state, "fired-awaiting-rearm");
  await stepTo(40);
  assert.equal(shield.shieldCharge, 120);
  assert.equal(state().state, "armed");
});
test("G30 response recovery restores settings independently of a later re-arm cooldown", async () => {
  const f = fixture({ modules: { drive: 2, shield: 1 } }); f.runtime.strategy = C.algorithms;
  const response = { id: "protect", when: "shield-low", shieldBelow: .3, rearm: { cooldownSeconds: 60 },
    description: "Protect", orders: { systems: { shield: { strategy: "steady" } } },
    revert: { afterSeconds: 10, orders: { systems: { shield: { strategy: "cycle", schedule: { period: 4, duty: .5, phase: 0 } } } } } };
  C.assign(f.ship, Orders.compile({ responses: [response], reviewSeconds: 5 }, f.ship));
  f.ship.inventory.find(m => m.type === "shield").shieldCharge = 0;
  await review(f, 0);
  const pending = C.responseState(f.ship.captain.program, f.ship.captainReview, f.ship)[0];
  assert.equal(pending.state, "fired-awaiting-revert"); assert.equal(pending.readiness, "re-arm-pending");
  assert.equal(pending.rearmProgress.cooldownEndsAt, 60);
  const P = require("../play-state.js"), status = P.situation(P.commander(S.observe(f.w, f.ship.side)));
  assert.match(JSON.stringify(status), /60 s after response \(not shield recharge\)/);
  await review(f, 10);
  assert.equal(f.ship.systems.shield.strategy, "cycle");
  assert.equal(C.responseState(f.ship.captain.program, f.ship.captainReview, f.ship)[0].state, "fired-awaiting-rearm");
  await review(f, 20); assert.equal(f.ship.systems.shield.strategy, "cycle");
  await review(f, 60); assert.equal(f.ship.systems.shield.strategy, "steady");
});
test("a flight-only response retains its explicit quiet-period laser order across a clone", async () => {
  const f = fixture({ modules: { drive: 2, laser: 1, shield: 1 } }); f.runtime.strategy = C.algorithms;
  const response = { id: "burn-then-hold", when: "damage", minHpLoss: 1, description: "Burn, then hold fire.",
    orders: { flight: { mode: "burn", heading: 1, power: .2, duration: 3 } },
    revert: { afterSeconds: 5, quiet: "damage", orders: { systems: { laser: { enabled: false } } } } };
  C.assign(f.ship, Orders.compile({ responses: [response], reviewSeconds: 5,
    authority: { flightModes: ["burn"], systems: ["laser"] } }, f.ship));
  await review(f, 0);
  f.ship.inventory.find(m => m.type === "shield").hp -= 2;
  await review(f, 1);
  assert.equal(f.ship.flight.mode, "burn");
  assert.equal(f.ship.systems.laser.enabled, true);
  const before = structuredClone(f.w);
  await review(f, 6);
  assert.equal(f.ship.systems.laser.enabled, false);
  before.time = 6;
  await C.review(before, S, Object.assign(C.createRuntime({ replay: true, entries: f.runtime.entries }), { turn: 0 }));
  assert.deepEqual(before, f.w);
});
test("a captain amendment removing a response retires its outstanding module override", async () => {
  const f = fixture({ modules: { drive: 2, laser: 1, shield: 1 } });
  const response = { id: "damage-hold", when: "damage", minHpLoss: 1, description: "Hold on damage.",
    orders: { systems: { laser: { enabled: false } } }, revert: { afterSeconds: 90, restore: "pre-response" } };
  const program = Orders.compile({ orders: "Use the prepared response.", responses: [response], reviewSeconds: 5,
    authority: { flightModes: [], systems: ["laser"], amendOrders: true } }, f.ship);
  C.assign(f.ship, program);
  f.runtime.strategy = C.algorithms;
  await review(f, 0); f.ship.inventory.find(m => m.type === "shield").hp -= 2;
  await review(f, 1);
  assert.equal(f.ship.systems.laser.enabled, false);
  const next = { ...f.ship.captain.program, responses: [] };
  const packet = { ...C.observation(f.w, S, f.ship), standingOrders: f.ship.captain.program, actions: [] };
  const decision = { kind: "propose", orders: { captain: next } };
  const orders = C.authorize(decision, packet);
  f.w.time = 2;
  C.applyReview(f.w, S, { at: 2, results: [{ ship: f.ship, entry: { decision, strategy: { id: "test" }, status: "decided" }, packet, orders }] });
  assert.deepEqual(f.ship.captain.program.responses, []);
  assert.equal(f.ship.systems.laser.enabled, true);
  assert.equal(require("../mission-ledger.cjs").responseExpiry(f.ship, response.id, f.w), undefined);
});
function defaultFixture(modules = { drive: 2, sensor: 1, shield: 1, capture: 1 }) {
  const f = fixture({ modules });
  f.ship.captain = { program: C.standingOrders(), revision: 0 };
  delete f.ship.captainReview;
  f.runtime.strategy = O.officers({
    decision: { id: "stub", version: "1", prepare: ({ states }) => states.next().value,
      async choose() { f.calls.watch++; return { action: { choice: "continue" } }; } },
    conversation: { id: "stub", version: "1", async run({ tools }) {
      f.calls.captain++;
      await tools.submit_decision.call({ reason: "Own material event reviewed; retain assigned task." });
      return {};
    } },
  });
  f.runtime.defaultCaptains = true;
  return f;
}
test("Luna handles exceptions after ready preset, response and doctrine policies", async () => {
  for (const [label, input] of [
    ["preset", { preset: "hold-site" }],
    ["response", { responses: [{ id: "shield", when: "incoming-beams", description: "Raise shields.",
      orders: { systems: { shield: { strategy: "steady" } } } }] }],
    ["doctrine", { doctrines: [{ id: "keep", source: "(s) => s.hold()" }], doctrine: "keep" }],
  ]) {
    const f = defaultFixture();
    C.assign(f.ship, Orders.compile(input, f.ship));
    await review(f, 0);
    assert.deepEqual(f.calls, { watch: 0, captain: 0 }, label);
    assert.equal(C.routingStatus(f.ship, f.runtime.strategy.capabilities).exceptionFallback, true, label);
    f.ship.flightProgress = { status: "failed" };
    await review(f, 1);
    assert.deepEqual(f.calls, { watch: 0, captain: 1 }, label);
    assert.equal(f.ship.captain.lastDecision.routing.wakeConditions[0].id, "flight-failed");
  }
});
test("Luna stays out of handled reflexes, hold and deterministic-only hulls", async () => {
  for (const posture of ["auto", "hold", "pattern", "offline"]) {
    const f = defaultFixture();
    C.assign(f.ship, Orders.compile({ preset: "hold-site",
      ...(posture === "hold" ? { mode: "hold" } : {}),
      ...(posture === "pattern" ? { watch: { options: [], wakeWhen: [] } } : {}) }, f.ship));
    if (posture === "pattern") f.ship.patternSlot = { instanceId: "fixture", slot: { path: ["escort"] } };
    if (posture === "offline") f.runtime = Object.assign(C.createRuntime({ strategy: C.algorithms }), { turn: 0 });
    await review(f, 0);
    S.record(f.w, "combat-light-received", { side: f.ship.side, shipId: f.ship.id, at: .5,
      incidenceBearing: 0, incidenceBearingSigma: .01, energy: 1 });
    await review(f, 1);
    await review(f, 2);
    assert.deepEqual(f.calls, { watch: 0, captain: 0 }, posture);
    assert.equal(f.ship.captainReview.responses?.["hold-site-fire"]?.flightApplied, false, posture);
    f.ship.flightProgress = { status: "failed" };
    await review(f, 3);
    assert.equal(f.calls.captain, posture === "auto" ? 1 : 0, posture);
    const route = C.routingStatus(f.ship, f.runtime.strategy.capabilities || { choice: false, conversation: false });
    assert.equal(route.exceptionFallback, posture === "auto");
    assert.equal(route.modelEnabled, posture === "auto");
  }
});
test("a new JS doctrine fault is an exception, not an unconditional Luna review", async () => {
  const f = defaultFixture();
  C.assign(f.ship, Orders.compile({ doctrines: [{ id: "bad", source: "(s) => ({ systems: { laser: { enabled: false } } })" }],
    doctrine: "bad", authority: { flightModes: [], systems: [] } }, f.ship));
  await review(f, 0);
  assert.equal(f.ship.captain.doctrineState.error.code, "CAPTAIN_AUTHORITY");
  assert.equal(f.calls.captain, 1);
  assert.equal(f.ship.captain.lastDecision.routing.wakeConditions[0].id, "doctrine-fault");
  await review(f, 60);
  assert.equal(f.calls.captain, 1);
});
test("G28 default delegation preserves hull-auto and module laser intent, even when a model proposes a retarget", async () => {
  const f = defaultFixture({ drive: 2, laser: 2, sensor: 1, shield: 1, capture: 1 });
  const lasers = f.ship.inventory.filter(m => m.type === "laser");
  S.applyCommands(f.w, "a", { groups: [{ shipIds: [f.ship.id], systems: { laser: { mode: "auto" } },
    moduleMissions: { [lasers[1].id]: { mode: "fixed", heading: 1 } } }] }, { assess: false });
  const before = lasers.map(m => Commands.moduleSettings(f.ship, m));
  f.runtime.strategy = { id: "g28-retarget", version: "1", capabilities: { conversation: true }, async decide(packet) {
    assert.ok(!packet.standingOrders.authority.systems.includes("laser"));
    return { kind: "propose", officer: "captain", orders: { systems: { laser: { mode: "track", targetId: "aging" } } } };
  } };
  await review(f, 0); f.ship.inventory[0].hp -= 1; await review(f, 1);
  assert.equal(f.ship.captain.lastDecision.error.code, "CAPTAIN_AUTHORITY");
  assert.deepEqual(lasers.map(m => Commands.moduleSettings(f.ship, m)), before);
  assert.ok(Orders.compile({ orders: "Retarget lasers when delegated." }, f.ship).authority.systems.includes("laser"));
});
test("G28 delegated applied retargets publish original measurement age in the brief and captain timeline", async () => {
  const f = fixture({ modules: { drive: 2, sensor: 1, laser: 1 } });
  f.runtime.strategy = C.algorithms;
  replaceDeliveredContacts(f.w, "a", [{ id: "aging", ownerId: f.ship.id, kind: "track", layer: f.ship.layer,
    x: f.ship.x + 500, y: f.ship.y, vx: 0, vy: 0, epoch: 40, measurementEpoch: 12, deliveredAt: 40,
    observations: 4, positionSigma: 1, velocitySigma: 0 }]);
  C.assign(f.ship, Orders.compile({ responses: [{ id: "retarget", when: "orders", description: "Use delegated target.",
    orders: { systems: { laser: { mode: "track", targetId: "aging" } } } }] }, f.ship));
  C.assign(f.w.ships[1], { ...C.standingOrders(), mode: "hold" });
  const before = S.clone(f.w), recorded = [];
  f.runtime.record = async entries => {
    assert.equal(f.ship.systems.laser.mode, "auto", "the decision is recorded before the accepted retarget");
    recorded.push(...S.clone(entries));
  };
  await review(f, 40);
  const entry = f.ship.captain.trace.entries.find(e => e.retarget);
  assert.equal(entry.retarget.groups[0].targets[0].evidenceAgeSeconds, 28);
  assert.ok(recorded.every(e => !e.retarget), "accepted-write metadata is derived after recording, not an input");
  const replay = { w: before, ship: before.ships[0], runtime: Object.assign(C.createRuntime({
    replay: true, entries: recorded, strategy: C.algorithms }), { turn: 0 }) };
  await review(replay, 40);
  assert.deepEqual(S.clone(replay.w), S.clone(f.w), "replay derives the same checkpoint state and accepted-write metadata without providers");
  const event = f.w.events.findLast(e => e.activity?.retarget);
  const observation = S.observe(f.w, "a"), Play = require("../play-state.js");
  observation.turnReport = { captainActivity: { [f.ship.id]: { entries: [{ at: 40, ...event.activity, status: event.status }], omitted: 0 } } };
  const view = Play.commander(observation), brief = Play.situation(view);
  assert.match(JSON.stringify(brief), /captain laser retarget track: aging \(original evidence age 28s\)/);
  const timeline = Play.inspect(view, { kind: "ship", id: f.ship.id, facet: "captain-timeline" });
  assert.match(JSON.stringify(timeline), /"evidenceAgeSeconds":28/);
});
test("G28 shield synchronization explains sensor group windows and keeps laser pulse synchronization independent", () => {
  const f = fixture({ modules: { drive: 2, sensor: 1, shield: 1 } });
  const command = { groups: [{ shipIds: [f.ship.id],
    systems: { shield: { enabled: true, strategy: "sync-open", syncSystem: "sensor" } } }] };
  assert.throws(() => S.validateCommands(f.w, "a", command, { assess: false }), error =>
    error.issues.some(i => /emission windows/.test(i.message) && i.alternatives.includes("sensor-all") &&
      /laser.*no group ID/i.test(i.recovery)));
  command.groups[0].systems.shield.syncGroupId = "sensor-all";
  assert.doesNotThrow(() => S.validateCommands(f.w, "a", command, { assess: false }));
  delete command.groups[0].systems.shield.syncGroupId;
  command.groups[0].systems.shield.syncSystem = "laser";
  assert.doesNotThrow(() => S.validateCommands(f.w, "a", command, { assess: false }));
});
test("G22 undelegated hull wakes on first own damage, caps/coalesces later wakes, and replays without providers", async () => {
  const f = defaultFixture(), initial = S.clone(f.w);
  f.runtime.wakeLimits = { routine: 1, urgent: 1 };
  await review(f, 0);
  assert.equal(f.calls.captain, 0, "quiet initial hulls do not compile or wake");
  f.ship.inventory[0].hp -= 1;
  await review(f, 1);
  assert.equal(f.calls.captain, 1);
  assert.equal(f.calls.watch, 0, "without standing orders there is nothing for MD-1 to interpret");
  assert.deepEqual(f.ship.captain.lastDecision.routing.wakeConditions.map(c => c.id), ["damage"]);
  f.ship.inventory[0].hp -= 50;
  await review(f, 2);
  assert.equal(f.calls.captain, 1);
  assert.equal(f.ship.captain.coalescedWake.availableAt, 61);
  assert.ok(f.w.events.some(e => e.type === "captain-wake-suppressed"));
  await review(f, 61);
  assert.equal(f.calls.captain, 2);
  const replay = { w: initial, ship: initial.ships[0], runtime: Object.assign(C.createRuntime({
    replay: true, entries: S.clone(f.runtime.entries), recordedStrategy: { defaultCaptains: true },
  }), { turn: 0 }) };
  await review(replay, 0); replay.ship.inventory[0].hp -= 1;
  await review(replay, 1); replay.ship.inventory[0].hp -= 50;
  await review(replay, 2); await review(replay, 61);
  assert.deepEqual(replay.ship.captain, f.ship.captain);
  assert.equal(replay.runtime.consumed.size, f.runtime.entries.length);
});
test("G29 timed-out captain applies nothing, stays must-see and re-wakes freshly after its window", async () => {
  const f = defaultFixture();
  let mode = "hang", deadlines = [];
  f.runtime = Object.assign(C.createRuntime({ strategy: f.runtime.strategy, timeoutMs: 40 }), { turn: 0 });
  f.runtime.strategy = O.officers({
    decision: { id: "stub", version: "1", prepare: ({ states }) => states.next().value, async choose() { return {}; } },
    conversation: { id: "stub", version: "1", async run({ tools }, context) {
      f.calls.captain++; deadlines.push(context.deadlineAt);
      if (mode === "hang") {
        await shipStage(tools, { systems: { shield: { enabled: true } } });
        await new Promise((_, reject) => context.signal.addEventListener("abort", () => reject(C.fail("CAPTAIN_ABORTED", "x"))));
      }
      await tools.submit_decision.call({ reason: "Re-woken after a timeout; retain task." });
      return {};
    } },
  });
  await review(f, 0);
  const flight = S.clone(f.ship.flight), program = S.clone(f.ship.captain.program);
  f.ship.inventory[0].hp -= 1;
  await review(f, 1);
  assert.equal(f.calls.captain, 1);
  assert.ok(Number.isFinite(deadlines[0]) && deadlines[0] > Date.now() - 5000, "the provider receives the wall-clock deadline");
  assert.equal(f.ship.captain.lastDecision.error.code, "CAPTAIN_TIMEOUT");
  assert.deepEqual(f.ship.flight, flight, "staged-but-unsubmitted orders never apply");
  assert.deepEqual(f.ship.captain.program, program);
  assert.equal(f.ship.captain.coalescedWake.availableAt, 61);
  assert.equal(f.ship.captain.coalescedWake.failures, 1);
  assert.ok(f.ship.captain.coalescedWake.conditions.some(c => c.id === "captain-failed"));
  const attention = f.w.events.filter(e => e.type === "captain-attention").at(-1);
  assert.equal(attention.error, "CAPTAIN_TIMEOUT");
  assert.equal(attention.rewakeAt, 61);
  assert.match(attention.recovery, /fresh decision at t>=61/);
  await review(f, 30);
  assert.equal(f.calls.captain, 1, "no automatic retry inside the wake window");
  mode = "ok";
  await review(f, 61);
  assert.equal(f.calls.captain, 2, "the hull is re-eligible, not abandoned");
  assert.ok(f.ship.captain.lastDecision.routing.wakeConditions.some(c => c.id === "captain-failed"));
  assert.equal(f.ship.captain.lastDecision.status, "decided");
  assert.equal(f.ship.captain.coalescedWake, undefined, "a successful wake clears the failure streak");
});
test("G29 repeated captain failures stop automatic re-wakes after three", async () => {
  const f = defaultFixture();
  f.runtime = Object.assign(C.createRuntime({ strategy: O.officers({
    decision: { id: "stub", version: "1", prepare: ({ states }) => states.next().value, async choose() { return {}; } },
    conversation: { id: "stub", version: "1", async run() { f.calls.captain++; throw C.fail("CAPTAIN_TIMEOUT", "slow"); } },
  }), timeoutMs: 1000 }), { turn: 0 });
  await review(f, 0);
  f.ship.inventory[0].hp -= 1;
  for (const t of [1, 61, 121, 181, 241]) await review(f, t);
  assert.equal(f.calls.captain, 3);
  assert.equal(f.ship.captain.coalescedWake, undefined);
  assert.match(f.w.events.filter(e => e.type === "captain-attention").at(-1).recovery, /3 consecutive wakes; automatic re-wake stopped/);
});
test("G29 bounded captain concurrency admits urgent damaged hulls first and starts each budget at admission", async () => {
  const w = S.create(1573, 12, { rulesVersion: 21, decisionCadence: "fixed-planning" });
  for (const side of ["a", "b"]) {
    const plan = S.initialPlan(side, w.entryBearings[side], w.arrival);
    plan.speed = 0; plan.ships = plan.ships.slice(0, 3);
    for (const ship of plan.ships) ship.modules = { drive: 2, sensor: 1, shield: 1 };
    S.deploy(w, side, plan);
  }
  const own = w.ships.filter(s => s.side === "a");
  for (const ship of own) { ship.captain = { program: C.standingOrders(), revision: 0 }; delete ship.captainReview; }
  let active = 0, peak = 0; const order = [];
  const strategy = O.officers({
    decision: { id: "stub", version: "1", prepare: ({ states }) => states.next().value, async choose() { return {}; } },
    conversation: { id: "stub", version: "1", async run({ tools, receiverId }) {
      order.push(JSON.parse(receiverId)); active++; peak = Math.max(peak, active);
      await new Promise(resolve => setTimeout(resolve, 150));
      active--;
      await tools.submit_decision.call({ reason: "ok" });
      return {};
    } },
  });
  const runtime = Object.assign(C.createRuntime({ strategy: { ...strategy, maxConcurrentDecisions: 1 }, timeoutMs: 400 }), { turn: 0 });
  runtime.defaultCaptains = true;
  w.time = 0; await C.review(w, S, runtime);
  own[0].inventory[0].hp -= 1; own[1].inventory[0].hp -= 1; own[2].inventory[0].hp -= 20;
  w.time = 1; await C.review(w, S, runtime);
  assert.equal(peak, 1);
  assert.deepEqual(order.map(r => r[1]), [own[2].id, own[0].id, own[1].id].sort((a, b) => a === own[2].id ? -1 : b === own[2].id ? 1 : a.localeCompare(b)),
    "largest own damage first, then ship ID");
  assert.ok(own.every(s => s.captain.lastDecision.status === "decided"), "queued wakes do not consume their budget while waiting");
  assert.throws(() => C.createRuntime({ strategy: { ...strategy, maxConcurrentDecisions: 0 } }), /maxConcurrentDecisions/);
});
test("G22 default shield and enemy-reach alerts use own hardware and delivered receiver evidence only", async () => {
  for (const event of ["shield", "enemy", "drive"]) {
    const f = defaultFixture();
    await review(f, 0);
    if (event === "shield") f.ship.inventory.find(m => m.type === "shield").shieldCharge = 0;
    if (event === "drive") for (const m of f.ship.inventory.filter(m => m.type === "capture")) m.hp = 0;
    const enemy = f.w.ships.find(s => s.side === "b");
    Object.assign(enemy, { x: f.ship.x + 100, y: f.ship.y, layer: f.ship.layer });
    await review(f, 1);
    if (event === "enemy") {
      assert.equal(f.calls.captain, 0, "hidden nearby enemy truth never wakes a captain");
      require("../fleet-intelligence.js").ensure(f.ship);
      f.ship.receivedIntel.contacts = { local: { id: "local", kind: "track", layer: f.ship.layer,
        x: f.ship.x + 100, y: f.ship.y, vx: 0, vy: 0, epoch: 2 } };
      await review(f, 2);
    }
    assert.equal(f.calls.captain, 1, event);
    assert.ok(f.ship.captain.lastDecision.routing.wakeConditions.some(c =>
      c.id === ({ shield: "shield-low", enemy: "contact-within-reach", drive: "capability-lost" })[event]));
  }
});
test("G26 a default captain woken by received fire gets evidence-derived protective options it can stage", async () => {
  const f = defaultFixture();
  let prompt, staged;
  f.runtime.strategy = O.officers({
    decision: { id: "stub", version: "1", prepare: ({ states }) => states.next().value,
      async choose() { return { action: { choice: "continue" } }; } },
    conversation: { id: "stub", version: "1", async run({ tools, prompt: text }) {
      prompt = text;
      const briefing = JSON.parse(text.split("\n")[0]);
      const face = briefing.protectiveOptions.options.find(o => o.id === "face-shields-incoming");
      staged = face.stage;
      await tools.stage_actions.call(face.stage);
      await tools.submit_decision.call({ reason: "Received fire from the reported bearing; face shields toward it." });
      return {};
    } },
  });
  await review(f, 0);
  beam(f, 1, .7);
  await review(f, 1);
  assert.doesNotMatch(prompt, /default captain: navigation is not delegated/);
  assert.doesNotMatch(prompt, /full own-hull control unless/);
  assert.doesNotMatch(prompt, /authorized contingency applies/);
  const briefing = JSON.parse(prompt.split("\n")[0]);
  assert.deepEqual(briefing.authority.flightModes, []);
  const ids = briefing.protectiveOptions.options.map(o => o.id);
  assert.deepEqual(ids, ["face-shields-incoming"], "no delegated navigation, no laser and no hidden contacts");
  assert.deepEqual(staged, { changes: [{ action: "shield", settings: { enabled: true, mode: "fixed", heading: .7, strategy: "steady" } }] });
  assert.equal(f.ship.captain.lastDecision.decision.kind, "propose");
  await review(f, 1 + C.thinkingRules.secondsPerRound * 2);
  assert.equal(f.ship.systems.shield.mode, "fixed");
  assert.equal(f.ship.systems.shield.heading, .7);
  assert.equal(Orders.needsCompile({ orders: Orders.defaultCaptainOrders }), false);
});
test("G22 explicit hold disables default/model wakes without disabling deterministic reflexes", async () => {
  const f = defaultFixture(), p = { ...C.standingOrders(), mode: "hold", responses: [{
    id: "cover", when: "damage", description: "Raise own shields.", orders: { systems: { shield: { enabled: true } } } }] };
  C.assign(f.ship, p);
  await review(f, 0); f.ship.inventory[0].hp -= 1; await review(f, 1);
  assert.equal(f.calls.captain, 0);
  assert.equal(f.calls.watch, 0);
  assert.equal(f.ship.captain.lastDecision.decision.actionId, "cover");
  assert.equal(C.routingStatus(f.ship, { choice: true, conversation: true }).mode, "hold/no-captain");
  assert.equal(Orders.compile({ mode: "hold" }, f.ship).mode, "hold", "opt-out needs no fabricated prose");
  C.assign(f.ship, { ...p, authority: { ...p.authority, systems: ["shield"] },
    watch: { options: [{ id: "cover", label: "Raise shields", chooseWhen: "Damage",
    change: { systems: { shield: { enabled: true } } } }], wakeWhen: [] } });
  const held = C.policyView(f.w, S, f.ship, f.ship.captain.program);
  assert.equal(held.tiers.md1, false);
  assert.equal(held.tiers.captain, false);
  assert.equal(held.options[0].reason, "explicit-hold");
});
test("G24 default, drafted hold and installed hold have consistent next-window consequences", () => {
  const Play = require("../play-state.js"), f = defaultFixture();
  const observation = S.observe(f.w, "a");
  observation.own[0].officerRouting = C.routingStatus(f.ship, f.runtime.strategy.capabilities);
  const view = Play.commander(observation), captain = Orders.compile({ mode: "hold" }, f.ship);
  const command = { groups: [{ shipIds: [f.ship.id], captain }] };
  const initial = Play.situation(view).captainCoverage;
  assert.match(initial.line, /no reflexes.*no standing orders.*material.*no commander intent/);
  assert.deepEqual(initial.byTier.captainDefault, [f.ship.id]);
  const review = Play.decisionReview(view, command), validated = S.validateCommands(f.w, "a", command, { assess: false });
  assert.equal(review.captainCoverage.counts.held, 1);
  assert.equal(review.captainCoverage.counts.captainDefault, undefined);
  const [now, next] = Play.orderStatus(view, command).rows[0].at(-1).split(" | ");
  assert.match(now, /^installed now: Standing \(MD-1 \+ Luna\)/);
  assert.match(next, /^at boundary \(draft\): Hold \(commander only\)/);
  assert.doesNotMatch(next, /captain-default/);
  assert.deepEqual(review.plan.rows[0].slice(4, 6), ["captain-default", "hold"]);
  assert.match(Play.validationSummary({ ...validated, review }).captainCoverage.line, /hold.*no model wakes/);
  S.applyCommands(f.w, "a", command, { assess: false });
  assert.match(Play.orderStatus(Play.commander(S.observe(f.w, "a"))).rows[0].at(-1), /Hold \(commander only\)/);
  assert.equal(require("../play-commands.js").effectivePolicy(f.ship).installed.mode, "hold/no-captain");
});
test("G25 one classifier: set_captain_orders, validate_draft plan and installed status agree for every captain form", () => {
  const Play = require("../play-state.js"), Commands = require("../play-commands.js");
  const forms = f => {
    const shield = f.ship.inventory.find(m => m.type === "shield").id;
    const responses = [{ id: "cover", when: "damage", description: "Steady shield.", orders: { moduleMissions: { [shield]: { strategy: "steady" } } } }];
    return { hold: [{ mode: "hold" }, "hold"], holdResponses: [{ mode: "hold", responses }, "hold"],
      responses: [{ responses }, "deterministic"], evade: [{ preset: "evade-and-shield", params: { allowFlightChange: true } }, "deterministic"],
      watch: [{ orders: "Raise shields under fire.", authority: { flightModes: [], systems: ["shield"] },
        watch: { options: [{ id: "up", label: "Up", chooseWhen: "Damage", change: { systems: { shield: { enabled: true } } } }], wakeWhen: [] } }, "prose-pending-compile"],
      prose: [{ orders: "Keep sensors off." }, "prose-pending-compile"], default: [null, "captain-default"] };
  };
  for (const name of Object.keys(forms(defaultFixture()))) {
    const f = defaultFixture(), [input, tier] = forms(f)[name];
    const program = input ? Orders.compile(input, f.ship) : C.standingOrders();
    const observe = () => { const o = S.observe(f.w, "a"); o.own[0].officerRouting = C.routingStatus(f.ship, f.runtime.strategy.capabilities); return o; };
    const view = Play.commander(observe()), command = { groups: [{ shipIds: [f.ship.id], captain: program }] };
    const immediate = Play.programSummary(program, { conversation: true, compiler: true });
    assert.equal(immediate.tier, tier, `${name}: set_captain_orders`);
    assert.equal(Play.decisionReview(view, command).plan.rows[0][5].split(" ")[0], tier, `${name}: validate_draft plan`);
    if (name === "hold") assert.doesNotMatch(immediate.policy, /uncompiled prose|validate_draft/);
    S.applyCommands(f.w, "a", command, { assess: false });
    const installed = Play.planSummary(Play.commander(observe())).rows[0][4].split(" ")[0];
    assert.equal(installed, tier, `${name}: installed plan row`);
    assert.equal(Commands.effectivePolicy(observe().own[0]).installed.tier, tier, `${name}: effectivePolicy`);
    // The authoritative world hull knows captain availability only from recorded routing; unknown availability is core.
    assert.equal(C.policyView(f.w, S, f.ship, f.ship.captain.program).tier, name === "default" ? "core" : tier, `${name}: officers policy`);
  }
});
test("G24 exact-module contingencies preserve commander schedules until their own trigger, then retain explicit ownership", async () => {
  for (const when of ["damage", "shield-low", "shield-draining"]) {
    const f = fixture({ modules: { drive: 2, sensor: 1, shield: 2 } }), Commands = require("../play-commands.js");
    const shields = f.ship.inventory.filter(m => m.type === "shield");
    const shield = shields[0], schedule = { period: 2, duty: .5, phase: .25 };
    for (const m of shields) m.mission = { enabled: true, mode: "fixed", heading: 1.2, width: .9, strategy: "cycle", schedule };
    const response = { id: "reserve", when, description: "Steady this bank on the contingency.",
      ...(when === "shield-low" ? { shieldBelow: .3 } : when === "shield-draining" ? { secondsToEmpty: 30 } : {}),
      orders: { moduleMissions: { [shield.id]: { strategy: "steady" } } } };
    const program = Orders.compile({ mode: "hold", responses: [response] }, f.ship);
    const command = { groups: [{ shipIds: [f.ship.id], captain: program }] };
    const validation = S.validateCommands(f.w, "a", command, { assess: false });
    const staged = validation.captainPolicy[0].effective.modules.find(m => m.id === shield.id);
    assert.equal(staged.settings.strategy.owner.kind, "commander");
    assert.equal(staged.settings.strategy.overrides.find(o => o.id === "reserve").until, "a later order replaces this setting; re-arming does not restore it");
    const line = require("../play-state.js").validationSummary(validation, 16384).captainPolicy[0];
    assert.equal(line.ship, f.ship.id);
    assert.equal(line.rows[0][0], "reserve");
    assert.match(line.rows[0][4], /flight\/capture\/clocks/);
    S.applyCommands(f.w, "a", command, { assess: false });
    const original = S.clone(shields.map(m => m.mission));
    await review(f, 0); await review(f, 1);
    assert.deepEqual(shields.map(m => m.mission), original);
    if (when === "damage") f.ship.inventory[0].hp -= 1;
    else for (const m of shields) m.shieldCharge = 0;
    await review(f, 15);
    assert.equal(shield.mission.strategy, "steady", when);
    assert.deepEqual(shields[1].mission, original[1], "the unaddressed bank retains its exact schedule after the trigger too");
    assert.equal(Commands.effectivePolicy(f.ship).modules.find(m => m.id === shield.id).settings.strategy.owner.id, "reserve");
    assert.equal(f.calls.captain, 0);
    assert.equal(f.calls.watch, 0);
  }
});
test("G24 resumed cover restores flight only, never promises restoration of overwritten shield schedules", () => {
  const f = fixture({ modules: { drive: 2, sensor: 1, shield: 1 } }), Commands = require("../play-commands.js");
  const program = Orders.compile({ preset: "evade-and-shield", params: { resume: true, clearSeconds: 30 } }, f.ship);
  const policy = Commands.effectivePolicy(f.ship, { program });
  assert.match(policy.flight.overrides.find(o => o.id === "evade-and-shield").until, /returns to the saved flight\/task after 30s without received fire, or after 300s away regardless/);
  const shield = policy.modules.find(m => m.type === "shield");
  for (const field of ["heading", "strategy"])
    assert.equal(shield.settings[field].overrides.find(o => o.id === "evade-and-shield").until,
      "a later order replaces this setting; re-arming does not restore it");
});
test("G25 the documented instant contingency validates, installs as real orders and fires only on its trigger", async () => {
  const Play = require("../play-state.js"), Commands = require("../play-commands.js"), Gate = require("../skirmish-captain-gate.cjs");
  const f = fixture({ modules: { drive: 2, sensor: 1, shield: 2 } });
  const tools = require("../order-tool-registry.cjs").planning({ advanced: true });
  const rules = Play.rules(Play.commander(S.observe(f.w, "a")), "officers", require("../tool-recovery.cjs").forRegistry(tools));
  const { tool, arguments: args } = S.clone(rules.contingency.example);
  assert.equal(tool, "edit_program");
  assert.equal(args.program.mode, undefined, "the documented contingency is not an explicit hold");
  args.hulls = [f.ship.id];
  const shields = f.ship.inventory.filter(m => m.type === "shield"), shield = shields[0], schedule = { period: 2, duty: .5, phase: .25 };
  for (const m of shields) m.mission = { enabled: true, mode: "fixed", heading: 1.2, width: .9, strategy: "cycle", schedule };
  args.program.responses[0].orders.moduleMissions[0].moduleId = shield.id;
  const decoded = tools[tool].decode(args);
  Commands.validate(decoded, Commands.setCaptainOrders);
  const { ships, snapshotId, ...input } = decoded, program = Orders.compile(input, f.ship);
  assert.equal(Orders.programClass(program).tier, "deterministic");
  assert.equal(Orders.needsCompile(program), false);
  assert.equal(program.watch, undefined);
  assert.equal(Gate.specified(program), true, "the captain-orders gate counts it as real orders");
  const command = { groups: [{ shipIds: [f.ship.id], captain: program }] };
  const validation = S.validateCommands(f.w, "a", command, { assess: false });
  const reflex = validation.captainPolicy[0].reflexes[0];
  assert.deepEqual(reflex.gate, { kind: "predicate", shieldBelow: .3 });
  assert.deepEqual(reflex.footprint.takes, [`${shield.id}(shield).strategy`]);
  assert.ok(reflex.footprint.leaves.includes("flight") && reflex.footprint.leaves.includes("capture"));
  assert.ok(reflex.footprint.leaves.some(x => x.includes(shields[1].id)), "the other bank's schedule is left untouched");
  const line = Play.validationSummary(validation).captainPolicy[0];
  assert.equal(line.rows[0][0], "reserve");
  assert.match(line.rows[0][1], /shield-low/);
  assert.match(line.rows[0][4], /flight\/capture\/clocks/);
  S.applyCommands(f.w, "a", command, { assess: false });
  const original = S.clone(shields.map(m => m.mission));
  await review(f, 0); await review(f, 1);
  assert.deepEqual(shields.map(m => m.mission), original, "nothing changes before the trigger");
  f.ship.inventory[0].hp -= 1;
  await review(f, 8);
  assert.deepEqual(shields.map(m => m.mission), original, "an unrelated trigger (damage) does not fire it");
  for (const m of shields) m.shieldCharge = 0;
  await review(f, 15);
  assert.equal(shield.mission.strategy, "steady");
  assert.deepEqual(shields[1].mission, original[1]);
  assert.equal(f.calls.captain, 1, "unhandled damage wakes Luna; the handled reserve crossing does not");
  assert.equal(f.calls.watch, 0);
  assert.match(Commands.captain.description, /Reflexes run without model calls\. MD-1 reviews material events.*mode:'hold'/);
  assert.match(Commands.captain.properties.responses.items.description, /when its trigger fires.*reflex-only program/);
  const coverage = Play.situation(Play.commander(S.observe(defaultFixture().w, "a"))).captainCoverage;
  assert.equal(coverage.reflexExample, undefined, "Static recipes belong in focused officer rules.");
});
test("G22 boundary situations show default/held coverage and pending versus installed compile confirmation per hull", async () => {
  const Play = require("../play-state.js"), f = defaultFixture();
  const observed = () => {
    const observation = S.observe(f.w, "a");
    observation.own[0].officerRouting = C.routingStatus(f.ship, f.runtime.strategy.capabilities);
    return Play.situation(Play.commander(observation));
  };
  assert.equal(observed().captainCoverage.counts.captainDefault, 1);
  assert.equal(observed().captainCoverage.counts.none, 0);
  C.assign(f.ship, Orders.compile({ mode: "hold" }, f.ship));
  assert.equal(observed().captainCoverage.counts.held, 1);
  const compiled = fixture();
  const status = () => Play.inspect(Play.commander(S.observe(compiled.w, "a")),
    { kind: "officers", id: compiled.ship.id }).data;
  assert.equal(status().compile.status, "pending");
  await review(compiled, 0);
  assert.equal(status().compile.status, "compiling");
  assert.match(status().policy, /staged captain result at t=20/);
  await review(compiled, 20);
  assert.equal(status().compile.status, "compiled");
  assert.equal(status().installedAt, 20);
});
test("G22 direct prose edits implicitly install an executable watch and compile rather than remaining text-only", async () => {
  const f = fixture();
  const prose = S.clone(f.ship.captain.program); delete prose.watch;
  C.assign(f.ship, prose);
  assert.deepEqual(f.ship.captain.program.watch, { options: [], wakeWhen: [] });
  await review(f, 0);
  assert.equal(f.calls.captain, 1);
  await review(f, 20);
  assert.equal(f.ship.captain.compilation.status, "compiled");
});
test("G22 escape ranks every body-clear alternative by delivered threat separation, not authored braking order", () => {
  const packet = { time: 0, own: { x: 0, y: 0, vx: -1, vy: 0, layer: 0, acceleration: 1,
    inventory: [{ type: "drive", hp: 100 }] },
    contacts: [{ id: "delivered", kind: "track", x: 100, y: 0, vx: 0, vy: 0, layer: 0, epoch: 0 }] };
  const escape = { alternatives: [{ heading: 0 }, { heading: Math.PI }, { heading: Math.PI / 2 }] };
  const resolved = Orders.resolveEscape(escape, packet, () => {});
  assert.equal(resolved.index, 1);
  assert.match(resolved.ranking.reason, /nominal 2000 km reach/);
  const gated = Orders.resolveEscape(escape, packet, flight => {
    if (flight.heading === Math.PI) throw Object.assign(new Error(), { bindingReason: "surface-collision" });
  });
  assert.notEqual(gated.index, 1, "threat ranking never relaxes body clearance");
  assert.deepEqual(gated.blocked, [{ index: 1, reason: "surface-collision" }]);
  packet.contacts = [];
  packet.own.incomingBeams = { groups: [{ bearing: 0, lastAt: 0 }] };
  const bearing = Orders.resolveEscape(escape, packet, () => {});
  assert.equal(bearing.index, 1);
  assert.equal(bearing.ranking.rangeGainKm, null, "bearing-only evidence does not invent range");
});
test("G26 escape never falls back to a separation-losing heading, names missing inputs and reports all-poor candidates", () => {
  const packet = { time: 100, own: { x: 0, y: 0, vx: 0, vy: 0, layer: 0, acceleration: .6,
    inventory: [{ type: "drive", hp: 100 }] },
    contacts: [{ id: "delivered", kind: "track", x: 1500, y: 0, vx: 0, vy: 0, layer: 0, epoch: 99 }] };
  // Sol's authored list: two bearing alternatives plus fixed south and east headings (east closes on the threat).
  const escape = { alternatives: [{ from: "bearing:incoming", seconds: 60 }, { heading: -Math.PI / 2, seconds: 60 }, { heading: 0, seconds: 60 }] };
  const resolved = Orders.resolveEscape(escape, packet, () => {});
  assert.notEqual(resolved.index, 2, "the east burn that reduces delivered-threat range is never chosen");
  assert.ok(resolved.ranking.rangeGainKm >= 0);
  assert.equal(resolved.inputs.incomingBearing.present, false);
  assert.match(resolved.inputs.incomingBearing.missing, /no own directed-energy receipt/);
  assert.equal(resolved.inputs.deliveredThreats.present, true);
  const missing = resolved.considered.find(r => r.index === 0);
  assert.equal(missing.status, "blocked");
  assert.match(missing.detail, /directed-energy receipt/, "the blocked alternative says which input is missing and why");
  assert.ok(resolved.considered.some(r => r.status === "selected"));
  const east = Orders.resolveEscape({ alternatives: [{ heading: 0, seconds: 60 }] }, packet, () => {});
  assert.equal(east.derived, true, "a derived away-from-threat burn replaces a separation-losing sole alternative");
  assert.ok(east.ranking.rangeGainKm >= 0 && !east.ranking.closingKm);
  assert.ok(east.considered.find(r => r.index === 0).closingKm > 1000, "flying through the threat is reported as closing, not as a range gain");
  const walled = Orders.resolveEscape({ alternatives: [{ heading: 0, seconds: 60 }] }, packet, flight => {
    if (Math.cos(flight.heading) < .9) throw Object.assign(new Error(), { bindingReason: "surface-collision" });
  });
  assert.equal(walled.allPoor, true, "when only closing candidates are body-clear the result says so");
  packet.own.incomingBeams = { groups: [{ bearing: 0, lastAt: 98, receipts: 3 }] };
  const fresh = Orders.resolveEscape(escape, packet, () => {});
  assert.equal(fresh.inputs.incomingBearing.present, true);
  assert.equal(fresh.inputs.incomingBearing.source, "own-light-receipt");
  packet.own.incomingBeams.groups[0].lastAt = 40;
  assert.match(Orders.resolveEscape(escape, packet, () => {}).inputs.incomingBearing.missing, /s old \(fresh limit 30 s\)/);
  assert.throws(() => Orders.validateEscape({ alternatives: [{ heading: 0 }], sustainSeconds: 900 }), /sustainSeconds is 0–600/);
});
test("G15 derived escape preserves the authored40s burn limit rather than silently spending60s", () => {
  const packet = { time: 273.25, own: { x: 0, y: 0, vx: 0, vy: 0, layer: 0, acceleration: .6,
    inventory: [{ type: "drive", hp: 100 }] }, contacts: [{
      id: "delivered", kind: "track", x: 1500, y: 0, vx: 0, vy: 0, layer: 0,
      epoch: 273.25 }] };
  const resolved = Orders.resolveEscape({ alternatives: [{ heading: 0, seconds: 40 }] }, packet, () => {});
  assert.equal(resolved.derived, true);
  assert.ok(resolved.ranking.rangeGainKm >= 0);
  assert.equal(resolved.flight.duration, 40);
  assert.equal(resolved.timing.burnEndsAt, 313.25);
  assert.ok(resolved.considered.every(row => !row.alternative.includes("60")));
});
test("G22 effective policy identifies schedule owners, staged replacements, trigger overrides and actual installation epochs", async () => {
  const f = fixture({ modules: { drive: 2, sensor: 1, shield: 1 } }), Commands = require("../play-commands.js");
  const shield = f.ship.inventory.find(m => m.type === "shield");
  const p = Orders.compile({ orders: "Preserve shields.", preset: "hold-and-defend" }, f.ship);
  const command = { groups: [{ shipIds: [f.ship.id], captain: p,
    moduleMissions: { [shield.id]: { strategy: "cycle", schedule: { period: 2, duty: .5, phase: 0 } } } }] };
  const result = S.validateCommands(f.w, "a", command, { assess: false });
  assert.ok(result.warnings.some(w => w.code === "CAPTAIN_SCHEDULE_OVERRIDE" && w.moduleId === shield.id && w.trigger === "shield-low"));
  const staged = result.captainPolicy.find(p => p.shipId === f.ship.id).effective;
  assert.equal(staged.staged.status, "not-installed");
  assert.equal(staged.installed.at, null);
  S.applyCommands(f.w, "a", command, { assess: false });
  let effective = Commands.effectivePolicy(f.ship);
  assert.equal(effective.installed.at, 0);
  assert.equal(effective.modules.find(m => m.id === shield.id).settings.strategy.owner.kind, "commander");
  f.runtime.strategy = C.algorithms;
  shield.shieldCharge = 0; beam(f, 1, 0); await review(f, 1);
  effective = Commands.effectivePolicy(f.ship);
  assert.equal(effective.modules.find(m => m.id === shield.id).settings.strategy.owner.kind, "preset");
  assert.equal(effective.modules.find(m => m.id === shield.id).settings.strategy.owner.at, 1);
  const Play = require("../play-state.js"), observed = S.observe(f.w, "a");
  const inspected = Play.inspect(Play.commander(observed), { kind: "officers", id: f.ship.id, facet: "policy-detail" }).data;
  assert.deepEqual(inspected.effective.modules, effective.modules);
  const receiver = C.observation(f.w, S, f.ship);
  const ownPolicy = Commands.effectivePolicy(receiver.own, { program: f.ship.captain.program });
  assert.equal(ownPolicy.modules.find(m => m.id === shield.id).settings.strategy.owner.kind, "preset",
    "the captain's own-hull projection retains setting provenance too");
  S.applyCommands(f.w, "a", { reconfigure: [{ kind: "separate", shipId: f.ship.id,
    moduleIds: [shield.id], childId: "a-shield" }] }, { assess: false });
  const separated = Commands.effectivePolicy(f.w.ships.find(s => s.id === "a-shield"));
  assert.equal(separated.modules[0].settings.strategy.owner.kind, "preset", "hardware settings retain their owner through physical regrouping");
  const watch = fixture({ modules: { drive: 2, sensor: 1, shield: 1 }, choice: "hold" });
  S.applyCommands(watch.w, "a", { groups: [{ shipIds: [watch.ship.id], systems: { shield: { strategy: "cycle" } } }] }, { assess: false });
  C.assign(watch.ship, Orders.compile({ orders: "Keep safe.", preset: "hold-and-defend" }, watch.ship));
  watch.ship.captain.compilation = { status: "compiled" };
  await review(watch, 0);
  const watchedShield = Commands.effectivePolicy(watch.ship).modules.find(m => m.type === "shield");
  assert.equal(watchedShield.settings.strategy.owner.kind, "preset", "MD1-selected preset settings retain their preset owner");
  assert.equal(watchedShield.settings.strategy.owner.id, "hold");
});
test("text orders compile automatically, parallel reads cost one round, delayed actions replay without providers", async () => {
  const f = fixture(), before = S.clone(f.w);
  await review(f, 0);
  assert.equal(f.calls.captain, 1);
  assert.equal(f.ship.captain.compilation.status, "compiling");
  assert.equal(f.ship.captain.pending.entry.thinking.rounds, 4);
  assert.equal(f.ship.captain.pending.applyAt, 20);
  assert.equal(f.ship.systems.sensor.active, true);
  await review(f, 19);
  assert.equal(f.ship.systems.sensor.active, true);
  await review(f, 20);
  assert.equal(f.ship.systems.sensor.active, false);
  assert.equal(f.ship.captain.compilation.status, "compiled");
  assert.equal(f.ship.captain.program.watch.options[0].id, "quiet");
  const replay = Object.assign(C.createRuntime({ strategy: { ...f.runtime.strategy, decide() { throw Error("Provider in replay"); } },
    replay: true, entries: S.clone(f.runtime.entries) }), { turn: 0 });
  for (const time of [0, 19, 20]) { before.time = time; await C.review(before, S, replay); }
  assert.deepEqual(S.clone(before), S.clone(f.w));
});
test("G18 CURRENT joins recorded deceiver candidates, superseding commander revisions and actual rejection without false ownership", async () => {
  const f = fixture({ compile: false, modules: { drive: 2, sensor: 1, deceiver: 1 } });
  const Play = require("../play-state.js");
  f.ship.systems.deceiver.heading = 0;
  f.runtime = Object.assign(C.createRuntime({ strategy: O.officers({
    decision: { id: "wake", version: "1", prepare: ({ states }) => states.next().value,
      choose: async () => ({ action: { choice: "wake-captain" } }) },
    conversation: { id: "candidate", version: "1", async run({ tools }) {
      await tools.get_rules.call({ topic: "basics" });
      await shipStage(tools, { systems: { deceiver: { heading: 1 } } });
      await tools.submit_decision.call({ reason: "Enable this hull's assigned deceiver." });
      return {};
    } } }),
    record: async entries => {
      if (entries.some(e => e.shipId === f.ship.id && e.stage))
        assert.equal(f.ship.captain.pending, undefined, "candidate metadata is recorded before queuing/application");
    } }), { turn: 0 });
  const before = S.clone(f.w);
  await review(f, 0);
  assert.ok(f.ship.captain.pending, JSON.stringify(f.ship.captain.lastDecision?.error || f.ship.captain.lastDecision));
  const until = f.ship.captain.pending.applyAt;
  assert.equal(until, 15);
  assert.ok(f.ship.captain.pending.entry.stage.fields.includes("systems.deceiver.heading"));
  const rows = () => {
    const view = Play.commander(S.observe(f.w, "a")), all = [];
    let next = { kind: "officers", id: f.ship.id, facet: "current", cursor: 0 };
    while (next) { const page = Play.inspect(view, next); all.push(...page.data); next = page.next; }
    return all;
  };
  const enabled = () => rows().find(r => r[0].includes("/ field deceiver.heading"));
  let row = enabled(), candidate = row[2].recordedCaptainCandidate;
  assert.equal(row[2].effective, 0);
  assert.equal(candidate.effective, 1);
  assert.equal(candidate.status, "recorded-not-applied");
  assert.equal(candidate.owner.status, "candidate-not-installed");
  assert.equal(candidate.decisionAt, 0); assert.equal(candidate.applyAt, 15);
  const command = { groups: [{ shipIds: [f.ship.id], flight: { mode: "coast" } }] };
  f.w.time = 4; S.applyCommands(f.w, "a", command, { assess: false });
  row = enabled(); candidate = row[2].recordedCaptainCandidate;
  assert.equal(candidate.status, "superseded-awaiting-rejection");
  assert.equal(candidate.reason, "newer-commander-order");
  assert.match(candidate.restoration, /entire result rejects/);
  await review(f, until);
  assert.equal(f.ship.systems.deceiver.heading, 0);
  assert.equal(enabled()[2].recordedCaptainCandidate, undefined);
  const rejection = enabled()[6].latestRecordedApplication;
  assert.equal(rejection.status, "dropped");
  assert.equal(rejection.applied, false);
  assert.equal(rejection.reason, "newer-commander-order");
  assert.equal(rejection.decisionAt, 0);
  assert.equal(rejection.applyAt, until);
  assert.equal(rejection.outcomeAt, until);
  assert.match(rows().find(r => r[0].includes("/ deceiver "))[6], /recorded result dropped@15/);
  const dropped = f.ship.captain.trace.entries.find(e => e.status === "dropped" && e.stage);
  assert.equal(dropped.stage.decisionAt, 0); assert.equal(dropped.stage.outcomeAt, 15);
  assert.equal(dropped.stage.reason, "newer-commander-order");
  assert.ok(dropped.stage.fields.includes("systems.deceiver.heading"));
  const replay = Object.assign(C.createRuntime({ replay: true, entries: S.clone(f.runtime.entries),
    strategy: C.algorithms }), { turn: 0 });
  await C.review(before, S, replay);
  before.time = 4; S.applyCommands(before, "a", command, { assess: false });
  S.observe(before, "a");
  before.time = until; await C.review(before, S, replay);
  for (const side of ["a", "b"]) {
    S.observe(before, side); S.observe(f.w, side);
  }
  assert.deepEqual(before, f.w);
});
test("watch with no authored alternatives always offers continue and wake-captain", async () => {
  const f = fixture({ compile: false, choice: "wake-captain" });
  await review(f, 0);
  assert.equal(f.calls.watch, 1); assert.equal(f.calls.captain, 1);
  assert.ok(f.seen[0].action.options.continue);
  assert.ok(f.seen[0].action.options["wake-captain"]);
  assert.match(require("../play-state.js").decisionSituation(
    require("../play-state.js").commander(S.observe(f.w, "a"))).ownHulls.rows[0].at(-1), /installed program retained; staged captain result at t=20/);
});
test("a captain retaining standing orders still reports its reason in the private commander trace", async () => {
  const f = fixture({ compile: false });
  f.w.turnReport = { sides: Object.fromEntries(["a", "b"].map(side =>
    [side, { counts: {}, ships: {}, notices: [], omittedNotices: 0 }])) };
  f.runtime.strategy = O.officers({ decision: { id: "wake", version: "1",
    prepare: ({ states }) => states.next().value,
    choose: async () => ({ action: { choice: "wake-captain" } }) },
    conversation: { id: "retain", version: "1", async run({ tools }) {
      await tools.submit_decision.call({ reason: "The standing plan still covers this encounter." });
    } } });
  await review(f, 0);
  const trace = f.w.turnReport.sides[f.ship.side].captainActivity[f.ship.id].entries;
  assert.equal(trace[0].reason, "The standing plan still covers this encounter.");
  assert.equal(trace[0].officer, "captain");
  assert.equal(f.w.turnReport.sides.b.captainActivity, undefined);
  assert.equal(f.ship.captain.pending, undefined);
});
test("typed commander-review completion records private unresolved attention and replays without physical changes", async () => {
  const f = fixture({ compile: false }), before = S.clone(f.w);
  const hardware = S.clone({ flight: f.ship.flight, systems: f.ship.systems, inventory: f.ship.inventory });
  f.runtime.strategy = O.officers({ decision: { id: "wake", version: "1",
    prepare: ({ states }) => states.next().value,
    choose: async () => ({ action: { choice: "wake-captain" } }) },
    conversation: { id: "review", version: "1", async run({ tools }) {
      await tools.submit_decision.call({ optionId: "escalate", reason: "Commander review: target safety remains unknown." });
    } } });
  await review(f, 0);
  assert.equal(f.runtime.entries.find(e => e.shipId === f.ship.id).status, "unresolved");
  const attention = S.observe(f.w, f.ship.side).events.find(e =>
    e.type === "captain-attention" && e.shipId === f.ship.id);
  assert.equal(attention.decision.kind, "escalate");
  assert.equal(attention.decision.orders, undefined);
  assert.equal(S.observe(f.w, "b").events.some(e =>
    e.type === "captain-attention" && e.shipId === f.ship.id), false);
  assert.deepEqual({ flight: f.ship.flight, systems: f.ship.systems, inventory: f.ship.inventory }, hardware);
  const replay = Object.assign(C.createRuntime({ replay: true, entries: S.clone(f.runtime.entries),
    strategy: C.algorithms }), { turn: 0 });
  await C.review(before, S, replay);
  assert.deepEqual(before, f.w);
});
test("new commander orders supersede pending captain decisions", async () => {
  for (const systemsOnly of [false, true]) {
    const f = fixture(); await review(f, 0);
    if (systemsOnly) S.applyCommands(f.w, f.ship.side, { groups: [{
      shipIds: [f.ship.id], systems: { sensor: { active: true } } }] }, { assess: false });
    else C.assign(f.ship, Orders.compile({ orders: "New orders: retain active sensors." }, f.ship));
    await review(f, 20);
    assert.equal(f.ship.systems.sensor.active, true);
    assert.equal(f.ship.captain.lastDecision.dropReason, "newer-commander-order");
    if (!systemsOnly) assert.equal(f.ship.captain.program.orders, "New orders: retain active sensors.");
  }
});
test("reflexes supersede pending captain actions, including a trigger at the exact apply epoch", async () => {
  for (const triggerAt of [15, 20]) {
    const f = fixture();
    C.assign(f.ship, { ...f.ship.captain.program, responses: [{ id: "protect-sensing",
      when: "flight-failed", description: "Retain active sensing after guidance fails.",
      orders: { systems: { sensor: { active: true } } } }] });
    await review(f, 0);
    f.ship.flightProgress = { status: "failed" };
    await review(f, triggerAt);
    if (triggerAt !== 20) await review(f, 20);
    assert.equal(f.ship.systems.sensor.active, true);
    assert.equal(f.ship.captain.lastDecision.dropReason, "newer-standing-order");
    assert.equal(f.calls.captain, 1);
    assert.equal(f.ship.captain.pending, undefined);
  }
});
test("exhausted urgent reserve coalesces additional wakes with prior narrowed authority", async () => {
  const f = fixture({ choice: "wake-captain" });
  const metrics = [];
  f.runtime.onTiming = timing => metrics.push(...(timing.suppressedWakes || []));
  await review(f, 0); await review(f, 20);
  f.runtime.wakeLimits = { routine: 1, urgent: 1 };
  f.ship.captain.wakeLedger.urgent = [0];
  f.ship.captain.coalescedWake = { time: 25, availableAt: 60, conditions: [{ id: "earlier-narrow",
    condition: { type: "flight-failed" }, authority: { flightModes: [], systems: ["sensor"], amendOrders: true } }] };
  // Decision1 is consulted on material change, not on an unchanged cadence.
  f.ship.flightProgress = { status: "failed" };
  await review(f, 35);
  assert.equal(f.calls.captain, 1);
  const suppressed = f.w.events.find(e => e.type === "captain-wake-suppressed");
  assert.ok(suppressed);
  assert.equal(suppressed.shipId, f.ship.id); assert.equal(suppressed.reason, "wake-window");
  assert.match(suppressed.explanation, /used the wake allowance/);
  assert.match(suppressed.recovery, /availableAt.*standing orders/);
  assert.deepEqual(metrics.at(-1), { time: 35, shipId: f.ship.id, reason: "wake-window" });
  assert.equal(f.ship.captain.coalescedWake.conditions[0].id, "earlier-narrow",
    "coalescing preserves earlier trigger authority restrictions");
  const P = require("../play-state.js");
  const notice = JSON.stringify(P.inspect(P.commander(S.observe(f.w, f.ship.side)),
    { kind: "officers", id: f.ship.id, facet: "summary" }));
  assert.match(notice, /per-hull wake window/);
  assert.match(notice, /t=60/);
  assert.match(notice, /issue commander orders or install a deterministic response/);
  await review(f, 60);
  assert.equal(f.calls.captain, 2);
  assert.equal(f.ship.captain.lastDecision.status, "decided",
    "narrowing this wake must not prevent rewriting the original commander-authorized future program");
});
test("commander entries win compiled IDs; a captain can later replace its own compiled entries", async () => {
  const f = fixture();
  const authored = { id: "quiet", label: "Commander quiet", chooseWhen: "Commander criterion",
    change: { systems: { sensor: { active: false } } } };
  C.assign(f.ship, { ...f.ship.captain.program, watch: { options: [authored], wakeWhen: [] } });
  await review(f, 0); await review(f, 20);
  assert.deepEqual(f.ship.captain.program.watch.options, [authored]);
  const packet = { ...C.observation(f.w, S, f.ship), standingOrders: f.ship.captain.program, actions: [] };
  const tools = O.toolsFor(packet, { tools: { validate: async () => ({ valid: true }) } });
  await assert.rejects(shipRevise(tools.tools, { watch: {
    options: [{ id: "bad", label: "Bad", chooseWhen: "Always", action: { verb: "unknown" } }], wakeWhen: [] } }, tools.readTools),
  e => e.issues?.some(issue => issue.path.includes("watch.options")), "program errors identify the failing field");
  await shipRevise(tools.tools, { watch: {
    options: [{ id: "self-authored", label: "Routine", chooseWhen: "Routine coverage",
      change: { systems: { sensor: { active: false } } } }], wakeWhen: [] } }, tools.readTools);
  await tools.tools.submit_decision.call({ reason: "Delegate a new routine action." });
  const changed = tools.decision().orders.captain;
  assert.deepEqual(changed.watch.options.map(o => o.id), ["self-authored", "quiet"]);
  assert.deepEqual(changed.watch.options[1], authored);
  assert.equal(changed.watch.wakeWhen.length, 0, "captain-authored lost wake can be removed");
  await assert.rejects(tools.readTools().revise_watch.call({ program: { watch: { options: [], wakeWhen: [] } } }),
  e => e.code === "CAPTAIN_TOOL", "a finished invocation cannot mutate the program");
});
test("compile failure retains text and standing flight, reports failure and still consumes wake allowance", async () => {
  const f = fixture({ fail: true });
  const flight = S.clone(f.ship.flight);
  await review(f, 0);
  assert.equal(f.ship.captain.compilation.status, "failed");
  assert.equal(f.ship.captain.compilation.reason, "CAPTAIN_TIMEOUT");
  assert.deepEqual(f.ship.flight, flight);
  assert.equal(f.ship.captain.program.orders, "Keep sensors off; monitor and avoid danger.");
  assert.equal(f.ship.captain.lastWakeAt, 0);
  assert.match(f.ship.captain.compilation.recovery, /preset:"evade-and-shield".*omit orders/);
  const Play = require("../play-state.js");
  const row = Play.inspect(Play.commander(S.observe(f.w, f.ship.side)), { kind: "officers", id: f.ship.id }).data;
  assert.match(row.policy, /compile failed t=0: CAPTAIN_TIMEOUT; standing orders and reflexes retained; recovery: preset evade-and-shield/);
});
test("invalid compilation preserves the commander's program without approval or partial installation", async () => {
  const f = fixture({ fail: "invalid" }), before = S.clone(f.ship.captain.program);
  await review(f, 0);
  assert.deepEqual(f.ship.captain.program, before);
  assert.equal(f.ship.captain.compilation.reason, "CAPTAIN_PROGRAM");
  assert.equal(f.ship.captain.pending, undefined);
});
test("a hung captain times out without blocking physics or losing standing orders", async () => {
  const f = fixture();
  f.runtime.timeoutMs = 10;
  f.runtime.strategy = O.officers({ decision: { id: "unused", version: "1",
    prepare: () => assert.fail("Compiler does not need the watch"), choose: async () => ({}) },
    conversation: { id: "hung", version: "1", run: () => new Promise(() => {}) } });
  await review(f, 0);
  assert.equal(f.ship.captain.compilation.status, "failed");
  assert.equal(f.ship.captain.lastDecision.error.code, "CAPTAIN_TIMEOUT");
  assert.equal(f.ship.systems.sensor.active, true);
  assert.equal(f.ship.captain.lastWakeAt, 0);
});
test("the eleventh sequential thinking round is rejected without installing partial work", async () => {
  const f = fixture();
  f.runtime.strategy = O.officers({ decision: { id: "unused", version: "1",
    prepare: () => assert.fail("Compiler does not need the watch"), choose: async () => ({}) },
    conversation: { id: "over-budget", version: "1", async run({ tools }) {
      for (let i = 0; i < 11; i++) await tools.situation.call({});
    } } });
  await review(f, 0);
  assert.equal(f.ship.captain.compilation.status, "failed");
  assert.equal(f.ship.captain.lastDecision.error.code, "CAPTAIN_TOOL_BUDGET");
  assert.equal(f.ship.captain.lastDecision.thinking.rounds, 10);
  assert.equal(f.ship.captain.pending, undefined);
});
test("a configured wake window is recorded and cold-replays without inheriting runtime configuration", async () => {
  const f = fixture({ choice: "wake-captain" }), initial = S.clone(f.w);
  f.runtime.wakeWindowSeconds = 120;
  const update = (world, time) => {
    if (time === 35) world.ships[0].flightProgress = { status: "failed" };
    if (time === 60 || time === 120) world.ships[0].systems.sensor.active = true;
  };
  for (const time of [0, 20, 35, 60, 120]) { update(f.w, time); await review(f, time); }
  assert.equal(f.calls.captain, 3, "a routine compile and urgent failure use independent allowances");
  const replay = Object.assign(C.createRuntime({ strategy: { ...f.runtime.strategy, decide() { assert.fail("Provider in replay"); } },
    replay: true, entries: S.clone(f.runtime.entries) }), { turn: 0 });
  for (const time of [0, 20, 35, 60, 120]) { update(initial, time); initial.time = time; await C.review(initial, S, replay); }
  assert.deepEqual(S.clone(initial), S.clone(f.w));
});
test("routine continuation cannot starve fresh damage, enemy entry or objective-risk wakes; separate reserves replay", async () => {
  const f = fixture({ compile: false }), before = S.clone(f.w);
  const conditions = [], records = [];
  f.w.turnReport = { sides: Object.fromEntries(["a", "b"].map(side =>
    [side, { counts: {}, ships: {}, notices: [], omittedNotices: 0 }])) };
  before.turnReport = S.clone(f.w.turnReport);
  const strategy = O.officers({ decision: { id: "wake", version: "1",
    prepare: ({ states }) => states.next().value,
    choose: async () => ({ action: { choice: "wake-captain" } }) },
    conversation: { id: "retain", version: "1", async run({ tools, prompt }) {
      conditions.push(prompt);
      await tools.submit_decision.call({ reason: "Retain standing intent." });
    } } });
  f.runtime = Object.assign(C.createRuntime({ strategy, wakeBudget: { routine: 1, urgent: 2 },
    record: async entries => {
      records.push(...entries);
      assert.equal(f.ship.captain.wakeLedger?.urgent.length || 0,
        records.filter(e => e.routing?.conversationInvoked && e.routing.wakeLane === "urgent").length -
        entries.filter(e => e.routing?.conversationInvoked && e.routing.wakeLane === "urgent").length,
        "wake recording precedes spending urgent capacity");
    } }), { turn: 0 });
  const event = (world, time) => {
    const ship = world.ships[0];
    if (time === 1) ship.inventory[0].hp -= 1;
    if (time === 2) {
      require("../fleet-intelligence.js").receive(world, ship, { id: "fresh-enemy", kind: "contact", originId: ship.id,
        data: { id: "local-threat", kind: "track", layer: ship.layer, x: ship.x + 500, y: ship.y,
          vx: ship.vx - 10, vy: ship.vy, epoch: time }, observedAt: time, sentAt: time });
      ship.captain.program.watch.wakeWhen = [{ id: "near", condition: { type: "contact-within", rangeKm: 1000, maxAgeSeconds: 30 } }];
    }
    if (time === 3) for (const m of ship.inventory.filter(m => m.type === "capture")) m.hp = 0;
  };
  for (const time of [0, 1, 2, 3]) { event(f.w, time); await review(f, time); }
  assert.equal(conditions.length, 3, "routine + first damage + newly delivered threat");
  const budget = C.wakeBudget(f.ship, 3);
  assert.equal(budget.routine.remaining, 0);
  assert.equal(budget.urgent.remaining, 0);
  assert.equal(budget.suppressed.urgent, 1, "objective hardware loss is queued when only urgent capacity is exhausted");
  assert.equal(f.ship.captain.lastDecision.routing.suppressedWake.lane, "urgent");
  assert.equal(f.ship.captain.lastDecision.routing.suppressedWake.availableAt, 61);
  const Play = require("../play-state.js"), view = Play.commander(S.observe(f.w, "a"));
  const trace = f.ship.captain.trace.entries.findLast(e => e.status === "suppressed");
  assert.equal(trace.wakeBudget.urgent.remaining, 0);
  assert.equal(trace.wakeBudget.suppressed.urgent, 1);
  assert.equal(Play.decisionSituation(view).notices.captainActivity.rows[0].wakeBudget.suppressed.urgent, 1);
  assert.match(Play.decisionSituation(view).notices.captainActivity.rows[0].couldNot.join(" "), /urgent allowance exhausted/);
  assert.equal(S.observe(f.w, "b").own.some(s => s.id === f.ship.id), false);
  const replay = { w: before, ship: before.ships[0], runtime: Object.assign(C.createRuntime({
    replay: true, entries: S.clone(f.runtime.entries), strategy, wakeBudget: { routine: 4, urgent: 4 } }), { turn: 0 }) };
  for (const time of [0, 1, 2, 3]) { event(replay.w, time); await review(replay, time); }
  require("../fleet-intelligence.js").settleBubbles(replay.w);
  assert.deepEqual(replay.w, f.w, "cold replay uses recorded limits, receiver events and lane spending");
  const retained = S.clone(f.ship.captain.wakeLedger);
  C.assign(f.ship, f.ship.captain.program, 3);
  assert.deepEqual(f.ship.captain.wakeLedger, retained, "program replacement cannot refill either reserve");
  for (const wakeBudget of [{ routine: 0, urgent: 1 }, { routine: 1, urgent: Infinity }, { routine: 1, urgent: 17 }])
    assert.throws(() => C.createRuntime({ wakeBudget }), { code: "CAPTAIN_CONFIGURATION" });
});
test("captain warnings omit dead hulls and ablated schedule targets but inspection retains history", () => {
  const f = fixture({ modules: { drive: 2, shield: 2, laser: 1 } });
  const Play = require("../play-state.js"), shields = f.ship.inventory.filter(m => m.type === "shield");
  C.assign(f.ship, Orders.compile({ responses: [{ id: "late", when: "damage", description: "Late cover.",
    orders: { systems: { shield: { strategy: "steady" } } } }] }, f.ship));
  f.w.time = 1;
  S.record(f.w, "combat-light-received", { side: "a", shipId: f.ship.id, time: 1, incidenceBearing: 0, energy: 1 });
  const patch = { systems: { shield: { schedule: { period: 2, duty: .5, phase: 0 } } } };
  shields[0].hp = 0;
  const warnings = C.programWarnings(f.ship, f.ship.captain.program, patch);
  assert.ok(warnings.some(w => w.code === "CAPTAIN_SCHEDULE_OVERRIDE"));
  assert.ok(warnings.every(w => !w.moduleIds?.includes(shields[0].id)));
  const command = { groups: [] };
  assert.ok(Play.decisionReview(Play.commander(S.observe(f.w, "a")), command).warnings.some(w => w.code === "CAPTAIN_LATE_DEFENCE"));
  f.ship.alive = false;
  assert.deepEqual(C.programWarnings(f.ship, f.ship.captain.program, patch), []);
  const view = Play.commander(S.observe(f.w, "a"));
  assert.ok(!Play.decisionReview(view, command).warnings.some(w => w.code.startsWith("CAPTAIN_") && w.shipId === f.ship.id));
  assert.ok(Play.inspect(view, { kind: "officers", id: f.ship.id, facet: "history" }).data);
});
test("default authority controls supported own hardware; explicit narrowing remains strict", () => {
  const f = fixture(), packet = { standingOrders: f.ship.captain.program };
  assert.doesNotThrow(() => C.authorize({ kind: "propose", orders: { flight: { mode: "burn", duration: 10, heading: 0, power: 1 } } }, packet));
  assert.doesNotThrow(() => C.authorize({ kind: "propose", orders: { flight: { mode: "crash-translate", toLayer: 1 } } }, packet));
  const narrowed = fixture({ authority: { flightModes: [], systems: [] } });
  assert.throws(() => C.authorize({ kind: "propose", orders: { systems: { sensor: { active: false } } } },
    { standingOrders: narrowed.ship.captain.program }), { code: "CAPTAIN_AUTHORITY" });
});
test("ordinary physics stops at the recorded delayed epoch before applying compiled orders", async () => {
  const f = fixture();
  f.w.decisionCadence = "standard";
  f.w.nextSense = 1e9;
  await S.advance(f.w, 60, { strategy: f.runtime.strategy });
  const applied = f.w.events.find(e => e.type === "captain-decision" && e.shipId === f.ship.id &&
    e.activity?.applied?.includes("orders-amended"));
  assert.equal(applied.time, 20);
  assert.equal(f.ship.captain.compilation.status, "compiled");
});
test("a strategic wake applies exactly after a fractional tactical transition and its native save continues", async () => {
  const f = fixture(), B = require("../system-battle.js");
  await review(f, 0);
  f.w.time = .123;
  await B.enter(f.w, S, [f.w.ships.map(ship => ship.id)]);
  await B.advance(f.w, S, 21, f.runtime);
  const applied = f.w.events.find(event => event.type === "captain-decision" &&
    event.shipId === f.ship.id && event.activity?.applied?.includes("orders-amended"));
  assert.equal(applied.time, 20);
  const restored = await require("./helpers/native-boundary.cjs")(f.w);
  await B.advance(f.w, S, 1); await B.advance(restored, S, 1);
  assert.deepEqual(S.observe(restored, "a"), S.observe(f.w, "a"));
});
test("destroyed or damaged hardware drops the pending result instead of overriding its current state", async () => {
  for (const destroyed of [false, true]) {
    const f = fixture(); await review(f, 0);
    if (destroyed) f.ship.alive = false;
    else f.ship.inventory[0].hp -= 1;
    await review(f, destroyed ? 5 : 20);
    assert.equal(f.ship.systems.sensor.active, true);
    assert.equal(f.ship.captain.lastDecision.dropReason, destroyed ? "hull-unavailable" : "hardware-changed");
    const P = require("../play-state.js"), read = JSON.stringify(P.inspect(P.commander(S.observe(f.w, f.ship.side)),
      { kind: "officers", id: f.ship.id, facet: "policy-detail" }));
    assert.match(read, /systems:sensor/);
    assert.match(read, destroyed ? /No pending action or report was sent/ : /Inspect surviving modules/);
  }
});
test("G31 effective policy pages armed fields, actual phases and pre-response owners without clobbering later edits", async () => {
  const f = fixture({ modules: { drive: 2, shield: 2 } }), P = require("../play-state.js");
  f.runtime.strategy = C.algorithms;
  const banks = f.ship.inventory.filter(m => m.type === "shield");
  for (const [i, m] of banks.entries()) {
    m.mission = { ...m.mission, strategy: "cycle", schedule: { period: 4, duty: .5, phase: i * 2 } };
    m.missionOwners = { strategy: { kind: "commander", at: 0 }, schedule: { kind: "commander", at: 0 } };
  }
  const response = { id: "cover", when: "incoming-beams", description: "Raise cover",
    orders: { systems: { shield: { strategy: "steady" } } }, revert: { afterSeconds: 30, restore: "pre-response" } };
  C.assign(f.ship, Orders.compile({ responses: [response], reviewSeconds: 5 }, f.ship));
  const read = () => {
    const view = P.commander(S.observe(f.w, f.ship.side)), rows = [];
    let next = { kind: "orders", id: f.ship.id, facet: "schedules" };
    while (next) { const page = P.inspect(view, next); assert.ok(Buffer.byteLength(JSON.stringify(page)) <= 4096);
      rows.push(...page.data); next = page.next; }
    return rows;
  };
  await review(f, 0);
  let rows = read();
  assert.equal(rows[0].state, "armed");
  assert.deepEqual(rows[0].fields, [{ path: "systems.shield.strategy", value: "steady" }]);
  assert.deepEqual(rows.filter(m => m.type === "shield").map(m => m.phase.seconds), [0, 2]);
  beam(f, 1, 0); await review(f, 5);
  assert.equal(C.responseState(f.ship.captain.program, f.ship.captainReview, f.ship)[0].state, "fired-awaiting-revert");
  rows = read();
  let restore = rows.find(m => m.record === "restoration" && m.moduleId === banks[0].id);
  assert.equal(restore.fields[0].value, "cycle");
  assert.equal(restore.fields[0].owner.kind, "commander");
  assert.equal(restore.fields[0].state, "eligible-if-unchanged");
  f.w.time = 6;
  S.applyCommands(f.w, f.ship.side, { groups: [{ shipIds: [f.ship.id],
    moduleMissions: { [banks[0].id]: { strategy: "cycle" } } }] }, { assess: false });
  rows = read();
  restore = rows.find(m => m.record === "restoration" && m.moduleId === banks[0].id);
  assert.equal(restore.fields[0].state, "keeps-current-field");
  assert.equal(rows.find(m => m.type === "shield" && m.moduleId === banks[0].id).owners.strategy.kind, "commander");
});
test("terminal completion cancels pending actions instead of invoking a post-match captain", async () => {
  const f = fixture(); await review(f, 0);
  f.w.phase = "complete";
  await review(f, 5);
  assert.equal(f.ship.captain.pending, undefined);
  assert.equal(f.ship.captain.lastDecision.dropReason, "match-complete");
  assert.equal(f.ship.systems.sensor.active, true);
  assert.equal(f.calls.captain, 1);
});
test("no captain provider leaves a functioning watch with honest unavailable status", async () => {
  const f = fixture();
  f.runtime.strategy = O.officers({ decision: {
    id: "watch-only", version: "1", prepare: ({ states }) => states.next().value,
    choose: async () => { throw Error("No-op-only watch must not query MD1"); },
  } });
  await review(f, 0);
  assert.equal(f.ship.captain.compilation.status, "unavailable");
  assert.equal(f.ship.captain.lastDecision.routing.reason, "watch-no-executable-options");
  assert.equal(f.ship.captain.pending, undefined);
  assert.match(require("../play-state.js").decisionSituation(
    require("../play-state.js").commander(S.observe(f.w, "a"))).ownHulls.rows[0].at(-1), /Contact watch \(MD-1 \+ Luna offline\)/);
});

// G21: executable escapes, deterministic evade-and-shield and pre-seal policy view.
function nearMoon(f) {
  const body = f.w.bodies.find(b => b.kind === "moon"), pose = S.bodyPose(f.w.bodies, body.id, f.w.time);
  f.w.turnReport = { startTime: 0, endTime: 0, sides: Object.fromEntries(["a", "b"].map(side =>
    [side, { counts: {}, ships: {}, notices: [], omittedNotices: 0 }])) };
  f.ship.layer = 0;
  Object.assign(f.ship, { x: pose.x + body.radius + 40, y: pose.y, vx: pose.vx, vy: pose.vy, flight: { mode: "coast" } });
  return body;
}
function beam(f, time, bearing) {
  f.w.events.push({ type: "combat-light-received", side: f.ship.side, shipId: f.ship.id,
    time, incidenceBearing: bearing, incidenceBearingSigma: .01, energy: 1 });
}
test("extractor-evac keeps live coupling under fire and departs only on a delegated emergency", async () => {
  for (const [allowFlightChange, emergency, active, expected] of [
    [true, "reserve", true, "burn"], [true, "damage", true, "burn"],
    [false, "reserve", true, "capture"], [true, "reserve", false, "capture"],
  ]) {
    const f = fixture({ modules: { drive: 2, capture: 1, shield: 2, laser: 1 } });
    f.runtime = Object.assign(C.createRuntime({ strategy: C.algorithms }), { turn: 0 });
    const body = nearMoon(f), pose = S.bodyPose(f.w.bodies, body.id, 0), altitude = 80;
    Object.assign(f.ship, { x: pose.x + body.radius + altitude, vy: pose.vy + Math.sqrt(body.mu / (body.radius + altitude)) });
    S.applyCommands(f.w, f.ship.side, { groups: [{ shipIds: [f.ship.id], flight: { mode: "capture", bodyId: body.id } }] }, { assess: false });
    const request = { preset: "extractor-evac", params: { allowFlightChange } };
    Commands.validate({ ...request, ships: [f.ship.id], snapshotId: "s" }, Commands.setCaptainOrders);
    C.assign(f.ship, Orders.compile(request, f.ship));
    f.ship.extraction = { bodyId: body.id, active, lastAt: 0, excavation: 100, requiredExcavation: 3600,
      coupling: 20, requiredCoupling: 300, complete: false };
    await review(f, 0);
    beam(f, .5, Math.PI);
    await review(f, 1);
    assert.equal(f.ship.flight.mode, "capture");
    assert.equal(f.ship.extraction.coupling, 20);
    assert.equal(f.ship.systems.shield.strategy, "steady");
    if (emergency === "reserve") for (const m of f.ship.inventory.filter(m => m.type === "shield")) m.shieldCharge = 0;
    else f.ship.inventory.find(m => m.type === "drive").hp -= 1;
    await review(f, 2);
    assert.equal(f.ship.flight.mode, expected, `${allowFlightChange}/${emergency}/${active}`);
    if (expected === "burn") {
      const report = S.observe(f.w, "a").turnReport;
      const intervention = Orders.lastIntervention(f.ship, report);
      assert.equal(intervention.replacedOrder, "flight:capture");
      assert.equal(intervention.resumeStatus, "manual-review-required");
      assert.match(intervention.flightOwner, /^captain:extractor-evac-/);
    }
  }
});
test("armed-escort temporarily widens a stale narrow cue without changing duty or fire orders", async () => {
  const f = fixture({ modules: { drive: 2, shield: 1, laser: 1, sensor: 1 } });
  f.runtime = Object.assign(C.createRuntime({ strategy: C.algorithms }), { turn: 0 });
  const program = Orders.compile({ preset: "armed-escort" }, f.ship);
  Commands.validate({ preset: "armed-escort", ships: [f.ship.id], snapshotId: "s" }, Commands.setCaptainOrders);
  C.assign(f.ship, program);
  const schedule = { period: 10, duty: .2, phase: 1 };
  Object.assign(f.ship.systems.sensor, { mode: "track", targetId: "stale", width: .2, active: false, schedule });
  const laser = S.clone(f.ship.systems.laser);
  beam(f, 0, 0);
  await review(f, 1);
  assert.equal(f.ship.systems.shield.strategy, "sync-open");
  assert.ok(f.ship.systems.sensor.width > .2);
  assert.equal(f.ship.systems.sensor.active, false);
  assert.deepEqual(f.ship.systems.sensor.schedule, schedule);
  assert.deepEqual(f.ship.systems.laser, laser);
  assert.equal(f.ship.flight.mode, "coast");
  await review(f, 11);
  assert.equal(f.ship.systems.sensor.targetId, "stale");
  assert.equal(f.ship.systems.sensor.width, .2);
});
test("G21 evade-and-shield compiles instantly without a model and escapes on a body-clear alternative", async () => {
  const f = fixture({ modules: { drive: 2, sensor: 1, shield: 2 } });
  f.runtime.strategy = C.algorithms;
  const program = Orders.compile({ preset: "evade-and-shield" }, f.ship);
  assert.equal(program.watch, undefined, "no Decision1 or captain needed");
  assert.equal(program.reviewSeconds, 5);
  assert.ok(program.responses[0].escape.alternatives.length >= 3);
  C.assign(f.ship, program);
  assert.deepEqual(f.ship.captain.compilation, { status: "deterministic", preset: "evade-and-shield" });
  const body = nearMoon(f);
  // Fire from the far side of the moon: the direct withdrawal (away from it) would cross the moon.
  for (const m of f.ship.inventory.filter(m => m.type === "shield")) m.shieldCharge = .1 * S.SENSOR.shieldCapacity;
  beam(f, 0, 0);
  await review(f, 0);
  assert.equal(f.ship.captain.compilation.status, "deterministic", "no compile wake");
  assert.equal(f.ship.flight.mode, "burn");
  assert.ok(Math.abs(Math.abs(f.ship.flight.heading) - Math.PI / 2) < 1e-9, `tangential escape, got ${f.ship.flight.heading}`);
  const trace = S.observe(f.w, f.ship.side).turnReport.captainActivity[f.ship.id].entries.at(-1);
  assert.deepEqual(trace.trigger.escape.blocked, [{ index: 0, reason: "surface-collision" }]);
  assert.equal(trace.trigger.escape.chosen, 1);
  assert.ok(body.radius > 0);
});
test("G26 a fired escape renews while own hardware is still under fire, up to sustainSeconds, and the trace separates fired from could-not", async () => {
  const f = fixture({ modules: { drive: 2, sensor: 1, shield: 2 } });
  f.runtime.strategy = C.algorithms;
  const escaping = sustainSeconds => Orders.compile({ responses: [{ id: "cover-reserve", when: "shield-low", shieldBelow: .35,
    description: "Escape from received fire.", orders: { systems: { laser: { enabled: false } } },
    escape: { alternatives: [{ from: "bearing:incoming", seconds: 20 }], ...(sustainSeconds ? { sustainSeconds } : {}) } }] }, f.ship);
  C.assign(f.ship, escaping(50));
  f.w.turnReport = { sides: Object.fromEntries(["a", "b"].map(side => [side, { counts: {}, ships: {}, notices: [], omittedNotices: 0 }])) };
  for (const m of f.ship.inventory.filter(m => m.type === "shield")) m.shieldCharge = .1 * S.SENSOR.shieldCapacity;
  beam(f, 0, 0);
  await review(f, 0);
  assert.equal(f.ship.flight.mode, "burn");
  const first = f.ship.flightRevision;
  beam(f, 15, 0);
  await review(f, 21);
  assert.equal(f.ship.flightRevision, first + 1, "burn ended under fire: the escape renews");
  let entry = S.observe(f.w, f.ship.side).turnReport.captainActivity[f.ship.id].entries.at(-1);
  assert.equal(entry.trigger.escape.sustain.startedAt, 0);
  assert.equal(entry.trigger.escape.inputs.incomingBearing.present, true);
  beam(f, 40, 0);
  await review(f, 42);
  assert.equal(f.ship.flightRevision, first + 2);
  beam(f, 60, 0);
  await review(f, 63);
  assert.equal(f.ship.flightRevision, first + 2, "sustainSeconds bounds total escape time");
  const quiet = fixture({ modules: { drive: 2, sensor: 1, shield: 2 } });
  quiet.runtime.strategy = C.algorithms;
  C.assign(quiet.ship, escaping());
  for (const m of quiet.ship.inventory.filter(m => m.type === "shield")) m.shieldCharge = .1 * S.SENSOR.shieldCapacity;
  beam(quiet, 0, 0);
  await review(quiet, 0);
  const revision = quiet.ship.flightRevision;
  await review(quiet, 40);
  assert.equal(quiet.ship.flightRevision, revision, "no beam in the last 30 s: no renewal");
  const Play = require("../play-state.js");
  const row = Play.decisionSituation(Play.commander(S.observe(f.w, f.ship.side))).notices.captainActivity.rows
    .find(x => x.shipId === f.ship.id);
  assert.ok(row.fired.length && !row.couldNot?.length, "applied escapes are fired, never also could-not");
  assert.match(JSON.stringify(row.responseTrace), /incoming-bearing|bearing:incoming/);
});
test("shield-on-fire explicitly requested steady protection restores exact prior settings after quiet", async () => {
  const f = fixture({ modules: { drive: 2, sensor: 1, shield: 2, laser: 2 } });
  f.runtime.strategy = C.algorithms;
  assert.throws(() => Orders.compile({ preset: "shield-on-fire" }, fixture().ship), e => e.missingHardware === "shield");
  const program = Orders.compile({ preset: "shield-on-fire", params: { clearSeconds: 20, shieldMode: "steady" } }, f.ship);
  assert.equal(Orders.needsCompile(program), false);
  C.assign(f.ship, program);
  S.applyCommands(f.w, f.ship.side, { groups: [{ shipIds: [f.ship.id],
    systems: { shield: { ...Orders.shieldOnFireBase } } }] }, { assess: false });
  f.w.turnReport = { sides: Object.fromEntries(["a", "b"].map(side => [side, { counts: {}, ships: {}, notices: [], omittedNotices: 0 }])) };
  assert.equal(C.programWarnings(f.ship, program).some(w => w.code === "CAPTAIN_SHIELD_FIRE_OBSTRUCTION"), false);
  const steadyOnly = Orders.compile({ responses: [{ id: "raise", when: "incoming-beams", description: "Raise",
    orders: { systems: { shield: { strategy: "steady" } } } }] }, f.ship);
  const warning = C.programWarnings(f.ship, steadyOnly).find(w => w.code === "CAPTAIN_SHIELD_FIRE_OBSTRUCTION");
  assert.match(warning.message, /OWN_SHIELD_FIRE_OBSTRUCTION/);
  assert.match(warning.recovery, /shield-on-fire|revert/);
  // C2G3: lasers deliberately disabled by the commander — no own pulses to obstruct, so no contradicting warning;
  // re-enabling (in the draft or by the response itself) brings it back.
  const lasersOff = { systems: { laser: { enabled: false } } };
  assert.equal(C.programWarnings(f.ship, steadyOnly, lasersOff).some(w => w.code === "CAPTAIN_SHIELD_FIRE_OBSTRUCTION"), false);
  const laserId = f.ship.inventory.find(m => m.type === "laser").id;
  assert.equal(C.programWarnings(f.ship, steadyOnly, { ...lasersOff, moduleMissions: { [laserId]: { enabled: true } } })
    .some(w => w.code === "CAPTAIN_SHIELD_FIRE_OBSTRUCTION"), true, "one module re-enabled: warning kept");
  const reEnable = Orders.compile({ responses: [{ id: "raise", when: "incoming-beams", description: "Raise and fire",
    orders: { systems: { shield: { strategy: "steady" }, laser: { enabled: true } } } }] }, f.ship);
  assert.equal(C.programWarnings(f.ship, reEnable, lasersOff).some(w => w.code === "CAPTAIN_SHIELD_FIRE_OBSTRUCTION"), true,
    "a response that enables lasers keeps the warning");
  assert.throws(() => C.validateProgram({ ...steadyOnly, responses: [{ ...steadyOnly.responses[0],
    revert: { afterSeconds: 30, orders: { flight: { mode: "coast" } } } }] }), /revert\.orders may only restore systems/);
  beam(f, 0, 0);
  await review(f, 0);
  assert.equal(f.ship.systems.shield.strategy, "steady");
  assert.equal(C.responseState(f.ship.captain.program, f.ship.captainReview, f.ship).find(r => r.id === "shield-on-fire").state, "fired-awaiting-revert");
  beam(f, 10, 0);
  await review(f, 10);
  await review(f, 25);
  assert.equal(f.ship.systems.shield.strategy, "steady", "15 s since the latest received beam: still under fire");
  await review(f, 31);
  assert.equal(f.ship.systems.shield.strategy, "sync-open");
  assert.equal(f.ship.systems.shield.syncSystem, "laser");
  const entry = S.observe(f.w, f.ship.side).turnReport.captainActivity[f.ship.id].entries.at(-1);
  assert.equal(entry.trigger.revert.afterSeconds, 20);
  assert.equal(C.responseState(f.ship.captain.program, f.ship.captainReview).find(r => r.id === "shield-on-fire").state, "armed");
  beam(f, 40, 0);
  await review(f, 40);
  assert.equal(f.ship.systems.shield.strategy, "steady", "re-armed: the next received beam raises steady shields again");
});
test("G27 recovery restores held module fields after quiet damage and bank recovery, retaining later writes", async () => {
  const f = fixture({ modules: { drive: 2, sensor: 1, shield: 3, laser: 1 } });
  f.runtime.strategy = C.algorithms;
  f.w.turnReport = { sides: Object.fromEntries(["a", "b"].map(side => [side, { counts: {}, ships: {}, notices: [], omittedNotices: 0 }])) };
  const shields = f.ship.inventory.filter(m => m.type === "shield"), cap = S.SENSOR.shieldCapacity;
  shields.forEach((m, k) => { m.mission = { ...m.mission, strategy: "sync-open", syncSystem: "laser", mode: "fixed", heading: k * 2, width: 2.2 }; m.shieldCharge = cap; });
  delete shields[2].mission;
  const effective = () => shields.map(m => structuredClone(m.mission ?? f.ship.systems.shield));
  const before = effective(), hullBefore = structuredClone(f.ship.systems.shield);
  assert.throws(() => C.validateProgram({ ...Orders.compile({ orders: "x" }, f.ship), responses: [{ id: "r", when: "damage", description: "x",
    orders: { systems: { shield: { strategy: "steady" } } }, revert: { afterSeconds: 20, restore: "pre-response", orders: {} } }] }), /exactly one of orders or restore/);
  const program = Orders.compile({ responses: [
    { id: "guard", when: "damage", description: "Steady all banks", orders: { systems: { shield: { enabled: true, strategy: "steady" } } },
      revert: { afterSeconds: 20, quiet: "damage", shieldAtLeast: .5, shieldBasis: "lowest", restore: "pre-response" } },
    { id: "bank", when: "shield-low", shieldBelow: .4, shieldBasis: "lowest", description: "One bank collapsing",
      orders: { moduleMissions: { [shields[1].id]: { strategy: "steady" } } } }] }, f.ship);
  C.assign(f.ship, program);
  assert.match(C.responseState(f.ship.captain.program, f.ship.captainReview).find(r => r.id === "guard").recovery,
    /after 20 s without own damage and lowest shield ≥ 0\.5: restore pre-response settings; flight\/capture unchanged/);
  await review(f, 0);
  f.ship.inventory.find(m => m.type === "drive").hp -= 1;
  await review(f, 1);
  assert.ok(shields.every(m => (m.mission || f.ship.systems.shield).strategy === "steady"));
  beam(f, 10, 0); shields[0].shieldCharge = .3 * cap;
  await review(f, 15);
  assert.equal(shields[1].missionOwners.strategy.id, "bank");
  await review(f, 25);
  assert.equal(shields[0].mission.strategy, "steady", "quiet 24 s but lowest bank 0.3 < 0.5: no recovery yet (received beams are ignored with quiet:'damage')");
  shields[0].shieldCharge = cap;
  await review(f, 30);
  before[1].strategy = "steady";
  assert.deepEqual(effective(), before, "recovery reveals the base, including the later captain write to one bank");
  assert.deepEqual(f.ship.systems.shield, hullBefore);
  const entry = S.observe(f.w, f.ship.side).turnReport.captainActivity[f.ship.id].entries.at(-1);
  assert.equal(entry.trigger.revert.restore, "pre-response");
  assert.equal(entry.trigger.revert.quiet, "damage");
  assert.equal(entry.trigger.revert.shieldBasis, "lowest");
  shields[1].shieldCharge = .3 * cap;
  await review(f, 36);
  assert.equal(shields[1].mission.strategy, "steady", "lowest bank 0.3 fires although aggregate is about 0.77");
  const bank = S.observe(f.w, f.ship.side).turnReport.captainActivity[f.ship.id].entries.at(-1);
  assert.equal(bank.trigger.basis, "lowest");
  assert.equal(bank.trigger.moduleId, shields[1].id);
});
test("G28 shield stagger phases enabled banks from one hull order; facing basis reads the banks covering the received bearing", async () => {
  const f = fixture({ modules: { drive: 2, sensor: 1, shield: 4 } });
  f.runtime.strategy = C.algorithms;
  f.w.turnReport = { sides: Object.fromEntries(["a", "b"].map(side => [side, { counts: {}, ships: {}, notices: [], omittedNotices: 0 }])) };
  const shields = f.ship.inventory.filter(m => m.type === "shield").sort((a, b) => a.id.localeCompare(b.id)), cap = S.SENSOR.shieldCapacity;
  const group = (shield, extra = {}) => ({ groups: [{ shipIds: [f.ship.id], systems: { shield }, ...extra }] });
  const schedule = { period: 6, duty: .4, phase: 1 };
  const rejected = (command, pattern) => assert.throws(() => S.validateCommands(f.w, f.ship.side, command),
    e => e.issues.some(i => i.code === "SHIELD_STAGGER" && pattern.test(i.path + " " + i.message)));
  rejected(group({ stagger: true, strategy: "steady" }), /strategy/);
  rejected(group({ stagger: true, strategy: "cycle", schedule }, { moduleMissions: { [shields[0].id]: { schedule } } }), /conflicts with stagger/);
  const command = group({ stagger: true, strategy: "cycle", schedule }, { moduleMissions: { [shields[3].id]: { enabled: false } } });
  assert.deepEqual(S.validateCommands(f.w, f.ship.side, command).shieldStagger[0].modules,
    { [shields[0].id]: 1, [shields[1].id]: 3, [shields[2].id]: 5 }, "three enabled banks at phase + i*period/3; the disabled bank is skipped");
  S.applyCommands(f.w, f.ship.side, command, { assess: false });
  assert.equal(Object.hasOwn(f.ship.systems.shield, "stagger"), false, "stagger is an instruction, not a stored setting");
  assert.deepEqual(shields.slice(0, 3).map(m => m.mission.schedule.phase), [1, 3, 5]);
  assert.equal(shields[3].mission.enabled, false);
  shields[3].mission.enabled = true;
  rejected(group({ stagger: true, strategy: "cycle", schedule }, { moduleMissions: Object.fromEntries(shields.slice(1).map(m => [m.id, { enabled: false }])) }),
    /at least two enabled/);

  shields.forEach((m, k) => { m.mission = { ...m.mission, mode: "fixed", heading: k < 2 ? 0 : Math.PI, width: 1, strategy: "steady" };
    m.shieldCharge = k < 2 ? .2 * cap : cap; });
  C.assign(f.ship, Orders.compile({ responses: [{ id: "front", when: "shield-low", shieldBelow: .4, shieldBasis: "facing",
    description: "Banks facing the received fire are low", orders: { systems: { shield: { stagger: true, strategy: "cycle", schedule } } } }] }, f.ship));
  await review(f, 0);
  assert.ok(shields.every(m => m.mission.strategy === "steady"), "no received bearing: aggregate 0.6 is above 0.4");
  beam(f, 4, .1);
  await review(f, 5);
  assert.deepEqual(shields.map(m => m.mission.schedule?.phase), [1, 2.5, 4, 5.5], "the response staggers all four live banks");
  assert.ok(shields.every(m => m.mission.strategy === "cycle"));
  const entry = S.observe(f.w, f.ship.side).turnReport.captainActivity[f.ship.id].entries.at(-1);
  assert.equal(entry.trigger.basis, "facing-banks");
  assert.equal(entry.trigger.modules, 2);
  assert.equal(entry.trigger.shield, .2);
  const P = require("../play-state.js"), view = P.commander(S.observe(f.w, f.ship.side));
  const effective = [];
  let next = { kind: "orders", id: f.ship.id, facet: "schedules" };
  while (next) { const page = P.inspect(view, next); effective.push(...page.data); next = page.next; }
  assert.equal(effective.filter(m => m.type === "shield").length, 4);
  for (const module of effective.filter(m => m.type === "shield")) {
    assert.equal(module.owners.schedule.kind, "reflex");
    assert.equal(module.overrides[0].responseId, "front");
    assert.equal(module.overrides[0].trigger.shieldBelow, .4);
    assert.equal(module.schedule.phase, shields.find(m => m.id === module.moduleId).mission.schedule.phase);
    assert.match(module.overrides[0].ends.when, /superseded/);
  }
  assert.equal(Orders.shieldReserve({ ...f.ship, incomingBeams: { groups: [{ bearing: Math.PI / 2, lastAt: 5 }] } },
    { shieldCapacity: cap }, "facing").fraction, 0, "no bank covers that bearing: zero coverage, not the aggregate");
});
test("G29 coverage-loss fires at the first own review after delivered fire finds raised facing cover low; facing is in the commander schema", async () => {
  const f = fixture({ modules: { drive: 2, sensor: 1, shield: 2 } }), Commands = require("../play-commands.js");
  f.runtime.strategy = C.algorithms;
  f.w.turnReport = { sides: Object.fromEntries(["a", "b"].map(side => [side, { counts: {}, ships: {}, notices: [], omittedNotices: 0 }])) };
  const [steady, cycling] = f.ship.inventory.filter(m => m.type === "shield").sort((a, b) => a.id.localeCompare(b.id)), cap = S.SENSOR.shieldCapacity;
  steady.mission = { ...steady.mission, mode: "fixed", heading: 0, width: 1, strategy: "steady", enabled: true };
  cycling.mission = { ...cycling.mission, mode: "fixed", heading: 0, width: 1, strategy: "cycle", enabled: true, schedule: { period: 4, duty: .25, phase: 0 } };
  steady.shieldCharge = .2 * cap; cycling.shieldCharge = cap;
  const response = { id: "cover", when: "coverage-loss", coverageBelow: .3, description: "Hold the cycling bank up under fire",
    orders: { moduleMissions: { [cycling.id]: { strategy: "steady" } } } };
  assert.doesNotThrow(() => Commands.validate({ ships: [f.ship.id], snapshotId: "s", responses: [response,
    { id: "front", when: "shield-low", shieldBelow: .4, shieldBasis: "facing", description: "x", orders: { systems: { shield: { strategy: "steady" } } } }] },
  Commands.setCaptainOrders), "the commander schema offers coverage-loss and the facing basis the engine accepts");
  for (const [bad, field] of [[{ ...response, coverageBelow: undefined }, "coverageBelow"], [{ ...response, pressureSeconds: 0 }, "pressureSeconds"],
    [{ ...response, when: "damage", coverageBelow: .3 }, "coverageBelow"]])
    assert.throws(() => C.validateProgram(Orders.compile({ responses: [bad] }, f.ship)), e => JSON.stringify(e.issues || e.message).includes(field));
  C.assign(f.ship, Orders.compile({ responses: [response] }, f.ship));
  f.runtime.defaultCaptains = false; // Measure the authored reflex cadence in isolation.
  assert.equal(f.ship.captain.program.watch, undefined);
  assert.equal(f.ship.captain.program.reviewSeconds, 5);
  const coverage = Orders.protectiveCoverage(f.ship, { shieldCapacity: cap }, { at: 0, bearing: .1 });
  assert.deepEqual([coverage.fraction, coverage.mean, coverage.covering], [.1, .225, 2], "worst instant: only the drained steady bank is raised");
  await review(f, 0);
  assert.equal(cycling.mission.strategy, "cycle", "low raised cover alone is not pressure");
  steady.shieldCharge = cap;
  beam(f, .5, .1);
  await review(f, 1);
  assert.equal(cycling.mission.strategy, "cycle", "under fire, but the worst raised facing cover is 50%");
  steady.shieldCharge = .2 * cap;
  await review(f, 2);
  assert.equal(cycling.mission.strategy, "steady", "fires at the next own review, inside reviewSeconds, without a watch");
  const entry = S.observe(f.w, f.ship.side).turnReport.captainActivity[f.ship.id].entries.at(-1);
  assert.equal(entry.trigger.coverage, .1);
  assert.equal(entry.trigger.below, .3);
  assert.equal(entry.trigger.bearingBasis, "latest-received");
  assert.equal(entry.trigger.coveringBanks, 2);
  assert.equal(entry.trigger.pressure.beamAge, 1.5);
  assert.match(entry.trigger.basis, /not survivability/);
  const state = () => C.responseState(f.ship.captain.program, f.ship.captainReview)[0];
  assert.equal(state().state, "fired-awaiting-rearm");
  assert.match(state().latency, /first review after pressure/);
  await review(f, 3);
  assert.equal(state().state, "fired-awaiting-rearm", "re-arming waits for the ordinary reviewSeconds review");
  await review(f, 7);
  assert.equal(state().state, "armed", "raised facing cover is (0.2+1)/2 again: re-armed");
  cycling.mission.strategy = "cycle";
  await review(f, 40);
  assert.equal(cycling.mission.strategy, "cycle", "the beam aged out of pressureSeconds: no pressure, no firing");
  assert.equal(state().lastFiredAt, 2);
});
test("G33 low-bank propulsion protection is commander-selected, faces received fire and never manufactures shield charge", async () => {
  const f = fixture({ modules: { drive: 2, sensor: 1, shield: 2, laser: 1 } });
  f.runtime.strategy = C.algorithms;
  const program = Orders.compile({ preset: "hold-site", params: { shieldMode: "steady", facing: "incoming" } }, f.ship);
  C.assign(f.ship, program);
  for (const m of f.ship.inventory.filter(m => m.type === "shield")) m.shieldCharge = 0;
  const flight = S.clone(f.ship.flight);
  beam(f, 0, Math.PI / 2);
  await review(f, 0);
  for (const m of f.ship.inventory.filter(m => m.type === "shield")) {
    assert.equal(m.mission.strategy, "steady");
    assert.equal(m.mission.heading, Math.PI / 2);
    assert.equal(m.shieldCharge, 0);
  }
  assert.deepEqual(f.ship.flight, flight);
  const summary = Orders.autonomySummary(f.ship);
  assert.ok(summary.reflexes > 0);
  assert.equal(summary.modelWatch, "not-configured");
  assert.match(summary.line, /Reflex:[1-9]\/model:off/);
  assert.deepEqual(program.authority.flightModes, [], "In-place protection cannot authorize a retreat.");
  assert.ok(summary.next.some(r => r.when === "shield-low" && r.writes.includes("shield")));
});
test("hold-site explicit steady keeps capture and orbit, restores prior shields; escape on a capture hull warns", async () => {
  const f = fixture({ modules: { drive: 2, capture: 1, sensor: 1, shield: 2, laser: 1 } });
  f.runtime.strategy = C.algorithms;
  const bodyId = f.w.bodies.find(b => b.kind === "moon").id, body = f.w.bodies.find(b => b.id === bodyId), pose = S.bodyPose(f.w.bodies, bodyId, 0);
  f.ship.layer = 0;
  Object.assign(f.ship, { x: pose.x + body.radius + 80, y: pose.y, vx: pose.vx, vy: pose.vy + Math.sqrt(body.mu / (body.radius + 80)) });
  S.applyCommands(f.w, f.ship.side, { groups: [{ shipIds: [f.ship.id], flight: { mode: "capture", bodyId },
    systems: { shield: { ...Orders.shieldOnFireBase } } }] }, { assess: false });
  f.w.turnReport = { sides: Object.fromEntries(["a", "b"].map(side => [side, { counts: {}, ships: {}, notices: [], omittedNotices: 0 }])) };
  assert.throws(() => Orders.compile({ preset: "hold-site" }, fixture({ modules: { drive: 2, capture: 1 } }).ship), e => e.missingHardware === "shield");
  assert.throws(() => Orders.compile({ preset: "evade-and-shield" }, f.ship), e => e.field === "params.allowFlightChange");
  const escape = Orders.compile({ preset: "evade-and-shield", params: { allowFlightChange: true } }, f.ship);
  const warning = C.programWarnings(f.ship, escape).find(w => w.code === "CAPTAIN_ESCAPE_ABANDONS_SITE");
  assert.match(warning.message, new RegExp(`leaves its capture site at ${bodyId}`));
  assert.match(warning.recovery, /preset:'hold-site'/);
  const program = Orders.compile({ preset: "hold-site", params: { clearSeconds: 20, shieldMode: "steady" } }, f.ship);
  assert.equal(Orders.needsCompile(program), false);
  assert.ok(program.responses.every(r => !r.orders.flight && !r.escape && !r.cover));
  assert.deepEqual(C.programWarnings(f.ship, program), [], "no departure, no unrestored steady shields");
  C.assign(f.ship, program);
  const flight = S.clone(f.ship.flight);
  beam(f, 0, 0);
  await review(f, 0);
  assert.equal(f.ship.systems.shield.strategy, "steady");
  assert.deepEqual(f.ship.flight, flight, "capture task and site orbit unchanged");
  beam(f, 10, 0);
  await review(f, 10);
  await review(f, 31);
  assert.equal(f.ship.systems.shield.strategy, "sync-open");
  assert.equal(f.ship.systems.shield.syncSystem, "laser");
  assert.deepEqual(f.ship.flight, flight);
  assert.match(C.responseState(f.ship.captain.program, f.ship.captainReview).find(r => r.id === "hold-site-fire").recovery, /pre-response/);
});
test("G32 defensive presets keep actual own pulses clear under fire unless steady is explicitly requested", async () => {
  const Combat = require("../combat-model.js"), Battle = require("../system-battle.js");
  const cases = [["hold-site", "beams"], ["hold-site", "damage"], ["hold-site", "bank"],
    ["shield-on-fire", "beams"], ["shield-on-fire", "damage"], ["evade-and-shield", "beams"]];
  for (const [preset, trigger] of cases) for (const shieldMode of ["auto", "steady"]) {
    const f = fixture({ modules: { drive: 2, sensor: 1, shield: 2, laser: 1 } });
    f.runtime.strategy = C.algorithms;
    const contact = { id: "aim-track", kind: "track", layer: 2, x: 500, y: 100, vx: 0, vy: 0,
      epoch: 0, deliveredAt: 0, measurementEpoch: 0, positionSigma: .01, velocitySigma: 0, observations: 4 };
    replaceDeliveredContacts(f.w, f.ship.side, [{ ...contact, ownerId: f.ship.id }]);
    for (const [i, ship] of f.w.ships.entries()) {
      Object.assign(ship, { x: 100 + i * 400, y: 100, vx: 0, vy: 0, layer: 2, flight: { mode: "coast" } });
      S.applyCommands(f.w, ship.side, { groups: [{ shipIds: [ship.id], systems: {
        sensor: { mode: "off", active: false }, laser: { enabled: i === 0, mode: i === 0 ? "track" : "auto", targetId: i === 0 ? contact.id : null },
        shield: { enabled: i === 0, strategy: "cycle", width: 2 * Math.PI, schedule: { period: 4, duty: .5, phase: 1 } },
      } }] }, { assess: false });
    }
    const before = f.ship.inventory.filter(m => m.type === "shield").map(m => S.clone(m.mission));
    C.assign(f.ship, Orders.compile({ preset, params: { shieldMode, clearSeconds: 10 } }, f.ship));
    await review(f, 0);
    if (trigger === "beams") beam(f, 30, 0);
    else if (trigger === "damage") f.ship.inventory.find(m => m.type === "drive").hp -= 1;
    else for (const m of f.ship.inventory.filter(m => m.type === "shield")) m.shieldCharge = .1 * S.SENSOR.shieldCapacity;
    await review(f, 30);
    assert.ok(Object.values(f.ship.captainReview.responses || {}).some(r => r.at === 30), `${preset}/${trigger} must actually fire`);
    const activity = f.w.events.findLast(e => e.type === "captain-decision" && e.shipId === f.ship.id)?.activity;
    assert.match(activity.applied, shieldMode === "auto" ? /systems:shield→laser-synchronized/ : /systems:shield→steady/,
      "the commander row must identify the actual protective write, not imply re-steadying");
    await Battle.enter(f.w, S, [[f.ship.id]]);
    const cfg = S.clone(f.w.engagement.config);
    Battle.discard(f.w);
    Object.assign(cfg, { mu: 0, assumedAcceleration: 0, ownShieldBlocksFire: true });
    const run = Combat.createInteractiveRun(cfg, {
      deliveredContacts: body => body.id === f.ship.id ? [contact] : [], retainContacts: true });
    try {
      await run.start();
      const result = await run.advance({}, 1);
      const pulses = result.events.filter(e => e.type === "fire" && e.actorId === f.ship.id);
      if (shieldMode === "auto") {
        assert.ok(pulses.length > 0, `${preset}/${trigger}: own shields must permit actual finite pulses under fire`);
        assert.ok(!result.events.some(e => e.type === "fire-withheld" && e.actorId === f.ship.id && e.reason === "own-active-shield"));
      } else {
        assert.equal(pulses.length, 0, `${preset}/${trigger}: explicit steady intentionally blocks fire`);
        assert.ok(result.events.some(e => e.type === "fire-withheld" && e.reason === "own-active-shield"));
      }
    } finally { run.close(); }
    if (preset !== "evade-and-shield") {
      for (const m of f.ship.inventory.filter(m => m.type === "shield")) m.shieldCharge = S.SENSOR.shieldCapacity;
      await review(f, 61);
      assert.deepEqual(f.ship.inventory.filter(m => m.type === "shield").map(m => m.mission), before,
        `${preset}: quiet recovery restores exact prior per-module settings, not an inferred preset`);
    }
  }
  const unarmed = fixture({ modules: { drive: 2, shield: 1 } });
  assert.equal(Orders.compile({ preset: "hold-site" }, unarmed.ship).responses[0].orders.systems.shield.strategy, "steady");
  assert.throws(() => Orders.compile({ preset: "hold-site", params: { shieldMode: "cycle" } }, unarmed.ship),
    e => e.field === "params.shieldMode");
});
test("G32 validation reports unsupported contact guidance and damage response progress without hidden-target access", async () => {
  const f = fixture({ modules: { drive: 2, sensor: 1, warhead: 1, shield: 1 } });
  f.runtime.strategy = C.algorithms;
  Object.assign(f.ship, { x: 100, y: 100, vx: 0, vy: 0, layer: 2 });
  Object.assign(f.ship.systems.sensor, { mode: "fixed", heading: Math.PI, width: .2, active: true });
  replaceDeliveredContacts(f.w, f.ship.side, [{ id: "delivered-target", ownerId: f.ship.id, kind: "track", layer: 2,
    x: 1000, y: 100, vx: 0, vy: 0, epoch: 0, deliveredAt: 0, positionSigma: 1, velocitySigma: .1 }]);
  const command = { groups: [{ shipIds: [f.ship.id], flight: { mode: "strike", contactId: "delivered-target", horizon: 60 } }] };
  const validate = () => S.validateCommands(f.w, f.ship.side, command, { assess: false, combatWarnings: false });
  const warning = validate().warnings.find(w => w.code === "CONTACT_GUIDANCE_REFRESH_UNSUPPORTED");
  assert.ok(warning && warning.blocking === false && warning.correctiveEdit.field === "systems.sensor");
  const enemy = f.w.ships.find(s => s.side !== f.ship.side);
  Object.assign(enemy, { x: -100000, y: 300000, vx: 600 });
  assert.deepEqual(validate().warnings.find(w => w.code === warning.code), warning);
  command.groups[0].systems = { sensor: { mode: "track", targetId: "delivered-target", width: 1 } };
  assert.ok(!(validate().warnings || []).some(w => w.code === warning.code));
  C.assign(f.ship, Orders.compile({ responses: [{ id: "damage", when: "damage", minHpLoss: 1,
    description: "Protect", orders: { systems: { shield: { enabled: true } } } }] }, f.ship));
  await review(f, 0);
  f.ship.inventory.find(m => m.type === "drive").hp -= .4;
  await review(f, 30);
  const state = S.observe(f.w, f.ship.side).own.find(s => s.id === f.ship.id).captain.responseState[0];
  assert.equal(state.state, "armed");
  assert.equal(state.damageProgress.lossSinceLastFire, .4);
  assert.equal(state.damageProgress.threshold, 1);
  assert.equal(state.lastFiredAt, undefined, "a threshold not reached is not an officer failure");
});
test("G28 pre-response recovery restores only response-held fields; commander edits after the latch are the new baseline", async () => {
  const f = fixture({ modules: { drive: 2, sensor: 1, shield: 2, laser: 1 } });
  f.runtime.strategy = C.algorithms;
  f.w.turnReport = { sides: Object.fromEntries(["a", "b"].map(side => [side, { counts: {}, ships: {}, notices: [], omittedNotices: 0 }])) };
  const shields = f.ship.inventory.filter(m => m.type === "shield"), laser = f.ship.inventory.find(m => m.type === "laser");
  const command = (group, at) => { f.w.time = at; S.applyCommands(f.w, f.ship.side, { groups: [{ shipIds: [f.ship.id], ...group }] }, { assess: false }); };
  command({ systems: { shield: { enabled: true, strategy: "cycle", mode: "fixed", heading: .5, width: 2 }, laser: { enabled: true, mode: "fixed", heading: 1, width: 1 } } }, 0);
  C.assign(f.ship, Orders.compile({ responses: [{ id: "guard", when: "damage", description: "Steady shields, open laser",
    orders: { systems: { shield: { strategy: "steady" }, laser: { mode: "auto" } } },
    revert: { afterSeconds: 20, quiet: "damage", restore: "pre-response" } }] }, f.ship));
  await review(f, 0);
  f.ship.inventory.find(m => m.type === "drive").hp -= 1;
  await review(f, 1);
  assert.equal(f.ship.systems.shield.strategy, "steady");
  assert.equal(f.ship.systems.laser.mode, "auto");
  assert.deepEqual([f.ship.systemOwners.shield.strategy.kind, f.ship.systemOwners.shield.strategy.id], ["reflex", "guard"]);
  // Commander, after the latch: re-aims the laser (a field the response set), turns the shield arc (untouched by it)
  // and pins one bank to the response's own value.
  command({ systems: { laser: { mode: "fixed", heading: -2.33, width: .5 }, shield: { heading: 2 } },
    moduleMissions: { [shields[0].id]: { strategy: "steady" } } }, 10);
  await review(f, 15);
  assert.equal(f.ship.systems.shield.strategy, "steady", "not quiet for 20 s yet");
  await review(f, 21);
  assert.deepEqual(S.clone(f.ship.systems.laser), { ...f.ship.systems.laser, mode: "fixed", heading: -2.33, width: .5 }, "commander laser edit is never reverted");
  assert.equal(laser.mission.mode, "fixed");
  assert.equal(f.ship.systems.shield.strategy, "cycle", "response-held hull field restored");
  assert.equal(f.ship.systems.shield.heading, 2, "field the response never changed keeps the commander's later value");
  assert.equal(shields[0].mission.strategy, "steady", "commander set the response's value after the latch: new baseline");
  assert.equal(shields[1].mission.strategy, "cycle");
  assert.ok(shields.every(m => m.mission.heading === 2));
  assert.equal(f.ship.systemOwners.shield.strategy.kind, "commander", "restored field returns to its previous owner");
  assert.equal(shields[0].missionOwners.strategy.kind, "commander");
  const entry = S.observe(f.w, f.ship.side).turnReport.captainActivity[f.ship.id].entries.at(-1);
  assert.equal(entry.trigger.revert.restore, "pre-response");
  assert.match(entry.trigger.revert.kept, /laser\.mode/);
  assert.match(entry.trigger.revert.kept, new RegExp(`${shields[0].id}\\.strategy`));
  // Re-firing before recovery: an edit made between firings becomes the baseline, not the first firing's snapshot.
  f.ship.inventory.find(m => m.type === "drive").hp -= 1;
  await review(f, 40);
  assert.equal(f.ship.systems.shield.strategy, "steady");
  command({ systems: { shield: { strategy: "sync-closed", syncSystem: "laser" } }, resetModuleMissions: ["shield"] }, 45);
  f.ship.inventory.find(m => m.type === "drive").hp -= 1;
  await review(f, 46);
  assert.equal(f.ship.systems.shield.strategy, "steady");
  await review(f, 70);
  assert.equal(f.ship.systems.shield.strategy, "sync-closed", "restores the commander's between-firings value");
  assert.ok(shields.every(m => m.mission.strategy === "sync-closed"));
});
test("G26 a captain program for a staged separation child validates and installs at the split epoch", () => {
  const f = fixture({ modules: { drive: 3, sensor: 1, shield: 2, laser: 2 } });
  const moving = f.ship.inventory.filter(m => ["laser", "shield"].includes(m.type) || m.id.endsWith("drive-3")).map(m => m.id);
  const child = { id: "a-child", side: "a", alive: true, inventory: f.ship.inventory.filter(m => moving.includes(m.id)) };
  const program = Orders.compile({ preset: "shield-on-fire" }, child);
  const command = { reconfigure: [{ kind: "separate", shipId: f.ship.id, moduleIds: moving, childId: "a-child" }],
    groups: [{ shipIds: ["a-child"], captain: program, systems: { shield: { ...Orders.shieldOnFireBase } } }] };
  S.validateCommands(f.w, "a", command, { assess: false });
  S.applyCommands(f.w, "a", command, { assess: false });
  const split = f.w.ships.find(s => s.id === "a-child");
  assert.deepEqual(split.captain.program.responses.map(r => r.id), ["shield-on-fire", "shield-on-damage"]);
  assert.equal(split.systems.shield.strategy, "sync-open");
  assert.notDeepEqual(f.ship.captain.program.responses?.map(r => r.id), ["shield-on-fire", "shield-on-damage"], "the parent keeps its own program");
});
test("G21 a fully blocked escape applies shields only, reports why and never flies into a body", async () => {
  const f = fixture({ modules: { drive: 2, sensor: 1, shield: 2 } });
  f.runtime.strategy = C.algorithms;
  nearMoon(f);
  C.assign(f.ship, Orders.compile({ preset: "evade-and-shield", responses: [] }, f.ship));
  const r = f.ship.captain.program.responses[0];
  r.escape = { alternatives: [{ heading: Math.PI }] };
  const flight = S.clone(f.ship.flight);
  for (const m of f.ship.inventory.filter(m => m.type === "shield")) m.shieldCharge = .1 * S.SENSOR.shieldCapacity;
  beam(f, 0, 0);
  await review(f, 0);
  assert.deepEqual(f.ship.flight, flight, "no flight into the moon");
  assert.equal(f.ship.inventory.find(m => m.type === "shield").mission.heading, 0, "shields still face the fire");
  const Play = require("../play-state.js");
  const notices = Play.decisionSituation(Play.commander(S.observe(f.w, f.ship.side))).notices.captainActivity;
  assert.match(notices.summary, new RegExp(`could not act as programmed: ${f.ship.id}`));
  assert.match(notices.rows[0].couldNot[0], /escape blocked: alt0 surface-collision/);
});
test("G21 evasive watch options are offered to Decision1 when the own-hardware surface forecast is clear", () => {
  const f = fixture({ modules: { drive: 2, sensor: 1, shield: 1 } });
  const program = Orders.compile({ orders: "Evade if pressed.", options: [{ id: "jink", label: "Jink", chooseWhen: "under fire",
    change: { flight: { mode: "evasive", duration: 30 } } }] }, f.ship);
  C.assign(f.ship, program);
  const packet = { ...C.observation(f.w, S, f.ship, null), standingOrders: program };
  assert.deepEqual(packet.optionSafety, { jink: { clear: true } });
  assert.deepEqual(packet.own.inventory.map(m => m.serial), f.ship.inventory.map(m => m.serial));
  const bound = Orders.bindActions(program, packet, orders => C.authorize({ kind: "propose", orders }, packet));
  assert.deepEqual(bound.omitted, []);
  assert.deepEqual(bound.actions.map(a => a.target), ["jink"]);
});
test("G21 preset hardware errors name the missing module and the presets that do compile", () => {
  const f = fixture({ modules: { drive: 2, sensor: 1, shield: 1, laser: 1 } });
  const error = (() => { try { Orders.compile({ orders: "Dig.", preset: "excavate-under-fire" }, f.ship); } catch (e) { return e; } })();
  assert.equal(error.code, "CAPTAIN_PROGRAM");
  assert.equal(error.missingHardware, "capture");
  assert.match(error.message, /excavate-under-fire needs operational capture hardware; a-1 has none\. Compatible presets for a-1: .*evade-and-shield/);
  assert.ok(error.compatiblePresets.includes("hold-and-defend"));
  assert.match(error.issues[0].recovery, /^Use preset:"/);
  const unarmed = fixture({ modules: { sensor: 1 } });
  const none = (() => { try { Orders.compile({ preset: "evade-and-shield" }, unarmed.ship); } catch (e) { return e; } })();
  assert.equal(none.missingHardware, "drive or shield");
});
test("G21 validation returns a per-hull resolved policy with executability, gates, escape proofs and latency", async () => {
  const f = fixture({ modules: { drive: 2, sensor: 1, shield: 2 } });
  f.w.phase = "planning";
  const program = Orders.compile({ preset: "evade-and-shield", options: [
    { id: "flee", label: "Flee", chooseWhen: "a enemy closes", action: { verb: "evade", from: "nearestContact" } }] }, f.ship);
  const command = { groups: [{ shipIds: [f.ship.id], captain: program }] };
  const unassessed = S.validateCommands(f.w, f.ship.side, command, { assess: false }).captainPolicy[0].reflexes[0];
  assert.equal(unassessed.escape.status, "rechecked-at-trigger");
  assert.equal(unassessed.escape.incomingBearingsCovered, undefined, "Structural validation cannot certify sampled physical coverage.");
  assert.equal(unassessed.departurePreview, undefined);
  const result = S.validateCommands(f.w, f.ship.side, command);
  const view = result.captainPolicy[0];
  assert.equal(view.shipId, f.ship.id);
  assert.deepEqual(view.hardware, { drive: 2, sensor: 1, shield: 2 });
  assert.equal(view.compile, "none: deterministic preset");
  assert.deepEqual(view.options.map(o => [o.id, o.status, o.reason]), [["flee", "not-now", "enemy-track-unavailable"]]);
  assert.ok(view.options.every(o => o.gates.some(g => g.kind === "prose" && g.judgedBy === "Decision1")));
  assert.equal(view.reflexes[0].gate.kind, "predicate");
  assert.equal(view.reflexes[0].escape.status, "executable-now");
  assert.equal(view.reflexes[0].escape.incomingBearingsCovered, "8/8", "All sampled lateral directions clear this body's distant arrival layer.");
  assert.equal(view.reflexes[0].escape.scope, "public-surface-clearance-only");
  assert.match(view.latency.meaning, /pauses/);
  assert.match(view.countsDiffer, /hardware/);
  const Play = require("../play-state.js");
  const summary = Play.validationSummary({ ...result, valid: true });
  assert.equal(summary.captainPolicy[0].ship, f.ship.id);
  assert.equal(summary.captainPolicy[0].preset, "evade-and-shield");
  assert.ok(Buffer.byteLength(JSON.stringify(summary.captainPolicy[0])) <= 1800);
  assert.match(summary.captainLatency, /Decision1 \(warm\): ~0\.3–1 s wall, 0 s simulated/);
  const standing = S.clone(f.ship.flight);
  C.assign(f.ship, program); f.runtime.strategy = C.algorithms;
  await review(f, 0);
  assert.deepEqual(f.ship.flight, standing, "Clear sampled geometry does not fire a response without its delivered trigger.");
});
