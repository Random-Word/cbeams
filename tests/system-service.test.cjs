"use strict";
const test = require("node:test"), assert = require("node:assert/strict"), fs = require("node:fs/promises");
const os = require("node:os"), path = require("node:path");
const { createGameServer } = require("../game-server.cjs");
const { continueUnchanged } = require("./helpers/ship-orders.cjs");
test("ballistic plotting is a bounded authenticated planning read, never an order or opponent projection", async () => {
  const dir = await fs.mkdtemp(path.join(__dirname, ".ballistic-read-"));
  const server = createGameServer({ logDir: dir });
  try {
    await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
    const url = `http://127.0.0.1:${server.address().port}`, html = await (await fetch(url)).text();
    const build = JSON.parse(html.match(/window.CBEAMS_BUILD=(\{.*?\});/)[1]);
    const made = await (await fetch(url + "/api/system/matches", { method: "POST",
      headers: { "Content-Type": "application/json", "X-Cbeams-Token": build.token },
      body: JSON.stringify({ scenario: "skirmish-v2", budget: 75, controllers: { a: "external", b: "external" } }) })).json();
    const call = async (side, action = "", body) => {
      const response = await fetch(`${url}/api/system/matches/${made.matchId}${action ? "/" + action : ""}`, {
        method: body ? "POST" : "GET", headers: { "Content-Type": "application/json",
          Authorization: `Bearer ${made.players[side].token}` },
        ...(body ? { body: JSON.stringify(body) } : {}),
      });
      return { status: response.status, value: await response.json() };
    };
    for (const side of ["a", "b"]) assert.equal((await call(side, "deploy", { plan: (await call(side)).value.plan })).status, 200);
    const before = (await call("a")).value, own = before.own.find(s => s.layer === 0 && s.inventory.some(m => m.type === "drive"));
    assert.ok(own);
    const request = { shipId: own.id, bodyId: "planet-4-moon-1", coastSeconds: 60, burnSeconds: 15 };
    const plotted = await call("a", "ballistic", { turn: before.turn, request });
    assert.equal(plotted.status, 200);
    assert.equal(plotted.value.shipId, own.id);
    assert.equal(plotted.value.arriveAt, before.time + 75);
    assert.ok(Buffer.byteLength(JSON.stringify(plotted.value)) < 4096);
    const after = (await call("a")).value;
    assert.deepEqual(after.own, before.own); assert.equal(after.submitted, false);
    const enemy = (await call("b")).value.own[0];
    const rejected = await call("a", "ballistic", { turn: before.turn, request: { ...request, shipId: enemy.id } });
    assert.equal(rejected.status, 400);
    assert.equal(rejected.value.issues[0].code, "BALLISTIC_AIM_CONTEXT");
    assert.doesNotMatch(JSON.stringify(rejected.value), /"x"|"y"|"vx"|"vy"/);
  } finally {
    server.closeAllConnections(); await new Promise(resolve => server.close(resolve));
    await fs.rm(dir, { recursive: true, force: true });
  }
});
test("deployment CLI submits raw and wrapped plans exactly, including explicitly zero arrival speed", async () => {
  const dir = await fs.mkdtemp(path.join(__dirname, ".deploy-shape-"));
  const originalFetch = global.fetch, originalLog = console.log;
  try {
    const credential = path.join(dir, "player.json"), input = path.join(dir, "plan.json");
    await fs.writeFile(credential, JSON.stringify({ token: "synthetic-test-token", side: "a",
      matchId: "00000000-0000-0000-0000-000000000000", url: "http://127.0.0.1:8787" }));
    console.log = () => {};
    for (const speed of [0, 400]) for (const wrapped of [false, true]) {
      const plan = { speed, ships: [{ id: "a-1" }] };
      await fs.writeFile(input, JSON.stringify(wrapped ? { plan } : plan));
      let submitted;
      global.fetch = async (_url, options) => {
        submitted = JSON.parse(options.body);
        return new Response(JSON.stringify({ plan: submitted.plan }));
      };
      await require("../system-ai.cjs").cli(["deploy", "--player", credential, "--input", input]);
      assert.deepEqual(submitted, { plan });
    }
  } finally {
    global.fetch = originalFetch; console.log = originalLog;
    await fs.rm(dir, { recursive: true, force: true });
  }
});
test("internal preview TypeErrors are scoped server failures, never invalid commands or leaked exception prose", async () => {
  const dir = await fs.mkdtemp(path.join(__dirname, ".preview-error-"));
  const server = createGameServer({ logDir: dir, liveReplay: false });
  let game, original, originalValidate;
  try {
    await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
    const url = `http://127.0.0.1:${server.address().port}`;
    const html = await (await fetch(url)).text(), build = JSON.parse(html.match(/window.CBEAMS_BUILD=(\{.*?\});/)[1]);
    const made = await (await fetch(url + "/api/system/matches", { method: "POST",
      headers: { "Content-Type": "application/json", "X-Cbeams-Token": build.token },
      body: JSON.stringify({ budget: 75, controllers: { a: "external", b: "external" } }) })).json();
    const call = async (side, action = "", body) => {
      const response = await fetch(`${url}/api/system/matches/${made.matchId}${action ? "/" + action : ""}`, {
        method: body ? "POST" : "GET", headers: { "Content-Type": "application/json", Authorization: `Bearer ${made.players[side].token}` },
        ...(body ? { body: JSON.stringify(body) } : {}),
      });
      return { status: response.status, value: await response.json() };
    };
    for (const side of ["a", "b"]) assert.equal((await call(side, "deploy", { plan: (await call(side)).value.plan })).status, 200);
    const own = (await call("a")).value;
    const command = continueUnchanged(own, { duration: 60, groups: [{ shipIds: [own.own[0].id], flight: { mode: "coast" } }] });
    assert.equal((await call("a", "validate", { phase: "orders", turn: own.turn, command })).status, 200);
    game = require("../system-model.js"); original = game.previewAsync;
    originalValidate = game.validateSubmissionAsync;
    game.validateSubmissionAsync = () => { throw new TypeError("Cannot read properties of undefined (reading 'push')"); };
    const validation = await call("a", "validate", { phase: "orders", turn: own.turn, command });
    assert.equal(validation.status, 500);
    assert.equal(validation.value.code, "VALIDATION_INTERNAL_ERROR");
    assert.equal(validation.value.issues[0].shipId, own.own[0].id);
    assert.equal(validation.value.issues[0].path, "groups[0].flight");
    assert.equal(validation.value.issues[0].scope, "requested-input; exact-failing-field-unknown");
    assert.match(validation.value.recovery, /unchanged and unsealed/);
    assert.doesNotMatch(JSON.stringify(validation.value), /TypeError|reading|push/);
    assert.equal((await call("a")).value.submitted, false);
    const crowded = await call("a", "validate", { phase: "orders", turn: own.turn, command: {
      groups: own.own.map(ship => ({ shipIds: [ship.id], flight: { mode: "coast" } })), continue: ["retained-a-11"],
    } });
    assert.ok(crowded.value.issues.length <= 4);
    assert.ok(crowded.value.omittedSubjects > 0);
    assert.ok(Buffer.byteLength(JSON.stringify(crowded.value)) < 4096);
    game.validateSubmissionAsync = originalValidate;
    assert.equal((await call("a", "validate", { phase: "orders", turn: own.turn, command })).status, 200);
    game.previewAsync = () => { throw new TypeError("Cannot read properties of null (reading 'findIndex')"); };
    const failed = await call("a", "preview", { turn: own.turn, command, horizon: 180 });
    assert.equal(failed.status, 500);
    assert.equal(failed.value.code, "PREVIEW_UNAVAILABLE");
    assert.equal(failed.value.issues[0].shipId, own.own[0].id);
    assert.equal(failed.value.issues[0].field, "flight");
    assert.equal(failed.value.issues[0].legIndex, null, "an unknown failing leg is never invented");
    assert.match(failed.value.issues[0].recovery, /Keep the validated draft/);
    assert.doesNotMatch(JSON.stringify(failed.value), /findIndex|TypeError|Cannot read/);
    assert.equal((await call("a")).value.submitted, false);
    game.previewAsync = (world, side, input, options) => input.groups?.[0]?.flight?.mode === "coast" ?
      Promise.reject(new TypeError("injected comparison failure")) : original(world, side, input, options);
    const compared = await call("a", "preview", { turn: own.turn, horizon: 180, alternatives: [
      { name: "unavailable", command }, { name: "standing", command: { groups: [] } },
    ] });
    assert.equal(compared.status, 200);
    assert.equal(compared.value.alternatives[0].error.code, "PREVIEW_UNAVAILABLE");
    assert.equal(compared.value.alternatives[0].error.issues[0].shipId, own.own[0].id);
    assert.ok(compared.value.alternatives[1].forecast.paths.length);
    game.previewAsync = async (world, side, input, options) => {
      const inventory = world.ships.find(s => s.id === own.own[0].id).inventory;
      Object.defineProperty(inventory, "find", { configurable: true, value() { throw new TypeError("injected hardware schema fault"); } });
      try { return await original(world, side, input, options); }
      finally { delete inventory.find; }
    };
    const hardware = own.own[0].inventory.find(m => ["shield", "laser", "capture"].includes(m.type));
    assert.ok(hardware);
    const schemaFailure = await call("a", "preview", { turn: own.turn, horizon: 180, command: {
      groups: [{ shipIds: [own.own[0].id], moduleMissions: { [hardware.id]: {} } }],
    } });
    assert.equal(schemaFailure.status, 500, "an internal hardware-schema TypeError must not turn into COMMAND_SHAPE");
    assert.equal(schemaFailure.value.code, "PREVIEW_UNAVAILABLE");
    assert.equal(schemaFailure.value.issues[0].moduleId, hardware.id);
    assert.equal(schemaFailure.value.issues[0].field, "moduleMissions");
    assert.doesNotMatch(JSON.stringify(schemaFailure.value), /hardware schema fault|TypeError/);
    game.previewAsync = original;
    assert.equal((await call("a", "preview", { turn: own.turn, command, horizon: 180 })).status, 200);
    const invalid = await call("a", "preview", { turn: own.turn, command, horizon: 0 });
    assert.equal(invalid.status, 400);
    assert.equal(invalid.value.code, "INVALID_COMMAND", "actual schema failures remain invalid commands");
  } finally {
    if (game && original) game.previewAsync = original;
    if (game && originalValidate) game.validateSubmissionAsync = originalValidate;
    await server.shutdown(); await fs.rm(dir, { recursive: true, force: true });
  }
});
test("private system API seals decisions, archives compact inputs and resumes exact state", async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "cbeams-system-test-"));
  let server, url;
  async function start() {
    server = createGameServer({ logDir: dir });
    await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
    url = `http://127.0.0.1:${server.address().port}`;
  }
  try {
    await start();
    const html = await (await fetch(url + "/system.html")).text();
    const build = JSON.parse(html.match(/window.CBEAMS_BUILD=(\{.*?\});/)[1]);
    assert.match(html, /\/build\/[a-f0-9]+\/system.js/);
    const make = options => fetch(url + "/api/system/matches", { method: "POST",
      headers: { "Content-Type": "application/json", "X-Cbeams-Token": build.token }, body: JSON.stringify(options) });
    assert.equal((await make({ seed: -1 })).status, 400);
    const made = await (await make({ seed: 1573, budget: 75, relicCount: 1, victoryTarget: 1, controllers: { a: "external", b: "external" } })).json();
    async function call(side, action = "", body) {
      if (body?.command && ["orders", "validate"].includes(action))
        body = { ...body, command: continueUnchanged((await call(side)).value, body.command) };
      const deadline = Date.now() + 10000;
      for (;;) {
        const res = await fetch(`${url}/api/system/matches/${made.matchId}${action ? "/" + action : ""}`, {
          method: body ? "POST" : "GET", headers: { "Content-Type": "application/json", Authorization: `Bearer ${made.players[side].token}` },
          ...(body ? { body: JSON.stringify(body) } : {}),
        });
        const value = await res.json();
        if (!body && res.status === 503 && value.code === "MATCH_LOADING" && Date.now() < deadline) {
          await new Promise(resolve => setTimeout(resolve, 50)); continue;
        }
        return { status: res.status, value };
      }
    }
    const a = (await call("a")).value, b = (await call("b")).value;
    const discovery = await (await fetch(url + "/api/system")).json();
    assert.equal(discovery.protocolVersion, 16); assert.equal(discovery.rules.budget, 125);
    assert.match(discovery.contracts.officerContext, /ModelContext applies only to stateless fixed-limit providers/);
    assert.match(discovery.contracts.officerContext, /no admission turn/);
    assert.match(discovery.contracts.officerContext, /warm sessions/);
    assert.match(discovery.contracts.officerContext, /footer and protocol framing are additional/);
    assert.match(discovery.contracts.agentViews, /previous distinct published snapshot/);
    assert.match(discovery.contracts.agentViews, /publication pointer/);
    assert.match(discovery.contracts.agentViews, /never fabricated unchanged/);
    assert.doesNotMatch(discovery.contracts.officerContext, /require fresh native|private tools disabled|tighten admission/);
    assert.deepEqual(discovery.systemEnums.shieldStrategy, ["steady", "cycle", "sync-open", "sync-closed"]);
    assert.deepEqual(discovery.systemEnums.shieldMode, ["fixed", "track"]);
    assert.deepEqual(discovery.systemEnums.shieldSyncSystem, ["laser", "sensor", "deceiver"]);
    assert.deepEqual(discovery.systemEnums.deceptionEffect, ["none", "conceal", "displace", "jam"]);
    assert.equal(discovery.systemEnums.navigationMode, undefined);
    assert.match(discovery.contracts.shieldTiming, /lowers only for each actual emitted pulse; withheld fire keeps it raised/);
    for (const strategy of [...discovery.systemEnums.shieldStrategy, "interleave"]) {
      const plan = structuredClone(a.plan);
      Object.assign(plan.ships[0].systems.shield, { strategy, syncSystem: "laser",
        schedule: { period: 4, duty: 0.5, phase: 0 } });
      const checked = await call("a", "validate", { phase: "deployment", plan });
      assert.equal(checked.status, strategy === "interleave" ? 400 : 200);
      if (strategy === "interleave") {
        assert.equal(checked.value.code, "INVALID_COMMAND");
        assert.ok(checked.value.issues.some(issue => issue.code === "SYSTEMS_SETTINGS" &&
          issue.path === "plan.ships[0].systems.shield.strategy" && issue.actual === "interleave" &&
          JSON.stringify(issue.alternatives) === JSON.stringify(discovery.systemEnums.shieldStrategy) &&
          /steady, cycle, sync-open, sync-closed/.test(issue.message)));
      }
    }
    const sparse = structuredClone(a.plan), armed = sparse.ships.find(ship => ship.modules.laser);
    armed.systems.laser = { enabled: true, mode: "auto" };
    armed.systems.navigation = { mode: "coast" };
    const defaults = await call("a", "validate", { phase: "deployment", plan: sparse });
    assert.equal(defaults.status, 200);
    const laserDefaults = defaults.value.defaults.find(row => row.shipId === armed.id && row.path.endsWith(".laser"));
    assert.equal(laserDefaults.values.heading, 0);
    assert.equal(laserDefaults.values.width, 2 * Math.PI);
    assert.equal(defaults.value.defaults.find(row => row.shipId === armed.id && row.path.endsWith(".navigation")).values.duration, 10);
    assert.deepEqual((await call("a")).value, a, "timing discovery and validation do not alter deployment");
    assert.match(discovery.contracts.deception, /hull spectral bands/);
    assert.doesNotMatch(JSON.stringify(discovery), /fake-extract|relic-projection|projectionBody|effect['"]?:['"]relic/);
    const intelligence = discovery.contracts.intelligence;
    assert.match(intelligence, /relic\.anchored:\{bearings,fix,lastReceivedAt,age,stale,identification,candidates\}/);
    assert.match(intelligence, /relic\.mobile:\{bearings,fix,lastReceivedAt,age,stale,identification\}/);
    assert.match(intelligence, /last 64 mixed delivered rays/);
    assert.match(intelligence, /lastReceivedAt and age are null without evidence; stale is false without evidence/);
    assert.match(intelligence, /Fix age is measured from its retained epoch, not the channel's latest ray/);
    assert.match(intelligence, /stale means age > 180 s/);
    assert.match(intelligence, /projectedPositionSigma = positionSigma \+ age \* velocitySigma/);
    assert.match(intelligence, /not a bound on unknown manoeuvres/);
    assert.match(intelligence, /relic\.candidates aliases anchored\.candidates/);
    assert.match(intelligence, /select mobile once any mobile evidence is known, even if mobile\.fix is null or stale/);
    assert.match(intelligence, /Anchored evidence never clears the retained mobile fix/);
    assert.match(intelligence, /relic\.settlement is null or \{bodyId,confirmedAt,mobileEpoch,basis\}/);
    assert.match(intelligence, /conservative inference, not authenticated cargo or pickup/);
    assert.match(intelligence, /using only rays after the last mobile evidence, at least surveyDwell/);
    assert.match(intelligence, /crossing the surveyed body's surface from outside within 1800 s/);
    assert.match(intelligence, /projected sigma no larger than the body's radius/);
    assert.match(intelligence, /mobile ray newer than confirmedAt clears settlement/);
    assert.match(intelligence, /stale mobile remains mobile without settlement/);
    assert.match(intelligence, /relic\.location prefers exact own-carrier navigation/);
    const missingSystems = structuredClone(a.plan); delete missingSystems.ships[0].systems;
    const invalidGroups = structuredClone(a.plan); invalidGroups.ships[0].systems.deceiver.groups = [null];
    for (const [plan, path] of [[missingSystems, "plan.ships[0].systems.sensor"], [invalidGroups, "plan.ships[0].systems.deceiver.groups[0]"]]) {
      for (const action of ["deploy", "validate"]) {
        const bad = await call("a", action, { phase: "deployment", plan });
        assert.equal(bad.status, 400); assert.equal(bad.value.code, "INVALID_COMMAND");
        assert.equal(bad.value.issues[0].path, path); assert.equal(bad.value.issues[0].shipId, "a-1");
        assert.ok(bad.value.issues[0].recovery); assert.doesNotMatch(bad.value.error, /Cannot read|undefined|not iterable/);
      }
    }
    assert.deepEqual((await call("a")).value, a, "rejected deployment cannot seal or mutate the match");
    for (const body of [{}, a.plan]) {
      const bad = await call("a", "deploy", body);
      assert.equal(bad.status, 400);
      assert.equal(bad.value.code, "INVALID_COMMAND");
      assert.equal(bad.value.issues[0].path, "plan");
      assert.deepEqual((await call("a")).value, a, "missing wrapper cannot silently seal a default fleet");
    }
    Object.assign(a.plan.ships[2].systems.deceiver, { effect: "conceal" });
    assert.equal((await call("a", "deploy", { plan: a.plan })).status, 200);
    assert.equal((await call("b")).value.own.length, 0);
    assert.equal((await call("b")).value.relic.fix, null);
    b.plan.speed = 100;
    const deployedB = await call("b", "deploy", { plan: b.plan });
    assert.equal(deployedB.status, 200);
    assert.equal(deployedB.value.plan.speed, 100);
    assert.ok(deployedB.value.own.every(s => Math.abs(Math.hypot(s.vx, s.vy) - 100) < 1e-9));
    const captureId = a.plan.ships.find(ship => ship.modules.capture).id;
    const removed = await call("a", "validate", { phase: "orders", turn: 0, command: { groups: [
      { shipIds: [captureId], flight: { mode: "fake-extract", bodyId: "planet-4-moon-1" } },
    ] } });
    assert.equal(removed.status, 400);
    assert.equal(removed.value.code, "INVALID_COMMAND");
    assert.equal(removed.value.issues[0].code, "FLIGHT_MODE");
    assert.equal(removed.value.issues[0].path, "groups[0].flight.mode");
    assert.ok(removed.value.issues[0].recovery);
    const invalid = await call("a", "validate", { phase: "orders", turn: 0, command: { groups: [
      { shipIds: ["b-1"], flight: { mode: "coast" } },
    ] } });
    assert.equal(invalid.status, 400); assert.equal(invalid.value.issues[0].code, "INVALID_OWN_SHIP");
    const body = { turn: 0, command: { duration: 900, groups: [
      { shipIds: ["a-1"], flight: { mode: "crash-translate", toLayer: 1 } },
    ] } };
    assert.equal((await call("a", "orders", body)).value.submitted, true);
    assert.equal((await call("b")).value.ownPending, null);
    const before = JSON.parse(await fs.readFile(made.logPath, "utf8"));
    assert.equal(before.history.length, 3);
    let advanced = (await call("b", "orders", { turn: 0, command: { duration: 900, groups: [] } })).value;
    for (const deadline = Date.now() + 30000; advanced.resolving && Date.now() < deadline;) {
      await new Promise(resolve => setTimeout(resolve, 10)); advanced = (await call("b")).value;
    }
    assert.ok(advanced.time > 0 && advanced.time <= 900);
    assert.equal(advanced.rollout.requestedDuration, 900);
    assert.equal(advanced.rollout.agreedDuration, 900);
    assert.equal(advanced.rollout.actualDuration, advanced.time);
    const remainingDrives = (await call("a")).value.own.find(s => s.id === "a-1").modules.drive;
    assert.ok(remainingDrives < a.plan.ships[0].modules.drive, "crash translation damages the initial hardware");
    assert.equal((await call("a", "orders", body)).value.turn, 1);
    assert.equal((await call("a", "orders", { ...body, command: { duration: 300, groups: [] } })).status, 409);
    const expected = (await call("a")).value;
    assert.equal(expected.own.find(s => s.id === "a-1").layer, 1);
    assert.equal(expected.own.find(s => s.id === "a-1").modules.drive, remainingDrives, "identical sealed retry did not damage twice");
    const logged = JSON.parse(await fs.readFile(made.logPath, "utf8"));
    console.log("SIZEDIAG", Buffer.byteLength(JSON.stringify({ ...logged, captainDecisions: [] }, null, 2)), Object.entries(logged).map(([k,v])=>k+":"+Buffer.byteLength(JSON.stringify(v, null, 2))).join(" "));
    // Deployment plans are necessary inputs whose size follows hull count; nothing else may grow with state.
    const hulls = logged.history.reduce((n, entry) => n + (entry.plan?.ships.length || 0), 0);
    assert.ok(Buffer.byteLength(JSON.stringify({ ...logged, captainDecisions: [] }, null, 2)) < 6000 + 2000 * hulls,
      "sealed input log remains compact apart from necessary captain decisions");
    assert.equal(logged.captainDecisions.length, 0, "Inert built-in continuations need no durable decision receipts.");
    assert.ok(expected.own.every(ship => ship.captain.lastDecision?.decision.kind === "continue"));
    await server.shutdown(); await start();
    assert.deepEqual((await call("a")).value, expected);
    assert.equal((await fetch(url + `/api/system/matches/${made.matchId}`)).status, 403);
    assert.equal((await fetch(url + `/match-logs/matches/${made.matchId}.json`)).status, 404);
  } finally {
    if (server) await server.shutdown();
    await fs.rm(dir, { recursive: true, force: true });
  }
});
test("registered heuristic policies use the same turns and can be stepped without an external player", async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "cbeams-policy-test-")), server = createGameServer({ logDir: dir });
  try {
    await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
    const url = `http://127.0.0.1:${server.address().port}`, html = await (await fetch(url)).text();
    const build = JSON.parse(html.match(/window.CBEAMS_BUILD=(\{.*?\});/)[1]);
    const made = await (await fetch(url + "/api/system/matches", { method: "POST",
      headers: { "Content-Type": "application/json", "X-Cbeams-Token": build.token },
      body: JSON.stringify({ controllers: { a: "heuristic", b: "heuristic" } }) })).json();
    const route = url + `/api/system/matches/${made.matchId}`, headers = { "Content-Type": "application/json", Authorization: `Bearer ${made.players.a.token}` };
    const o = await (await fetch(route, { headers })).json();
    assert.equal(o.phase, "planning");
    let next = await (await fetch(route + "/step", { method: "POST", headers, body: JSON.stringify({ turn: 0 }) })).json();
    for (const deadline = Date.now() + 30000; next.resolving && Date.now() < deadline;) {
      await new Promise(resolve => setTimeout(resolve, 10)); next = await (await fetch(route, { headers })).json();
    }
    assert.equal(next.turn, 1); assert.ok(next.time > 0 && next.time <= 900);
  } finally {
    await server.shutdown(); await fs.rm(dir, { recursive: true, force: true });
  }
});
test("failed simulation restores the accepted boundary, keeps sealed inputs and reruns only after an operator clears the pause", async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "cbeams-recovery-test-"));
  const server = createGameServer({ logDir: dir, liveReplay: false });
  let game, original;
  try {
    await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
    const url = `http://127.0.0.1:${server.address().port}`;
    const html = await (await fetch(url)).text(), build = JSON.parse(html.match(/window.CBEAMS_BUILD=(\{.*?\});/)[1]);
    const made = await (await fetch(url + "/api/system/matches", { method: "POST",
      headers: { "Content-Type": "application/json", "X-Cbeams-Token": build.token },
      body: JSON.stringify({ controllers: { a: "external", b: "external" } }) })).json();
    async function call(side, action = "", body) {
      if (body?.command && ["orders", "validate"].includes(action))
        body = { ...body, command: require("./helpers/ship-orders.cjs").continueUnchanged((await call(side)).value, body.command) };
      const response = await fetch(`${url}/api/system/matches/${made.matchId}${action ? "/" + action : ""}`, {
        method: body ? "POST" : "GET", headers: { "Content-Type": "application/json", Authorization: `Bearer ${made.players[side].token}` },
        ...(body ? { body: JSON.stringify(body) } : {}),
      });
      return { status: response.status, value: await response.json() };
    }
    for (const side of ["a", "b"]) await call(side, "deploy", { plan: (await call(side)).value.plan });
    const command = { turn: 0, command: { duration: 60, groups: [] } };
    await call("a", "orders", command);
    const before = (await call("b")).value;
    game = require("../system-model.js"); original = game.advance;
    let calls = 0;
    game.advance = async (...args) => {
      calls++; await original(...args);
      throw new TypeError("Cannot read properties of undefined (reading 'epoch')",
        { cause: Object.assign(new Error("private provider diagnostic"), { code: "CAPTAIN_REPLAY" }) });
    };
    const failed = await call("b", "orders", command);
    assert.equal(failed.status, 200, "the sealed input is durable before execution");
    let restored;
    for (const deadline = Date.now() + 30000; Date.now() < deadline;) {
      restored = (await call("b")).value;
      if (!restored.resolving) break;
      await new Promise(resolve => setTimeout(resolve, 10));
    }
    assert.equal(restored.transitionFailure.code, "TRANSITION_FAILED");
    assert.equal(restored.transitionFailure.operatorPaused, true);
    assert.match(restored.transitionFailure.recovery, /Do not resubmit sealed commands/);
    assert.equal(restored.time, before.time); assert.equal(restored.turn, before.turn);
    assert.deepEqual(restored.own, before.own, "partial physics is never published");
    const operatorFailure = await server.operatorFailureStatus(made.matchId);
    assert.equal(operatorFailure.error.name, "TypeError");
    assert.equal(operatorFailure.error.field, "epoch");
    assert.equal(operatorFailure.error.cause.code, "CAPTAIN_REPLAY");
    assert.ok(operatorFailure.error.stack.some(frame => frame.file === "tests/system-service.test.cjs"));
    assert.ok(!JSON.stringify(restored).includes("private provider diagnostic"));
    assert.ok(!JSON.stringify(restored).includes("operator-failures"));
    assert.ok(!Object.hasOwn(restored.transitionFailure, "stack"));
    assert.equal(calls, 1, "reading rollback state must not replay the failed engine or earlier turns");
    for (const side of ["a", "b"])
      assert.equal((await call(side, "receipt", { action: "orders", turn: 0 })).value.accepted, true);
    assert.equal((await call("b", "orders", command)).value.code, "OPERATOR_PAUSED", "no new input is admitted while paused");
    game.advance = original;
    await server.clearOperatorPause(made.matchId, { code: "TRANSITION_FAILED", turn: 0 });
    let retried;
    for (const deadline = Date.now() + 30000; Date.now() < deadline;) {
      retried = (await call("b")).value;
      if (!retried.resolving) break;
      await new Promise(resolve => setTimeout(resolve, 10));
    }
    assert.equal(retried.turn, 1); assert.equal(retried.transitionFailure, null);
  } finally {
    if (game && original) game.advance = original;
    await server.shutdown(); await fs.rm(dir, { recursive: true, force: true });
  }
});

