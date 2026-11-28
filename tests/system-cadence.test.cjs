"use strict";
const { launch } = require("./helpers/browser.cjs");
const restoreBoundary = require("./helpers/native-boundary.cjs");
const test = require("node:test"), assert = require("node:assert/strict");
const fs = require("node:fs/promises"), path = require("node:path"), crypto = require("node:crypto");
const S = require("../system-model.js"), B = require("../system-battle.js"), P = require("../system-policy.js");
const { replayRecord, hash, protocol } = require("../system-service.cjs");
const { replayMatch } = require("../replay-match.cjs");
const { createGameServer } = require("../game-server.cjs");
const { brief } = require("../system-ai.cjs");
const { withBudgetReserve } = require("./helpers/full-budget-reserve.cjs");
let chromium;
try { ({ chromium } = require(process.env.PLAYWRIGHT || "playwright")); }
catch (error) { if (error.code !== "MODULE_NOT_FOUND") throw error; }

async function tactical({ decisionCadence = "extended-tactical", worker = false, weapons = false, time = 0 } = {}) {
  const w = S.create(1573, 12, { decisionCadence });
  for (const side of ["a", "b"]) {
    const plan = S.initialPlan(side, w.entryBearings[side], w.arrival);
    plan.ships = plan.ships.slice(0, worker && side === "a" ? 2 : 1);
    plan.speed = 0;
    for (const ship of plan.ships) {
      ship.modules = { drive: 2, laser: 1, shield: 1, capture: 2 };
      if (weapons) ship.modules.sensor = 1;
      ship.systems.laser.enabled = weapons;
      ship.systems.shield.enabled = false;
      if (weapons) {
        Object.assign(ship.systems.sensor, { mode: "fixed", width: 2 * Math.PI, active: true });
        ship.systems.laser.schedule = { period: 120, duty: .025, phase: 20 };
      }
    }
    S.deploy(w, side, plan);
  }
  w.time = time;
  for (const ship of w.ships) {
    Object.assign(ship, { x: ship.side === "a" ? 0 : 500, y: 0, vx: 1, vy: 0 });
    if (weapons && ship.side === "b") Object.assign(ship, { x: 300, y: 50, vx: -1 });
    ship.inventory[0].hp = 10;
    ship.shieldBank = 5;
  }
  let bodyId;
  if (worker) {
    const ship = w.ships[0];
    bodyId = w.relics[0].bodyId;
    const body = w.bodies.find(b => b.id === bodyId), pose = S.bodyPose(w.bodies, bodyId, w.time);
    Object.assign(ship, { layer: 0, x: pose.x + body.radius + 80, y: pose.y, vx: pose.vx,
      vy: pose.vy + Math.sqrt(body.mu / (body.radius + 80)) });
    (w.intel.a.bodyEvidence ||= {})[bodyId] = { bodyId, status: "surveyed", epoch: w.time };
    const picture = require("../fleet-intelligence.js").ensure(ship);
    ((picture.survey ||= {}).bodyEvidence ||= {})[bodyId] = w.intel.a.bodyEvidence[bodyId];
    S.applyCommands(w, "a", { groups: [{ shipIds: [ship.id], flight: { mode: "orbit", bodyId, altitude: 80 }, moduleMissions: Object.fromEntries(
      ship.inventory.filter(m => m.type === "capture").map(m => [m.id, { mode: "capture", bodyId }])) }] }, { assess: false });
    w.sites[bodyId] = { excavation: 0, lastWorkedAt: w.time };
    S.capture(w, 0);
  }
  w.history = {}; w.moduleHistory = {}; S.remember(w);
  if (!weapons) {
    const receiver = w.ships.find(s => s.id === (worker ? "a-2" : "a-1"));
    // Keep this integration-resolution fixture tactical using delivered
    // geometry, not the unseen opposing hull's true proximity.
    for (let at = time; at <= time + 240; at += 15)
      w.pendingReports.push({ type: "contact", side: "a", availableAt: at,
        data: { id: "fixture-track", ownerId: receiver.id, sourceId: receiver.id, layer: 2, kind: "track",
          x: 500 + at - time, y: 0, vx: 1, vy: 0, epoch: at, receivedAt: at,
          positionSigma: 1, velocitySigma: .01, scanId: `fixture:${at}` } });
  }
  S.deliver(w);
  await B.enter(w, S, [[worker ? "a-2" : "a-1", "b-1"]]);
  return { w, bodyId };
}
function near(actual, expected, field = "world") {
  if (typeof actual === "number" && typeof expected === "number") {
    assert.ok(Math.abs(actual - expected) <= 1e-9 * Math.max(1, Math.abs(actual), Math.abs(expected)),
      `${field}: ${actual} != ${expected}`);
  } else if (actual && expected && typeof actual === "object" && typeof expected === "object") {
    assert.deepEqual(Object.keys(actual).sort(), Object.keys(expected).sort(), field);
    for (const key of Object.keys(actual)) near(actual[key], expected[key], `${field}.${key}`);
  } else assert.deepEqual(actual, expected, field);
}
function physics(w) {
  const copy = S.clone(w);
  for (const key of ["decisionCadence", "engagement", "turn", "lastAdvance", "turnReport", "interruptState"]) delete copy[key];
  for (const ship of copy.ships) {
    delete ship.fireControl;
    // Review coalescing follows commander boundaries; received light and physical receipts remain below.
    delete ship.captainReview;
  }
  // Decision keys and exact input hashes describe planning partitions, not physics.
  for (const entry of [...(copy.captainLog || []), ...copy.ships.map(s => s.captain?.lastDecision)].filter(Boolean)) {
    delete entry.turn; delete entry.requestHash;
  }
  for (const body of copy.tacticalFrame?.bodies || []) {
    delete body.orderEpoch;
    // An inactive aggregate aim is cached render metadata; module missions still compare.
    if (!body.modules.some(module => module.type === "laser" && module.hp > 0 &&
        (module.mission || body.orders?.laser)?.enabled !== false)) delete body.laserHeading;
  }
  for (const intel of Object.values(copy.intel)) intel.contacts.sort((a, b) => a.id.localeCompare(b.id));
  // Combat receipts are delivered at the order boundary; their physical epoch is at.
  for (const event of copy.events) if (event.at !== undefined) event.time = event.at;
  copy.events.sort((a, b) => a.time - b.time);
  return copy;
}

