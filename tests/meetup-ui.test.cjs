"use strict";
const { launch } = require("./helpers/browser.cjs");
const test = require("node:test"), assert = require("node:assert/strict");
const fs = require("node:fs/promises"), path = require("node:path"), S = require("../system-model.js");
let chromium;
try { ({ chromium } = require(process.env.PLAYWRIGHT || "playwright")); } catch (e) { if (e.code !== "MODULE_NOT_FOUND") throw e; }

async function fixture(browser) {
  const w = S.create(1573, 12);
  for (const side of ["a", "b"]) S.deploy(w, side, S.initialPlan(side, w.entryBearings[side], w.arrival));
  const own = w.ships.filter(s => s.side === "a");
  own.forEach((s, i) => Object.assign(s, { x: 1000 + i * 300, y: i % 2 ? 150 : -150, vx: 0, vy: 0, layer: 2 }));
  Object.assign(own[2], { layer: 1 });
  own[3].inventory.filter(m => m.type === "drive").forEach(m => m.hp = 0);
  const page = await browser.newPage({ viewport: { width: 1920, height: 1080 } });
  const errors = [], submissions = [], previews = [];
  let delayed = false, serial = 0, sealedCommand = null;
  page.on("pageerror", e => errors.push(e.message));
  await page.route("http://meet.test/**", async route => {
    const name = path.basename(new URL(route.request().url()).pathname);
    if (await require("./ux/font-route.cjs")(route)) return;
    if (route.request().url().includes("/api/")) {
      const body = route.request().postDataJSON();
      try {
        let value = { ...S.observe(w, "a"), matchId: "fixture", submitted: !!sealedCommand,
          ...(sealedCommand ? { ownPending: sealedCommand } : {}) };
        if (name === "preview") {
          const n = ++serial; previews.push(body.command);
          value = S.preview(w, "a", body.command, { horizon: body.horizon });
          value.testSerial = n;
          if (delayed) await new Promise(r => setTimeout(r, n % 2 ? 500 : 30));
        }
        if (name === "orders") {
          S.validateCommands(w, "a", body.command); submissions.push(body.command);
          sealedCommand = structuredClone(body.command);
          value.submitted = true; value.ownPending = sealedCommand;
        }
        await route.fulfill({ contentType: "application/json", body: JSON.stringify(value) });
      } catch (e) { await route.fulfill({ status: 400, contentType: "application/json", body: JSON.stringify({ error: e.message, issues: e.issues }) }); }
    } else if (["system.html", "system.js", "system.css", "fleet-catalogue.js", "ordinary-parameters.js", "tactical-ui.js", "tactical-ui.css", "module-physics.js", "play-commands.js", "play-state.js", "system-formation.js", "spectral-law.js", "captain-reflexes.js", "captain-orders.js"].includes(name)) {
      let text = await fs.readFile(path.join(__dirname, "..", name), "utf8");
      if (name === "system.html") text = text.replace('<script src="system.js">', '<script>window.CBEAMS_BUILD={id:"fixture"};</script><script src="system.js">');
      await route.fulfill({ contentType: name.endsWith(".js") ? "text/javascript" : name.endsWith(".css") ? "text/css" : "text/html", body: text });
    } else await route.fulfill({ status: 404, body: "" });
  });
  await page.addInitScript(() => localStorage.setItem("cbeams-system-player", JSON.stringify({ matchId: "fixture", side: "a", token: "fixture", url: location.origin })));
  await page.goto("http://meet.test/system.html");
  await page.waitForFunction(() => window.__systemUI?.state.view?.phase === "planning" && !window.__systemUI.state.busy);
  await page.selectOption("#mapObject", own[0].id);
  await page.click("#continueRemaining");
  // Roster checkboxes use the same additive selection handler as the map.
  await page.click("#setupOptions > summary");
  await page.click("#setupOptions details > summary");
  for (const s of own.slice(1, 4)) await page.locator(`[data-ship="${s.id}"]`).check({ force: true });
  await page.click("#setupOptions > summary");
  await page.click("#fitSelection");
  const marker = kind => page.evaluate(kind => {
    const m = window.__systemUI.state.markers.find(m => m.kind === kind), r = document.querySelector("#map").getBoundingClientRect();
    return m && { x: r.left + m.x, y: r.top + m.y };
  }, kind);
  const meet = async () => {
    const r = await page.locator("#map").boundingBox();
    await page.mouse.click(r.x + r.width * .57, r.y + r.height * .45, { button: "right" });
    await page.waitForSelector('[data-context-action="meet"]');
  };
  return { page, errors, submissions, previews, marker, meet, delay: () => { delayed = true; } };
}
const ready = page => page.waitForFunction(() => !window.__systemUI.state.previewing && !window.__systemUI.state.busy);
async function assertMeetLabels(page) {
  const geometry = await page.evaluate(() => {
    const s = window.__systemUI.state, labels = s.labelBounds, meet = labels.filter(l => l.meetup);
    const overlaps = (a, b) => a.x < b.x + b.w && a.x + a.w > b.x && a.y < b.y + b.h && a.y + a.h > b.y;
    const canvas = document.querySelector("#map"), k = canvas.width / canvas.getBoundingClientRect().width;
    const painted = meet.map(l => {
      const rgb = [1, 3, 5].map(i => parseInt(l.color.slice(i, i + 2), 16));
      const pixels = canvas.getContext("2d").getImageData(Math.floor((l.x + l.w * .6) * k), Math.floor(l.y * k), Math.max(1, Math.floor(l.w * .4 * k)), Math.floor(l.h * k)).data;
      let count = 0;
      for (let i = 0; i < pixels.length; i += 4) if (rgb.every((v, j) => Math.abs(pixels[i + j] - v) < 5) && pixels[i + 3] > 100) count++;
      return { text: l.text, count };
    });
    return { roles: meet.map(l => l.role), intersections: meet.flatMap(a => labels.filter(b => a !== b && overlaps(a, b)).map(b => [a.text, b.text])),
      painted,
      forecasts: meet.filter(l => l.role === "approach").map(l => ({ text: l.text, actual: l.deltaV,
        expected: s.paths.find(p => p.id === l.shipId)?.propulsion?.deltaV })) };
  });
  if (geometry.roles.filter(r => r === "node").length !== 1 || geometry.painted.some(l => l.count < 5)) {
    await fs.mkdir(path.join(__dirname, "../ux-runs/meetup-debug"), { recursive: true });
    await page.screenshot({ path: path.join(__dirname, `../ux-runs/meetup-debug/labels-${page.viewportSize().width}.png`) });
  }
  assert.equal(geometry.roles.filter(r => r === "node").length, 1, JSON.stringify(geometry));
  assert.equal(geometry.roles.filter(r => r === "approach").length, 2);
  assert.deepEqual(geometry.intersections, [], "meet labels never intersect another label");
  for (const label of geometry.painted) assert.ok(label.count >= 5, `label text is actually painted: ${label.text}`);
  for (const f of geometry.forecasts) {
    assert.equal(f.actual, f.expected, "displayed impulse comes directly from the actual guidance forecast");
    assert.ok(f.text.includes(Number(f.expected).toLocaleString("en-US", { maximumFractionDigits: 1 }) + " km/s"));
  }
}

