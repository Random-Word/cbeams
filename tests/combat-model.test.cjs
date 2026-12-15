"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { performance } = require("node:perf_hooks");
const CombatModel = require("../combat-model.js");
const Physical = require("../module-physics.js");
const { defaultOrders } = require("../game-model.js");
const nativeStrike = require("./helpers/native-strike.cjs");

const LEGACY_PRESET_IDS = [
  "covert-pass",
  "sneak-attack",
  "missile-defense",
  "shield-saturation",
  "decoy-salvo",
  "moving-formation",
];
const EXPERIMENT_PRESET_IDS = [
  "picket-baseline",
  "picket-warning",
  "picket-rear",
  "picket-relay",
  "picket-quantum",
  "orbital-jink",
];

function scenario(id = "covert-pass", overrides = {}) {
  return CombatModel.createScenario(id, {
    duration: 12,
    sampleInterval: 0.25,
    seed: 41,
    ...overrides,
  });
}

function assertFinite(value, label) {
  assert.equal(typeof value, "number", `${label} should be numeric`);
  assert.ok(Number.isFinite(value), `${label} should be finite`);
}

function modulePart(type, hp = 20, mass = 2) {
  return { id: `${type}-module`, type, hp, maxHp: hp, mass, alive: true };
}

function body({
  id,
  kind = "ship",
  team,
  x,
  y,
  vx = 0,
  vy = 0,
  radius = 1,
  hullMass = 10,
  signature = 0,
  formationId = null,
  modules = [modulePart("drive")],
  burns = [],
  shieldHeading = 0,
}) {
  return {
    id, kind, team, x, y, vx, vy, radius, hullMass, signature,
    formationId, modules, burns, shieldHeading, alive: true,
  };
}

function noSensorScenario(bodies, overrides = {}) {
  return CombatModel.createScenario("missile-defense", {
    duration: 0.5,
    dt: 0.25,
    sampleInterval: 0.25,
    c: 200,
    maxSpeed: 150,
    mu: 0,
    centralRadius: 0,
    blastRadius: 5,
    bodies,
    ...overrides,
  });
}

test("legacy presets remain unchanged and new experiments are appended", () => {
  const ids = CombatModel.PRESETS.map(preset => preset.id);
  assert.deepEqual(ids.slice(0, LEGACY_PRESET_IDS.length), LEGACY_PRESET_IDS);
  assert.deepEqual(ids.slice(LEGACY_PRESET_IDS.length), EXPERIMENT_PRESET_IDS);
  for (const preset of CombatModel.PRESETS) {
    assert.equal(typeof preset.name, "string");
    assert.ok(preset.name.length > 0);
    assert.equal(typeof preset.description, "string");
    assert.ok(preset.description.length > 0);
  }
});

test("experiment controls are scoped to the six new presets", () => {
  const experimentControls = CombatModel.PARAMETER_SCHEMA
    .filter(row => row.group === "Pickets & evasion");
  assert.ok(experimentControls.some(row => row.key === "assumedAcceleration"));
  assert.ok(experimentControls.some(row => row.key === "experimentShield"));
  for (const control of experimentControls) {
    assert.deepEqual(control.presets, EXPERIMENT_PRESET_IDS,
      `${control.key} must not add options to legacy presets`);
  }
  assert.ok(CombatModel.PARAMETER_SCHEMA.some(row =>
    row.key === "sensorPower" && row.group === "Sensors"));
});

test("physics helpers are available for independent numerical checks", () => {
  for (const name of [
    "gravityAcceleration",
    "integrateStep",
    "sweptCircle",
    "retardedSample",
    "activeGeometry",
    "beamRadius",
    "predictIntercept",
  ]) {
    assert.equal(typeof CombatModel[name], "function", `${name} should be exported`);
  }
});

