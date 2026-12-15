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
try { ({ chromium } = require(process.env.PLAYWRIGHT || "playwright")); }
catch (error) { if (error.code !== "MODULE_NOT_FOUND") throw error; }

const viewSize = { width: 1920, height: 1080 };
const shots = path.resolve(".test-work", "adjutant-ui-verify");
const timeout = { skip: !chromium, timeout: 90000 };
const phase = (page, name) => page.locator(`body[data-phase=${name}]`).waitFor();
const chat = async (page, text) => { await page.locator("#adjutantInput").fill(text); await page.locator("#adjutantInput").press("Enter"); };
const logRows = page => page.locator("#adjutantLog > article");
const rowMarkup = page => logRows(page).evaluateAll(rows => rows.map(row => row.outerHTML));
const readLog = (page, player) => page.evaluate(({ matchId, side }) =>
  JSON.parse(localStorage.getItem(`cbeams-adjutant-log:${matchId}:${side}`)), player);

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
  const player = side => ({ matchId, side, token: players[side].token, url: base });
  const api = (side, action, body) => http(`/api/system/matches/${matchId}${action ? `/${action}` : ""}`,
    { Authorization: `Bearer ${players[side].token}` }, body);
  browser = await launch({ chromium }, { headless: true });
  const page = await browser.newPage({ viewport: viewSize }), errors = [], statuses = [];
  page.on("pageerror", error => errors.push(error.message));
  page.on("console", event => { if (event.type() === "error") errors.push(event.text()); });
  page.on("response", res => statuses.push({ url: new URL(res.url()).pathname, status: res.status() }));
  await page.addInitScript(player => {
    if (!sessionStorage.getItem("cbeams-system-tab-player"))
      sessionStorage.setItem("cbeams-system-tab-player", JSON.stringify(player));
    localStorage.setItem("cbeams-adjutant-prefs", JSON.stringify({ autoSpeak: false }));
    window.adjutantPingTimers = [];
    const setTimeout = window.setTimeout;
    window.setTimeout = function (callback, delay, ...args) {
      if (callback?.name === "end" && new Error().stack.includes("at pingControl"))
        window.adjutantPingTimers.push(delay);
      return setTimeout.call(this, callback, delay, ...args);
    };
    const play = HTMLMediaElement.prototype.play;
    HTMLMediaElement.prototype.play = function () {
      if (!window.briefingBlocked && this.src && new URL(this.src).pathname.endsWith("/intro-deployment.mp3")) {
        window.briefingBlocked = true;
        return Promise.reject(new DOMException("Autoplay blocked", "NotAllowedError"));
      }
      return play.call(this);
    };
  }, player("a"));
  await page.goto(`${base}/system.html`);
  return { page, api, errors, statuses, player };
}

