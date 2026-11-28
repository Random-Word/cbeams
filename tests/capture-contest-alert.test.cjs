"use strict";
const test = require("node:test"), assert = require("node:assert/strict");
const S = require("../system-model.js"), F = require("../fleet-intelligence.js");
const Captains = require("../captain-model.js"), Play = require("../play-state.js");

function fixture({ version = 20, moduleTasks = false, excavation = 100 } = {}) {
  const w = S.create(1573, 73, { rulesVersion: version, relicCount: 1, victoryTarget: 1 });
  for (const side of ["a", "b"]) {
    const plan = S.initialPlan(side, w.entryBearings[side], w.arrival);
    plan.ships = plan.ships.slice(0, side === "a" ? 3 : 1);
    for (const ship of plan.ships) ship.modules = { drive: 2, capture: 2, laser: 1, sensor: 1 };
    plan.speed = 0;
    S.deploy(w, side, plan);
  }
  const [worker, wing, remote, enemy] = w.ships, bodyId = w.relic.bodyId;
  for (const ship of w.ships) {
    ship.flight = { mode: "coast" };
    ship.systems.laser.enabled = false; ship.systems.sensor.mode = "off";
    delete ship.receivedIntel;
  }
  delete w.contactBubbles;
  function align(at = w.time) {
    const body = w.bodies.find(b => b.id === bodyId), pose = S.bodyPose(w.bodies, bodyId, at);
    for (const ship of w.ships) Object.assign(ship, { layer: 0, x: pose.x + body.radius + 80 +
      (ship === remote ? 1000000 : ship === wing ? 1000 : 0), y: pose.y, vx: pose.vx, vy: pose.vy });
  }
  align();
  F.settleBubbles(w);
  w.intel.a.fix = w.intel.b.fix = { kind: "body", bodyId };
  for (const ship of [worker, enemy]) {
    F.ensure(ship).survey = { fix: { kind: "body", bodyId },
      bodyEvidence: { [bodyId]: { bodyId, status: "surveyed", epoch: 0 } } };
    const order = { mode: "capture", bodyId };
    S.applyCommands(w, ship.side, { groups: [{ shipIds: [ship.id], ...(moduleTasks ?
      { moduleMissions: Object.fromEntries(ship.inventory.filter(m => m.type === "capture").map(m => [m.id, order])) } :
      { flight: order }) }] }, { assess: false });
  }
  w.sites[bodyId] = { excavation, lastWorkedAt: 0 };
  const step = (at, dt = 0) => { w.time = at; align(); S.capture(w, dt); };
  step(10);
  return { w, worker, wing, remote, enemy, bodyId, step };
}
function packet(w, ship) {
  return { ...Captains.observation(w, S, ship), standingOrders: ship.captain.program, actions: [], events: [] };
}
const warnings = view => {
  const b = Play.decisionBriefing(view).decisionBrief;
  return [b.mustSee, ...(b.alsoMustSee || [])].filter(Boolean);
};

for (const moduleTasks of [false, true]) test(`persistent high-slack contest reaches nonextracting bubble captain (${moduleTasks ? "module" : "hull"} orders)`, () => {
  const { w, worker, wing, remote, enemy, bodyId, step } = fixture({ moduleTasks });
  assert.equal(worker.extraction.status, "contested");
  assert.equal(wing.extraction, undefined);
  const initial = packet(w, wing), before = JSON.stringify(initial);
  assert.ok(packet(w, worker).own.inventory.every(m => !m.captureNotice), "internal publication cursor is not player evidence");
  const warning = Play.briefing(Play.captain(initial)).mustSee;
  assert.equal(warning.code, "CAPTURE_BLOCKED");
  assert.ok(warning.rows.every(row => row.bodyId === bodyId && row.shipId === worker.id &&
    row.stage === "excavation-frozen" && row.since === 10));
  assert.equal(Play.situation(Play.captain(initial)).mustSee.code, "CAPTURE_BLOCKED");
  assert.equal(Play.briefing(Play.captain(packet(w, remote))).mustSee, undefined, "off-bubble truth is not consulted");
  assert.ok(w.fleetRadio.pending.some(r => r.kind === "capture-status" && r.receiverId === remote.id),
    "remote reports use the existing light-delayed queue");
  assert.doesNotMatch(JSON.stringify(warning), new RegExp(`${enemy.id}|excavation":|coupling":|privateOpponent`));
  w.timeLimit = 100000;
  assert.equal(warnings(Play.commander(S.observe(w, "a")))[0].code, "CAPTURE_BLOCKED");
  assert.equal(Play.decisionTurnBrief(Play.commander(S.observe(w, "a"))).decisionBrief.mustSee.code, "CAPTURE_BLOCKED");
  const rows = F.snapshot(wing).captureStatus;
  step(610, 600);
  assert.deepEqual(F.snapshot(wing).captureStatus, rows, "unchanged blockage allocates no new report or fresh epoch");
  assert.equal(Play.briefing(Play.captain(packet(w, wing))).mustSee.rows[0].since, 10);
  assert.equal(JSON.stringify(initial), before, "later progress cannot rewrite a detached captain packet");
  assert.equal(w.sites[bodyId].excavation, 100);
});

