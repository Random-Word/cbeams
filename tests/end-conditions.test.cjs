"use strict";
const test = require("node:test"), assert = require("node:assert/strict");
const S = require("../system-model.js"), End = require("../end-conditions.js");
const Public = require("../public-relic-rules.js"), Play = require("../play-state.js");
const Battle = require("../system-battle.js");
test("a recovered star site qualifies through ordinary delivered sensing with sufficient paid aperture", () => {
  const w = S.create(1573, 73, { budget: 25 });
  for (const side of ["a", "b"]) {
    const plan = S.observe(w, side).plan;
    plan.ships = plan.ships.slice(0, 1);
    plan.ships[0].modules = { drive: 8, sensor: 2, capture: 1, laser: 2, shield: 2 };
    S.deploy(w, side, plan);
  }
  const ship = w.ships[0], star = w.bodies.find(body => body.id === "star"),
    radius = star.radius + 80, speed = Math.sqrt(star.mu / radius);
  End.recoverImpact(w, S.relics(w)[0], "star", 0);
  assert.equal(S.observe(w, "a").relic.anchored.fixes.some(fix => fix.bodyId === "star"), false);
  for (let time = 0; time <= 210; time += 5) {
    w.time = time;
    const angle = speed / radius * time;
    Object.assign(ship, { layer: 0, x: radius * Math.cos(angle), y: radius * Math.sin(angle),
      vx: -speed * Math.sin(angle), vy: speed * Math.cos(angle) });
    Object.assign(ship.systems.sensor, { mode: "fixed", heading: angle + Math.PI, width: .1, active: false });
    S.remember(w); S.sense(w); S.deliver(w);
  }
  assert.equal(w.intel.a.bodyEvidence.star.basis, "delivered-body-survey");
  assert.ok(S.observe(w, "a").relic.anchored.fixes.some(fix => fix.bodyId === "star"));
  assert.equal(S.observe(w, "b").relic.anchored.fixes.some(fix => fix.bodyId === "star"), false);
});
test("fresh post-pickup sensing reopens a body site so co-located recovered relics remain retrievable", () => {
  const w = S.create(1573, 73, { budget: 25 });
  for (const side of ["a", "b"]) {
    const plan = S.observe(w, side).plan;
    plan.ships = plan.ships.slice(0, 1);
    plan.ships[0].modules = { drive: 8, sensor: 2, capture: 2, laser: 1, shield: 2 };
    S.deploy(w, side, plan);
  }
  const ship = w.ships[0], star = w.bodies.find(body => body.id === "star"),
    radius = star.radius + 80, speed = Math.sqrt(star.mu / radius),
    slots = ship.inventory.filter(module => module.type === "capture");
  for (const relic of S.relics(w).slice(0, 2)) End.recoverImpact(w, relic, "star", 0);
  const survey = (from, to) => {
    for (let time = from; time <= to; time += 5) {
      w.time = time;
      const angle = speed / radius * time;
      Object.assign(ship, { layer: 0, x: radius * Math.cos(angle), y: radius * Math.sin(angle),
        vx: -speed * Math.sin(angle), vy: speed * Math.cos(angle) });
      Object.assign(ship.systems.sensor, { mode: "fixed", heading: angle + Math.PI, width: .1, active: false });
      S.remember(w); S.sense(w); S.deliver(w);
    }
  };
  const capture = slot => {
    S.applyCommands(w, "a", { groups: [{ shipIds: [ship.id],
      flight: { mode: "capture", bodyId: "star", moduleId: slot.id } }] }, { assess: false });
    S.capture(w, 0); w.sites.star.excavation = 3600;
    w.time += 300; S.capture(w, 300);
  };
  survey(0, 210); capture(slots[0]);
  assert.equal(S.relics(w)[0].kind, "carried"); assert.equal(S.relics(w)[1].kind, "body");
  const previous = w.intel.a.securedSites.star;
  survey(510, 620);
  assert.equal(previous.supersededAt, undefined, "old in-flight photons cannot reopen a secured site");
  survey(625, 720);
  assert.equal(previous.supersededBy, undefined, "the admitted prior record remains immutable");
  assert.notEqual(w.intel.a.securedSites.star, previous);
  assert.equal(w.intel.a.securedSites.star.supersededBy, "fresh-post-result-survey");
  capture(slots[1]);
  assert.equal(S.relics(w)[1].kind, "carried");
  assert.deepEqual(S.relics(w).slice(0, 2).map(relic => relic.moduleId), slots.map(slot => slot.id));
});
function fixture() {
  const ship = side => ({ id: side, side, alive: true, layer: 0, x: 1000, y: 0, vx: 10, vy: 0,
    inventory: ["capture", "drive", "laser"].map(type => ({ id: `${side}-${type}`, type, hp: 1 })) });
  return { phase: "planning", time: 12, rules: { version: 17, outerRadius: 4000 },
    objectives: { target: 2, total: 3, score: { a: 0, b: 0 } },
    ships: [ship("a"), ship("b")], sites: {}, events: [],
    bodies: [{ id: "star", kind: "star", parentId: null, radius: 10, mu: 1000 }],
    relics: [{ kind: "body", bodyId: "star" }, { kind: "body", bodyId: "star" }, { kind: "body", bodyId: "star" }] };
}
function destroy(w, side, type) {
  for (const ship of w.ships.filter(s => !side || s.side === side))
    for (const m of ship.inventory) if (!type || m.type === type) m.hp = 0;
}
function loaded(w, side = "a") {
  const ship = w.ships.find(s => s.side === side);
  Object.assign(w.relics[0], { kind: "carried", moduleId: `${side}-capture`, carrierId: "stale-alias" });
  return ship;
}
test("one immobile side loses the field to capture hardware and a drive on any hulls", () => {
  const w = fixture(); destroy(w, "a", "drive");
  const b = w.ships[1], drive = b.inventory.splice(1, 1)[0];
  w.ships.push({ ...b, id: "b-missile", inventory: [drive] });
  assert.equal(End.adjudicate(w, S.COSTS), true);
  assert.equal(w.winner, "b"); assert.equal(w.events.at(-1).type, "holds-the-field");
  assert.equal(End.adjudicate(w, S.COSTS), false);
  assert.equal(w.events.length, 1);
});
test("burnt drives and armed-but-unpowered fleets are immobile; unfinished excavation gives no reprieve", () => {
  const w = fixture(), a = w.ships[0];
  a.inventory.find(m => m.type === "drive").burnedOutAt = 12;
  a.extraction = { active: true, excavation: 3599, coupling: 299 };
  assert.equal(End.capabilities(w).a.drive, false);
  End.adjudicate(w, S.COSTS);
  assert.equal(w.winner, "b"); assert.equal(w.events.at(-1).type, "holds-the-field");
});
test("simultaneous immobility scores extractions before the single once-only casualty ledger", () => {
  const w = fixture(); Public.updateCasualties(w, S.COSTS);
  destroy(w, null, "drive"); destroy(w, "a", "laser");
  w.ships[0].inventory.push({ id: "a-payload", type: "warhead", hp: 0 });
  w.objectives.score.a = 1;
  End.adjudicate(w, S.COSTS);
  assert.equal(w.winner, "a"); assert.equal(w.events.at(-1).type, "both-sides-immobile");
  assert.equal(w.events.at(-1).ranking, "extracted-relics");
  assert.equal(Public.materialScore(w).b, S.COSTS.drive + S.COSTS.laser);
  const tied = fixture(); destroy(tied, null, "drive"); End.adjudicate(tied, S.COSTS);
  assert.equal(tied.winner, "draw");
});
test("one immobile fleet with no opposing capture capability ends on score rather than a field win", () => {
  const w = fixture(); destroy(w, "a", "drive"); destroy(w, "b", "capture");
  w.objectives.score.b = 1;
  End.adjudicate(w, S.COSTS);
  assert.equal(w.winner, "b"); assert.equal(w.events.at(-1).type, "side-immobile");
});
test("mobile fleets without capture hardware end on casualty score; all-extracted relics end on score", () => {
  const w = fixture(); destroy(w, null, "capture"); destroy(w, "b", "laser");
  End.adjudicate(w, S.COSTS);
  assert.equal(w.winner, "a"); assert.equal(w.events.at(-1).type, "no-capture-hardware");
  const exhausted = fixture();
  exhausted.relics.forEach(r => r.kind = "extracted"); exhausted.objectives.score.b = 1;
  End.adjudicate(exhausted, S.COSTS);
  assert.equal(exhausted.winner, "b"); assert.equal(exhausted.events.at(-1).type, "no-relics-remaining");
  const cargo = fixture(); loaded(cargo);
  assert.equal(End.adjudicate(cargo, S.COSTS), false);
});
test("escaping loaded cargo delays immobility loss until it extracts; bound or impacting cargo does not", () => {
  const escaping = fixture(); const carrier = loaded(escaping);
  destroy(escaping, "a", "drive");
  assert.equal(End.ballisticEscape(escaping, carrier), true);
  assert.equal(End.adjudicate(escaping, S.COSTS), false);
  assert.equal(escaping.phase, "planning");
  Object.assign(escaping.relics[0], { kind: "extracted", moduleId: null });
  escaping.objectives.score.a = 1;
  End.adjudicate(escaping, S.COSTS);
  assert.equal(escaping.winner, "b", "the opponent still holds recoverable sites");
  for (const velocity of [{ vx: 0, vy: .5 }, { vx: -10, vy: 0 }]) {
    const w = fixture(), ship = loaded(w); Object.assign(ship, velocity); destroy(w, "a", "drive");
    assert.equal(End.ballisticEscape(w, ship), false);
    End.adjudicate(w, S.COSTS); assert.equal(w.winner, "b");
  }
  const impacting = fixture(), ship = loaded(impacting); destroy(impacting, "a", "drive");
  impacting.bodies.push({ id: "obstacle", kind: "planet", parentId: "star", radius: 20, mu: 0,
    orbitRadius: 2000, period: 1e15, phase: 0, direction: 1 });
  assert.equal(End.ballisticEscape(impacting, ship), false);
  End.adjudicate(impacting, S.COSTS); assert.equal(impacting.winner, "b");
  const grazing = fixture(), outbound = loaded(grazing);
  grazing.bodies.push({ id: "grazing", kind: "planet", parentId: "star", radius: 20, mu: 0,
    orbitRadius: Math.hypot(2000, 20.0005), period: 1e15, phase: Math.atan2(20.0005, 2000), direction: 1 });
  assert.equal(End.ballisticEscape(grazing, outbound), true, "numerical grazing uncertainty must not prove an immobility loss");
});
test("both immobile fleets wait for escaping cargo, then score when all relics extract", () => {
  const w = fixture(); loaded(w); destroy(w, null, "drive");
  assert.equal(End.adjudicate(w, S.COSTS), false);
  w.relics.forEach(r => r.kind = "extracted"); w.objectives.score.a = 1;
  End.adjudicate(w, S.COSTS);
  assert.equal(w.winner, "a"); assert.equal(w.events.at(-1).type, "both-sides-immobile");
});
test("both mobile, capture-capable sides can play indefinitely without a configured limit", () => {
  const w = fixture(); w.time = 1e8;
  assert.equal(End.adjudicate(w, S.COSTS), false);
  w.rules.timeLimit = w.time; End.adjudicate(w, S.COSTS);
  assert.equal(w.winner, "draw"); assert.equal(w.events.at(-1).type, "time-limit");
});
for (const defenderSide of ["a", "b"]) test(`skirmish ${defenderSide}: neutralization and defender immobility use fleet-wide capabilities`, () => {
  const attacker = defenderSide === "a" ? "b" : "a";
  const w = fixture(); w.skirmish = { id: "skirmish-v2", defenderSide, attackerSide: attacker };
  w.rules.timeLimit = 100; w.relic = w.relics[0];
  destroy(w, attacker, "drive");
  End.adjudicate(w, S.COSTS);
  assert.equal(w.winner, defenderSide); assert.equal(w.events.at(-1).type, "skirmish-attacker-neutralized");
  const both = fixture(); both.skirmish = { ...w.skirmish }; both.rules.timeLimit = 100; both.relic = both.relics[0];
  both.ships.find(s => s.side === defenderSide).extraction = { active: true, excavation: 3599 };
  destroy(both, null, "drive"); End.adjudicate(both, S.COSTS);
  assert.equal(both.winner, attacker); assert.equal(both.events.at(-1).type, "skirmish-defender-immobile");
});
function deployed(options = {}) {
  const w = S.create(1573, 73, { budget: 25, ...options });
  for (const side of ["a", "b"]) S.deploy(w, side, S.observe(w, side).plan);
  return w;
}
test("ordinary: actual advance uses the shared outcome and both private terminal projections", async () => {
  const w = deployed({ scenario: "skirmish-v2" });
  destroy(w, "b", "drive");
  for (const ship of w.ships) S.Topology.geometry(ship);
  await S.advance(w, 60);
  assert.equal(w.winner, "a");
  for (const side of ["a", "b"]) {
    const observation = S.observe(w, side);
    assert.equal(observation.outcome.reason, "skirmish-attacker-neutralized");
    assert.match(observation.outcome.message, /attacker has no operational drives/);
    assert.equal(Play.situation(Play.commander(observation)).outcome.reason, observation.outcome.reason);
    assert.ok(observation.events.some(e => e.type === "skirmish-attacker-neutralized"));
  }
});
for (const bodyId of ["planet-4", "planet-4-moon-1", "star"]) test(`ordinary: carrier impact at ${bodyId} returns indestructible cargo to that site`, () => {
  const w = deployed(), ship = w.ships.find(s => s.side === "a");
  const relic = S.relics(w)[0], slot = ship.inventory.find(m => m.type === "capture");
  Object.assign(relic, { kind: "carried", bodyId: null, moduleId: slot.id, carrierId: "stale" });
  Object.assign(ship, { alive: false, impactBodyId: bodyId });
  ship.inventory.forEach(m => m.hp = 0);
  w.sites[bodyId] = { excavation: 3000 };
  S.capture(w, 0);
  assert.equal(relic.kind, "body"); assert.equal(relic.bodyId, bodyId);
  assert.equal(relic.moduleId, null); assert.equal(w.sites[bodyId], undefined);
});
for (const scenario of [undefined, "skirmish-v2"])
test(`ordinary ${scenario || "Relic Run"}: free cargo at the star survives and a circular orbital extractor can recover it`, () => {
  const w = deployed({ scenario, ...(scenario ? { timeLimit: 7200 } : {}) }),
    relic = S.relics(w)[0], ship = w.ships.find(s => s.side === "a");
  const star = w.bodies.find(b => b.id === "star");
  // Exercise the circular-velocity gate above 8 km/s even though default Cinder is now gentler.
  star.mu = 20000000000;
  Object.assign(relic, { kind: "drifting", bodyId: null, pose: { x: star.radius + 1, y: 0, vx: -10, vy: 0 } });
  S.moveShips(w, .2);
  assert.equal(relic.kind, "body"); assert.equal(relic.bodyId, "star");
  const place = () => Object.assign(ship, { layer: 0, x: star.radius + 80, y: 0,
    vx: 0, vy: Math.sqrt(star.mu / (star.radius + 80)) });
  place();
  (w.intel.a.bodyEvidence ||= {}).star = { bodyId: "star", status: "surveyed", epoch: 0 };
  const picture = require("../fleet-intelligence.js").ensure(ship);
  ((picture.survey ||= {}).bodyEvidence ||= {}).star = w.intel.a.bodyEvidence.star;
  S.applyCommands(w, "a", { groups: [{ shipIds: [ship.id], flight: { mode: "capture", bodyId: "star" } }] }, { assess: false });
  S.capture(w, 0);
  assert.equal(ship.extraction.active, true);
  assert.ok(S.observe(w, "a").own.find(s => s.id === ship.id).operationReadiness.relativeSpeed > 400);
  w.time = 3600; place(); S.capture(w, 3600);
  w.time += 300; place(); S.capture(w, 300);
  assert.equal(relic.kind, "carried"); assert.equal(relic.moduleId, ship.inventory.find(m => m.type === "capture").id);
  if (scenario) {
    assert.equal(w.winner, "a"); assert.equal(S.observe(w, "a").outcome.reason, "skirmish-relic-secured");
  }
});
for (const path of ["ordinary", "strategic"]) for (const simultaneous of [false, true])
  test(`${path}: physical impacts adjudicate ${simultaneous ? "simultaneous" : "distinct"} last-drive losses before a later collision`, async () => {
    const w = deployed(), star = w.bodies.find(b => b.id === "star");
    for (const ship of w.ships) {
      const impactAfter = ship.side === "b" && !simultaneous ? .038 : .012;
      Object.assign(ship, { layer: 0, x: star.radius + ship.radius + 10 * impactAfter,
        y: 0, vx: -10, vy: 0, flight: { mode: "coast" } });
      ship.systems.sensor.mode = "off"; ship.systems.laser.enabled = false;
    }
    if (path === "ordinary") await Battle.enter(w, S, [[w.ships[0].id, w.ships.at(-1).id]]);
    await S.advance(w, 60);
    assert.equal(w.phase, "complete");
    assert.ok(w.time > 0 && w.time < .013, `physical terminal epoch ${w.time}`);
    assert.equal(w.winner, simultaneous ? "draw" : "b");
    assert.equal(S.observe(w, "a").outcome.reason, simultaneous ? "both-sides-immobile" : "holds-the-field");
    if (!simultaneous) assert.equal(w.ships.find(s => s.side === "b").alive, true);
    if (path === "ordinary") {
      const replay = await require("./helpers/native-boundary.cjs")(w); replay.phase = "planning";
      const checkpoint = await Battle.checkpoint(replay, S);
      assert.equal(checkpoint.time, w.time);
    }
  });