test("forecast propulsive delta-v has km/s units, not a speed or minimum-cost estimate", () => {
  const w = S.create(1573, 12);
  for (const side of ["a", "b"]) S.deploy(w, side, S.initialPlan(side, w.entryBearings[side], w.arrival));
  const ship = S.observe(w, "a").own[0], power = .2, horizon = 60;
  const result = S.preview(w, "a", { duration: horizon, groups: [{ shipIds: [ship.id], flight: { mode: "burn", heading: 0, power, duration: horizon } }] }, { horizon });
  assert.ok(Math.abs(result.paths.find(p => p.id === ship.id).propulsion.deltaV - ship.acceleration * power * horizon) < 1e-10);
});

test(`meet-up approaches, joint/split prototype and exact cancellation (desktop)`, { skip: !chromium }, async () => {
  const browser = await launch({ chromium });
  try {
    const { page, errors, submissions, previews, marker, meet, delay } = await fixture(browser);
    await meet();
    assert.equal(await page.getAttribute('[data-context-action="meet"]', "aria-disabled"), null);
    await page.hover('[data-context-action="meet"]');
    assert.match(await page.textContent('[role="menu"]'), /different layer L1.*no drive/s);
    await page.keyboard.press("Escape");
    await page.click("#setupOptions > summary");
    await page.locator('[data-ship="a-2"]').uncheck();
    await page.click("#setupOptions > summary"); await meet();
    assert.equal(await page.getAttribute('[data-context-action="meet"]', "aria-disabled"), "true");
    const disabledMeet = await page.locator('[data-context-action="meet"]').boundingBox();
    await page.mouse.click(disabledMeet.x + disabledMeet.width / 2, disabledMeet.y + disabledMeet.height / 2);
    assert.equal(await page.evaluate(() => window.__systemUI.state.groups.length), 0);
    await page.keyboard.press("Escape");
    await page.click("#setupOptions > summary"); await page.locator('[data-ship="a-2"]').check();
    await page.click("#setupOptions > summary"); await meet();
    await page.click('[data-context-action="meet"]'); await ready(page);
    const ids = await page.evaluate(() => window.__systemUI.state.meetup.shipIds);
    assert.equal(ids.length, 2);
    assert.match(await page.textContent("#meetupExcluded"), /different layer L1.*no drive/s);
    await page.click("#meetupPrecision > summary");
    await page.fill("#meetupTimeout", "10"); await ready(page);
    assert.equal(await page.isDisabled("#roll"), true, "strict failed goal forecast cannot seal");
    assert.match(await page.textContent("#error"), /Forecast residual/);
    await page.fill("#meetupTimeout", "21600");
    await page.fill("#meetupRange", "500"); await page.fill("#meetupSpeed", "20"); await ready(page);
    assert.match(await page.textContent("#meetupProfile"), /Waypoint guidance · ΣΔv full forecast \(6 h\)/);
    assert.ok((await page.evaluate(() => window.__systemUI.state.labelBounds.filter(l => l.role === "approach").map(l => l.text)))
      .every(text => /ΣΔv [\d,.]+ km\/s \/ 6 h/.test(text)), "each approach names cumulative full-forecast impulse and duration");
    await assertMeetLabels(page);
    assert.equal(await page.isDisabled("#roll"), false, await page.textContent("#error"));
    await page.fill("#meetupRange", "");
    assert.equal(await page.isDisabled("#roll"), true, "an invalid condition cannot authorize the last valid draft");
    await page.fill("#meetupRange", "500"); await ready(page);
    await page.click("#meetupPrecision > summary");
    const before = await page.evaluate(() => structuredClone(window.__systemUI.state.meetup.point));
    const p = await marker("meet-node"), n = previews.length;
    await page.mouse.move(p.x, p.y); await page.mouse.down();
    await page.mouse.move(p.x + 25, p.y - 30, { steps: 5 }); await page.mouse.up(); await ready(page);
    const moved = await page.evaluate(() => window.__systemUI.state.meetup.point);
    if (JSON.stringify(moved) === JSON.stringify(before)) {
      await fs.mkdir(path.join(__dirname, "../ux-runs/meetup-debug"), { recursive: true });
      await page.screenshot({ path: path.join(__dirname, `../ux-runs/meetup-debug/desktop.png`) });
    }
    assert.notDeepEqual(moved, before); assert.ok(previews.length > n);
    assert.deepEqual(await page.evaluate(() => window.__systemUI.state.groups.map(g => g.flight.legs[0].point)), [moved, moved]);
    const node = await marker("meet-node");
    await page.mouse.move(node.x, node.y); await page.mouse.down(); await page.mouse.move(node.x - 40, node.y + 40);
    await page.keyboard.press("Escape"); await page.mouse.up(); await ready(page);
    assert.deepEqual(await page.evaluate(() => window.__systemUI.state.meetup.point), moved);
    delay();
    await page.click("#meetupPrecision > summary");
    await page.fill("#meetupX", String(moved.x + 20)); await page.waitForTimeout(240);
    await page.fill("#meetupX", String(moved.x + 40)); await ready(page); await page.waitForTimeout(550);
    assert.equal(await page.evaluate(() => window.__systemUI.state.groups[0].flight.legs[0].point.x), moved.x + 40);
    assert.equal(await page.evaluate(() => window.__systemUI.state.previewResult.testSerial), previews.length);
    await page.click("#meetupPrecision > summary");
    await page.locator("#map").focus(); await page.keyboard.press("0"); await page.keyboard.press("l");
    assert.equal(await marker("meet-node"), undefined, "faded layers never expose editable meetup handles");
    assert.ok(await page.evaluate(() => window.__systemUI.state.fadedMarkers.some(m => m.kind === "waypoint")),
      "selected cross-layer waypoints remain visible as noninteractive context");
    await page.locator("#map").focus(); await page.keyboard.press("l"); await page.keyboard.press("2");
    await page.click("#continueTogether"); await ready(page);
    assert.equal(await page.isDisabled("#roll"), true);
    assert.equal(await page.textContent("#prototypeWarning"), "PROTOTYPE · cannot seal");
    assert.match(await page.getAttribute("#prototypeWarning", "title"), /arrival\/departure barrier.*Remove/);
    const tip = await marker("meet-vector");
    await page.mouse.move(tip.x, tip.y); await page.mouse.down(); await page.mouse.move(tip.x - 10, tip.y - 35); await page.mouse.up();
    assert.notEqual(await page.evaluate(() => window.__systemUI.state.meetup.joint[0].heading), 0);
    await page.click("#addJointBurn");
    assert.equal(await page.evaluate(() => window.__systemUI.state.meetup.joint.length), 2);
    await page.click("#splitMeetup");
    assert.equal(await page.evaluate(() => window.__systemUI.state.meetup.split.index), 1, "split is attached to the later joint leg");
    const split = await marker("meet-split");
    await page.mouse.move(split.x, split.y); await page.mouse.down(); await page.mouse.move(split.x - 15, split.y); await page.mouse.up();
    assert.notEqual(await page.evaluate(() => window.__systemUI.state.meetup.split.fraction), .6);
    assert.equal(await page.locator("#meetupDepartures input").count(), 2);
    await page.locator("#meetupDepartures input").first().check();
    assert.equal(await page.evaluate(() => window.__systemUI.state.meetup.split.departing.length), 2);
    const coverage = await page.evaluate(() => {
      const s = window.__systemUI.state, r = document.querySelector("#meetupEditor").getBoundingClientRect(), map = document.querySelector("#map").getBoundingClientRect();
      return { nodes: s.markers.filter(m => m.kind.startsWith("meet-") && map.left + m.x > r.left && map.left + m.x < r.right && map.top + m.y > r.top && map.top + m.y < r.bottom).length,
        paths: s.meetupSegments.some(({ a, b }) => window.TacticalUI.segmentIntersectsRect({ x: map.left + a.x, y: map.top + a.y }, { x: map.left + b.x, y: map.top + b.y }, r, 0)) };
    });
    if (coverage.paths) {
      await fs.mkdir(path.join(__dirname, "../ux-runs/meetup-debug"), { recursive: true });
      await page.screenshot({ path: path.join(__dirname, `../ux-runs/meetup-debug/desktop-coverage.png`) });
    }
    assert.deepEqual(coverage, { nodes: 0, paths: false }, "the shared instrument never covers its nodes or trajectories");
    await assertMeetLabels(page);
    assert.equal(await page.evaluate(() => {
      const r = document.querySelector("#prototypeWarning").getBoundingClientRect();
      return r.height <= 16 && document.querySelector("#commitStrip").getBoundingClientRect().height < 80;
    }), true, "prototype warning remains one terse line");
    await page.click("#meetupPrecision > summary"); await page.click("#meetupBurnPrecision > summary");
    assert.equal(await page.evaluate(() => {
      const r = document.querySelector("#meetupEditor").getBoundingClientRect(), commit = document.querySelector("#commitStrip").getBoundingClientRect();
      return r.left >= 0 && r.right <= innerWidth && r.top >= 0 && r.bottom <= commit.top - 8;
    }), true, "expanded precision remains bounded above commitment controls");
    await page.click("#meetupPrecision > summary"); await page.click("#meetupBurnPrecision > summary");
    await page.click("#closeMeetup");
    assert.equal(await page.isVisible("#meetupEditor"), false);
    await page.locator("#map").focus(); await page.keyboard.press("Enter");
    assert.equal(await page.isVisible("#meetupEditor"), true);
    assert.equal(submissions.length, 0);
    await page.click("#removeMeetupPrototype"); await ready(page);
    assert.equal(await page.isDisabled("#roll"), false);
    await page.click("#roll"); await ready(page);
    assert.equal(submissions.length, 1);
    assert.deepEqual(submissions[0].groups.flatMap(g => g.shipIds), ids);
    assert.equal(submissions[0].groups[0].flight.legs[0].mode, "waypoint");
    assert.equal(submissions[0].groups[1].flight.legs[0].mode, "waypoint");
    assert.equal(submissions[0].groups[1].flight.legs.length, 1);
    assert.equal(submissions[0].groups[1].flight.legs[0].velocityTolerance, 20);
    assert.deepEqual(submissions[0].reconfigure, []);
    const polled = await page.evaluate(async () => {
      const view = await (await fetch("/api/system/matches/fixture", {
        headers: { Authorization: "Bearer fixture" },
      })).json();
      window.__systemUI.accept(view);
      return view;
    });
    assert.equal(polled.submitted, true);
    assert.deepEqual(polled.ownPending, submissions[0]);
    assert.match(await page.textContent("#meetupTitle"), /Sealed/);
    assert.deepEqual(errors, []);
    await page.close();
  } finally { await browser.close(); }
});

