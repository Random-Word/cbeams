"use strict";
const { launch } = require("./helpers/browser.cjs");
const test = require("node:test"), assert = require("node:assert/strict");
const fs = require("node:fs/promises"), path = require("node:path");
let chromium;
try { ({ chromium } = require(process.env.PLAYWRIGHT || "playwright")); }
catch (e) { if (e.code !== "MODULE_NOT_FOUND") throw e; }
test("timed combat effects paint between coarse frames, remain perspective-local and disappear on backward scrub",
  { skip: !chromium, timeout: 30000 }, async () => {
    const browser = await launch({ chromium }), page = await browser.newPage({ viewport: { width: 1920, height: 1080 } });
    const id = "00000000-0000-4000-8000-000000000098", errors = [];
    page.on("pageerror", error => errors.push(error.message));
    const ship = side => ({ id: side, side, x: side === "a" ? -100 : 100, y: 0, vx: 0, vy: 0,
      layer: 0, alive: true, inventory: [{ id: side + "-drive", type: "drive", hp: 10 }],
      flight: { mode: "coast" }, acceleration: 0, cargoCount: 0, cargoCapacity: 0,
      facings: [{ ids: [side + "-sensor"], type: "sensor", heading: .5, width: 6.2832, state: "on", mode: "fixed", channel: "passive" },
        { ids: [side + "-sensor"], type: "sensor", heading: .5, width: 6.2832, state: "on", mode: "fixed", channel: "active" },
        { ids: [side + "-shield"], type: "shield", heading: 1, width: .7, state: "off", mode: "fixed" },
        { ids: [side + "-dead"], type: "deceiver", heading: 0, width: 1, state: "destroyed", mode: "fixed" }] });
    let legacy = false;
    const samples = side => [0, 5].map(time => ({ time, turn: 1, mode: "tactical", phase: "planning",
      ships: side === "truth" ? [ship("a"), ship("b")] : [ship(side)], bodies: [], contacts: [],
      score: { a: 0, b: 0 }, relic: {}, events: [],
      ...(legacy && time === 5 ? { effects: { pulses: [{ originX: -100, originY: 0, x: 100, y: 80, layer: 0 }],
        blasts: [{ pos: [0, 80], radiusM: 30 }] } } : {}) }));
    const shot = { kind: "shot", time: 2, side: "a", x: -100, y: 0, targetX: 100, targetY: 80, duration: .5 };
    const shield = { kind: "shield", time: 3, visibleAt: 3.5, side: "b", x: 100, y: 0, duration: 1 };
    const blast = { kind: "blast", time: 4, truthOnly: true, x: 0, y: 80, radius: 30, duration: 1 };
    const index = { id, duration: 5, verified: true, completed: false, frames: 2,
      chunks: [{ start: 0, end: 5, count: 2 }], layers: [1], gateways: [], decisions: [0, 5],
      events: { a: [{ time: 2, type: "combat-fire", shipId: "a", side: "a" }],
        b: [{ time: 3, type: "combat-shield", shipId: "b", side: "b" }],
        truth: [{ time: 2, type: "combat-fire", shipId: "a", side: "a" }] }, effectsVersion: 1,
      effects: { a: [shot], b: [shield], truth: [shot, shield, blast] } };
    async function seek(time) {
      await page.locator("#scrub").evaluate((input, value) => {
        input.value = String(value); input.dispatchEvent(new Event("input", { bubbles: true }));
      }, time);
      await page.waitForFunction(value => window.replayState().time === value, time);
      await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    }
    const active = () => page.evaluate(() => window.replayState().effects.map(e => e.kind));
    try {
      await page.addInitScript(() => {
        const clear = CanvasRenderingContext2D.prototype.clearRect, stroke = CanvasRenderingContext2D.prototype.stroke,
          text = CanvasRenderingContext2D.prototype.fillText;
        CanvasRenderingContext2D.prototype.clearRect = function (...args) {
          window.__strokes = []; window.__labels = []; return clear.apply(this, args);
        };
        CanvasRenderingContext2D.prototype.stroke = function (...args) {
          (window.__strokes ||= []).push(this.strokeStyle); return stroke.apply(this, args);
        };
        CanvasRenderingContext2D.prototype.fillText = function (...args) {
          (window.__labels ||= []).push(args[0]); return text.apply(this, args);
        };
      });
      await page.route("http://replay-effects.test/**", async route => {
        const url = new URL(route.request().url()), chunk = url.pathname.match(/\/chunks\/(a|b|truth)\/0$/);
        if (url.pathname.startsWith("/api/replays")) return route.fulfill({ json: chunk ? samples(chunk[1]) : { status: "ready", index } });
        const name = path.basename(url.pathname);
        if (!["replays.html", "replays.css", "replays.js", "tactical-ui.js", "tactical-ui.css"].includes(name))
          return route.fulfill({ status: 404 });
        return route.fulfill({ contentType: name.endsWith(".js") ? "text/javascript" : name.endsWith(".css") ? "text/css" : "text/html",
          body: await fs.readFile(path.join(__dirname, "..", name), "utf8") });
      });
      await page.goto(`http://replay-effects.test/replays.html?id=${id}`);
      await page.waitForFunction(() => window.replayState?.().frame?.time === 0);
      assert.equal(await page.getAttribute("#facings", "aria-pressed"), "true");
      assert.ok(await page.evaluate(() => window.__strokes.includes("#00e5ff")));
      assert.ok(await page.evaluate(() => window.__strokes.includes("#ffbd38")), "A lowered shield is a dimmed close arc.");
      assert.ok(!await page.evaluate(() => window.__strokes.includes("#b482ff")), "Destroyed directional hardware never paints.");
      await page.focus("#map"); await page.keyboard.press("v");
      assert.equal(await page.getAttribute("#facings", "aria-pressed"), "false");
      assert.ok(!await page.evaluate(() => window.__strokes.includes("#00e5ff")), "Keyboard toggles the actual overlay, not just its button.");
      await page.click("#facings");
      assert.ok(await page.evaluate(() => window.__strokes.includes("#00e5ff")));
      await seek(1.9); assert.deepEqual(await active(), []);
      await page.click("#event"); await page.waitForFunction(() => window.replayState().time === 2);
      assert.deepEqual(await active(), ["shot"], "Skip-to-fire lands on the flash, not the next coarse full frame.");
      assert.equal(await page.evaluate(() => window.replayState().frame.time), 0, "No half-second snapshot is needed.");
      assert.ok(await page.evaluate(() => window.__strokes.includes("#f4cc90")), "The emitted aim ray is actually painted.");
      const dir = path.resolve(".test-work/replay-effects");
      await fs.mkdir(dir, { recursive: true }); await page.screenshot({ path: path.join(dir, "aim-ray.png") });
      await page.selectOption("#perspective", "b"); await page.waitForFunction(() => window.replayState().frame?.ships[0].side === "b");
      assert.deepEqual(await active(), []);
      await seek(3.4); assert.deepEqual(await active(), []);
      await seek(2.9); await page.click("#event"); await page.waitForFunction(() => window.replayState().time === 3.5);
      assert.deepEqual(await active(), ["shield"]);
      assert.ok(await page.evaluate(() => window.__strokes.includes("#65d9ff")), "The own-hull shield hit is actually painted.");
      await page.screenshot({ path: path.join(dir, "shield-hit.png") });
      await seek(2); assert.deepEqual(await active(), []);
      await page.selectOption("#perspective", "truth"); await page.waitForFunction(() => window.replayState().frame?.ships.length === 2);
      assert.match(await page.textContent("#status"), /TRUTH · post-match/);
      await seek(4); assert.deepEqual(await active(), ["shield", "blast"]);
      assert.ok(await page.evaluate(() => window.__labels.includes("TRUTH · POST-MATCH")));
      await page.screenshot({ path: path.join(dir, "truth-blast.png") });
      await seek(0); assert.deepEqual(await active(), []);
      legacy = true; delete index.effectsVersion; delete index.effects;
      index.sensorChannels = "legacy-unavailable";
      await page.reload(); await page.waitForFunction(() => window.replayState?.().frame?.time === 0);
      assert.match(await page.textContent("#status"), /LEGACY CAPTURE · sensor channels unavailable/);
      await page.selectOption("#perspective", "truth"); await page.waitForFunction(() => window.replayState().frame?.ships.length === 2);
      assert.match(await page.textContent("#status"), /LEGACY CAPTURE · sensor channels unavailable/);
      await seek(4.9);
      assert.ok(!await page.evaluate(() => window.__strokes.includes("#f4cc90")), "An archived embedded pulse never appears before its frame.");
      await seek(5);
      assert.ok(await page.evaluate(() => window.__strokes.includes("#f4cc90")), "Pinned adaptive frame-embedded truth pulses still paint.");
      assert.ok(await page.evaluate(() => window.__labels.includes("TRUTH · POST-MATCH")));
      await page.selectOption("#perspective", "a"); await page.waitForFunction(() => window.replayState().frame?.ships[0].side === "a");
      assert.ok(!await page.evaluate(() => window.__strokes.includes("#f4cc90")), "Embedded physical effects remain truth-only.");
      assert.ok(!await page.evaluate(() => window.__labels.includes("TRUTH · POST-MATCH")));
      assert.deepEqual(errors, []);
    } finally { await browser.close(); }
  });