test("ordinary: actual escaping-cargo extraction can win after permanent drive loss", async () => {
  const w = deployed(), ship = w.ships[0], relic = S.relics(w)[0];
  for (const [i, hull] of w.ships.entries()) {
    Object.assign(hull, { layer: 2, x: (i + 1) * 100000, y: 0, vx: 0, vy: 0, flight: { mode: "coast" } });
    hull.systems.sensor.mode = "off"; hull.systems.laser.enabled = false;
  }
  Object.assign(ship, { layer: 0, x: S.RULES.outerRadius - 1, vx: 240 });
  const slot = ship.inventory.find(m => m.type === "capture");
  Object.assign(relic, { kind: "carried", moduleId: slot.id, carrierId: ship.id });
  Object.assign(S.relics(w)[1], { kind: "extracted", extractedBy: "a", extractedAt: 0,
    pose: { x: S.RULES.outerRadius, y: 0, vx: 240, vy: 0 } });
  w.objectives.score.a = 1;
  destroy(w, "a", "drive");
  for (const hull of w.ships) S.Topology.geometry(hull);
  assert.equal(End.adjudicate(w, S.COSTS), false);
  await S.advance(w, 60);
  assert.equal(w.winner, "a"); assert.equal(w.objectives.score.a, 2);
  assert.equal(S.observe(w, "b").outcome.reason, "relic-extracted");
  assert.ok(w.time > 0 && w.time <= .005);
});
test("ordinary: actual carrier impact returns cargo while the remaining fleets keep playing", async () => {
  const w = deployed(), ship = w.ships[0], relic = S.relics(w)[0], star = w.bodies.find(b => b.id === "star");
  for (const [i, hull] of w.ships.entries()) {
    Object.assign(hull, { layer: 2, x: (i + 1) * 100000, y: 0, vx: 0, vy: 0, flight: { mode: "coast" } });
    hull.systems.sensor.mode = "off"; hull.systems.laser.enabled = false;
  }
  Object.assign(ship, { layer: 0, x: star.radius + ship.radius + .12, vx: -10 });
  Object.assign(relic, { kind: "carried", moduleId: ship.inventory.find(m => m.type === "capture").id, carrierId: ship.id });
  await S.advance(w, 60);
  assert.equal(ship.alive, false); assert.equal(relic.kind, "body"); assert.equal(relic.bodyId, "star");
  assert.equal(w.phase, "planning");
});
for (const tactical of [false, true]) test(`ordinary ${tactical ? "tactical" : "strategic"}: last-drive burnout ends at its hardware epoch`, async () => {
  const w = deployed(), Physical = require("../module-physics.js"), sample = { heat: 1, overdriveExposure: 0 };
  Physical.advanceHeat(sample, 1, .02);
  for (const [i, ship] of w.ships.entries()) {
    Object.assign(ship, { layer: 2, x: (i + 1) * 100000, y: 0, vx: 0, vy: 0,
      flight: ship.side === "a" ? { mode: "burn", heading: 0, power: 1, duration: 60, startedAt: 0, emergencyPower: true } : { mode: "coast" } });
    ship.systems.sensor.mode = "off"; ship.systems.laser.enabled = false;
    if (ship.side === "a") for (const module of ship.inventory.filter(m => m.type === "drive"))
      Object.assign(module, { heat: 1, overdriveExposure: Physical.burnoutThreshold(S.hazardSeed(w), module.serial) - sample.overdriveExposure });
  }
  if (tactical) await Battle.enter(w, S, [[w.ships[0].id, w.ships.at(-1).id]]);
  await S.advance(w, 60);
  assert.equal(w.winner, "b"); assert.equal(S.observe(w, "a").outcome.reason, "holds-the-field");
  assert.ok(w.time > 0 && w.time <= .05 + 1e-9);
  const burns = w.events.filter(e => e.type === "drive-burnout");
  assert.equal(burns.length, w.ships.filter(s => s.side === "a").flatMap(s => s.inventory.filter(m => m.type === "drive")).length);
  assert.ok(burns.every(event => Math.abs(event.time - w.time) < 1e-9));
});