test("two-dimensional gravity curves orbital motion while symplectic-scale coasting stays stable", () => {
  const radius = 220;
  const speed = Math.sqrt(900 / radius);
  let state = { x: radius, y: 0, vx: 0, vy: speed };
  const initialEnergy = speed ** 2 / 2 - 900 / radius;
  const initialAngularMomentum = state.x * state.vy - state.y * state.vx;
  let maxRadiusError = 0;
  let velocityTurn = false;

  for (let i = 0; i < 1500; i++) {
    const previous = state;
    state = CombatModel.integrateStep(state, 0.05, 900);
    maxRadiusError = Math.max(maxRadiusError, Math.abs(Math.hypot(state.x, state.y) - radius));
    const cross = previous.vx * state.vy - previous.vy * state.vx;
    if (Math.abs(cross) > 1e-5) velocityTurn = true;
  }

  const energy = (state.vx ** 2 + state.vy ** 2) / 2 - 900 / Math.hypot(state.x, state.y);
  const angularMomentum = state.x * state.vy - state.y * state.vx;
  assert.ok(velocityTurn, "gravity should curve the coast rather than preserve a straight line");
  assert.ok(maxRadiusError < 0.01, `circular orbit radius drifted ${maxRadiusError}`);
  assert.ok(Math.abs((energy - initialEnergy) / initialEnergy) < 1e-8);
  assert.ok(Math.abs((angularMomentum - initialAngularMomentum) / initialAngularMomentum) < 1e-8);

  const g = CombatModel.gravityAcceleration(radius, 0, 900);
  assert.ok(Math.abs(g.x + 900 / radius ** 2) < 1e-12);
  assert.ok(Math.abs(g.y) < 1e-12);
});

test("orbital trajectories converge as the integration step is refined", () => {
  const start = { x: 220, y: 0, vx: 0, vy: Math.sqrt(900 / 220) };
  const coast = dt => {
    let state = { ...start };
    for (let t = 0; t < 40 - 1e-9; t += dt) {
      state = CombatModel.integrateStep(state, Math.min(dt, 40 - t), 900);
    }
    return state;
  };
  const reference = coast(0.05);
  const positionError = state => Math.hypot(state.x - reference.x, state.y - reference.y);
  const coarseError = positionError(coast(0.4));
  const fineError = positionError(coast(0.2));
  assert.ok(coarseError > 0);
  assert.ok(fineError < coarseError * 0.2,
    `step refinement should reduce orbit error (${coarseError} -> ${fineError})`);
});

test("thrust acceleration scales inversely with mass", () => {
  const initial = { x: 0, y: 0, vx: 0, vy: 0 };
  const light = CombatModel.integrateStep(initial, 1, 0, { x: 12, y: 0 }, 2, 50);
  const heavy = CombatModel.integrateStep(initial, 1, 0, { x: 12, y: 0 }, 6, 50);
  assert.ok(Math.abs(light.vx - 6) < 1e-12);
  assert.ok(Math.abs(heavy.vx - 2) < 1e-12);
  assert.ok(Math.abs(light.vx / heavy.vx - 3) < 1e-12);
});

test("retarded passive and active geometry use finite propagation on both active legs", () => {
  const history = [
    { time: 0, x: 0, y: 0, vx: 1, vy: 0 },
    { time: 10, x: 10, y: 0, vx: 1, vy: 0 },
  ];
  const sample = CombatModel.retardedSample(history, { x: 0, y: 0 }, 10, 5);
  assert.ok(sample);
  assert.ok(Math.abs(sample.epoch - 10 / 1.2) < 1e-8);
  assert.ok(Math.abs(sample.residual) < 1e-8);
  assert.ok(sample.delay > 0);
  assert.equal(CombatModel.retardedSample(history, { x: 0, y: 0 }, -1, 5), null);

  const receiver = { x: 0, y: 0 };
  const emitter = { x: 0, y: 10 };
  const target = { x: 12, y: 0 };
  const twoLegDelay = (Math.hypot(target.x - emitter.x, target.y - emitter.y) + 12) / 80;
  const echo = CombatModel.activeGeometry(receiver, emitter, 0, twoLegDelay, 5, 80);
  assert.ok(echo);
  assert.ok(Math.abs(echo.x - target.x) < 1e-8);
  assert.ok(Math.abs(echo.y - target.y) < 1e-8);
  assert.ok(Math.abs(echo.epoch - (5 - 12 / 80)) < 1e-8);
  assert.equal(CombatModel.activeGeometry(receiver, emitter, 0, 0.01, 5, 80), null);
});

