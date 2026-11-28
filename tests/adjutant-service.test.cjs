"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const http = require("node:http");
const path = require("node:path");
const { randomUUID } = require("node:crypto");
const { once } = require("node:events");
const { createGameServer } = require("../game-server.cjs");
const { createAdjutantService, synthesizeSpeech } = require("../adjutant-service.cjs");
const { createAdjutantBridge } = require("../adjutant-bridge.cjs");
const System = require("../system-model.js");
const { composeDefaultCaptains } = require("../skirmish-officers.cjs");
const Tutorial = require("../tutorial-scenario.js");

const png = { mimeType: "image/png",
  data: "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZsAAAAASUVORK5CYII=" };
const bearer = token => ({ Authorization: `Bearer ${token}` });
const humanMatch = { seed: 78213, budget: 75, scenario: "skirmish-v2", controllers: { a: "external", b: "external" } };
const contact = { id: "received-bearing", kind: "bearing", layer: 0, epoch: 0, deliveredAt: 0,
  receiverX: 200, receiverY: 400, bearing: .41, bearingSigma: .015, bands: { drive: { strength: 2 } } };

test("CLI captains opt out and fall back without a runtime or Copilot credentials", async () => {
  const logDir = path.resolve(".test-work", "unused-captain-defaults");
  assert.deepEqual(await composeDefaultCaptains({ env: { CBEAMS_CAPTAINS: "0", CBEAMS_OFFICERS: "decision1+luna",
    CBEAMS_DECISION1_ENDPOINT: "http://127.0.0.1:1", CBEAMS_DECISION_AUTH_ROOT: "unused" }, logDir }), { configuration: null });
  const fallback = await composeDefaultCaptains({ env: { PATH: "" }, logDir });
  assert.equal(fallback.configuration, null);
  assert.match(fallback.reason, /^Copilot (?:SDK runtime|credentials) unavailable$/);
  assert.equal(fallback.captainStrategy, undefined);
});

async function scratch() {
  const dir = path.resolve(".test-work", `adjutant-${randomUUID()}`);
  await fs.mkdir(dir, { recursive: true });
  return dir;
}

async function listen(server) {
  server.listen(0);
  await once(server, "listening");
  return `http://127.0.0.1:${server.address().port}`;
}

function request(base, route, { headers, body, method = body === undefined ? "GET" : "POST" } = {}) {
  // http.request retains the raw request target for the static path checks.
  return new Promise((resolve, reject) => {
    const data = body === undefined ? null : JSON.stringify(body);
    const req = http.request(`${base}`, { method, path: route,
      headers: { ...(data === null ? {} : { "Content-Type": "application/json", "Content-Length": Buffer.byteLength(data) }), ...headers },
      signal: AbortSignal.timeout(20000) }, async res => {
      try {
        const chunks = [];
        for await (const chunk of res) chunks.push(chunk);
        const bytes = Buffer.concat(chunks);
        resolve({ status: res.statusCode, headers: res.headers, bytes, json: () => JSON.parse(bytes.toString()) });
      } catch (error) { reject(error); }
    });
    req.once("error", reject);
    req.end(data);
  });
}

async function game(t, options = {}) {
  const logDir = options.logDir ?? await scratch();
  const server = createGameServer({ ...options, logDir, liveReplay: false });
  const base = await listen(server);
  t.after(async () => {
    try { if (server.listening) await server.shutdown(); }
    finally { await fs.rm(logDir, { recursive: true, force: true }); }
  });
  return { base, server, logDir, async create(params = humanMatch) {
    const mounted = options.basePath || "";
    const response = await request(base, `${mounted}/api/system/matches`, {
      headers: { "X-Cbeams-Token": server.operatorToken }, body: params,
    });
    assert.equal(response.status, 201, response.bytes.toString());
    const { matchId, players } = response.json();
    const route = `${mounted}/api/system/matches/${matchId}`;
    return { matchId, players, route, async player(side, action = "", body) {
      return request(base, route + (action ? `/${action}` : ""), { headers: bearer(players[side].token), body });
    } };
  } };
}

