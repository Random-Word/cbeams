"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const S = require("../system-model.js");
const Physical = require("../module-physics.js");
const Commands = require("../play-commands.js");
const Play = require("../play-state.js");

function world(seed = 1573, options = {}) {
  const w = S.create(seed, 12, { relicCount: 1, victoryTarget: 1, ...options });
  for (const side of ["a", "b"]) {
    const plan = S.initialPlan(side, w.entryBearings[side], w.arrival); plan.ships = plan.ships.slice(0, 1);
    S.deploy(w, side, plan);
  }
  Object.assign(w.ships[0], { x: 4000000, y: 0, vx: 0, vy: 0 });
  return w;
}
function simulate(w, seconds, fixed) {
  const end = w.time + seconds;
  while (w.time < end - 1e-8) {
    const dt = fixed ? Math.min(fixed, end - w.time, S.stepSize(w, end - w.time)) : S.stepSize(w, end - w.time);
    S.moveShips(w, dt); w.time += dt;
  }
}
const burn = (seconds, extra = {}) => ({ duration: Math.max(60, Math.min(900, seconds)), groups: [{ shipIds: ["a-1"],
  flight: { mode: "burn", heading: 0, power: 1, duration: seconds, emergencyPower: true, ...extra } }] });
const drives = ship => ship.inventory.filter(m => m.type === "drive");

test("emergency power gives 1.5x rated force through the one drive-force helper", () => {
  const coast = world(), rated = world(), boosted = world();
  S.applyCommands(rated, "a", burn(10, { emergencyPower: false }), { assess: false });
  S.applyCommands(boosted, "a", burn(10), { assess: false });
  simulate(coast, 10); simulate(rated, 10); simulate(boosted, 10);
  const ship = rated.ships[0], count = drives(ship).length, gravity = coast.ships[0].vx;
  assert.ok(Math.abs((boosted.ships[0].vx - gravity) / (rated.ships[0].vx - gravity) - 1.5) < 1e-6);
  assert.ok(Math.abs(rated.ships[0].vx - gravity - 10 * S.acceleration(ship)) < 1e-6);
  assert.equal(Physical.driveForceLimit(count, true), 1.5 * Physical.driveForceLimit(count));
  assert.ok(Math.abs(S.acceleration(ship, true) / S.acceleration(ship) - 1.5) < 1e-12);
});

test("heat accrues only above rated thrust and cools exponentially", () => {
  const module = {};
  Physical.advanceHeat(module, 1, 60);
  assert.ok(Math.abs(module.heat - 1) < 1e-12, "one minute of full overdrive is heat 1");
  Physical.advanceHeat(module, 0, 120);
  assert.ok(Math.abs(module.heat - Math.exp(-1)) < 1e-12);
  const exposure = module.overdriveExposure;
  Physical.advanceHeat(module, 0, 600);
  assert.equal(module.overdriveExposure, exposure, "no hazard exposure while cooling");
  assert.equal(Physical.overdriveFraction(Physical.driveThrottle(1.5 * Physical.DRIVE.ratedForce * .5, 1)), 0, "75% of rated with the flag is not overdrive");

  const w = world();
  S.applyCommands(w, "a", burn(90), { assess: false });
  simulate(w, 60);
  for (const drive of drives(w.ships[0])) assert.ok(Math.abs(drive.heat - 1) < 1e-6);
});

test("burnout hazard is exact per simulated second and independent of the step size", () => {
  // Exposure depends only on the heat path, so one 120 s step equals 240 half-second steps.
  const coarse = {}, fine = {};
  Physical.advanceHeat(coarse, 1, 120);
  for (let i = 0; i < 240; i++) Physical.advanceHeat(fine, 1, .5);
  assert.ok(Math.abs(coarse.overdriveExposure - fine.overdriveExposure) < 1e-12);
  const k = Physical.DRIVE.hazardCoefficient / (3 * Physical.DRIVE.heatRate);
  assert.ok(Math.abs(coarse.overdriveExposure - k * 8) < 1e-12);

  // Statistically: thresholds over many serials give the same burnout fraction at any step,
  // matching the calibrated per-drive risk for a two-minute full-emergency sprint.
  const trial = (dt, seed) => {
    let burned = 0;
    for (let serial = 1; serial <= 4000; serial++) {
      const threshold = Physical.burnoutThreshold(seed, serial), module = {};
      for (let t = 0; t < 120 - 1e-9; t += dt) {
        Physical.advanceHeat(module, 1, Math.min(dt, 120 - t));
        if (module.overdriveExposure >= threshold) { burned++; break; }
      }
    }
    return burned / 4000;
  };
  const expected = 1 - Math.exp(-k * 8);
  for (const seed of [11, 4242]) {
    const rates = [.25, 2, 30].map(dt => trial(dt, seed));
    assert.equal(new Set(rates).size, 1, `seed ${seed}: ${rates}`);
    assert.ok(Math.abs(rates[0] - expected) < 4 * Math.sqrt(expected * (1 - expected) / 4000), `${rates[0]} vs ${expected}`);
  }

  // The engine ends a step at the predicted crossing: same burnout epochs at any step limit.
  const epochs = fixed => {
    const w = world(73129);
    S.applyCommands(w, "a", burn(400), { assess: false });
    simulate(w, 400, fixed);
    return drives(w.ships[0]).map(m => m.burnedOutAt ?? null);
  };
  const reference = epochs();
  assert.ok(reference.some(t => t !== null), "a 400 s emergency burn burns out at least one drive");
  for (const fixed of [.5, 3]) epochs(fixed).forEach((t, i) =>
    assert.ok(t === reference[i] || Math.abs(t - reference[i]) < 1e-6, `drive ${i}: ${t} vs ${reference[i]}`));
});