test("swept collision catches a fast crossing when neither sampled endpoint overlaps", () => {
  const a0 = { x: -10, y: 0 };
  const a1 = { x: 10, y: 0 };
  const b0 = { x: 0, y: 0 };
  const b1 = { x: 0, y: 0 };
  const contact = CombatModel.sweptCircle(a0, a1, b0, b1, 1);
  assert.ok(Math.abs(contact - 0.45) < 1e-12);
  assert.ok(Math.hypot(a0.x - b0.x, a0.y - b0.y) > 1);
  assert.ok(Math.hypot(a1.x - b1.x, a1.y - b1.y) > 1);
  const miss = CombatModel.sweptCircle(a0, a1, { x: 0, y: 3 }, { x: 0, y: 3 }, 1);
  assert.equal(miss, null);
});

test("a swept warhead contact does not propagate to distant ships sharing a legacy tag", () => {
  const formation = [
    body({ id: "formation-1", team: "friendly", x: 100, y: 100, formationId: "alpha" }),
    body({ id: "formation-2", team: "friendly", x: 130, y: 100, formationId: "alpha" }),
    body({ id: "formation-3", team: "friendly", x: 160, y: 100, formationId: "alpha" }),
  ];
  const missile = body({
    id: "crossing-warhead",
    kind: "missile",
    team: "enemy",
    x: 90,
    y: 100,
    vx: 80,
    radius: 1,
    modules: [modulePart("warhead", 8, 1)],
  });
  const result = nativeStrike(noSensorScenario([...formation, missile], {
    blastRadius: 5,
    duration: 0.5,
    dt: 0.25,
    sampleInterval: 0.25,
  }));
  const blast = result.events.find(event => event.type === "blast");

  assert.ok(blast, "continuous contact between frames should detonate the armed hull");
  assert.deepEqual([...blast.affectedBodyIds].sort(), ["crossing-warhead", "formation-1"]);
  assert.equal(result.summary.detonations, 1);
  assert.equal(result.summary.shipsLost, 1);
  const lastFrame = result.frames.at(-1);
  assert.equal(lastFrame.bodies.find(item => item.id === "formation-1").alive, false);
  assert.ok(lastFrame.bodies.filter(item => ["formation-2", "formation-3"].includes(item.id)).every(item => item.alive));
});

test("a blast damages nearby untagged hulls, but destroying a warhead first prevents detonation", () => {
  const contact = body({ id: "contact", team: "friendly", x: 100, y: 100 });
  const nearby = body({ id: "nearby", team: "friendly", x: 102, y: 100 });
  const warhead = body({
    id: "armed",
    kind: "missile",
    team: "enemy",
    x: 90,
    y: 100,
    vx: 80,
    radius: 1,
    modules: [modulePart("warhead", 8, 1)],
  });
  const blast = nativeStrike(noSensorScenario([contact, nearby, warhead], {
    blastRadius: 5,
    duration: 0.5,
    dt: 0.25,
    sampleInterval: 0.25,
  }));
  assert.equal(blast.summary.detonations, 1);
  assert.ok(blast.events.some(event => event.type === "kill" && event.bodyId === "nearby" &&
    /blast radius/i.test(event.reason)));

  const defense = CombatModel.runScenario(CombatModel.createScenario("missile-defense"));
  assert.ok(defense.summary.neutralizedMissiles > 0);
  assert.ok(defense.events.some(event => event.type === "module-destroyed" &&
    event.module === "warhead"));
  assert.equal(defense.summary.detonations, 0);
  assert.equal(defense.events.some(event => event.type === "blast"), false);
  assert.equal(defense.summary.shipsLost, 0);
});