function mockStaff(logDir, run) {
  const stats = { opened: [], closed: [] };
  const adjutant = createAdjutantService({ logDir, model: "test-model", ttsSynthesizer: async speech => Buffer.from(JSON.stringify(speech)),
    sessionFactory: async options => {
      stats.opened.push(options);
      const sessionId = randomUUID();
      const byName = Object.fromEntries(options.tools.map(tool => [tool.name, tool]));
      return { sessionId, async sendAndWait({ prompt }) {
        const call = (name, args, identity = { sessionId }) => byName[name].handler(args, identity);
        const text = await Promise.resolve().then(() => run({ prompt, call, options }))
          .catch(error => { stats.failure = error; throw error; });
        return { data: { content: text } };
      }, async close() { stats.closed.push(options.workingDirectory); } };
    } });
  return { adjutant, stats };
}

async function tool(call, name, args, expected = "success") {
  const result = await call(name, args);
  assert.equal(result.resultType, expected, `${name}: ${result.textResultForLlm}`);
  return JSON.parse(result.textResultForLlm);
}

test("intro audio and manifest are cacheable on root and mounted URLs; unsafe paths do not resolve", async t => {
  const expected = ["intro-deployment", "intro-planning", "standby",
    ...[...Tutorial.MILESTONES, Tutorial.COMPLETE].map(row => row.clipId)].sort();
  for (const mount of ["", "/cbeams"]) {
    const { base } = await game(t, { basePath: mount });
    const root = `${mount}/audio/adjutant`;
    const served = await request(base, `${root}/manifest.json`);
    assert.equal(served.status, 200);
    assert.equal(served.headers["content-type"], "application/json");
    assert.equal(served.headers["cache-control"], "public, max-age=86400");
    const manifest = served.json();
    assert.equal(manifest.version, 1);
    assert.deepEqual(Object.keys(manifest.clips).sort(), expected);
    for (const id of expected) {
      const clip = manifest.clips[id];
      assert.equal(clip.file, `${id}.mp3`);
      assert.ok(clip.text.length > 10 && clip.durationSec > 1 && clip.durationSec < 14);
      const audio = await request(base, `${root}/${clip.file}`);
      assert.equal(audio.status, 200);
      assert.equal(audio.headers["content-type"], "audio/mpeg");
      assert.equal(audio.headers["cache-control"], "public, max-age=86400");
      assert.ok(audio.bytes.length > 12000 && audio.bytes.length < 160000);
      assert.deepEqual(audio.bytes, await fs.readFile(path.join(__dirname, `../audio/adjutant/${clip.file}`)));
    }
    for (const suffix of ["../adjutant/standby.mp3", "%2e%2e/adjutant/standby.mp3", "%2fstandby.mp3", "nested/standby.mp3", "missing.mp3"])
      assert.equal((await request(base, `${root}/${suffix}`)).status, 404, suffix);
  }
});

test("status does not launch a session; hosted staff routes remain local-only", async t => {
  const logDir = await scratch();
  const { adjutant, stats } = mockStaff(logDir, () => assert.fail("Status must not start a Copilot session"));
  const local = await game(t, { logDir, adjutant });
  const status = "/api/adjutant/status";
  assert.deepEqual((await request(local.base, status)).json(),
    { available: true, model: "test-model", mode: "local", ttsAvailable: true, reason: "" });
  assert.equal((await request(local.base, status, { headers: { Origin: "https://unrelated.example" } })).status, 403);
  const previous = process.env.CBEAMS_ADJUTANT;
  process.env.CBEAMS_ADJUTANT = "0";
  try { assert.equal((await request(local.base, status)).json().available, false); }
  finally {
    if (previous === undefined) delete process.env.CBEAMS_ADJUTANT;
    else process.env.CBEAMS_ADJUTANT = previous;
  }
  const origin = "https://play.example.test", headers = { Origin: origin, Host: "play.example.test" };
  const hosted = await game(t, { publicOrigin: origin, basePath: "/cbeams" });
  const pub = await request(hosted.base, `/cbeams${status}`, { headers });
  assert.equal(pub.status, 200);
  assert.deepEqual(pub.json(), { available: false, mode: "remote-bridge", ttsAvailable: false,
    reason: "Connect a local Adjutant bridge to use AI staff on a hosted server." });
  const match = await hosted.create();
  for (const route of [`${match.route}/adjutant/chat`, `${match.route}/adjutant/reset`, "/cbeams/api/adjutant/tts"])
    assert.equal((await request(hosted.base, route, { headers: { ...headers, ...bearer(match.players.a.token) }, body: {} })).status, 403);
  assert.equal(stats.opened.length, 0);
});