test("fixed execution acknowledges durable inputs, hides partial state, survives restart, and pauses failed windows", async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "cbeams-fixed-resolution-"));
  let server, url, game, original, release;
  const start = async () => {
    server = createGameServer({ logDir: dir, liveReplay: false });
    await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
    url = `http://127.0.0.1:${server.address().port}`;
  };
  try {
    await start();
    const html = await (await fetch(url + "/system.html")).text();
    const build = JSON.parse(html.match(/window.CBEAMS_BUILD=(\{.*?\});/)[1]);
    const made = await (await fetch(url + "/api/system/matches", { method: "POST",
      headers: { "Content-Type": "application/json", "X-Cbeams-Token": build.token },
      body: JSON.stringify({ budget: 75, decisionCadence: "fixed-planning", controllers: { a: "external", b: "external" } }) })).json();
    const call = async (side, action = "", body) => {
      if (body?.command && ["orders", "validate"].includes(action))
        body = { ...body, command: require("./helpers/ship-orders.cjs").continueUnchanged((await call(side)).value, body.command) };
      for (let attempt = 0; ; attempt++) {
        const response = await fetch(`${url}/api/system/matches/${made.matchId}${action ? "/" + action : ""}`, {
          method: body ? "POST" : "GET", headers: { "Content-Type": "application/json",
            Authorization: `Bearer ${made.players[side].token}` },
          ...(body ? { body: JSON.stringify(body) } : {}),
        });
        const value = await response.json();
        if (!body && response.status === 503 && value.code === "MATCH_LOADING" && attempt < 100) {
          await new Promise(resolve => setTimeout(resolve, 5)); continue;
        }
        return { status: response.status, value };
      }
    };
    const settled = async () => {
      const deadline = Date.now() + 10000;
      while (Date.now() < deadline) {
        const value = (await call("b")).value;
        if (!value.resolving) return value;
        await new Promise(resolve => setTimeout(resolve, 5));
      }
      assert.fail("resolution did not settle");
    };
    for (const side of ["a", "b"]) {
      const plan = (await call(side)).value.plan;
      plan.ships = plan.ships.slice(0, 1); plan.ships[0].modules = { drive: 3, capture: 24 }; plan.speed = 0;
      assert.equal((await call(side, "deploy", { plan })).status, 200);
    }
    game = require("../system-model.js"); original = game.advance;
    const gate = new Promise(resolve => { release = resolve; });
    game.advance = async (world, seconds) => {
      const time = world.time; world.time = 123;
      await gate; world.time = time;
      return original(world, seconds);
    };
    const command = { turn: 0, command: { duration: 600, groups: [] } };
    await call("a", "orders", command);
    const accepted = (await call("b", "orders", command)).value;
    assert.equal(accepted.resolving, true); assert.equal(accepted.time, 0);
    assert.equal(accepted.submitted, true); assert.deepEqual(accepted.readiness, { a: false, b: true });
    const pendingDisk = await fs.readFile(made.logPath, "utf8");
    assert.equal(JSON.parse(pendingDisk).resolutionPending, true);
    assert.equal((await call("a")).value.time, 0, "partial simulation must never become evidence");
    assert.equal((await call("b", "orders", command)).value.resolving, true, "identical seal is idempotent");
    assert.equal((await call("a", "validate", { ...command, phase: "orders" })).value.code, "TURN_RESOLVING");
    release();
    const completed = await settled();
    assert.equal(completed.turn, 1); assert.equal(completed.time, 600);
    game.advance = original;
    await server.shutdown();
    // Restore the durable disk image from before completion, as after a crash.
    await fs.writeFile(made.logPath, pendingDisk);
    const restartGate = new Promise(resolve => { release = resolve; });
    game.advance = async (world, seconds) => { await restartGate; return original(world, seconds); };
    await start();
    assert.equal((await call("a")).value.resolving, true);
    release();
    assert.deepEqual(await settled(), completed);
    game.advance = async (world, seconds) => { await original(world, seconds); throw new Error("Injected asynchronous failure"); };
    const next = { ...command, turn: 1 };
    await call("a", "orders", next); await call("b", "orders", next);
    const failed = await settled();
    assert.equal(failed.turn, 1); assert.equal(failed.time, 600);
    assert.equal(failed.transitionFailure.code, "TRANSITION_FAILED");
    assert.equal(failed.transitionFailure.operatorPaused, true);
    assert.deepEqual(failed.readiness, { a: false, b: true }, "own seal survives without exposing the other side's seal");
    assert.equal((await call("a")).value.submitted, true);
    game.advance = original;
    await server.clearOperatorPause(made.matchId, { code: "TRANSITION_FAILED", turn: 1 });
    assert.equal((await settled()).turn, 2);
  } finally {
    release?.();
    if (game && original) game.advance = original;
    if (server) await server.shutdown();
    await fs.rm(dir, { recursive: true, force: true });
  }
});

