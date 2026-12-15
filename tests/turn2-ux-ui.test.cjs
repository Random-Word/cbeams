"use strict";
const { findMapObject, openShipTask, shipOrder } = require("./helpers/browser.cjs");
const { test } = require("node:test");
const assert = require("node:assert/strict");
const { once } = require("node:events");
const { randomUUID } = require("node:crypto");
const fs = require("node:fs/promises");
const path = require("node:path");
const { createGameServer } = require("../game-server.cjs");
const { launch } = require("./helpers/browser.cjs");
let chromium;
try { ({ chromium } = require(process.env.PLAYWRIGHT || "playwright")); }
catch (error) { if (error.code !== "MODULE_NOT_FOUND") throw error; }

async function openDrill(t) {
  const logDir = path.resolve(".test-work", `turn2-ux-${randomUUID()}`);
  const server = createGameServer({ logDir, basePath: "/play", liveReplay: true });
  let browser;
  t.after(async () => {
    try { await browser?.close(); await server.shutdown(); }
    finally { await fs.rm(logDir, { recursive: true, force: true }); }
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  browser = await launch({ chromium }, { headless: true });
  const page = await browser.newPage({ viewport: { width: 1920, height: 1080 }, reducedMotion: "reduce" });
  page.setDefaultTimeout(7500);
  const errors = [];
  page.on("pageerror", e => errors.push(e.stack));
  await page.addInitScript(() => {
    localStorage.setItem("cbeams-system-display", JSON.stringify({ autoPlayTurns: false }));
    localStorage.setItem("cbeams-adjutant-prefs", JSON.stringify({ autoSpeak: false }));
  });
  const response = await page.goto(`http://127.0.0.1:${server.address().port}/play/system.html?preset=drill-shields-weapons-v1`);
  assert.ok(response.ok(), `${response.status()}: ${(await response.text()).slice(0, 1000)}`);
  return { page, errors };
}

test("Shields & Fire Control: renew completed burns, review own exchanges and seek to an event", {
  skip: !chromium, timeout: 90000,
}, async t => {
  const { page, errors } = await openDrill(t);
  const turn = async n => page.waitForFunction(n => {
    const s = window.__systemUI?.state;
    return s?.view?.preset === "drill-shields-weapons-v1" && s.view.phase === "planning" &&
      s.view.turn === n && !s.view.submitted && !s.view.resolving && !s.busy && !s.previewing;
  }, n).catch(async error => {
    const snapshot = await page.evaluate(() => {
      const state = window.__systemUI?.state;
      return { turn: state?.view?.turn, phase: state?.view?.phase, busy: state?.busy, preset: state?.view?.preset,
        outcome: state?.view?.outcome?.reason, error: document.getElementById("error")?.textContent };
    });
    throw new Error(`Turn ${n}: ${JSON.stringify(snapshot)}; browser errors: ${errors.join("; ")}`, { cause: error });
  });
  await turn(1);
  const id = await page.evaluate(() => window.__systemUI.state.view.own.find(s => s.name === "Aegis").id);
  const select = () => findMapObject(page, id);
  const fit = () => page.locator("#fitSelection").click();
  await select();
  const logButton = page.getByRole("button", { name: "Turn log", exact: true });
  const log = page.locator("#turnEventLog");
  assert.equal(await logButton.isVisible(), true);
  assert.equal(await logButton.getAttribute("aria-disabled"), "true");
  const burn = () => shipOrder(page, "add-burn"), duration = page.locator("#mapBurnDuration");
  const arc = kind => page.locator(`#moduleArcHandles [data-system="${kind}"][data-arc-control="heading"]`).first();
  await arc("shield").waitFor();
  const shield = await arc("shield").boundingBox();
  const contact = await page.evaluate(() => {
    const { state, transform } = window.__systemUI;
    return transform().point(state.view.contacts.find(c => c.kind === "track"));
  });
  await page.mouse.move(shield.x + shield.width / 2, shield.y + shield.height / 2);
  await page.mouse.down();
  await page.mouse.move(contact.x, contact.y, { steps: 10 });
  await page.mouse.up();
  const shieldId = await page.evaluate(id => {
    const draft = window.__systemUI.state.groups.find(g => g.shipIds.includes(id));
    return Object.entries(draft?.moduleMissions || {}).find(([, m]) => m?.mode === "track")?.[0];
  }, id);
  assert.ok(shieldId);
  const weapons = page.locator("#shipWeapons");
  if (await weapons.getAttribute("aria-pressed") !== "true") await weapons.click();
  await page.locator("#shipShieldSync").click(); // Keep the drill open with explicit Steady cover.
  await burn();
  const shortBurn = async () => {
    await openShipTask(page, "flight");
    await page.fill("#mapBurnPower", "1");
    await duration.fill("4");
  };
  await shortBurn();
  const seal = async n => {
    const remaining = page.locator("#continueRemaining");
    if (await remaining.isEnabled()) await remaining.click();
    await page.waitForFunction(() => {
      const el = document.getElementById("roll");
      return !el.disabled && el.getAttribute("aria-disabled") !== "true" && el.textContent === "End Turn";
    });
    await page.locator("#roll").click();
    await turn(n);
  };
  await seal(2);
  await select();
  await fit();
  const assertCompleted = async () => {
    const completed = await page.evaluate(id => {
      const { view } = window.__systemUI.state, ship = view.own.find(s => s.id === id);
      return ship.flightProgress?.transitions?.some(transition => transition.mode === "burn") ||
        ship.flight?.mode === "burn" && ship.flight.startedAt + ship.flight.duration <= view.time;
    }, id);
    assert.ok(completed, "the previous burn completed before this planning boundary");
  };
  const assertStaged = async () => {
    await openShipTask(page, "flight");
    assert.equal(await duration.inputValue(), "60");
    const staged = await page.evaluate(id => {
      const s = window.__systemUI.state;
      const flight = s.groups.find(g => g.shipIds.includes(id))?.flight;
      return { invalid: s.invalidDrafts.has(id), flight: flight?.legs?.at(-1) || flight,
        handle: s.markers.some(m => m.kind === "leg-vector" || m.id === id && m.kind === "burn") };
    }, id);
    assert.equal(staged.invalid, false);
    assert.equal(staged.flight?.mode, "burn");
    assert.equal(staged.flight.duration, 60);
    assert.equal(staged.handle, true);
  };
  await assertCompleted();
  await burn();
  await assertStaged();
  const summary = await page.locator("#resolutionNote").textContent();
  const expected = await page.evaluate(() => window.__systemUI.state.view.turnReport.counts);
  assert.ok(expected["combat-shield"] > 0, JSON.stringify(expected));
  assert.match(summary, new RegExp(`\\b${expected["combat-fire"] || 0} pulses? fired\\b`));
  assert.match(summary, new RegExp(`\\b${expected["combat-shield"]} shield blocks?\\b`));

  const shots = ".test-work/cbeams-pass-c";
  if (process.env.CBEAMS_TURN2_SHOTS) {
    await fs.mkdir(shots, { recursive: true });
    await page.screenshot({ path: `${shots}/turn2-burn-and-arcs.png` });
  }
  await logButton.click();
  const firstShield = log.getByRole("button", { name: /Shield absorbed laser.*×/ }).first();
  await firstShield.waitFor();
  assert.match(await log.textContent(), /Aegis.*pulses fired.*shield blocks/);
  assert.match(await log.textContent(), /Burn completed/);
  const epochs = await log.locator("[data-epoch]").evaluateAll(rows => rows.map(e => Number(e.dataset.epoch)));
  assert.deepEqual(epochs, [...epochs].sort((a, b) => a - b));
  if (process.env.CBEAMS_TURN2_SHOTS) await page.screenshot({ path: `${shots}/turn2-event-log.png` });
  await page.keyboard.press("Escape");
  assert.equal(await log.isVisible(), false);
  assert.equal(await logButton.evaluate(e => document.activeElement === e), true);
  await logButton.click();
  await logButton.click();
  assert.equal(await log.isVisible(), false);
  await logButton.click();
  const epoch = Number(await firstShield.getAttribute("data-epoch"));
  await firstShield.click();
  assert.equal(await page.evaluate(() => window.__systemUI.state.mapEpoch), epoch);
  assert.equal(await page.locator("#playbackReturnNow").isVisible(), true);
  assert.equal(await log.isVisible(), false);
  assert.equal(await logButton.isVisible(), true);
  if (await logButton.getAttribute("aria-disabled") !== "true") {
    await logButton.click();
    assert.ok((await log.locator("[data-epoch]").evaluateAll(rows => rows.map(e => Number(e.dataset.epoch)))).every(at => at <= epoch));
    await page.keyboard.press("Escape");
  }
  await page.locator("#playbackReturnNow").click();

  const standing = await page.evaluate(({ id, shieldId }) => {
    const s = window.__systemUI.state.view.own.find(s => s.id === id);
    return s.moduleMissions?.[shieldId] || s.inventory.find(m => m.id === shieldId).mission;
  }, { id, shieldId });
  assert.equal(standing.mode, "track");
  assert.equal(standing.strategy, "steady");
  await page.locator("#shipShieldSync").click();
  assert.equal(await page.evaluate(({ id, shieldId }) => {
    const orders = window.__systemUI.state.groups.find(g => g.shipIds.includes(id));
    return orders.moduleMissions?.[shieldId]?.strategy ?? orders.systems?.shield?.strategy;
  }, { id, shieldId }), "sync-open");
  await weapons.click(); // Keep the drill open for a third planning boundary.

  await duration.fill("");
  assert.equal(await duration.getAttribute("aria-invalid"), "true");
  assert.match(await duration.getAttribute("data-tip"), /burn duration.*enter/i);
  await openShipTask(page, "sensor");
  await page.selectOption("#sensorMode", "off");
  const sensor = await page.evaluate(id => {
    const orders = window.__systemUI.state.groups.find(g => g.shipIds.includes(id));
    return [orders.systems?.sensor, ...Object.values(orders.moduleMissions ?? {})].find(m => m?.mode === "off");
  }, id);
  assert.ok(sensor, "sensor tasking stages without replacing the burn");
  await openShipTask(page, "shield");
  await page.locator("#shieldSyncShortcut").waitFor();
  assert.equal(await page.evaluate(() => window.__systemUI.state.invalidDrafts.size), 0);
  await page.locator("#shipRevert").click();
  await burn();
  await assertStaged();
  await shortBurn();
  await seal(3);
  await select();
  await fit();
  await assertCompleted();
  await page.locator("#map").focus();
  await page.keyboard.press("n");
  await assertStaged();
  await page.locator("#shipRevert").click();
  await assertCompleted();
  await burn();
  await assertStaged();

  const clicks = await page.evaluate(id => {
    const { state, draw, transform } = window.__systemUI, ship = state.view.own.find(s => s.id === id), t = transform();
    const actual = state.view.contacts.find(c => c.kind === "track");
    const base = { ...actual, ownerId: id, layer: ship.layer, side: "b", kind: "track",
      ...t.world({ x: 700, y: 680 }), stale: false };
    const coarsePose = t.world({ x: 700.4, y: 680 });
    const separatePose = t.world({ x: 707, y: 680 });
    state.view = { ...state.view, contacts: [
      { ...base, id: "contact-a-training-1-3", positionSigma: .3, channel: "targeter", crossFix: null },
      { ...base, ...coarsePose, id: "contact-a-training-1-2", positionSigma: 12.7, channel: "passive-cross-fix", crossFix: null },
      { ...base, ...separatePose, id: "contact-a-training-1-4", positionSigma: 20, channel: "passive-cross-fix", crossFix: null },
    ] };
    draw();
    const [active, coarse] = state.view.contacts.map(c => state.markers.find(m => m.kind === "contact" && m.id === c.id));
    const r = document.getElementById("map").getBoundingClientRect();
    return { x: r.left + coarse.x, y: r.top + coarse.y, gap: Math.hypot(active.x - coarse.x, active.y - coarse.y) };
  }, id);
  assert.ok(clicks.gap < 1, JSON.stringify(clicks));
  await page.mouse.click(clicks.x, clicks.y);
  assert.equal(await page.evaluate(() => window.__systemUI.state.picked), "contact-a-training-1-3");
  const separate = await page.evaluate(() => {
    const map = document.querySelector("#map"), r = map.getBoundingClientRect();
    const m = window.__systemUI.state.markers.find(m => m.id === "contact-a-training-1-4");
    const x = r.left + m.x, y = r.top + m.y;
    return { x, y, unobstructed: document.elementFromPoint(x, y) === map };
  });
  assert.equal(separate.unobstructed, true, "The separately resolved contact has an unobstructed hit target.");
  await page.mouse.click(separate.x, separate.y);
  assert.equal(await page.evaluate(() => window.__systemUI.state.picked), "contact-a-training-1-4");

  const end = await page.evaluate(id => {
    const { state, render } = window.__systemUI, { view } = state;
    const { startTime, endTime } = view.turnReport;
    const fire = at => ({ type: "combat-fire", at, shipId: id, side: view.side });
    const damage = { type: "combat-module-destroyed", at: endTime, shipId: id, side: view.side };
    state.view = { ...view, preset: null, turnReport: { startTime, endTime, counts: { "combat-fire": 2 },
      ships: { [id]: { counts: { "combat-fire": 2 }, fireControl: { pulsesEmitted: 2 } } },
      notices: [damage], hardwareLoss: [{ shipIdAtStart: id, hpLost: 4.5 }] },
    events: [fire(startTime + 1), fire(startTime + 3), damage, { ...damage, type: "combat-kill", shipId: "b-foreign", side: "b" }] };
    render();
    return endTime;
  }, id);
  assert.match(await page.locator("#resolutionNote").textContent(), /2 pulses fired · −4\.5 HP/);
  await logButton.click();
  assert.match(await log.textContent(), /Laser fired \(×2\)/);
  assert.doesNotMatch(await log.textContent(), /Hull lost|b-foreign/);
  await log.getByRole("button", { name: /Hardware lost/ }).click();
  assert.equal(await page.evaluate(() => window.__systemUI.state.mapEpoch), end);
  assert.equal(await page.locator("#playbackReturnNow").isVisible(), true);
  assert.deepEqual(errors, []);
});

test("Weapons picker and readout distinguish delivered Standard solutions from coarse fixes and bearings", {
  skip: !chromium, timeout: 45000,
}, async t => {
  const { page, errors } = await openDrill(t);
  await page.waitForFunction(() => window.__systemUI?.state.view?.preset === "drill-shields-weapons-v1");
  const id = await page.evaluate(() => window.__systemUI.state.view.own.find(s => s.name === "Aegis").id);
  await findMapObject(page, id);
  await openShipTask(page, "weapons");
  await page.evaluate(id => {
    const { state, render } = window.__systemUI, { view } = state;
    const ship = view.own.find(s => s.id === id);
    const { x, y } = view.contacts.find(c => c.kind === "track");
    const base = { ownerId: id, side: "b", layer: ship.layer, kind: "track", vx: 0, vy: 0,
      deliveredAt: view.time, epoch: view.time, measurementEpoch: view.time, evidenceAge: 0 };
    const activeId = "contact-a-training-1-3";
    state.view = { ...view, own: view.own.map(s => s.id === id ? { ...s, contactPictureOwnerId: id } : s),
      contacts: [
        { ...base, id: activeId, x, y, channel: "targeter", positionSigma: .3,
          fireControl: { evaluatedAt: view.time, source: "own", contactId: activeId, eligible: true,
            estimatedHitProbability: .75, reasons: [] } },
        { ...base, id: "contact-a-training-1-4", x: x + 1, y, channel: "passive-cross-fix", positionSigma: 12.7 },
        { ...base, id: "contact-a-training-1-5", kind: "bearing", receiverX: ship.x, receiverY: ship.y,
          bearing: 0, bearingSigma: .01 },
        { ...base, id: "contact-a-training-1-6", x: x + 2, y, channel: "targeter", positionSigma: .6,
          fireControl: { evaluatedAt: view.time, source: "own", contactId: "contact-a-training-1-6", eligible: true,
            estimatedHitProbability: .008, probabilitySummary: { policy: "eliminate" }, reasons: [] } },
      ] };
    render();
  }, id);
  const grip = page.locator("#shipLaserTarget");
  const choose = async (text, evidence) => {
    await grip.click({ button: "right" });
    const option = page.getByRole("menuitem", { name: text });
    if (evidence) {
      await option.focus();
      assert.match(await page.locator('[role="menu"] .menu-detail').textContent(), evidence);
    }
    await option.click();
  };
  await choose(/^C4\b/, /Cross-fix.*12\.7 km.*<1% hit/i);
  if (process.env.CBEAMS_TURN2_SHOTS) {
    const shots = ".test-work/cbeams-pass-c";
    await fs.mkdir(shots, { recursive: true });
    await page.screenshot({ path: `${shots}/weapons-fix-warning.png` });
  }
  await choose(/^C3\b/, /Active fix.*0\.3 km/i);
  await choose(/^C6\b/, /Active fix.*0\.6 km/i);
  await choose(/^C5\b/, /Bearing.*no range/i);
  await choose(/^Auto$/);
  await page.waitForFunction(() => !window.__systemUI.state.previewing);
  const targets = await page.evaluate(() => window.__systemUI.state.groups.flatMap(g =>
    [g.systems?.laser?.targetId, ...Object.values(g.moduleMissions || {}).map(m => m?.targetId)].filter(Boolean)));
  assert.deepEqual(targets, [], "synthetic readout contacts never survive as staged designations");
  assert.deepEqual(errors, []);
});

test("Right-click Strike edits marker constraints on a direct flight and validates before acceptance", {
  skip: !chromium, timeout: 45000,
}, async t => {
  const { page, errors } = await openDrill(t);
  await page.waitForFunction(() => window.__systemUI?.state.view?.preset === "drill-shields-weapons-v1");
  const dart = await page.evaluate(() => window.__systemUI.state.view.own.find(s => s.name === "Dart").id);
  await findMapObject(page, dart);
  const point = await page.evaluate(() => {
    const { state } = window.__systemUI;
    const tracks = state.markers.filter(m => m.kind === "contact" && m.contact.kind === "track");
    const target = tracks.reduce((best, m) => !best || m.contact.positionSigma < best.contact.positionSigma ? m : best, null);
    const map = document.getElementById("map").getBoundingClientRect();
    return { x: target.x + map.left, y: target.y + map.top };
  });
  await page.mouse.click(point.x, point.y, { button: "right" });
  await page.getByRole("menuitem", { name: /^Strike\b/ }).click();
  await page.locator("#targetParameterValue").fill("120");
  await page.locator("#markerArmRange").fill("160");
  await page.locator("#markerFuse").fill("8");
  await page.locator("#markerFuse").press("Enter");
  await page.waitForFunction(() => !window.__systemUI.state.previewing);
  const command = await page.evaluate(id => {
    const { state } = window.__systemUI;
    return { plot: state.plot, flight: state.groups.find(g => g.shipIds.includes(id))?.flight };
  }, dart);
  assert.equal(command.plot, null);
  assert.ok(command.flight.contactId);
  assert.deepEqual(command.flight, { mode: "strike", contactId: command.flight.contactId, horizon: 120, armRange: 160, fuseRadius: 8 });
  const remain = page.locator("#continueRemaining");
  if (await remain.isVisible()) await remain.click();

  const gate = Promise.withResolvers(), arrived = Promise.withResolvers();
  await page.route("**/orders", async route => {
    arrived.resolve(route.request().postDataJSON().command);
    await gate.promise;
    await route.continue();
  }, { times: 1 });
  const reply = page.waitForResponse(r => r.url().endsWith("/orders") && r.request().method() === "POST");
  try {
    const roll = page.getByRole("button", { name: /^End Turn/ });
    await roll.click();
    const orders = await arrived.promise;
    assert.deepEqual(orders.groups.find(g => g.shipIds.includes(dart)).flight, command.flight);
    assert.equal(await page.locator("#roll").textContent(), "Validating…");
    assert.equal(await page.locator("#commitState").textContent(), "VALIDATING ORDERS");
  } finally { gate.resolve(); }
  const response = await reply;
  assert.ok(response.ok(), `${response.status()}: ${(await response.text()).slice(0, 1200)}`);
  await page.waitForFunction(() => !window.__systemUI.state.submitting && !window.__systemUI.state.busy);
  assert.notEqual(await page.locator("#roll").textContent(), "Validating…");
  assert.deepEqual(errors, []);
});