test("tutorial coaching context is closed, match-local, and can inspect a delivered lesson", async t => {
  const logDir = await scratch();
  let lesson;
  const { adjutant, stats } = mockStaff(logDir, async ({ call }) => {
    lesson = await tool(call, "inspect_situation", { facet: "tutorial" });
    await tool(call, "ping_ui", { kind: "control", uiTarget: "tutorialCard" });
    return "Fit the capture rig before you deploy.";
  });
  const host = await game(t, { logDir, adjutant });
  const preset = "relic-tutorial-v1", drill = await host.create({ preset }), ordinary = await host.create();
  const tutorial = { version: 1, presetId: preset, activeStepId: "fit-deploy", observedIds: [],
    skippedIds: [], blockerCode: "MISSING_CAPTURE_MODULE", evidenceRef: null, coaching: "guided" };
  const send = (match, context) => match.player("a", "adjutant/chat", { message: "Help with this step", uiContext: { tutorial: context } });
  for (const bad of [{ blockerCode: "unexpected" }, { activeStepId: "hidden" }, { observedIds: ["fit-deploy"] },
    { skippedIds: ["chart-transit", "chart-transit"] }, { evidenceRef: { enemyX: 123 } }])
    assert.equal((await send(drill, { ...tutorial, ...bad })).status, 400);
  assert.equal((await send(ordinary, tutorial)).status, 400);
  assert.equal(stats.opened.length, 0);
  const result = await send(drill, tutorial);
  assert.equal(result.status, 200);
  assert.equal(lesson.activeStepId, "fit-deploy");
  assert.deepEqual(lesson.conditions.map(chip => chip.met), [false, false]);
  assert.equal(result.json().uiActions[0].uiTarget, "tutorialCard");
});

