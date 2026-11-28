"use strict";
const { test } = require("node:test");
const assert = require("node:assert/strict");
const { once } = require("node:events");
const { randomUUID } = require("node:crypto");
const fs = require("node:fs/promises");
const path = require("node:path");
const vm = require("node:vm");
const { createGameServer } = require("../game-server.cjs");
const { launch } = require("./helpers/browser.cjs");
let chromium;
try { ({ chromium } = require(process.env.PLAYWRIGHT || "/Users/rstory/Repositories/primer/node_modules/playwright")); }
catch (error) { if (error.code !== "MODULE_NOT_FOUND") throw error; }

const viewSize = { width: 1920, height: 1080 };
const shots = path.resolve(".test-work", "adjutant-ui-verify");
const timeout = { skip: !chromium, timeout: 90000 };
const phase = (page, name) => page.locator(`body[data-phase=${name}]`).waitFor();
const chat = async (page, text) => { await page.locator("#adjutantInput").fill(text); await page.locator("#adjutantInput").press("Enter"); };

async function fixture(t, options = {}) {
  const logDir = path.resolve(".test-work", `adjutant-ui-${randomUUID()}`);
  const server = createGameServer({ logDir, liveReplay: false, ...options });
  let browser;
  t.after(async () => {
    try { await browser?.close(); await server.shutdown(); }
    finally { await fs.rm(logDir, { recursive: true, force: true }); }
  });
  server.listen(0);
  await once(server, "listening");
  const base = `http://127.0.0.1:${server.address().port}${options.basePath || ""}`;
  const http = async (route, auth, body) => {
    const response = await fetch(`${base}${route}`, { method: body === undefined ? "GET" : "POST",
      headers: { ...auth, ...(body === undefined ? {} : { "Content-Type": "application/json" }) },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
    const result = await response.json();
    assert.ok(response.ok, `${route}: ${response.status} ${JSON.stringify(result)}`);
    return result;
  };
  const { matchId, players } = await http("/api/system/matches", { "X-Cbeams-Token": server.operatorToken },
    { seed: 78213, budget: 75, controllers: { a: "external", b: "external" } });
  const api = (side, action, body) => http(`/api/system/matches/${matchId}${action ? `/${action}` : ""}`,
    { Authorization: `Bearer ${players[side].token}` }, body);
  browser = await launch({ chromium }, { headless: true });
  const page = await browser.newPage({ viewport: viewSize }), errors = [], statuses = [];
  page.on("pageerror", error => errors.push(error.message));
  page.on("console", event => { if (event.type() === "error") errors.push(event.text()); });
  page.on("response", res => statuses.push({ url: new URL(res.url()).pathname, status: res.status() }));
  await page.addInitScript(player => {
    sessionStorage.setItem("cbeams-system-tab-player", JSON.stringify(player));
    localStorage.setItem("cbeams-adjutant-prefs", JSON.stringify({ autoSpeak: false }));
    window.SpeechRecognition = class {
      start() { window.micFixture = this; this.onstart(); }
      stop() { this.onend(); }
    };
    const play = HTMLMediaElement.prototype.play;
    HTMLMediaElement.prototype.play = function () {
      if (this.src.endsWith("/intro-deployment.mp3") && !window.briefingBlocked) {
        window.briefingBlocked = true;
        return Promise.reject(new DOMException("Autoplay blocked", "NotAllowedError"));
      }
      return play.call(this);
    };
    const fillText = CanvasRenderingContext2D.prototype.fillText;
    CanvasRenderingContext2D.prototype.fillText = function (text, ...args) {
      if (this.canvas.id === "map" && text === "Hold here") window.adjutantReticleDrawn = true;
      return fillText.call(this, text, ...args);
    };
  }, { matchId, side: "a", token: players.a.token, url: base });
  await page.goto(`${base}/system.html`);
  return { page, api, errors, statuses };
}

async function noCollision(page, expanded = false) {
  const result = await page.evaluate(expanded => {
    const bar = document.querySelector("#adjutantBar").getBoundingClientRect();
    const dock = document.querySelector(expanded ? "#adjutantDock" : "#adjutantBar").getBoundingClientRect();
    // The builder root intentionally covers the entire plot with pointer-events:none.
    // Check the actual interactive surfaces, not that transparent positioning root.
    const overlap = [...document.querySelectorAll("#fleetBuilder :is(.assembly-field,.module-palette,.cluster-modules),#deployment,#deploymentCommit,#scale,#layerStack,#commitStrip,.time-scrubber")]
      .filter(el => el.checkVisibility({ checkVisibilityCSS: true })).filter(el => {
        const r = el.getBoundingClientRect();
        return Math.min(r.right, dock.right) > Math.max(r.left, dock.left) &&
          Math.min(r.bottom, dock.bottom) > Math.max(r.top, dock.top);
      }).map(el => el.id || el.className);
    return { left: bar.left, bottom: innerHeight - bar.bottom, height: bar.height, overlap };
  }, expanded);
  assert.equal(result.left, 12);
  assert.ok([12, 36].includes(result.bottom), `dock bottom: ${result.bottom}`);
  assert.equal(result.height, 34);
  assert.deepEqual(result.overlap, []);
}

test("Adjutant briefs, pings and stages at 1920×1080; sealing requires a separate explicit request", timeout, async t => {
  const requests = [];
  const adjutant = {
    capability: async () => ({ available: true, ttsAvailable: false }),
    reset: async () => {}, synthesizeSpeech: async () => Buffer.alloc(0),
    async chat(ctx) {
      requests.push(ctx);
      const { message, uiContext, adapter } = ctx;
      const view = await adapter.getObservation();
      const status = "ok";
      if (message === "Review assembly") {
        const plan = structuredClone(uiContext.draft.plan);
        plan.ships[0].name = "Ember";
        const point = uiContext.camera;
        return { status, reply: "Ember is staged. Review the arrival vector.", uiActions: [
          { type: "stage_deployment", plan },
          { type: "camera_action", action: "panZoom", layer: uiContext.layer, x: point.x, y: point.y, radius: point.radius },
          { type: "ping_ui", kind: "map", layer: uiContext.layer, x: point.x, y: point.y, label: "Hold here" },
          { type: "ping_ui", kind: "map", layer: (uiContext.layer + 1) % 3, x: 0, y: 0, label: "Other layer" },
          { type: "ping_ui", kind: "control", uiTarget: "deploy", label: "Deploy review" },
        ] };
      }
      if (message === "Stage a burn") {
        const [ship, ...other] = view.own, angle = Math.atan2(ship.vy, ship.vx);
        return { status, reply: "Burn staged for review.", uiActions: [
          { type: "camera_action", action: "focus", targetId: ship.id },
          { type: "stage_orders", groups: [{ shipIds: [ship.id], flight: { mode: "burn", heading: angle, power: .25, duration: 60 } }],
            continueIds: other.map(s => s.id) },
          { type: "ping_ui", kind: "map", targetId: ship.id, label: "Hold here", tone: "amber" },
          { type: "ping_ui", kind: "control", uiTarget: "seal", label: "Review before sealing" },
        ], captainLines: [{ shipId: ship.id, line: "Standing by for the burn." }] };
      }
      const deployment = message === "Deploy the fleet";
      return { status, reply: deployment ? "Deployment ready." : "Order review complete.", uiActions: [{
        type: deployment ? "commit_deploy" : "commit_orders", turn: view.turn, boundaryRevision: view.boundaryRevision,
        draftRevision: uiContext.draftRevision,
      }] };
    },
  };
  const { page, api, errors, statuses } = await fixture(t, { adjutant });
  await phase(page, "deployment");
  await page.locator("#adjutantBriefing").waitFor();
  await page.locator('#deploy[aria-disabled=false]').waitFor();
  await noCollision(page);
  assert.ok(statuses.some(r => r.url === "/audio/adjutant/manifest.json" && r.status === 200));
  await fs.mkdir(shots, { recursive: true });
  await page.screenshot({ path: path.join(shots, "deploy.png") });
  assert.equal(await page.locator("#adjutantToggle").getAttribute("aria-expanded"), "true");
  await page.getByRole("log").getByText("Ansible confirms receipt of mind state.", { exact: false }).waitFor();
  await noCollision(page, true);
  await page.locator('#adjutantStatus[data-online=true]').waitFor();
  const hulls = (await api("a")).plan.ships.length;
  await page.locator("#map").focus();
  await page.keyboard.down("v");
  await page.waitForFunction(() => window.micFixture);
  await page.evaluate(() => window.micFixture.onresult({ resultIndex: 0,
    results: [{ 0: { transcript: "Review assembly" }, isFinal: true }] }));
  await page.keyboard.up("v");
  await page.getByText(`Staged fleet · ${hulls} hulls`, { exact: true }).waitFor({ timeout: 5000 });
  await page.locator(".adjutant-control-ping").filter({ hasText: "Deploy review" }).waitFor();
  await page.locator("#layerStack [data-layer].adjutant-ping-target").waitFor();
  await page.waitForFunction(() => window.adjutantReticleDrawn);
  assert.equal(await page.evaluate(() => window.__systemUI.state.plan.ships[0].name), "Ember");
  assert.equal((await api("a")).submitted, false);
  const before = requests[0];
  assert.equal(before.uiContext.phase, "deployment");
  assert.equal(before.uiContext.draft.plan.ships.length, hulls);
  assert.deepEqual(before.uiContext.viewport, viewSize);
  assert.equal(before.screenshot.mimeType, "image/jpeg");
  const jpeg = Buffer.from(before.screenshot.data, "base64");
  assert.equal(jpeg.subarray(0, 3).toString("hex"), "ffd8ff");
  assert.deepEqual(await page.evaluate(async data => {
    const img = await createImageBitmap(await fetch(`data:image/jpeg;base64,${data}`).then(res => res.blob()));
    return [img.width, img.height];
  }, before.screenshot.data), [1024, 576]);

  const opponent = await api("b");
  await page.locator('#deploy[aria-disabled=false]').waitFor();
  await chat(page, "Deploy the fleet");
  await page.getByText("Deployment requested", { exact: true }).waitFor({ timeout: 5000 });
  await page.waitForFunction(() => window.__systemUI.state.view.submitted);
  await api("b", "deploy", { plan: opponent.plan });
  await phase(page, "planning");
  await page.getByRole("log").getByText("Fleet disposition confirmed", { exact: false }).waitFor();
  await noCollision(page, true);
  await page.screenshot({ path: path.join(shots, "planning-expanded.png") });
  await chat(page, "Stage a burn");
  await page.locator('#adjutantLog [data-role="captain"]').getByText("Standing by for the burn.").waitFor();
  await page.waitForFunction(() => {
    const s = window.__systemUI.state;
    return !s.previewing && s.groups.some(g => g.flight?.mode === "burn") &&
      s.paths.some(p => p.points?.length > 1) && s.layerDrawing.paths.some(p => p.state === "draft" && p.dash?.length);
  });
  await page.locator(".adjutant-control-ping").filter({ hasText: "Review before sealing" }).waitFor();
  assert.equal((await api("a")).submitted, false);
  assert.ok(!requests.find(r => r.message === "Stage a burn").uiContext.draft.command.groups.length);
  await page.screenshot({ path: path.join(shots, "ping-and-draft.png") });
  await page.locator("#adjutantVision").click();
  await chat(page, "Can I seal orders?");
  await page.getByText("Action not applied · review draft", { exact: true }).waitFor();
  assert.equal(requests.find(r => r.message === "Can I seal orders?").screenshot, undefined);
  assert.equal((await api("a")).submitted, false);
  await chat(page, "Seal orders");
  await page.waitForFunction(() => window.__systemUI.state.view.submitted);
  assert.ok((await api("a")).submitted);
  await page.locator("#adjutantInput").press("Escape");
  assert.equal(await page.locator("#adjutantToggle").getAttribute("aria-expanded"), "false");
  assert.equal(await page.evaluate(() => sessionStorage.getItem("cbeams-adjutant-collapsed")), "1");
  assert.deepEqual(errors, []);
});

test("public mounted play advances without requesting the operator replay", timeout, async t => {
  const { page, api, statuses, errors } = await fixture(t, { publicOrigin: "https://play.example.test", basePath: "/cbeams" });
  await phase(page, "deployment");
  await page.locator("#adjutantBriefing").waitFor();
  const opponent = await api("b");
  await api("b", "deploy", { plan: opponent.plan });
  await page.locator('#deploy[aria-disabled=false]').click();
  await phase(page, "planning");
  const b = await api("b");
  await api("b", "orders", { turn: b.turn, command: { groups: [], continue: b.own.map(s => s.id), duration: 60 } });
  await page.locator("#continueRemaining").click();
  await page.locator('#roll[aria-disabled=false]').click();
  await page.waitForFunction(() => window.__systemUI.state.view.turn > 0);
  assert.ok(statuses.some(r => r.url === "/cbeams/api/adjutant/status" && r.status === 200));
  assert.ok(statuses.some(r => r.url.includes("/build/") && r.url.endsWith("/adjutant-ui.js") && r.status === 200));
  assert.ok(!statuses.some(r => r.url.startsWith("/cbeams/api/replays/")));
  assert.deepEqual(errors, []);
});

test("voice serializes authorized TTS, cancels playback on dictation and selects distinct fallback voices", async () => {
  const items = [], requests = [], states = [], transcript = [], spoken = [], pref = new Map();
  let activeRec, fallback = false, cancelled = false;
  class Audio {
    constructor(url) { this.src = url; items.push(this); }
    play() { this.onplaying(); return Promise.resolve(); }
    pause() { this.paused = true; }
    removeAttribute() {}
  }
  class SpeechRecognition {
    constructor() { activeRec = this; }
    start() { this.onstart(); }
    stop() { this.onend(); }
  }
  const synth = {
    getVoices: () => [{ lang: "en-GB", name: "Microsoft Sonia Neural" }, { lang: "en-US", name: "Ava Premium" }],
    speak(row) { spoken.push(row); row.onstart(); },
    cancel() { cancelled = true; },
  };
  const window = { speechSynthesis: synth, SpeechRecognition, SpeechSynthesisUtterance: class {} };
  vm.runInNewContext(await fs.readFile(path.join(__dirname, "../adjutant-voice.js"), "utf8"), {
    window, Audio, SpeechSynthesisUtterance: class { constructor(text) { this.text = text; } },
    AbortController, AbortSignal, URL,
    localStorage: { getItem: key => pref.get(key), setItem: (key, value) => pref.set(key, value) },
    fetch: async (url, opts) => {
      requests.push({ url, token: opts.headers.Authorization, body: JSON.parse(opts.body) });
      return new Response("mock", { status: fallback ? 503 : 200, headers: { "Content-Type": "audio/mpeg" } });
    },
  });
  const voice = window.CbeamsAdjutantVoice.create({ transport: () => ({
    ttsAvailable: true, endpoint: "/api/adjutant/tts", token: "fixture", matchId: "test-match",
  }) });
  const tick = () => new Promise(resolve => setImmediate(resolve));
  const first = voice.speak({ text: "Ready." }), second = voice.speak({ text: "Holding.", role: "captain", shipId: "a-1" });
  await tick();
  assert.equal(items.length, 1);
  assert.equal(requests.length, 1, "second transmission stays queued until the first ends");
  items[0].onended(); await first; await tick();
  assert.deepEqual(requests[1], { url: "/api/adjutant/tts", token: "Bearer fixture",
    body: { text: "Holding.", role: "captain", shipId: "a-1", matchId: "test-match" } });
  voice.startListening({ onFinal: text => transcript.push(text), onState: state => states.push(state) });
  activeRec.onspeechstart();
  assert.equal((await second).stopped, true);
  assert.equal(items[1].paused, true);
  activeRec.onresult({ resultIndex: 0, results: [{ 0: { transcript: "Check orders" }, isFinal: true }] });
  voice.stopListening();
  assert.deepEqual(transcript, ["Check orders"]);
  assert.deepEqual(states, ["starting", "listening", "idle"]);

  fallback = true;
  const adjutant = voice.speak({ text: "Orders ready" }), captain = voice.speak({ text: "Standing by", role: "captain", shipId: "a-1" });
  await tick(); spoken[0].onend(); await adjutant; await tick();
  assert.notEqual(spoken[0].voice.name, spoken[1].voice.name);
  assert.notEqual(spoken[0].pitch, spoken[1].pitch);
  voice.stop(); assert.equal((await captain).stopped, true); assert.equal(cancelled, true);
});