test("runaway contact capacity pauses the match for an operator instead of looping restore and retry", async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "cbeams-capacity-pause-"));
  const alarms = [];
  let server, url, game, original;
  const start = async () => {
    server = createGameServer({ logDir: dir, liveReplay: false, onOperatorAlarm: alarm => alarms.push(alarm) });
    await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
    url = `http://127.0.0.1:${server.address().port}`;
  };
  try {
    await start();
    const html = await (await fetch(url + "/system.html")).text();
    const build = JSON.parse(html.match(/window.CBEAMS_BUILD=(\{.*?\});/)[1]);
    const made = await (await fetch(url + "/api/system/matches", { method: "POST",
      headers: { "Content-Type": "application/json", "X-Cbeams-Token": build.token },
      body: JSON.stringify({ budget: 75, decisionCadence: "fixed-planning", controllers: { a: "external", b: "external" } }) })).json();
    const call = async (side, action = "", body) => {
      if (body?.command && ["orders", "validate"].includes(action))
        body = { ...body, command: continueUnchanged((await call(side)).value, body.command) };
      for (let attempt = 0; ; attempt++) {
        const response = await fetch(`${url}/api/system/matches/${made.matchId}${action ? "/" + action : ""}`, {
          method: body ? "POST" : "GET", headers: { "Content-Type": "application/json",
            Authorization: `Bearer ${made.players[side].token}` },
          ...(body ? { body: JSON.stringify(body) } : {}),
        });
        const value = await response.json();
        if (!body && response.status === 503 && value.code === "MATCH_LOADING" && attempt < 100) {
          await new Promise(resolve => setTimeout(resolve, 5)); continue;
        }
        return { status: response.status, value };
      }
    };
    const settled = async () => {
      const deadline = Date.now() + 10000;
      while (Date.now() < deadline) {
        const value = (await call("b")).value;
        if (!value.resolving) return value;
        await new Promise(resolve => setTimeout(resolve, 5));
      }
      assert.fail("resolution did not settle");
    };
    for (const side of ["a", "b"]) {
      const plan = (await call(side)).value.plan;
      plan.ships = plan.ships.slice(0, 1); plan.ships[0].modules = { drive: 3, capture: 24 }; plan.speed = 0;
      assert.equal((await call(side, "deploy", { plan })).status, 200);
    }
    game = require("../system-model.js"); original = game.advance;
    let calls = 0;
    game.advance = async (world, seconds) => {
      calls++; await original(world, seconds);
      throw Object.assign(new Error("Contact runaway limit exceeded at 3s: 256 live / 256 retained (hard limit 256)."), {
        code: "CONTACT_CAPACITY", operatorContext: { receiverId: "a-1", live: 256, softLimit: 128, hardLimit: 256 } });
    };
    const command = { turn: 0, command: { duration: 600, groups: [] } };
    await call("a", "orders", command); await call("b", "orders", command);
    const paused = await settled();
    assert.equal(calls, 1);
    assert.equal(paused.turn, 0); assert.equal(paused.time, 0);
    assert.deepEqual([paused.transitionFailure.code, paused.transitionFailure.operatorPaused, paused.transitionFailure.turn],
      ["CONTACT_CAPACITY", true, 0]);
    // Match a leaked JSON value of 256, not digits inside build/source hashes.
    assert.doesNotMatch(JSON.stringify(paused), /a-1"|:256[,}\]]|softLimit|hardLimit|receiverId/);
    const hard = alarms.find(a => a.state === "hard-limit");
    assert.deepEqual([hard.type, hard.matchId, hard.receiverId, hard.live, hard.hardLimit],
      ["contact-capacity", made.matchId, "a-1", 256, 256]);
    // Resubmission cannot restore-and-rethrow: the pause rejects every mutation.
    const resubmitted = await call("b", "orders", command);
    assert.deepEqual([resubmitted.status, resubmitted.value.code, resubmitted.value.cause], [409, "OPERATOR_PAUSED", "CONTACT_CAPACITY"]);
    assert.equal(calls, 1);
    assert.equal((await call("a", "validate", { ...command, phase: "orders" })).status, 200, "reads and forecasts remain available");
    game.advance = original;
    await server.shutdown();
    await start();
    assert.equal((await call("a")).value.transitionFailure.code, "CONTACT_CAPACITY", "the pause is durable");
    assert.equal((await call("b", "orders", command)).value.code, "OPERATOR_PAUSED");
    await assert.rejects(server.clearOperatorPause(made.matchId, { code: "CONTACT_CAPACITY", turn: 1 }), { code: "OPERATOR_PAUSE_MISMATCH" });
    assert.equal((await server.clearOperatorPause(made.matchId, { code: "CONTACT_CAPACITY", turn: 0 })).cleared.turn, 0);
    assert.equal((await call("a")).value.transitionFailure, null);
    await call("b", "orders", command);
    assert.equal((await settled()).turn, 1);
  } finally {
    if (game && original) game.advance = original;
    if (server) await server.shutdown();
    await fs.rm(dir, { recursive: true, force: true });
  }
});