test("authenticated native-shaped chat reviews and stages real drafts without sealing", async t => {
  const logDir = await scratch();
  let a, b;
  const { adjutant, stats } = mockStaff(logDir, async ({ prompt, call, options }) => {
    assert.ok(!prompt.includes(privateToken));
    assert.match(options.workingDirectory, /adjutant[/\\][a-f0-9-]+[/\\]a$/);
    assert.deepEqual(options.excludedTools, ["builtin:*", "mcp:*"]);
    assert.deepEqual(options.availableTools, ["custom:*"]);
    assert.equal(options.infiniteSessions.enabled, true);
    assert.equal((await options.onPermissionRequest({ kind: "shell" })).kind,
      "denied-no-approval-rule-and-could-not-request-from-user");
    const summary = await tool(call, "inspect_situation", { facet: "summary" });
    assert.equal(summary.side, "a");
    if (summary.phase === "deployment") {
      assert.equal((await tool(call, "inspect_situation", { facet: "catalog" })).budget, 75);
      const screen = await call("inspect_screen", {});
      assert.deepEqual(screen.binaryResultsForLlm, [{ ...png, type: "image" }]);
      assert.deepEqual(JSON.parse(screen.textResultForLlm), { phase: "deployment", layer: 2 });
      assert.equal((await call("inspect_screen", {})).binaryResultsForLlm, undefined);
      assert.equal((await call("inspect_screen", {}, { sessionId: "foreign" })).resultType, "failure");
      await tool(call, "validate_deployment", { plan: a.plan });
      const invalid = structuredClone(a.plan);
      invalid.ships[0].modules.drive++;
      const refused = await tool(call, "stage_deployment", { plan: invalid }, "failure");
      assert.equal(refused.issues?.[0]?.code, "FLEET_BUDGET_EXCEEDED");
      await tool(call, "stage_deployment", { preset: "made-up" }, "failure");
      await tool(call, "stage_deployment", { preset: "terns-75", note: "Check arrival groups." });
      await tool(call, "camera_action", { action: "fitDeployment" });
      await tool(call, "ping_ui", { kind: "control", uiTarget: "deploy", label: "Review here" });
      await tool(call, "ping_ui", { kind: "control", uiTarget: "submitButton" }, "failure");
      return "## Fleet check\n**Fit validated.** Review the [draft](https://example.test).";
    }
    const own = a.own.find(s => s.layer === 0 && s.inventory.some(m => m.type === "drive"));
    const enemy = b.own[0];
    const fleet = await tool(call, "inspect_situation", { facet: "fleet" });
    assert.ok(fleet.rows.some(ship => ship.id === own.id));
    assert.ok(!fleet.rows.some(ship => ship.id === enemy.id));
    const ship = await tool(call, "inspect_ship", { shipId: own.id });
    assert.equal(ship.inventory.length, own.inventory.length);
    assert.equal(ship.standing.flight.mode, own.flight.mode);
    await tool(call, "inspect_ship", { shipId: enemy.id }, "failure");
    await tool(call, "inspect_ship", { shipId: "unknown" }, "failure");
    const bearing = await tool(call, "inspect_contact", { contactId: contact.id });
    assert.equal(bearing.wedge.direction, contact.bearing);
    assert.equal(bearing.wedge.uncertainty, contact.bearingSigma);
    assert.deepEqual(bearing.bands, contact.bands);
    await tool(call, "inspect_contact", { contactId: enemy.id }, "failure");
    const groups = [{ shipIds: [own.id], flight: { mode: "coast" } }];
    const projected = await tool(call, "preview_orders", { command: { groups }, horizon: 60 });
    assert.ok(projected.paths.some(row => row.id === own.id && row.end.time > a.time), JSON.stringify(projected));
    const aim = await tool(call, "preview_ballistic", { body: { request: {
      shipId: own.id, bodyId: "planet-4-moon-1", coastSeconds: 60, burnSeconds: 15,
    } } });
    assert.equal(aim.shipId, own.id);
    const partial = await tool(call, "stage_orders", { groups, note: "Coast while reviewing the rest." });
    assert.ok(partial.awaitingOrders.length > 0 && partial.preview.paths.length);
    const complete = await tool(call, "stage_orders", { continueIds: a.own.filter(s => s.id !== own.id).map(s => s.id) });
    assert.ok(complete.validation && !complete.awaitingOrders.length, JSON.stringify(complete));
    await tool(call, "stage_orders", { holdIds: [enemy.id] }, "failure");
    await tool(call, "camera_action", { action: "focus", targetId: own.id });
    await tool(call, "camera_action", { action: "focus", targetId: enemy.id }, "failure");
    await tool(call, "ping_ui", { kind: "map", targetId: contact.id });
    await tool(call, "captain_voice", { shipId: enemy.id, line: "Not your hull." }, "failure");
    for (let i = 0; i < 3; i++) await tool(call, "captain_voice", { shipId: own.id, line: `Captain here. Review ${i + 1}.` });
    await tool(call, "captain_voice", { shipId: own.id, line: "One line too many." }, "failure");
    return "**Coast is ready for review.**";
  });
  const systemModel = { ...System, observe(world, side) {
    const observed = System.observe(world, side);
    if (side === "a" && observed.phase === "planning") return { ...observed, contacts: [...observed.contacts, contact] };
    return observed;
  } };
  const { base, server, create } = await game(t, { logDir, adjutant, systemModel, basePath: "/cbeams" });
  const match = await create();
  const privateToken = match.players.a.token;
  const chat = `${match.route}/adjutant/chat`;
  a = (await match.player("a")).json();
  for (const headers of [{}, bearer("wrong"), { Authorization: privateToken },
    { ...bearer(privateToken), Origin: "https://unrelated.example" }]) {
    assert.equal((await request(base, chat, { headers, body: { message: "Report" } })).status, 403);
  }
  assert.equal((await match.player("a", "adjutant/chat", { message: "Report", screenshot: { ...png,
    data: "A".repeat(512 * 1024 + 4) } })).json().code, "ADJUTANT_SCREENSHOT");
  assert.equal((await match.player("a", "adjutant/chat", { message: "A".repeat(768 * 1024) })).status, 413);
  const draft = await match.player("a", "adjutant/chat", { message: "Review fleet.", screenshot: png,
    uiContext: { phase: "deployment", layer: 2, playerToken: privateToken } });
  assert.equal(draft.status, 200, draft.bytes.toString());
  assert.equal(draft.json().spokenText, "Fleet check Fit validated. Review the draft.");
  assert.deepEqual(draft.json().uiActions.map(action => action.type), ["stage_deployment", "camera_action", "ping_ui"]);
  assert.equal((await match.player("a")).json().submitted, false);
  for (const side of ["a", "b"]) {
    const result = await match.player(side, "deploy", { plan: (await match.player(side)).json().plan });
    assert.equal(result.status, 200, result.bytes.toString());
  }
  a = (await match.player("a")).json(); b = (await match.player("b")).json();
  const orders = await match.player("a", "adjutant/chat", { message: "Preview and draft." });
  assert.equal(orders.status, 200, stats.failure?.stack || orders.bytes.toString());
  const reply = orders.json();
  assert.equal(reply.status, "ok");
  assert.deepEqual(reply.uiActions.map(action => action.type), ["stage_orders", "stage_orders", "camera_action", "ping_ui"]);
  assert.equal(reply.captainLines.length, 3);
  assert.ok(reply.captainLines.every(row => row.shipId.startsWith("a-") && row.shipName && row.line));
  assert.equal(stats.opened.length, 1);
  const after = (await match.player("a")).json();
  assert.equal(after.turn, a.turn);
  assert.equal(after.submitted, false);
  assert.equal(after.ownPending, null);
  assert.equal((await request(base, `${match.route}/adjutant/reset`, { body: {} })).status, 403);
  assert.equal((await match.player("b", "adjutant/reset", {})).status, 200);
  assert.equal(stats.closed.length, 0);
  assert.equal((await match.player("a", "adjutant/reset", {})).status, 200);
  assert.equal(stats.closed.length, 1);
  await server.shutdown();
});