test("a grazing blast distributes dose across bow hardware without stripping the aft drives", () => {
  const trigger = body({ id: "trigger", team: "friendly", x: 100, y: 103 });
  const grazed = { ...body({ id: "grazed", team: "friendly", x: 105.4, y: 100,
    modules: ["drive", "shield", "laser", "sensor"].map(type => modulePart(type)) }), heading: Math.PI };
  const missile = body({ id: "blast-source", kind: "missile", team: "enemy", x: 100, y: 100,
    modules: [modulePart("warhead")] });
  const result = nativeStrike(noSensorScenario([trigger, grazed, missile]));
  const targets = result.frames.at(-1).bodies;
  assert.equal(targets.find(b => b.id === trigger.id).alive, false, "direct blast remains lethal");
  const survivor = targets.find(b => b.id === grazed.id);
  assert.equal(survivor.alive, true);
  const lostFraction = type => {
    const m = survivor.modules.find(m => m.type === type);
    return 1 - m.hp / m.maxHp;
  };
  assert.ok(lostFraction("drive") > 0, "part of the edge shock penetrates");
  assert.ok(lostFraction("laser") > lostFraction("drive") && lostFraction("shield") > lostFraction("drive"),
    "more than one exposed module takes a larger fraction of damage than the drive");
});

function fittedDamageCase(modules, heading) {
  const fleet = (id, fit) => ({ id, name: id, reportLink: "em",
    budgetPoints: Object.entries(fit).reduce((sum, [type, count]) => sum + CombatModel.MODULE_CATALOG[type].points * count, 0),
    units: [{ id, modules: fit, offset: { x: 0, y: 0 }, approachAngle: 0, doctrine: "coast", objective: true }] });
  const friendly = fleet("firing", { drive: 1, laser: 1, sensor: 1 }), enemy = fleet("victim", modules);
  const c = CombatModel.createFairScenario(friendly, enemy, { duration: 20, attackBudgetPoints: enemy.budgetPoints, seed: 41 });
  Object.assign(c, { mu: 0, centralRadius: 0, c: 1000, signalScale: 2000000, hitThreshold: 0, delayNoise: 0,
    weaponsFreeAt: 0, laserPower: 1, moduleGroups: true });
  for (const [i, b] of c.bodies.entries()) {
    Object.assign(b, { x: 1000 + i * 60, y: 1000, vx: 0, vy: 0, heading: i ? heading : 0, orders: defaultOrders() });
    Object.assign(b.orders.sensor, { mode: "fixed", width: Math.PI * 2 });
    b.orders.shield.enabled = false;
    b.orders.laser.enabled = !i;
    Physical.allocate(b.modules, b.hullMass, b.signature, b.radius);
    for (const m of b.modules) m.id = `${b.id}:${m.id}`;
  }
  return c;
}

test("bow and flank pulses can damage fitted systems before drives, while stern pulses favor drives", async t => {
  for (const [aspect, heading] of [["bow", Math.PI], ["flank", Math.PI / 2], ["stern", 0]]) {
    const c = fittedDamageCase({ drive: 2, laser: 1, sensor: 2, shield: 1 }, heading);
    const target = c.bodies[1], drives = new Set(target.modules.filter(m => m.type === "drive").map(m => m.id));
    const hits = [], run = CombatModel.createInteractiveRun(c, { onTruthEvent(type, at, event) {
      if (type === "module-damage" && event.bodyId === target.id) hits.push(event.moduleId);
    } });
    t.after(() => run.close());
    await run.start();
    await run.advance({}, 7);
    assert.ok(hits.length >= 5, `${aspect}: repeated finite pulses reach the hull`);
    assert.ok(new Set(hits).size > 1, `${aspect}: repeated pulses spread across fitted hardware`);
    if (aspect === "stern") assert.ok(hits.filter(id => drives.has(id)).length > hits.length / 2,
      `stern pulses preferentially reach aft drives: ${hits.join(", ")}`);
    else assert.ok(hits.slice(0, 3).some(id => !drives.has(id)), `${aspect}: exposed hardware is not behind a drive HP pool`);
  }
});