test("1920 public replay keeps three-frame evidence, perspectives and terminal ranking chronological",
  { skip: !chromium, timeout: 30000 }, async () => {
    const browser = await launch({ chromium }), page = await browser.newPage({ viewport: { width: 1920, height: 1080 } });
    const errors = [], captures = [], unpaintedCaptures = [], id = "00000000-0000-4000-8000-000000000099";
    page.on("pageerror", error => errors.push(error.message));
    const bodies = [{ id: "planet2", name: "Vesper", x: -9000, y: -5000, radius: 300 },
      { id: "planet3", name: "Morrow", x: 9000, y: -5000, radius: 300 },
      { id: "planet4", name: "Rime", x: 0, y: 7000, radius: 300 },
      { id: "index-only", name: "INDEX ONLY", x: 0, y: 0, radius: 100 }];
    const sites = bodies.slice(0, 3).map(body => ({ bodyId: body.id, initialEpoch: 0, knowledge: "public-starting-site" }));
    const ship = side => ({ id: side + "-1", name: side + " fixture", side, x: side === "a" ? -4000 : 4000,
      y: 0, vx: 0, vy: 0, layer: 0, alive: true, inventory: [{ id: side + "-drive", type: "drive", hp: 10 }],
      cargoCount: 0, cargoCapacity: 0, flight: { mode: "coast" }, acceleration: 0 });
    const samples = [0, 600, 30000].map((time, turn) => Object.fromEntries(["a", "b", "truth"].map(side => [side, {
      time, turn, mode: "strategic", phase: time === 30000 ? "complete" : "planning", boundary: true, bodies,
      publicRelicSites: sites, clock: { simulatedTimeLimit: 30000, remaining: 30000 - time },
      score: { a: 0, b: 0 }, ships: side === "truth" ? [ship("a"), ship("b")] : [ship(side)],
      contacts: side === "b" && time === 600 ? [
        { id: "C3", x: 0, y: -2500, positionSigma: 140, epoch: 599, channel: "passive-cross-fix" },
        { id: "C1", x: 0, y: -2500, positionSigma: .3, epoch: 600 },
        { id: "C2", kind: "bearing", bearing: 0, ownerId: "b-1", deliveredAt: 598 },
      ] : [], events: time === 30000 ? [{ time, type: "simulated-time-limit" }] : [],
      relic: { mobile: { tracks: side === "b" && time >= 600 ? [{ id: "b-delivered-only",
        fix: { x: 2000, y: 2000, epoch: 600, positionSigma: 100, layer: 0 } }] : [] } },
      outcome: time === 30000 ? { time, winner: "a", reason: "simulated-time-limit", materialScore: { a: 12, b: 4 } } : null,
    }])));
    const events = [{ time: 30000, type: "simulated-time-limit" }];
    const index = { id, duration: 30000, completed: true, verified: true, sourceHash: "0".repeat(64), stateHash: "1".repeat(64),
      chunks: [{ start: 0, end: 30000, count: 3 }], frames: 3, layers: [1, .25, .0625], gateways: [],
      decisionTimes: [0, 600], events: { a: events, b: events, truth: events }, generationMs: 1, compressedBytes: 100,
      sampling: "Explicit render-contract fixture, not a played match", winner: "b",
      outcome: { reason: "simulated-time-limit", materialScore: { a: 99, b: 99 } },
      publicRelicSites: [...sites, { bodyId: "index-only", initialEpoch: 0, knowledge: "public-starting-site" }] };
    const evidence = path.resolve(process.env.PUBLIC_UI_EVIDENCE_ROOT || ".test-work/public-relic-ui");
    const labels = () => page.evaluate(() => window.__replayLabels);
    async function capture(name, task) {
      await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
      const geometry = await page.evaluate(() => {
        const rect = id => { const r = document.getElementById(id).getBoundingClientRect();
          return { x: r.x, y: r.y, width: r.width, height: r.height }; };
        const transport = document.querySelector("#transport");
        const replay = window.replayState();
        return { status: rect("status"), transport: rect("transport"), camera: replay.camera,
          selected: replay.selected, frameTime: replay.frame.time, canvasLabels: window.__replayLabels,
          siteMarkers: replay.frame.publicRelicSites.map(site => {
            const body = replay.frame.bodies.find(body => body.id === site.bodyId);
            const rect = document.querySelector("#map").getBoundingClientRect(), x = body.x - replay.camera.x, y = body.y - replay.camera.y;
            const cos = Math.cos(replay.rotation), sin = Math.sin(replay.rotation);
            return { id: body.id, x: rect.left + rect.width / 2 + (x * cos - y * sin) * replay.camera.scale,
              y: rect.top + rect.height / 2 - (x * sin + y * cos) * replay.camera.scale };
          }),
          documentOverflow: document.documentElement.scrollWidth > innerWidth,
          transportOverflow: transport.scrollWidth > transport.clientWidth };
      });
      assert.equal(geometry.documentOverflow, false); assert.equal(geometry.transportOverflow, false);
      assert.ok(Number.isFinite(geometry.camera.scale) && geometry.camera.scale > 0);
      assert.ok(geometry.canvasLabels.length > 3, "The actual map must be painted, not merely a plausible HUD.");
      const file = path.join(evidence, "screenshots", name + ".png");
      await fs.mkdir(path.dirname(file), { recursive: true });
      let pixels, image;
      for (let attempt = 1; attempt <= 3; attempt++) {
        image = await page.screenshot();
        pixels = await page.evaluate(async ({ encoded, markers }) => {
          const image = new Image(); image.src = "data:image/png;base64," + encoded; await image.decode();
          const canvas = document.createElement("canvas"); canvas.width = image.width; canvas.height = image.height;
          const context = canvas.getContext("2d"); context.drawImage(image, 0, 0);
          return markers.map(marker => {
            const data = context.getImageData(Math.round(marker.x) - 10, Math.round(marker.y) - 10, 21, 21).data;
            let purplePixels = 0;
            for (let i = 0; i < data.length; i += 4)
              if (data[i] > 90 && data[i + 2] > 130 && data[i] > data[i + 1] + 10 && data[i + 2] > data[i + 1] + 15)
                purplePixels++;
            return { id: marker.id, purplePixels };
          });
        }, { encoded: image.toString("base64"), markers: geometry.siteMarkers });
        if (pixels.every(marker => marker.purplePixels >= 4)) break;
        const rejected = file.replace(/\.png$/, `-unpainted-${attempt}.png`);
        await fs.writeFile(rejected, image); unpaintedCaptures.push({ file: rejected, pixels });
        await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
      }
      assert.ok(pixels.every(marker => marker.purplePixels >= 4), "The captured PNG must actually show every public-site diamond.");
      geometry.capturedMarkerPixels = pixels;
      await fs.writeFile(file, image);
      captures.push({ name, task, file, geometry });
    }
    try {
      await page.addInitScript(() => {
        const clear = CanvasRenderingContext2D.prototype.clearRect, text = CanvasRenderingContext2D.prototype.fillText;
        CanvasRenderingContext2D.prototype.clearRect = function (...args) {
          window.__replayLabels = []; window.__contactLabels = []; return clear.apply(this, args);
        };
        CanvasRenderingContext2D.prototype.fillText = function (...args) {
          const [textValue, x, y] = args;
          (window.__replayLabels ||= []).push(String(textValue));
          if (/\bC[123]\b/.test(textValue)) window.__contactLabels.push({ text: textValue, x, y, w: this.measureText(textValue).width });
          return text.apply(this, args);
        };
      });
      await page.route("http://public-replay.test/**", async route => {
        const url = new URL(route.request().url()), chunk = url.pathname.match(/\/chunks\/(a|b|truth)\/0$/);
        if (url.pathname.startsWith("/api/replays")) return route.fulfill({ json: chunk ? samples.map(frame => frame[chunk[1]]) :
          url.pathname === "/api/replays" ? { matches: [{ id, status: "complete", createdAt: "2026-10-29T00:00:00Z",
            winner: "b", score: { a: 9, b: 9 }, sourceHash: index.sourceHash, seed: 1, turn: 2, duration: 30000 }] } : { status: "ready", index } });
        const name = path.basename(url.pathname);
        if (!["replays.html", "replays.css", "replays.js", "tactical-ui.js", "tactical-ui.css"].includes(name))
          return route.fulfill({ status: 404 });
        return route.fulfill({ contentType: name.endsWith(".js") ? "text/javascript" : name.endsWith(".css") ? "text/css" : "text/html",
          body: await fs.readFile(path.join(__dirname, "..", name), "utf8") });
      });
      await page.goto(`http://public-replay.test/replays.html?id=${id}`);
      await page.waitForFunction(() => window.replayState?.().frame?.time === 0);
      assert.equal((await labels()).filter(text => /PUBLIC START t0/.test(text)).length, 3);
      assert.equal((await labels()).some(text => /INDEX ONLY.*PUBLIC/.test(text)), false, "Index facts cannot substitute for current-frame facts.");
      assert.doesNotMatch(await page.textContent("#status"), /won|TIME LIMIT|material|99/);
      assert.equal((await labels()).some(text => /cargo evidence/.test(text)), false);
      await capture("replay-public-initial", "Inspect only current-frame static public sites; future winner/material and received cargo remain undisclosed.");
      await page.selectOption("#speed", "1"); await page.click("#play"); await page.waitForTimeout(150); await page.click("#play");
      assert.ok(await page.evaluate(() => window.replayState().time > 0));
      assert.equal(await page.evaluate(() => window.replayState().frame.time), 0);
      await page.selectOption("#perspective", "b"); await page.waitForFunction(() => window.replayState().frame?.ships[0].side === "b");
      assert.equal((await labels()).some(text => /cargo evidence/.test(text)), false);
      await page.selectOption("#perspective", "truth"); await page.waitForFunction(() => window.replayState().frame?.ships.length === 2);
      assert.match(await page.textContent("#status"), /TRUTH · post-match/);
      assert.match(await page.locator("#perspective").getAttribute("title"), /privileged/i);
      assert.doesNotMatch(await page.textContent("#status"), /won|material|TIME LIMIT/);
      await page.selectOption("#perspective", "a"); await page.waitForFunction(() => window.replayState().frame?.ships[0].side === "a");
      await page.focus("#map"); await page.keyboard.press("]");
      await page.waitForFunction(() => window.replayState().frame.time === 600);
      assert.doesNotMatch(await page.textContent("#status"), /won|material|TIME LIMIT/);
      await page.selectOption("#perspective", "b"); await page.waitForFunction(() => window.replayState().frame?.ships[0].side === "b");
      assert.equal((await labels()).some(text => /cargo evidence.*600/.test(text)), true);
      const target = await page.evaluate(() => {
        const s = window.replayState(), body = s.frame.bodies[0], rect = document.querySelector("#map").getBoundingClientRect();
        const x = body.x - s.camera.x, y = body.y - s.camera.y, cos = Math.cos(s.rotation), sin = Math.sin(s.rotation);
        return { x: rect.left + rect.width / 2 + (x * cos - y * sin) * s.camera.scale,
          y: rect.top + rect.height / 2 - (x * sin + y * cos) * s.camera.scale };
      });
      await page.mouse.click(target.x, target.y); assert.match(await page.textContent("#selection"), /PUBLIC START t0.*current occupancy unknown/);
      assert.equal(await page.locator("#selection").isVisible(), true);
      await page.focus("#map"); await page.keyboard.press("f");
      await capture("replay-public-middle", "At600 seconds Side B sees only its now-delivered cargo evidence and static public body details, not the terminal ranking.");
      const contacts = await page.evaluate(() => window.__contactLabels);
      assert.equal(contacts.length, 3);
      assert.ok(contacts.some(l => l.text.includes("Cross-fix · ±140 km")));
      assert.ok(contacts.some(l => l.text.includes("C1 · ±0.3 km")));
      assert.ok(contacts.some(l => l.text.includes("0° · No range")));
      for (const a of contacts) for (const b of contacts) if (a !== b)
        assert.ok(Math.abs(a.y - b.y) >= 16 || a.x + a.w <= b.x || b.x + b.w <= a.x);
      await page.selectOption("#eventKind", "relic-extracted|score"); await page.locator("#event").focus(); await page.keyboard.press("Enter");
      await page.waitForFunction(() => window.replayState().frame.time === 30000);
      assert.equal(await page.textContent("#outcomeResult"), "Side A won");
      assert.match(await page.textContent("#outcomeRows"), /Time limit reached.*Materiel destroyed.*A 12 · B 4/s);
      assert.doesNotMatch(await page.textContent("#outcomeRows"), /99:99/);
      await capture("replay-public-terminal", "An explicit score-event skip reaches the actual terminal frame; only then reveal the non-warhead material ranking.");
      await page.locator("#scrub").focus(); await page.keyboard.press("Home");
      await page.waitForFunction(() => window.replayState().frame.time === 0);
      assert.doesNotMatch(await page.textContent("#status"), /won|TIME LIMIT|material/);
      assert.equal((await labels()).some(text => /cargo evidence/.test(text)), false, "Seeking back removes later received evidence.");
      await page.click("#archive"); await page.waitForSelector("#matches button");
      assert.doesNotMatch(await page.textContent("#matches"), /winner B|A 9 : 9 B|material/);
      await page.keyboard.press("Escape"); assert.deepEqual(errors, []);
      await fs.writeFile(path.join(evidence, "replay-dependent-evidence.json"), JSON.stringify({
        kind: "three-frame render-contract fixture, not a played or physics-verified match", times: [0, 600, 30000],
        perspectives: ["a", "b", "truth"], interactions: ["play/pause", "perspective select", "keyboard next decision",
          "canvas public-body selection", "keyboard fit", "explicit terminal score-event skip", "keyboard range Home", "archive disclosure"],
        indexSpoilerBaitsNotRendered: { winner: index.winner, materialScore: index.outcome.materialScore }, errors, captures, unpaintedCaptures,
      }, null, 2) + "\n");
    } finally { await browser.close(); }
  });
