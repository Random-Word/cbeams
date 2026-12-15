"use strict";
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const path = require("node:path");
const { once } = require("node:events");
const { randomUUID } = require("node:crypto");
const { createGameServer } = require("../game-server.cjs");
const { launch } = require("./helpers/browser.cjs");
const { bundle: patternBundle } = require("./fixtures/pattern-sortie.cjs");
let chromium;
try { ({ chromium } = require(process.env.PLAYWRIGHT || "playwright")); }
catch (error) { if (error.code !== "MODULE_NOT_FOUND") throw error; }

const output = path.resolve(".test-work/council-r5");
const viewport = { width: 1920, height: 1080 };

test("Council Round 5: seven scenarios at native 1920×1080", { skip: !chromium, timeout: 180_000 }, async t => {
  const scratch = path.join(path.dirname(output), `council-r5-match-${randomUUID()}`);
  const workshopCapability = "council-workshop-verification-fixture";
  let failNextSave = false;
  const server = createGameServer({ logDir: path.join(scratch, "logs"), backgroundResolution: true, patterns: { localWorkshop: true,
    profiles: [{ directory: path.join(scratch, "profile"), workshopCapability }] },
    saveFault(point) {
      if (failNextSave && point === "before-save") {
        failNextSave = false;
        throw new Error("Injected Council save failure");
      }
    } });
  let browser;
  t.after(async () => {
    try { await browser?.close(); await server.shutdown(); }
    finally { await fs.rm(scratch, { recursive: true, force: true }); }
  });
  await fs.mkdir(output, { recursive: true });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const url = `http://127.0.0.1:${server.address().port}`;
  const build = JSON.parse((await (await fetch(url + "/system.html")).text()).match(/window.CBEAMS_BUILD=(\{.*?\});/)[1]);
  browser = await launch({ chromium }, { headless: true });
  const metrics = { viewport: { ...viewport, deviceScaleFactor: 1 }, scenarios: {}, screenshots: [], pageErrors: [] };
  t.after(() => assert.deepEqual(metrics.pageErrors, []));
  let page, name;
  const current = () => metrics.scenarios[name] ??= { pointerSteps: 0, keyboardSteps: 0 };
  const task = label => {
    const scenario = current(), { pointerSteps, keyboardSteps } = scenario;
    return () => { (scenario.tasks ??= {})[label] = {
      pointerSteps: scenario.pointerSteps - pointerSteps, keyboardSteps: scenario.keyboardSteps - keyboardSteps,
    }; };
  };
  const hit = selector => page.locator(selector);
  const inspect = (fn, arg) => page.evaluate(fn, arg);
  const click = async (selector, options) => { current().pointerSteps++; await hit(selector).click(options); };
  const key = async (binding, target) => {
    current().keyboardSteps++;
    if (target) await hit(target).press(binding); else await page.keyboard.press(binding);
  };
  const type = async (target, value) => {
    await key("ControlOrMeta+a", target);
    current().keyboardSteps += [...value].length;
    await hit(target).pressSequentially(value);
  };
  const point = async (kind, id) => inspect(({ kind, id }) => {
    const r = document.querySelector("#map").getBoundingClientRect();
    const m = window.__systemUI.state.markers.find(m => m.kind === kind && (id == null || m.id === id));
    return m ? { x: m.x + r.left, y: m.y + r.top,
      ...(m.origin && { origin: { x: m.origin.x + r.left, y: m.origin.y + r.top } }) } : null;
  }, { kind, id });
  const pointer = async (point, options) => { assert.ok(point); current().pointerSteps++; await page.mouse.click(point.x, point.y, options); };
  const drag = async (from, to) => {
    assert.ok(from && to); current().pointerSteps++;
    await page.mouse.move(from.x, from.y); await page.mouse.down();
    await page.mouse.move(to.x, to.y, { steps: 7 }); await page.mouse.up();
  };
  const center = async selector => {
    const r = await hit(selector).first().boundingBox(); assert.ok(r, selector);
    return { x: r.x + r.width / 2, y: r.y + r.height / 2 };
  };
  const toolbarX = () => hit(".mapTools > button, .mapTools #mapOverlays button").evaluateAll(buttons =>
    Object.fromEntries(buttons.map(b => [b.id || b.dataset.mapOverlay, b.getBoundingClientRect().left])));
  const ready = (timeout = 7500) => page.waitForFunction(() => {
    const { state } = window.__systemUI;
    return !state.previewing && !state.standingPreviewing && !state.busy;
  }, undefined, { timeout });
  const hull = (name) => inspect(name => window.__systemUI.state.view.own.find(s => s.name === name).id, name);
  const bestContact = () => inspect(() => {
    const r = document.querySelector("#map").getBoundingClientRect();
    const track = window.__systemUI.state.markers.filter(m => m.kind === "contact" && m.contact.kind === "track")
      .sort((a, b) => a.contact.positionSigma - b.contact.positionSigma)[0];
    return track && { x: track.x + r.left, y: track.y + r.top };
  });
  const find = async (id, keyboard = true) => {
    if (keyboard) { await key("/", "#map"); await type("#quickFind", id); await key("Enter"); }
    else { await click("#openQuickFind"); await type("#quickFind", id);
      await click(`#quickFindResults [data-id="${id}"]`); }
  };
  const action = id => `[data-context-action="${id}"]`;
  const openFlight = async () => { await click("#shipFlight"); await ready(); };
  const draft = id => inspect(id => window.__systemUI.state.groups.find(g => g.shipIds.includes(id)), id);
  const create = async (budget, options) => {
    const response = await fetch(url + "/api/system/matches", { method: "POST",
      headers: { "Content-Type": "application/json", "X-Cbeams-Token": build.token },
      body: JSON.stringify({ seed: 1573, budget, controllers: { a: "external", b: "external" }, ...options }) });
    const result = await response.json();
    assert.equal(response.status, 201, JSON.stringify(result));
    return result;
  };
  const call = async (match, side, action, body) => {
    const response = await fetch(`${url}/api/system/matches/${match.matchId}${action ? `/${action}` : ""}`, {
      method: body ? "POST" : "GET", headers: { "Content-Type": "application/json", Authorization: `Bearer ${match.players[side].token}` },
      ...(body ? { body: JSON.stringify(body) } : {})
    });
    assert.equal(response.status, 200); return response.json();
  };
  async function open({ preset, match } = {}) {
    await page?.close();
    page = await browser.newPage({ viewport, deviceScaleFactor: 1, reducedMotion: "reduce" });
    page.setDefaultTimeout(7500);
    page.on("pageerror", error => metrics.pageErrors.push(error.stack));
    await page.addInitScript(() => {
      localStorage.setItem("cbeams-system-display", JSON.stringify({ autoPlayTurns: false }));
      localStorage.setItem("cbeams-adjutant-prefs", JSON.stringify({ autoSpeak: false, autoIntro: false }));
      const Worker = window.Worker;
      window.Worker = class extends Worker {
        constructor(...args) {
          super(...args);
          if (!String(args[0]).endsWith("/system-preview-worker.js")) return;
          this.addEventListener("message", e => {
            const fault = this.faults?.get(e.data.id);
            if (!fault || this.delivering) return;
            this.faults.delete(e.data.id);
            if (fault.hazard && e.data.ok) {
              const row = e.data.result.paths.find(p => p.id === fault.id);
              if (row) row.failure = { code: "PREDICTED_SURFACE_IMPACT", bodyId: fault.hazard, legIndex: 0 };
            }
            if (fault.delay) {
              e.stopImmediatePropagation();
              window.councilDelayed = true;
              setTimeout(() => {
                this.delivering = true;
                this.dispatchEvent(new MessageEvent("message", { data: e.data }));
                this.delivering = false; window.councilLateDelivered = true;
              }, fault.delay);
            }
          });
        }
        postMessage(data, ...args) {
          const fault = window.councilFault;
          if (fault && data.type === "preview" && data.body.command.groups.some(g => g.flight && g.shipIds.includes(fault.id))) {
            (this.faults ||= new Map()).set(data.id, fault);
            window.councilFault = null;
          }
          return super.postMessage(data, ...args);
        }
      };
    });
    const join = match ? Buffer.from(JSON.stringify({ matchId: match.matchId, side: "a", token: match.players.a.token })).toString("base64url") : "";
    await page.goto(`${url}/system.html${preset ? `?preset=${preset}` : ""}${join ? `#join=${join}` : ""}`);
    try {
      await page.waitForFunction(() => !!window.__systemUI?.state.view?.phase ||
        document.querySelector("#loadGameDialog").open || Boolean(document.querySelector("#setupError").textContent.trim()) ||
        Boolean(document.querySelector("#error").textContent.trim()));
    } catch (error) {
      const debug = await inspect(() => ({ ui: !!window.__systemUI, player: !!window.__systemUI?.state.player,
        build: !!window.CBEAMS_BUILD, fragment: !!location.hash, error: document.querySelector("#error")?.textContent,
        setup: document.querySelector("#setupError")?.textContent, visibility: document.visibilityState,
        scripts: [...document.scripts].filter(s => s.src).length }));
      throw new Error(`Council load timed out: ${JSON.stringify(debug)} ${JSON.stringify(metrics.pageErrors)}`, { cause: error });
    }
    assert.ok(await inspect(() => window.__systemUI?.state.view?.phase), await hit("body").innerText());
    await ready();
    await inspect(() => document.fonts.ready);
    if (await hit("#adjutantLog").isVisible()) await click("#adjutantCollapse");
    await hit("#adjutantTicker").waitFor({ state: "hidden" });
  }
  const boxes = () => inspect(() => {
    const ids = ["shipCommandStrip", "commitStrip", "planning", "deploy", "roll", "scale"];
    return Object.fromEntries(ids.map(id => {
      const el = document.getElementById(id);
      const { left, top, width, height, right, bottom } = el.getBoundingClientRect();
      return [id, el.checkVisibility({ visibilityProperty: true }) ? { left, top, width, height, right, bottom } : null];
    }));
  });
  const shot = async (file, keepPointer = false) => {
    await ready(); if (!keepPointer) await page.mouse.move(1280, 100);
    const png = await page.screenshot({ path: path.join(output, `${file}.png`), animations: "disabled" });
    assert.deepEqual([png.readUInt32BE(16), png.readUInt32BE(20)], [viewport.width, viewport.height]);
    metrics.screenshots.push(`${file}.png`);
    const geometry = await inspect(() => {
      const { state, transform } = window.__systemUI, map = document.querySelector("#map").getBoundingClientRect(), selected = state.selected;
      const rect = el => el.getBoundingClientRect().toJSON();
      const visible = el => el.checkVisibility({ visibilityProperty: true }) && rect(el).width > 0 && rect(el).height > 0;
      const panels = [...document.querySelectorAll(
        "[data-hud-obstacle],#status,#scale,#fleetBuilder .assembly-field,#fleetBuilder .assembly-modules,#adjutantBar"
      )].filter(visible).map(rect);
      const xs = [...new Set(panels.flatMap(p => [Math.max(0, p.left), Math.min(innerWidth, p.right)]))].sort((a, b) => a - b);
      let area = 0;
      for (let i = 1; i < xs.length; i++) {
        let last = 0, h = 0;
        const rows = panels.filter(p => p.left < xs[i] && p.right > xs[i - 1]).sort((a, b) => a.top - b.top);
        for (const p of rows) { h += Math.max(0, Math.min(innerHeight, p.bottom) - Math.max(last, p.top)); last = Math.max(last, p.bottom); }
        area += h * (xs[i] - xs[i - 1]);
      }
      const socket = document.getElementById("planning"), socketBox = visible(socket) ? rect(socket) : null;
      const hullRects = state.markers.filter(m => m.kind === "ship" && selected.has(m.id)).map(m =>
        ({ left: m.x + map.left - 13, right: m.x + map.left + 13, top: m.y + map.top - 13, bottom: m.y + map.top + 13 }));
      const screen = world => { const pt = transform().point(world); return { x: pt.x + map.left, y: pt.y + map.top }; };
      const route = (state.mapEpoch === null ? state.paths || [] : []).filter(p => selected.has(p.id)).flatMap(path =>
        path.points.flatMap((p, i) => {
          const q = path.points[i - 1];
          return q && p.layer === state.layer && q.layer === state.layer && p.segment === q.segment ? [[screen(q), screen(p)]] : [];
        }));
      const hullNames = (state.timeView && state.mapEpoch !== null ? state.timeView.own : state.view.own).map(s => s.name);
      const labels = state.labelBounds.filter(b => hullNames.some(n => b.text === n || b.text.startsWith(`${n} ·`)));
      const overlays = state.labelBounds.map(b => ({ name: b.text, left: map.left + b.x - 2, right: map.left + b.x + b.w + 2,
        top: map.top + b.y - 1, bottom: map.top + b.y + b.h + 1 }));
      for (const el of document.querySelectorAll(
        "#shipCommandStrip,#planning,#burnAnnotation,#orderConfirmPill,#laserTetherReadout,#targetParameter,.adjutant-control-ping > span,.map-ping-tag,[role=tooltip]"
      )) if (visible(el)) overlays.push({ ...rect(el), name: el.id || el.textContent });
      const handles = [...document.querySelectorAll(
        "#burnStartGrip,#routeHazards > button,#moduleArcHandles > button,#formationMapSlots > button"
      )].filter(visible).map(el => ({ ...rect(el), name: el.id || el.getAttribute("aria-label") }));
      for (const m of state.markers) {
        if (m.otherLayer || !["burn", "leg-start", "leg-vector", "leg-end", "strike-axis", "strike-gate", "target-handle"].includes(m.kind)) continue;
        const x = map.left + m.x, y = map.top + m.y, r = m.radius ?? 8;
        handles.push({ name: m.kind, left: x - r, right: x + r, top: y - r, bottom: y + r });
      }
      const areaBetween = (a, b) => Math.max(0, Math.min(a.right, b.right) - Math.max(a.left, b.left)) *
        Math.max(0, Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top));
      const protectedPanels = [...document.querySelectorAll(
        "#planning, #formationEditor, #timeScrubber, #commitStrip, #playbackBanner, #tutorialCard, #adjutantDock"
      )].filter(visible).map(el => ({ ...rect(el), name: el.id }));
      const mapObjects = state.markers.filter(m => !m.otherLayer && ["gateway", "contact", "body"].includes(m.kind) &&
        m.x >= 0 && m.x <= map.width && m.y >= 0 && m.y <= map.height).map(m => ({
        name: m.name || m.kind, left: map.left + m.x - 5, right: map.left + m.x + 5,
        top: map.top + m.y - 5, bottom: map.top + m.y + 5
      }));
      mapObjects.push(...state.labelBounds.flatMap((b, i) => b.objectKind || b.contactId ? [overlays[i]] : []));
      const mapObjectOcclusions = mapObjects.flatMap(obj => protectedPanels.filter(panel => areaBetween(obj, panel) > .25)
        .map(panel => [obj.name, panel.name]));
      const unintendedOverlaps = overlays.flatMap((a, i) => [...overlays.slice(i + 1), ...handles]
        .filter(b => areaBetween(a, b) > .25).map(b => [a.name, b.name]));
      const hullOcclusionPx2 = overlays.reduce((n, o) => n + hullRects.reduce((sum, h) => sum + areaBetween(o, h), 0), 0);
      const routeIntersections = overlays.filter(o => route.some(([a, b]) => TacticalUI.segmentIntersectsRect(a, b, o, 0))).map(o => o.name);
      const prose = [...document.querySelectorAll("#planning p,#deployment p,.mapTools p,#layerStack p,#adjutantLog p")].filter(visible)
        .filter(el => !el.matches('[role=alert],[role=status],.field-error,.event-gap,#budget')).map(el => el.textContent.trim()).filter(Boolean);
      const strip = document.getElementById("shipCommandStrip"), stripBox = rect(strip);
      const commandSlots = visible(strip) ? [...strip.querySelectorAll(":scope > button")].map(el => {
        const { left, top, width, height } = rect(el);
        return [el.id, { left: left - stripBox.left, top: top - stripBox.top, width, height }];
      }) : [];
      const clippedControls = [...document.querySelectorAll(".mapTools button,#layerStrips button,#openLayerDetails,#commitStrip button,#deploy")]
        .filter(visible).filter(el => {
          const r = rect(el);
          return r.left < 0 || r.top < 0 || r.right > innerWidth || r.bottom > innerHeight;
        }).map(el => el.id || el.getAttribute("aria-label"));
      const coveredObjects = mapObjectOcclusions.length ? { camera: state.camera, panels: protectedPanels,
        objects: mapObjects.filter(obj => mapObjectOcclusions.some(([name]) => name === obj.name)) } : null;
      return { occupiedAreaPercent: area / (innerWidth * innerHeight) * 100, socket: socketBox,
        socketInternalScroll: socketBox && [socket, socket.querySelector(".planner-body")]
          .some(el => el.scrollHeight > el.clientHeight + 1),
        hullRects, hullOcclusionPx2, routeIntersections, unintendedOverlaps, mapObjectOcclusions, coveredObjects, prose,
        overlappingHullLabels: labels.reduce((sum, a, i) => sum + labels.slice(i + 1).filter(b =>
          a.x < b.x + b.w && a.x + a.w > b.x && a.y < b.y + b.h && a.y + a.h > b.y).length, 0),
        duplicateHullLabels: labels.length - new Set(labels.map(b => b.text)).size,
        overflow: document.documentElement.scrollWidth > innerWidth, visiblePanels: panels.length, commandSlots, clippedControls };
    });
    geometry.routeOcclusionPx2 = geometry.routeIntersections.length ? null : 0;
    geometry.visibleExplanatoryProse = geometry.prose.length;
    assert.equal(geometry.overflow, false, file);
    assert.deepEqual(geometry.clippedControls, [], `${file}: clipped fixed HUD controls`);
    assert.equal(geometry.overlappingHullLabels, 0, file);
    assert.equal(geometry.duplicateHullLabels, 0, file);
    assert.deepEqual(geometry.unintendedOverlaps, [], `${file}: unintended overlaps ${JSON.stringify(geometry.unintendedOverlaps)}`);
    assert.deepEqual(geometry.mapObjectOcclusions, [], `${file}: map objects covered by panels: ${JSON.stringify(geometry.coveredObjects)}`);
    assert.equal(geometry.hullOcclusionPx2, 0, `${file}: selected hull occlusion`);
    assert.deepEqual(geometry.routeIntersections, [], `${file}: route intersections ${JSON.stringify(geometry.routeIntersections)}`);
    if (geometry.socket) assert.equal(geometry.socketInternalScroll, false, `${file}: socket scrolls internally`);
    assert.equal(geometry.visibleExplanatoryProse, 0, `${file}: ${geometry.prose.join(" | ")}`);
    const slots = await boxes();
    assert.ok(slots.scale, `${file}: visible map scale`);
    assert.equal(viewport.width - slots.scale.right, 10, `${file}: map scale right margin`);
    assert.equal(viewport.height - slots.scale.bottom, 125, `${file}: map scale bottom margin`);
    if (slots.planning) {
      const { planning, shipCommandStrip: strip } = slots;
      const above = planning.bottom < strip.top;
      const gapPx = above ? strip.top - planning.bottom : planning.top - strip.bottom;
      const left = Math.min(strip.left, viewport.width - 12 - planning.width);
      assert.equal(planning.left, left, `${file}: socket left edge`);
      assert.equal(gapPx, 8, `${file}: socket gap`);
      geometry.socketDock = { side: above ? "above" : "below", gapPx, xDeltaPx: planning.left - strip.left };
    }
    current()[file] = { ...geometry, slots };
  };

  name = "S1";
  const bundle = patternBundle({ cheap: true });
  bundle.roles[1].kit[0].count = 1;
  const shape = bundle.nodes[0].formations[0];
  shape.frame = { kind: "leadVelocity" };
  shape.zone = { kind: "disc", radiusKm: 1800 };
  for (const [i, slot] of shape.slots.entries())
    Object.assign(slot, { forwardKm: i < 2 ? 1100 : -1100, lateralKm: i % 2 ? -1350 : 1350 });
  const imported = await fetch(url + "/api/patterns/import", { method: "POST",
    headers: { Authorization: `Bearer ${workshopCapability}`, "Content-Type": "application/json" }, body: JSON.stringify(bundle) });
  assert.ok(imported.ok, await imported.text());
  const match = await create(125, { patternSorties: true });
  await open({ match });
  const plan = () => inspect(() => JSON.stringify(window.__systemUI.state.plan.ships));
  const initial = await plan();
  const doctrineSteps = task("purchase, direct doctrine load and Undo");
  await click('[data-vessel="a-1"]');
  assert.equal(await hit("#fleetBuilder .rail-units:visible").innerText(), "km/s²");
  assert.equal(await hit("#fleetBuilder .accel-unit:visible").count(), 0);
  assert.match(await hit('#fleetBuilder [data-vessel="a-1"] .ship-acceleration').innerText(), /^\d+\.\d+$/);
  await shot("s1-assembly");
  const assemblyTools = await toolbarX();
  assert.equal(await hit("#boxSelect").getAttribute("aria-disabled"), "true");
  const buy = task("buy module");
  await drag(await center('[data-palette="warhead"]'), await center('[data-vessel="a-1"]'));
  buy();
  const edited = await plan();
  assert.notEqual(edited, initial);
  assert.match(await hit("#deploy").getAttribute("aria-description"), /excess point/);
  const refund = task("refund module");
  await drag(await center('#fleetBuilder [data-cluster="a-1"] [data-module="warhead"]'), await center('[data-refund]'));
  refund();
  assert.equal(await inspect(() => window.__systemUI.state.plan.ships.find(s => s.id === "a-1").modules.warhead || 0), 0);
  assert.doesNotMatch(await hit("#deploy").getAttribute("aria-description") || "", /excess point/);
  await key("Enter", "#undoFleet");
  assert.equal(await plan(), edited);
  const savedPlan = await inspect(() => {
    const ui = window.__systemUI, { state } = ui;
    const saved = structuredClone(state.plan);
    state.arrivalGroups.push({ ...state.arrivalGroups[0], id: "G-invalid", entryBearing: state.view.arrival.bearing + Math.PI / 2 });
    const [a, b] = state.plan.ships;
    Object.assign(b, { arrivalGroup: a.arrivalGroup, offset: a.offset });
    ui.render();
    return saved;
  });
  assert.equal(await hit("#deploy").getAttribute("aria-disabled"), "true");
  const blockers = await hit("#deploy").getAttribute("aria-description");
  for (const reason of [/excess point/, /empty/, /outside the public entry arc/, /overlap/]) assert.match(blockers, reason);
  await inspect(plan => {
    const ui = window.__systemUI;
    ui.state.plan = plan; ui.state.arrivalGroups = plan.arrivalGroups;
    ui.render();
  }, savedPlan);
  await click("#assemblyDoctrine-combobox");
  const doctrine = '[role="listbox"]:visible [role="option"]:not([aria-disabled="true"])';
  assert.match(await hit(doctrine).first().textContent(), /125 pts/);
  await key("ArrowDown", "#assemblyDoctrine-combobox");
  assert.equal(await plan(), edited);
  current().pointerSteps++; await hit(doctrine).last().click();
  assert.notEqual(await plan(), edited);
  await key("Enter", "#undoFleet");
  assert.equal(await plan(), edited);
  await key("Enter", "#undoFleet");
  assert.equal(await plan(), initial);
  doctrineSteps();
  const formationSteps = task("stage, focus and clear deployment formation");
  await click('[data-vessel="a-1"]');
  await click("#patternKit > summary");
  await click('#kitFormationRow [data-formation="box"]');
  assert.match(await hit("#kitReadout").textContent(), /\b0 pts\b/);
  assert.equal(await hit("#focusDeployFormed").isVisible(), false);
  await click("#deployFormed");
  assert.match(await hit("#kitReadout").textContent(), /Staged/);
  await key("Enter", "#focusDeployFormed");
  await click("#removeDeployFormed");
  assert.equal(await hit("#focusDeployFormed").isVisible(), false);
  await click("#closePatternKit");
  formationSteps();
  const vectorSteps = task("fit and clamp arrival vector");
  await click("#fitSelection");
  const course = await point("course");
  assert.ok(course?.origin, "the arrival vector has a visible drag grip");
  const dx = course.x - course.origin.x, dy = course.y - course.origin.y, scale = 200 / Math.hypot(dx, dy);
  await drag(course, { x: course.origin.x + dx * scale, y: course.origin.y + dy * scale });
  const vector = await inspect(() => window.__systemUI.state.plan);
  assert.equal(vector.speed, 600, "dragging beyond the speed scale clamps the arrival vector");
  await click("#fit");
  const entry = await point("arrival-entry");
  const beyondArc = await inspect(() => {
    const { state, transform } = window.__systemUI, { origin, bearing, radius } = state.view.arrival, t = transform();
    const angle = bearing + Math.PI / 2, range = Math.min(radius || Infinity, 160 / t.scale);
    return t.point({ x: (origin?.x || 0) + range * Math.cos(angle), y: (origin?.y || 0) + range * Math.sin(angle) });
  });
  await drag(entry, beyondArc);
  const arc = await inspect(() => {
    const { state } = window.__systemUI;
    return state.arrivalGroups[0].entryBearing - state.view.arrival.bearing;
  });
  assert.ok(Math.abs(arc - Math.PI / 4) < 1e-8, `arrival entry was not clamped to the public arc: ${arc}`);
  await click("#fitSelection");
  vectorSteps();
  const deploySteps = task("load doctrine, adjust arrival and deploy");
  await click("#assemblyDoctrine-combobox");
  current().pointerSteps++; await hit(doctrine).last().click();
  const finalCourse = await point("course");
  await drag(finalCourse, { x: finalCourse.x + 10, y: finalCourse.y + 24 });
  await hit('#deploy[aria-disabled="false"]').waitFor();
  const deploy = (await boxes()).deploy;
  const opponent = await call(match, "b"); await call(match, "b", "deploy", { plan: opponent.plan });
  await click("#deploy");
  await page.waitForFunction(() => window.__systemUI.state.view.phase === "planning");
  assert.deepEqual((await boxes()).roll, deploy);
  assert.equal(await inspect(() => window.__systemUI.state.view.submitted), false);
  deploySteps();
  assert.equal(current().tasks["load doctrine, adjust arrival and deploy"].pointerSteps, 4);
  assert.equal(current().tasks["buy module"].pointerSteps, 1);
  assert.equal(current().tasks["refund module"].pointerSteps, 1);

  name = "S2";
  await hit("#adjutantTicker").waitFor({ state: "hidden" });
  await pointer({ x: 1500, y: 450 });
  assert.equal(await hit("#shipCommandStrip").isVisible(), false);
  assert.match(await hit("#phaseReadout").innerText(), /Planning · paused/);
  assert.match(await hit("#awaitingOrders").innerText(), /^\d+ awaiting/);
  assert.equal(await hit("#timeReadout").innerText(), "NOW");
  assert.equal(await hit("#timeReadout").evaluate(el => getComputedStyle(el).whiteSpace), "nowrap");
  const planningTools = await toolbarX();
  assert.deepEqual(planningTools, assemblyTools, "planning toolbar must keep the same slots as assembly");
  metrics.toolbarTransition = { assembly: assemblyTools, planning: planningTools, maxXShiftPx: 0 };
  assert.equal(await hit("#boxSelect").getAttribute("aria-disabled"), "false");
  await shot("s2-planning-empty");
  assert.ok(current()["s2-planning-empty"].occupiedAreaPercent <= 5, JSON.stringify(current()["s2-planning-empty"]));
  assert.match(await hit("#scale").innerText(), /^[\d,.]+ km$/);
  const clusterLabel = await inspect(() => {
    const r = document.querySelector("#map").getBoundingClientRect();
    const row = window.__systemUI.state.labelBounds.find(b => b.hullId && / \+\d+$/.test(b.text));
    return row && { id: row.hullId, x: r.left + row.x + row.w / 2, y: r.top + row.y + row.h / 2 };
  });
  assert.ok(clusterLabel, "dense unselected hulls use a selectable lead +N label");
  await pointer(clusterLabel);
  assert.deepEqual(await inspect(() => [...window.__systemUI.state.selected]), [clusterLabel.id]);
  assert.equal(await inspect(id => window.__systemUI.state.labelBounds.some(b => b.hullId === id && / \+\d+$/.test(b.text)), clusterLabel.id), false);
  await open({ preset: "drill-nav-regroup-v1" });
  const pathfinder = await hull("Pathfinder"), tender = await hull("Tender");
  await click('[data-map-overlay="paths"]');
  await pointer(await point("ship", pathfinder));
  const flightSteps = task("aim and time two burns by direct manipulation");
  const changeDuration = async (index, seconds) => {
    const legs = (await draft(pathfinder)).flight.legs, before = legs[index].duration;
    const time = legs.slice(0, index).reduce((sum, leg) => sum + leg.duration, 0) + seconds;
    const span = await inspect(({ id, index, time }) => {
      const { state, transform } = window.__systemUI;
      const elapsed = state.view.time + time;
      const marker = state.markers.find(m => m.kind === "leg-end" && m.index === index);
      const points = state.paths.find(p => p.id === id).points;
      const i = points.findIndex(p => p.time >= elapsed);
      if (!marker || i <= 0) return null;
      const a = points[i - 1], b = points[i], f = (elapsed - a.time) / (b.time - a.time);
      const q = transform().point({ x: a.x + f * (b.x - a.x), y: a.y + f * (b.y - a.y) });
      const rect = document.querySelector("#map").getBoundingClientRect();
      const toScreen = p => ({ x: p.x + rect.left, y: p.y + rect.top });
      const from = toScreen(marker), origin = document.elementFromPoint(from.x, from.y);
      return { from, to: toScreen(q),
        originElement: `${origin?.nodeName}.${origin?.getAttribute("class")} #${origin?.closest("[id]")?.id}` };
    }, { id: pathfinder, index, time });
    assert.ok(span, `burn ${index + 1} has a reachable duration handle`);
    await drag(span.from, span.to);
    await ready();
    const after = (await draft(pathfinder)).flight.legs[index].duration;
    assert.ok(Math.abs(after - seconds) < 1 && after !== before,
      `burn ${index + 1} duration ${before} → ${after} s (wanted ${seconds}); ${JSON.stringify(span)}`);
    (current().durationDrags ??= []).push({ leg: index + 1, before, after });
  };
  const burnDrag = async (from, dx, dy) => {
    const modifier = process.platform === "darwin" ? "Meta" : "Control";
    await page.keyboard.down(modifier);
    try { await drag(from, { x: from.x + dx, y: from.y + dy }); }
    finally { await page.keyboard.up(modifier); }
  };
  assert.equal(await hit("#burnStartGrip").isVisible(), false);
  const origin = await point("ship", pathfinder);
  await burnDrag(origin, 110, -44);
  await ready();
  assert.ok((await draft(pathfinder)).flight);
  await changeDuration(0, 40);
  const coast = await inspect(id => {
    const map = document.querySelector("#map"), r = map.getBoundingClientRect();
    const { state, transform } = window.__systemUI, t = transform();
    return state.paths.find(p => p.id === id).points
      .filter(p => p.time > state.view.time + 45 && p.time < state.view.time + 100 && p.layer === state.layer)
      .map(p => ({ time: p.time, ...t.point(p) }))
      .filter(p => state.markers.every(m => Math.hypot(m.x - p.x, m.y - p.y) > m.radius + 3))
      .map(p => ({ time: p.time, x: r.left + p.x, y: r.top + p.y }))
      .find(p => document.elementFromPoint(p.x, p.y) === map);
  }, pathfinder);
  assert.ok(coast, "a forecast coast point is available for Ctrl/Cmd-drag");
  await burnDrag(coast, 24, 88);
  await ready();
  const coastLeg = (await draft(pathfinder)).flight.legs[1];
  assert.equal(coastLeg.mode, "coast");
  assert.ok(coastLeg.duration > 0);
  await changeDuration(2, 45);
  flightSteps();
  assert.deepEqual(current().tasks["aim and time two burns by direct manipulation"], { pointerSteps: 4, keyboardSteps: 0 });
  const burns = (await draft(pathfinder)).flight.legs.filter(l => l.mode === "burn");
  assert.equal(burns.length, 2);
  assert.notEqual(burns[0].heading, burns[1].heading);
  assert.notEqual(burns[0].power, burns[1].power);
  assert.equal(burns[0].power, 0.911, "ship-origin drag commits thrust at 0.1% precision");
  assert.ok(Math.abs(burns[1].power - 0.702) <= 0.01, "coast-origin drag aims from the forecast point");
  assert.ok(burns.every(b => b.duration > 0));
  assert.ok(await inspect(id => window.__systemUI.state.paths.find(p => p.id === id)?.points.length > 2, pathfinder));
  await page.mouse.move(1280, 100);
  await inspect(() => window.__systemUI.draw());
  const strip = (await boxes()).shipCommandStrip;
  const dockContext = () => inspect(() => {
    const { state } = window.__systemUI, { width, height } = document.querySelector("#map").getBoundingClientRect();
    return { drawerKey: state.drawerKey, camera: state.camera, layer: state.layer, width, height };
  });
  const beforeDock = await dockContext();
  const opener = task("open Flight");
  const flightSlot = await hit("#shipFlight").boundingBox();
  assert.deepEqual([flightSlot.width, flightSlot.height], [30, 30]);
  await openFlight();
  opener();
  assert.deepEqual(burns.map(b => b.duration), current().durationDrags.map(d => d.after));
  assert.equal(await hit("#flightLegs [data-leg]:visible").count(), 3);
  assert.equal(await hit("#planning .socket-heading #closeSocket").isVisible(), true);
  assert.equal(await hit("#closePlot").getAttribute("aria-label"), "Exit sequence editing; keep draft");
  assert.notEqual(await hit("#closePlot path").getAttribute("d"), await hit("#closeSocket path").getAttribute("d"),
    "only the socket header uses the close glyph");
  assert.equal(Number(await hit("#mapBurnPower").inputValue()), Math.round(burns[1].power * 1000) / 10);
  assert.equal(await hit("#burnAnnotation").isVisible(), false);
  assert.doesNotMatch(await hit("#planning").innerText(), /Burn span|Leg precision|coasts after|Collision avoidance ·/i);
  for (const id of ["collisionAvoidance", "flightEmergency"]) {
    assert.equal(await hit(`#${id}`).isVisible(), true);
    assert.match(await hit(`#${id}`).getAttribute("aria-pressed"), /^(true|false)$/);
  }
  assert.equal(await hit(".time-controls #forecastHorizon").count(), 1);
  assert.equal(await hit('[data-map-overlay="paths"]').getAttribute("aria-pressed"), "false");
  await shot("s2-flight-burn");
  const flight = current()["s2-flight-burn"];
  assert.ok(flight.socket.width <= 290 && flight.socket.height <= 350);
  assert.equal(flight.socketInternalScroll, false);
  assert.equal(flight.hullOcclusionPx2, 0);
  assert.equal(flight.routeOcclusionPx2, 0);
  current().socketStripDelta = Object.fromEntries(["left", "top", "width", "height"].map(k => [k, Math.abs(strip[k] - flight.slots.shipCommandStrip[k])]));
  assert.deepEqual(current().socketStripDelta, { left: 0, top: 0, width: 0, height: 0 },
    JSON.stringify({ beforeDock, afterDock: await dockContext(), before: strip, after: flight.slots.shipCommandStrip }));
  assert.equal(current().tasks["open Flight"].pointerSteps, 1);
  await hit("#map").focus();
  const keyboardFlight = task("select a hull and stage two burns using only keys");
  await key("/");
  assert.equal(await hit("#quickFind").evaluate(el => el === document.activeElement), true);
  for (const letter of "Tender") await key(letter);
  await key("Enter");
  assert.deepEqual(await inspect(() => [...window.__systemUI.state.selected]), [tender]);
  await key("n"); await ready();
  await key("n"); await ready();
  assert.equal((await draft(tender)).flight.legs.filter(l => l.mode === "burn").length, 2);
  keyboardFlight();
  assert.deepEqual(current().tasks["select a hull and stage two burns using only keys"], { pointerSteps: 0, keyboardSteps: 10 });

  name = "S5";
  await find(tender);
  const regroupSteps = task("open Regroup, bundle-select three chips, split and select child");
  await click("#shipRegroup");
  const cluster = `#regroupClusters [data-cluster="${tender}"]`;
  const drive = `${cluster} [data-module="drive"]`, sensor = `${cluster} [data-module="sensor"]`, bundleStart = await center(`${drive} >> nth=2`);
  const bundleEnd = await center(sensor);
  await page.keyboard.down("Shift"); current().keyboardSteps++;
  try { await drag(bundleStart, { x: bundleEnd.x, y: bundleEnd.y + 1 }); }
  finally { await page.keyboard.up("Shift"); }
  assert.equal(await hit(`${cluster} [data-physical-id][aria-pressed=true]`).count(), 3);
  await shot("s5-regroup-socket");
  await drag(bundleStart, await center("#regroupClusters .new-cluster"));
  await ready();
  const split = await inspect(() => window.__systemUI.state.reconfigure[0]);
  assert.equal(split.moduleIds.length, 3);
  await click(`#regroupClusters [data-vessel="${split.childId}"]`);
  assert.deepEqual(await inspect(() => [...window.__systemUI.state.selected]), [split.childId]);
  regroupSteps();
  assert.equal(current().tasks["open Regroup, bundle-select three chips, split and select child"].pointerSteps, 4);
  const burn = async id => { await find(id); await key("n", "#map"); await ready(); assert.ok((await draft(id)).flight); };
  await burn(tender); await burn(split.childId);
  const draftedFamily = [await draft(tender), await draft(split.childId)];
  await find(pathfinder); await openFlight();
  assert.match(await hit("#mapBurnPower").inputValue(), /^\d+(?:\.\d)?$/);
  assert.doesNotMatch(await hit("#planning").innerText(), /Tender|Detached|Separate modules/);
  assert.doesNotMatch((await hit(".map-ping-tag:visible,.adjutant-control-ping > span:visible").allTextContents()).join(" "),
    /Separate modules next/);
  await shot("s5-regroup-split-and-pathfinder");
  await find(tender); await key("g", "#map");
  assert.deepEqual([await draft(tender), await draft(split.childId)], draftedFamily);

  name = "S7";
  const hazardSteps = task("reject illegal edit, outwait stale preview and open persistent hazard");
  await find(pathfinder); await openFlight();
  const input = "#mapBurnPower", beforeRejected = await draft(pathfinder);
  const intactPower = await hit(input).inputValue();
  await hit(input).fill("101");
  assert.equal(await hit(input).getAttribute("aria-invalid"), "true");
  assert.deepEqual(await draft(pathfinder), beforeRejected);
  await hit("#mapBurnError").waitFor();
  assert.equal(await hit("#mapBurnError").textContent(), "101% rejected · enter 0–100");
  assert.equal(await hit("#orderConfirmPill[data-rejected]").isVisible(), false);
  assert.equal(await hit(".adjutant-control-ping.is-tutorial:visible").count(), 0);
  await shot("s7-rejection-toast");
  await key("Tab", input);
  assert.equal(await hit("#mapBurnError").isVisible(), false);
  assert.equal(await hit(input).inputValue(), intactPower);
  await inspect(id => { window.councilFault = { id, delay: 1200 }; }, pathfinder);
  await hit(input).fill("31");
  await page.waitForFunction(() => window.councilDelayed);
  await hit(input).fill("47");
  await ready();
  const newer = await draft(pathfinder);
  await page.waitForFunction(() => window.councilLateDelivered);
  assert.deepEqual(await draft(pathfinder), newer);
  assert.ok(JSON.stringify(newer).includes('"power":0.47'));
  await inspect(id => { window.councilFault = { id, hazard: "planet-1" }; }, pathfinder);
  await hit(input).fill("53");
  await ready();
  const hazard = "#routeHazards button";
  await hit(hazard).first().waitFor();
  await click(`${hazard}[data-hull="${pathfinder}"]`);
  assert.equal(await hit("#planning").isVisible(), true);
  assert.equal(await hit(`${hazard}[data-hull="${pathfinder}"]`).isVisible(), true);
  assert.equal(await hit('#flightLegs [data-leg="0"][data-route-hazard]').count(), 1);
  assert.equal(await hit(".socket-hazard output").innerText(), "Impact · Ember");
  assert.equal(await hit(".socket-hazard output").evaluate(el => getComputedStyle(el).whiteSpace), "nowrap");
  assert.equal(await hit(".adjutant-control-ping.is-tutorial:visible").count(), 0);
  await shot("s7-hazard-flight");
  hazardSteps();

  name = "S3";
  await open({ preset: "drill-shields-weapons-v1" });
  const aegis = await hull("Aegis"), dart = await hull("Dart");
  await pointer(await point("ship", aegis));
  const policy = task("toggle laser policy");
  await click("#shipLaserPolicy");
  await hit("#laserPickStatus").waitFor();
  await pointer(await bestContact());
  assert.equal((await draft(aegis)).systems.laser.firePolicy, "eliminate");
  policy();
  const sync = task("sync shields to lasers");
  assert.equal(await hit("#shipShieldSync").getAttribute("aria-pressed"), "true");
  await click("#shipShieldSync");
  sync();
  const weapons = task("toggle weapons posture");
  await click("#shipWeapons");
  weapons();
  await ready();
  assert.ok((await draft(aegis)).systems.laser.targetId);
  await find(dart);
  const coordinated = task("stage coordinated strike from delivered contact");
  await pointer(await bestContact(), { button: "right" });
  await click(action("coordinated-strike"));
  await hit('#strikeEditor [data-strike="stage"][aria-disabled=false]').waitFor();
  await click('#strikeEditor [data-strike="stage"]');
  await page.waitForFunction(() => window.__systemUI.state.strikeStaged?.kind === "strike");
  coordinated();
  assert.equal(current().tasks["stage coordinated strike from delivered contact"].pointerSteps, 3);
  await key("Escape");
  const direct = task("stage direct strike");
  await pointer(await bestContact(), { button: "right" });
  await click(action("strike"));
  assert.equal((await draft(dart)).flight.mode, "strike");
  direct();
  assert.equal(current().tasks["stage direct strike"].pointerSteps, 2);
  assert.equal(current().tasks["toggle laser policy"].pointerSteps, 2);
  for (const label of ["sync shields to lasers", "toggle weapons posture"])
    assert.equal(current().tasks[label].pointerSteps, 1);
  await ready(40_000);
  await hit("#targetParameter").waitFor();
  assert.equal(await hit("#targetParameterLabel").innerText(), "Horizon (s)");
  assert.match(await hit("#forecastHorizon-combobox").innerText(), /6 h/);
  const strikeDraft = await draft(dart);
  await pointer(await point("ship", aegis));
  assert.equal(await hit("#targetParameter").isVisible(), false);
  assert.deepEqual(await draft(dart), strikeDraft);
  const gripPoint = await center("#shipLaserTarget"), targetPoint = await bestContact();
  await page.mouse.move(gripPoint.x, gripPoint.y);
  assert.match(await hit("#instrument-tip").innerText(), /Target · Click \(D\) then pick on map, or drag to contact/);
  assert.doesNotMatch(await hit("#instrument-tip").innerText(), /Contact ID|fix|% hit|contact-/i);
  await page.mouse.move(gripPoint.x, gripPoint.y); await page.mouse.down(); current().pointerSteps++;
  assert.equal(await hit("#instrument-tip").isVisible(), false);
  await page.mouse.move(targetPoint.x, targetPoint.y, { steps: 7 });
  await hit("#laserTetherReadout").waitFor();
  assert.match(await hit("#laserTetherReadout").innerText(), /C\S+ · Active fix ±[\d.]+ km · [~<]\d+% hit/);
  assert.equal(await hit(".adjutant-control-ping.is-tutorial:visible").count(), 0);
  await shot("s3-combat-strike", true);
  await page.mouse.up();

  name = "S4";
  await open({ preset: "drill-blockade-v1" });
  const courier = await hull("Courier");
  await pointer(await point("ship", courier));
  const ewSteps = task("open EW and directly project a band");
  await click("#shipEw");
  const band = '[data-band-task="drive"][data-band-action="project"]';
  assert.equal(await draft(courier), undefined);
  await click(band);
  await ready();
  assert.ok((await draft(courier)).systems.deceiver.projectBands.includes("drive"));
  assert.equal(await hit(band).getAttribute("aria-pressed"), "true");
  assert.equal(await hit('[data-band-task="drive"][data-band-action="conceal"]').getAttribute("aria-pressed"), "false");
  assert.equal(await hit("[data-band-action=project]").count(), 7);
  assert.equal(await hit("#effect-combobox").innerText(), "Band deception");
  assert.equal(await hit("#deceiverHardware-combobox").innerText(), "Whole ship (2)");
  assert.deepEqual((await hit("#bandTaskChips > span").allTextContents()).slice(0, 3), ["Band", "Conceal", "Project"]);
  for (const size of await hit("[data-band-action]").evaluateAll(nodes => nodes.map(n => [n.offsetWidth, n.offsetHeight])))
    assert.ok(size.every(n => n >= 28), `band control hit area ${size.join("×")}`);
  assert.ok(await hit("#bandSplit").isVisible());
  assert.ok(await hit('#moduleArcHandles [data-system="sensor"]:visible').count() > 0);
  assert.ok(await hit('#moduleArcHandles [data-system="deceiver"]:visible').count() > 0);
  await shot("s4-ew-sensors");
  const ew = current()["s4-ew-sensors"];
  assert.ok(ew.socket.width <= 290 && ew.socket.height <= 360);
  assert.equal(ew.socketInternalScroll, false);
  ewSteps();
  assert.equal(current().tasks["open EW and directly project a band"].pointerSteps, 2);

  name = "S6";
  const selectionSteps = task("mixed eligibility and group formation");
  const [north, south] = await Promise.all([hull("Watch North"), hull("Watch South")]);
  await inspect(south => {
    const ui = window.__systemUI, v = ui.state.view;
    ui.accept({ ...v, own: v.own.map(s => s.id !== south ? s : ({ ...s, modules: { ...s.modules, sensor: 0 },
      inventory: s.inventory.filter(m => m.type !== "sensor") })) });
  }, south);
  await find(courier);
  await click("#shipSensor");
  await ready();
  await key("-", "#map"); await key("-", "#map");
  current().keyboardSteps++; await page.keyboard.down("Shift");
  await pointer(await point("ship", north));
  await pointer(await point("ship", south));
  await page.keyboard.up("Shift");
  assert.deepEqual(new Set(await inspect(() => [...window.__systemUI.state.selected])), new Set([courier, north, south]));
  assert.equal(await hit("#shipSensor").getAttribute("aria-pressed"), "mixed");
  assert.match(await hit("#shipSensor").textContent(), /2\/3/);
  const sensorTip = await hit("#shipSensor").getAttribute("data-tip");
  assert.match(sensorTip, /^Sensors: Mixed \(some Active, some Passive\) — click to set all Passive\. Right-click for sensor precision\./);
  assert.match(sensorTip, /Watch South/);
  assert.equal(await hit("#shipWeapons .slot-eligibility").count(), 0);
  const formAt = { x: 1200, y: 390 };
  await pointer(formAt);
  assert.equal(await inspect(() => window.__systemUI.state.selected.size), 0);
  const formLocal = task("form local hulls at a chosen point from no selection");
  await pointer(formAt, { button: "right" });
  await click(action("meet")); await ready();
  formLocal();
  assert.equal(current().tasks["form local hulls at a chosen point from no selection"].pointerSteps, 2);
  assert.deepEqual(new Set(await inspect(() => [...window.__systemUI.state.selected])), new Set([courier, north, south]));
  assert.ok(await hit("#formationMapSlots button").count() >= 2);
  assert.equal(await hit("#forecastHorizon-combobox").innerText(), "6 h");
  assert.equal(await hit(".time-future").innerText(), "T+6h00m forecast");
  assert.doesNotMatch(await hit("#formationMembers").innerText(), /\+\d+ s/);
  assert.equal(await hit(".formation-slowest").evaluate(el => getComputedStyle(el).whiteSpace), "nowrap");
  assert.doesNotMatch(await hit("#formationSummary").innerText(), /·\s*\n/);
  assert.equal(await hit("#mapSelection").isVisible(), false);
  await shot("s6-multiselect-formation");
  assert.equal(current()["s6-multiselect-formation"].routeOcclusionPx2, 0);
  selectionSteps();
  await open({ preset: "drill-captains-v1" });
  await find(await hull("Surveyor"));
  await click("#shipCaptain");
  const captainSize = await hit("#planning").evaluate(el => ({
    width: el.offsetWidth, height: el.offsetHeight,
    socketInternalScroll: [el, el.querySelector(".planner-body")].some(node => node.scrollHeight > node.clientHeight + 1),
  }));
  assert.equal(captainSize.socketInternalScroll, false);
  current().captain = captainSize;
  const captureMatch = await create(25, { scenario: "skirmish-v1", relicSeed: 73, rulesVersion: 21 });
  for (const side of ["a", "b"]) {
    const view = await call(captureMatch, side);
    await call(captureMatch, side, "deploy", { plan: view.plan });
  }
  await open({ match: captureMatch });
  const surveyor = await hull("Relic courier");
  await find(surveyor);
  const site = await inspect(() => window.__systemUI.state.view.publicRelicSites[0].bodyId);
  await find(site);
  const approach = task("approach and capture with selected extractor");
  await pointer(await point("body", site), { button: "right" });
  await click(action("capture-approach"));
  assert.ok((await draft(surveyor))?.flight?.legs.some(l => l.mode === "capture"), await hit("#orderConfirmPill").textContent());
  await ready(20_000);
  assert.ok((await draft(surveyor))?.flight?.legs.some(l => l.mode === "capture"), await hit("#orderConfirmPill").textContent());
  approach();
  assert.equal(current().tasks["approach and capture with selected extractor"].pointerSteps, 2);
  await inspect(id => {
    const ui = window.__systemUI, { view } = ui.state;
    const ship = view.own.find(s => s.id === id), moduleId = ship.inventory.find(m => m.type === "capture").id;
    const cargoSlots = [{ moduleId }];
    ui.accept({ ...view, own: view.own.map(s => s.id === id ? { ...s, carryingRelic: true, cargoCount: 1, cargoSlots,
      inventory: s.inventory.map(m => m.id === moduleId ? { ...m, cargo: true } : m) } : s) });
  }, surveyor);
  await find(surveyor);
  const extract = task("extract with loaded carrier");
  await click("#shipExtract"); await ready();
  assert.equal((await draft(surveyor))?.flight?.mode, "escape", await hit("#orderConfirmPill").textContent());
  assert.ok(Number.isFinite((await draft(surveyor)).flight.heading));
  extract();
  assert.equal(current().tasks["extract with loaded carrier"].pointerSteps, 1);

  name = "S7";
  const large = await create(300);
  await open({ match: large });
  assert.equal(await hit("#fleetBuilder .assembly-field.packed").count(), 1);
  assert.equal((await hit("#fleetBuilder .assembly-field").innerText()).match(/km\/s²/g)?.length, 1);
  await shot("s7-large-fleet");
  const historicalSteps = task("held Enter deploy, seek, inspect historical surfaces and return live");
  const largeOpponent = await call(large, "b"); await call(large, "b", "deploy", { plan: largeOpponent.plan });
  await hit("#deploy").focus();
  current().keyboardSteps++; await page.keyboard.down("Enter");
  try {
    await page.waitForFunction(() => window.__systemUI.state.view.phase === "planning");
    await hit("#roll").focus();
    current().keyboardSteps++; await page.keyboard.down("Enter");
    assert.equal(await inspect(() => window.__systemUI.state.view.submitted), false);
  } finally { await page.keyboard.up("Enter"); }
  const boundary = await inspect(() => window.__systemUI.state.view);
  const victim = boundary.own[0], late = { ...boundary.own[1], id: "late-hull", name: "FUTURE HULL",
    layer: victim.layer === 2 ? 1 : 2, carryingRelic: true };
  const survivor = boundary.own[1];
  await find(survivor.id);
  const gatewayBefore = await draft(survivor.id);
  await click("#shipOrders"); await click(action("transit-orders"));
  await hit("#orderPickStatus").waitFor();
  await key("Escape", "#map");
  assert.equal(await hit("#orderPickStatus").isVisible(), false);
  assert.deepEqual(await draft(survivor.id), gatewayBefore);
  current().gatewayPickerEscape = true;
  const event = { type: "combat-kill", time: 40, shipId: victim.id, layer: victim.layer };
  const frames = [{ time: 0, ships: boundary.own, contacts: [], relic: {}, events: [] },
    { time: 40, ships: [...boundary.own.map(s => s.id === victim.id ? { ...s, alive: false } :
      s.id === survivor.id ? { ...s, x: s.x + 50000 } : s), late], contacts: [], relic: {}, events: [event] }];
  await page.route(`**/api/system/matches/${large.matchId}/playback`, route => route.fulfill({ json: { status: "ready", side: "a",
    index: { chunks: [{ start: 0, end: 60, count: 2 }], capture: { complete: false,
      gaps: [{ code: "LIVE_CAPTURE_INCOMPLETE", from: 12, to: 24 }] } } } }));
  await page.route(`**/api/system/matches/${large.matchId}/playback/chunks/0`, route => route.fulfill({ json: frames }));
  const captured = page.waitForResponse(r => r.url().endsWith("/playback/chunks/0") && r.ok());
  await inspect(({ frames, boundary, event }) => window.__systemUI.accept({ ...boundary, time: 60,
    own: frames[1].ships, events: [event], submitted: false }), { frames, boundary, event });
  await captured;
  await find(survivor.id);
  await openFlight();
  await key("n", "#map");
  const liveDraft = await draft(survivor.id);
  assert.ok(liveDraft.flight);
  assert.equal(await hit("#orderConfirmPill").isVisible(), true);
  await key("Home", "#mapTime");
  for (const id of ["burnStartGrip", "burnAnnotation", "orderConfirmPill", "burnPrecision", "planning"])
    assert.equal(await hit(`#${id}`).isVisible(), false, `${id} must disappear immediately when seeking`);
  assert.equal(await hit("#planning").evaluate(el => el.closest(".planner").inert), true);
  assert.equal(await inspect(() => window.__systemUI.state.markers.some(m => m.kind === "burn" || m.kind.startsWith("leg-"))), false);
  await page.waitForFunction(() => window.__systemUI.state.timeView?.fromReplay);
  const replayCamera = await inspect(() => window.__systemUI.state.camera);
  await ready();
  assert.deepEqual(await inspect(() => window.__systemUI.state.camera), replayCamera,
    "a pending live forecast cannot reframe the recorded map");
  await click("#openLayerDetails");
  assert.equal(await hit("#playbackBanner:visible").count(), 1);
  assert.match(await hit("#playbackNotice").innerText(), /^PLAYBACK · T−/);
  assert.equal(await hit(".time-extents").isVisible(), false);
  assert.equal(await hit("#fleetPopover").evaluate(el => getComputedStyle(el).backgroundColor), "rgba(5, 11, 18, 0.96)");
  assert.equal(await hit("#relicSummary").isVisible(), false, "map evidence cannot bleed through the recorded-fleet heading");
  assert.equal(await hit("#fleetPopoverLayers").evaluate(el => el.clientHeight % 30), 0);
  assert.match(await hit(`#layerStrips [data-layer="${victim.layer}"]`).getAttribute("aria-label"),
    new RegExp(`${boundary.own.filter(s => s.layer === victim.layer).length} own ships`));
  assert.match(await hit("#fleetPopover").innerText(), new RegExp(victim.name));
  assert.match(await hit(".fleet-network-status").innerText(), /21 ships · 1 selected · All idle/);
  assert.equal(await hit(".fleet-network-members .fleet-order").count(), 0);
  assert.doesNotMatch(await hit("#fleetPopover").innerText(), /FUTURE HULL|Alert/);
  assert.equal(await hit("#fleetPopover .is-relic").count(), 0);
  assert.equal(await hit("#layerStack .layer-alert").count(), 0);
  assert.equal(await hit(".time-controls #forecastHorizon").isVisible(), false);
  assert.match(await hit("#scale").innerText(), /^[\d,.]+ km$/);
  assert.equal(await inspect(() => window.__systemUI.state.labelBounds.some(b => b.text.includes("FUTURE HULL"))), false);
  await shot("s7-playback-historical");
  assert.equal(await inspect(() => window.__systemUI.state.labelBounds.some(b => b.objectKind === "gateway")), true);
  await click("#openQuickFind");
  assert.doesNotMatch(await hit("#quickFindResults").innerText(), /FUTURE HULL/);
  await key("Escape", "#quickFind");
  for (const binding of ["w", "g", "n", "e", "d", "q", "Alt+ArrowLeft", "Delete", "Shift+F10"]) await key(binding, "#map");
  assert.equal(await inspect(() => window.__systemUI.state.mapEpoch), 0);
  assert.deepEqual(await draft(survivor.id), liveDraft, "historical shortcuts cannot change a live draft");
  await key("Escape", "#map");
  assert.equal(await inspect(() => window.__systemUI.state.mapEpoch), null, "Escape explicitly returns to NOW, even with a Flight socket");
  await key("Home", "#mapTime");
  await inspect(() => {
    const ui = window.__systemUI;
    ui.accept({ ...ui.state.view, time: 120, turn: 3 });
  });
  assert.equal(await inspect(() => window.__systemUI.state.mapEpoch), 0);
  assert.doesNotMatch(await hit("#fleetPopover").innerText(), /FUTURE HULL/);
  await click("#turnLogToggle");
  assert.doesNotMatch(await hit("#turnEventLog").innerText(), /kill|FUTURE HULL/);
  await hit("#mapTime").fill("8");
  assert.equal(await inspect(id => window.__systemUI.state.timeView.own.find(s => s.id === id).x, survivor.id), survivor.x,
    "interpolation cannot cross an uncaptured interval");
  await hit("#mapTime").fill("20");
  await page.waitForFunction(() => window.__systemUI.state.timeView?.gap);
  await click("#openLayerDetails");
  assert.match(await hit("#fleetPopover").innerText(), /Fleet history unavailable/);
  assert.deepEqual(await hit("#layerStrips .layer-hull-count").allTextContents(), ["—", "—", "—"]);
  assert.equal(await inspect(() => window.__systemUI.state.markers.some(b => b.kind === "ship")), false);
  assert.match(await hit("#relicSummary").textContent(), /CAPTURE GAP/);
  assert.doesNotMatch(await hit("#turnEventLog").innerText(), /kill|FUTURE HULL/);
  await key("End", "#map");
  assert.equal(await inspect(() => window.__systemUI.state.mapEpoch), null);
  historicalSteps();
  const recoveryMatch = await create(25, { relicSeed: 73 });
  for (const side of ["a", "b"]) {
    const view = await call(recoveryMatch, side);
    await call(recoveryMatch, side, "deploy", { plan: view.plan });
  }
  const sealStanding = async side => {
    const view = await call(recoveryMatch, side);
    return call(recoveryMatch, side, "orders", { turn: view.turn,
      command: { duration: 60, continue: view.own.map(s => s.id), groups: [] } });
  };
  await sealStanding("a");
  await sealStanding("b");
  await open({ match: recoveryMatch });
  await page.waitForFunction(() => window.__systemUI.state.view.time >= 60 && window.__systemUI.state.view.saved !== false);
  const durable = await inspect(() => window.__systemUI.state.view.boundaryRevision);
  await sealStanding("b");
  await click("#continueRemaining");
  const seal = task("scrub, return to NOW and seal");
  const rail = await hit("#mapTime").boundingBox();
  await pointer({ x: rail.x + 7, y: rail.y + rail.height / 2 });
  assert.notEqual(await inspect(() => window.__systemUI.state.mapEpoch), null);
  await click("#timeNow");
  assert.equal(await inspect(() => window.__systemUI.state.mapEpoch), null);
  failNextSave = true;
  await click("#roll");
  seal();
  assert.equal(current().tasks["scrub, return to NOW and seal"].pointerSteps, 3);
  await hit("#saveRecovery").waitFor({ timeout: 30_000 });
  assert.match(await hit("#saveRecovery").innerText(), /Save failed · Last durable turn restored\. Orders retained/);
  assert.equal(await inspect(() => window.__systemUI.state.view.boundaryRevision), durable);
  assert.equal(await inspect(() => window.__systemUI.state.view.submitted), true);
  assert.equal(await hit("#roll").getAttribute("aria-disabled"), "true");
  current().saveFailureRecovery = true;
  metrics.occupiedAreaPercent = Object.fromEntries([
    ["emptyPlanning", metrics.scenarios.S2["s2-planning-empty"].occupiedAreaPercent],
    ["selectedSocket", flight.occupiedAreaPercent], ["assembly", metrics.scenarios.S1["s1-assembly"].occupiedAreaPercent],
    ["largeFleet", current()["s7-large-fleet"].occupiedAreaPercent]
  ]);
  const measured = Object.values(metrics.scenarios).flatMap(s => Object.values(s).filter(x => x?.slots));
  const commits = measured.map(x => x.slots.commitStrip).filter(Boolean);
  const scales = measured.map(x => x.slots.scale);
  const delta = (rows, key) => Math.max(...rows.map(r => r[key])) - Math.min(...rows.map(r => r[key]));
  const slots = new Map();
  for (const row of measured) for (const [id, rect] of row.commandSlots) {
    if (!rect.width) continue;
    if (!slots.has(id)) slots.set(id, []);
    slots.get(id).push(rect);
  }
  const keys = ["left", "top", "width", "height"];
  metrics.maxSlotDeltaPx = {
    shipCommandStripSameSubjectAndCamera: metrics.scenarios.S2.socketStripDelta,
    shipCommandSlotsRelativeToDock: Object.fromEntries(keys.map(k => [k, Math.max(...[...slots.values()].map(rows => delta(rows, k)))])),
    commitStrip: Object.fromEntries(keys.map(k => [k, delta(commits, k)])),
    scale: Object.fromEntries(keys.map(k => [k, delta(scales, k)]))
  };
  assert.deepEqual(metrics.maxSlotDeltaPx.commitStrip, { left: 0, top: 0, width: 0, height: 0 });
  assert.deepEqual(metrics.maxSlotDeltaPx.scale, { left: 0, top: 0, width: 0, height: 0 });
  assert.deepEqual(metrics.maxSlotDeltaPx.shipCommandSlotsRelativeToDock, { left: 0, top: 0, width: 0, height: 0 });
  assert.deepEqual(metrics.pageErrors, []);
  assert.equal(metrics.screenshots.length, 12);
  await fs.writeFile(path.join(output, "metrics.json"), JSON.stringify(metrics, null, 2) + "\n");
});
