"use strict";
const { findMapObject, activeLayer } = require("./helpers/browser.cjs");
const { launch } = require("./helpers/browser.cjs");
const { deliverContact } = require("./helpers/delivered-contact.cjs");
const test = require("node:test"), assert = require("node:assert/strict");
const fs = require("node:fs/promises"), path = require("node:path"), S = require("../system-model.js");
let chromium;
try { ({ chromium } = require(process.env.PLAYWRIGHT || "playwright")); } catch (e) { if (e.code !== "MODULE_NOT_FOUND") throw e; }

async function fixture(browser, orbitRecovery = false) {
  const w = S.create(1573, 12, orbitRecovery ? {} : { relicCount: 1, victoryTarget: 1 });
  // Leave the inner exit clear but too little room to turn after crossing.
  // With 100,000 km of clearance ordinary avoidance already saves this flight.
  if (orbitRecovery) {
    const exit = S.observe(w, "a").gateways.find(g => g.id === "gate-0-1-0-4" && g.layer === 0);
    w.bodies.find(body => body.id === "star").radius = Math.hypot(exit.x, exit.y) - 20000;
  }
  for (const side of ["a", "b"]) {
    const plan = S.initialPlan(side, w.entryBearings[side], w.arrival);
    if (orbitRecovery) plan.ships = plan.ships.slice(0, 2);
    S.deploy(w, side, plan);
  }
  if (!orbitRecovery) {
    for (const ship of w.ships) Object.assign(ship, { layer: 0, x: ship.side === "a" ? 900000 : -7000000, y: 0, vx: 600, vy: 0 });
    deliverContact(w, { id: "delivered-track", kind: "track", ownerId: "a-1", layer: 0,
      x: 950000, y: 1000, vx: 10, vy: 0, epoch: 0, deliveredAt: 0, observations: 3, positionSigma: 1000, velocitySigma: .1 });
  }
  const page = await browser.newPage({ viewport: { width: 1920, height: 1080 } }), errors = [], submissions = [];
  page.on("pageerror", e => errors.push(e.message));
  const observation = () => ({ ...S.observe(w, "a"), matchId: "fixture", submitted: false });
  await page.route("http://context.test/**", async route => {
    if (await require("./ux/font-route.cjs")(route)) return;
    const url = new URL(route.request().url()), name = path.basename(url.pathname);
    if (url.pathname.startsWith("/api/")) {
      const body = route.request().postDataJSON();
      try {
        let value = observation();
        if (name === "preview") value = S.preview(w, "a", body.command, { horizon: body.horizon });
        if (name === "orders") { submissions.push(body.command); S.validateCommands(w, "a", body.command); value.submitted = true; }
        await route.fulfill({ contentType: "application/json", body: JSON.stringify(value) });
      } catch (e) {
        await route.fulfill({ status: 400, contentType: "application/json", body: JSON.stringify({ error: e.message, issues: e.issues }) });
      }
    } else if (/^[a-z0-9-]+\.(js|css|html)$/.test(name)) {
      let text = await fs.readFile(path.join(__dirname, "..", name), "utf8");
      if (name === "system.html") text = text.replace('<script src="system.js">', '<script>window.CBEAMS_BUILD={id:"fixture"};</script><script src="system.js">');
      await route.fulfill({ contentType: name.endsWith(".js") ? "text/javascript" : name.endsWith(".css") ? "text/css" : "text/html", body: text });
    } else await route.fulfill({ status: 404, body: "" });
  });
  await page.addInitScript(() => localStorage.setItem("cbeams-system-player", JSON.stringify({ matchId: "fixture", side: "a", token: "fixture", url: location.origin })));
  await page.goto("http://context.test/system.html");
  await page.waitForFunction(() => window.__systemUI?.state.view?.phase === "planning" && !window.__systemUI.state.busy);
  if (!orbitRecovery) await page.locator("#map").press("0");
  await findMapObject(page, "a-1");
  await page.click("#continueRemaining");
  const gateway = async () => {
    await findMapObject(page, "gate-0-1-0-0");
    return page.evaluate(() => {
      const m = window.__systemUI.state.markers.find(m => m.id === "gate-0-1-0-0"), r = document.querySelector("#map").getBoundingClientRect();
      return { x: m.x + r.left, y: m.y + r.top };
    });
  };
  const open = async () => { const p = await gateway(); await page.mouse.click(p.x, p.y, { button: "right" }); await page.waitForSelector('[role="menu"]:visible'); };
  return { page, errors, submissions, gateway, open };
}