test("calibration: short sprints are cheap, ten minutes is near-certain burnout", () => {
  // Calibrated for v15 hulls: risk is per drive, judged for a typical 5-drive hull and a 2-drive probe.
  const p = (seconds, drives = 1) => Physical.forecastHeat(Array(drives).fill(0), [{ fraction: 1, dt: seconds }]).burnoutProbability;
  assert.ok(p(60, 5) > .001 && p(60, 5) < .01);
  assert.ok(p(120, 5) > .01 && p(120, 5) < .06);
  assert.ok(p(600, 5) > .99);
  assert.ok(p(120, 2) < .025 && p(600, 2) > .85);
  assert.ok(p(120) < .01 && p(600) > .6 && p(900) > .95, "one drive: a two-minute sprint is cheap, fifteen minutes near-certain");
});

test("burnout is deterministic, ablates the drive in place and stays private to its owner", () => {
  const run = () => {
    const w = world(73129);
    S.applyCommands(w, "a", burn(400), { assess: false });
    simulate(w, 400);
    return w;
  };
  const w = run(), again = run(), ship = w.ships[0];
  assert.deepEqual(drives(ship).map(m => [m.id, m.hp, m.burnedOutAt]), drives(again.ships[0]).map(m => [m.id, m.hp, m.burnedOutAt]));
  const burnt = drives(ship).filter(m => m.burnedOutAt !== undefined);
  assert.ok(burnt.length > 0);
  for (const m of burnt) assert.equal(m.hp, 0);
  const ids = drives(ship).map(m => m.id);
  assert.deepEqual(ids, drives(world(73129).ships[0]).map(m => m.id), "module IDs are retained");
  assert.ok(S.mass(ship) < S.mass(world(73129).ships[0]), "ablated drives leave active mass");

  // No velocity kick at the burnout epoch: velocity is continuous across it.
  const first = Math.min(...burnt.map(m => m.burnedOutAt)), probe = world(73129);
  S.applyCommands(probe, "a", burn(400), { assess: false });
  simulate(probe, first - probe.time);
  const before = { vx: probe.ships[0].vx, vy: probe.ships[0].vy };
  simulate(probe, 1e-3);
  assert.ok(Math.hypot(probe.ships[0].vx - before.vx, probe.ships[0].vy - before.vy) < S.acceleration(probe.ships[0], true) * 2e-3);

  const own = S.observe(w, "a"), enemy = S.observe(w, "b"), enemyText = JSON.stringify(enemy);
  assert.ok(own.events.some(e => e.type === "drive-burnout"));
  assert.ok(!enemy.events.some(e => e.type === "drive-burnout") && !enemyText.includes("burnedOutAt"));
  assert.ok(!enemyText.includes(burnt[0].id), "no authenticated burnout receipt or module identity");
  for (const text of [JSON.stringify(own), enemyText])
    assert.ok(!text.includes("overdriveExposure") && !text.includes("hazardSeed"));
});

test("heat and exposure follow the physical module ID through split and merge", async () => {
  const w = world();
  S.applyCommands(w, "a", burn(60), { assess: false });
  simulate(w, 60);
  const parent = w.ships[0], moved = drives(parent).slice(0, 2).map(m => m.id);
  const before = new Map(drives(parent).map(m => [m.id, [m.heat, m.overdriveExposure]]));
  S.applyCommands(w, "a", { reconfigure: [{ kind: "separate", shipId: parent.id, moduleIds: moved, childId: "a-split" }] }, { assess: false });
  const child = w.ships.find(s => s.id === "a-split");
  for (const m of child.inventory.filter(m => m.type === "drive")) assert.deepEqual([m.heat, m.overdriveExposure], before.get(m.id));
  await S.advance(w, 60);
  const cooled = new Map([...drives(parent), ...child.inventory].map(m => [m.id, [m.heat, m.overdriveExposure]]));
  assert.ok(cooled.get(moved[0])[0] < before.get(moved[0])[0], "the split drive kept cooling with its own clock");
  S.applyCommands(w, "a", { reconfigure: [{ kind: "transfer", shipId: child.id, targetId: parent.id, moduleIds: moved }] }, { assess: false });
  for (const m of drives(parent)) assert.deepEqual([m.heat, m.overdriveExposure], cooled.get(m.id));
});