test("pulse damage punches through, then reproduces across restore and reordered inventory", async t => {
  const c = fittedDamageCase({ laser: 1, sensor: 1 }, Math.PI), target = c.bodies[1];
  const [front, back] = ["sensor", "laser"].map(type => target.modules.find(m => m.type === type));
  // Align two hardware circles in tandem and weaken the forward module.
  front.layout = { x: 2 / 3, y: 0 }; front.hp = .001;
  back.layout = { x: 0, y: 0 };
  const makeRun = (config, hits, restoreCheckpoint) => {
    const run = CombatModel.createInteractiveRun(config, { restoreCheckpoint, onTruthEvent(type, at, event) {
      if (type === "module-damage" && event.bodyId === target.id) hits.push([at, event.pulseId, event.moduleId, event.damage, event.hp]);
    } });
    t.after(() => run.close());
    return run;
  };
  const start = async (run, hits) => {
    await run.start();
    for (let i = 0; i < 100 && !hits.length; i++) await run.advance({}, .05);
  };
  const before = [], original = makeRun(c, before);
  await start(original, before);
  assert.equal(before[0]?.[2], front.id);
  assert.equal(before[0]?.[4], 0);
  assert.deepEqual(before[1]?.slice(0, 3), [before[0][0], before[0][1], back.id], "excess from the same pulse reaches the next module");
  const checkpoint = JSON.parse(JSON.stringify(original.checkpoint()));
  const after = [], restored = makeRun(c, after, checkpoint), cut = before.length;
  await restored.start();
  const continued = await original.advance({}, 3);
  assert.deepEqual(await restored.advance({}, 3), continued);
  assert.deepEqual(after, before.slice(cut));
  assert.ok(after.some(row => row[2] === back.id));
  assert.ok(after.every(row => row[2] !== front.id), "an ablated slot never absorbs another pulse");
  const reordered = structuredClone(c), rerunHits = [];
  reordered.bodies[1].modules.reverse();
  const rerun = makeRun(reordered, rerunHits);
  await start(rerun, rerunHits);
  await rerun.advance({}, 3);
  assert.deepEqual(rerunHits, before);
});

test("laser interception leads a moving target and finite-speed shots deliver damage later", () => {
  const contact = { x: 100, y: 0, vx: -10, vy: 0, epoch: 0 };
  const intercept = CombatModel.predictIntercept(contact, { x: 0, y: 0 }, 0, 80);
  assert.ok(intercept);
  assert.ok(Math.abs(intercept.delay - 100 / 90) < 1e-12);
  assert.ok(Math.abs(intercept.x - (100 - 10 * 100 / 90)) < 1e-10);
  assert.ok(intercept.range > 0);
  assert.ok(CombatModel.beamRadius(intercept.range, 0.25, 0.003) > 0.25);

  const result = CombatModel.runScenario(CombatModel.createScenario("missile-defense"));
  const fired = result.events.find(event => event.type === "fire");
  const hit = result.events.find(event => event.type === "hit");
  assert.ok(fired && hit);
  assert.ok(hit.time > fired.time, "laser energy should travel before impact");
  assert.ok(hit.energy > 0);
  assert.ok(hit.bodyId);
  assert.ok(result.summary.damageEnergy > 0);
  assert.ok(result.summary.damageEnergy < fired.energy,
    "captured dose and module ablation should not create energy");
  assert.ok(result.events.some(event => event.type === "module-destroyed"));

  const miss = CombatModel.runScenario(CombatModel.createScenario("covert-pass"));
  assert.ok(miss.summary.misses > 0, "an uncertain moving target may evade finite-width laser shots");
});

test("directional shields absorb covered energy to capacity, overload, and leave flanking shots unblocked", () => {
  const covered = CombatModel.runScenario(CombatModel.createScenario("shield-saturation"));
  const shieldEvents = covered.events.filter(event => event.type === "shield");
  assert.ok(shieldEvents.some(event => event.energy > 0 && event.excess === 0));
  assert.ok(shieldEvents.some(event => event.excess > 0 && event.capacity === 0));
  assert.ok(covered.summary.deflectedEnergy > 0);
  assert.ok(covered.summary.damageEnergy > 0, "finite shield capacity must eventually permit damage");

  const flankedConfig = CombatModel.createScenario("shield-saturation", { shieldWidth: 0.5 });
  const shieldedAttacker = flankedConfig.bodies.find(item =>
    item.team === "enemy" && item.modules.some(part => part.type === "shield"));
  shieldedAttacker.shieldHeading += Math.PI;
  const flanked = CombatModel.runScenario(flankedConfig);
  assert.equal(flanked.summary.deflectedEnergy, 0);
  assert.equal(flanked.events.some(event => event.type === "shield"), false);
});