test("delivered clear replaces the blockage, later pause never claims resumed, and packets remain isolated", () => {
  const { w, worker, wing, enemy, step } = fixture();
  const blocked = packet(w, wing);
  enemy.flight = { mode: "coast" };
  S.applyCommands(w, enemy.side, { groups: [{ shipIds: [enemy.id], flight: { mode: "coast" } }] }, { assess: false });
  step(70);
  const cleared = packet(w, wing), row = cleared.intelligence.captureStatus.find(r => r.shipId === worker.id);
  assert.equal(row.blocked, false); assert.equal(row.status, "working"); assert.equal(row.epoch, 70);
  assert.equal(Play.briefing(Play.captain(cleared)).mustSee, undefined);
  assert.equal(Play.briefing(Play.captain(cleared)).state.notices.captureReports.rows[0].status, "working");
  assert.equal(Play.briefing(Play.captain(blocked)).mustSee.code, "CAPTURE_BLOCKED");
  step(130);
  assert.equal(packet(w, wing).intelligence.captureStatus.find(r => r.shipId === worker.id).epoch, 70);
  S.applyCommands(w, "a", { groups: [{ shipIds: [worker.id], flight: { mode: "coast" } }] }, { assess: false });
  step(131);
  assert.ok(packet(w, wing).intelligence.captureStatus.filter(r => r.shipId === worker.id).every(r =>
    !r.blocked && ["paused", "inactive"].includes(r.status)));
  assert.equal(Play.captureBlockages(Play.commander(S.observe(w, "a"))).length, 0);
});

test("split retains reported state; off-bubble clear waits for delivery; merges keep newest per-extractor revision", () => {
  const { w, worker, wing, enemy, step } = fixture();
  const old = F.snapshot(wing).captureStatus.find(r => r.shipId === worker.id);
  wing.x += 200000; w.time = 11; F.settleBubbles(w);
  assert.notEqual(F.ensure(worker), F.ensure(wing));
  assert.notEqual(F.ensure(worker).captureStatus, F.ensure(wing).captureStatus);
  assert.equal(F.ensure(worker).captureStatus[old.moduleId], F.ensure(wing).captureStatus[old.moduleId]);
  assert.ok(Object.isFrozen(F.ensure(wing).captureStatus[old.moduleId]));
  S.applyCommands(w, enemy.side, { groups: [{ shipIds: [enemy.id], flight: { mode: "coast" } }] }, { assess: false });
  w.time = 12; S.capture(w, 0);
  const pending = w.fleetRadio.pending.find(r => r.kind === "capture-status" && r.receiverId === wing.id && !r.data.blocked);
  assert.ok(pending);
  assert.equal(F.snapshot(wing).captureStatus.find(r => r.moduleId === old.moduleId).blocked, true);
  w.time = pending.deliveredAt + .5;
  F.advance(w, S);
  assert.equal(F.snapshot(wing).captureStatus.find(r => r.moduleId === old.moduleId).blocked, false);
  F.receive(w, wing, { id: 987654321, kind: "capture-status", originId: worker.id, data: { ...old, observationId: 987654321 },
    observedAt: old.epoch, sentAt: old.epoch });
  assert.equal(F.snapshot(wing).captureStatus.find(r => r.moduleId === old.moduleId).blocked, false, "late old report cannot resurrect a contest");
  wing.x = worker.x + 1000; w.time++; F.settleBubbles(w);
  assert.equal(Play.briefing(Play.captain(packet(w, wing))).mustSee, undefined);
  step(w.time + 1);
});