test("cadence is explicit and public; requested windows advertise a hard commander floor", async () => {
  const standard = S.create(1573, 12), explicit = S.create(1573, 12, { decisionCadence: "standard" });
  assert.deepEqual(standard, explicit);
  assert.equal(S.observe(standard, "a").decisionCadence, "standard");
  for (const decisionCadence of [null, false, true, 180, "", "extended", {}, []])
    assert.throws(() => S.create(1573, 12, { decisionCadence }), /decisionCadence/);
  const { w } = await tactical();
  const limits = S.commandLimits(w);
  assert.equal(limits.minDuration, 60);
  assert.equal(limits.maxDuration, 180);
  assert.equal(limits.defaultDuration, 180);
  assert.equal(limits.maxPreviewHorizon, 86400);
  assert.equal(limits.interruptPolicy.version, "commander-floor-v2");
  assert.equal(limits.interruptPolicy.minimumWindowSeconds, limits.minDuration);
  assert.equal(limits.interruptPolicy.ownChangeCoalescingSeconds, 10);
  const retained = S.commandLimits(S.create(1573, 12, { rulesVersion: 17 }));
  assert.equal(retained.interruptPolicy.version, "commander-floor-v2");
  assert.equal(retained.interruptPolicy.minimumWindowSeconds, retained.minDuration);
  assert.equal(retained.interruptPolicy.ownChangeCoalescingSeconds, 10);
  assert.equal(brief(S.observe(w, "a")).decisionCadence, "extended-tactical");
  assert.deepEqual(brief(S.observe(w, "a")).commandLimits, S.commandLimits(w));
  assert.equal(P.decide(S.observe(w, "a")).command.duration, 180);
  assert.equal(S.validateCommands(w, "a", {}).duration, 180);
  for (const duration of [60, 120, 180]) assert.equal(S.validateCommands(w, "a", { duration }).duration, duration);
  for (const duration of [0, 1, 30, 181, 1.5, null]) {
    assert.throws(() => S.validateCommands(w, "a", { duration }), e => e.issues[0].code === "ROLLOUT_DURATION");
    await assert.rejects(S.advance(w, duration), /Invalid rollout length/);
  }
  assert.equal(S.preview(w, "a", {}).end, 180);
  w.decisionCadence = "standard";
  assert.equal(S.commandLimits(w).defaultDuration, 900);
  assert.equal(S.commandLimits(w).maxDuration, 3600);
  assert.equal(P.decide(S.observe(w, "a")).command.duration, 900);
  assert.equal(S.validateCommands(w, "a", { duration: 180 }).duration, 180);
  delete w.decisionCadence;
  assert.equal(S.commandLimits(w).maxDuration, 3600);
  w.mode = "strategic"; w.decisionCadence = "extended-tactical";
  assert.equal(S.commandLimits(w).defaultDuration, 180);
  assert.equal(S.commandLimits(w).maxDuration, 180);
  assert.match(protocol(S).commands.create, /decisionCadence/);
  assert.match(protocol(S).contracts.decisionCadence, /Captains react within the turn on receiver-local evidence/);
});