test("scenario output uses ordered finite frames and canonical entity records", () => {
  const result = CombatModel.runScenario(scenario());
  assert.ok(result.frames.length > 1);
  assert.ok(Array.isArray(result.events));
  assert.ok(result.summary && typeof result.summary.outcome === "string");

  let priorTime = -Infinity;
  for (const frame of result.frames) {
    assertFinite(frame.time, "frame time");
    assert.ok(frame.time >= priorTime);
    priorTime = frame.time;
    assert.ok(Array.isArray(frame.bodies));
    assert.ok(Array.isArray(frame.contacts));
    assert.ok(Array.isArray(frame.windows));
    assert.ok(Array.isArray(frame.beams));

    for (const body of frame.bodies) {
      assert.equal(typeof body.id, "string");
      assert.ok(["ship", "missile", "decoy"].includes(body.kind));
      assert.ok(["friendly", "enemy"].includes(body.team));
      for (const key of ["x", "y", "vx", "vy", "radius", "mass"]) {
        assertFinite(body[key], `body ${body.id} ${key}`);
      }
      assert.equal(typeof body.alive, "boolean");
      assert.ok(Array.isArray(body.modules));
      assert.ok(body.shield === null || typeof body.shield === "object");
      if (body.shield) {
        for (const key of ["heading", "width", "capacity", "maxCapacity"]) {
          assertFinite(body.shield[key], `body ${body.id} shield ${key}`);
        }
      }
    }
  }
});

test("all agreed presets run and expose comparable terminal summaries", () => {
  const comparisons = CombatModel.PRESETS.map(preset => {
    const started = performance.now();
    const result = CombatModel.runScenario(CombatModel.createScenario(preset.id));
    return {
      preset: preset.id,
      outcome: result.summary.outcome,
      shots: result.summary.shots,
      hits: result.summary.hits,
      misses: result.summary.misses,
      shipsLost: result.summary.shipsLost,
      frames: result.frames.length,
      elapsedMs: +(performance.now() - started).toFixed(2),
    };
  });

  for (const comparison of comparisons) {
    assert.equal(typeof comparison.outcome, "string");
    assert.ok(comparison.frames > 0);
    for (const key of ["shots", "hits", "misses", "shipsLost"]) {
      assert.ok(Number.isFinite(comparison[key]), `${comparison.preset} ${key}`);
    }
  }
  assert.ok(new Set(comparisons.map(comparison => comparison.outcome)).size > 1);
  console.log(JSON.stringify({ benchmark: "combat-preset-comparison", comparisons }));
});

test("delivered contacts contain estimates and provenance, never private target truth", () => {
  const result = CombatModel.runScenario(scenario("missile-defense", {
    scoutDuty: 1,
    sensorCadence: 0.5,
    processingLatency: 0.25,
    delayNoise: 0,
    bearingNoise: 0,
  }));
  const contacts = result.frames.flatMap(frame => frame.contacts);
  assert.ok(contacts.length > 0, "fixture should produce at least one delivered observation");

  for (const contact of contacts) {
    assert.equal(typeof contact.id, "string");
    assert.equal(typeof contact.observerId, "string");
    assertFinite(contact.receivedAt, "contact receivedAt");
    assertFinite(contact.deliveredAt, "contact deliveredAt");
    assert.ok(contact.deliveredAt >= contact.receivedAt);
    assertFinite(contact.confidence, "contact confidence");
    assert.equal(Object.hasOwn(contact, "hostileConfidence"), false);
    for (const key of [
      "targetId", "trueId", "truthId", "trueTargetId",
      "targetPosition", "truthPosition", "truthState", "truePosition",
    ]) {
      assert.equal(Object.hasOwn(contact, key), false, `contact must not expose ${key}`);
    }
    if (contact.kind === "track") {
      for (const key of ["x", "y", "vx", "vy", "positionSigma", "velocitySigma"]) {
        assertFinite(contact[key], `track ${key}`);
      }
    } else {
      assert.equal(contact.kind, "bearing");
      assertFinite(contact.bearing, "bearing-only contact bearing");
      assert.equal(contact.x, null);
      assert.equal(contact.y, null);
      assert.equal(contact.pos, null);
    }
  }
});