test("coupling ties differ from frozen excavation; retained module state survives boundary save/restore", async t => {
  const { w, worker, wing, step } = fixture({ moduleTasks: true, excavation: S.RULES.excavationDwell });
  step(310, 300);
  const warning = Play.briefing(Play.captain(packet(w, wing))).mustSee;
  assert.ok(warning.rows.every(row => row.stage === "coupling-tied"));
  assert.match(warning.rows[0].message, /waiting alone/);
  const fs = require("node:fs/promises"), path = require("node:path");
  const { writeSave, restoreSave } = require("../boundary-store.cjs"), State = require("../boundary-state.cjs");
  const dir = path.join(__dirname, `.capture-alert-save-${process.pid}-${crypto.randomUUID()}`);
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const manifest = await writeSave(dir, { world: w, native: null, modules: await State.capture(w) }, 1);
  const restored = (await restoreSave(dir, manifest)).world;
  F.settleBubbles(restored);
  assert.deepEqual(Play.briefing(Play.captain(packet(restored, restored.ships.find(s => s.id === wing.id)))).mustSee, warning);
  const frozen = packet(restored, restored.ships.find(s => s.id === wing.id));
  frozen.intelligence.captureStatus.push({ shipId: "injected", blocked: true });
  assert.ok(!F.snapshot(restored.ships.find(s => s.id === wing.id)).captureStatus.some(row => row.shipId === "injected"));
  assert.ok(worker.inventory.filter(m => m.type === "capture").every(m => m.captureNotice));
});

test("v19 own local capture feedback remains receiver-scoped", () => {
  const { w, worker, remote } = fixture({ version: 19 });
  assert.equal(Play.briefing(Play.captain(packet(w, worker))).mustSee.code, "CAPTURE_BLOCKED");
  assert.equal(Play.briefing(Play.captain(packet(w, remote))).mustSee, undefined);
});

test("first publication from an older retained contested operation preserves the original state-change epoch", () => {
  const { w, worker, wing, step } = fixture();
  for (const ship of w.ships) {
    delete ship.captureNotice;
    for (const m of ship.inventory) delete m.captureNotice;
    delete F.ensure(ship).captureStatus;
  }
  step(610, 600);
  const row = F.snapshot(wing).captureStatus.find(r => r.shipId === worker.id);
  assert.equal(row.epoch, 10); assert.equal(row.blockedSince, 10);
  assert.equal(Play.briefing(Play.captain(packet(w, wing))).mustSee.rows[0].since, 10);
});

test("one module or hull clearing cannot erase another own extractor's blockage", () => {
  const { w, worker, wing, step, bodyId } = fixture({ moduleTasks: true });
  const modules = worker.inventory.filter(m => m.type === "capture");
  assert.equal(Play.briefing(Play.captain(packet(w, wing))).mustSee.count, 2);
  S.applyCommands(w, "a", { groups: [{ shipIds: [worker.id], moduleMissions: { [modules[0].id]: null } }] }, { assess: false });
  step(11);
  const remaining = Play.briefing(Play.captain(packet(w, wing))).mustSee;
  assert.equal(remaining.count, 1); assert.equal(remaining.rows[0].moduleId, modules[1].id);
  S.applyCommands(w, "a", { groups: [{ shipIds: [wing.id], flight: { mode: "capture", bodyId } }] }, { assess: false });
  Object.assign(wing, { x: worker.x, y: worker.y, vx: worker.vx, vy: worker.vy });
  S.capture(w, 0);
  const blockedShips = new Set(Play.captureBlockages(Play.commander(S.observe(w, "a"))).map(row => row.shipId));
  assert.deepEqual(blockedShips, new Set([worker.id, wing.id]));
  modules[1].hp = 0;
  S.capture(w, 0);
  assert.ok(Play.captureBlockages(Play.commander(S.observe(w, "a"))).every(row => row.shipId === wing.id));
});

test("actual nonextractor captain tools prominently retain contest and clear without changing authority", async () => {
  const { w, wing } = fixture(), p = Captains.immutable(packet(w, wing));
  const before = JSON.stringify([wing.captain, wing.flight, wing.systems]);
  const { tools } = require("../officer-policy.cjs").toolsFor(p, { tools: { validate: async () => {} } });
  const result = await tools.situation.call({});
  assert.equal(result.mustSee.code, "CAPTURE_BLOCKED");
  assert.equal(result.mustSee.rows[0].shipId, "a-1");
  assert.equal(JSON.stringify([wing.captain, wing.flight, wing.systems]), before);
});