test("faded gateways preserve local endpoint selection at the desktop viewport", { skip: !chromium }, async () => {
  const browser = await launch({ chromium });
  try {
    {
      const { page, errors } = await fixture(browser);
      await page.click("#fit"); await page.locator("#map").focus(); await page.keyboard.press("l");
      const gateways = await page.evaluate(() => window.__systemUI.state.markers.filter(m => m.kind === "gateway"));
      assert.equal(gateways.length, 24);
      assert.equal(new Set(gateways.map(g => g.id)).size, gateways.length, "no duplicate endpoint glyphs");
      assert.ok(await page.evaluate(() => window.__systemUI.state.fadedMarkers.some(m => m.kind === "gateway")));
      assert.equal(await page.evaluate(() => window.__systemUI.state.labelBounds.some(l => /↔|shared normal-space boundary/.test(l.text))), false,
        "default projection has no gateway text badges or repeated boundary prose");
      await page.mouse.move(gateways[0].x, gateways[0].y);
      assert.equal(await page.getAttribute("#map", "title"), "Double-click: view other side (H on map).");
      await page.mouse.move(20, 20);
      assert.equal(await page.evaluate(() => window.__systemUI.state.labelBounds.some(l => /↔/.test(l.text))), false);
      await page.locator("#map").focus(); await page.keyboard.press("1");
      for (const destination of [0, 2]) {
        const middle = await page.evaluate(destination => {
          const s = window.__systemUI.state;
          return s.markers.find(m => m.kind === "gateway" && s.view.gateways.some(g => g.id === m.id && g.layer === 1 && g.toLayer === destination));
        }, destination);
        await page.mouse.click(middle.x, middle.y, { button: "right" });
        assert.equal(await page.locator('[data-context-action="transit"]').count(), 1);
        await page.keyboard.press("Escape");
      }
      assert.deepEqual(errors, []); await page.close();
    }
  } finally { await browser.close(); }
});
