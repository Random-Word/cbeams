"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const http = require("node:http");
const path = require("node:path");
const { createHash, randomUUID } = require("node:crypto");
const { once } = require("node:events");
const { createGameServer } = require("../game-server.cjs");
const { createAdjutantService, synthesizeSpeech } = require("../adjutant-service.cjs");
const { createAdjutantBridge } = require("../adjutant-bridge.cjs");
const System = require("../system-model.js");
const { composeDefaultCaptains } = require("../skirmish-officers.cjs");
const Tutorial = require("../tutorial-scenario.js");
const { compile } = require("../captain-orders.js");
const { events } = require("./helpers/adjutant-stream.cjs");
const { clipLimits } = require("../tools/generate-adjutant-audio.cjs");

const png = { mimeType: "image/png",
  data: "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZsAAAAASUVORK5CYII=" };
const bearer = token => ({ Authorization: `Bearer ${token}` });
const humanMatch = { seed: 78213, budget: 75, scenario: "skirmish-v2", controllers: { a: "external", b: "external" } };
const contact = { id: "received-bearing", kind: "bearing", layer: 0, epoch: 0, deliveredAt: 0,
  receiverX: 200, receiverY: 400, bearing: .41, bearingSigma: .015, bands: { drive: { strength: 2 } } };