test("replay map plays, seeks exact cargo/topology epochs, switches perspective and supports keyboard navigation", { skip: !chromium }, async () => {
  const browser = await launch({ chromium });
  const page = await browser.newPage({ viewport: { width: 1920, height: 1080 } });
  const errors = [], dialogs = [];
  page.on("pageerror", e => errors.push(e.message));
  page.on("dialog", dialog => { dialogs.push(dialog.message()); dialog.dismiss(); });
  const id = "00000000-0000-4000-8000-000000000001";
  const diagnostics = [
    { id: "00000000-0000-4000-8000-000000000002", error: "Replay archive contains invalid JSON." },
    { id: "00000000-0000-4000-8000-000000000003", error: "Unable to read replay cache index." },
  ];
  const m = (id, cargo = false) => ({ id, type: "capture", hp: 10, alive: true, cargo });
  const ship = { id: "a-1", side: "a", x: -5000, y: 0, vx: 10, vy: 0, layer: 2, alive: true,
    inventory: [m("m1"), m("m2")], cargoCount: 0, cargoCapacity: 2, flight: { mode: "burn", heading: 0, power: .5 }, acceleration: .01 };
  const samples = Array.from({ length: 8 }, (_, n) => {
    const time = n * 10, carrier = { ...ship, x: ship.x + time * 10, layer: time >= 50 ? 0 : 2,
      inventory: time >= 10 ? [m("m1", time >= 20 && time < 30)] : ship.inventory,
      cargoCount: time >= 20 && time < 30 ? 1 : 0, cargoCapacity: time >= 10 ? 1 : 2 };
    const child = { ...ship, id: "a-child", x: 1000 + time * 10, inventory: time >= 40 ? [] : [m("m2")],
      alive: time < 40, cargoCapacity: time >= 40 ? 0 : 1 };
    const common = { time, turn: n, mode: "strategic", phase: time === 70 ? "complete" : "planning", boundary: time > 0,
      bodies: [{ id: "star", name: "Star", x: 0, y: 0, radius: 100 },
        { id: "planet-1", name: "Planet", x: 3000, y: 1200, radius: 50 },
        { id: "planet-1-moon-1", name: "Moon", x: 3400, y: 1500, radius: 10 }],
      score: { a: time >= 30 ? 1 : 0, b: time >= 70 ? 1 : 0 }, contacts: [], events: [] };
    return { a: { ...common, ships: time >= 10 ? [carrier, child] : [carrier], relic: { ownCargo: [], anchored: { fixes: [] }, mobile: { tracks: [] } } },
      b: { ...common, ships: [{ ...carrier, id: "b-1", side: "b", x: 4000 }], relic: {} },
      truth: { ...common, ships: [carrier, { ...carrier, id: "b-1", side: "b", x: 4000 }, ...(time >= 10 ? [child] : [])],
        relics: [{ kind: "body", x: 0, y: 0, layer: 0 }] } };
  });
  const events = [{ time: 10, type: "modules-separated", side: "a" }, { time: 20, type: "relic-captured", side: "a" },
    { time: 30, type: "relic-extracted", side: "a" }, { time: 40, type: "groups-merged", side: "a" },
    { time: 50, type: "translation", side: "a" }, { time: 70, type: "relic-extracted", side: "b" }];
  const index = { id, duration: 70, verified: true, completed: true, sourceHash: "a".repeat(64), stateHash: "b".repeat(64),
    chunks: [{ start: 0, end: 70, count: samples.length }], frames: samples.length, layers: [1, .01, .0001],
    gateways: [{ id: "up", layer: 0, toLayer: 1, x: 2000, y: -1200 },
      { id: "down", layer: 2, toLayer: 1, x: 2000, y: -1200 }],
    events: { a: events, b: events.filter(e => e.side === "b" || e.type === "relic-extracted"), truth: events },
    decisions: [0, 10, 20, 30, 40, 50, 60], finalScore: { a: 1, b: 1 }, winner: "draw",
    sampling: "Synthetic browser fixture", generationMs: 1, compressedBytes: 100 };
  const shot = async name => {
    if (!process.env.REPLAY_UI_SHOTS) return;
    await fs.mkdir(process.env.REPLAY_UI_SHOTS, { recursive: true });
    await page.screenshot({ path: path.join(process.env.REPLAY_UI_SHOTS, `${name}.png`) });
  };
  let chunkGate = null;
  try {
    const routeHandler = async route => {
      if (await require("./ux/font-route.cjs")(route)) return;
      const url = new URL(route.request().url());
      if (url.pathname.startsWith("/api/replays")) {
        assert.equal(route.request().headers()["x-cbeams-token"], undefined);
        const chunk = url.pathname.match(/\/chunks\/(a|b|truth)\/0$/);
        if (chunkGate && chunk) await chunkGate;
        return route.fulfill({ contentType: "application/json", body: JSON.stringify(chunk ? samples.map(f => f[chunk[1]]) :
          url.pathname === "/api/replays" ? { matches: [{ id: index.id, createdAt: "2026-10-01T00:00:00Z", status: index.completed ? "complete" : "unfinished",
            sourceHash: index.sourceHash, seed: 1, turn: 7, duration: 70, score: { a: 1, b: 1 } }], diagnostics } :
          { status: "ready", index }) });
      }
      const name = path.basename(url.pathname);
      if (!["replays.html", "replays.css", "replays.js", "tactical-ui.js", "tactical-ui.css"].includes(name))
        return route.fulfill({ status: 404 });
      const text = await fs.readFile(path.join(__dirname, "..", name), "utf8");
      return route.fulfill({ contentType: name.endsWith(".js") ? "text/javascript" : name.endsWith(".css") ? "text/css" : "text/html", body: text });
    };
    await page.route("http://replay.test/**", routeHandler);
    await page.goto(`http://replay.test/replays.html?id=${id}`);
    await page.waitForFunction(() => window.replayState?.().index && window.replayState().frame);
    await page.evaluate(() => document.fonts.ready);
    assert.equal(await page.textContent("#outcomeResult"), "");
    assert.equal(await page.textContent("#outcomeRows"), "");
    assert.equal(await page.locator("#outcomeDetails").isVisible(), false);
    assert.equal(await page.locator("#outcomeToggle").getAttribute("aria-expanded"), "false");
    assert.doesNotMatch(await page.textContent("#status"), /complete|draw|won/i);
    assert.doesNotMatch(await page.title(), /draw|winner|won/i);
    assert.equal(await page.locator("#forensicPanel").isVisible(), false);
    assert.equal(await page.locator("#source").isVisible(), false);
    assert.equal(await page.locator("#eventTicks button").count(), 0);
    assert.equal(await page.locator("#perspective").evaluate(e => e.classList.contains("instrument-native-select")), true);
    await shot("debrief-default");
    await page.click("#archive");
    await page.waitForSelector("#matches button");
    assert.doesNotMatch(await page.textContent("#matches button"), /A 1|B 1|draw|winner|won/i);
    await page.click("#closeArchive");
    await page.focus("#map"); await page.keyboard.press("End");
    await page.waitForFunction(() => window.replayState().frame?.time === 70);
    assert.equal(await page.textContent("#outcomeResult"), "Draw");
    assert.equal(await page.locator("#outcomeDetails").isVisible(), true);
    assert.equal(await page.evaluate(() => localStorage.getItem("cbeams.replay.resultCollapsed")), null, "Reaching the end does not persist an expand preference");
    await shot("terminal-result");
    await page.focus("#map"); await page.keyboard.press("Home");
    await page.waitForFunction(() => window.replayState().frame?.time === 0);
    assert.equal(await page.textContent("#outcomeResult"), "", "An automatically revealed result is hidden after seeking backwards");
    await page.selectOption("#perspective", "truth");
    await page.waitForFunction(() => window.replayState().perspective === "truth" && window.replayState().frame);
    assert.match(await page.textContent("#status"), /TRUTH · post-match/);
    assert.doesNotMatch(await page.textContent("#status"), /complete|draw|won/i);
    assert.equal(await page.textContent("#outcomeResult"), "", "Truth does not silently reveal the final result");
    await page.selectOption("#perspective", "a");
    await page.waitForFunction(() => window.replayState().perspective === "a" && window.replayState().frame);
    await page.locator("#scrub").evaluate(el => { el.value = 30; el.dispatchEvent(new Event("input")); });
    await page.waitForFunction(() => window.replayState().frame?.time === 30);
    await page.getByRole("button", { name: "Skip to final result" }).click();
    await page.waitForFunction(() => window.replayState().frame?.time === 70);
    assert.equal(await page.textContent("#outcomeResult"), "Draw");
    assert.equal(await page.textContent("#score"), "At 70.0 s · A 1 : 1 B");
    await shot("result-expanded");
    await page.getByRole("button", { name: "Back to 30.0 s" }).click();
    await page.waitForFunction(() => window.replayState().frame?.time === 30);
    assert.equal(await page.textContent("#outcomeRows"), "");
    assert.equal(await page.textContent("#score"), "At 30.0 s · A 1 : 0 B");
    await page.evaluate(() => localStorage.setItem("cbeams.replay.resultCollapsed", "false"));
    await page.reload(); await page.waitForFunction(() => window.replayState?.().frame);
    assert.equal(await page.textContent("#outcomeResult"), "", "Old expansion preferences must never reveal results");
    await page.click("#outcomeToggle");
    await page.waitForFunction(() => window.replayState().frame?.time === 70);
    await page.click("#outcomeToggle");
    assert.equal(await page.locator("#outcomeDetails").isVisible(), false);
    await shot("card-collapsed");
    await page.reload();
    await page.waitForFunction(() => window.replayState?.().frame);
    assert.equal(await page.locator("#outcomeToggle").getAttribute("aria-expanded"), "false");
    await page.focus("#outcomeToggle"); await page.keyboard.press("Space");
    assert.equal(await page.locator("#outcomeDetails").isVisible(), true);
    assert.equal(await page.evaluate(() => window.replayState().playing), false, "Space activates focused controls, not playback");
    await page.reload(); await page.waitForFunction(() => window.replayState?.().frame);
    await page.emulateMedia({ reducedMotion: "reduce" });
    await page.waitForFunction(() => window.replayState().reducedMotion);
    await page.locator("#scrub").evaluate(el => { el.value = 5; el.dispatchEvent(new Event("input")); });
    await page.waitForFunction(() => window.replayState().time === 5 && window.replayState().frame?.time === 0);
    assert.equal(await page.evaluate(() => window.replayState().frame.approximate), false);
    assert.equal(await page.locator("#outcome").evaluate(e => getComputedStyle(e).transitionDuration), "0s");
    await page.selectOption("#speed", "1"); await page.click("#play"); await page.waitForTimeout(150); await page.click("#play");
    assert.ok(await page.evaluate(() => window.replayState().time > 5), "Reduced motion must not stop playback");
    await page.emulateMedia({ reducedMotion: "no-preference" });
    await page.locator("#scrub").evaluate(el => { el.value = 0; el.dispatchEvent(new Event("input")); });
    await page.waitForFunction(() => window.replayState().time === 0 && window.replayState().frame);
    assert.equal(await page.inputValue("#layer"), "2");
    const glyphs = await page.evaluate(() => {
      const ui = window.TacticalUI, draw = ui.mapGlyph;
      window.__replayGlyphs = [];
      ui.mapGlyph = (...args) => {
        window.__replayGlyphs.push(ui.mapGlyphKind(args[1])); return draw(...args);
      };
      document.querySelector("#layer").value = "0";
      document.querySelector("#layer").dispatchEvent(new Event("change"));
      return window.__replayGlyphs;
    });
    assert.deepEqual(new Set(glyphs), new Set(["gateway-up", "star", "planet", "moon"]));
    assert.ok(glyphs.indexOf("gateway-up") > glyphs.indexOf("planet"), "opaque bodies must not cover gateways");
    await page.selectOption("#layer", "2");
    assert.ok(await page.evaluate(() => window.__replayGlyphs.includes("gateway-down")));
    if (process.env.GAME_UI_SHOTS) {
      await fs.mkdir(process.env.GAME_UI_SHOTS, { recursive: true });
      await page.selectOption("#layer", "0"); await page.click("#fit");
      await page.screenshot({ path: path.join(process.env.GAME_UI_SHOTS, "08-replay-glyphs.png") });
      await page.selectOption("#layer", "2");
    }
    await page.selectOption("#speed", "1");
    await page.click("#play"); await page.waitForTimeout(150); await page.click("#play");
    assert.equal(await page.evaluate(() => window.replayState().playing), false);
    assert.ok(await page.evaluate(() => window.replayState().time > 0));
    await page.selectOption("#eventKind", "separat|merg"); await page.click("#event");
    await page.waitForFunction(() => window.replayState().frame?.time === 10);
    assert.equal(await page.evaluate(() => window.replayState().frame.ships[0].inventory.length), 1);
    await page.selectOption("#eventKind", "captur|acquir|pickup|extraction-state"); await page.click("#event");
    await page.waitForFunction(() => window.replayState().frame?.time === 20);
    const clickShip = async () => {
      const p = await page.evaluate(() => {
        const s = window.replayState(), ship = s.frame.ships[0];
        const x = ship.x - s.camera.x, y = ship.y - s.camera.y, a = s.rotation || 0;
        return { x: innerWidth / 2 + (x * Math.cos(a) - y * Math.sin(a)) * s.camera.scale,
          y: innerHeight / 2 - (x * Math.sin(a) + y * Math.cos(a)) * s.camera.scale };
      });
      await page.mouse.click(p.x, p.y);
    };
    await clickShip();
    assert.match(await page.textContent("#selection"), /Cargo 1 \/ 1/);
    assert.match(await page.locator('[aria-label="Recorded module inventory"] .module-pip').first().getAttribute("data-tip"),
      /operational.*HP/);
    assert.equal(await page.locator(".module-pip.cargo").count(), 1);
    await page.click(".module-pip.cargo");
    assert.equal(await page.evaluate(() => window.replayState().followCargo), "m1");
    await page.selectOption("#eventKind", "relic-extracted|score"); await page.click("#event");
    await page.waitForFunction(() => window.replayState().frame?.time === 30);
    assert.equal(await page.textContent("#score"), "At 30.0 s · A 1 : 0 B");
    assert.equal(await page.locator("#eventTicks button").count(), 3);
    assert.ok((await page.textContent("#eventLabel")).includes("Relic extracted"));
    assert.ok(!(await page.textContent("#eventLabel")).includes("relic-extracted"));
    await page.locator("#eventTicks button").last().hover();
    assert.match(await page.textContent("#instrument-tip"), /Relic extracted/);
    const tickTip = await page.locator("#instrument-tip").boundingBox(), transport = await page.locator("#transport").boundingBox();
    assert.ok(tickTip.y + tickTip.height <= transport.y - 8, "Tick tooltip stays above every transport control");
    await shot("mid-playback-past-ticks-tooltip");
    await page.focus("#map"); await page.keyboard.press(",");
    await page.waitForFunction(() => window.replayState().frame?.time === 20);
    assert.equal(await page.locator("#eventTicks button").count(), 2);
    await page.keyboard.press(".");
    await page.waitForFunction(() => window.replayState().frame?.time === 30);
    await page.keyboard.press(".");
    assert.equal(await page.evaluate(() => window.replayState().time), 30, "Next reached event must not skip to unseen future");
    await page.locator("#eventTicks button").last().focus();
    const focusTip = await page.locator("#instrument-tip").boundingBox();
    assert.ok(focusTip.y + focusTip.height <= transport.y - 8, "Keyboard tick tooltip also stays above every transport control");
    await page.keyboard.press("ArrowLeft"); await page.keyboard.press("Enter");
    await page.waitForFunction(() => window.replayState().frame?.time === 20);
    assert.equal(await page.locator("#eventTicks button").count(), 2, "Backwards event seek hides later ticks again");
    await page.focus("#map"); await page.keyboard.press("d");
    assert.equal(await page.locator("#forensic").getAttribute("aria-pressed"), "true");
    await page.locator("#forensicPanel details").first().locator("summary").click();
    await page.locator("#forensicPanel details").last().locator("summary").click();
    assert.ok((await page.textContent("#rawEvents")).includes("relic-captured"));
    assert.ok(!(await page.textContent("#rawEvents")).includes("relic-extracted"), "Forensic records must also be chronological");
    await shot("forensic-on");
    await page.reload(); await page.waitForFunction(() => window.replayState?.().frame);
    assert.equal(await page.evaluate(() => window.replayState().forensic), true);
    await page.focus("#map"); await page.keyboard.press("d");
    assert.equal(await page.locator("#forensicPanel").isVisible(), false);
    await page.locator("#scrub").evaluate(el => { el.value = 30; el.dispatchEvent(new Event("input")); });
    await page.waitForFunction(() => window.replayState().frame?.time === 30);
    assert.equal(await page.evaluate(() => window.replayState().following), false);
    await page.selectOption("#eventKind", "separat|merg"); await page.click("#event");
    await page.waitForFunction(() => window.replayState().frame?.time === 40);
    assert.equal(await page.evaluate(() => window.replayState().frame.ships.find(s => s.id === "a-child").inventory.length), 0);
    let releaseChunk;
    chunkGate = new Promise(resolve => { releaseChunk = resolve; });
    await page.selectOption("#perspective", "truth");
    assert.equal(await page.evaluate(() => window.replayState().frame), null, "Old private evidence is cleared while a new perspective loads");
    assert.equal(await page.textContent("#score"), "A — : — B");
    releaseChunk(); chunkGate = null;
    await page.waitForFunction(() => window.replayState().perspective === "truth" && window.replayState().frame?.ships.some(s => s.side === "b"));
    assert.match(await page.textContent("#status"), /TRUTH · post-match/);
    assert.equal(await page.locator("body").getAttribute("data-perspective"), "truth");
    assert.equal(await page.locator(".perspective-control").evaluate(e => getComputedStyle(e).outlineStyle), "solid");
    await shot("truth-perspective");
    await page.selectOption("#perspective", "a");
    await page.waitForFunction(() => window.replayState().perspective === "a" && window.replayState().frame?.ships.every(s => s.side === "a"));
    await page.focus("#map"); await page.keyboard.press("]");
    await page.waitForFunction(() => window.replayState().frame?.time === 50);
    await page.selectOption("#layer", "0"); await clickShip();
    await page.focus("#speed"); const timeBefore = await page.evaluate(() => window.replayState().time);
    await page.keyboard.press("]"); assert.equal(await page.evaluate(() => window.replayState().time), timeBefore);
    await page.click("#archive"); assert.equal(await page.locator("#archiveDialog").evaluate(e => e.open), true);
    await page.waitForSelector("#matches [role=alert]");
    assert.match(await page.textContent("#archiveStatus"), /2 archive errors below/);
    assert.equal(await page.locator("#matches button").count(), 1);
    for (const diagnostic of diagnostics) {
      assert.ok((await page.textContent("#matches [role=alert]")).includes(diagnostic.id));
      assert.ok((await page.textContent("#matches [role=alert]")).includes(diagnostic.error));
    }
    await page.keyboard.press("Space"); assert.equal(await page.evaluate(() => window.replayState().playing), false);
    await page.keyboard.press("Escape");
    await page.emulateMedia({ reducedMotion: "reduce" });
    await page.click("#archive"); await page.waitForSelector("#matches [role=alert]");
    assert.match(await page.textContent("#matches [role=alert]"), /Archive errors/);
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false);
    await page.click("#closeArchive");
    assert.equal(await page.locator("#archiveDialog").evaluate(e => e.open), false);
    await page.click("#outcomeToggle");
    await page.waitForFunction(() => window.replayState().frame?.time === 70);
    assert.equal(await page.textContent("#outcomeResult"), "Draw");
    index.id = "00000000-0000-4000-8000-000000000004";
    index.completed = false;
    index.capture = { complete: false, gaps: [{ from: 30, to: 40 }] };
    await page.click("#archive");
    await page.getByRole("button", { name: /UNFINISHED/ }).click();
    await page.waitForFunction(() => window.replayState()?.frame && window.replayState().index.completed === false);
    assert.equal(await page.evaluate(() => window.replayState().matchId), index.id);
    assert.match(await page.textContent("#status"), /UNFINISHED POSTMORTEM/);
    assert.match(await page.textContent("#status"), /Side A · delivered evidence · Replay gap/);
    assert.equal(await page.textContent("#outcomeResult"), "");
    assert.equal(await page.textContent("#outcomeRows"), "");
    await page.locator("#scrub").evaluate(el => { el.value = 35; el.dispatchEvent(new Event("input")); });
    await page.waitForFunction(() => document.getElementById("epoch").textContent.includes("Replay gap"));
    assert.equal(await page.evaluate(() => window.replayState().frame), null);
    assert.equal(await page.textContent("#score"), "A — : — B");
    await page.focus("#map"); await page.keyboard.press("End");
    await page.waitForFunction(() => window.replayState().frame?.time === 70);
    assert.equal(await page.textContent("#outcomeResult"), "Unfinished");
    assert.ok(!(await page.textContent("#outcome")).includes("Completed"));
    await shot("unfinished-archive");
    index.completed = true;
    index.capture.gaps = [{ from: 60, to: 70 }];
    samples.pop();
    await page.reload(); await page.waitForFunction(() => window.replayState?.().frame);
    await page.click("#outcomeToggle");
    await page.waitForFunction(() => document.getElementById("epoch").textContent.includes("Replay gap"));
    assert.equal(await page.textContent("#outcomeResult"), "", "A completed index cannot stand in for a missing terminal frame");
    assert.equal(await page.textContent("#score"), "A — : — B");
    await shot("missing-terminal-frame");
    await page.getByRole("button", { name: "Back to 0.0 s" }).click();
    await page.waitForFunction(() => window.replayState().frame?.time === 0);
    index.completed = false;
    delete index.capture;
    const duration = 10136.96715325553, previousTime = duration - 30;
    samples.splice(0, samples.length, ...[0, previousTime, duration].map((time, n) => {
      const common = { ...samples[0].a, time, turn: n === 2 ? 28 : 27, phase: "planning", boundary: true };
      return { a: common, b: { ...common, ships: [] }, truth: common };
    }));
    index.duration = duration;
    index.chunks = [{ start: 0, end: duration, count: samples.length }];
    index.frames = samples.length;
    await page.goto(`http://replay.test/replays.html?id=${id}`);
    await page.waitForFunction(() => window.replayState?.().frame);
    assert.match(await page.textContent("#status"), /UNFINISHED POSTMORTEM/);
    const range = page.locator("#scrub");
    const rounded = await range.evaluate(element => {
      element.value = element.max;
      element.dispatchEvent(new Event("input"));
      return Number(element.value);
    });
    assert.ok(rounded < duration && duration - rounded < 1e-9);
    await page.waitForFunction(duration => window.replayState().frame?.time === duration, duration);
    assert.equal(await page.evaluate(() => window.replayState().time), duration);
    assert.equal(await page.evaluate(() => window.replayState().frame.turn), 28);
    assert.equal(await page.evaluate(() => window.replayState().frame.approximate), false);
    await range.evaluate((element, value) => {
      element.value = value; element.dispatchEvent(new Event("input"));
    }, duration - 1e-7);
    await page.waitForFunction(previousTime => window.replayState().frame?.time === previousTime, previousTime);
    assert.equal(await page.evaluate(() => window.replayState().frame.turn), 27);
    await page.goto(`http://replay.test/replays.html?id=${id}&postmortem=1`);
    await page.waitForFunction(() => window.replayState?.().frame);
    assert.match(await page.textContent("#status"), /UNFINISHED POSTMORTEM/);
    assert.equal(new URL(page.url()).searchParams.has("postmortem"), false);
    index.startTime = previousTime;
    index.continuation = { matchId: "parent-match", turn: 27 };
    samples.shift();
    index.chunks = [{ start: previousTime, end: duration, count: samples.length }];
    index.frames = samples.length;
    await page.goto(`http://replay.test/replays.html?id=${id}`);
    await page.waitForFunction(start => window.replayState?.().frame?.time === start, previousTime);
    assert.equal(Number(await range.getAttribute("min")), previousTime);
    assert.equal(await page.evaluate(() => window.replayState().time), previousTime);
    await range.evaluate(element => { element.value = "0"; element.dispatchEvent(new Event("input")); });
    assert.equal(await page.evaluate(() => window.replayState().time), previousTime);
    assert.deepEqual(dialogs, []);
    assert.deepEqual(errors, []);
  } finally { await browser.close(); }
});