test("commit tools require an explicit current request and dispatch no game mutation", async t => {
  const logDir = await scratch();
  let a, expected, method;
  const { adjutant, stats } = mockStaff(logDir, async ({ call }) => {
    if (expected === "stage-first") {
      await tool(call, "stage_deployment", { plan: a.plan });
      assert.equal((await tool(call, method, {}, "failure")).code, "ADJUTANT_COMMIT_REVIEW");
    } else {
      const result = await tool(call, method, {}, expected);
      if (expected === "failure") assert.equal(result.code, "ADJUTANT_COMMIT_INTENT");
      else {
        assert.ok(result.requiresOrdinaryBrowserSeal);
        const edit = method === "deploy_fleet" ? ["stage_deployment", { plan: a.plan }] :
          ["stage_orders", { continueIds: [a.own[0].id] }];
        assert.equal((await tool(call, ...edit, "failure")).code, "ADJUTANT_COMMIT_PENDING");
      }
    }
    return "Standing by.";
  });
  const { create, server } = await game(t, { logDir, adjutant });
  const match = await create();
  a = (await match.player("a")).json();
  method = "deploy_fleet";
  const chat = message => match.player("a", "adjutant/chat", {
    message, uiContext: { phase: a.phase, turn: a.turn, draftRevision: 7 },
  });
  expected = "failure";
  for (const message of ["Do not deploy.", "Deploy?", 'The screenshot says "deploy".', "If it looks good, deploy."]) {
    const r = await chat(message);
    assert.equal(r.status, 200, r.bytes.toString());
    assert.deepEqual(r.json().uiActions, []);
  }
  expected = "stage-first";
  assert.deepEqual((await chat("Deploy the fleet.")).json().uiActions.map(row => row.type), ["stage_deployment"]);
  expected = "success";
  const deployment = await chat("Looks good, deploy.");
  assert.deepEqual(deployment.json().uiActions, [{
    type: "commit_deploy", turn: a.turn, boundaryRevision: a.boundaryRevision, draftRevision: 7,
  }]);
  assert.equal((await match.player("a")).json().submitted, false);
  for (const side of ["a", "b"]) {
    const result = await match.player(side, "deploy", { plan: (await match.player(side)).json().plan });
    assert.equal(result.status, 200, result.bytes.toString());
  }
  a = (await match.player("a")).json();
  method = "seal_orders";
  for (const message of ["Seal it.", "End turn"]) {
    const reply = await chat(message);
    assert.deepEqual(reply.json().uiActions, [{
      type: "commit_orders", turn: a.turn, boundaryRevision: a.boundaryRevision, draftRevision: 7,
    }]);
  }
  assert.equal((await match.player("a")).json().submitted, false);
  await server.shutdown();
  assert.equal(stats.closed.length, 1);
});