async function assertParameterClear(page) {
  const collisions = await page.evaluate(() => {
    const s = window.__systemUI.state, r = document.querySelector("#targetParameter").getBoundingClientRect(), map = document.querySelector("#map").getBoundingClientRect();
    const protectedRects = [...s.targetBounds, ...s.labelBounds,
      ...s.markers.filter(m => ["ship", "gateway"].includes(m.kind)).map(m => ({ x: m.x - m.radius, y: m.y - m.radius, w: m.radius * 2, h: m.radius * 2 }))];
    return protectedRects.filter(p => r.left < map.left + p.x + p.w && r.right > map.left + p.x &&
      r.top < map.top + p.y + p.h && r.bottom > map.top + p.y).map(p => p.text || "geometry");
  });
  assert.deepEqual(collisions, [], "local parameter box leaves the schematic, labels, node and ships clear");
}

test(`colliding post-transit Orbit has an explicit forecast-verified recovery (desktop)`, { skip: !chromium }, async () => {
  const browser = await launch({ chromium });
  try {
    const { page, errors, submissions } = await fixture(browser, true);
    const ready = () => page.waitForFunction(() => !window.__systemUI.state.previewing && !window.__systemUI.state.busy);
    const context = async id => {
      await findMapObject(page, id);
      const p = await page.evaluate(id => {
        const m = window.__systemUI.state.markers.find(m => m.id === id), r = document.querySelector("#map").getBoundingClientRect();
        return { x: r.left + m.x, y: r.top + m.y };
      }, id);
      await page.mouse.click(p.x, p.y, { button: "right" });
    };
    for (const id of ["gate-1-2-2-3", "gate-0-1-0-4"]) {
      await context(id); await page.click('[data-context-action="transit"]'); await ready();
    }
    const bodyId = await page.evaluate(() => window.__systemUI.state.view.bodies.find(b => b.kind === "planet").id);
    await page.locator("#map").focus(); await page.keyboard.press("0");
    await context(bodyId); await page.click('[data-context-action="orbit"]'); await ready();
    assert.equal(await page.isDisabled("#roll"), true);
    assert.match(await page.textContent("#shipBlockerText"), /Surface impact · Cinder/);
    await page.click("#commitPhase");
    await page.waitForSelector("#orbitRecovery:not([hidden])");
    const before = await page.evaluate(() => {
      const s = window.__systemUI.state;
      return { flight: structuredClone(s.groups[0].flight), failure: s.paths.find(p => p.id === "a-1").failure,
        recovery: { nodeId: s.orbitRecovery.nodeId, arrival: s.orbitRecovery.arrival, horizon: s.orbitRecovery.horizon } };
    });
    assert.equal(before.flight.legs[1].nodeId, "gate-0-1-0-4", "finding a recovery never silently changes the player's route");
    assert.equal(before.failure.code, "PREDICTED_SURFACE_IMPACT");
    assert.equal(before.failure.bodyId, "star");
    assert.equal(before.failure.legIndex, 2);
    assert.notEqual(before.recovery.nodeId, before.flight.legs[1].nodeId, "recover through a different exit");
    assert.ok(Number.isFinite(before.recovery.arrival));
    assert.equal(submissions.length, 0);
    const output = path.join(__dirname, "../ux-runs");
    await fs.mkdir(output, { recursive: true });
    const dir = await fs.mkdtemp(path.join(output, "orbit-recovery-"));
    await fs.writeFile(path.join(dir, "forecast.json"), JSON.stringify(before, null, 2));
    await page.screenshot({ path: path.join(dir, `desktop-blocked.png`) });
    await page.click("#orbitRecovery");
    await ready();
    assert.equal(await page.isDisabled("#roll"), false, await page.textContent("#error"));
    assert.equal(await page.isVisible("#error"), false);
    const after = await page.evaluate(() => ({ flight: window.__systemUI.state.groups[0].flight,
      path: window.__systemUI.state.paths.find(p => p.id === "a-1") }));
    assert.equal(after.flight.legs[0].nodeId, before.flight.legs[0].nodeId);
    assert.equal(after.flight.legs[1].nodeId, before.recovery.nodeId);
    assert.deepEqual(after.flight.legs[2], before.flight.legs[2]);
    assert.equal(after.path.failure, null);
    assert.equal(after.path.transitions.find(t => t.index === 2)?.time, before.recovery.arrival);
    assert.equal(submissions.length, 0, "recovery changes only the draft; Seal remains explicit");
    await page.screenshot({ path: path.join(dir, `desktop-recovered.png`) });
    await page.click("#undoTarget"); await ready();
    assert.equal(await page.isDisabled("#roll"), true);
    assert.equal(await page.evaluate(() => window.__systemUI.state.groups[0].flight.legs[1].nodeId), before.flight.legs[1].nodeId);
    await page.click("#undoTarget"); await ready();
    await page.click("#commitPhase");
    assert.equal(await page.isVisible("#orbitRecovery"), false, "removing Orbit invalidates its recovery action");
    assert.deepEqual(errors, []);
  } finally { await browser.close(); }
});

