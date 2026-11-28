"use strict";
const test = require("node:test"), assert = require("node:assert/strict");
const fs = require("node:fs/promises"), path = require("node:path");
const Lab = require("../tactics-lab.cjs"), Scenario = require("../tactics-lab-scenario.cjs");
const S = require("../system-model.js"), End = require("../end-conditions.js");
const { starters } = require("../tactics-lab-starter.cjs");
const spec = () => structuredClone(Lab.example);
test("lab validates ordinary purchase budgets, hardware, settings and deterministic captain programs", () => {
  const good = spec();
  assert.equal(Lab.validateSpec(good).variants.length, 2);
  for (const change of [
    s => { s.case.sides.a.fleet[0].modules.cheapLaser = 1; },
    s => { s.case.sides.a.fleet[0].modules.laser = -1; },
    s => { s.case.sides.a.budget = 27; },
    s => { s.case.sides.a.fleet[0].modules.laser = 100; s.case.sides.a.budget = 25; },
    s => { s.case.sides.a.fleet[0].systems.shield.width = 0; },
    s => { s.case.sides.a.fleet[0].captain = { preset: "escort" }; },
    s => { s.case.sides.a.fleet[0].captain = { preset: "steady-shield" }; },
    s => { s.case.sides.a.fleet[0].captain = { doctrines: [{ id: "bad", source: "s=>process.exit()" }], doctrine: "bad" }; },
    s => { s.case.duration = 61; },
    s => { s.case.rulesVersion = 999; },
    s => { s.seeds = [1, 1]; },
    s => { s.case.geometry.relativeVelocity = { x: 1200, y: 1200 }; },
    s => { s.case.geometry.typo = true; },
  ]) {
    const bad = spec(); bad.sweep = []; change(bad);
    assert.throws(() => Lab.validateSpec(bad));
  }
  const defaults = spec(); delete defaults.case.rulesVersion;
  assert.equal(Lab.validateSpec(defaults).variants[0].config.rulesVersion, S.RULES.version);
  defaults.case.rulesVersion = 21;
  assert.equal(Scenario.createWorld(Lab.validateSpec(defaults).variants[0].config, 1573).world.rulesVersion, 21);
});
test("lab sweeps form bounded explicit products and reject unsafe or out-of-range paths", () => {
  const s = spec();
  s.sweep.push({ path: "geometry.range", values: [500, 1000] });
  const normalized = Lab.validateSpec(s);
  assert.deepEqual(normalized.variants.map(v => v.config.geometry.range), [500, 1000, 500, 1000]);
  assert.deepEqual(normalized.variants.map(v => v.config.sides.a.fleet[0].systems.shield.width), [.4, .4, 2 * Math.PI, 2 * Math.PI]);
  for (const path of ["sides.a.__proto__.oops", "sides.a.fleet.100.modules.laser", "sides.a.constructor.x", "geometry.range.x"]) {
    const bad = spec(); bad.sweep = [{ path, values: [1] }];
    assert.throws(() => Lab.validateSpec(bad), path);
  }
  const big = spec(); big.seeds = Array.from({ length: 32 }, (_, i) => i);
  big.sweep[0].values = Array.from({ length: 16 }, () => .5);
  assert.throws(() => Lab.validateSpec(big), /256 engagements/);
  assert.throws(() => Lab.validateSpec({ ...spec(), hypothesis: "x".repeat(70000) }), /64 KiB/);
});
test("lab fixture uses requested initial geometry, paid modules and selected rules without relic adjudication", () => {
  const config = Lab.validateSpec(spec()).variants[0].config;
  config.geometry = { ...config.geometry, bearing: .4, range: 750, layer: 1, relativeVelocity: { x: -40, y: 8 } };
  const { world: w } = Scenario.createWorld(config, 1573), [a, b] = w.ships;
  assert.equal(w.rules.version, 19);
  assert.ok(Math.abs(Math.hypot(b.x - a.x, b.y - a.y) - 750) < 1e-8);
  assert.ok(Math.abs(Math.atan2(b.y - a.y, b.x - a.x) - .4) < 1e-8);
  assert.equal(b.vx - a.vx, -40); assert.equal(b.vy - a.vy, 8);
  assert.equal(a.layer, 1); assert.equal(a.inventory.length, 10);
  assert.equal(w.history[a.id][0].vx, a.vx, "initial history agrees with the declared initial velocity");
  assert.equal(End.adjudicate(w, S.COSTS), false, "weapons-only fleets do not end at no-capture-hardware");
  delete w.combatLab;
  assert.equal(End.adjudicate(w, S.COSTS), true, "ordinary no-capture adjudication remains unchanged");
});
test("optional body uses public ephemeris and refuses invalid or initially intersecting geometry", () => {
  const s = spec();
  s.case.geometry.body = { id: "planet-4-moon-1", altitude: 1000 };
  const c = Lab.validateSpec(s).variants[0].config;
  const { world: w } = Scenario.createWorld(c, 97), pose = S.bodyPose(w.bodies, c.geometry.body.id, 0);
  assert.ok(Math.hypot(w.arrival.origin.x - pose.x, w.arrival.origin.y - pose.y) > 1000);
  s.case.geometry.layer = 1;
  assert.throws(() => Lab.validateSpec(s), /layer 0/);
});
test("scripted intents use only current delivered private estimates and ordinary flight commands", () => {
  const config = { fleet: [{ id: "1", intent: { mode: "approach", range: 1000, power: .5, maxAge: 15 } }] };
  const own = { id: "a-1", layer: 0, alive: true, x: 0, y: 0, modules: { drive: 2 } };
  const view = { side: "a", time: 20, own: [own], contacts: [] };
  Object.defineProperty(view, "world", { get() { throw new Error("hidden truth read"); } });
  assert.deepEqual(Scenario.commanderCommand(view, config), { groups: [], continue: ["a-1"] });
  const contact = { id: "delivered", kind: "track", layer: 0, x: 2000, y: 0, epoch: 19, deliveredAt: 20 };
  view.contacts = [contact];
  assert.equal(Scenario.commanderCommand(view, config).groups[0].flight.heading, 0);
  contact.deliveredAt = 21;
  assert.deepEqual(Scenario.commanderCommand(view, config).continue, ["a-1"]);
  contact.deliveredAt = 20; contact.epoch = 0;
  assert.deepEqual(Scenario.commanderCommand(view, config).continue, ["a-1"]);
  contact.epoch = 19; contact.x = 500;
  assert.equal(Scenario.commanderCommand(view, config).groups[0].flight.mode, "coast");
  config.fleet[0].intent.mode = "kite";
  assert.equal(Scenario.commanderCommand(view, config).groups[0].flight.heading, Math.PI);
  config.fleet[0].intent.mode = "withdraw"; contact.x = 2000;
  assert.equal(Scenario.commanderCommand(view, config).groups[0].flight.heading, Math.PI);
  config.fleet[0].intent.mode = "hold";
  assert.deepEqual(Scenario.commanderCommand(view, config).continue, ["a-1"]);
});
test("same spec and seed regenerate identical commands and combat metrics under v19 and the default rules", async () => {
  for (const rulesVersion of [19, S.RULES.version]) {
    const s = spec(); s.case.rulesVersion = rulesVersion;
    const c = Lab.validateSpec(s).variants[0].config;
    const { wallMs: oneTime, ...one } = await Scenario.engage(c, 97);
    const { wallMs: twoTime, ...two } = await Scenario.engage(c, 97);
    assert.deepEqual(one, two);
    assert.ok(oneTime > 0 && twoTime > 0);
    assert.ok(one.sides.a.shots > 0); assert.ok(one.sides.a.hits <= one.sides.a.shots);
    assert.ok(one.sides.a.firstRangedTrackSeconds < one.sides.a.firstFireSeconds);
  }
});
test("provider-free JS doctrine can hold weapons without affecting the opponent's commands or evidence", async () => {
  const s = spec();
  s.case.sides.a.fleet[0].captain = { doctrine: "hold", doctrines: [
    { id: "hold", source: "s=>({systems:{laser:{enabled:false}}})" }], authority: { flightModes: [], systems: ["laser"] } };
  const c = Lab.validateSpec(s).variants[0].config, r = await Scenario.engage(c, 1573);
  assert.equal(r.sides.a.shots, 0); assert.equal(r.sides.a.firstFireSeconds, null); assert.equal(r.sides.a.hitRate, null);
  assert.ok(r.sides.b.shots > 0); assert.ok(r.sides.a.firstRangedTrackSeconds !== null);
  assert.deepEqual(r.captainDiagnostics, {});
});
test("range-gate doctrine releases real module missions after acquiring an in-reach delivered estimate", async () => {
  const config = Lab.validateSpec(starters([1573])[3]).variants[1].config;
  const result = await Scenario.engage(config, 1573);
  assert.ok(result.sides.a.shots > 0, "accepted doctrine edits must reach the native combat runner");
  assert.ok(result.sides.a.firstFireSeconds >= (2800 - 2000) / 30);
  assert.ok(result.sides.a.firstFireSeconds < 35);
  assert.ok(Object.keys(result.captainDiagnostics).every(code => code === "INVALID_COMMAND"),
    "loss of every laser may produce an installed-system fallback, not a doctrine authority or runtime error");
});
test("approach and withdrawal execute through ordinary commands after their first delivered tracks", async () => {
  const s = spec(); s.case.duration = 120; s.sweep = [];
  s.case.sides.a.intent = { mode: "approach", range: 300, power: .1 };
  s.case.sides.b.intent = { mode: "withdraw", power: .1 };
  // Keep the command test alive long enough to reach its second commander boundary.
  for (const side of ["a", "b"]) s.case.sides[side].fleet[0].systems.laser = { enabled: false };
  const result = await Scenario.engage(Lab.validateSpec(s).variants[0].config, 97);
  const burns = result.commands.filter(c => c.time >= 60).flatMap(c => c.command.groups).map(g => g.flight);
  assert.ok(burns.some(f => f.mode === "burn"));
  assert.equal(result.time, 120);
});
test("uncertainty distinguishes censored observations, zero successes, draws and failed jobs", () => {
  assert.deepEqual(Lab.meanCI([null, undefined, NaN]), { n: 0, mean: null, ci95: null });
  assert.equal(Lab.meanCI([null, 0]).n, 1);
  assert.equal(Lab.meanCI([0]).ci95, null);
  assert.ok(Lab.wilson(0, 8).ci95[1] > .3);
  const c = Lab.validateSpec(spec()), side = { pointsLost: 0, pointsDestroyed: 0, firstFireSeconds: null,
    firstRangedTrackSeconds: null, allArmedRangedTrackSeconds: null, hitRate: null, hulls: 1, survivingHulls: 1, shots: 0, hits: 0 };
  const result = { winner: "draw", wallMs: 1, captainDiagnostics: {}, sides: { a: side, b: side } };
  const rows = Lab.aggregate(c, [{ variant: c.variants[0].id, result }, { variant: c.variants[0].id, error: { code: "FAIL" } }]);
  assert.equal(rows[0].failed, 1); assert.equal(rows[0].sides.a.win.n, 1);
  assert.equal(rows[0].draws, 1); assert.equal(rows[0].sides.a.win.rate, 0);
  assert.equal(rows[0].sides.a.firstShotSeconds.n, 0);
});
test("AI results are explicitly paged and bounded without truncating retained evidence", () => {
  const v = { id: "variant", sides: {}, attempted: 0 };
  const report = { version: 1, id: "bounded", status: "complete", variants: Array.from({ length: 16 }, (_, i) => ({ ...v, id: `${i}` })) };
  const first = Lab.page(report);
  assert.equal(first.variants.length, 4); assert.equal(first.totalVariants, 16); assert.equal(first.next, 4);
  assert.equal(Lab.page(report, 12).next, null);
  assert.ok(Buffer.byteLength(Lab.compact(first)) < Lab.LIMITS.responseBytes);
  assert.throws(() => Lab.compact({ enormous: "x".repeat(20000) }), /output budget/);
});
test("starter hypotheses remain legal explicit v19 controls, not drifting default fleets", () => {
  const suite = starters([1573]);
  assert.equal(suite.length, 5);
  for (const spec of suite) {
    const normalized = Lab.validateSpec(spec);
    assert.equal(normalized.variants.length, 2);
    assert.ok(normalized.variants.every(v => v.config.rulesVersion === 19));
  }
  const concentration = Lab.validateSpec(suite[0]);
  assert.deepEqual(concentration.variants.map(v => [v.config.sides.a.spent, v.config.sides.b.spent]), [[39, 46], [39, 46]]);
  const sensing = Lab.validateSpec(suite[2]);
  assert.deepEqual(sensing.variants.map(v => v.config.sides.a.spent), [40, 40]);
});
test("process workers retain commands and source pins, verify cold metrics, and refuse overwrite/tampering", async t => {
  const dir = path.join(__dirname, "..", ".test-work", `tactics-lab-tests-${process.pid}`);
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const s = spec(); s.seeds = [97]; s.sweep = [];
  const report = await Lab.run(s, { out: dir, workers: 2 });
  assert.equal(report.status, "complete"); assert.equal(report.engagements, 1);
  assert.equal((await Lab.verify(dir, 0)).verified, true);
  assert.ok(Buffer.byteLength(Lab.compact(Lab.page(report))) < Lab.LIMITS.responseBytes);
  await assert.rejects(Lab.run(s, { out: dir }), { code: "EEXIST" });
  const retained = JSON.parse(await fs.readFile(path.join(dir, "engagements", "0.json"), "utf8"));
  retained.result.sides.a.pointsDestroyed++;
  await fs.writeFile(path.join(dir, "engagements", "0.json"), JSON.stringify(retained));
  assert.equal((await Lab.verify(dir, 0)).verified, false);
  retained.result.sides.a.pointsDestroyed--;
  retained.commands[0].time++;
  await fs.writeFile(path.join(dir, "engagements", "0.json"), JSON.stringify(retained));
  assert.equal((await Lab.verify(dir, 0)).verified, false);
  await fs.appendFile(path.join(dir, "source", "ordinary-parameters.js"), "\n// changed\n");
  await assert.rejects(Lab.verify(dir, 0), /source digest differs/);
});