test("180s actually advances at unchanged resolution; partitioned standard windows preserve work, hardware and event order", async () => {
  const { w, bodyId } = await tactical({ worker: true });
  const partitioned = S.clone(w); partitioned.decisionCadence = "standard";
  const integrations = [], original = S.integrate;
  try {
    S.integrate = (...args) => { integrations.push([args[2], args[3]]); return original(...args); };
    S.applyCommands(w, "a", {}); S.applyCommands(w, "b", {});
    await S.advance(w, 180);
    const longSteps = integrations.splice(0);
    for (let i = 0; i < 3; i++) {
      S.applyCommands(partitioned, "a", {}); S.applyCommands(partitioned, "b", {});
      await S.advance(partitioned, 60);
    }
    near(integrations, longSteps, "ordered integrator epochs and dt");
    assert.ok(longSteps.length >= 3 * 3600);
    assert.ok(longSteps.every(([, dt]) => Math.abs(dt - .05) < 1e-8));
  } finally { S.integrate = original; }
  assert.equal(w.time, 180);
  assert.equal(w.lastAdvance.actualDuration, 180);
  assert.equal(w.lastAdvance.defaultDuration, 180);
  assert.equal(w.lastAdvance.interrupted, false);
  assert.equal(w.sites[bodyId].excavation, 180, "two capture modules cannot multiply shared work");
  assert.equal(w.relics[0].kind, "body");
  assert.equal(w.ships[0].inventory[0].hp, 10);
  near(physics(w), physics(partitioned));
  for (const source of [w, partitioned]) {
    const restored = await restoreBoundary(source);
    await S.advance(source, 60); await S.advance(restored, 60);
    assert.equal(hash(restored), hash(source), "a paused native save after a full 180s window resumes exactly");
  }
});

test("delivered new evidence interrupts at the floor while retaining its half-second incident epoch", async () => {
  const { w } = await tactical(), a = w.ships[0];
  w.pendingReports.push({ type: "beacon", side: "a", availableAt: 2.1,
    data: { observerId: a.id, x: a.x, y: a.y, receivedAt: 1, anchored: false, bearing: 0, sigma: .001 } });
  await S.advance(w, 180);
  assert.equal(w.time, 60);
  assert.equal(w.lastAdvance.agreedDuration, 180);
  assert.equal(w.lastAdvance.actualDuration, 60);
  assert.equal(w.lastAdvance.interrupted, true);
  assert.equal(S.observe(w, "a").rollout.deferred[0].at, 2.5);
  assert.ok(S.observe(w, "a").rollout.causes.some(c => c.reason === "beacon-state-changed"));
  assert.deepEqual(S.observe(w, "b").rollout.causes.map(c => c.reason), ["other-side-decision"]);
  const restored = await restoreBoundary(w);
  await S.advance(w, 120); await S.advance(restored, 120);
  assert.equal(w.time, 180);
  assert.equal(hash(restored), hash(w));
});

