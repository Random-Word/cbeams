"use strict";
const { findMapObject } = require("./helpers/browser.cjs");
const test = require("node:test");
const assert = require("node:assert/strict");
const { randomUUID, createHash } = require("node:crypto");
const { once } = require("node:events");
const fs = require("node:fs/promises");
const path = require("node:path");
const vm = require("node:vm");
const { createGameServer } = require("../game-server.cjs");
const System = require("../system-model.js");
const Fleet = require("../fleet-intelligence.js");
const Tutorial = require("../tutorial-scenario.js");
const Commands = require("../play-commands.js");
const { create: createClient } = require("../system-preview-client.js");
const { launch, diagnostics } = require("./helpers/browser.cjs");
let chromium;
try { ({ chromium } = require(process.env.PLAYWRIGHT || "playwright")); }
catch (error) { if (error.code !== "MODULE_NOT_FOUND") throw error; }

async function serve(t, basePath = "", options = {}) {
  const dir = path.resolve(".test-work", `worker-preview-${randomUUID()}`);
  const server = createGameServer({ logDir: dir, liveReplay: false, basePath, ...options });
  t.after(async () => {
    try { await server.shutdown(); }
    finally { await fs.rm(dir, { recursive: true, force: true }); }
  });
  server.listen(0);
  await once(server, "listening");
  const origin = `http://127.0.0.1:${server.address().port}`, root = origin + basePath;
  const page = await fetch(`${root}/system.html`);
  assert.equal(page.status, 200);
  const build = JSON.parse((await page.text()).match(/window\.CBEAMS_BUILD=(\{.*?\});/)[1]);
  const call = async (endpoint, token, body, headers) => {
    const response = await fetch(`${root}/api/system/matches${endpoint}`, {
      headers: { ...(token ? { Authorization: `Bearer ${token}` } : {}), "X-Cbeams-Token": build.token,
        "Content-Type": "application/json", Connection: "close", ...headers },
      ...(body === undefined ? {} : { method: "POST", body: JSON.stringify(body) }),
    });
    const text = await response.text();
    return { status: response.status, cache: response.headers.get("cache-control"), value: JSON.parse(text), text };
  };
  return { root, assetRoot: `${root}/build/${build.id}/`, async match(config) {
    const made = await call("", null, config);
    assert.equal(made.status, 201, made.text);
    const { matchId, players } = made.value;
    return (side, action = "", body, headers) => call(`/${matchId}${action ? `/${action}` : ""}`, players[side]?.token, body, headers);
  } };
}
async function deploy(call, side, alter = () => {}) {
  const view = (await call(side)).value;
  const plan = view.preset ? Tutorial.SUGGESTED_FLEET(view) : view.plan;
  alter(plan, view);
  const result = await call(side, "deploy", { plan });
  assert.equal(result.status, 200, result.text);
  return result.value;
}
async function browserWorker(assetRoot) {
  const assets = new Map(), pending = new Set(["system-preview-client.js", "system-preview-worker.js",
    "system-preview-shims.js", "system-model.js"]);
  for (const name of pending) {
    const url = new URL(name, assetRoot).href, response = await fetch(url);
    assert.equal(response.status, 200, url);
    assert.match(response.headers.get("content-type"), /text\/javascript/);
    const source = await response.text();
    assets.set(url, source);
    for (const [, dependency] of source.matchAll(/\brequire\(["']\.\/([\w-]+\.(?:js|cjs))["']\)/g)) pending.add(dependency);
  }
  const href = new URL("system-preview-worker.js", assetRoot).href;
  let reply, sequence = 0;
  const context = vm.createContext({ URL, TextEncoder, performance, location: { href },
    postMessage: value => { reply = structuredClone(value); },
    XMLHttpRequest: class {
      open(method, url, async) {
        assert.equal(method, "GET");
        assert.equal(async, false);
        assert.ok(url.startsWith(assetRoot), url);
        this.responseText = assets.get(url);
        assert.ok(this.responseText, url);
        this.status = 200;
      }
      send() {}
    },
  });
  vm.runInContext("self = globalThis", context);
  vm.runInContext(assets.get(href), context, { filename: href });
  return (type, content) => {
    const id = ++sequence;
    context.message = structuredClone({ id, type, ...content });
    vm.runInContext(`self.onmessage({ data: (function receive(value) {
      if (!value || typeof value !== "object") return value;
      if (Array.isArray(value)) return Array.from(value, receive);
      return Object.fromEntries(Object.entries(value).map(([key, child]) => [key, receive(child)]));
    })(message) })`, context);
    assert.equal(reply.id, id);
    return reply;
  };
}
async function boundary(call, side = "a") {
  const snapshot = await call(side, "planning-world");
  assert.equal(snapshot.status, 200, snapshot.text);
  assert.equal(snapshot.cache, "no-store");
  return snapshot.value;
}
async function parity(call, worker, turn, type, fields) {
  const body = { turn, ...fields }, local = worker(type, { body });
  const server = await call("a", type, body);
  if (server.status === 200) {
    assert.equal(local.ok, true, JSON.stringify(local.error));
    assert.deepEqual(local.result, server.value);
    return local.result;
  }
  assert.equal(local.ok, false, server.text);
  assert.deepEqual(local.error, { status: server.status, code: server.value.code, issues: server.value.issues,
    message: server.value.error });
  return local.error;
}

test("authenticated planning worlds reveal neither hidden relic placement nor opposing fleets", async t => {
  const host = await serve(t, "", { systemModel: System }), config = { seed: 1573, objectiveVisibility: "hidden-v1", budget: 75,
    controllers: { a: "external", b: "external" } };
  const hidden = [1, 20000];
  assert.notDeepEqual(...hidden.map(seed => System.create(config.seed, seed, config).relics.map(relic => relic.bodyId)));
  const snapshots = [], enemyPoses = [];
  for (const [index, relicSeed] of hidden.entries()) {
    const call = await host.match({ ...config, relicSeed });
    assert.equal((await call("no-player", "planning-world")).status, 403);
    const unavailable = await call("a", "planning-world");
    assert.equal(unavailable.status, 409);
    assert.equal(unavailable.value.code, "PLANNING_BOUNDARY_UNAVAILABLE");
    const quiet = await call("a", "planning-world", undefined, { Prefer: "cbeams-outcome" });
    assert.equal(quiet.status, 200);
    assert.deepEqual(quiet.value, { ok: false, code: unavailable.value.code, error: unavailable.value.error });
    await deploy(call, "a");
    const b = await deploy(call, "b", plan => {
      if (plan.arrivalGroups) for (const group of plan.arrivalGroups) group.entryBearing += index ? .2 : -.2;
      else plan.bearing += index ? .2 : -.2;
    });
    enemyPoses.push(b.own.map(ship => [ship.x, ship.y]));
    const { matchId, ...own } = await boundary(call);
    assert.match(matchId, /^[a-f0-9-]+$/);
    assert.equal(own.side, "a");
    assert.ok(own.world.ships.every(ship => ship.side === "a"));
    assert.deepEqual(Object.keys(own.world.intel), ["a"]);
    assert.doesNotMatch(JSON.stringify(own), /"(seed|relicSeed|serial|overdriveExposure|pendingReports|plans|rng)"\s*:/);
    assert.deepEqual(own.world.relics, []);
    assert.equal((await boundary(call, "b")).world.ships.every(ship => ship.side === "b"), true);
    snapshots.push(own);
  }
  assert.notDeepEqual(...enemyPoses);
  assert.deepEqual(...snapshots); // Match IDs are different by definition; every other field is invariant.
  assert.equal(JSON.stringify(snapshots[0]), JSON.stringify(snapshots[1]));
});

test("mounted worker uses the real loader and matches six-hull Ember Watch HTTP forecasts", { timeout: 90000 }, async t => {
  const host = await serve(t, "/cbeams"), worker = await browserWorker(host.assetRoot);
  const call = await host.match({ preset: "relic-tutorial-v1" });
  const view = await deploy(call, "a", plan => { plan.ships[0].modules.capture = 1; });
  const snapshot = await boundary(call);
  assert.equal(snapshot.boundaryRevision, view.boundaryRevision);
  assert.equal(worker("sync", { boundary: snapshot }).ok, true);
  const shipIds = view.own.map(ship => ship.id), [lead] = shipIds;
  const { bodyId } = view.publicRelicSites[0], body = view.bodies.find(row => row.id === bodyId);
  const { steps } = Commands.gatewayRoutes(view.gateways, view.own[0], 2, body)[0];
  const gate = view.gateways.find(row => row.layer === 2 && row.id === steps[0].nodeId), timeout = 21600;
  const legs = [
    { mode: "formation", id: "ember-form-up", leadId: lead, pattern: "line", spacing: 500,
      objective: { point: { x: gate.x, y: gate.y, vx: 0, vy: 0, layer: 2 } }, timeout },
    ...steps.map(({ nodeId, toLayer }) => ({ mode: "translate", nodeId, toLayer, timeout })),
    { mode: "orbit", bodyId, altitude: 160, timeout },
  ];
  const route = await parity(call, worker, snapshot.turn, "preview", {
    command: { duration: 600, groups: [{ shipIds, flight: { mode: "sequence", legs } }] }, horizon: 4000,
  });
  assert.equal(route.paths.length, 6);
  assert.deepEqual(route.paths[0].transitions.map(row => row.mode), ["formation", "translate", "translate", "orbit"]);
  const burns = await parity(call, worker, snapshot.turn, "preview", { horizon: 100, command: {
    duration: 600, groups: [{ shipIds: [lead], flight: { mode: "sequence", legs: [
      { mode: "burn", heading: 0, power: 1, duration: 10, emergencyPower: true },
      { mode: "burn", heading: 1, power: .5, duration: 20 },
    ] } }],
  } });
  assert.ok(burns.paths?.find(row => row.id === lead)?.heat?.burnoutProbability > 0, JSON.stringify(burns.issues));
  const invalid = await parity(call, worker, snapshot.turn, "preview", { horizon: -1, command: { duration: 600, groups: [] } });
  assert.equal(invalid.issues[0].code, "PREVIEW_HORIZON");
});

test("capture and ballistic aim match on a public layer-zero boundary", { timeout: 90000 }, async t => {
  const host = await serve(t), worker = await browserWorker(host.assetRoot);
  const call = await host.match({ scenario: "skirmish-v2", budget: 75, controllers: { a: "external", b: "external" } });
  await deploy(call, "a");
  await deploy(call, "b");
  const snapshot = await boundary(call);
  assert.equal(worker("sync", { boundary: snapshot }).ok, true);
  const hull = snapshot.world.ships.find(ship => ship.inventory.some(m => m.type === "capture"));
  const bodyId = "planet-4-moon-1";
  const result = await parity(call, worker, snapshot.turn, "preview", { horizon: 120, command: {
    duration: 60, groups: [{ shipIds: [hull.id], flight: { mode: "capture", bodyId } }],
  } });
  assert.ok(result.paths.some(row => row.id === hull.id && row.points.some(point => point.mode === "capture")));
  const plotted = await parity(call, worker, snapshot.turn, "ballistic", {
    request: { shipId: hull.id, bodyId, coastSeconds: 60, burnSeconds: 15 },
  });
  assert.equal(plotted.arriveAt, snapshot.world.time + 75);

  const live = System.create(1573, 73);
  for (const side of ["a", "b"]) System.deploy(live, side, System.observe(live, side).plan);
  const own = live.ships.find(ship => ship.side === "a"), enemy = live.ships.find(ship => ship.side === "b");
  Fleet.ensure(own).contacts.delivered = {
    id: "delivered", kind: "track", layer: own.layer, ownerId: own.id, epoch: 0, deliveredAt: 0,
    x: own.x + 1500, y: own.y, vx: own.vx, vy: own.vy, velocitySigma: .1, positionSigma: 2,
    sourceKey: enemy.id, _publicationSource: { hidden: "native hidden state" },
  };
  const privateWorld = System.planningProjection(live, "a", undefined, { browser: true }).world;
  assert.doesNotMatch(JSON.stringify(privateWorld), /"sourceKey"|"native hidden state"/);
  assert.equal(privateWorld.ships[0].receivedIntel.contacts.delivered.x, own.x + 1500);
  const command = { duration: 60, groups: [{ shipIds: [own.id], flight: { mode: "coast" } }] };
  const preview = { turn: live.turn, command, horizon: 60 };
  assert.equal(worker("sync", { boundary: { ...snapshot, turn: live.turn, world: privateWorld } }).ok, true);
  const local = worker("preview", { body: { ...preview, command: { ...command,
    groups: [{ shipIds: [own.id], flight: { mode: "coast", duration: undefined } }] } } });
  assert.equal(local.ok, true, JSON.stringify(local.error));
  assert.deepEqual(local.result, JSON.parse(JSON.stringify(System.preview(live, "a", preview.command, { horizon: preview.horizon }))));
});

test("the browser capture-binding hash matches Node's streamed SHA-256", () => {
  const { createHash: browserHash } = require("../system-preview-shims.js")["node:crypto"];
  for (const text of ["", "Ember 🚀", "1234567890".repeat(1000)]) {
    const streamed = browserHash("sha256").update("ok").update(text).digest("hex");
    assert.equal(streamed, createHash("sha256").update("ok").update(text).digest("hex"));
  }
});

test("Chromium runs ordinary Relic Run burn previews in a real worker", { skip: !chromium, timeout: 60000 }, async t => {
  const { root } = await serve(t, "", { liveReplay: true });
  const browser = await launch({ chromium }, { headless: true });
  try {
    const page = await browser.newPage({ viewport: { width: 1920, height: 1080 } });
    const problems = diagnostics(page), workers = [], worldResponses = [];
    let previewPosts = 0;
    page.on("worker", worker => workers.push(worker.url()));
    page.on("response", response => {
      if (new URL(response.url()).pathname.endsWith("/planning-world")) worldResponses.push(response.status());
    });
    page.on("request", request => {
      if (request.method() === "POST" && new URL(request.url()).pathname.endsWith("/preview")) previewPosts++;
    });
    await page.addInitScript(() => {
      window.previewWorkerErrors = [];
      window.Worker = class extends Worker {
        constructor(url, options) {
          super(url, options);
          if (!String(url).endsWith("/system-preview-worker.js")) return;
          this.addEventListener("error", event => window.previewWorkerErrors.push(event.message || "error"));
          this.addEventListener("messageerror", () => window.previewWorkerErrors.push("messageerror"));
          this.addEventListener("message", ({ data }) => {
            if (!data.ok) window.previewWorkerErrors.push(data.error.message);
          });
        }
      };
    });
    await page.goto(`${root}/system.html`);
    await page.locator("#map").click({ position: { x: 400, y: 500 } });
    for (const key of ["1", "b", "f"]) await page.locator("#map").press(key);
    await page.waitForFunction(() => window.__systemUI.state.view === null && !window.__systemUI.state.busy);
    assert.deepEqual(problems, [], "pre-match map interaction must not throw");
    await page.click("#setupOptions > summary");
    await page.click('[data-open-dialog="scenarioDialog"]');
    await page.selectOption("#opponent", "external");
    assert.equal(await page.inputValue("#pointsBudget"), "125");
    const creation = page.waitForResponse(response => response.url() === `${root}/api/system/matches` &&
      response.request().method() === "POST");
    await page.click("#newMatch");
    const { matchId, players } = await (await creation).json();
    await page.waitForFunction(() => window.__systemUI.state.view?.phase === "deployment" && !window.__systemUI.state.busy);
    assert.deepEqual(worldResponses, []);
    const endpoint = `${root}/api/system/matches/${matchId}`;
    const headers = { Authorization: `Bearer ${players.b.token}`, "Content-Type": "application/json" };
    const { plan } = await (await fetch(endpoint, { headers })).json();
    const deployed = await fetch(`${endpoint}/deploy`, { method: "POST", headers, body: JSON.stringify({ plan }) });
    assert.equal(deployed.status, 200, await deployed.text());
    await page.click("#deploy");
    await page.waitForFunction(() => window.__systemUI.state.view?.phase === "planning" && !window.__systemUI.state.busy);
    await findMapObject(page, "a-1");
    await page.locator("#map").press("n");
    await page.waitForFunction(() => {
      const { state } = window.__systemUI;
      return !state.previewing && state.paths.some(path => path.id === "a-1" && path.points.some(point => point.mode === "burn"));
    }, null, { timeout: 15000 });
    assert.deepEqual(problems, []);
    assert.deepEqual(worldResponses, [200]);
    assert.ok(workers.some(url => url.endsWith("/system-preview-worker.js")), workers.join("\n"));
    assert.deepEqual(await page.evaluate(() => window.previewWorkerErrors), []);
    assert.equal(previewPosts, 0);
  } finally {
    await browser.close();
  }
});

test("the browser transport keeps forecasts local, respawns on abort, and falls back only when needed", async () => {
  let loads = 0, fallbacks = 0, generation = 0, started, replyLate;
  const player = { matchId: "match", token: "credential", side: "b" };
  const view = { phase: "planning", matchId: player.matchId, side: player.side, turn: 1, boundaryRevision: 42 };
  const computing = new Promise(resolve => { started = resolve; });
  class Worker {
    constructor(url) { assert.equal(url, "/cbeams/build/id/system-preview-worker.js"); this.generation = ++generation; }
    terminate() { this.terminated = true; }
    postMessage({ id, type, body }) {
      assert.equal(this.terminated, undefined);
      if (body?.long) {
        started();
        replyLate = () => this.onmessage({ data: { id, ok: true, result: "stale" } });
        return;
      }
      queueMicrotask(() => this.onmessage({ data: { id, ok: true, result: type === "sync" ? null : this.generation } }));
    }
  }
  const client = createClient({ workerUrl: "/cbeams/build/id/system-preview-worker.js", WorkerClass: Worker,
    load: async () => { loads++; return { ...view, world: {} }; },
    fallback: async () => { fallbacks++; return "fallback"; },
  });
  client.sync(view, player);
  client.sync({ ...view }, player);
  assert.equal(await client.request("preview", { turn: 1 }, undefined, player), 1);
  const cancel = new AbortController();
  const old = client.request("preview", { turn: 1, long: true }, cancel.signal, player);
  await computing;
  cancel.abort();
  await assert.rejects(old, { name: "AbortError" });
  assert.equal(await client.request("preview", { turn: 1 }, undefined, player), 2);
  replyLate();
  assert.equal(loads, 1);
  assert.equal(fallbacks, 0);
  assert.equal(await client.request("preview", { turn: 1, command: { patternStrike: "token" } }, undefined, player), "fallback");
  const broken = createClient({ workerUrl: "/worker.js", WorkerClass: class {
    constructor() { throw new Error("Worker disabled by host policy."); }
  }, load: async () => ({ ...view, world: {} }), fallback: async () => "fallback" });
  broken.sync(view, player);
  assert.equal(await broken.request("preview", { turn: 1 }, undefined, player), "fallback");
});

test("the browser waits for a new observation after a transition and can retry the same boundary", async () => {
  let loads = 0;
  const player = { matchId: "match", token: "credential", side: "a" };
  const view = { phase: "planning", matchId: player.matchId, side: player.side, turn: 3, boundaryRevision: 7 };
  const client = createClient({
    workerUrl: "/worker.js",
    WorkerClass: class {
      postMessage({ id, type }) { queueMicrotask(() => this.onmessage({ data: { id, ok: true, result: type } })); }
    },
    load: async () => {
      if (++loads === 1) throw Object.assign(new Error("Both orders are sealed"), { code: "TURN_RESOLVING" });
      return { ...view, world: {} };
    },
    fallback: async () => assert.fail("A raced boundary should not fall back to a server forecast"),
  });
  client.sync({ ...view, phase: "deployment" }, player);
  client.sync(view, player);
  client.sync({ ...view, resolving: true }, player);
  await Promise.resolve();
  assert.equal(loads, 0, "a queued load must not start once execution has been observed");
  client.sync(view, player);
  await assert.rejects(client.request("preview", { turn: 3 }, undefined, player), { name: "AbortError" });
  assert.equal(client.needsObservation(), true);
  await assert.rejects(client.request("preview", { turn: 3 }, undefined, player), { name: "AbortError" });
  assert.equal(loads, 1, "edits must not re-request an unavailable boundary");
  client.sync({ ...view }, player);
  assert.equal(await client.request("preview", { turn: 3 }, undefined, player), "preview");
  assert.equal(client.needsObservation(), false);
  assert.equal(loads, 2);
});