async function noCollision(page, expanded = false) {
  const result = await page.evaluate(expanded => {
    const bar = document.querySelector(expanded ? "#adjutantPanel" : "#adjutantBar").getBoundingClientRect();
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
  if (!expanded) assert.equal(result.height, 34);
  assert.deepEqual(result.overlap, []);
}

test("Adjutant briefs, pings and stages at 1920×1080; sealing requires a separate explicit request", timeout, async t => {
  const requests = [];
  const ack = Promise.withResolvers(), captainReply = "I’ll come up to burn on your heading.";
  const adjutant = {
    live: false,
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
          { type: "ping_ui", kind: "map", layer: (uiContext.layer + 1) % 3, x: 1e8, y: 0, label: "Other layer" },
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
        ], captainLines: [{ shipId: ship.id, line: "Standing by for the burn.", spokenText: "Ready to burn." }] };
      }
      if (message === "Mark briefly") return { status, reply: "Temporary cue.", uiActions: [
        { type: "ping_ui", kind: "map", layer: uiContext.layer, x: uiContext.camera.x, y: uiContext.camera.y,
          label: "Temporary cue", durationMs: 1200 },
      ] };
      const deployment = message === "Deploy the fleet";
      return { status, reply: deployment ? "Deployment ready." : "Order review complete.", uiActions: [{
        type: deployment ? "commit_deploy" : "commit_orders", turn: view.turn, boundaryRevision: view.boundaryRevision,
        draftRevision: uiContext.draftRevision,
      }] };
    },
  };
  const { page, api, errors, statuses } = await fixture(t, { adjutant, captainAck: {
    sessionFactory: async () => ({ sendAndWait: () => ack.promise }),
  } });
  await phase(page, "deployment");
  await page.locator("#adjutantBriefing").waitFor();
  await page.locator('#deploy[aria-disabled=false]').waitFor();
  await noCollision(page, true);
  assert.ok(statuses.some(r => r.url === "/audio/adjutant/manifest.json" && r.status === 200));
  await fs.mkdir(shots, { recursive: true });
  await page.screenshot({ path: path.join(shots, "deploy.png") });
  assert.equal(await page.locator("#adjutantToggle").getAttribute("aria-expanded"), "true");
  assert.equal(await page.isVisible("#adjutantBar"), false);
  assert.equal(await page.locator("#adjutantMic, #adjutantPanelMic").count(), 0);
  assert.equal(await page.getByRole("button", { name: "Microphone (V)", exact: true }).count(), 0);
  const headset = page.getByRole("button", { name: /^Adjutant Live voice unavailable \(V\):/ });
  assert.equal(await headset.getAttribute("aria-keyshortcuts"), "V");
  assert.equal(await headset.getAttribute("aria-disabled"), "true");
  await page.locator("#map").focus();
  await page.keyboard.press("v");
  await page.locator("#adjutantNotice").filter({ hasText: "The game server has not enabled Live voice." }).waitFor();
  assert.equal(await page.isVisible("#adjutantPanel header #adjutantMute"), true);
  await page.getByRole("log").getByText("Ansible confirms receipt of mind state.", { exact: false }).waitFor();
  await noCollision(page, true);
  await page.locator('#adjutantStatus[data-online=true]').waitFor();
  const expandedDock = await page.locator("#adjutantDock").boundingBox();
  await page.click("#adjutantCollapse");
  assert.equal(await page.isVisible("#adjutantPanel"), false);
  const collapsedDock = await page.locator("#adjutantBar").boundingBox();
  assert.equal(collapsedDock.x, expandedDock.x);
  assert.ok(collapsedDock.width < expandedDock.width);
  await page.locator("#adjutantExpand").press("Enter");
  await page.locator("#adjutantPanel").waitFor();
  const hulls = (await api("a")).plan.ships.length;
  await chat(page, "Review assembly");
  await page.getByText(`Staged fleet · ${hulls} hulls`, { exact: true }).waitFor({ timeout: 5000 });
  const controlPings = page.locator(".adjutant-control-ping");
  const deployPing = controlPings.filter({ hasText: "Deploy review" });
  const layerCue = page.locator("#layerStack [data-layer].adjutant-ping-target");
  await deployPing.waitFor();
  await layerCue.waitFor();
  const otherLayer = Number(await layerCue.getAttribute("data-layer"));
  const midRipple = await page.addStyleTag({ content: `
    .adjutant-control-ping::before { animation-delay: -750ms; animation-play-state: paused; }` });
  const beacon = await deployPing.evaluate(mark => {
    const style = getComputedStyle(mark), target = getComputedStyle(mark.pingTarget);
    const r = mark.getBoundingClientRect(), t = mark.pingTarget.getBoundingClientRect();
    const ripple = getComputedStyle(mark, "::before"), badge = getComputedStyle(mark.firstElementChild);
    return { border: style.borderTop, outline: [target.outlineWidth, target.outlineStyle, target.outlineColor].join(" "),
      ink: badge.color, weight: badge.fontWeight,
      horizontalError: Math.abs((r.left - t.left) + (r.right - t.right)),
      verticalError: Math.abs((r.top - t.top) + (r.bottom - t.bottom)),
      insets: [ripple.top, ripple.right, ripple.bottom, ripple.left].map(parseFloat),
      stroke: ripple.borderTopWidth, transform: ripple.transform, opacity: Number(ripple.opacity) };
  });
  await midRipple.evaluate(el => el.remove());
  assert.equal(beacon.border, "2px solid rgb(255, 209, 102)");
  assert.equal(beacon.outline, beacon.border);
  assert.equal(beacon.ink, "rgb(255, 246, 220)");
  assert.equal(beacon.weight, "600");
  assert.ok(beacon.horizontalError <= 1 && beacon.verticalError <= 1, JSON.stringify(beacon));
  assert.ok(beacon.insets.every(inset => inset === beacon.insets[0] && inset < -2 && inset > -12), JSON.stringify(beacon));
  assert.equal(beacon.stroke, "2px");
  assert.equal(beacon.transform, "none");
  assert.ok(beacon.opacity > 0 && beacon.opacity < .7);
  await page.locator("#mapPingLayer .map-ping-tag").getByText("Hold here", { exact: true }).waitFor();
  const mapBeacon = await page.evaluate(() => {
    const ui = window.__systemUI;
    const ping = ui.adjutantPings.find(p => p.label === "Hold here");
    const tag = getComputedStyle(ping.labelTag.firstElementChild);
    return { count: ui.adjutantPings.length, ink: tag.color, weight: tag.fontWeight,
      rings: [...ping.beacon.querySelectorAll("circle")].map(c => [c.cx.baseVal.value, c.cy.baseVal.value]) };
  });
  assert.equal(mapBeacon.count, 2);
  assert.deepEqual(mapBeacon.rings, [[0, 0], [0, 0]]);
  assert.equal(mapBeacon.ink, "rgb(255, 246, 220)");
  assert.equal(mapBeacon.weight, "600");
  const wheel = await page.evaluate(() => {
    const map = document.getElementById("map"), r = map.getBoundingClientRect();
    const before = window.__systemUI.state.camera.radius;
    map.dispatchEvent(new WheelEvent("wheel", { deltaY: -80, clientX: r.left + r.width / 2,
      clientY: r.top + r.height / 2, cancelable: true }));
    return new Promise(resolve => requestAnimationFrame(() => {
      const { state, adjutantPings, transform } = window.__systemUI;
      const ping = adjutantPings.find(p => p.label === "Hold here"), q = transform().point(ping);
      const { left, top, width, height } = ping.beacon.getBoundingClientRect();
      resolve({ zoomed: state.camera.radius < before,
        pinged: !!ping.tagRect && Math.hypot(left + width / 2 - r.left - q.x, top + height / 2 - r.top - q.y) < 1 });
    }));
  });
  assert.deepEqual(wheel, { zoomed: true, pinged: true }, "the wheel repaint includes the active ping");
  await page.emulateMedia({ reducedMotion: "reduce" });
  assert.deepEqual(await deployPing.evaluate(mark => [getComputedStyle(mark).animationName, getComputedStyle(mark, "::before").display]),
    ["none", "none"]);
  await page.waitForTimeout(6100);
  assert.deepEqual(await page.evaluate(() => window.adjutantPingTimers), [], "default control pings must not schedule an expiry");
  await page.keyboard.press("Shift");
  assert.equal(await controlPings.count(), 2);
  assert.equal(await page.evaluate(() => window.__systemUI.adjutantPings.length), 2);
  await layerCue.locator("b").click();
  await controlPings.first().waitFor({ state: "detached" });
  await page.waitForFunction(layer => {
    const ui = window.__systemUI, [ping] = ui.adjutantPings;
    return ui.state.layer === layer && ui.adjutantPings.length === 1 && ping.layer === layer &&
      ping.tagRect && ping.arrow.checkVisibility() && !ping.beacon.checkVisibility() &&
      ui.transform().point(ping).x > ui.transform().width;
  }, otherLayer);
  await page.locator("#adjutantInput").focus();
  await page.keyboard.press("a");
  assert.equal(await page.locator("#adjutantInput").inputValue(), "a");
  assert.equal(await page.evaluate(() => window.__systemUI.adjutantPings.length), 0);
  await page.mouse.move(900, 80);
  await page.emulateMedia({ reducedMotion: "no-preference" });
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
  const captainMessage = page.locator('#adjutantLog [data-role="captain"]').filter({ hasText: "Standing by for the burn." });
  await captainMessage.waitFor();
  assert.equal(await captainMessage.locator(":scope > strong").count(), 0);
  assert.match(await captainMessage.locator("p > strong.adjutant-inline-speaker").textContent(), /:$/);
  await page.waitForFunction(() => {
    const s = window.__systemUI.state;
    return !s.previewing && s.groups.some(g => g.flight?.mode === "burn") &&
      s.paths.some(p => p.points?.length > 1) && s.layerDrawing.paths.some(p => p.state === "draft" && p.dash?.length);
  });
  await page.locator(".adjutant-control-ping").filter({ hasText: "Review before sealing" }).waitFor();
  await page.waitForFunction(() => {
    const ui = window.__systemUI, [ping] = ui.adjutantPings;
    if (!ping?.tagRect) return false;
    const { left, top } = document.querySelector("#map").getBoundingClientRect();
    const { x, y } = ui.transform().point(ping), tag = ping.tagRect;
    return tag.right <= left + x - 20 || tag.left >= left + x + 20 ||
      tag.bottom <= top + y - 20 || tag.top >= top + y + 20;
  });
  assert.equal((await api("a")).submitted, false);
  assert.ok(!requests.find(r => r.message === "Stage a burn").uiContext.draft.command.groups.length);
  await page.screenshot({ path: path.join(shots, "ping-and-draft.png") });
  assert.equal(await page.evaluate(() => document.elementFromPoint(900, 80).id), "map");
  await page.mouse.click(900, 80);
  assert.equal(await controlPings.count(), 0);
  assert.equal(await page.evaluate(() => window.__systemUI.adjutantPings.length), 0);
  await chat(page, "Mark briefly");
  const timedPing = page.locator("#mapPingLayer .map-ping.is-timed");
  await timedPing.waitFor({ state: "attached" });
  await timedPing.waitFor({ state: "detached" });
  assert.equal(await page.evaluate(() => window.__systemUI.adjutantPings.length), 0);
  await page.click("#adjutantSettingsToggle");
  await page.uncheck('#adjutantSettings [data-pref="screenVision"]');
  await page.click("#adjutantSettingsToggle");
  await chat(page, "Can I seal orders?");
  await page.getByText("Action not applied · review draft", { exact: true }).waitFor();
  assert.equal(requests.find(r => r.message === "Can I seal orders?").screenshot, undefined);
  assert.equal((await api("a")).submitted, false);
  await page.evaluate(stubSpeech);
  const requestedAck = page.waitForRequest(/\/captains\/acknowledge$/);
  await chat(page, "Seal orders");
  await page.waitForFunction(() => window.__systemUI.state.view.submitted);
  const sealed = await api("a"), [ship] = sealed.own;
  assert.ok(sealed.submitted);
  assert.deepEqual((await requestedAck).postDataJSON().shipIds, [ship.id]);
  const line = page.getByLabel(ship.name, { exact: true }).filter({ hasText: captainReply });
  assert.equal(await line.count(), 0, "Orders are sealed before the captain replies");
  ack.resolve(JSON.stringify([captainReply]));
  await line.waitFor();
  await page.locator("#adjutantInput").press("Escape");
  assert.equal(await page.locator("#adjutantToggle").getAttribute("aria-expanded"), "false");
  assert.equal(await page.isVisible("#adjutantBar #adjutantMute"), true);
  await noCollision(page);
  assert.equal(await page.evaluate(() => sessionStorage.getItem("cbeams-adjutant-collapsed")), "1");
  const transcript = await rowMarkup(page);
  await page.reload();
  await phase(page, "planning");
  await page.locator("#adjutantExpand").press("Enter");
  await captainMessage.waitFor();
  assert.deepEqual(await rowMarkup(page), transcript, "Captain transmissions, labels and replay controls are restored");
  assert.ok(await page.locator("#adjutantLog").evaluate(log => log.scrollHeight - log.clientHeight - log.scrollTop <= 1));
  await page.evaluate(() => {
    speechSynthesis.speak = utterance => { window.replayedSpeech = utterance.text; utterance.onend(); };
  });
  await captainMessage.getByRole("button", { name: /^Replay .* transmission$/ }).click();
  await page.waitForFunction(() => window.replayedSpeech === "Ready to burn.");
  assert.deepEqual(errors, []);
});