test("delivered scout bearings cue the targeter, and only delivered returns create ranged tracks", () => {
  const result = CombatModel.runScenario(scenario("missile-defense", {
    duration: 12,
    scoutDuty: 1,
    scoutWidth: Math.PI * 2,
    targeterWidth: 0.2,
    sensorCadence: 0.5,
    processingLatency: 0.35,
  }));
  const cue = result.events.find(event => event.type === "cue");
  assert.ok(cue, "passive scout should produce a delivered bearing cue");
  const cueFrame = result.frames.find(frame => frame.time >= cue.time);
  assert.ok(cueFrame);
  const latestCue = result.events.filter(event =>
    event.type === "cue" && event.actorId === cue.actorId && event.time <= cueFrame.time).at(-1);
  const targeter = cueFrame.windows.find(window =>
    window.observerId === cue.actorId && window.kind === "targeter");
  assert.ok(targeter);
  assert.ok(Math.abs(Math.atan2(
    Math.sin(targeter.heading - latestCue.bearing),
    Math.cos(targeter.heading - latestCue.bearing),
  )) < 1e-12);

  const tracks = result.frames.flatMap(frame => frame.contacts)
    .filter(contact => contact.kind === "track");
  assert.ok(tracks.length > 0, "the active channel should return ranged estimates");
  assert.ok(tracks.every(contact => contact.channel === "targeter" &&
    Number.isFinite(contact.receivedAt) && contact.deliveredAt > contact.receivedAt &&
    contact.x !== null && contact.y !== null));
  const returns = result.events.filter(event => event.type === "detect");
  assert.ok(returns.length > 0);
  assert.ok(tracks.every(contact => returns.some(event => event.contactId === contact.id &&
    event.epoch === contact.lastOwnEchoAt && event.deliveredAt <= contact.deliveredAt)),
  "the latest own echo clock comes from an admitted active return, not a state prediction");
  assert.ok(returns.every(event =>
    event.transmitAt < event.epoch &&
    event.receivedAt > event.epoch &&
    event.codedDelay > 0 &&
    event.deliveredAt > event.receivedAt));
  const noDelivery = CombatModel.runScenario(scenario("missile-defense", {
    duration: 12,
    scoutDuty: 0,
    targeterDuty: 0,
  }));
  assert.equal(noDelivery.summary.tracksCreated, 0);
  assert.equal(noDelivery.events.some(event => event.type === "detect" || event.type === "cue"), false);
});

test("autonomous fire control acts on delivered contact IDs rather than private body IDs", () => {
  const result = CombatModel.runScenario(CombatModel.createScenario("missile-defense"));
  const trackEvents = result.events.filter(event => event.type === "track");
  const fired = result.events.filter(event => event.type === "fire");
  assert.ok(fired.length > 0);
  assert.ok(trackEvents.length > 0);
  for (const event of fired) {
    assert.equal(typeof event.contactId, "string");
    assert.equal(Object.hasOwn(event, "bodyId"), false);
    const track = trackEvents.find(item => item.contactId === event.contactId);
    assert.ok(track && track.time <= event.time);
  }

  const noReports = CombatModel.runScenario(CombatModel.createScenario("missile-defense", {
    scoutDuty: 0,
    targeterDuty: 0,
  }));
  assert.equal(noReports.summary.detections, 0);
  assert.equal(noReports.summary.shots, 0);
});

test("fire confidence thresholds and cadence are configurable and change decisions", () => {
  const defaultRun = CombatModel.runScenario(CombatModel.createScenario("missile-defense"));
  const rejected = CombatModel.runScenario(CombatModel.createScenario("missile-defense", {
    hitThreshold: 1,
  }));
  assert.ok(defaultRun.summary.shots > 0);
  assert.ok(rejected.summary.shots < defaultRun.summary.shots,
    "the strict floor withholds uncertain shots but can admit a probability reported as one");

  const rapid = CombatModel.runScenario(CombatModel.createScenario("missile-defense", {
    laserCadence: 0.2,
  }));
  const slow = CombatModel.runScenario(CombatModel.createScenario("missile-defense", {
    laserCadence: 4,
  }));
  assert.ok(rapid.summary.shots > slow.summary.shots);
});