test("commander ignores retained blocked claims when authoritative owner, hardware or task no longer qualifies", () => {
  const { w } = fixture(), original = S.observe(w, "a");
  const mutations = {
    absent: o => { o.own = o.own.filter(s => s.id !== "a-1"); },
    dead: o => { o.own[0].alive = false; },
    translated: o => { o.own[0].layer = 1; },
    inactive: o => { for (const m of o.own[0].inventory) if (m.captureState?.extraction) m.captureState.extraction.active = false; },
    untasked: o => { for (const m of o.own[0].inventory) delete m.captureState; },
    destroyed: o => { for (const m of o.own[0].inventory) if (m.type === "capture") m.hp = 0; },
    switched: o => { for (const m of o.own[0].inventory) if (m.captureState?.flight) m.captureState.flight.bodyId = "another-site"; },
    transferred: o => {
      const source = o.own[0], target = o.own[2];
      const modules = source.inventory.filter(m => m.type === "capture");
      source.inventory = source.inventory.filter(m => m.type !== "capture");
      for (const m of modules) if (m.captureState?.extraction) m.captureState.extraction.active = false;
      target.inventory.push(...modules);
    },
  };
  for (const [name, mutate] of Object.entries(mutations)) {
    const o = structuredClone(original); mutate(o);
    assert.deepEqual(Play.captureBlockages(Play.commander(o)), [], name);
  }
});

test("a missed cross-layer clear stays labelled last reported, never a current remote must-see", () => {
  const { w, worker, wing, remote, enemy } = fixture();
  wing.layer = 1; w.time = 11; F.settleBubbles(w);
  S.applyCommands(w, enemy.side, { groups: [{ shipIds: [enemy.id], flight: { mode: "coast" } }] }, { assess: false });
  S.capture(w, 0);
  assert.equal(worker.extraction.status, "working");
  assert.equal(F.snapshot(wing).captureStatus.find(r => r.shipId === worker.id).blocked, true);
  assert.ok(!w.fleetRadio.pending.some(r => r.kind === "capture-status" && r.receiverId === wing.id && !r.data.blocked));
  let state = Play.situation(Play.captain(packet(w, wing)));
  assert.equal(state.mustSee, undefined);
  assert.ok(state.notices.captureReports.rows.every(r => r.scope === "off-bubble" && r.label === "last reported blocked"));
  w.time = 20; F.advance(w, S);
  state = Play.situation(Play.captain(packet(w, remote)));
  assert.equal(state.mustSee, undefined, "delivered remote states are context, not live bubble conditions");
  assert.equal(Play.captureBlockages(Play.commander(S.observe(w, "a"))).length, 0);
  worker.alive = false; F.settleBubbles(w);
  assert.equal(Play.situation(Play.captain(packet(w, wing))).mustSee, undefined);
});

test("captain validation owns a detached status container and shares only immutable evidence rows", () => {
  const { w, wing } = fixture(), p = Captains.immutable(packet(w, wing));
  const live = F.ensure(wing).captureStatus, row = p.intelligence.captureStatus[0];
  const { world } = S.planningProjection(p, { live: wing, world: w, retainPolicy: true });
  const privateRows = F.ensure(world.ships[0]).captureStatus;
  assert.notEqual(privateRows, live);
  assert.equal(privateRows[row.moduleId], row);
  assert.ok(Object.isFrozen(row));
  delete privateRows[row.moduleId];
  assert.ok(live[row.moduleId]);
  assert.equal(p.intelligence.seen, undefined);
  assert.equal(p.intelligence.numericSeen, undefined);
  assert.ok(p.own.inventory.every(m => !m.captureNotice));
});

test("module actors retire an older hull-local blocked fallback", () => {
  const { w, worker, bodyId } = fixture({ version: 17 });
  const moduleId = worker.inventory.find(m => m.type === "capture").id;
  S.applyCommands(w, "a", { groups: [{ shipIds: [worker.id], moduleMissions: { [moduleId]: null } }] }, { assess: false });
  S.capture(w, 0);
  assert.equal(worker.captureNotice?.blocked, true);
  S.applyCommands(w, "a", { groups: [{ shipIds: [worker.id],
    moduleMissions: { [moduleId]: { mode: "capture", bodyId } } }] }, { assess: false });
  S.capture(w, 0);
  assert.equal(F.ensure(worker).captureStatus[`hull:${worker.id}`].blocked, false);
  assert.equal(F.ensure(worker).captureStatus[moduleId].blocked, true);
});

