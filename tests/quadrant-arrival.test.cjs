"use strict";
const { strategy, fleetFit } = require("./helpers/deployment-strategy.cjs");
const test = require("node:test"), assert = require("node:assert/strict");
const fs = require("node:fs/promises"), path = require("node:path");
const S = require("../system-model.js"), C = require("../play-commands.js"), P = require("../play-state.js");
const { createGameServer } = require("../game-server.cjs");
const { hash } = require("../system-service.cjs"), { replayMatch } = require("../replay-match.cjs");
const { initialize, playerRuntime } = require("../system-acp-player.cjs");
const clone = value => JSON.parse(JSON.stringify(value));
const wrap = angle => Math.atan2(Math.sin(angle), Math.cos(angle));
function plan(w, side, count = 1) {
  const p = S.observe(w, side).plan, angle = w.entryBearings[side];
  p.ships = p.ships.slice(0, count).map((ship, i) => ({ ...ship, offset: i * 100, arrivalGroup: "g1",
    modules: { drive: 1, sensor: 1 } }));
  p.arrivalGroups = [{ id: "g1", entryBearing: angle, heading: angle + Math.PI, speed: 240 }];
  delete p.bearing; delete p.heading; delete p.speed;
  return p;
}
function issue(w, side, p, code, field) {
  assert.throws(() => S.validateDeployment(w, side, p), error => {
    assert.equal(error.code, "INVALID_COMMAND");
    const currentCode = code === "ARRIVAL_ZONE" ? "ARRIVAL_ARC" : code === "ARRIVAL_GROUP" ?
      field.endsWith(".id") ? "ARRIVAL_GROUP_ID" : field.endsWith("arrivalGroup") ? "ARRIVAL_MEMBERSHIP" : "ARRIVAL_ANGLE" : code;
    assert.equal(error.issues[0].code, currentCode);
    assert.equal(error.issues[0].path, field);
    assert.ok(error.issues[0].recovery);
    return true;
  });
}
function deployed(p, options = {}) {
  const w = S.create(1573, 12, options);
  S.deploy(w, "a", p || plan(w, "a"));
  S.deploy(w, "b", plan(w, "b"));
  return w;
}
test("opposite public quadrants are seed-independent and cover inclusive wrapped boundaries on both sides", () => {
  for (const seed of [0, 1, 2, 5, 1573, 73129]) {
    const w = S.create(seed, 12), other = S.create(seed, 43);
    assert.equal(w.rulesVersion, 20);
    assert.deepEqual(S.observe(w, "a").deploymentZones, S.observe(w, "b").deploymentZones);
    assert.deepEqual(w.deploymentZones, other.deploymentZones);
    assert.deepEqual(w.bodies, other.bodies);
    assert.deepEqual(S.observe(w, "a").gateways, S.observe(other, "a").gateways);
    assert.ok(Math.abs(Math.abs(wrap(w.deploymentZones.a.centre - w.deploymentZones.b.centre)) - Math.PI) < 1e-12);
    for (const side of ["a", "b"]) {
      const zone = w.deploymentZones[side];
      assert.equal(zone.halfWidth, Math.PI / 4);
      for (const turn of [-2, 0, 2]) for (const sign of [-1, 1]) for (const inset of [0, 1e-8, -1e-8]) {
        const p = plan(w, side), g = p.arrivalGroups[0];
        g.entryBearing = wrap(zone.centre + sign * (zone.halfWidth - inset)) + turn * Math.PI * 2;
        g.heading = g.entryBearing + Math.PI;
        if (inset >= 0) assert.equal(S.validateDeployment(w, side, p).valid, true);
        else {
          issue(w, side, p, "ARRIVAL_ZONE", "plan.arrivalGroups[0].entryBearing");
          try { S.validateDeployment(w, side, p); } catch (error) {
            const d = error.issues[0];
            assert.equal(d.actual, g.entryBearing);
            assert.equal(d.min, zone.centre - zone.halfWidth); assert.equal(d.max, zone.centre + zone.halfWidth);
            assert.match(d.recovery, /within observation.arrival.halfWidth/);
          }
        }
      }
    }
  }
});
test("moving groups must enter or be tangent; stationary groups permit any finite heading and speeds retain actual limits", () => {
  for (const side of ["a", "b"]) {
    const w = S.create(1573, 12);
    for (const relative of [Math.PI / 2, -Math.PI / 2, Math.PI, Math.PI / 2 + 1e-9, -Math.PI / 2 - 1e-9]) {
      const p = plan(w, side), g = p.arrivalGroups[0];
      p.ships[0].modules = { sensor: 1 };
      g.heading = g.entryBearing + relative; g.speed = w.arrival.maxSpeed;
      assert.ok(S.validateDeployment(w, side, p).valid);
    }
    for (const relative of [0, Math.PI / 2 - 1e-9, -Math.PI / 2 + 1e-9]) {
      const p = plan(w, side), g = p.arrivalGroups[0]; g.heading = g.entryBearing + relative;
      issue(w, side, p, "ARRIVAL_OUTBOUND", "plan.arrivalGroups[0].heading");
      g.speed = 0; assert.ok(S.validateDeployment(w, side, p).valid);
    }
    for (const speed of [-1, 601, NaN, Infinity]) {
      const p = plan(w, side); p.arrivalGroups[0].speed = speed;
      issue(w, side, p, "ARRIVAL_SPEED", "plan.arrivalGroups[0].speed");
    }
    for (const field of ["heading", "entryBearing"]) {
      const p = plan(w, side); p.arrivalGroups[0][field] = NaN;
      issue(w, side, p, "ARRIVAL_GROUP", `plan.arrivalGroups[0].${field}`);
    }
  }
});
test("group membership is structural: reject duplicate/missing IDs and missing, multiple or unknown references atomically", () => {
  const w = S.create(1573, 12), original = hash(w);
  for (const groups of [null, {}, [], [null], [{ heading: 0 }], [{ id: "" }], [{ id: " " }], [{ id: 3 }]]) {
    const p = plan(w, "a"); p.arrivalGroups = groups;
    assert.throws(() => S.deploy(w, "a", p), error => ["ARRIVAL_GROUPS", "ARRIVAL_GROUP", "ARRIVAL_GROUP_ID"].includes(error.issues[0].code));
    assert.equal(hash(w), original);
  }
  const duplicate = plan(w, "a"); duplicate.arrivalGroups.push(clone(duplicate.arrivalGroups[0]));
  issue(w, "a", duplicate, "ARRIVAL_GROUP", "plan.arrivalGroups[1].id");
  for (const ref of [undefined, null, "unknown", ["g1"], ["g1", "g2"]]) {
    const p = plan(w, "a"); p.ships[0].arrivalGroup = ref;
    issue(w, "a", p, "ARRIVAL_GROUP", "plan.ships[0].arrivalGroup");
  }
  const legacy = S.observe(w, "a").plan; legacy.ships[0].arrivalGroup = "g1";
  issue(w, "a", legacy, "ARRIVAL_GROUP", "plan.ships[0].arrivalGroup");
  const offset = plan(w, "a", 2); offset.ships[1].offset = offset.ships[0].offset;
  assert.throws(() => S.validateDeployment(w, "a", offset), /overlap/);
});
test("multi-group anchors and private velocities keep radius/layer and deterministically separate nearby hulls", () => {
  const start = S.create(1573, 12), p = plan(start, "a", 6), g = p.arrivalGroups[0];
  p.arrivalGroups.push({ ...g, id: "g2", entryBearing: g.entryBearing + .1, heading: g.entryBearing + .1 + Math.PI / 2, speed: 600 },
    { ...g, id: "g3", entryBearing: g.entryBearing + .2, speed: 0 },
    { ...g, id: "distant", entryBearing: g.entryBearing + .5, heading: g.entryBearing + .5 + Math.PI, speed: 420 });
  p.ships.forEach((ship, i) => { ship.arrivalGroup = ["g1", "g1", "g2", "g2", "g3", "distant"][i]; ship.offset = i % 2 * 100; });
  const w = deployed(p), reversed = clone(p);
  reversed.arrivalGroups.reverse(); reversed.ships.reverse();
  const other = deployed(reversed), own = w.ships.filter(s => s.side === "a");
  for (const ship of own) {
    const match = other.ships.find(s => s.id === ship.id), input = p.ships.find(s => s.id === ship.id);
    const group = p.arrivalGroups.find(g => g.id === input.arrivalGroup);
    assert.deepEqual(ship, match);
    assert.equal(ship.layer, S.RULES.arrivalLayer);
    assert.equal(ship.vx, group.speed * Math.cos(group.heading)); assert.equal(ship.vy, group.speed * Math.sin(group.heading));
    assert.equal(ship.inventory.length, 2);
    for (const other of own) if (input.arrivalGroup !== p.ships.find(s => s.id === other.id).arrivalGroup)
      assert.ok(Math.hypot(ship.x - other.x, ship.y - other.y) >= ship.radius + other.radius - 1e-8);
  }
  for (const indices of [[0, 1], [2, 3]]) {
    const [a, b] = indices.map(i => own[i]);
    assert.ok(Math.abs(Math.hypot(a.x - b.x, a.y - b.y) - 100 * S.Space.scale(2)) < 1e-8);
  }
  const distant = own[5], dg = p.arrivalGroups[3], offset = p.ships[5].offset * S.Space.scale(2);
  assert.equal(distant.x, start.arrival.radius * Math.cos(dg.entryBearing) - offset * Math.sin(dg.entryBearing));
  assert.equal(distant.y, start.arrival.radius * Math.sin(dg.entryBearing) + offset * Math.cos(dg.entryBearing));
});
test("coincident groups reject overlapping offsets atomically rather than silently packing private arrival geometry", () => {
  const start = S.create(1573, 12), p = plan(start, "a", 6);
  p.arrivalGroups = Array.from({ length: 3 }, (_, i) => ({ ...p.arrivalGroups[0], id: `g${i}` }));
  p.ships.forEach((ship, i) => { ship.arrivalGroup = `g${Math.floor(i / 2)}`; ship.offset = i % 2 * 5; });
  const before = hash(start);
  assert.throws(() => S.deploy(start, "a", p), error => error.issues[0].code === "ARRIVAL_OVERLAP");
  assert.equal(hash(start), before);
  p.arrivalGroups.reverse(); p.ships.reverse();
  assert.throws(() => S.deploy(start, "a", p), error => error.issues[0].code === "ARRIVAL_OVERLAP");
  assert.equal(hash(start), before);
});
test("a full paid 75-hull fleet with explicit separated entry geometry has no artificial hull-count limit", () => {
  const start = S.create(1573, 12), p = plan(start, "a"), ship = p.ships[0], group = p.arrivalGroups[0];
  p.arrivalGroups = Array.from({ length: 75 }, (_, i) => ({ ...group, id: `g${String(i).padStart(2, "0")}`,
    entryBearing: group.entryBearing + (i - 37) * .01,
    heading: group.entryBearing + (i - 37) * .01 + Math.PI }));
  p.ships = p.arrivalGroups.map((g, i) => ({ ...clone(ship), id: `a-${i}`, modules: { drive: 1 },
    offset: 0, arrivalGroup: g.id }));
  assert.equal(S.validateDeployment(start, "a", p).spent, 75);
  const own = deployed(p).ships.filter(s => s.side === "a");
  assert.equal(own.length, 75);
  for (let i = 0; i < own.length; i++) for (let j = i + 1; j < own.length; j++)
    assert.ok(Math.hypot(own[i].x - own[j].x, own[i].y - own[j].y) >= own[i].radius + own[j].radius - 1e-8);
});
test("single-vector plans share current inward-heading limits and exactly equivalent one-group spawn/hardware", () => {
  const w = S.create(1573, 12), oldPlans = Object.fromEntries(["a", "b"].map(side => [side, S.observe(w, side).plan]));
  for (const side of ["a", "b"]) S.deploy(w, side, oldPlans[side]);
  const other = S.create(1573, 12);
  for (const side of ["a", "b"]) {
    const p = clone(oldPlans[side]); p.arrivalGroups = [{ id: "implicit", entryBearing: p.bearing, heading: p.heading, speed: p.speed }];
    p.ships.forEach(s => { s.arrivalGroup = "implicit"; }); S.deploy(other, side, p);
  }
  assert.deepEqual(w.ships, other.ships);
  for (const side of ["a", "b"]) {
    const source = S.create(1573, 12), p = clone(oldPlans[side]); p.heading = p.bearing;
    issue(source, side, p, "ARRIVAL_OUTBOUND", "plan.heading");
    p.bearing += .8; p.heading = p.bearing + Math.PI; issue(source, side, p, "ARRIVAL_ZONE", "plan.bearing");
  }
});
test("both public zones survive observations/serialization without exposing another player's chosen vectors", () => {
  const w = S.create(1573, 12), before = S.observe(w, "b"), a = plan(w, "a");
  a.arrivalGroups[0].id = "private-a-entry"; a.ships[0].arrivalGroup = "private-a-entry";
  a.arrivalGroups[0].entryBearing += .4; a.arrivalGroups[0].heading += .4;
  S.deploy(w, "a", a);
  const waiting = S.observe(w, "b");
  assert.deepEqual(waiting, before);
  S.deploy(w, "b", plan(w, "b"));
  for (const side of ["a", "b"]) {
    const observation = S.observe(w, side);
    assert.deepEqual(observation.deploymentZones, w.deploymentZones);
    assert.equal(observation.contacts.length, 0);
    assert.ok(observation.own.every(s => s.side === side));
    if (side === "b") assert.ok(!JSON.stringify(observation).includes("private-a-entry"));
  }
  const restored = clone(w);
  assert.equal(restored.rulesVersion, 20);
  assert.deepEqual(restored.deploymentZones, w.deploymentZones);
  assert.deepEqual(restored.plans, w.plans);
  assert.deepEqual(S.observe(restored, "a"), S.observe(w, "a"));
});
test("machine schemas, public geometry and own accepted group references survive composition and bounded projection", () => {
  const w = S.create(1573, 12), p = plan(w, "a", 2), observation = S.observe(w, "a");
  for (const schema of [C.deployment, C.wireSchema(C.deployment)]) assert.equal(C.validate(p, schema), p);
  const draft = C.compose({ phase: "deployment", plan: observation.plan }, { plan: p });
  assert.deepEqual(draft.plan, p);
  const malformed = clone(p); delete malformed.ships[0].arrivalGroup;
  assert.throws(() => C.validate(malformed, C.deployment), { code: "INVALID_COMMAND" });
  observation.plan = p;
  const view = P.commander(observation);
  const roundedZones = Object.fromEntries(Object.entries(observation.deploymentZones).map(([side, zone]) =>
    [side, { ...zone, centre: Number(zone.centre.toFixed(5)), halfWidth: Number(zone.halfWidth.toFixed(5)) }]));
  assert.deepEqual(P.inspect(view, { kind: "map", facet: "deployment" }).data.deploymentZones, roundedZones);
  assert.deepEqual(P.inspect(view, { kind: "map" }).data.deploymentZones, roundedZones);
  assert.deepEqual(P.inspect(view, { kind: "map", facet: "full" }).data.deploymentZones, observation.deploymentZones);
  assert.deepEqual(P.briefing(view).template.arrivalGroups, p.arrivalGroups);
  assert.equal(P.briefing(view).template.ships[0].arrivalGroup, "g1");
  const publicBrief = P.briefing(view, { publicOnly: true });
  assert.deepEqual(publicBrief.resources.deploymentZones, observation.deploymentZones);
  assert.match(publicBrief.resources.arrivalPlan, /inward or tangent/);
});
test("real deployment endpoint persists groups, exposes structured failures, restores and source-pinned replays exactly", async () => {
  const dir = path.resolve(".test-work", `quadrant-arrival-service-${process.pid}`);
  await fs.mkdir(dir, { recursive: true });
  let server;
  async function start() {
    server = createGameServer({ logDir: dir });
    await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
    return `http://127.0.0.1:${server.address().port}`;
  }
  let url = await start();
  try {
    const html = await (await fetch(url + "/system.html")).text(), build = JSON.parse(html.match(/window.CBEAMS_BUILD=(\{.*?\});/)[1]);
    const made = await (await fetch(url + "/api/system/matches", { method: "POST",
      headers: { "Content-Type": "application/json", "X-Cbeams-Token": build.token },
      body: JSON.stringify({ seed: 1573, controllers: { a: "external", b: "external" } }) })).json();
    async function call(side, action = "", body) {
      if (body?.command && ["orders", "validate"].includes(action))
        body = { ...body, command: require("./helpers/ship-orders.cjs").continueUnchanged((await call(side)).value, body.command) };
      // Cold hosts load archives off-thread (503 MATCH_LOADING); only read-only GETs retry.
      for (const deadline = Date.now() + 20000; ;) {
        const res = await fetch(`${url}/api/system/matches/${made.matchId}${action ? "/" + action : ""}`, {
          method: body ? "POST" : "GET", headers: { "Content-Type": "application/json", Authorization: `Bearer ${made.players[side].token}` },
          ...(body ? { body: JSON.stringify(body) } : {}) });
        const value = await res.json();
        if (!body && res.status === 503 && value.code === "MATCH_LOADING" && Date.now() < deadline) {
          await new Promise(resolve => setTimeout(resolve, 20)); continue;
        }
        return { status: res.status, value };
      }
    }
    const initial = (await call("b")).value;
    const a = plan(S.create(1573), "a", 2), b = plan(S.create(1573), "b");
    a.arrivalGroups.push({ ...a.arrivalGroups[0], id: "solo", entryBearing: a.arrivalGroups[0].entryBearing + .1, speed: 0 }); a.ships[1].arrivalGroup = "solo"; a.ships[1].offset = 0;
    for (const p of [a, b]) {
      const spent = p.ships.reduce((n, ship) => n + Object.entries(ship.modules).reduce((n, [type, count]) => n + S.COSTS[type] * count, 0), 0);
      p.ships[0].modules.drive += initial.rules.budget - spent;
    }
    const invalid = clone(a); invalid.arrivalGroups[0].entryBearing += Math.PI;
    const rejected = await call("a", "deploy", { plan: invalid });
    assert.equal(rejected.status, 400); assert.equal(rejected.value.code, "INVALID_COMMAND");
    assert.equal(rejected.value.issues[0].code, "ARRIVAL_ARC");
    assert.equal(rejected.value.issues[0].path, "plan.arrivalGroups[0].entryBearing");
    assert.equal((await call("a", "validate", { phase: "deployment", plan: a })).value.valid, true);
    const playerFile = path.join(dir, "own-a.json"), controller = path.join(dir, "controller-a");
    await fs.writeFile(playerFile, JSON.stringify({ url, matchId: made.matchId, side: "a", token: made.players.a.token }), { mode: 0o600 });
    await initialize({ dir: controller, playerFile, model: "test" });
    let submittedPlan;
    const runtime = playerRuntime(controller, { request: fetch, provider: { async run({ tools }) {
      await strategy(tools);
      const situation = await tools.situation.call({}), snapshotId = situation.snapshotId;
      const draft = await tools.assemble.call({ snapshotId, action: "fit",
        plan: { layer: a.layer, arrivalGroups: a.arrivalGroups, ships: a.ships.map(({ systems, ...ship }) => ship) } });
      const read = await tools.read_draft.call({ draftId: draft.draftId, facet: "input" });
      assert.deepEqual(read.input.plan.arrivalGroups, a.arrivalGroups);
      assert.deepEqual(read.input.plan.ships.map(({ systems, ...ship }) => ship), a.ships.map(({ systems, ...ship }) => ship));
      await tools.validate_draft.call({ draftId: draft.draftId, snapshotId });
      await fleetFit(tools, draft);
      await tools.seal_draft.call({ draftId: draft.draftId, snapshotId });
      submittedPlan = read.input.plan;
      return {};
    } } });
    try { const result = await runtime.step(); assert.equal(result.phase, "waiting", JSON.stringify(result.lastError)); assert.ok(submittedPlan); }
    finally { await runtime.close(); }
    assert.deepEqual((await call("b")).value.plan, initial.plan);
    assert.equal((await call("b")).value.own.length, 0);
    const beforeB = (await call("a")).value;
    assert.deepEqual(beforeB.plan, submittedPlan); assert.equal(beforeB.submitted, true);
    await new Promise(resolve => server.close(resolve)); url = await start();
    assert.deepEqual((await call("a")).value.plan, submittedPlan);
    assert.equal((await call("b", "deploy", { plan: b })).status, 200);
    const accepted = (await call("a")).value;
    assert.equal(accepted.phase, "planning"); assert.equal(accepted.own.length, 2);
    assert.equal(accepted.rules.version, S.RULES.version); assert.deepEqual(accepted.plan, submittedPlan);
    assert.deepEqual((await call("b")).value.deploymentZones, accepted.deploymentZones);
    await new Promise(resolve => server.close(resolve)); url = await start();
    assert.deepEqual((await call("a")).value, accepted);
  } finally { if (server?.listening) await new Promise(resolve => server.close(resolve)); }
});
test("provided immutable pre-v11 archive retains exact source-pinned state", { skip: !process.env.ARRIVAL_LEGACY_ARCHIVE }, async () => {
  const file = path.resolve(process.env.ARRIVAL_LEGACY_ARCHIVE), before = await fs.readFile(file);
  const result = await replayMatch(file);
  assert.equal(result.exact, true);
  assert.deepEqual(await fs.readFile(file), before);
});