test("standard-cadence runaway contact capacity is durably operator-paused", async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "cbeams-capacity-immediate-"));
  const server = createGameServer({ logDir: dir, liveReplay: false, onOperatorAlarm: () => {} });
  let game, original;
  try {
    await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
    const url = `http://127.0.0.1:${server.address().port}`;
    const html = await (await fetch(url)).text(), build = JSON.parse(html.match(/window.CBEAMS_BUILD=(\{.*?\});/)[1]);
    const made = await (await fetch(url + "/api/system/matches", { method: "POST",
      headers: { "Content-Type": "application/json", "X-Cbeams-Token": build.token },
      body: JSON.stringify({ controllers: { a: "external", b: "external" } }) })).json();
    async function call(side, action = "", body) {
      if (body?.command && ["orders", "validate"].includes(action))
        body = { ...body, command: continueUnchanged((await call(side)).value, body.command) };
      const response = await fetch(`${url}/api/system/matches/${made.matchId}${action ? "/" + action : ""}`, {
        method: body ? "POST" : "GET", headers: { "Content-Type": "application/json", Authorization: `Bearer ${made.players[side].token}` },
        ...(body ? { body: JSON.stringify(body) } : {}),
      });
      return { status: response.status, value: await response.json() };
    }
    for (const side of ["a", "b"]) await call(side, "deploy", { plan: (await call(side)).value.plan });
    const command = { turn: 0, command: { duration: 60, groups: [] } };
    await call("a", "orders", command);
    game = require("../system-model.js"); original = game.advance;
    game.advance = async (...args) => { await original(...args);
      throw Object.assign(new Error("Contact runaway limit exceeded."), { code: "CONTACT_CAPACITY", operatorContext: { live: 256 } }); };
    assert.equal((await call("b", "orders", command)).status, 200, "the sealed input is durable before execution");
    let failed;
    for (const deadline = Date.now() + 30000; Date.now() < deadline;) {
      failed = (await call("b")).value;
      if (!failed.resolving) break;
      await new Promise(resolve => setTimeout(resolve, 10));
    }
    assert.deepEqual([failed.transitionFailure.code, failed.transitionFailure.operatorPaused], ["CONTACT_CAPACITY", true]);
    game.advance = original;
    assert.equal((await call("b", "orders", command)).value.code, "OPERATOR_PAUSED");
    assert.equal(JSON.parse(await fs.readFile(made.logPath, "utf8")).operatorPause.code, "CONTACT_CAPACITY");
  } finally {
    if (game && original) game.advance = original;
    await server.shutdown(); await fs.rm(dir, { recursive: true, force: true });
  }
});