test("drive brightness is proportional to actual thrust, including partial and emergency", () => {
  const signature = flight => {
    const w = world();
    if (flight) S.applyCommands(w, "a", { duration: 60, groups: [{ shipIds: ["a-1"], flight }] }, { assess: false });
    simulate(w, 5);
    return w.history["a-1"].at(-1).signature;
  };
  const cold = signature(null), count = drives(world().ships[0]).length;
  const plume = level => signature({ mode: "burn", heading: 0, duration: 20, ...level }) - cold;
  const half = plume({ power: .5 }), full = plume({ power: 1 }), emergency = plume({ power: 1, emergencyPower: true });
  assert.ok(Math.abs(full - count * 6) < 1e-9, `${full}`);
  assert.ok(Math.abs(half / full - .5) < 1e-9);
  assert.ok(Math.abs(emergency / full - 1.5) < 1e-9);
});

test("terminal and evasive presets compose to ordinary emergency-power legs", () => {
  assert.deepEqual(Commands.presets.terminal({ contactId: "c-1" }),
    { mode: "strike", contactId: "c-1", emergencyPower: true });
  assert.deepEqual(Commands.presets.evasive({}), { mode: "evasive", duration: 120, emergencyPower: true });
  const w = world();
  S.validateCommands(w, "a", { duration: 120, groups: [{ shipIds: ["a-1"], flight: Commands.presets.evasive({}) }] });
  // Evasive jinks are lateral to own velocity and move the hull off its ballistic line.
  w.ships[0].vx = 50;
  S.applyCommands(w, "a", { duration: 120, groups: [{ shipIds: ["a-1"], flight: Commands.presets.evasive({ duration: 60 }) }] }, { assess: false });
  simulate(w, 60);
  assert.ok(Math.abs(w.ships[0].y) > 1 && drives(w.ships[0]).some(m => m.heat > 0));
});

test("pinned rules reject emergency power explicitly", () => {
  const code = (w, flight) => {
    try { S.validateCommands(w, "a", { duration: 60, groups: [{ shipIds: ["a-1"], flight }] }); return null; }
    catch (error) { return (error.issues || []).map(issue => issue.code); }
  };
  const pinned = world(); pinned.rules.version = 14;
  assert.ok(code(pinned, { mode: "burn", heading: 0, power: 1, duration: 60, emergencyPower: true }).includes("EMERGENCY_POWER_UNAVAILABLE"));
  assert.ok(code(pinned, { mode: "evasive", duration: 60 }).includes("FLIGHT_MODE"));
});

test("previews forecast heat and risk assuming no burnout", () => {
  const w = world();
  const forecast = S.preview(w, "a", { duration: 600, groups: [{ shipIds: ["a-1"], flight: { mode: "sequence", legs: [
    { mode: "burn", heading: 0, power: 1, duration: 120, emergencyPower: true }, { mode: "coast", duration: 60 }] } }] }, { horizon: 600 });
  const heat = forecast.paths[0].heat, n = drives(w.ships[0]).length;
  assert.equal(heat.assumption, "no-burnout");
  assert.ok(Math.abs(heat.peakHeat - 2) < 1e-6);
  const k = Physical.DRIVE.hazardCoefficient / (3 * Physical.DRIVE.heatRate);
  assert.ok(Math.abs(heat.burnoutProbability - (1 - Math.exp(-n * k * 8))) < 1e-6);
  assert.ok(Math.abs(heat.expectedBurnouts - n * (1 - Math.exp(-k * 8))) < 1e-6);
});

test("own drive heat reaches only its owner's AI projection", () => {
  const w = world();
  S.applyCommands(w, "a", burn(400), { assess: false });
  simulate(w, 400);
  const own = JSON.stringify(Play.inspect(Play.commander(S.observe(w, "a")), { kind: "ship", id: "a-1", facet: "resources" }));
  assert.match(own, /heat/i);
  assert.match(own, /burn/i);
  const { legend, ...enemyView } = Play.situation(Play.commander(S.observe(w, "b")));
  assert.match(legend, /driveHeat/);
  assert.doesNotMatch(JSON.stringify(enemyView), /driveHeat|burnedOut|drive-burnout/);
});