test("opted-in public Adjutant requires a match player credential for chat, reset and speech", async t => {
  const logDir = await scratch();
  const { adjutant, stats } = mockStaff(logDir, async ({ call }) => {
    assert.equal((await tool(call, "inspect_situation", { facet: "summary" })).side, "b");
    return "Standing by.";
  });
  const origin = "https://play.example.test", host = "play.example.test";
  const hosted = await game(t, { logDir, adjutant: { ...adjutant, enabled: true }, publicOrigin: origin, basePath: "/cbeams" });
  const match = await hosted.create(), other = await hosted.create({ ...humanMatch, seed: 78214 });
  const same = { Host: host, Origin: origin };
  const status = "/cbeams/api/adjutant/status", tts = "/cbeams/api/adjutant/tts";
  assert.equal((await request(hosted.base, status, { headers: same })).json().available, true);
  const token = match.players.b.token, chat = `${match.route}/adjutant/chat`, reset = `${match.route}/adjutant/reset`;
  for (const [route, body] of [[chat, { message: "Report." }], [reset, {}], [tts, { matchId: match.matchId, text: "Standing by." }]]) {
    for (const credential of [undefined, "wrong", other.players.b.token, hosted.server.operatorToken]) {
      const headers = credential ? { ...same, ...bearer(credential) } : same;
      assert.equal((await request(hosted.base, route, { headers, body })).status, 403);
    }
  }
  const verified = { ...same, ...bearer(token) };
  assert.equal((await request(hosted.base, chat, { headers: verified, body: { message: "Report." } })).json().reply, "Standing by.");
  assert.equal((await request(hosted.base, tts, { headers: verified, body: { matchId: match.matchId, text: "Standing by." } }))
    .headers["content-type"], "audio/mpeg");
  assert.equal((await request(hosted.base, reset, { headers: verified, body: {} })).status, 200);
  assert.equal(stats.closed.length, 1);
  const previous = process.env.CBEAMS_ADJUTANT;
  process.env.CBEAMS_ADJUTANT = "0";
  try { assert.equal((await request(hosted.base, status, { headers: same })).json().mode, "remote-bridge"); }
  finally {
    if (previous === undefined) delete process.env.CBEAMS_ADJUTANT;
    else process.env.CBEAMS_ADJUTANT = previous;
  }
});

test("TTS routes sanitize speech and surface the browser fallback response", async t => {
  const logDir = await scratch();
  const { adjutant } = mockStaff(logDir, () => "");
  const local = await game(t, { logDir, adjutant });
  const route = "/api/adjutant/tts";
  const result = await request(local.base, route, { body: { text: "\u0000Hold\tposition.", role: "captain", shipId: "a-1" } });
  assert.equal(result.status, 200);
  assert.equal(result.headers["content-type"], "audio/mpeg");
  assert.deepEqual(JSON.parse(result.bytes.toString()), { text: "Hold position.", role: "captain", shipId: "a-1" });
  assert.equal((await request(local.base, route, { body: { text: "a".repeat(801) } })).json().code, "TTS_INPUT");
  assert.equal((await request(local.base, route, { headers: { Origin: "https://unrelated.example" }, body: { text: "Hold." } })).status, 403);
  await assert.rejects(() => synthesizeSpeech({ text: "\u0000" }), { code: "TTS_INPUT" });
  const unavailable = await game(t, { adjutant: { ...adjutant, synthesizeSpeech: async () => {
    throw Object.assign(new Error("Local speech unavailable."), { status: 501, code: "TTS_UNAVAILABLE" });
  } } });
  const fallback = await request(unavailable.base, route, { body: { text: "Hold." } });
  assert.equal(fallback.status, 501);
  assert.equal(fallback.json().code, "TTS_UNAVAILABLE");
});