test("terminal securing publishes its final live state, while forecast secured completion publishes no reports", () => {
  const w = S.create(1573, 73, { scenario: "skirmish-v2", budget: 25 });
  for (const side of ["a", "b"]) S.deploy(w, side, S.observe(w, side).plan);
  const bodyId = w.skirmish.bodyId, body = w.bodies.find(b => b.id === bodyId);
  const workers = ["a", "b"].map(side => w.ships.find(s => s.side === side && s.inventory.some(m => m.type === "capture")));
  const at = time => {
    w.time = time; const pose = S.bodyPose(w.bodies, bodyId, time);
    for (const ship of workers) Object.assign(ship, { layer: 0, x: pose.x + body.radius + 80, y: pose.y, vx: pose.vx, vy: pose.vy });
  };
  at(0);
  for (const ship of workers) S.applyCommands(w, ship.side,
    { groups: [{ shipIds: [ship.id], flight: { mode: "capture", bodyId } }] }, { assess: false });
  w.sites[bodyId] = { excavation: S.RULES.excavationDwell, lastWorkedAt: 0 };
  S.capture(w, 0); at(300); S.capture(w, 300);
  const defender = workers.find(s => s.side === w.skirmish.defenderSide), attacker = workers.find(s => s !== defender);
  assert.equal(defender.extraction.status, "contested");
  S.applyCommands(w, attacker.side, { groups: [{ shipIds: [attacker.id], flight: { mode: "coast" } }] }, { assess: false });
  const projected = S.clone(w), context = { forecast: true, start: w.time }, before = JSON.stringify(projected.fleetRadio);
  S.capture(projected, 0, context);
  assert.equal(context.secured?.status, "secured-on-site");
  assert.equal(JSON.stringify(projected.fleetRadio), before, "forecast terminal branch cannot publish a clear");
  S.capture(w, 0);
  assert.equal(w.phase, "complete");
  assert.ok(F.snapshot(defender).captureStatus.filter(r => r.shipId === defender.id).every(r => !r.blocked));
  assert.equal(Play.captureBlockages(Play.commander(S.observe(w, defender.side))).length, 0);
});