test("context target verbs: escape, keyboard, layer-continuous Transit and selection isolation", { skip: !chromium }, async () => {
  const browser = await launch({ chromium });
  try {
    const { page, errors, submissions, gateway, open } = await fixture(browser);
    const drafts = () => page.evaluate(() => JSON.stringify(window.__systemUI.state.groups));
    await open();
    assert.match(await page.textContent('[role="menu"]'), /Transit/);
    assert.doesNotMatch(await page.textContent('[role="menu"]'), /Relay|Guard|PROTOTYPE/);
    await page.keyboard.press("Escape");
    assert.equal(await drafts(), "[]");
    assert.equal(await page.locator('[role="menu"]').isVisible(), false);
    await open();
    const selection = await page.evaluate(() => [...window.__systemUI.state.selected]);
    await page.mouse.click(1100, 350);
    assert.equal(await page.locator('[role="menu"]').isVisible(), false);
    assert.deepEqual(await page.evaluate(() => [...window.__systemUI.state.selected]), selection, "outside dismissal does not clear selection");
    assert.equal(await drafts(), "[]");
    await gateway(); await page.locator("#map").focus(); await page.keyboard.press("ContextMenu");
    assert.equal(await page.locator('[role="menu"]').isVisible(), true);
    await page.keyboard.press("Escape"); assert.equal(await drafts(), "[]");
    await gateway(); await page.locator("#map").focus(); await page.keyboard.press("Shift+F10");
    assert.equal(await page.locator('[data-context-action="transit"]').evaluate(el => el === document.activeElement), true);
    await page.keyboard.press("Escape");
    assert.equal(submissions.length, 0);
    assert.equal(await page.locator("#prototypeWarning").isVisible(), false);
    await open(); await page.click('[data-context-action="transit"]');
    assert.equal(await activeLayer(page), "1");
    const staged = await page.evaluate(() => {
      const s = window.__systemUI.state; return { groups: s.groups, plot: s.plot, markers: s.exitMarkers };
    });
    assert.deepEqual(staged.groups.flatMap(g => g.shipIds), ["a-1"]);
    assert.equal(staged.groups[0].flight.mode, "sequence");
    assert.equal(staged.groups[0].flight.legs[0].nodeId, "gate-0-1-0-0");
    assert.equal(staged.markers[0].layer, 1);
    await page.click("#shipOrders");
    await page.click('[data-context-action="flight-edit"]');
    assert.ok(await page.isVisible("#trajectoryEditor"));
    assert.match(await page.textContent("#layerToast"), /PLOTTING L1/);
    await page.locator("#map").focus(); await page.keyboard.press("n");
    assert.equal(await page.evaluate(() => window.__systemUI.state.groups[0].flight.legs[1].mode), "burn");
    assert.deepEqual(await page.evaluate(() => window.__systemUI.state.groups.flatMap(g => g.shipIds)), ["a-1"]);
    await page.waitForFunction(() => !window.__systemUI.state.previewing);
    assert.equal(await page.isDisabled("#roll"), false, await page.textContent("#error"));
    await page.click("#roll");
    await page.waitForFunction(() => window.__systemUI.state.view.submitted);
    assert.equal(submissions.length, 1);
    assert.deepEqual(submissions[0].groups.flatMap(g => g.shipIds), ["a-1"]);
    assert.deepEqual(errors, []);
    await page.close();
  } finally { await browser.close(); }
});