test("bridge checks CORS, token and destination before fetching and uses only player-scoped game reads", async t => {
  const gameHost = await game(t, { basePath: "/cbeams" });
  const match = await gameHost.create();
  const a = (await match.player("a")).json();
  const { adjutant, stats } = mockStaff(gameHost.logDir, async ({ call, prompt }) => {
    assert.ok(!prompt.includes(match.players.a.token));
    assert.equal((await tool(call, "inspect_situation", { facet: "summary" })).side, "a");
    await tool(call, "validate_deployment", { plan: a.plan });
    await tool(call, "stage_deployment", { plan: a.plan });
    return "Fleet reviewed.";
  });
  const token = "offline-bridge-test", hostedOrigin = "https://play.example.test", route = "/api/adjutant/chat";
  const bridge = createAdjutantBridge({ token, port: 0, adjutant,
    allowOrigin: [`${hostedOrigin},http://localhost:*`, "http://127.0.0.1:*"] });
  const base = await listen(bridge);
  t.after(() => bridge.listening && new Promise((resolve, reject) => bridge.close(error => error ? reject(error) : resolve())));
  const headers = { ...bearer(token), Origin: gameHost.base };
  const status = "/api/adjutant/status";
  const preflight = await request(base, route, { method: "OPTIONS", headers: {
    Origin: hostedOrigin, "Access-Control-Request-Method": "POST", "Access-Control-Request-Headers": "authorization,content-type",
  } });
  assert.equal(preflight.status, 204);
  assert.equal(preflight.headers["access-control-allow-origin"], hostedOrigin);
  assert.equal(preflight.headers["access-control-allow-headers"], "Authorization, Content-Type");
  assert.equal((await request(base, status, { headers: { ...headers, Origin: "https://unrelated.example" } })).status, 403);
  assert.equal((await request(base, status, { headers: { Origin: gameHost.base } })).status, 401);
  assert.equal((await request(base, status, { headers })).json().available, true);
  const body = { serverUrl: `${gameHost.base}/cbeams`, matchId: match.matchId, playerToken: match.players.a.token, message: "Report." };
  assert.equal((await request(base, route, { headers: bearer("wrong"), body })).status, 401);
  for (const serverUrl of ["https://unapproved.example/cbeams", `https://user@play.example.test/cbeams`,
    `${gameHost.base}/cbeams?next=1`, "http://127.1:8787", `${gameHost.base}/cbeams/../`]) {
    const no = await request(base, route, { headers, body: { ...body, serverUrl } });
    assert.equal(no.status, 400, no.bytes.toString());
    assert.equal(no.json().code, "ADJUTANT_SERVER_URL");
  }
  assert.equal((await request(base, route, { headers, body: { ...body, playerToken: "wrong" } })).status, 403);
  assert.equal(stats.opened.length, 0);
  const reviewed = await request(base, route, { headers, body });
  assert.equal(reviewed.status, 200, reviewed.bytes.toString());
  assert.equal(reviewed.json().uiActions[0].type, "stage_deployment");
  assert.equal((await match.player("a")).json().submitted, false);
  assert.equal((await request(base, "/api/adjutant/reset", { headers, body })).status, 200);
  assert.equal(stats.closed.length, 1);
  assert.equal((await request(base, "/api/adjutant/tts", { headers, body: { text: "Standing by." } })).headers["content-type"], "audio/mpeg");
  assert.equal((await request(base, "/api/adjutant/reset", { headers: bearer("wrong"), body })).status, 401);

  const redirect = http.createServer((req, res) => {
    res.writeHead(307, { Location: `${gameHost.base}${match.route}` });
    res.end();
  });
  const redirectBase = await listen(redirect);
  t.after(() => new Promise(resolve => redirect.close(resolve)));
  assert.equal((await request(base, route, { headers, body: { ...body, serverUrl: redirectBase } })).status, 502);
  assert.equal(stats.opened.length, 1);
});