test("CLI captains opt out and fall back without Decision-1 configuration or a Copilot SDK runtime", async t => {
  const home = await scratch(), logDir = path.join(home, "logs");
  t.after(() => fs.rm(home, { recursive: true, force: true }));
  const env = { HOME: home };
  const configured = { ...env, CBEAMS_OFFICERS: "decision1+luna", CBEAMS_DECISION1_ENDPOINT: "http://127.0.0.1:1" };
  assert.deepEqual(await composeDefaultCaptains({ env: { ...configured, CBEAMS_CAPTAINS: "0" }, logDir }), { configuration: null });
  assert.deepEqual(await composeDefaultCaptains({ env, logDir }), { configuration: null,
    reason: "Decision-1 not configured; set CBEAMS_DECISION1_ENDPOINT or ~/.cbeams/decision1.json. JS captains remain active." });
  assert.deepEqual(await composeDefaultCaptains({ env: configured, logDir, factories: {
    installedRuntime: async () => { throw new Error("SDK not installed"); },
  } }), { configuration: null, reason: "Copilot SDK runtime unavailable" });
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

test("Adjutant queues natural-language captain compilation for browser review without sealing", async t => {
  const logDir = await scratch();
  let own, enemy;
  const orders = "Retain the route and listen under pressure.";
  const { adjutant, stats } = mockStaff(logDir, async ({ call }) => {
    await tool(call, "stage_captain_orders", { shipId: enemy.id, orders }, "failure");
    const staged = await tool(call, "stage_captain_orders", { shipId: own.id, orders });
    assert.equal(staged.startsInBrowser, true);
    const seal = await tool(call, "seal_orders", {}, "failure");
    assert.equal(seal.code, "ADJUTANT_COMMIT_REVIEW");
    return "I’ve requested compilation of the captain’s orders.";
  });
  let compiles = 0;
  const captainStrategy = { id: "staff-compile", version: "1", capabilities: { conversation: true },
    async decide() { compiles++; } };
  const server = await game(t, { logDir, adjutant, captainStrategy });
  const match = await server.create();
  for (const side of ["a", "b"])
    assert.equal((await match.player(side, "deploy", { plan: (await match.player(side)).json().plan })).status, 200);
  const view = (await match.player("a")).json();
  own = view.own[0];
  enemy = (await match.player("b")).json().own[0];
  const response = await match.player("a", "adjutant/chat", { message: "Seal orders.", uiContext: { phase: view.phase, turn: view.turn } });
  assert.equal(response.status, 200, stats.failure?.stack || response.bytes.toString());
  assert.deepEqual(response.json().uiActions, [{ type: "stage_captain_orders", shipId: own.id, orders }]);
  assert.equal(compiles, 0, "the staff response leaves compilation to the browser’s boundary-bound draft controller");
  assert.equal((await match.player("a")).json().submitted, false);
});
test("Adjutant validates and stages private commander wake rules without sealing or replacing ship orders", async t => {
  const logDir = await scratch();
  let view, enemyId, patch;
  const { adjutant, stats } = mockStaff(logDir, async ({ call }) => {
    const standing = await tool(call, "inspect_situation", { facet: "wakes" });
    assert.equal(standing.wakeRules.find(rule => rule.id === "survey-evidence").enabled, false);
    for (const [rule, field] of [
      [{ event: "flight-plan-complete", shipIds: [enemyId] }, "shipIds"],
      [{ event: "survey-evidence", bodyIds: ["not-a-public-body"] }, "bodyIds"],
      [{ event: "cargo-fix", bodyIds: [view.bodies[0].id] }, "bodyIds"],
      [{ event: "match-complete" }, "event"],
    ]) {
      const error = await tool(call, "stage_wake_rules", { patch: { add: [rule] } }, "failure");
      assert.equal(error.code, "INVALID_COMMAND");
      assert.match(error.issues[0].path, new RegExp(field));
    }
    const staged = await tool(call, "stage_wake_rules", { patch, note: "Listen for this survey." });
    assert.equal(staged.stagedOnly, true);
    const projected = await tool(call, "inspect_situation", { facet: "wakes" });
    assert.deepEqual(projected.wakeRules, standing.wakeRules);
    assert.equal(projected.draftRules.at(-1).id, "wake-1");
    const draft = await tool(call, "inspect_situation", { facet: "draft" });
    assert.deepEqual(draft.command.continue, [view.own[0].id]);
    assert.equal((await tool(call, "seal_orders", {}, "failure")).code, "ADJUTANT_COMMIT_REVIEW");
    return "I staged a one-shot wake for that site.";
  });
  const server = await game(t, { logDir, adjutant });
  const match = await server.create({ ...humanMatch, decisionCadence: "fixed-planning" });
  for (const side of ["a", "b"])
    assert.equal((await match.player(side, "deploy", { plan: (await match.player(side)).json().plan })).status, 200);
  view = (await match.player("a")).json();
  enemyId = (await match.player("b")).json().own[0].id;
  patch = { add: [{ event: "survey-evidence", bodyIds: [view.bodies[0].id], once: true }] };
  const response = await match.player("a", "adjutant/chat", { message: "Seal orders.", uiContext: {
    phase: view.phase, turn: view.turn, draft: { command: { continue: [view.own[0].id], groups: [] } },
  } });
  assert.equal(response.status, 200, stats.failure?.stack || response.bytes.toString());
  const [action, ...extra] = response.json().uiActions;
  assert.deepEqual(extra, []);
  assert.deepEqual(action, { type: "stage_wake_rules", patch, note: "Listen for this survey.",
    rules: [...view.wakeRules, { id: "wake-1", enabled: true, ...patch.add[0] }], summary: { enabled: 14, disabled: 3, total: 17 } });
  const after = (await match.player("a")).json();
  assert.equal(after.submitted, false);
  assert.deepEqual(after.wakeRules, view.wakeRules);
});
test("live Adjutant can stage and voice a validated AI drill draft without sealing it", async t => {
  const logDir = await scratch();
  let view;
  const { adjutant, stats } = mockStaff(logDir, async ({ call, prompt }) => {
    const groups = JSON.parse(prompt.split("Use stage_orders with these own-hull groups: ")[1]?.split(". Stage both in one call")[0]);
    assert.deepEqual(groups, Tutorial.staffScreenOrders(view, compile).groups);
    const brief = await tool(call, "inspect_situation", { facet: "briefing" });
    assert.deepEqual(brief.fleet.rows.map(({ name }) => name), ["Vanguard", "Skirmisher"]);
    assert.equal(brief.tutorial.activeStepId, "adjutant-drafted");
    const result = await tool(call, "stage_orders", { groups });
    assert.ok(result.validation);
    await tool(call, "captain_voice", { shipId: view.own[0].id, line: "Shield reflex ready · fire/contact watch." });
    await tool(call, "captain_voice", { shipId: view.own[1].id, line: "Standing by." });
    return "**Check both courses** (before you seal). Speed 25 km/s.";
  });
  const server = await game(t, { logDir, adjutant });
  const match = await server.create({ preset: Tutorial.AI_CAPTAINS_ID });
  view = (await match.player("a")).json();
  const response = await match.player("a", "adjutant/chat", { message: Tutorial.STAFF_ORDER_REQUEST,
    uiContext: { phase: view.phase, turn: view.turn, tutorial: { version: Tutorial.VERSION,
      presetId: Tutorial.AI_CAPTAINS_ID, activeStepId: "adjutant-drafted", observedIds: [], skippedIds: [],
      blockerCode: null, evidenceRef: null, coaching: "guided" } } });
  assert.equal(response.status, 200, stats.failure?.stack || response.bytes.toString());
  const reply = response.json();
  assert.deepEqual(reply.uiActions.map(row => row.type), ["stage_orders"]);
  assert.deepEqual(reply.uiActions[0].groups.map(group => group.shipIds[0]), view.own.map(ship => ship.id));
  assert.deepEqual(reply.captainLines, [
    { shipId: view.own[0].id, shipName: "Vanguard", line: "Shield reflex ready · fire/contact watch.",
      spokenText: "Shield reflex ready, fire or contact watch.", speak: true },
    { shipId: view.own[1].id, shipName: "Skirmisher", line: "Standing by.", spokenText: "Standing by.", speak: false },
  ]);
  assert.equal(reply.spokenText, "Check both courses, before you seal. Speed 25 kilometres per second.");
  const after = (await match.player("a")).json();
  assert.equal(after.submitted, false);
  assert.equal(after.time, view.time);
});

test("intro audio is immutable only when versioned; raw path checks still apply to mounted URLs", async t => {
  const captions = new Map(Tutorial.AUDIO_CLIPS.map(row => [row.clipId, row.caption]));
  const drillClips = new Set(Tutorial.CURRICULUM.filter(sim => sim.predeployed)
    .flatMap(sim => sim.milestones.map(row => row.clipId)));
  const expected = ["intro-deployment", "intro-planning", "standby",
    ...captions.keys()].sort();
  assert.equal(drillClips.size, Tutorial.CURRICULUM.filter(sim => sim.predeployed)
    .reduce((n, sim) => n + sim.milestones.length, 0), "each drill milestone has its own clip");
  for (const mount of ["", "/cbeams"]) {
    const { base } = await game(t, { basePath: mount });
    const root = `${mount}/audio/adjutant`;
    const served = await request(base, `${root}/manifest.json?v=abc`);
    assert.equal(served.status, 200);
    assert.equal(served.headers["content-type"], "application/json");
    assert.equal(served.headers["cache-control"], "no-cache");
    const manifest = served.json();
    assert.equal(manifest.version, 1);
    assert.deepEqual(Object.keys(manifest.clips).sort(), expected);
    for (const id of expected) {
      const clip = manifest.clips[id];
      assert.equal(clip.file, `${id}.mp3`);
      const { maxSeconds, maxBytes } = clipLimits(id);
      if (captions.has(id)) assert.equal(clip.text, captions.get(id));
      assert.ok(clip.text.length > 10 && clip.durationSec > 1 && clip.durationSec < maxSeconds, id);
      const audio = await request(base, `${root}/${clip.file}`);
      assert.equal(audio.status, 200);
      assert.equal(audio.headers["content-type"], "audio/mpeg");
      assert.equal(audio.headers["cache-control"], "no-cache");
      assert.ok(audio.bytes.length > 12000 && audio.bytes.length < maxBytes, id);
      assert.equal(createHash("sha256").update(audio.bytes).digest("hex"), clip.sha256);
      assert.deepEqual(audio.bytes, await fs.readFile(path.join(__dirname, `../audio/adjutant/${clip.file}`)));
    }
    const versioned = `${root}/tutorial-fit-deploy.mp3?v=${manifest.clips["tutorial-fit-deploy"].sha256.slice(0, 16)}`;
    const audio = await request(base, versioned);
    assert.equal(audio.status, 200);
    assert.equal(audio.headers["cache-control"], "public, max-age=31536000, immutable");
    assert.equal((await request(base, `${root}/tutorial-fit-deploy.mp3?v=`)).headers["cache-control"], "no-cache");
    assert.equal((await request(base, versioned, { method: "HEAD" })).status, 404);
    for (const suffix of ["../adjutant/standby.mp3", "%2e%2e/adjutant/standby.mp3", "%2fstandby.mp3", "nested/standby.mp3", "missing.mp3"])
      assert.equal((await request(base, `${root}/${suffix}?v=abc`)).status, 404, suffix);
  }
});

test("status does not launch a session; hosted staff routes remain local-only", async t => {
  const logDir = await scratch();
  const { adjutant, stats } = mockStaff(logDir, () => assert.fail("Status must not start a Copilot session"));
  const local = await game(t, { logDir, adjutant: { ...adjutant, live: false } });
  const status = "/api/adjutant/status";
  const { liveAvailable, liveVoices, liveModel, liveVoice, ...localStaff } = (await request(local.base, status)).json();
  assert.equal(liveAvailable, false);
  assert.deepEqual(localStaff,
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
  const { liveAvailable: hostedLive, liveVoices: hostedVoices, liveModel: hostedModel, liveVoice: hostedVoice, ...hostedStaff } = pub.json();
  assert.equal(hostedLive, false);
  assert.deepEqual(hostedStaff, { available: false, mode: "remote-bridge", ttsAvailable: false,
    reason: "Connect a local Adjutant bridge to use AI staff on a hosted server." });
  const match = await hosted.create();
  for (const route of [`${match.route}/adjutant/chat`, `${match.route}/adjutant/reset`,
    `${match.route}/adjutant/live/session`, "/cbeams/api/adjutant/tts"])
    assert.equal((await request(hosted.base, route, { headers: { ...headers, ...bearer(match.players.a.token) }, body: {} })).status, 403);
  assert.equal(stats.opened.length, 0);
});

test("tutorial coaching context is closed, match-local, and can inspect a delivered lesson", async t => {
  const logDir = await scratch();
  let lesson;
  const { adjutant, stats } = mockStaff(logDir, async ({ call }) => {
    lesson = await tool(call, "inspect_situation", { facet: "tutorial" });
    for (const uiTarget of ["captureModule", "extractorHull", "adjutantLive"])
      await tool(call, "ping_ui", { kind: "control", uiTarget });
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
  assert.deepEqual(result.json().uiActions.map(action => action.uiTarget), ["captureModule", "extractorHull", "adjutantLive"]);

  const sensor = await host.create({ preset: "drill-sensors-v1" });
  const sensorContext = { ...tutorial, presetId: "drill-sensors-v1", activeStepId: "ranged-fix",
    observedIds: ["bearing-observed"], blockerCode: null, evidenceRef: "bearing-only" };
  assert.equal((await send(sensor, tutorial)).status, 400);
  assert.equal((await send(sensor, { ...sensorContext, activeStepId: "fit-deploy" })).status, 400);
  assert.equal((await send(sensor, sensorContext)).status, 200);
  assert.equal(lesson.simulation, "Sensor Localization");
  assert.equal(lesson.activeStepId, "ranged-fix");
  assert.match(lesson.conceptNotes[0], /baseline/);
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
      assert.equal((await tool(call, "inspect_situation", { facet: "overview" })).available, false);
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
    const overview = await tool(call, "inspect_situation", { facet: "overview" });
    assert.equal(overview.draftStatus, "included");
    const members = overview.groups.flatMap(g => g.members);
    assert.equal(members.find(m => m.id === own.id).draft, "coast");
    assert.ok(!members.some(m => m.id === enemy.id));
    const page = await tool(call, "inspect_situation", { facet: "overview", page: { path: ["groups"] } });
    assert.equal(page.facet, "overview");
    assert.ok(page.page);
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

test("TTS routes sanitize speech, support the opening chime and surface availability errors", async t => {
  const logDir = await scratch();
  const { adjutant } = mockStaff(logDir, () => "");
  const local = await game(t, { logDir, adjutant });
  const route = "/api/adjutant/tts";
  const result = await request(local.base, route, { body: { text: "\u0000Hold\tposition · EW off.", role: "captain", shipId: "a-1" } });
  assert.equal(result.status, 200);
  assert.equal(result.headers["content-type"], "audio/mpeg");
  assert.deepEqual(JSON.parse(result.bytes.toString()), { text: "Hold position, electronic warfare off.", role: "captain", shipId: "a-1", chime: false });
  const chimed = await request(local.base, route, { body: { text: "**Hold.**", chime: true } });
  assert.deepEqual(chimed.json(), { text: "Hold.", role: "adjutant", shipId: "", chime: true });
  assert.equal((await request(local.base, route, { body: { text: "a".repeat(1601) } })).json().code, "TTS_INPUT");
  assert.equal((await request(local.base, route, { headers: { Origin: "https://unrelated.example" }, body: { text: "Hold." } })).status, 403);
  await assert.rejects(() => synthesizeSpeech({ text: "\u0000" }), { code: "TTS_INPUT" });
  const unavailable = await game(t, { adjutant: { ...adjutant, synthesizeSpeech: async () => {
    throw Object.assign(new Error("Local speech unavailable."), { status: 501, code: "TTS_UNAVAILABLE" });
  } } });
  const fallback = await request(unavailable.base, route, { body: { text: "Hold." } });
  assert.equal(fallback.status, 501);
  assert.equal(fallback.json().code, "TTS_UNAVAILABLE");
});

test("disconnecting an HTTP speech request aborts the render after the body has been read", { timeout: 5000 }, async t => {
  let started, cancelled;
  const ready = new Promise(resolve => { started = resolve; }), aborted = new Promise(resolve => { cancelled = resolve; });
  const { base } = await game(t, { adjutant: {
    chat() {}, reset() {}, capability() {},
    synthesizeSpeech: (_input, { signal }) => new Promise((_, reject) => {
      signal.addEventListener("abort", () => { cancelled(); reject(signal.reason); }, { once: true });
      started();
    }),
  } });
  const req = http.request(`${base}/api/adjutant/tts`, { method: "POST" });
  req.on("error", () => {});
  req.end(JSON.stringify({ text: "Orders received." }));
  await ready;
  req.destroy();
  await aborted;
});

test("the briefing bounds fleet and contact detail and keeps own incoming fire visible", async t => {
  const logDir = await scratch(), matchId = randomUUID();
  const own = Array.from({ length: 28 }, (_, i) => ({ id: `a-${i}`, name: `Hull ${i}`, layer: 0, x: i * 4, y: 0,
    hp: 51, maxHp: 60, modules: { drive: 9, shield: 1 }, flight: { mode: "burn", duration: 80, startedAt: 55 },
    inventory: Array.from({ length: 10 }, (_, j) => ({ id: `a-${i}-m-${j}`, hp: 6,
      ...(j ? { type: "drive" } : { type: "shield", shieldCharge: 30 }) })) }));
  const limits = { minDuration: 60, maxDuration: 120, defaultDuration: 120, maxPreviewHorizon: 3600 };
  const sweptClear = { at: 55, observerId: "a-0", rangeKm: 91, activeRangeKm: 140, coverage: "center" };
  const { adjutant, stats } = mockStaff(logDir, async ({ call }) => {
    const brief = await tool(call, "inspect_situation", { facet: "briefing" });
    assert.ok(Buffer.byteLength(JSON.stringify(brief)) < 8000);
    assert.deepEqual(brief.rollout, limits);
    assert.equal(brief.fleet.total, 28);
    assert.equal(brief.fleet.rows.length, 12);
    assert.equal(brief.fleet.rows[0].liveModuleIds.length, 8);
    assert.equal(brief.fleet.rows[0].standing.activeMode, "burn");
    assert.equal(brief.contacts.rows.length, 6);
    assert.equal(brief.contacts.rows.find(c => c.kind === "bearing").rangeKm, null);
    assert.equal(brief.contacts.rows.find(c => c.kind === "track").positionSigmaKm, 4);
    const ghost = brief.contacts.rows.find(c => c.id === "track-9");
    assert.deepEqual(ghost.sweptClear, sweptClear);
    assert.deepEqual(ghost.pinnedBy, [{ shipId: "a-0", shipName: "Hull 0", tasks: ["shield"] }]);
    assert.deepEqual(brief.draft, { current: true, revision: 3, groups: 1, continued: 1, held: 0, duration: 120 });
    assert.deepEqual(brief.alerts, { side: 1, affectedHulls: 0, transitionFailure: false });
    assert.deepEqual(brief.recentCombat.stopReasons, ["own-material-damage"]);
    assert.equal(brief.recentCombat.counts["combat-light-received"], 9);
    const [damaged] = brief.recentCombat.hulls.rows;
    assert.deepEqual([damaged.shipId, damaged.hpLost, damaged.shieldCharge, damaged.shieldNetLoss], ["a-0", 9, 30, 70]);
    assert.deepEqual(brief.recentCombat.events.map(e => e.type), ["combat-light-received", "combat-shield"]);
    assert.ok(!JSON.stringify(brief).includes("undelivered-opponent"));
    const overflow = await tool(call, "inspect_situation", { facet: "fleet", page: { offset: 24 } });
    assert.deepEqual(overflow.rows.map(s => s.id), own.slice(24).map(s => s.id));
    const { publicPhysics } = await tool(call, "inspect_situation", { facet: "catalog" });
    const { SENSOR, RULES } = require("../system-primitives.js");
    assert.equal(publicPhysics.laser.maxReachKm, RULES.engagementRange);
    assert.equal(publicPhysics.laser.beamWaistKm, SENSOR.beamWaist);
    assert.equal(publicPhysics.laser.pulseEnergyPerModule, SENSOR.laserPower * SENSOR.pulseDuration);
    assert.match(publicPhysics.laser.notes, /spreading/);
    assert.equal(publicPhysics.activeSensor.referenceRangeKm, require("../spectral-law.js").LAW.activeReference);
    assert.equal(publicPhysics.drive.ratedForcePerModule, require("../module-physics.js").driveRatedForce());
    assert.equal(publicPhysics.shield.capacityPerModule, SENSOR.shieldCapacity);
    return "Vanguard took fire.";
  });
  t.after(async () => { await adjutant.close(); await fs.rm(logDir, { recursive: true, force: true }); });
  await adjutant.chat({ matchId, side: "a", message: "Report.", uiContext: { draftRevision: 3,
    draft: { command: { groups: [{ shipIds: ["a-0"], systems: { shield: { mode: "track", targetId: "track-9" } } }],
      continue: ["a-1"], duration: 120 } } },
    adapter: { getObservation: async () => ({ matchId, side: "a", phase: "planning", turn: 1, time: 60, commandLimits: limits, own,
      alerts: [{ kind: "damage" }], contacts: [{ ...contact, epoch: 59 },
        ...Array.from({ length: 10 }, (_, i) => ({ id: `track-${i}`, kind: "track", layer: 0, x: 800 + i * 50,
          y: 300, positionSigma: 4, epoch: 58 - i, deliveredAt: 60, ...(i === 9 && { stale: true, sweptClear }) }))],
      turnReport: { startTime: 0, endTime: 60, rollout: { actualDuration: 60, interrupted: true, causes: [{ reason: "own-material-damage" }] },
        counts: { "combat-light-received": 9 }, ships: { "a-0": { counts: { "combat-light-received": 9, "combat-shield": 5 } } },
        shieldAtStart: { "a-0": 100 }, hardwareLoss: [{ shipIdAtStart: "a-0", hpLost: 9 }] },
      events: [{ shipId: "a-0", type: "combat-light-received", at: 48, incidenceBearing: 0.6 },
        { shipId: "a-0", type: "combat-shield", time: 51 }, { shipId: "undelivered-opponent", type: "combat-damage", at: 52 }] }) } })
    .catch(error => { throw stats.failure ?? error; });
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
  assert.equal((await request(base, "/api/adjutant/tts", { headers, body: { text: "Standing by." } })).status, 400);
  const { message, ...speechScope } = body;
  assert.equal((await request(base, "/api/adjutant/tts", { headers,
    body: { ...speechScope, text: "Standing by." } })).headers["content-type"], "audio/mpeg");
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

test("Adjutant discovery fits raw and expanded budgets and the broker enforces the full syntax", async t => {
  const logDir = await scratch();
  const { assertToolBudget } = require("./helpers/token-budget.cjs");
  const { adjutant, stats } = mockStaff(logDir, async ({ options, prompt, call }) => {
    const { raw, expanded } = assertToolBudget(options.tools, [27200, 27600], "Adjutant");
    t.diagnostic(`Adjutant schemas: ${raw} raw bytes, ${expanded} dereferenced; persona: ${Buffer.byteLength(options.systemMessage.content)} bytes`);
    const situation = options.tools.find(t => t.name === "inspect_situation");
    assert.ok(situation.parameters.properties.facet.enum.includes("orderHistory"));
    assert.ok(Buffer.byteLength(options.systemMessage.content) <= 1750);
    assert.ok(Buffer.byteLength(prompt) <= 140);
    const { schema } = await tool(call, "inspect_order_fields", { section: "captain", path: ["responses", "[]"] });
    assert.ok(schema.properties.orders);
    await tool(call, "inspect_order_fields", { section: "captain", path: ["compiled"] }, "failure");
    const { schema: squadrons } = await tool(call, "inspect_order_fields", { section: "squadrons", path: ["[]"] });
    const upsert = squadrons.oneOf.findIndex(branch => branch.properties.kind?.const === "upsert");
    assert.ok(upsert >= 0);
    const { schema: blocks } = await tool(call, "inspect_order_fields", {
      section: "squadrons", path: ["[]", upsert, "squadron", "blocks", "[]"],
    });
    assert.ok(blocks.oneOf.some(branch => branch.properties.type.const === "custom" && branch.required.includes("params")));
    const bad = await tool(call, "preview_orders", { command: { groups: [{ shipIds: ["a-1"],
      moduleMissions: { "a-laser-1": { mode: "auto", nonexistent: true } } }] } }, "failure");
    assert.ok(bad.issues.some(issue => issue.path.includes("nonexistent")), JSON.stringify(bad));
    const first = await tool(call, "inspect_situation", { facet: "draft" });
    assert.ok(first.page.items.some(item => item.key === "command" && item.expand));
    assert.ok(!first.page.items.some(item => item.key === "plan"));
    const result = await tool(call, "inspect_situation", { facet: "draft", page: { path: ["command", "groups"], offset: 75 } });
    assert.deepEqual(result.page.items[0].value, groups[75]);
    return "Standing by.";
  });
  t.after(async () => { await adjutant.close(); await fs.rm(logDir, { recursive: true, force: true }); });
  const groups = Array.from({ length: 100 }, (_, i) => ({ shipIds: [`a-${i}`], captain: { briefing: "Review coverage. ".repeat(9) } }));
  const matchId = randomUUID();
  try {
    const reply = await adjutant.chat({ matchId, side: "a", message: "Report.", uiContext: { draft: { command: { groups } } },
      adapter: { getObservation: async () => ({ matchId, side: "a", phase: "planning", turn: 1, time: 60,
        own: [], contacts: [], plan: { ships: Array(200).fill({ modules: { drive: 8 } }) } }) } });
    assert.ok(reply.toolCalls.some(c => c.name === "inspect_order_fields" && c.ok && c.label === "Inspect order syntax"));
  } catch (error) { throw stats.failure || error; }
});

test("compact wire hints do not loosen validation for nested captain, squadron or deployment orders", async t => {
  const logDir = await scratch(), matchId = randomUUID();
  const { adjutant, stats } = mockStaff(logDir, async ({ call }) => {
    const invalidCaptain = { orders: "Observe.", reviewSeconds: 30, fallback: "continue", responses: [],
      authority: { flightModes: [], systems: [] }, watch: { unknownWakeRule: true } };
    const command = { groups: [{ shipIds: ["a-own"], captain: invalidCaptain }] };
    const staged = await tool(call, "stage_orders", command, "failure");
    const compared = await tool(call, "preview_orders", {
      alternatives: [{ name: "Compare", command }], horizon: 60,
    }, "failure");
    for (const result of [staged, compared]) {
      assert.equal(result.code, "INVALID_COMMAND");
      assert.match(result.issues[0].path, /\.captain\.watch\.unknownWakeRule$/);
    }
    const invalidSquadrons = { squadrons: [{ kind: "set-phase", id: "sq-1", phase: 17 }] };
    for (const args of [{ command: invalidSquadrons }, { alternatives: [{ name: "Compare", command: invalidSquadrons }], horizon: 60 }]) {
      const result = await tool(call, "preview_orders", args, "failure");
      assert.equal(result.code, "INVALID_COMMAND");
      assert.match(result.issues[0].path, /\.squadrons\[0\]\.phase$/);
    }
    const plan = { bearing: 0, heading: 0, speed: 240,
      ships: [{ id: "a-own", name: "Own", offset: 0,
        modules: { drive: -1, sensor: 0, warhead: 0, shield: 0, deceiver: 0, laser: 0, capture: 0 } }] };
    for (const name of ["validate_deployment", "stage_deployment"]) {
      const result = await tool(call, name, { plan }, "failure");
      assert.equal(result.code, "INVALID_COMMAND");
      assert.match(result.issues[0].path, /\.ships\[0\]\.modules\.drive$/);
    }
    return "Invalid drafts were declined.";
  });
  t.after(async () => { await adjutant.close(); await fs.rm(logDir, { recursive: true, force: true }); });
  const result = await adjutant.chat({ matchId, side: "a", message: "Review these drafts.",
    adapter: { getObservation: async () => ({ matchId, side: "a", phase: "deployment", own: [] }) } }).catch(error => {
    throw stats.failure || error;
  });
  assert.equal(result.reply, "Invalid drafts were declined.");
});

function streamingStaff(logDir) {
  const stats = { opened: 0, closed: 0, aborts: 0, unsubscriptions: 0, steering: [] };
  const adjutant = createAdjutantService({ logDir, sessionFactory: async options => {
    const sessionId = `private-${++stats.opened}`;
    let listen, rejectActive;
    const call = (name, args) => options.tools.find(tool => tool.name === name).handler(args, { sessionId });
    const delta = (messageId, deltaContent) => listen({ type: "assistant.message_delta", data: { messageId, deltaContent } });
    return {
      sessionId, on(callback) {
        assert.equal(listen, undefined);
        listen = callback;
        return () => { listen = undefined; stats.unsubscriptions++; };
      },
      async sendAndWait({ prompt }) {
        if (prompt.endsWith("Follow-up.")) { delta("follow-up", "Still here."); return "Still here."; }
        try {
          listen({ type: "assistant.message_delta", data: { agentId: "child", deltaContent: "Private child response" } });
          delta("opening", "Checking fleet.");
          await tool(call, "inspect_situation", { facet: "fleet" });
          if (prompt.endsWith("Test failures."))
            await tool(call, "inspect_ship", { shipId: "hidden-ship" }, "failure");
          listen({ type: "assistant.turn_start", data: {} });
          delta("answer", "Fleet inspected.");
          if (prompt.endsWith("Hold open.")) await new Promise((_, reject) => { rejectActive = reject; });
          return "Fleet inspected.";
        } finally { rejectActive = undefined; }
      },
      async send(input) { stats.steering.push(input); },
      async abort() { stats.aborts++; rejectActive?.(new Error("Aborted by player.")); },
      async close() { stats.closed++; },
    };
  } });
  return { adjutant, stats };
}

test("root deltas separate the tool prelude and retain only player-safe records", async t => {
  const logDir = await scratch(), { adjutant, stats } = streamingStaff(logDir), matchId = randomUUID();
  t.after(async () => { await adjutant.close(); await fs.rm(logDir, { recursive: true, force: true }); });
  const seen = [];
  const result = await adjutant.chat({ matchId, side: "a", message: "Test failures.", onEvent: value => seen.push(value),
    adapter: { getObservation: async () => ({ matchId, side: "a", phase: "planning", turn: 1, time: 60, own: [], contacts: [] }) } });
  assert.deepEqual(seen.map(event => event.type), ["delta", "tool_start", "tool_end", "tool_start", "tool_end", "delta_reset", "delta"]);
  assert.deepEqual(seen.filter(event => event.type === "delta").map(({ messageId, text }) => [messageId, text]),
    [["opening", "Checking fleet."], ["answer", "Fleet inspected."]]);
  assert.deepEqual(result.toolCalls, seen.filter(event => event.type === "tool_end").map(({ type, ...record }) => record));
  assert.deepEqual(result.toolCalls.map(({ id, label, ok }) => [id, label, ok]),
    [["tool-1", "Inspect fleet", true], ["tool-2", "Inspect ship", false]]);
  assert.match(result.toolCalls[1].summary, /own hull/);
  assert.doesNotMatch(JSON.stringify(seen), /hidden-ship|Private child response/);
  assert.equal(result.reply, "Fleet inspected.");
  assert.equal(stats.unsubscriptions, 1);
});

for (const [message, toolName] of [["Stage this fleet.", "stage_deployment"], ["Deploy the fleet.", "deploy_fleet"]]) {
  test(`interrupted replies discard ${toolName} without losing non-mutating cues`, async t => {
    const logDir = await scratch(), scope = { matchId: randomUUID(), side: "a" };
    const plan = { bearing: 0, heading: 0, speed: 240,
      ships: [{ id: "a-own", name: "Own", offset: 0,
        modules: { drive: 1, sensor: 0, warhead: 0, shield: 0, deceiver: 0, laser: 0, capture: 0 } }] };
    const { adjutant, stats } = mockStaff(logDir, async ({ call }) => {
      await tool(call, toolName, toolName === "stage_deployment" ? { plan } : {});
      await tool(call, "ping_ui", { kind: "control", uiTarget: "deploy" });
      assert.deepEqual(await adjutant.interrupt(scope), { status: "interrupted" });
      return "Standing by.";
    });
    t.after(async () => { await adjutant.close(); await fs.rm(logDir, { recursive: true, force: true }); });
    const adapter = { getObservation: async () => ({ ...scope, phase: "deployment", own: [] }),
      validate: async () => ({ valid: true }) };
    const result = await adjutant.chat({ ...scope, message, adapter }).catch(error => { throw stats.failure || error; });
    assert.equal(result.status, "interrupted");
    assert.deepEqual(result.toolCalls.map(({ name, ok }) => [name, ok]), [[toolName, true], ["ping_ui", true]]);
    assert.deepEqual(result.uiActions, [{ type: "ping_ui", kind: "control", uiTarget: "deploy" }]);
  });
}

test("steering a first reply during session startup reports idle, not unsupported", async t => {
  const logDir = await scratch(), scope = { matchId: randomUUID(), side: "a" };
  let starting, open;
  const startup = new Promise(resolve => { starting = resolve; }), gate = new Promise(resolve => { open = resolve; });
  const adjutant = createAdjutantService({ logDir, sessionFactory: async () => {
    starting();
    await gate;
    return { sessionId: "starting-session", sendAndWait: async () => "Standing by.",
      send: async () => assert.fail("Cannot steer before the first turn starts"), close: async () => {} };
  } });
  t.after(async () => { open(); await adjutant.close(); await fs.rm(logDir, { recursive: true, force: true }); });
  const reply = adjutant.chat({ ...scope, message: "Report.", adapter: {
    getObservation: async () => ({ ...scope, phase: "planning", own: [] }),
  } });
  await startup;
  await assert.rejects(adjutant.steer({ ...scope, message: "Summarize instead." }), { status: 409, code: "ADJUTANT_IDLE" });
  open();
  assert.equal((await reply).reply, "Standing by.");
});

for (const mode of ["game server", "loopback bridge"]) {
  test(`${mode} streams private chat, steers and interrupts on the same session, and preserves JSON chat`, { timeout: 20000 }, async t => {
    const logDir = await scratch(), { adjutant, stats } = streamingStaff(logDir);
    const host = await game(t, { logDir, ...(mode === "game server" ? { adjutant } : {}) });
    const match = await host.create();
    let base = host.base, path = `${match.route}/adjutant`, token = match.players.a.token, bridgeBody = {};
    if (mode === "loopback bridge") {
      const bridge = createAdjutantBridge({ port: 0, token: "local-bridge-token", adjutant });
      base = await listen(bridge); path = "/api/adjutant"; token = bridge.bridgeToken;
      bridgeBody = { serverUrl: host.base, playerToken: match.players.a.token, matchId: match.matchId };
      t.after(() => new Promise(resolve => { bridge.close(resolve); bridge.closeAllConnections(); }));
    }
    const post = (action, input, accept = "application/json", signal = AbortSignal.timeout(10000), side = "a") =>
      fetch(`${base}${path}/${action}`, {
        method: "POST", signal, headers: { ...bearer(mode === "loopback bridge" ? token : match.players[side].token),
          ...(mode === "loopback bridge" ? { Origin: host.base } : {}), "Content-Type": "application/json", Accept: accept },
        body: JSON.stringify({ ...bridgeBody, ...(mode === "loopback bridge" ? { playerToken: match.players[side].token } : {}), ...input }),
      });
    const invalid = await post("chat", { message: " " }, "text/event-stream");
    assert.equal(invalid.status, 400);
    assert.equal((await invalid.json()).code, "ADJUTANT_MESSAGE");
    const response = await post("chat", { message: "Hold open." }, "text/event-stream");
    assert.equal(response.status, 200);
    assert.match(response.headers.get("content-type"), /^text\/event-stream/);
    assert.equal(response.headers.get("x-accel-buffering"), "no");
    if (mode === "loopback bridge") assert.equal(response.headers.get("access-control-allow-origin"), host.base);
    const stream = events(response), seen = [];
    for await (const frame of stream) {
      seen.push(frame);
      if (frame.type === "delta" && frame.data.messageId === "answer") {
        const duplicate = await post("chat", { message: "Duplicate." }, "text/event-stream");
        assert.equal(duplicate.status, 200);
        for await (const event of events(duplicate)) assert.equal(event.data.code, "ADJUTANT_BUSY");
        const wrongSide = await post("steer", { message: "Not my turn" }, undefined, undefined, "b");
        assert.equal(wrongSide.status, 409);
        assert.equal((await wrongSide.json()).code, "ADJUTANT_IDLE");
        assert.deepEqual(await (await post("interrupt", {}, undefined, undefined, "b")).json(), { status: "idle" });
        assert.deepEqual(await (await post("steer", { message: "  Summarize. " })).json(), { status: "steered" });
        assert.deepEqual(await (await post("interrupt", {})).json(), { status: "interrupted" });
      }
    }
    assert.deepEqual(seen.map(frame => frame.type),
      ["delta", "tool_start", "tool_end", "delta_reset", "delta", "steer", "interrupting", "interrupted", "done"]);
    assert.equal(seen.find(frame => frame.type === "steer").data.text, "Summarize.");
    assert.deepEqual(stats.steering, [{ prompt: "Admiral steering update (mid-turn): Summarize.", mode: "immediate" }]);
    const { data: result } = seen.at(-1);
    assert.deepEqual([result.status, result.reply, result.spokenText], ["interrupted", "Fleet inspected.", ""]);
    assert.equal(result.toolCalls[0].label, "Inspect fleet");
    assert.equal(stats.aborts, 1);
    assert.equal(stats.closed, 0);
    assert.deepEqual(await (await post("interrupt", {})).json(), { status: "idle" });
    const followup = await post("chat", { message: "Follow-up." });
    assert.equal(followup.status, 200);
    assert.match(followup.headers.get("content-type"), /^application\/json/);
    assert.equal((await followup.json()).reply, "Still here.");
    assert.equal(stats.opened, 1);
    assert.equal(stats.unsubscriptions, 2);

    const controller = new AbortController();
    const dropped = events(await post("chat", { message: "Hold open." }, "text/event-stream", controller.signal));
    try {
      for await (const frame of dropped) {
        if (frame.type === "delta" && frame.data.messageId === "answer") { controller.abort(); break; }
      }
    } catch (error) { assert.equal(error, controller.signal.reason); }
    assert.ok(controller.signal.aborted);
    const deadline = Date.now() + 2000;
    while (stats.unsubscriptions < 3 && Date.now() < deadline) await new Promise(resolve => setTimeout(resolve, 10));
    assert.equal(stats.aborts, 2);
    assert.equal(stats.unsubscriptions, 3);
    assert.equal(stats.closed, 0);
  });
}

test("abortless sessions stop cleanly and drain before their callbacks are reused", async t => {
  const logDir = await scratch(), matchId = randomUUID(), controller = new AbortController();
  let release, started, closed = 0, opened = 0;
  const first = new Promise(resolve => { release = resolve; }), running = new Promise(resolve => { started = resolve; });
  const adjutant = createAdjutantService({ logDir, sessionFactory: async () => {
    opened++;
    return { sessionId: "legacy", async sendAndWait({ prompt }) {
      if (prompt.endsWith("First.")) { started(); return first; }
      return "Still here.";
    }, async close() { closed++; } };
  } });
  t.after(async () => { release(); await adjutant.close(); await fs.rm(logDir, { recursive: true, force: true }); });
  const scope = { matchId, side: "a" }, adapter = { getObservation: async () => ({ ...scope, phase: "planning", own: [] }) };
  const busy = adjutant.chat({ ...scope, adapter, message: "First.", signal: controller.signal });
  await running;
  await assert.rejects(adjutant.steer({ ...scope, message: "Change topic." }), { code: "ADJUTANT_STEER_UNSUPPORTED" });
  controller.abort();
  assert.equal((await busy).status, "interrupted");
  await assert.rejects(adjutant.chat({ ...scope, adapter, message: "Do not overlap." }), { code: "ADJUTANT_BUSY" });
  release("Late legacy response.");
  await new Promise(resolve => setImmediate(resolve));
  assert.equal((await adjutant.chat({ ...scope, adapter, message: "Follow-up." })).reply, "Still here.");
  assert.deepEqual([opened, closed], [1, 0]);
});

test("SDK timeouts abort the turn and surface a distinct error over JSON and SSE", async t => {
  const logDir = await scratch();
  let opened = 0, requests = 0, aborts = 0, closes = 0;
  const adjutant = createAdjutantService({ logDir, sessionFactory: async () => {
    opened++;
    return { sessionId: "timeout-session", async sendAndWait() {
      if (++requests === 1) throw new Error("Timeout after 120000ms waiting for session.idle");
      if (requests === 2) throw new DOMException("Idle wait expired", "TimeoutError");
      return "Back on the channel.";
    }, async abort() { aborts++; }, async close() { closes++; } };
  } });
  const host = await game(t, { logDir, adjutant });
  const match = await host.create();
  const reply = await match.player("a", "adjutant/chat", { message: "Report." });
  assert.equal(reply.status, 504);
  const fault = { code: "ADJUTANT_TIMEOUT", error: "Adjutant timed out before finishing that reply." };
  assert.deepEqual(reply.json(), fault);
  const res = await fetch(`${host.base}${match.route}/adjutant/chat`, {
    method: "POST", signal: AbortSignal.timeout(10000), headers: { ...bearer(match.players.a.token),
      Accept: "text/event-stream", "Content-Type": "application/json" }, body: JSON.stringify({ message: "Try again." }),
  });
  assert.equal(res.status, 200);
  const frames = [];
  for await (const frame of events(res)) frames.push(frame);
  assert.deepEqual(frames, [{ type: "error", data: fault }]);
  const recovered = await match.player("a", "adjutant/chat", { message: "Are you there?" });
  assert.equal(recovered.json().reply, "Back on the channel.");
  assert.deepEqual([opened, aborts, closes], [1, 2, 0]);
});

test("orderHistory summarizes only the authenticated player's sealed deployment and orders", async t => {
  const logDir = await scratch();
  let seen;
  const { adjutant, stats } = mockStaff(logDir, async ({ call }) => {
    seen = await tool(call, "inspect_situation", { facet: "orderHistory" });
    return "Sealed orders reviewed.";
  });
  const host = await game(t, { logDir, adjutant });
  const match = await host.create();
  const names = { a: "Own manifest alpha", b: "Opponent manifest beta" };
  for (const side of ["a", "b"]) {
    const { plan } = (await match.player(side)).json();
    plan.ships[0].name = names[side];
    const result = await match.player(side, "deploy", { plan });
    assert.equal(result.status, 200, result.bytes.toString());
  }
  const view = (await match.player("a")).json();
  const [lead, ...wing] = view.own;
  const seal = await match.player("a", "orders", { turn: view.turn,
    command: { groups: [{ shipIds: [lead.id], flight: { mode: "coast" } }], continue: wing.map(ship => ship.id) } });
  assert.equal(seal.status, 200, seal.bytes.toString());
  const result = await match.player("a", "adjutant/chat", { message: "Review previous orders." });
  assert.equal(result.status, 200, stats.failure?.stack || result.bytes.toString());
  const ownHistory = seen;
  assert.equal(ownHistory.available, true);
  assert.deepEqual([ownHistory.total, ownHistory.omitted], [2, 0]);
  assert.deepEqual(ownHistory.rows.map(row => [row.index, row.phase]), [[1, "deployment"], [2, "orders"]]);
  assert.equal(ownHistory.rows[0].plan.ships[0].name, names.a);
  assert.equal(ownHistory.rows[1].turn, view.turn);
  assert.deepEqual(ownHistory.rows[1].command.groups[0].shipIds, [lead.id]);
  assert.doesNotMatch(JSON.stringify(ownHistory), /Opponent manifest beta/);
  assert.deepEqual((await match.player("b", "order-history")).json().rows.map(row => row.plan.ships[0].name), [names.b]);
  assert.equal((await request(host.base, `${match.route}/order-history`, { headers: bearer("wrong") })).status, 403);

  const bridge = createAdjutantBridge({ port: 0, token: "history-bridge", adjutant });
  const base = await listen(bridge);
  t.after(() => new Promise(resolve => bridge.close(resolve)));
  const bridged = await request(base, "/api/adjutant/chat", {
    headers: bearer(bridge.bridgeToken), body: { matchId: match.matchId, serverUrl: host.base,
      playerToken: match.players.a.token, message: "Review sealed orders from the bridge." },
  });
  assert.equal(bridged.status, 200, stats.failure?.stack || bridged.bytes.toString());
  assert.deepEqual(seen, ownHistory);
});

test("orderHistory reports unavailable for adapters without an order history reader", async t => {
  const logDir = await scratch(), matchId = randomUUID();
  let seen;
  const { adjutant } = mockStaff(logDir, async ({ call }) => {
    seen = await tool(call, "inspect_situation", { facet: "orderHistory" });
    return "History unavailable.";
  });
  t.after(async () => { await adjutant.close(); await fs.rm(logDir, { recursive: true, force: true }); });
  await adjutant.chat({ matchId, side: "a", message: "Review previous orders.",
    adapter: { getObservation: async () => ({ matchId, side: "a", phase: "planning", own: [] }) } });
  assert.deepEqual(seen, { available: false, rows: [] });
});