test("the Live headset and V share controls, report inactivity, and release the mic on pagehide", timeout, async t => {
  const offers = [], messages = [];
  const adjutant = {
    live: { apiKey: "test-live-key", fetchImpl: async (url, init) => {
      offers.push(JSON.parse(init.body));
      return Response.json({ session: { id: "ui-live" }, transport: { type: "webrtc", sdp: "test answer" } }, { status: 201 });
    } },
    capability: async () => ({ available: true, ttsAvailable: true }),
    synthesizeSpeech: async () => assert.fail("Live Adjutant must not use legacy TTS"),
    reset() {},
    async chat({ message, uiContext, onEvent }) {
      messages.push({ message, phase: uiContext.phase });
      onEvent({ type: "tool_start", id: "one", label: "Ping control" });
      onEvent({ type: "tool_end", id: "one", ok: true, summary: "Deployment control" });
      onEvent({ type: "delta", messageId: "reply", text: "Deployment control marked." });
      return { status: "ok", reply: "Deployment control marked.", spokenText: "I've marked deployment.",
        uiActions: [{ type: "ping_ui", kind: "control", uiTarget: "deploy", label: "Deploy review" }] };
    },
  };
  const { page, errors, statuses } = await fixture(t, { adjutant });
  await page.addInitScript(() => {
    const track = { stop() { window.liveMicStopped = true; } };
    navigator.mediaDevices.getUserMedia = async () => ({ getTracks: () => [track], getAudioTracks: () => [track] });
    class Channel extends EventTarget {
      readyState = "open";
      send(data) {
        const event = JSON.parse(data);
        window.liveFrames.push(event);
        if (event.type === "session.close") queueMicrotask(() => this.receive({ type: "session.closed", usage: { seconds: 123 } }));
      }
      close() { this.readyState = "closed"; }
      receive(event) { this.dispatchEvent(new MessageEvent("message", { data: JSON.stringify(event) })); }
    }
    window.liveFrames = [];
    window.RTCPeerConnection = class extends EventTarget {
      addTrack() {}
      createDataChannel() { return window.liveChannel = new Channel(); }
      async createOffer() { return { type: "offer", sdp: "test offer" }; }
      async setLocalDescription(description) { this.localDescription = description; this.iceGatheringState = "complete"; }
      async setRemoteDescription() {
        if (!window.holdLiveStart) window.liveChannel.receive({ type: "session.started" });
      }
      close() { window.livePeerClosed = true; }
    };
  });
  await page.clock.install();
  await page.reload();
  await phase(page, "deployment");
  await page.waitForSelector("#adjutantLive[aria-disabled=false]");
  await page.click("#adjutantSettingsToggle");
  assert.equal(await page.inputValue("#adjutantLiveVoice"), "marin");
  await page.check('#adjutantSettings [data-pref="autoSpeak"]');
  await page.selectOption("#adjutantLiveVoice", "willow");
  await page.click("#adjutantSettingsToggle");
  const start = page.getByRole("button", { name: "Start Adjutant Live voice (V)" });
  const stop = page.getByRole("button", { name: "Stop Adjutant Live voice (V)" });
  await page.locator("#adjutantInput").press("v");
  assert.equal(await page.inputValue("#adjutantInput"), "v");
  await page.locator("#adjutantInput").fill("");
  await page.locator("#map").focus();
  await page.keyboard.press("Shift+V");
  await page.locator("#vectorDialog").waitFor();
  await page.keyboard.press("Escape");
  await page.locator("#vectorDialog").waitFor({ state: "hidden" });
  await page.evaluate(() => {
    const dialog = document.createElement("dialog");
    dialog.id = "liveHotkeyTestDialog";
    dialog.innerHTML = "<button>Dialog control</button>";
    document.body.append(dialog);
    dialog.showModal();
  });
  await page.keyboard.press("v");
  await page.evaluate(() => document.getElementById("liveHotkeyTestDialog").remove());
  assert.equal(await start.count(), 1);
  assert.equal(offers.length, 0);
  await page.locator("#map").focus();
  await page.keyboard.press("v");
  await page.waitForSelector('#adjutantStatus[data-live=true]');
  assert.equal(offers[0].session.audio.output.voice, "willow");
  assert.equal(offers[0].session.input.at(-1).role, "developer");
  await page.evaluate(() => {
    window.liveChannel.receive({ type: "session.input_transcript.delta", delta: "Mark deployment.", start_ms: 20, end_ms: 45 });
    window.liveChannel.receive({ type: "session.delegation.created", offset_ms: 45, delegation: { id: "ui-delegate" } });
  });
  await page.waitForFunction(() => window.liveFrames.some(event => event.type === "session.commentary.append"));
  assert.deepEqual(messages, [{ message: "Mark deployment.", phase: "deployment" }]);
  const commentary = await page.evaluate(() => window.liveFrames.find(event => event.type === "session.commentary.append"));
  assert.equal(commentary.delegation_id, "ui-delegate");
  assert.equal(commentary.content, "I've marked deployment.");
  assert.deepEqual(await logRows(page).filter({ hasText: "Mark deployment." }).count(), 1);
  assert.ok(await logRows(page).filter({ hasText: "Pinged" }).count());
  assert.ok(!statuses.some(({ url }) => url === "/api/adjutant/tts"));
  await page.click("#adjutantCollapse");
  await page.waitForSelector("#adjutantBar > #adjutantLive[aria-pressed=true]");
  assert.equal(await stop.getAttribute("title"), "Stop Adjutant Live voice (V)");
  await page.keyboard.press("v");
  await start.waitFor();
  assert.equal(await page.evaluate(() => window.liveMicStopped), true);

  await page.evaluate(() => { window.holdLiveStart = true; });
  await page.keyboard.press("v");
  await page.getByRole("button", { name: "Cancel Adjutant Live voice (V)" }).waitFor();
  await page.keyboard.press("v");
  await start.waitFor();

  await page.evaluate(() => { window.holdLiveStart = false; });
  await start.click();
  await stop.waitFor();
  await page.clock.fastForward(120_000);
  const notice = page.locator("#adjutantNotice");
  await notice.filter({ hasText: "Live voice paused after inactivity. Press V or click the headset to reconnect." }).waitFor();
  await start.click();
  await stop.waitFor();
  assert.equal(await notice.isVisible(), false);
  await page.evaluate(() => { window.liveMicStopped = window.livePeerClosed = false; });
  await page.evaluate(() => window.dispatchEvent(new Event("pagehide")));
  assert.deepEqual(await page.evaluate(() => [window.liveFrames.at(-1), window.liveMicStopped, window.livePeerClosed]),
    [{ type: "session.close" }, true, true]);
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

test("Adjutant streams tools and text, takes steering, and preserves the interrupted turn in the log", timeout, async t => {
  const tool = { id: "tool-1", name: "inspect_situation", label: "Inspect fleet" };
  const inspected = { ...tool, ok: true, durationMs: 154, summary: "Fleet reviewed" };
  let emit, finish, onStop, steered;
  const stopping = new Promise(resolve => { onStop = resolve; });
  const calls = [];
  t.after(() => finish?.());
  const adjutant = {
    capability: async () => ({ available: true, ttsAvailable: false }),
    reset: async () => {}, synthesizeSpeech: async () => Buffer.alloc(0),
    async chat(ctx) {
      calls.push(ctx.message);
      if (ctx.message === "Follow-up") return { status: "ok", reply: "Still on this channel." };
      emit = ctx.onEvent;
      ctx.signal.addEventListener("abort", () => finish?.(), { once: true });
      emit({ type: "delta", messageId: "opening", text: "Checking the fleet disposition." });
      emit({ type: "tool_start", ...tool });
      await new Promise(resolve => { finish = resolve; });
      emit({ type: "interrupted" });
      const plan = structuredClone(ctx.uiContext.draft.plan);
      plan.ships[0].name = "Interrupted draft";
      return { status: "interrupted", reply: "Tern 1 and Escort 1 are available.", spokenText: "", toolCalls: [inspected],
        uiActions: [{ type: "stage_deployment", plan },
          { type: "ping_ui", kind: "control", uiTarget: "deploy", label: "Deployment review" }] };
    },
    async steer({ message }) {
      steered = message;
      emit({ type: "steer", text: message });
      emit({ type: "tool_end", ...inspected });
      emit({ type: "delta_reset", messageId: "answer" });
      emit({ type: "delta", messageId: "answer", text: "Tern 1 and Escort 1 are available." });
      return { status: "steered" };
    },
    async interrupt({ signal }) {
      if (!signal) { onStop(); emit({ type: "interrupting" }); }
      return { status: "interrupted" };
    },
  };
  const { page, errors, player } = await fixture(t, { adjutant });
  const shots = path.resolve(".test-work", "adjutant-stream-shots");
  await fs.mkdir(shots, { recursive: true });
  await page.locator('#adjutantStatus[data-online=true]').waitFor();
  await page.getByText(/Ansible confirms receipt of mind state/).waitFor();
  const shipNames = () => page.evaluate(() => window.__systemUI.state.plan.ships.map(ship => ship.name));
  const originalNames = await shipNames();
  await chat(page, "Inspect the fleet");
  const article = page.locator('#adjutantLog article[data-role="adjutant"][data-streaming]');
  const stop = page.getByRole("button", { name: "Stop Adjutant", exact: true });
  const input = page.locator("#adjutantInput");
  await article.locator('.adjutant-tools [data-state="active"]').getByText("Inspect fleet").waitFor();
  await article.getByText("Checking the fleet disposition.").waitFor();
  assert.equal((await readLog(page, player("a"))).some(row => row.text.includes("Checking the fleet disposition.")), false);
  assert.equal(await input.isEnabled(), true);
  assert.equal(await input.getAttribute("placeholder"), "Steer Adjutant…");
  await page.getByRole("button", { name: "Steer Adjutant" }).waitFor();
  await stop.waitFor();
  assert.equal(await stop.getAttribute("title"), "Stop current reply (Esc)");
  await noCollision(page, true);
  await page.screenshot({ path: path.join(shots, "in-flight.png") });
  await chat(page, "Keep it brief");
  await page.locator('article[data-steer="true"]').getByText("STEER", { exact: true }).waitFor();
  await article.getByText("154ms").waitFor();
  assert.deepEqual(await article.locator(".adjutant-live-text p").allTextContents(),
    ["Checking the fleet disposition.", "Tern 1 and Escort 1 are available."]);
  assert.equal(steered, "Keep it brief");
  assert.deepEqual(calls, ["Inspect the fleet"], "steering does not start a second chat");

  await input.press("Escape");
  await page.waitForFunction(() => document.getElementById("adjutantStop").disabled);
  assert.equal(await page.isVisible("#adjutantPanel"), true);
  await article.getByText("Stopping", { exact: true }).waitFor();
  await stopping;
  finish();
  const completed = page.locator('article[data-status="interrupted"]');
  await completed.getByText("Interrupted", { exact: true }).waitFor();
  await completed.getByText("Pinged Deployment review", { exact: true }).waitFor();
  assert.deepEqual(await shipNames(), originalNames, "interrupted responses must not apply a staged draft");
  const record = completed.locator("details.adjutant-tool-record"), summary = record.locator("summary");
  assert.equal(await record.getAttribute("open"), null);
  assert.equal(await summary.textContent(), "1 tool call · 0.2s");
  assert.equal(await record.getByText("Inspect fleet").isVisible(), false);
  await stop.waitFor({ state: "hidden" });
  await noCollision(page, true);
  await page.screenshot({ path: path.join(shots, "completed-collapsed.png") });
  await summary.press("Enter");
  await record.getByText("Fleet reviewed", { exact: true }).waitFor();
  await page.screenshot({ path: path.join(shots, "completed-expanded.png") });
  await summary.press("Enter");
  await chat(page, "Follow-up");
  await page.getByText("Still on this channel.", { exact: true }).waitFor();
  const transcript = await rowMarkup(page);
  await page.reload();
  await completed.waitFor();
  assert.deepEqual(await rowMarkup(page), transcript, "restore finalized replies, tools, chips, steers and intro in place");
  assert.equal(await page.getByText(/Ansible confirms receipt of mind state/).count(), 1);
  assert.equal(await page.evaluate(() => window.briefingBlocked), undefined, "restored intro does not play");
  assert.equal(await record.getAttribute("open"), null);
  await summary.press("Enter");
  await record.getByText("Fleet reviewed", { exact: true }).waitFor();
  assert.deepEqual(errors, []);
});

test("Adjutant resets only the current side's persisted conversation", timeout, async t => {
  let resets = 0;
  const { page, player } = await fixture(t, { adjutant: {
    capability: async () => ({ available: true }),
    reset: async () => { resets++; },
    chat: async ({ message }) => ({ status: "ok", reply: `Acknowledged: ${message}` }),
  } });
  const online = () => page.locator('#adjutantStatus[data-online=true]').waitFor();
  const switchSide = async side => {
    await page.evaluate(player => sessionStorage.setItem("cbeams-system-tab-player", JSON.stringify(player)), player(side));
    await page.reload();
    await online();
  };
  await online();
  await page.getByText(/Ansible confirms receipt of mind state/).waitFor();
  await chat(page, "Side A report");
  await page.getByText("Acknowledged: Side A report", { exact: true }).waitFor();
  const sideA = await readLog(page, player("a"));
  await switchSide("b");
  assert.equal(await logRows(page).getByText(/Side A report/).count(), 0);
  await chat(page, "Side B report");
  await page.getByText("Acknowledged: Side B report", { exact: true }).waitFor();
  assert.deepEqual(await readLog(page, player("a")), sideA);
  assert.ok(!(await readLog(page, player("b"))).some(row => row.text.includes("Side A report")));
  const reset = page.getByRole("button", { name: "Reset conversation", exact: true });
  await reset.click();
  await reset.click();
  await page.getByText("Conversation reset.", { exact: true }).waitFor();
  assert.equal(resets, 1);
  assert.equal(await readLog(page, player("b")), null);
  assert.equal(await logRows(page).count(), 0);
  await page.reload();
  await online();
  assert.equal(await logRows(page).count(), 0);
  assert.equal(await readLog(page, player("b")), null);
  await switchSide("a");
  await page.getByText("Acknowledged: Side A report", { exact: true }).waitFor();
  assert.equal(await logRows(page).getByText(/Side B report/).count(), 0);
  assert.deepEqual(await readLog(page, player("a")), sideA);
});

test("Adjutant bounds saved transcripts and ignores malformed entries", timeout, async t => {
  const { page, player } = await fixture(t, { adjutant: {
    capability: async () => ({ available: true }),
    chat: async () => ({ status: "ok", reply: "Live reply." }),
  } });
  await page.getByText(/Ansible confirms receipt of mind state/).waitFor();
  await page.evaluate(({ matchId, side }) => {
    const prefix = "cbeams-adjutant-log:", key = `${matchId}:${side}`;
    const index = Array.from({ length: 24 }, (_, i) => ({ key: `another-match-${i}:a` }));
    for (const { key } of index) localStorage.setItem(prefix + key, "[]");
    const history = Array.from({ length: 105 }, (_, i) => ({ role: "admiral", text: `Saved note ${i}` }));
    history.push(null, { role: "error", text: "Transient error" },
      { role: "adjutant", text: "<em>Saved briefing</em>", clipId: "intro-deployment", chips: {}, tools: [null] });
    localStorage.setItem(prefix + key, JSON.stringify(history));
    localStorage.setItem(`${prefix}lru`, JSON.stringify(index));
  }, player("a"));
  await page.reload();
  await logRows(page).getByText("<em>Saved briefing</em>", { exact: true }).waitFor();
  assert.equal(await logRows(page).getByText("Saved note 0", { exact: true }).count(), 0);
  assert.equal(await logRows(page).locator("em").count(), 0);
  assert.equal(await logRows(page).getByText("Transient error").count(), 0);
  await chat(page, "New note");
  await logRows(page).getByText("Live reply.", { exact: true }).waitFor();
  const saved = await readLog(page, player("a"));
  assert.equal(saved.length, 100);
  assert.equal(saved.at(-1).text, "Live reply.");
  assert.deepEqual(await page.evaluate(() => {
    const prefix = "cbeams-adjutant-log:";
    return [JSON.parse(localStorage.getItem(`${prefix}lru`)).length, localStorage.getItem(`${prefix}another-match-0:a`)];
  }), [24, null]);
});

test("Adjutant recovers from storage quota by evicting older scopes before trimming its current transcript", timeout, async t => {
  const { page, player } = await fixture(t, { adjutant: {
    capability: async () => ({ available: true }),
    chat: async ({ message }) => ({ status: "ok", reply: `Quota reply: ${message}` }),
  } });
  await page.getByText(/Ansible confirms receipt of mind state/).waitFor();
  const current = player("a");
  await page.evaluate(({ matchId, side }) => {
    const prefix = "cbeams-adjutant-log:", index = `${prefix}lru`, transcript = `${prefix}${matchId}:${side}`;
    const [oldest, middle, newest] = ["oldest:b", "middle:a", "newest:b"];
    const stored = length => JSON.stringify([{ role: "admiral", text: "x".repeat(length) }]);
    localStorage.setItem(prefix + oldest, stored(500));
    localStorage.setItem(prefix + middle, stored(3000));
    localStorage.setItem(prefix + newest, stored(500));
    localStorage.setItem(index, JSON.stringify([oldest, middle, newest, `${matchId}:${side}`].map(key => ({ key }))));
    const usage = () => Object.keys(localStorage).filter(key => key.startsWith(prefix))
      .reduce((sum, key) => sum + localStorage.getItem(key).length, 0);
    const setItem = Storage.prototype.setItem;
    window.testQuota = { usage, limit: Infinity, errors: [] };
    Storage.prototype.setItem = function (key, value) {
      if (this === localStorage &&
          ((key === index && localStorage.getItem(prefix + oldest)) ||
           (key === transcript && usage() - (localStorage.getItem(key)?.length ?? 0) + value.length > window.testQuota.limit))) {
        window.testQuota.errors.push(key === index ? "index" : "transcript");
        throw new DOMException("Test storage quota reached", "QuotaExceededError");
      }
      return setItem.call(this, key, value);
    };
  }, current);
  const send = async text => {
    await chat(page, text);
    await logRows(page).getByText(`Quota reply: ${text}`, { exact: true }).waitFor();
  };
  const retained = () => page.evaluate(() => {
    const prefix = "cbeams-adjutant-log:", index = `${prefix}lru`;
    return {
      indexed: JSON.parse(localStorage.getItem(index)).map(row => row.key),
      stored: Object.keys(localStorage).filter(key => key.startsWith(prefix) && key !== index)
        .map(key => key.slice(prefix.length)).sort(),
    };
  });
  const scope = `${current.matchId}:${current.side}`;
  await send("Index pressure");
  assert.deepEqual(await retained(), { indexed: ["middle:a", "newest:b", scope], stored: [scope, "middle:a", "newest:b"].sort() });
  await page.evaluate(() => { window.testQuota.limit = window.testQuota.usage(); });
  await send("Transcript pressure");
  assert.deepEqual(await retained(), { indexed: ["newest:b", scope], stored: [scope, "newest:b"].sort() });
  const beforeTrim = await readLog(page, current);
  assert.ok(beforeTrim.some(row => row.text === "Quota reply: Index pressure"));
  await page.evaluate(() => { window.testQuota.limit = 200; });
  await send("Current scope pressure");
  assert.deepEqual(await retained(), { indexed: [scope], stored: [scope] });
  assert.deepEqual(await page.evaluate(() => [...new Set(window.testQuota.errors)]), ["index", "transcript"]);
  const trimmed = await readLog(page, current);
  assert.equal(trimmed.at(-1).text, "Quota reply: Current scope pressure");
  assert.ok(trimmed.length < beforeTrim.length);
  assert.equal(await logRows(page).getByText("Quota reply: Index pressure", { exact: true }).count(), 1);
  await page.reload();
  await logRows(page).getByText("Quota reply: Current scope pressure", { exact: true }).waitFor();
  assert.equal(await logRows(page).getByText("Quota reply: Index pressure", { exact: true }).count(), 0);
});

test("Adjutant parses split UTF-8 SSE frames and retries idle steering as a JSON chat", timeout, async t => {
  const { page } = await fixture(t, { adjutant: {
    capability: async () => ({ available: true }), chat: async () => {}, reset: async () => {}, synthesizeSpeech: async () => {},
  } });
  await page.locator('#adjutantStatus[data-online=true]').waitFor();
  await page.evaluate(() => {
    const fetch = window.fetch;
    const json = (body, status = 200) => Response.json(body, { status });
    const encode = text => new TextEncoder().encode(text);
    window.adjutantTransport = [];
    window.fetch = async (target, options) => {
      const action = /\/adjutant\/(chat|steer)$/.exec(target)?.[1];
      if (!action) return fetch(target, options);
      window.adjutantTransport.push([action, JSON.parse(options.body).message, options.headers.Accept]);
      if (action === "steer") return json({ code: "ADJUTANT_IDLE", error: "Already idle" }, 409);
      if (window.adjutantTransport.length > 1) return json({ status: "ok", reply: "JSON follow-up.",
        toolCalls: [{ id: "tool-1", name: "preview_orders", label: "Preview orders", ok: true, durationMs: 280, summary: "Preview ready" }] });
      return new Response(new ReadableStream({
        start(controller) {
          const bytes = encode(': ping\r\n\r\nevent: delta\r\ndata: {"text":"Signal 🛰 received.","messageId":"m1"}\r\n\r\n');
          const split = bytes.indexOf(0xf0);
          controller.enqueue(bytes.slice(0, split + 2));
          controller.enqueue(bytes.slice(split + 2, -1));
          controller.enqueue(bytes.slice(-1));
          window.adjutantFinish = () => {
            controller.enqueue(encode('event: done\ndata: {"status":"ok","reply":"Signal 🛰 received."}\n\n'));
            controller.close();
          };
        },
      }), { headers: { "Content-Type": "text/event-stream; charset=utf-8" } });
    };
  });
  await chat(page, "First message");
  await page.getByText("Signal 🛰 received.", { exact: true }).waitFor();
  await chat(page, "Second message");
  await page.waitForFunction(() => window.adjutantTransport.length === 2);
  await page.evaluate(() => window.adjutantFinish());
  await page.getByText("JSON follow-up.", { exact: true }).waitFor();
  const calls = await page.evaluate(() => window.adjutantTransport);
  assert.deepEqual(calls.map(([action, message]) => [action, message]),
    [["chat", "First message"], ["steer", "Second message"], ["chat", "Second message"]]);
  assert.equal(calls[0][2], "text/event-stream, application/json");
  assert.equal(await page.locator('[data-role="admiral"]').getByText("Second message", { exact: true }).count(), 1);
  assert.equal(await page.locator('[data-steer="true"]').count(), 0);
  const summary = page.locator("details.adjutant-tool-record summary");
  await summary.getByText("1 tool call · 0.3s", { exact: true }).waitFor();
  await summary.press("Enter");
  await page.getByText("Preview ready", { exact: true }).waitFor();
});

test("Adjutant reopens a collapsed dock for a timed-out reply and retries from the fault card", timeout, async t => {
  const messages = [];
  let resets = 0, expire;
  t.after(() => expire?.());
  const { page, player } = await fixture(t, { adjutant: {
    capability: async () => ({ available: true }), synthesizeSpeech: async () => {},
    reset: async () => { resets++; },
    async chat({ message, onEvent }) {
      messages.push(message);
      if (messages.length > 1) return { status: "ok", reply: "Fleet report received." };
      onEvent({ type: "delta", messageId: "partial", text: "The fleet is standing by." });
      await new Promise(resolve => { expire = resolve; });
      throw Object.assign(new Error("Timeout after 120000ms waiting for session.idle"), { status: 504, code: "ADJUTANT_TIMEOUT" });
    },
  } });
  await page.locator('#adjutantStatus[data-online=true]').waitFor();
  await chat(page, "Review the fleet");
  await page.getByText("The fleet is standing by.", { exact: true }).waitFor();
  await page.getByRole("button", { name: "Collapse Adjutant", exact: true }).click();
  assert.equal(await page.isVisible("#adjutantPanel"), false);
  await page.locator("#map").focus();
  expire();
  const log = page.getByRole("log", { name: "Transmissions" });
  const fault = log.locator('article.adjutant-error-card[data-role="error"]');
  await fault.getByRole("heading", { name: "Adjutant timed out" }).waitFor();
  assert.equal(await log.getAttribute("aria-live"), "polite");
  assert.equal(await page.evaluate(() => document.activeElement.id), "map", "the reopened panel does not steal focus");
  await page.getByText("The fleet is standing by.", { exact: true }).waitFor();
  const retry = fault.getByRole("button", { name: "Retry", exact: true });
  const reset = fault.getByRole("button", { name: "Reset link", exact: true });
  await retry.waitFor();
  assert.equal(await reset.isVisible(), true);
  assert.equal(await page.isVisible("#adjutantNotice"), false);
  assert.doesNotMatch(await fault.textContent(), /session\.idle|120000|504/);
  const saved = await readLog(page, player("a"));
  assert.equal(saved.at(-1).status, "failed");
  assert.ok(saved.every(row => row.role !== "error"));
  await noCollision(page, true);
  const shots = path.resolve(".test-work", "adjutant-stream-shots");
  await fs.mkdir(shots, { recursive: true });
  await page.screenshot({ path: path.join(shots, "inline-timeout.png") });
  await retry.press("Enter");
  await page.getByText("Fleet report received.", { exact: true }).waitFor();
  assert.deepEqual(messages, ["Review the fleet", "Review the fleet"]);
  assert.equal(await fault.isVisible(), true);
  await reset.click();
  await page.getByText("Conversation reset.", { exact: true }).waitFor();
  assert.equal(resets, 1, "reset link uses the normal reset without another confirmation");
  assert.equal(await fault.count(), 0);
});

test("Retry probes the connection again after Adjutant has been offline", timeout, async t => {
  let available = false;
  const calls = [];
  const { page } = await fixture(t, { adjutant: {
    async capability() { calls.push(["status", available]); return { available }; },
    async chat({ message }) { calls.push(["chat", message]); return { status: "ok", reply: "Back online." }; },
  } });
  await chat(page, "Report when ready");
  const fault = page.locator('#adjutantLog article[data-role="error"]');
  await fault.getByRole("heading", { name: "Adjutant offline" }).waitFor();
  assert.deepEqual(calls.at(-1), ["status", false]);
  const offlineCalls = calls.length;
  available = true;
  await fault.getByRole("button", { name: "Retry", exact: true }).click();
  await page.getByText("Back online.", { exact: true }).waitFor();
  assert.deepEqual(calls.slice(offlineCalls), [["status", true], ["chat", "Report when ready"]]);
});

function stubSpeech() {
  for (const [pref, checked] of [["autoSpeak", true], ["autoIntro", false]]) {
    const input = document.querySelector(`[data-pref="${pref}"]`);
    input.checked = checked;
    input.dispatchEvent(new Event("change", { bubbles: true }));
  }
  window.testSpeech = { played: [], cancelled: 0 };
  speechSynthesis.speak = utterance => { testSpeech.played.push(utterance.text); testSpeech.current = utterance; utterance.onstart(); };
  speechSynthesis.cancel = () => { testSpeech.cancelled++; };
}

for (const outcome of ["unavailable", "network error", "mixed", "during playback",
  "muted", "zero volume", "captain voices off", "disabled while pending"]) {
  test(`captain seal acknowledgement: ${outcome}`, timeout, async t => {
    const reply = "I’ll screen the eastern approach.", offlineLead = "Intent noted. Standing orders remain in force.";
    const { page, api, errors } = await fixture(t, { captainAck: { sessionFactory: async () => {
      throw new Error("Ack endpoint was not intercepted");
    } },
      adjutant: {
        capability: async () => ({ available: true, ttsAvailable: false }),
        async chat({ adapter }) {
          const { own } = await adapter.getObservation();
          const [held, live, ...rest] = own.filter(ship => ship.alive);
          const hold = require("../captain-orders.js").compile({ mode: "hold" }, held);
          return { status: "ok", uiActions: [{ type: "stage_orders", groups: [
            { shipIds: [held.id], captain: hold }, { shipIds: [live.id], briefing: "Screen the eastern approach." },
          ], continueIds: rest.map(ship => ship.id) }] };
        },
      },
    });
    await phase(page, "deployment");
    await page.locator("#adjutantBriefing").waitFor();
    await page.evaluate(stubSpeech);
    await api("b", "deploy", { plan: (await api("b")).plan });
    await page.locator('#deploy[aria-disabled=false]').click();
    await phase(page, "planning");
    await page.waitForFunction(() => window.__systemUI.state.view.saved);
    const [held, live] = (await api("a")).own.filter(ship => ship.alive);
    const gate = Promise.withResolvers(), arrived = Promise.withResolvers();
    const comms = [], statusArrived = Promise.withResolvers();
    const disabled = ["muted", "zero volume", "captain voices off"].includes(outcome);
    const cancelling = outcome === "disabled while pending";
    await page.route(/\/captains\/acknowledge$/, async route => {
      comms.push("acknowledge");
      arrived.resolve(route.request().postDataJSON());
      await gate.promise;
      if (cancelling) return route.abort().catch(() => {});
      if (outcome === "network error") return route.abort("failed");
      if (outcome === "unavailable") return route.fulfill({ json: { available: false, lines: [] } });
      return route.fulfill({ json: { available: true,
        lines: [{ shipId: live.id, shipName: live.name, line: reply, spokenText: reply, speak: true }] } });
    });
    t.after(() => gate.resolve());
    if (disabled || cancelling) await page.route(/\/captains\/status$/, async route => {
      comms.push("status");
      statusArrived.resolve();
      await gate.promise;
      return route.abort().catch(() => {});
    });
    await chat(page, "Stage a briefing and hold");
    await page.getByText(/Staged orders · \d+ hulls/).waitFor();
    if (disabled) await page.evaluate(outcome => {
      if (outcome === "muted") return document.getElementById("adjutantMute").click();
      const input = document.querySelector(`[data-pref="${outcome === "zero volume" ? "volume" : "captainVoices"}"]`);
      if (outcome === "zero volume") input.value = 0;
      else input.checked = false;
      input.dispatchEvent(new Event("change", { bubbles: true }));
    }, outcome);
    await page.locator('#roll[aria-disabled=false]').click();
    await page.waitForFunction(() => window.__systemUI.state.view.submitted);
    if (!disabled) assert.deepEqual((await arrived.promise).shipIds, [live.id], "Commander-only hold does not invoke Luna");
    if (disabled || cancelling) {
      await page.route(/\/api\/system\/matches\/[^/?]+$/, async route =>
        route.fulfill({ json: await page.evaluate(() => window.__systemUI.state.view) }));
      await page.evaluate(shipId => {
        const { state: { view }, accept } = window.__systemUI;
        accept({ ...view, turn: view.turn + 1, time: view.time + 60, submitted: false, captainAcknowledgements: true,
          turnReport: { startTime: view.time, endTime: view.time + 60, counts: {},
            notices: [{ shipId, type: "combat-damage", at: view.time + 4, time: view.time + 60 }] } });
      }, live.id);
      if (cancelling) {
        await statusArrived.promise;
        const failed = [page.waitForEvent("requestfailed", req => req.url().endsWith("/captains/status")),
          page.waitForEvent("requestfailed", req => req.url().endsWith("/captains/acknowledge"))];
        await page.evaluate(() => document.getElementById("adjutantMute").click());
        for (const request of await Promise.all(failed)) assert.match(request.failure().errorText, /ABORTED/);
      }
      const log = page.locator("#adjutantLog [data-role=captain]");
      await log.filter({ hasText: offlineLead }).waitFor();
      await log.filter({ hasText: "Damage report." }).waitFor();
      assert.deepEqual(comms, cancelling ? ["acknowledge", "status"] : []);
      assert.deepEqual(await page.evaluate(() => testSpeech.played), []);
      return;
    }
    let activeReport;
    if (outcome === "during playback") {
      await page.route(/\/captains\/status$/, route => route.fulfill({ json: { available: false, lines: [] } }));
      await page.route(/\/api\/system\/matches\/[^/?]+$/, async route =>
        route.fulfill({ json: await page.evaluate(() => window.__systemUI.state.view) }));
      await page.clock.install();
      await page.evaluate(shipId => {
        const toggle = document.querySelector("#autoPlayTurns");
        toggle.checked = true;
        toggle.dispatchEvent(new Event("change", { bubbles: true }));
        const { state: { view }, accept } = window.__systemUI;
        accept({ ...view, turn: view.turn + 1, time: view.time + 60, submitted: false,
          turnReport: { startTime: view.time, endTime: view.time + 60, counts: {},
            notices: [{ shipId, type: "combat-damage", at: view.time + 4, time: view.time + 60 }] } });
      }, live.id);
      try {
        await page.clock.runFor(1900);
        activeReport = "Damage report. Check hull status.";
        assert.deepEqual(await page.evaluate(() => testSpeech.played), [activeReport]);
        assert.notEqual(await page.evaluate(() => window.__systemUI.state.mapEpoch), null);
      } finally { gate.resolve(); }
    }
    gate.resolve();
    const log = page.locator("#adjutantLog [data-role=captain]");
    await log.filter({ hasText: "Commander-only hold" }).waitFor();
    const onLuna = outcome === "mixed" || outcome === "during playback";
    await log.filter({ hasText: onLuna ? reply : offlineLead }).waitFor();
    assert.equal(await log.filter({ hasText: onLuna ? offlineLead : reply }).count(), 0, "No duplicate reply for the live ship");
    const { played, cancelled } = await page.evaluate(() => testSpeech);
    assert.deepEqual(played, [activeReport || (onLuna ? reply : "Standing down the watch. Awaiting your orders.")]);
    assert.equal(cancelled, 0, "A late acknowledgement does not interrupt the active battle report");
    assert.deepEqual(errors.filter(error => outcome !== "network error" || !error.includes("net::ERR_FAILED")), []);
  });
}

test("turn comms play one lead at NOW and use optional Luna wording without revealing future events", timeout, async t => {
  const { page, api } = await fixture(t, { adjutant: { capability: () => ({ available: false }) } });
  await phase(page, "deployment");
  await page.locator("#adjutantBriefing").waitFor();
  await page.evaluate(stubSpeech);
  await api("b", "deploy", { plan: (await api("b")).plan });
  await page.locator('#deploy[aria-disabled=false]').click();
  await phase(page, "planning");
  await page.waitForFunction(() => window.__systemUI.state.view.saved);
  await page.route(/\/api\/system\/matches\/[^/?]+$/, async route =>
    route.fulfill({ json: await page.evaluate(() => window.__systemUI.state.view) }));
  await page.evaluate(() => {
    window.setCaptainAutoplay = enabled => {
      const input = document.querySelector("#autoPlayTurns");
      input.checked = enabled;
      input.dispatchEvent(new Event("change", { bubbles: true }));
    };
    setCaptainAutoplay(false);
    window.advanceWithNotices = (events = [], extra = {}) => {
      const { state: { view }, accept } = window.__systemUI;
      accept({ ...view, ...extra, turn: view.turn + 1, time: view.time + 60,
        turnReport: { startTime: view.time, endTime: view.time + 60, counts: {}, notices: events.map(({ offset, ...event }) =>
          offset === undefined ? { time: view.time + 30, ...event } : { time: view.time + 60, at: view.time + offset, ...event }) } });
    };
    const [first, second] = window.__systemUI.state.view.own;
    advanceWithNotices([
      { shipId: first.id, type: "captain-decision", activity: { id: "shield-on-fire", applied: ["systems:shield"] } },
      { shipId: second.id, type: "relic-extracted" },
      { shipId: first.id, type: "combat-damage" },
    ]);
  });
  const log = page.locator('#adjutantLog [data-role="captain"]');
  await log.filter({ hasText: "Relic extracted." }).waitFor();
  await log.filter({ hasText: "Damage report." }).waitFor();
  assert.equal(await log.count(), 2, "One report per hull, capped at two hulls");
  const played = () => page.evaluate(() => testSpeech.played);
  assert.deepEqual(await played(), ["Relic extracted."]);
  await page.evaluate(() => testSpeech.current.onend());
  await page.evaluate(() => {
    advanceWithNotices([{ shipId: window.__systemUI.state.view.own[0].id, type: "contact-acquired" }]);
  });
  assert.deepEqual(await played(), ["Relic extracted."], "A routine acquisition notice is silent");

  const arrived = Promise.withResolvers(), answer = Promise.withResolvers(), luna = "We have taken damage. Checking the hull.";
  await page.route(/\/captains\/status$/, async route => {
    const query = route.request().postDataJSON(); arrived.resolve(query);
    await answer.promise;
    await route.fulfill({ json: { available: true, lines: [{ shipId: query.reports[0].shipId, line: luna }] } });
  });
  t.after(() => answer.resolve());
  await page.clock.install();
  await page.evaluate(() => {
    setCaptainAutoplay(true);
    testSpeech.played = [];
    const [first, second] = window.__systemUI.state.view.own;
    advanceWithNotices([
      { shipId: first.id, type: "contact-acquired", offset: 4 },
      { shipId: first.id, type: "combat-damage", offset: 6 },
      { shipId: second.id, type: "capture-working", offset: 40 },
    ], { captainAcknowledgements: true });
  });
  const selection = (await arrived.promise).reports;
  assert.deepEqual(selection.map(({ kind, contactId }) => [kind, contactId]), [["damage", null], ["capture-working", null]]);
  assert.equal(selection[1].at - selection[0].at, 34);
  answer.resolve();
  await page.clock.runFor(250);
  assert.deepEqual(await played(), [], "Nothing speaks at boundary acceptance");
  assert.equal(await log.filter({ hasText: "Excavation underway." }).count(), 0, "The log does not reveal later events");
  await page.clock.runFor(1900);
  assert.deepEqual(await played(), [luna], "Luna wording replaces, not duplicates, the deterministic line");
  assert.equal(await log.filter({ hasText: "Damage report." }).count(), 1);
  await page.evaluate(() => testSpeech.current.onend());
  await page.locator("#playbackReturnNow").click();
  await log.filter({ hasText: "Excavation underway." }).waitFor();
  await page.locator("#timePlay").click();
  await page.clock.runFor(4200);
  assert.deepEqual(await played(), [luna], "Replay does not repeat automatic audio");
  assert.equal(await log.filter({ hasText: luna }).count(), 1);
});

test("nonhuman and spectator turn views cannot dispatch captain or speech requests", timeout, async t => {
  const { page, api } = await fixture(t, { adjutant: { capability: () => ({ available: true, ttsAvailable: true }) } });
  await phase(page, "deployment");
  await page.evaluate(stubSpeech);
  await api("b", "deploy", { plan: (await api("b")).plan });
  await page.locator('#deploy[aria-disabled=false]').click();
  await phase(page, "planning");
  const comms = [];
  await page.route(/\/(?:captains\/(?:status|acknowledge)|adjutant\/tts)$/, route => {
    comms.push(route.request().url());
    return route.fulfill({ json: { available: false, lines: [] } });
  });
  await page.route(/\/api\/system\/matches\/[^/?]+$/, async route =>
    route.fulfill({ json: await page.evaluate(() => window.__systemUI.state.view) }));
  await page.evaluate(() => {
    const { state, accept } = window.__systemUI;
    for (const flags of [{ voiceAvailable: false }, { voiceAvailable: true, spectator: true },
      { voiceAvailable: true, spectator: false, replay: true }]) {
      const { view } = state;
      accept({ ...view, ...flags, captainAcknowledgements: true, turn: view.turn + 1, time: view.time + 60,
        turnReport: { startTime: view.time, endTime: view.time + 60, counts: {},
          notices: [{ type: "combat-damage", shipId: view.own[0].id, time: view.time + 30 }] } });
    }
  });
  assert.deepEqual(await page.evaluate(() => testSpeech.played), []);
  assert.equal(await page.locator('#adjutantLog [data-role="captain"]').count(), 0);
  assert.deepEqual(comms, []);
});

test("swept ghosts are distinct from stale tracks and the selected ghost drops only its target", timeout, async t => {
  const { page, api } = await fixture(t);
  await phase(page, "deployment");
  await api("b", "deploy", { plan: (await api("b")).plan });
  await page.locator('#deploy[aria-disabled=false]').click();
  await phase(page, "planning");
  await page.waitForFunction(() => window.__systemUI.state.view.saved);
  await page.route(/\/api\/system\/matches\/[^/?]+$/, async route =>
    route.fulfill({ json: await page.evaluate(() => window.__systemUI.state.view) }));
  const testView = await page.evaluate(() => {
    const { state, draw, transform } = window.__systemUI, { view } = state;
    const observer = view.own.find(ship => ship.inventory.some(m => m.type === "laser"));
    const seeded = ["fresh", "stale", "swept"].map((kind, i) => ({
      ...transform().world({ x: 700 + 200 * i, y: 430 }), kind: "track", id: `test-${kind}`,
      ownerId: observer.contactPictureOwnerId || observer.id, layer: state.layer, vx: 0, vy: 0,
      epoch: view.time, measurementEpoch: view.time - (i ? 670 : 4), positionSigma: 20,
      ...(i === 1 && { stale: true }),
      ...(i === 2 && { sweptClear: { observerId: observer.id, at: view.time, rangeKm: 30, activeRangeKm: 150, coverage: "center" } }),
    }));
    view.contacts = seeded;
    state.groups = [{ shipIds: [observer.id], flight: { mode: "coast" }, systems: {
      laser: { enabled: false, mode: "track", targetId: seeded[2].id, targetIds: [seeded[2].id, seeded[0].id] },
    } }];
    const ctx = document.querySelector("#map").getContext("2d"), stroke = ctx.stroke, styles = new Map();
    const probe = document.createElement("canvas").getContext("2d");
    const colors = new Map(["#a9728c78", "#7e98b066", "#94afc9aa"].map(color => {
      probe.strokeStyle = color;
      return [probe.strokeStyle, color];
    }));
    ctx.stroke = function (...args) {
      const color = colors.get(this.strokeStyle);
      if (color) styles.set(color, this.getLineDash());
      return stroke.apply(this, args);
    };
    try { draw(); } finally { ctx.stroke = stroke; }
    const r = document.querySelector("#map").getBoundingClientRect();
    const ghost = state.markers.find(m => m.id === seeded[2].id);
    return { point: { x: ghost.x + r.left, y: ghost.y + r.top }, labels: state.labelBounds.map(row => row.text),
      styles: Object.fromEntries(styles), name: observer.name };
  });
  assert.ok(testView.labels.some(text => text.includes("11m · STALE")));
  assert.ok(testView.labels.some(text => text.includes("11m · SWEPT EMPTY")));
  assert.deepEqual(testView.styles["#a9728c78"], [4, 4]);
  assert.deepEqual(testView.styles["#7e98b066"], [3, 5]);
  assert.deepEqual(testView.styles["#94afc9aa"], [], "The swept ghost has a solid cross");
  await page.mouse.click(testView.point.x, testView.point.y);
  const detail = page.locator("#contactBands");
  await detail.getByText(`Pinned by ${testView.name} laser`).waitFor();
  assert.match(await detail.innerText(), /estimated center only.*no hull echo detected/);
  await detail.getByRole("button", { name: "Drop target" }).click();
  assert.deepEqual(await page.evaluate(() => {
    const { flight, systems: { laser } } = window.__systemUI.state.groups[0];
    return { flight, laser };
  }), { flight: { mode: "coast" }, laser: { enabled: false, mode: "track", targetId: "test-fresh", targetIds: ["test-fresh"] } });
});

test("voice serializes authorized TTS, cancels playback on dictation and selects distinct fallback voices", async t => {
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
    AbortController, AbortSignal, URL, setTimeout: setImmediate, clearTimeout: clearImmediate,
    localStorage: { getItem: key => pref.get(key), setItem: (key, value) => pref.set(key, value) },
    fetch: async (url, opts) => {
      requests.push({ url, token: opts.headers.Authorization, body: JSON.parse(opts.body) });
      return new Response("mock", { status: fallback ? 503 : 200, headers: { "Content-Type": "audio/mpeg" } });
    },
  });

  await t.test("disabled speech blocks streaming prefetch, queued captain speech and browser synthesis", async () => {
    const requests = [], spoken = [], timers = [];
    class Utterance { constructor(text) { this.text = text; } }
    const window = { SpeechSynthesisUtterance: Utterance, speechSynthesis: {
      getVoices: () => [], speak: line => spoken.push(line.text), cancel() {},
    } };
    vm.runInNewContext(await fs.readFile(path.join(__dirname, "../adjutant-voice.js"), "utf8"), {
      window, SpeechSynthesisUtterance: Utterance, AbortController, AbortSignal, DOMException,
      performance, setTimeout: callback => timers.push(callback), clearTimeout() {},
      fetch: async (url, opts) => { requests.push([url, JSON.parse(opts.body).text]); return new Response(null, { status: 503 }); },
    });
    let live = true;
    const voice = window.CbeamsAdjutantVoice.create({ allowSpeech: () => live,
      transport: () => ({ ttsAvailable: true, endpoint: "/api/adjutant/tts" }) });
    const captain = { role: "captain", shipId: "a-1", text: "Under fire." };
    const mutedStream = voice.streamSpeech();
    voice.settings({ muted: true });
    mutedStream.append("Prefetch this sentence. ");
    assert.equal(voice.streamSpeech(), null);
    voice.speakCaptains([captain]);
    assert.equal((await voice.speak({ ...captain, manual: true, browserOnly: true })).muted, true);
    voice.settings({ muted: false, volume: 0 });
    assert.equal((await voice.speak({ text: "Volume zero." })).muted, true);
    voice.settings({ volume: .8, autoSpeak: false });
    assert.equal(voice.streamSpeech(), null);
    voice.settings({ autoSpeak: true, captainVoices: false });
    voice.speakCaptains([captain]);
    live = false;
    assert.equal((await voice.speak({ text: "Spectator.", manual: true })).muted, true);
    assert.deepEqual([requests, spoken], [[], []]);
    live = true;
    const retry = voice.speak({ text: "Do not retry after muting." });
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(requests.length, 1);
    voice.settings({ muted: true });
    timers.forEach(callback => callback());
    await retry;
    assert.equal(requests.length, 1);
    assert.deepEqual(spoken, []);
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
  const adjutant = voice.speak({ text: "Orders ready" });
  const stale = voice.speak({ text: "Stale report", role: "captain", autoCaptain: true, shipId: "a-1" });
  voice.stop({ autoCaptainOnly: true });
  assert.equal((await stale).stopped, true, "Selective cancellation drops queued captain audio and keeps the Adjutant reply");
  const captain = voice.speak({ text: "Standing by", role: "captain", shipId: "a-1" });
  await tick(); await tick(); spoken[0].onend(); await adjutant; await tick(); await tick();
  assert.notEqual(spoken[0].voice.name, spoken[1].voice.name);
  assert.notEqual(spoken[0].pitch, spoken[1].pitch);
  voice.stop(); assert.equal((await captain).stopped, true); assert.equal(cancelled, true);
});

test("turn voice overlaps two ships with a stagger, never queues excess reports, and falls back only to the lead", async () => {
  const items = [], requests = [], spoken = [], timers = [];
  let unavailable = false, captainCancelled = 0;
  const Audio = class {
    constructor() { items.push(this); }
    play() { this.onplaying(); return Promise.resolve(); }
    pause() { this.paused = true; }
    removeAttribute() {}
  };
  class Utterance { constructor(text) { this.text = text; } }
  const window = { SpeechSynthesisUtterance: Utterance, speechSynthesis: {
    getVoices: () => [], speak: row => spoken.push(row), cancel: () => captainCancelled++,
  } };
  vm.runInNewContext(await fs.readFile(path.join(__dirname, "../adjutant-voice.js"), "utf8"), {
    window, Audio, SpeechSynthesisUtterance: Utterance, AbortController, AbortSignal, URL,
    performance: { now: () => 100 },
    setTimeout: (callback, delay) => timers.push({ callback, delay }), clearTimeout: () => {},
    fetch: async (_url, opts) => {
      requests.push(JSON.parse(opts.body).text);
      return new Response("mock", { status: unavailable ? 503 : 200, headers: { "Content-Type": "audio/mpeg" } });
    },
  });
  const voice = window.CbeamsAdjutantVoice.create({ transport: () => ({ ttsAvailable: true, endpoint: "/tts" }) });
  const report = (shipId, text) => ({ role: "captain", shipId, text });
  const tick = () => new Promise(resolve => setImmediate(resolve));
  voice.speakCaptains([report("a", "Lead"), report("a", "Duplicate ship"), report("b", "Wing"), report("c", "Over capacity")]);
  await tick();
  assert.deepEqual(requests, ["Lead", "Wing"]);
  assert.equal(items.length, 1);
  assert.equal(timers[0].delay, 150);
  timers[0].callback();
  await tick();
  assert.equal(items.length, 2, "The wing starts without waiting for the lead to end");
  assert.ok(items[0].onended && items[1].onended, "Both Audio instances remain active");
  voice.speakCaptains([report("c", "Busy"), report("a", "Still transmitting")]);
  voice.stop({ autoCaptainOnly: true });
  assert.ok(items.every(item => item.paused));
  await tick();
  assert.deepEqual(requests, ["Lead", "Wing"], "No suppressed report starts after the channels free up");
  unavailable = true;
  voice.speakCaptains([report("a", "Fallback lead"), report("b", "Fallback wing")]);
  await tick();
  assert.deepEqual(timers.slice(1).map(timer => timer.delay), [400, 400]);
  for (const timer of timers.slice(1)) timer.callback();
  await tick();
  assert.deepEqual(spoken.map(row => row.text), ["Fallback lead"]);
  voice.speakCaptains([report("c", "Fallback busy")]);
  await tick();
  voice.stopPlaybackCaptains();
  assert.equal(captainCancelled, 1);
  assert.deepEqual(spoken.map(row => row.text), ["Fallback lead"], "Browser speech does not stack a backlog");
});

test("long Adjutant audio retries once, prefetches without opening URLs, and aborts unfinished chunks", async () => {
  const requests = [], playing = [], urls = [], revoked = [], retry = [], browser = [];
  let stall;
  const sentences = Array.from({ length: 5 }, (_, i) =>
    `Leg ${i + 1} ${"holds a steady course under the escort's sensor cover ".repeat(3)}until the next turn.`);
  const Audio = class {
    play() { playing.push(this); this.onplaying(); return Promise.resolve(); }
    pause() { this.paused = true; }
    removeAttribute() {}
  };
  const window = { SpeechSynthesisUtterance: class {}, speechSynthesis: { speak: row => browser.push(row) } };
  vm.runInNewContext(await fs.readFile(path.join(__dirname, "../adjutant-voice.js"), "utf8"), {
    window, Audio, AbortController, AbortSignal, setTimeout: (callback, delay) => retry.push({ callback, delay }), clearTimeout() {},
    URL: { createObjectURL: () => { const url = `blob:${urls.length}`; urls.push(url); return url; }, revokeObjectURL: url => revoked.push(url) },
    fetch: async (_url, { body, signal }) => {
      const input = JSON.parse(body);
      requests.push(input);
      if (stall && input.text.includes("Leg 3")) return new Promise((_, reject) => {
        signal.addEventListener("abort", () => { stall = "aborted"; reject(signal.reason); }, { once: true });
      });
      return new Response("mock", { status: requests.length === 1 ? 429 : 200, headers: { "Content-Type": "audio/mpeg" } });
    },
  });
  const voice = window.CbeamsAdjutantVoice.create({ transport: () => ({ ttsAvailable: true, endpoint: "/tts" }) });
  const tick = () => new Promise(resolve => setImmediate(resolve));
  const text = sentences.join(" ");
  const reply = voice.speak({ text });
  await tick();
  assert.equal(playing.length, 0);
  assert.deepEqual(retry.map(timer => timer.delay), [400]);
  retry[0].callback();
  await tick();
  assert.equal(playing.length, 1);
  assert.equal(urls.length, 1, "prefetched audio has no URL until playback");
  assert.equal(requests.length, 3, "the second chunk is already requested while the first is playing");
  assert.deepEqual(requests[0], requests[1]);
  assert.equal(requests[1].chime, true);
  assert.equal(requests[2].chime, false);
  for (let i = 0; i < 3; i++) { playing[i].onended(); await tick(); }
  await reply;
  assert.equal(requests.slice(1).map(req => req.text).join(" "), text);
  assert.ok(requests.every(req => req.text.length <= 400));
  assert.ok(requests[1].text.endsWith(".") && requests[2].text.startsWith("Leg 3"));
  assert.deepEqual(revoked, urls);
  assert.deepEqual(browser, []);

  stall = "pending";
  const cancelled = voice.speak({ text });
  await tick();
  voice.stop();
  assert.equal((await cancelled).stopped, true);
  assert.equal(stall, "aborted");
  assert.deepEqual(revoked, urls);
  assert.deepEqual(browser, []);
});

test("streamed Adjutant audio starts before done, cancels discarded preambles, and replays the full reply", timeout, async t => {
  const first = "Hold the line.";
  const second = "Skirmisher covers the withdrawal lane.";
  const tail = "Both burns are staged";
  const reply = `Hold that line. ${second} ${tail}`;
  let emit, finish, preambleStarted, preambleStopped;
  const starting = new Promise(resolve => { preambleStarted = resolve; });
  const stopping = new Promise(resolve => { preambleStopped = resolve; });
  const requests = [];
  t.after(() => finish?.());
  const { page, errors } = await fixture(t, { adjutant: {
    capability: async () => ({ available: true, ttsAvailable: true }), reset() {},
    async chat(ctx) {
      emit = ctx.onEvent;
      emit({ type: "delta", messageId: "preamble", text: "Checking the fleet disposition. " });
      await new Promise(resolve => { finish = resolve; ctx.signal.addEventListener("abort", resolve, { once: true }); });
      return { status: "ok", reply, spokenText: reply };
    },
    async synthesizeSpeech(input, { signal }) {
      requests.push(input);
      if (input.text.startsWith("Checking")) {
        await new Promise((_, reject) => {
          signal.addEventListener("abort", () => { preambleStopped(); reject(signal.reason); }, { once: true });
          preambleStarted();
        });
      }
      return Buffer.from("fixture audio");
    },
  } });
  await page.locator('#adjutantStatus[data-online=true]').waitFor();
  await page.evaluate(() => {
    const option = document.querySelector('#adjutantSettings [data-pref="autoSpeak"]');
    option.checked = true;
    option.dispatchEvent(new Event("change", { bubbles: true }));
    window.ttsFixture = { playing: [], browser: 0 };
    speechSynthesis.speak = () => { ttsFixture.browser++; };
    window.Audio = class {
      play() { ttsFixture.playing.push(this); this.onplaying(); return Promise.resolve(); }
      pause() {}
      removeAttribute() {}
    };
  });
  await chat(page, "Stage both burns.");
  await starting;
  emit({ type: "delta_reset", messageId: "answer" });
  await stopping;
  const playing = count => page.waitForFunction(n => ttsFixture.playing.length === n, count);
  const end = index => page.evaluate(i => ttsFixture.playing[i].onended(), index);
  emit({ type: "delta", messageId: "answer", text: `\n\n${first} \n\n` });
  await playing(1);
  assert.equal(await page.locator('#adjutantLog [data-streaming]').count(), 1);
  assert.equal(requests.at(-1).text, first, "short sentences start across blank lines without waiting for the next delta");
  emit({ type: "delta", messageId: "answer", text: `${second} ${tail}` });
  await end(0);
  await playing(2);
  assert.deepEqual(requests.map(({ text, chime }) => [text, chime]),
    [["Checking the fleet disposition.", true], [first, true], [second, false]]);
  finish();
  await page.getByRole("button", { name: "Replay Adjutant transmission" }).last().waitFor();
  await end(1);
  await playing(3);
  assert.deepEqual([requests.at(-1).text, requests.at(-1).chime], [tail, false]);
  await end(2);
  await page.getByRole("button", { name: "Replay Adjutant transmission" }).last().click();
  await playing(4);
  assert.deepEqual([requests.at(-1).text, requests.at(-1).chime], [reply, true]);
  assert.equal(requests.length, 5, "done only queued the unsent tail");
  assert.equal(await page.evaluate(() => ttsFixture.browser), 0);
  await end(3);
  const transcript = await rowMarkup(page);
  await page.reload();
  await page.locator('#adjutantStatus[data-online=true]').waitFor();
  assert.deepEqual(await rowMarkup(page), transcript, "streamed reply and its replay control survive reload");
  assert.equal(requests.length, 5, "restoring the transcript does not play audio");
  assert.deepEqual(errors, []);
});

test("enabling speech mid-sentence waits for the full Adjutant reply", timeout, async t => {
  const first = "Vanguard holds.", second = "Skirmisher covers.", reply = `${first} ${second}`;
  let emit, finish;
  const requests = [];
  t.after(() => finish?.());
  const { page, errors } = await fixture(t, { adjutant: {
    capability: async () => ({ available: true, ttsAvailable: true }), reset() {},
    async chat(ctx) {
      emit = ctx.onEvent;
      emit({ type: "delta", messageId: "answer", text: `${first} ` });
      await new Promise(resolve => { finish = resolve; ctx.signal.addEventListener("abort", resolve, { once: true }); });
      return { status: "ok", reply, spokenText: reply };
    },
    async synthesizeSpeech(input) { requests.push(input); return Buffer.from("audio"); },
  } });
  await page.locator('#adjutantStatus[data-online=true]').waitFor();
  await chat(page, "Report.");
  const live = page.locator("#adjutantLog [data-streaming]");
  await live.getByText(first).waitFor();
  await page.evaluate(() => {
    const option = document.querySelector('#adjutantSettings [data-pref="autoSpeak"]');
    option.checked = true;
    option.dispatchEvent(new Event("change", { bubbles: true }));
    window.Audio = class { play() { this.onended(); return Promise.resolve(); } };
  });
  emit({ type: "delta", messageId: "answer", text: `${second} ` });
  await live.getByText(reply).waitFor();
  finish();
  await page.getByRole("button", { name: "Replay Adjutant transmission" }).last().waitFor();
  await page.waitForFunction(() => performance.getEntriesByName(location.origin + "/api/adjutant/tts").length > 0);
  assert.deepEqual(requests.map(({ text, chime }) => [text, chime]), [[reply, true]]);
  assert.deepEqual(errors, []);
});