test("concealment delays acquisition and fire without granting immunity to interception", () => {
  const exposed = CombatModel.runScenario(CombatModel.createScenario("sneak-attack", {
    deceptionMode: "none",
  }));
  const concealed = CombatModel.runScenario(CombatModel.createScenario("sneak-attack", {
    deceptionMode: "conceal",
    concealFactor: 0.002,
  }));
  assert.ok(exposed.summary.neutralizedMissiles > 0);
  assert.equal(exposed.summary.detonations, 0);
  assert.ok(concealed.summary.firstDetectT > exposed.summary.firstDetectT);
  assert.ok(concealed.summary.firstFireT > exposed.summary.firstFireT);
  assert.ok(concealed.summary.shots > 0, "A delivered ranged contact remains a legitimate target.");
});

test("seeded combat runs reproduce the same frames, events, and summaries", () => {
  const config = scenario("moving-formation", { seed: 9182 });
  const first = CombatModel.runScenario(config);
  const second = CombatModel.runScenario(config);
  assert.deepEqual(second, first);
});

test("cooperative simulation matches synchronous output and yields progress", async () => {
  const config = scenario("moving-formation", { seed: 73, duration: 16 });
  const synchronous = CombatModel.runScenario(config);
  let timerRan = false;
  const progress = [];
  const asyncRun = CombatModel.runScenarioAsync(config, {
    yieldMs: 0,
    onProgress: value => progress.push(value),
  }).then(result => {
    assert.equal(timerRan, true, "async simulation should yield to the event loop");
    return result;
  });
  setTimeout(() => { timerRan = true; }, 0);
  const asynchronous = await asyncRun;

  assert.deepEqual(asynchronous, synchronous);
  assert.ok(progress.length > 0);
  assert.ok(progress.every(value => Number.isFinite(value) && value >= 0 && value <= 1));
  assert.ok(progress.some((value, index) => index > 0 && value > progress[index - 1]));
  assert.equal(progress.at(-1), 1);
});

test("an aborted asynchronous simulation rejects with AbortError and no partial result", async () => {
  const controller = new AbortController();
  controller.abort();
  await assert.rejects(
    CombatModel.runScenarioAsync(scenario("moving-formation", { duration: 80 }), {
      signal: controller.signal,
      yieldMs: 0,
    }),
    error => error instanceof Error && error.name === "AbortError",
  );
});

test("equal-fraction collisions settle in one total order regardless of input order", () => {
  const order = CombatModel.collisionOrder;
  const hull = id => ({ id }), pulse = id => ({ id }), missile = id => ({ id });
  const collisions = [
    { f: .5, type: "impact", missile: missile("m-1"), target: hull("t-1") },
    { f: .5, type: "laser", pulse: pulse("pulse-2"), b: hull("t-1") },
    { f: .5, type: "proximity", missile: missile("m-1"), target: hull("t-1") },
    { f: .5, type: "laser", pulse: pulse("pulse-1"), b: hull("t-2") },
    { f: .5, type: "laser", pulse: pulse("pulse-1"), b: hull("t-1") },
    { f: .25, type: "impact", missile: missile("m-2"), target: hull("t-1") },
    { f: .5, type: "central", b: hull("t-1"), obstacleId: "moon" },
  ];
  const label = c => `${c.f}:${c.type}:${(c.pulse || c.missile || c.b).id}:${(c.b || c.target)?.id}`;
  const permutations = items => items.length < 2 ? [items] :
    items.flatMap((item, i) => permutations(items.filter((_, j) => j !== i)).map(rest => [item, ...rest]));
  const settled = new Set(permutations(collisions).map(input => [...input].sort(order).map(label).join(" | ")));
  assert.equal(settled.size, 1);
  assert.deepEqual([...settled][0].split(" | "), [
    "0.25:impact:m-2:t-1",
    "0.5:laser:pulse-1:t-1", "0.5:laser:pulse-1:t-2", "0.5:laser:pulse-2:t-1",
    "0.5:impact:m-1:t-1", "0.5:proximity:m-1:t-1", "0.5:central:t-1:t-1",
  ]);
  for (const a of collisions) for (const b of collisions)
    assert.equal(Math.sign(order(a, b)) + Math.sign(order(b, a)), 0, `${label(a)} vs ${label(b)}`);
});