test("tactical separation at fractional system epochs stays on the runner integration grid", async () => {
  for (const time of [10854.341269721988, .025, .049]) {
    const { w, bodyId } = await tactical({ worker: true, time });
    const ship = w.ships.find(s => s.id === "a-2");
    S.applyCommands(w, "a", { reconfigure: [{ kind: "separate", shipId: ship.id,
      moduleIds: [ship.inventory[0].id], childId: "a-flank" }] });
    const restored = S.clone(w), steps = [], integrate = S.integrate;
    try {
      S.integrate = (...args) => { steps.push(args[3]); return integrate(...args); };
      await S.advance(w, 60);
    } finally { S.integrate = integrate; }
    await S.advance(restored, 60);
    assert.ok(Math.abs(w.time - time - 60) < 1e-8);
    assert.ok(Math.abs(w.sites[bodyId].excavation - 60) < 1e-8);
    assert.ok(steps.length && steps.every(dt => dt > 0 && Math.abs(dt / .05 - Math.round(dt / .05)) < 1e-7),
      JSON.stringify([...new Set(steps)].slice(0, 8)));
    assert.equal(hash(restored), hash(w));
    const resumed = await restoreBoundary(w);
    await S.advance(w, 60);
    await S.advance(resumed, 60);
    assert.equal(hash(resumed), hash(w), "fractional-origin substeps replay exactly");
  }
});

test("combat launches, hardware impacts and delivered tracks keep their physical ordering across 180s partitions", async () => {
  const { w } = await tactical({ weapons: true }), partitioned = S.clone(w);
  partitioned.decisionCadence = "standard";
  await S.advance(w, 180);
  assert.ok(w.time < 180, "First own damage now interrupts the larger window.");
  assert.ok(w.lastAdvance.causes.some(cause => cause.reason === "own-physical-change"));
  async function continueTo(world, until, window) {
    while (world.time < until - 1e-8) {
      const remaining = until - world.time;
      if (remaining < S.RULES.minimumCommanderWindow) await B.advance(world, S, remaining, S.Captains.createRuntime());
      else await S.advance(world, Math.min(window, Math.floor(remaining + 1e-8)));
    }
  }
  await continueTo(w, 180, 180);
  await continueTo(partitioned, 180, 60);
  assert.equal(w.time, 180);
  assert.ok(w.events.some(e => e.type === "combat-fire"));
  assert.ok(w.events.some(e => ["combat-damage", "combat-module-destroyed"].includes(e.type)));
  assert.ok(S.observe(w, "a").contacts.length);
  near(physics(w), physics(partitioned));
  const restored = await restoreBoundary(w);
  await S.advance(w, 60); await S.advance(restored, 60);
  assert.equal(hash(restored), hash(w));
});

test("replay uses an archived engine's original defaults when it lacks commandLimits", async () => {
  for (const schemaVersion of [3, 4, 5]) {
    const initialState = { mode: "tactical", time: 0 }, initialPending = { a: null, b: null };
    const saved = { schemaVersion, seed: 1, relicSeed: 2,
      history: ["a", "b"].map(side => ({ phase: "orders", side, command: {} })),
      ...(schemaVersion === 5 ? { initialState, initialPending,
        continuation: { stateHash: hash(initialState), pendingHash: hash(initialPending) } } : {}) };
    const oldGame = { create: () => S.clone(initialState), clone: S.clone, applyCommands() {},
      async advance(w, seconds) { assert.equal(seconds, 30); w.time += seconds; } };
    assert.equal((await replayRecord(saved, oldGame)).world.time, 30);
  }
});