test("body altitude drag, capture exclusions and supported intercept profiles", { skip: !chromium }, async () => {
      const browser = await launch({ chromium });
      try {
        const { page, errors } = await fixture(browser);
        await page.click("#setupOptions > summary");
        await page.getByText("Select vessels", { exact: true }).click();
        await page.locator('#ships [data-ship="a-2"]').check();
        await page.click("#setupOptions > summary");
        const bodyId = await page.evaluate(() => window.__systemUI.state.view.bodies.find(b => b.kind === "planet").id);
        const at = async id => page.evaluate(id => {
          const s = window.__systemUI.state, m = s.markers.find(m => m.id === id), r = document.querySelector("#map").getBoundingClientRect();
          return { x: r.left + m.x, y: r.top + m.y };
        }, id);
        await findMapObject(page, bodyId);
        let p = await at(bodyId); await page.mouse.click(p.x, p.y, { button: "right" });
        const menu = page.getByRole("menu", { name: "Target commands" });
        const actions = menu.getByRole("menuitem");
        const detail = menu.locator(".menu-detail"), keys = await menu.locator(".menu-keys").textContent();
        await page.evaluate(() => document.fonts.ready.then(() => undefined));
        const positions = () => actions.evaluateAll(buttons => buttons.map(button => {
          const { x, y } = button.getBoundingClientRect();
          return [x, y];
        }));
        const original = await positions(), descriptions = [];
        assert.ok(original.length > 2);
        const buttons = await actions.all();
        for (const action of buttons) {
          await action.hover();
          descriptions.push(await detail.textContent());
          assert.deepEqual(await positions(), original, "hover does not move any action");
        }
        for (let i = buttons.length - 1; i >= 0; i--) {
          await buttons[i].focus();
          assert.equal(await detail.textContent(), descriptions[i], "keyboard focus shows the same action detail");
          assert.deepEqual(await positions(), original, "keyboard focus does not move any action");
        }
        assert.ok(new Set(descriptions).size > 1, "the menu shows details specific to the action");
        assert.equal(await menu.locator(".menu-keys").textContent(), keys);
        await page.locator('[data-context-action="capture"]').focus();
        assert.match(await page.textContent('[role="menu"] small'), /Affects:.*Relic courier.*Excluded:.*no capture hardware/s);
        await page.click('[data-context-action="capture"]');
        assert.deepEqual(await page.evaluate(() => window.__systemUI.state.groups.flatMap(g => g.shipIds)), ["a-1"]);
        assert.equal(await page.evaluate(() => window.__systemUI.state.groups[0].flight.mode), "capture", "standalone capture retains wait-for-identification semantics");
        await page.click("#undoTarget");
        p = await at(bodyId); await page.mouse.click(p.x, p.y, { button: "right" }); await page.click('[data-context-action="orbit"]');
        const parameter = page.locator("#targetParameter"), altitude = page.locator("#targetParameterValue");
        const notice = page.locator("#orderConfirmPill"), orbitLeg = page.locator('#flightLegs [data-leg="0"]');
        assert.match(await notice.textContent(), /Leg 1 · Orbit .*80 km/);
        assert.equal(await orbitLeg.getAttribute("aria-label"), "Leg 1: orbit");
        const before = Number(await page.inputValue("#targetParameterValue"));
        const handle = await page.evaluate(() => {
          const m = window.__systemUI.state.markers.find(m => m.kind === "target-handle"), r = document.querySelector("#map").getBoundingClientRect();
          return { x: m.x + r.left, y: m.y + r.top };
        });
        await page.mouse.move(handle.x, handle.y); await page.mouse.down(); await page.mouse.move(handle.x + 35, handle.y, { steps: 5 }); await page.mouse.up();
        assert.ok(Number(await page.inputValue("#targetParameterValue")) > before);
        await page.click("#shipOrders");
        await page.click('[data-context-action="flight-edit"]');
        await page.click("#flightReadout");
        assert.equal(await page.inputValue('[data-leg-field="altitude"]'), await page.inputValue("#targetParameterValue"));
        await altitude.fill("160");
        assert.equal(await altitude.evaluate(el => el === document.activeElement), true, "preview redraw retains focus");
        await parameter.evaluate(el => {
          const leg = document.querySelector('#flightLegs [data-leg="0"]');
          const bounds = () => { const { x, y, width, height } = leg.getBoundingClientRect(); return [x, y, width, height]; };
          const before = bounds();
          el.addEventListener("keydown", () => {
            const pill = document.querySelector("#orderConfirmPill");
            window.orbitFeedback = { before, after: bounds(), flash: leg.classList.contains("order-staged-flash"),
              visible: !!pill.getClientRects().length, text: pill.textContent, check: !!pill.querySelector("svg") };
          }, { once: true });
        });
        await altitude.press("Enter");
        assert.equal(await parameter.isVisible(), false);
        const feedback = await page.evaluate(() => window.orbitFeedback);
        assert.match(feedback.text, /Leg 1 · Orbit .*160 km/);
        assert.ok(feedback.visible && feedback.flash && feedback.check);
        assert.deepEqual(feedback.after, feedback.before, "feedback does not shift the leg");
        const plot = () => page.evaluate(() => {
          const s = window.__systemUI.state;
          return { selected: [...s.selected].sort(), legs: s.plot?.legs || [], draftAltitudes: s.groups.map(g => g.flight?.legs?.[0]?.altitude) };
        });
        const staged = await plot();
        assert.deepEqual(staged.selected, ["a-1", "a-2"]);
        assert.deepEqual(staged.draftAltitudes, [160, 160]);
        assert.ok(await page.evaluate(() => window.__systemUI.state.labelBounds.some(l => l.text.includes("ORBIT · 160 km · DRAFT"))));
        const reopen = async () => {
          const point = await at(bodyId); await page.mouse.click(point.x, point.y, { button: "right" });
          await page.click('[data-context-action="orbit"]'); await parameter.waitFor();
        };
        await reopen();
        assert.equal(await altitude.inputValue(), "160");
        assert.deepEqual(await plot(), staged, "repeating Orbit reopens the existing last leg");
        await altitude.focus();
        const empty = await page.evaluate(() => {
          const map = document.querySelector("#map"), r = map.getBoundingClientRect();
          for (let y = 380; y < 800; y += 40) for (let x = 850; x < 1660; x += 50) {
            if (document.elementFromPoint(r.left + x, r.top + y) === map &&
                window.__systemUI.state.markers.every(m => Math.hypot(m.x - x, m.y - y) > m.radius + 3)) {
              return { x: r.left + x, y: r.top + y };
            }
          }
        });
        assert.ok(empty);
        await page.mouse.click(empty.x, empty.y);
        assert.equal(await parameter.isVisible(), false);
        assert.deepEqual(await plot(), staged, "the first empty-map click only dismisses the editor");
        await reopen(); await altitude.press("Escape");
        assert.equal(await parameter.isVisible(), false);
        assert.deepEqual(await plot(), staged);
        await reopen(); await altitude.fill("170"); await page.click("#targetParameterDone");
        assert.equal(await parameter.isVisible(), false);
        assert.deepEqual((await plot()).draftAltitudes, [170, 170]);
        await page.click("#clearOrders");
        await findMapObject(page, "delivered-track");
        p = await at("delivered-track"); await page.mouse.click(p.x, p.y, { button: "right" });
        await page.click('[data-context-action="intercept"]');
        assert.equal(await page.evaluate(() => {
          const s = window.__systemUI.state, map = document.querySelector("#map").getBoundingClientRect(), r = document.querySelector('[role="menu"]').getBoundingClientRect();
          return s.labelBounds.filter(l => l.text.startsWith("delivered-track")).every(l =>
            r.right <= l.x + map.left || r.left >= l.x + map.left + l.w || r.bottom <= l.y + map.top || r.top >= l.y + map.top + l.h);
        }), true, "intercept submenu does not clip the delivered contact label");
        assert.match(await page.textContent('[role="menu"]'), /Least time.*Match velocity.*Flyby/s);
        assert.doesNotMatch(await page.textContent('[role="menu"]'), /Stealth|PROTOTYPE|Strike/);
        await page.click('[data-context-action="least-time"]');
        await page.fill("#targetParameterValue", "900");
        assert.equal(await page.inputValue("#interceptHorizon"), "900");
        assert.equal(await page.evaluate(() => window.__systemUI.state.groups[0].flight.legs[0].profile), "least-time");
        assert.deepEqual(errors, []);
        await page.close();
      } finally { await browser.close(); }
});