let chromium;
try { ({ chromium } = require(process.env.PLAYWRIGHT || "playwright")); }
catch (error) { if (error.code !== "MODULE_NOT_FOUND") throw error; }
test("1920x1080 capture warning persists without selection, distinguishes stages and clears in the actual planning view",
  { skip: !chromium, timeout: 60000 }, async () => {
    const fs = require("node:fs/promises"), path = require("node:path");
    const { launch } = require("./helpers/browser.cjs");
    const repo = path.join(__dirname, ".."), evidence = path.join(repo, ".test-work/capture-contest-alert");
    const { w, worker, remote, enemy, bodyId, step } = fixture();
    w.timeLimit = 100000;
    F.ensure(remote).survey = { fix: { kind: "body", bodyId },
      bodyEvidence: { [bodyId]: { bodyId, status: "surveyed", epoch: 0 } } };
    S.applyCommands(w, "a", { groups: [{ shipIds: [remote.id], flight: { mode: "capture", bodyId } }] }, { assess: false });
    let activeWorld = w;
    const view = () => {
      const observation = S.observe(activeWorld, "a");
      return { ...observation, own: [...observation.own].reverse(),
        matchId: "capture-alert", boundaryId: `capture-${activeWorld.time}`, submitted: false };
    };
    const browser = await launch({ chromium }), page = await browser.newPage({ viewport: { width: 1920, height: 1080 } });
    const errors = [], measurements = [];
    page.on("pageerror", e => errors.push(e.message));
    try {
      await fs.mkdir(evidence, { recursive: true });
      await page.route("http://capture.test/**", async route => {
        const request = route.request(), url = new URL(request.url());
        if (url.pathname.startsWith("/api/")) {
          if (request.method() === "GET") return route.fulfill({ json: view() });
          const input = request.postDataJSON();
          return route.fulfill({ json: url.pathname.endsWith("/preview") ?
            S.preview(activeWorld, "a", input.command, { horizon: 600 }) : view() });
        }
        if (url.pathname.startsWith("/fonts/")) return route.fulfill({ contentType: "font/woff2",
          body: await fs.readFile(path.join(repo, url.pathname)) });
        const name = path.basename(url.pathname);
        if (!/^[\w.-]+\.(js|css|html)$/.test(name)) return route.fulfill({ status: 404, body: "" });
        let body = await fs.readFile(path.join(repo, name), "utf8");
        if (name === "system.html") body = body.replace('<script src="system.js">',
          '<script>window.CBEAMS_BUILD={id:"capture-alert-fixture"};</script><script src="system.js">');
        return route.fulfill({ contentType: name.endsWith(".js") ? "text/javascript" : name.endsWith(".css") ? "text/css" : "text/html", body });
      });
      await page.addInitScript(() => {
        localStorage.setItem("cbeams-system-player", JSON.stringify({ matchId: "capture-alert", token: "own-fixture", side: "a", url: location.origin }));
        const interval = window.setInterval;
        window.setInterval = (fn, delay, ...args) => delay === 2500 ? 0 : interval(fn, delay, ...args);
      });
      const idle = () => page.waitForFunction(() => window.__systemUI?.state.view?.phase === "planning" &&
        !window.__systemUI.state.busy && !window.__systemUI.state.previewing);
      const shot = async name => {
        const geometry = await page.evaluate(() => {
          const rect = selector => {
            const el = document.querySelector(selector);
            if (!el?.checkVisibility()) return null;
            const r = el.getBoundingClientRect();
            return { x: r.x, y: r.y, right: r.right, bottom: r.bottom, width: r.width, height: r.height };
          };
          const alert = rect("#extractionAlert"), seal = rect("#roll"), commit = rect("#commitStrip");
          const overlap = (a, b) => a && b && a.x < b.right && a.right > b.x && a.y < b.bottom && a.bottom > b.y;
          const coveredTargets = (window.__systemUI.state.markers || []).filter(m =>
            m.kind === "ship" && window.__systemUI.state.selected.has(m.id) && alert &&
            m.x >= alert.x && m.x <= alert.right && m.y >= alert.y && m.y <= alert.bottom).map(m => m.id);
          return { alert, seal, commit, coveredTargets, overlap: !!(overlap(alert, seal) || overlap(alert, commit)),
            overflow: document.documentElement.scrollWidth > innerWidth, selected: [...window.__systemUI.state.selected] };
        });
        assert.equal(geometry.overflow, false); assert.equal(geometry.overlap, false);
        assert.deepEqual(geometry.coveredTargets, []);
        measurements.push({ name, ...geometry });
        await page.screenshot({ path: path.join(evidence, `${name}.png`) });
      };
      await page.goto("http://capture.test/system.html"); await idle();
      await page.evaluate(() => document.querySelector("#clearSelection").click());
      assert.equal(await page.locator(".planner").isVisible(), false);
      assert.match(await page.textContent("#extractionAlert"), /^EXCAVATION FROZEN · .* · .* · since T\+10 s/);
      assert.doesNotMatch(await page.textContent("#extractionAlert"), /Capture contested/);
      assert.ok(await page.locator("#extractionAlert button").count() > 1, "other capture estimates are also present");
      assert.equal(await page.locator("#extractionAlert button").first().getAttribute("data-capture-ship"), "a-1",
        "blocked work leads generic estimates even when the extractor is last in the roster");
      await shot("active-no-selection");
      await page.locator('#extractionAlert [data-capture-ship="a-1"]').first().press("Enter");
      await idle();
      assert.equal(await page.locator(".planner").isVisible(), true);
      assert.equal(await page.evaluate(() => window.__systemUI.state.groups.length), 0, "selection issues no orders");
      await shot("active-selected");
      await page.click("#clearSelection");
      step(610, 600);
      await page.reload(); await idle();
      await page.evaluate(() => document.querySelector("#clearSelection").click());
      assert.match(await page.textContent("#extractionAlert"), /since T\+10 s/);
      await shot("sustained-no-selection");
      const tied = fixture({ excavation: S.RULES.excavationDwell });
      tied.step(310, 300); activeWorld = tied.w;
      await page.reload(); await idle();
      await page.evaluate(() => document.querySelector("#clearSelection").click());
      assert.match(await page.textContent("#extractionAlert"), /^COUPLING TIED · /);
      await shot("coupling-no-selection");
      activeWorld = w;
      S.applyCommands(w, enemy.side, { groups: [{ shipIds: [enemy.id], flight: { mode: "coast" } }] }, { assess: false });
      step(670);
      await page.reload(); await idle();
      await page.evaluate(() => document.querySelector("#clearSelection").click());
      assert.doesNotMatch(await page.textContent("#extractionAlert"), /FROZEN|TIED|resumed/i);
      await shot("clear-no-selection");
      assert.equal(worker.extraction.status, "working");
      assert.deepEqual(errors, []);
      await fs.writeFile(path.join(evidence, "measurements.json"), JSON.stringify(measurements, null, 2) + "\n");
    } finally { await browser.close(); }
  });