test("creation, boundary save and restart retain the immutable cadence", async () => {
  const dir = path.join(__dirname, `.cadence-${crypto.randomUUID()}`);
  await fs.mkdir(dir);
  let server, url, token;
  async function start() {
    server = createGameServer({ logDir: dir });
    await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
    url = `http://127.0.0.1:${server.address().port}`;
    token = JSON.parse((await (await fetch(url + "/system.html")).text()).match(/window.CBEAMS_BUILD=(\{.*?\});/)[1]).token;
  }
  async function create(body) {
    const r = await fetch(url + "/api/system/matches", { method: "POST",
      headers: { "Content-Type": "application/json", "X-Cbeams-Token": token }, body: JSON.stringify(body) });
    return { status: r.status, data: await r.json() };
  }
  async function call(match, side, action = "", body) {
    if (body?.command && ["orders", "validate"].includes(action))
      body = { ...body, command: require("./helpers/ship-orders.cjs").continueUnchanged(await call(match, side), body.command) };
    const readOnly = !body, deadline = Date.now() + 15000;
    while (true) {
      const request = {
        method: body ? "POST" : "GET", headers: { "Content-Type": "application/json", Authorization: `Bearer ${match.players[side].token}` },
        ...(body ? { body: JSON.stringify(body) } : {}) };
      if (readOnly) request.signal = AbortSignal.timeout(Math.max(1, deadline - Date.now()));
      const r = await fetch(`${url}/api/system/matches/${match.matchId}${action ? "/" + action : ""}`, request);
      const data = await r.json();
      if (r.status === 200) return data;
      if (!readOnly || data.code !== "MATCH_LOADING" || Date.now() >= deadline)
        assert.equal(r.status, 200, JSON.stringify(data));
      await new Promise(resolve => setTimeout(resolve, 50));
    }
  }
  try {
    await start();
    for (const decisionCadence of [null, false, 180, "extended", {}, []])
      assert.equal((await create({ decisionCadence })).status, 400);
    const made = await create({ decisionCadence: "extended-tactical", controllers: { a: "external", b: "external" } });
    assert.equal(made.status, 201);
    const parent = made.data;
    assert.equal((await call(parent, "a")).decisionCadence, "extended-tactical");
    for (const side of ["a", "b"]) {
      const observation = await call(parent, side), plan = observation.plan; plan.ships = plan.ships.slice(0, 1);
      await call(parent, side, "deploy", { plan: withBudgetReserve(plan, observation) });
    }
    for (const side of ["a", "b"]) await call(parent, side, "orders", { turn: 0, command: { duration: 60 } });
    const saved = JSON.parse(await fs.readFile(parent.logPath, "utf8"));
    assert.equal(saved.objectiveOptions.decisionCadence, "extended-tactical");
    assert.equal(saved.schemaVersion, require("../boundary-store.cjs").SCHEMA);
    let accepted;
    for (let i = 0; i < 300; i++) {
      accepted = await call(parent, "a");
      if (!accepted.resolving && accepted.saved && accepted.turn === 1) break;
      await new Promise(resolve => setTimeout(resolve, 50));
    }
    assert.equal(accepted.turn, 1);
    assert.equal(accepted.decisionCadence, "extended-tactical");
    // Restarting the host restores the accepted boundary save with its immutable cadence.
    await new Promise(resolve => server.close(resolve)); await start();
    assert.deepEqual(await call(parent, "a"), accepted);
    assert.equal((await create({ resumeFrom: parent.matchId })).status, 409, "journal continuation is retired");
  } finally {
    if (server?.listening) await new Promise(resolve => server.close(resolve));
    await fs.rm(dir, { recursive: true, force: true });
  }
});

