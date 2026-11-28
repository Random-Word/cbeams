"use strict";
const test = require("node:test"), assert = require("node:assert/strict");
const fs = require("node:fs/promises"), path = require("node:path"), crypto = require("node:crypto");
const { execFileSync } = require("node:child_process");
const S = require("../system-model.js"), C = require("../play-commands.js"), Play = require("../play-state.js");
const { createGameServer, ASSETS, digest } = require("../game-server.cjs");
const { replayRecord, hash } = require("../system-service.cjs"), { replayMatch } = require("../replay-match.cjs");
const wrap = a => Math.atan2(Math.sin(a), Math.cos(a));
function grouped(world, side) {
  const plan = S.observe(world, side).plan, center = world.entryBearings[side];
  plan.arrivalGroups = [-Math.PI / 4, 0, Math.PI / 4].map((delta, index) => ({
    id: `private-${side}-${index}`, entryBearing: wrap(center + delta),
    heading: wrap(center + delta + Math.PI + index * .2), speed: [0, 240, 600][index],
  }));
  plan.ships.forEach((ship, index) => { ship.arrivalGroup = plan.arrivalGroups[Math.floor(index / 2)].id; });
  delete plan.bearing; delete plan.heading; delete plan.speed;
  return plan;
}
test("independent group entries and velocities deploy on both sides", () => {
  const world = S.create(1573, 12), plans = {};
  for (const side of ["a", "b"]) {
    const plan = plans[side] = grouped(world, side), before = hash(world);
    assert.equal(S.validateDeployment(world, side, plan).valid, true);
    assert.equal(hash(world), before, "validation does not commit or mutate physical state");
    S.deploy(world, side, plan);
  }
  assert.equal(world.phase, "planning");
  for (const side of ["a", "b"]) {
    const own = S.observe(world, side).own;
    for (const input of plans[side].ships) {
      const group = plans[side].arrivalGroups.find(g => g.id === input.arrivalGroup), ship = own.find(s => s.id === input.id);
      const offset = input.offset * S.Space.scale(world.arrival.layer);
      assert.ok(Math.abs(ship.x - (world.arrival.radius * Math.cos(group.entryBearing) - offset * Math.sin(group.entryBearing))) < 1e-8);
      assert.ok(Math.abs(ship.y - (world.arrival.radius * Math.sin(group.entryBearing) + offset * Math.cos(group.entryBearing))) < 1e-8);
      assert.ok(Math.abs(ship.vx - group.speed * Math.cos(group.heading)) < 1e-8);
      assert.ok(Math.abs(ship.vy - group.speed * Math.sin(group.heading)) < 1e-8);
    }
    const view = Play.commander(S.observe(world, side));
    const assembly = { ...plans[side], ships: plans[side].ships.map(({ systems, ...ship }) => ship) };
    assert.deepEqual(Play.inspect(view, { kind: "map", facet: "deployment" }).data.plan, assembly);
  }
});
test("group validation reports finite, arc, speed, outbound, identity and membership corrections without sealing", () => {
  for (const [change, code, pathSuffix] of [
    [p => { p.arrivalGroups[1].entryBearing = NaN; }, "ARRIVAL_ANGLE", ".entryBearing"],
    [p => { p.arrivalGroups[1].heading = Infinity; }, "ARRIVAL_ANGLE", ".heading"],
    [p => { p.arrivalGroups[1].entryBearing += Math.PI / 4 + .01; }, "ARRIVAL_ARC", ".entryBearing"],
    [p => { p.arrivalGroups[1].speed = 601; }, "ARRIVAL_SPEED", ".speed"],
    [p => { p.arrivalGroups[1].speed = -1; }, "ARRIVAL_SPEED", ".speed"],
    [p => { p.arrivalGroups[1].heading = p.arrivalGroups[1].entryBearing; }, "ARRIVAL_OUTBOUND", ".heading"],
    [p => { p.arrivalGroups[1].id = p.arrivalGroups[0].id; }, "ARRIVAL_GROUP_ID", ".id"],
    [p => { p.ships[0].arrivalGroup = "unknown"; }, "ARRIVAL_MEMBERSHIP", ".arrivalGroup"],
    [p => { delete p.ships[0].arrivalGroup; }, "ARRIVAL_MEMBERSHIP", ".arrivalGroup"],
    [p => { p.arrivalGroups.push({ ...p.arrivalGroups[1], id: "unused" }); }, "ARRIVAL_EMPTY_GROUP", ".id"],
  ]) {
    const world = S.create(1573, 12), plan = grouped(world, "a"), before = hash(world);
    change(plan);
    assert.throws(() => S.deploy(world, "a", plan), error => {
      const issue = error.issues.find(issue => issue.code === code);
      assert.ok(issue, JSON.stringify(error.issues));
      assert.ok(issue.path.endsWith(pathSuffix)); assert.ok(Object.hasOwn(issue, "actual"));
      assert.ok(issue.recovery.length > 10);
      if (code === "ARRIVAL_SPEED") { assert.equal(issue.min, 0); assert.equal(issue.max, 600); }
      if (code === "ARRIVAL_ARC") { assert.ok(Number.isFinite(issue.min)); assert.ok(Number.isFinite(issue.max)); }
      return error.code === "INVALID_COMMAND";
    });
    assert.equal(hash(world), before);
  }
});
test("legacy single-vector plans remain accepted; the full arc, zero and tangential velocities are legal", () => {
  for (const side of ["a", "b"]) for (const delta of [-Math.PI / 4, Math.PI / 4]) {
    const world = S.create(1573, 12), plan = S.observe(world, side).plan;
    plan.bearing = wrap(world.entryBearings[side] + delta); plan.heading = plan.bearing + Math.PI / 2; plan.speed = 600;
    assert.equal(S.validateDeployment(world, side, plan).valid, true);
    plan.heading = plan.bearing; plan.speed = 0;
    assert.equal(S.validateDeployment(world, side, plan).valid, true);
    plan.speed = 1;
    assert.throws(() => S.validateDeployment(world, side, plan), e => e.issues[0].code === "ARRIVAL_OUTBOUND" && e.issues[0].path === "plan.heading");
  }
});
test("arrival groups have no artificial count cap beyond purchased nonempty hull inventory", () => {
  const world = S.create(1573, 12), template = S.observe(world, "a").plan.ships[0];
  const count = Math.floor(S.RULES.budget / S.COSTS.drive);
  const arrivalGroups = Array.from({ length: count }, (_, i) => {
    const entryBearing = world.entryBearings.a - Math.PI / 4 + i * Math.PI / (2 * (count - 1));
    return { id: `g-${i}`, entryBearing, heading: entryBearing + Math.PI, speed: i * 600 / count };
  });
  const ships = arrivalGroups.map((g, i) => ({ ...structuredClone(template), id: `a-${i}`, offset: 0,
    modules: { drive: 1 }, arrivalGroup: g.id }));
  const plan = { layer: 2, arrivalGroups, ships };
  C.validate(plan, C.deployment);
  assert.equal(S.validateDeployment(world, "a", plan).spent, count * S.COSTS.drive);
});
test("coincident and nearby entry groups must preserve hull clearance, while separated groups may reuse offsets", () => {
  const world = S.create(1573, 12), plan = grouped(world, "a");
  plan.ships = [plan.ships[0], plan.ships[2]]; plan.arrivalGroups = plan.arrivalGroups.slice(0, 2);
  plan.ships.forEach(s => { s.offset = 0; });
  assert.equal(S.validateDeployment(world, "a", plan).valid, true, "same lateral offset is valid at separate entries");
  for (const delta of [0, 1e-6]) {
    plan.arrivalGroups[1].entryBearing = plan.arrivalGroups[0].entryBearing + delta;
    plan.arrivalGroups[1].heading = plan.arrivalGroups[1].entryBearing + Math.PI;
    assert.throws(() => S.validateDeployment(world, "a", plan), e => {
      const issue = e.issues[0];
      return issue.code === "ARRIVAL_OVERLAP" && issue.separation < issue.requiredSeparation && /offsets/.test(issue.recovery);
    });
  }
  plan.ships[1].offset = 40;
  assert.equal(S.validateDeployment(world, "a", plan).valid, true, "scaled lateral offsets resolve coincident hulls without moving either entry");
});
test("opposing observation, briefing and receiver packets reveal no private entry choices before delivery", () => {
  const baseline = S.create(1573, 12), variant = S.create(1573, 12);
  for (const world of [baseline, variant]) {
    const plan = grouped(world, "a");
    if (world === variant) plan.arrivalGroups.forEach((g, i) => {
      g.id = `secret-choice-${i}`; g.entryBearing = wrap(world.entryBearings.a + (i - 1) * .6);
      g.heading = g.entryBearing + Math.PI; g.speed = 100 + 100 * i;
      plan.ships.slice(i * 2, i * 2 + 2).forEach(s => { s.arrivalGroup = g.id; });
    });
    S.deploy(world, "a", plan); S.deploy(world, "b", S.observe(world, "b").plan);
  }
  const ownB = S.observe(variant, "b"), baselineB = S.observe(baseline, "b");
  assert.deepEqual(ownB, baselineB);
  assert.equal(ownB.contacts.length, 0); assert.ok(!JSON.stringify(ownB).includes("secret-choice"));
  assert.deepEqual(Play.briefing(Play.commander(ownB)), Play.briefing(Play.commander(baselineB)));
  const packet = S.Captains.observation(variant, S, variant.ships.find(s => s.side === "b"));
  assert.ok(!JSON.stringify(packet).includes("secret-choice"));
});
test("typed assembly and durable draft schemas preserve independent group capability and structural diagnostics", () => {
  const world = S.create(1573, 12), plan = grouped(world, "a");
  C.validate(plan, C.deployment); C.validate(plan, C.wireSchema(C.deployment));
  const changed = C.compose({ phase: "deployment", plan: S.observe(world, "a").plan }, { plan });
  assert.deepEqual(changed.plan, plan);
  const view = Play.commander({ ...S.observe(world, "a"), plan });
  const brief = Play.briefing(view);
  assert.deepEqual(brief.template.arrivalGroups, plan.arrivalGroups);
  assert.equal(brief.template.ships[0].arrivalGroup, plan.ships[0].arrivalGroup);
  const malformed = structuredClone(plan); delete malformed.ships[0].arrivalGroup;
  assert.throws(() => C.validate(malformed, C.deployment), e => e.issues[0].path === "input.ships[0].arrivalGroup");
  malformed.ships[0].arrivalGroup = plan.ships[0].arrivalGroup; malformed.arrivalGroups[1].speed = "240";
  assert.throws(() => C.validate(malformed, C.deployment), e => e.issues[0].path === "input.arrivalGroups[1].speed");
});
test("private API validates and seals independent group deployments and exact input replay", async () => {
  const dir = path.resolve(".test-work", `entry-api-${crypto.randomUUID()}`), server = createGameServer({ logDir: dir });
  await fs.mkdir(dir, { recursive: true });
  try {
    await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
    const origin = `http://127.0.0.1:${server.address().port}`, html = await (await fetch(origin + "/system.html")).text();
    const build = JSON.parse(html.match(/window.CBEAMS_BUILD=(\{.*?\});/)[1]);
    const made = await (await fetch(origin + "/api/system/matches", { method: "POST",
      headers: { "Content-Type": "application/json", "X-Cbeams-Token": build.token },
      body: JSON.stringify({ seed: 1573, budget: 75, controllers: { a: "external", b: "external" } }) })).json();
    const call = (side, action = "", body) => fetch(`${origin}/api/system/matches/${made.matchId}${action ? "/" + action : ""}`,
      { method: body ? "POST" : "GET", headers: { "Content-Type": "application/json", Authorization: `Bearer ${made.players[side].token}` },
        ...(body ? { body: JSON.stringify(body) } : {}) });
    const template = await (await call("a")).json(), world = S.create(1573, 12), plan = grouped(world, "a");
    const invalid = structuredClone(plan); invalid.arrivalGroups[1].speed = 601;
    const rejected = await call("a", "validate", { phase: "deployment", plan: invalid });
    assert.equal(rejected.status, 400); assert.equal((await rejected.json()).issues[0].path, "plan.arrivalGroups[1].speed");
    assert.deepEqual(await (await call("a")).json(), template);
    assert.equal((await call("a", "deploy", { plan })).status, 200);
    const b = await (await call("b")).json();
    assert.ok(!JSON.stringify(b).includes("private-a"));
    assert.equal((await call("b", "deploy", { plan: b.plan })).status, 200);
    assert.deepEqual((await (await call("a")).json()).plan, plan);
    const beforePreview = await (await call("a")).json(), shipId = beforePreview.own[0].id;
    for (const extra of [{ command: { groups: [] } }, { alternatives: [{ name: "coast", command: { groups: [] } }] }]) {
      const response = await call("a", "preview", { turn: beforePreview.turn, horizon: 1,
        propulsionLoss: { shipId }, ...extra });
      assert.equal(response.status, 200);
      const result = await response.json(), forecast = result.alternatives?.[0]?.forecast ?? result;
      assert.equal(forecast.paths.find(p => p.id === shipId).propulsionLoss.lossAt, beforePreview.time);
    }
    assert.deepEqual(await (await call("a")).json(), beforePreview, "optional route facets cannot change accepted player state");
    S.deploy(world, "a", plan); S.deploy(world, "b", b.plan);
    const restored = await replayRecord({ seed: 1573, relicSeed: 12,
      history: [{ phase: "deployment", side: "a", plan }, { phase: "deployment", side: "b", plan: b.plan }] }, S);
    assert.equal(hash(restored.world), hash(world));
  } finally { await new Promise(resolve => server.close(resolve)); }
});
test("bab0605 source-pinned archives verify and replay their original outward single-vector mechanics", async () => {
  const root = path.resolve(__dirname, ".."), dir = path.resolve(".test-work", `entry-legacy-archive-${crypto.randomUUID()}`);
  const retained = new Set(execFileSync("git", ["ls-tree", "--name-only", "bab0605"], { cwd: root, encoding: "utf8" }).trim().split("\n"));
  // The pinned tree's own browser modules, including ones since removed from the current asset list.
  const assets = [...retained].filter(name => ASSETS.includes(name) || name.endsWith(".js"));
  const files = Object.fromEntries(assets.map(name => [name, execFileSync("git", ["show", `bab0605:${name}`],
    { cwd: root, encoding: "utf8", maxBuffer: 4 * 1024 * 1024 })]));
  const buildId = digest(files, assets), buildDir = path.join(dir, "builds", buildId);
  await fs.mkdir(buildDir, { recursive: true }); await fs.mkdir(path.join(dir, "matches"), { recursive: true });
  for (const name of assets) await fs.writeFile(path.join(buildDir, name), files[name], { mode: 0o600 });
  await fs.writeFile(path.join(buildDir, "manifest.json"), JSON.stringify({ id: buildId, files: assets }));
  const engine = require(path.join(buildDir, "system-model.js")), world = engine.create(1573, 12), history = [];
  for (const side of ["a", "b"]) {
    const plan = engine.observe(world, side).plan;
    plan.heading = plan.bearing; // The pinned engine permitted outward entry, unlike current rules.
    history.push({ phase: "deployment", side, plan: structuredClone(plan) }); engine.deploy(world, side, plan);
  }
  await engine.advance(world, 60);
  for (const side of ["a", "b"]) history.push({ phase: "orders", side, command: { duration: 60, groups: [] } });
  const id = crypto.randomUUID(), filename = path.join(dir, "matches", id + ".json");
  await fs.writeFile(filename, JSON.stringify({ id, kind: "system-match", schemaVersion: 4, seed: 1573, relicSeed: 12,
    buildId, history, stateHash: hash(world), phase: world.phase, turn: world.turn, mode: world.mode }));
  const verified = await replayMatch(filename);
  assert.equal(verified.exact, true); assert.equal(verified.matches, true);
  assert.equal(verified.result.summary.time, 60);
  assert.throws(() => S.validateDeployment(S.create(1573, 12), "a", history[0].plan),
    e => e.issues[0].code === "ARRIVAL_OUTBOUND", "replay uses immutable archived mechanics, not current validation");
});