test("browser offers current legal duration choices and setup never changes the current match", { skip: !chromium }, async () => {
  const dir = path.join(__dirname, `.cadence-ui-${crypto.randomUUID()}`);
  await fs.mkdir(dir);
  const server = createGameServer({ logDir: dir });
  let browser;
  try {
    await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
    const url = `http://127.0.0.1:${server.address().port}`;
    browser = await launch({ chromium });
    const page = await browser.newPage({ viewport: { width: 1920, height: 1080 } }), errors = [];
    page.on("pageerror", error => errors.push(error.message));
    await page.goto(url + "/system.html");
    for (const decisionCadence of ["extended-tactical", "standard", "fixed-planning"]) {
      const { w } = await tactical({ decisionCadence }), id = crypto.randomUUID();
      await page.route(`**/api/system/matches/${id}**`, async route => {
        const request = route.request();
        try {
          if (request.url().endsWith("/preview")) {
            const { command, horizon } = request.postDataJSON();
            return await route.fulfill({ json: S.preview(w, "a", command, { horizon }) });
          }
          return await route.fulfill({ json: { ...S.observe(w, "a"), matchId: id, submitted: false } });
        } catch (error) {
          await route.fulfill({ status: 400, json: { error: error.message, issues: error.issues } });
        }
      });
      await page.evaluate(player => localStorage.setItem("cbeams-system-player", JSON.stringify(player)),
        { side: "a", token: "fixture-token", matchId: id, url });
      await page.reload();
      try { await page.waitForFunction(id => window.__systemUI.state.view?.matchId === id, id); }
      catch (error) { throw new Error(`${error.message}; browser errors: ${errors.join(" | ") || "none"}`); }
      const extended = decisionCadence === "extended-tactical", fixed = decisionCadence === "fixed-planning";
      assert.equal(await page.inputValue("#duration"), fixed ? "600" : extended ? "180" : "900");
      assert.equal(await page.locator('#duration option[value="180"]').count(), fixed ? 0 : 1);
      assert.equal(await page.locator("#cadenceNotice").isVisible(), extended || fixed);
      if (fixed) {
        assert.equal(await page.locator("#duration option").count(), 1);
        await page.selectOption("#continueWindows", "3");
      } else await page.selectOption("#duration", "60");
      await page.selectOption("#mapObject", "a-1");
      if (fixed) {
        await page.click("#damagePolicy > summary");
        await page.check("#damageEnabled");
        await page.fill("#damageLoss", "3");
        await page.fill("#damageHeading", "90");
        await page.click("#stageDamageResponse");
        await page.waitForFunction(() => !window.__systemUI.state.previewing);
        assert.deepEqual(await page.evaluate(() => window.__systemUI.state.groups[0].damageResponse),
          { hpLoss: 3, heading: Math.PI / 2 });
        assert.equal(await page.evaluate(() => window.__systemUI.state.view.own[0].damageResponse), undefined);
        await page.click("#clearOrders");
        await page.click("#damagePolicy > summary");
        const captain = { ...S.Captains.standingOrders(), orders: "Keep the assigned course." };
        const disclosure = page.locator("details").filter({ has: page.locator("#advanced") });
        await disclosure.locator(":scope > summary").click();
        await page.fill("#advanced", JSON.stringify({ captain }));
        await page.waitForFunction(() => !window.__systemUI.state.previewing && window.__systemUI.state.groups[0]?.captain);
        assert.deepEqual(await page.evaluate(() => window.__systemUI.state.groups[0].captain), captain);
        assert.notEqual(await page.evaluate(() => window.__systemUI.state.view.own[0].captain.program.orders), captain.orders,
          "editing captain JSON cannot commit orders");
        await page.click("#clearSelection");
        await page.selectOption("#mapObject", "a-1");
        assert.deepEqual(JSON.parse(await page.inputValue("#advanced")).captain, captain);
        await page.click("#clearOrders");
        await disclosure.locator(":scope > summary").click();
      }
      assert.equal(await page.inputValue("#duration"), fixed ? "600" : "60", "rerender preserves the legal request");
      await page.click("#setupOptions > summary");
      await page.click('[data-open-dialog="scenarioDialog"]');
      await page.click("#setupAdvanced > summary");
      await page.selectOption("#decisionCadence", extended ? "standard" : "extended-tactical");
      await page.click('#scenarioDialog [data-close-dialog]');
      assert.equal(await page.inputValue("#duration"), fixed ? "600" : "60");
      assert.equal(await page.evaluate(() => window.__systemUI.state.view.decisionCadence), decisionCadence);
      await page.waitForFunction(() => document.documentElement.scrollWidth <= innerWidth);
      assert.equal(await page.locator("#roll").isVisible(), true);
      assert.equal(await page.locator("#duration").isVisible(), true);
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true,
        JSON.stringify(await page.evaluate(() => [...document.querySelectorAll("body *")].filter(e => {
          const r = e.getBoundingClientRect(); return r.width && r.right > innerWidth + 1;
        }).map(e => ({ tag: e.tagName, id: e.id, right: e.getBoundingClientRect().right })).slice(0, 20))));
      if (process.env.CADENCE_SCREENSHOTS) {
        await fs.mkdir(path.resolve(process.env.CADENCE_SCREENSHOTS), { recursive: true });
        await page.screenshot({ path: path.join(process.env.CADENCE_SCREENSHOTS, `${decisionCadence}-desktop.png`) });
      }
    }
    await page.click("#setupOptions > summary");
    await page.click('[data-open-dialog="scenarioDialog"]');
    await page.click("#setupAdvanced > summary");
    await page.selectOption("#decisionCadence", "extended-tactical");
    await page.click("#newMatch");
    await page.waitForFunction(() => window.__systemUI.state.view?.phase === "deployment");
    assert.equal(await page.evaluate(() => window.__systemUI.state.view.decisionCadence), "extended-tactical");
    assert.equal(await page.inputValue("#duration"), "180", "the new extended match starts with its own limit");
    assert.equal(await page.locator('#duration option[value="900"]').count(), 0);
    assert.deepEqual(errors, []);
  } finally {
    await browser?.close();
    await new Promise(resolve => server.close(resolve));
    await fs.rm(dir, { recursive: true, force: true });
  }
});
