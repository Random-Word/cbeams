"use strict";
/**
 * Relic Run UX Council Interactive Test Suite & Fixture Runner.
 *
 * Exercises all 8 core game-loop workflows at 1920x1080 in real Chromium,
 * collects DOM/layout/HUD/timing metrics, and saves screenshots + a JSON report.
 *
 * Usage:
 *   PLAYWRIGHT=... node tests/ux/council-suite.cjs --out .test-work/ux-council/round-1
 *   node tests/ux/council-suite.cjs --serve <fixtureName> --port 4173   # interactive fixture server for council judges
 */
const fs = require("node:fs/promises");
const path = require("node:path");
const os = require("node:os");
const crypto = require("node:crypto");
const { createGameServer } = require("../../game-server.cjs");
const S = require("../../system-model.js");
const { startGameAgainstAutopilot } = require("../helpers/browser.cjs");

function loadPlaywright() {
  const candidates = [process.env.PLAYWRIGHT, "playwright"].filter(Boolean);
  for (const mod of candidates) {
    try { return require(mod); } catch {}
  }
  throw new Error("Playwright not found; set PLAYWRIGHT=<path-to-playwright>");
}

async function launchBrowser(chromium) {
  for (const args of [[], ["--use-gl=angle", "--use-angle=swiftshader"]]) {
    try { return await chromium.launch({ headless: true, args }); } catch {}
  }
  throw new Error("Unable to launch Chromium");
}

/** Collect layout/density/overlap/console metrics for the current 1920x1080 viewport. */
async function collectMetrics(page) {
  return page.evaluate(() => {
    const vw = window.innerWidth, vh = window.innerHeight, viewArea = vw * vh;
    const isVisible = el => {
      if (!el || el.hidden) return false;
      const st = getComputedStyle(el);
      if (st.display === "none" || st.visibility === "hidden" || Number(st.opacity) === 0) return false;
      const r = el.getBoundingClientRect();
      return r.width > 1 && r.height > 1;
    };
    const panels = [
      ".planner", "#assembly", "#layers", "#timeScrubber", "#commitStrip",
      "#error", "#contactBands", "#cornerNav", "#viewControls", "#mapLegend",
      "#captainDialog", "#intelDialog", "#scenarioDialog", "#helpDialog"
    ].map(sel => {
      const el = document.querySelector(sel);
      if (!isVisible(el)) return null;
      const r = el.getBoundingClientRect();
      const clipped = r.left < -1 || r.top < -1 || r.right > vw + 1 || r.bottom > vh + 1;
      const bodyEl = sel === ".planner" ? el.querySelector(".planner-body") : null;
      const overflowY = el.scrollHeight > el.clientHeight + 2 || Boolean(bodyEl && bodyEl.scrollHeight > bodyEl.clientHeight + 2);
      const overflowX = el.scrollWidth > el.clientWidth + 2;
      return {
        sel, x: Math.round(r.left), y: Math.round(r.top),
        w: Math.round(r.width), h: Math.round(r.height),
        areaPct: +(r.width * r.height / viewArea * 100).toFixed(2),
        clipped, overflowX, overflowY
      };
    }).filter(Boolean);

    // Check visible tooltip overlap against bottom commit strip or time scrubber
    const tipEl = document.querySelector("#instrumentTooltip");
    let tooltipOverlap = null;
    if (isVisible(tipEl)) {
      const tr = tipEl.getBoundingClientRect();
      for (const p of panels.filter(x => ["#commitStrip", "#timeScrubber", "#layers"].includes(x.sel))) {
        const ox = Math.max(0, Math.min(tr.right, p.x + p.w) - Math.max(tr.left, p.x));
        const oy = Math.max(0, Math.min(tr.bottom, p.y + p.h) - Math.max(tr.top, p.y));
        if (ox > 2 && oy > 2) tooltipOverlap = { over: p.sel, ox: Math.round(ox), oy: Math.round(oy) };
      }
    }

    // Detect pairwise overlaps between floating panels (ignoring dialogs over background HUD)
    const nonDialog = panels.filter(p => !p.sel.endsWith("Dialog"));
    const overlaps = [];
    for (let i = 0; i < nonDialog.length; i++) {
      for (let j = i + 1; j < nonDialog.length; j++) {
        const a = nonDialog[i], b = nonDialog[j];
        const ox = Math.max(0, Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x));
        const oy = Math.max(0, Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y));
        if (ox > 2 && oy > 2) overlaps.push({ a: a.sel, b: b.sel, ox, oy });
      }
    }

    // Small hit targets among visible interactive controls (< 24px in either dimension)
    const smallTargets = [];
    for (const el of document.querySelectorAll("button, a, select, input[type=checkbox], summary")) {
      if (!isVisible(el)) continue;
      const r = el.getBoundingClientRect();
      if (r.width < 22 || r.height < 22) {
        smallTargets.push({
          tag: el.tagName.toLowerCase(),
          id: el.id || "",
          cls: String(el.className || "").slice(0, 32),
          label: (el.getAttribute("aria-label") || el.textContent || "").trim().slice(0, 32),
          w: Math.round(r.width), h: Math.round(r.height)
        });
      }
    }

    // Label overlaps on map canvas
    const labels = window.__systemUI?.state?.labelBounds || [];
    let mapLabelOverlaps = 0;
    for (let i = 0; i < labels.length; i++) {
      for (let j = i + 1; j < labels.length; j++) {
        const a = labels[i], b = labels[j];
        const ox = Math.max(0, Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x));
        const oy = Math.max(0, Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y));
        if (ox > 2 && oy > 2) mapLabelOverlaps++;
      }
    }

    // Measure selected-ship draft forecast path pixels covered by the docked .planner panel
    let plannerForecastOverlapPx = 0;
    const plannerRect = panels.find(p => p.sel === ".planner");
    const ui = window.__systemUI;
    if (plannerRect && ui?.state?.paths?.length && ui.state.selected?.size && typeof ui.transform === "function") {
      const canvasRect = document.querySelector("canvas")?.getBoundingClientRect() || { left: 0, top: 0 };
      const box = {
        left: plannerRect.x - canvasRect.left, top: plannerRect.y - canvasRect.top,
        right: plannerRect.x + plannerRect.w - canvasRect.left, bottom: plannerRect.y + plannerRect.h - canvasRect.top
      };
      const t = ui.transform(), layer = ui.state.layer ?? 0;
      const clipLen = (a, b) => {
        const dx = b.x - a.x, dy = b.y - a.y;
        let t0 = 0, t1 = 1;
        const p = [-dx, dx, -dy, dy];
        const q = [a.x - box.left, box.right - a.x, a.y - box.top, box.bottom - a.y];
        for (let k = 0; k < 4; k++) {
          if (Math.abs(p[k]) < 1e-9) { if (q[k] < 0) return 0; }
          else {
            const u = q[k] / p[k];
            if (p[k] < 0) { if (u > t1) return 0; if (u > t0) t0 = u; }
            else { if (u < t0) return 0; if (u < t1) t1 = u; }
          }
        }
        return Math.hypot(dx, dy) * Math.max(0, t1 - t0);
      };
      for (const path of ui.state.paths) {
        if (!ui.state.selected.has(path.id)) continue;
        const pts = path.points || [];
        for (let i = 1; i < pts.length; i++) {
          const a = pts[i - 1], b = pts[i];
          if ((a.layer ?? 0) !== layer || (b.layer ?? 0) !== layer || (a.segment ?? 0) !== (b.segment ?? 0)) continue;
          plannerForecastOverlapPx += clipLen(t.point(a), t.point(b));
        }
      }
      plannerForecastOverlapPx = +plannerForecastOverlapPx.toFixed(1);
    }

    const totalHudAreaPct = +nonDialog.reduce((s, p) => s + p.areaPct, 0).toFixed(2);
    return {
      viewport: { vw, vh },
      phase: window.__systemUI?.state?.view?.phase || null,
      layer: window.__systemUI?.state?.layer ?? null,
      selectedCount: window.__systemUI?.state?.selected?.size || 0,
      totalHudAreaPct,
      panels,
      overlaps,
      tooltipOverlap,
      plannerForecastOverlapPx,
      mapLabelCount: labels.length,
      mapLabelOverlaps,
      smallTargetCount: smallTargets.length,
      smallTargets: smallTargets.slice(0, 10)
    };
  });
}

/** Build rich private-observation fixtures for workflows 3, 5, 6, 7, 8 (no opponent truth leaked). */
function buildFixtureObservation(kind) {
  const w = S.create(4109, 12);
  for (const side of ["a", "b"]) S.deploy(w, side, S.observe(w, side).plan);
  const base = S.observe(w, "a");

  if (kind === "multi-angle-strike") {
    const o = { ...base, matchId: "fixture-strike", submitted: false, time: 1200, turn: 3,
      turnReport: { startTime: 600, endTime: 1200, counts: {}, ships: {}, notices: [], hardwareLoss: [] } };
    // Place 3 flanking strike/missile ships + 1 escort (no warhead) on L0 around an enemy ranged contact
    const target = { x: 1800, y: -400, vx: -1.8, vy: 0.9 };
    const positions = [
      { x: 400, y: -1800, vx: 3.2, vy: 3.1, warhead: true, name: "Lance 1" },
      { x: 3400, y: -1500, vx: -3.5, vy: 2.5, warhead: true, name: "Lance 2" },
      { x: 900, y: 1200, vx: 2.0, vy: -3.4, warhead: true, name: "Lance 3" },
      { x: -200, y: -600, vx: 2.2, vy: 0.2, warhead: false, name: "Scout M2" }
    ];
    for (let i = 0; i < Math.min(positions.length, o.own.length); i++) {
      const s = o.own[i], p = positions[i];
      s.name = p.name; s.layer = 0; s.x = p.x; s.y = p.y; s.vx = p.vx; s.vy = p.vy;
      s.editable = true; s.alive = true;
      s.inventory = s.inventory.filter(m => m.type !== "warhead");
      s.modules.warhead = 0;
      if (p.warhead) {
        s.inventory.push({ id: `${s.id}:warhead-1`, type: "warhead", hp: 10, maxHp: 10, armed: false });
        s.modules.warhead = 1;
      }
      s.trail = [
        { time: 600, x: p.x - p.vx * 600, y: p.y - p.vy * 600, layer: 0 },
        { time: 900, x: p.x - p.vx * 300, y: p.y - p.vy * 300, layer: 0 },
        { time: 1200, x: p.x, y: p.y, layer: 0 }
      ];
    }
    o.contacts = [
      {
        id: "trk-alpha-1", kind: "track", layer: 0,
        x: target.x, y: target.y, vx: target.vx, vy: target.vy,
        epoch: 1196, receivedAt: 1197, deliveredAt: 1198,
        positionSigma: 28, velocitySigma: 0.35, observations: 18,
        ownerId: o.own[0].id, receiverId: o.own[0].id,
        bands: { drive: "present", laser: "weak", sensor: "present", shield: "not-detected", warhead: "not-detected", capture: "not-detected", jammer: "not-detected" }
      },
      {
        id: "trk-escort-2", kind: "track", layer: 0,
        x: target.x + 260, y: target.y + 320, vx: target.vx, vy: target.vy,
        epoch: 1194, receivedAt: 1196, deliveredAt: 1197,
        positionSigma: 54, velocitySigma: 0.5, observations: 11,
        ownerId: o.own[1].id, receiverId: o.own[1].id,
        bands: { drive: "present", laser: "present", sensor: "weak", shield: "present" }
      }
    ];
    return o;
  }

  if (kind === "signals-and-contacts") {
    const o = { ...base, matchId: "fixture-signals", submitted: false, time: 1800, turn: 4,
      turnReport: { startTime: 1200, endTime: 1800, counts: {}, ships: {}, notices: [], hardwareLoss: [] } };
    const receivers = [
      { x: -16000, y: -9000, vx: 3.1, vy: 1.5, name: "Listener North" },
      { x: -14000, y: 11000, vx: 2.8, vy: -1.9, name: "Listener South" },
      { x: 6000, y: -15000, vx: -1.4, vy: 3.2, name: "Picket East" }
    ];
    for (let i = 0; i < Math.min(receivers.length, o.own.length); i++) {
      const s = o.own[i], r = receivers[i];
      s.name = r.name; s.layer = 0; s.x = r.x; s.y = r.y; s.vx = r.vx; s.vy = r.vy;
      s.editable = true; s.alive = true;
    }
    const ghostX = 12000, ghostY = 2000;
    const b0 = Math.atan2(ghostY - receivers[0].y, ghostX - receivers[0].x);
    const b1 = Math.atan2(ghostY - receivers[1].y, ghostX - receivers[1].x);
    const b2 = Math.atan2(ghostY - receivers[2].y, ghostX - receivers[2].x);
    const mkBands = (spec, ep) => Object.fromEntries(Object.entries(spec).map(([k, v]) => [k, { state: v, epoch: ep }]));
    o.contacts = [
      // Cross-fixed triangulated track with full spectral clues
      {
        id: "trk-crossfix-1", kind: "track", layer: 0,
        x: 5200, y: 6400, vx: -2.4, vy: -1.1,
        epoch: 1796, receivedAt: 1797, deliveredAt: 1798,
        positionSigma: 420, velocitySigma: 0.4, observations: 24,
        crossFix: true, formation: "1+",
        ownerId: o.own[0].id, receiverId: o.own[0].id,
        bands: mkBands({ drive: "present", sensor: "present", laser: "weak", shield: "present", capture: "weak", jammer: "not-detected", warhead: "not-detected" }, 1796)
      },
      // Stale/aging historical track
      {
        id: "trk-aging-2", kind: "track", layer: 0,
        x: -3500, y: 14000, vx: 1.2, vy: -2.8,
        epoch: 1690, receivedAt: 1695, deliveredAt: 1698, stale: true,
        positionSigma: 1850, velocitySigma: 1.2, observations: 6,
        ownerId: o.own[1].id, receiverId: o.own[1].id,
        bands: mkBands({ drive: "weak", sensor: "not-detected", laser: "not-detected" }, 1690)
      },
      // Three converging passive bearing rays from distinct receivers
      {
        id: "ray-n-1", kind: "bearing", layer: 0,
        receiverId: o.own[0].id, ownerId: o.own[0].id,
        x: receivers[0].x, y: receivers[0].y, receiverX: receivers[0].x, receiverY: receivers[0].y,
        bearing: b0, bearingSigma: 0.018,
        epoch: 1794, receivedAt: 1796, deliveredAt: 1797,
        bands: { drive: "present", jammer: "weak", sensor: "present" }
      },
      {
        id: "ray-s-2", kind: "bearing", layer: 0,
        receiverId: o.own[1].id, ownerId: o.own[1].id,
        x: receivers[1].x, y: receivers[1].y, receiverX: receivers[1].x, receiverY: receivers[1].y,
        bearing: b1, bearingSigma: 0.022,
        epoch: 1793, receivedAt: 1795, deliveredAt: 1797,
        bands: { drive: "present", jammer: "present", sensor: "weak" }
      },
      {
        id: "ray-e-3", kind: "bearing", layer: 0,
        receiverId: o.own[2].id, ownerId: o.own[2].id,
        x: receivers[2].x, y: receivers[2].y, receiverX: receivers[2].x, receiverY: receivers[2].y,
        bearing: b2, bearingSigma: 0.025,
        epoch: 1792, receivedAt: 1795, deliveredAt: 1796,
        bands: { drive: "present", laser: "weak" }
      }
    ];
    return o;
  }

  if (kind === "track-and-engage") {
    const o = { ...base, matchId: "fixture-engage", submitted: false, time: 1500, turn: 3,
      rules: { ...base.rules, rulesVersion: 21 },
      turnReport: { startTime: 900, endTime: 1500, counts: { "combat-fire": 4 }, ships: {}, notices: [], hardwareLoss: [] } };
    const flagship = o.own[0], ewShip = o.own[1];
    flagship.name = "Aegis Cruiser"; flagship.layer = 0; flagship.x = -1200; flagship.y = 400; flagship.vx = 1.5; flagship.vy = 0.4;
    flagship.editable = true; flagship.alive = true;
    // Ensure flagship has laser, shield, sensor, jammer, deceiver
    for (const kindMod of ["laser", "shield", "sensor", "jammer", "deceiver"]) {
      if (!flagship.inventory.some(m => m.type === kindMod)) {
        flagship.inventory.push({ id: `${flagship.id}:${kindMod}-x`, type: kindMod, hp: 20, maxHp: 20,
          ...(kindMod === "shield" ? { shieldCharge: 40, mission: { mode: "steady", strategy: "steady", facing: 0 } } : {}) });
        flagship.modules[kindMod] = (flagship.modules[kindMod] || 0) + 1;
      }
    }
    flagship.systems = {
      ...flagship.systems,
      laser: { enabled: true, mode: "auto", targetIds: [] },
      sensor: { enabled: true, mode: "fixed", active: true, width: 0.35, heading: 0.1 },
      shield: { enabled: true, mode: "fixed", width: 2.1, heading: 0.1 },
      deceiver: { effect: "conceal", mode: "fixed", width: Math.PI, heading: 0.1, allocation: "manual", concealBands: ["drive", "laser", "sensor"], projectBands: [] }
    };
    flagship.modules = { ...flagship.modules, deceiver: Math.max(1, flagship.modules?.deceiver || 0), shield: Math.max(1, flagship.modules?.shield || 0), sensor: Math.max(1, flagship.modules?.sensor || 0), laser: Math.max(1, flagship.modules?.laser || 0) };
    if (!(flagship.inventory || []).some(m => m.type === "deceiver")) flagship.inventory.push({ id: `${flagship.id}:deceiver-1`, type: "deceiver", hp: 10, maxHp: 10 });
    ewShip.name = "Spectre EW"; ewShip.layer = 0; ewShip.x = -2100; ewShip.y = -900; ewShip.vx = 1.8; ewShip.vy = 0.8;
    o.contacts = [
      {
        id: "trk-raider-1", kind: "track", layer: 0,
        x: 650, y: 220, vx: -1.4, vy: 0.6,
        epoch: 1498, receivedAt: 1499, deliveredAt: 1499.5,
        positionSigma: 14, velocitySigma: 0.15, observations: 32,
        ownerId: flagship.id, receiverId: flagship.id,
        bands: { drive: "present", laser: "present", shield: "present", sensor: "present", jammer: "weak" }
      },
      {
        id: "ray-flank-2", kind: "bearing", layer: 0,
        receiverId: ewShip.id, ownerId: ewShip.id,
        x: ewShip.x, y: ewShip.y, receiverX: ewShip.x, receiverY: ewShip.y,
        bearing: 0.72, bearingSigma: 0.015,
        epoch: 1497, receivedAt: 1498, deliveredAt: 1499,
        bands: { drive: "present", warhead: "weak" }
      }
    ];
    return o;
  }

  if (kind === "large-fleet-playback") {
    const o = { ...base, matchId: "fixture-large-fleet", submitted: false, time: 2400, turn: 5,
      turnReport: { startTime: 1800, endTime: 2400, counts: { "combat-damage": 3, "combat-kill": 1, "combat-fire": 6 }, ships: {}, notices: [], hardwareLoss: [] } };
    // Expand to 14 hulls across L0 (6), L1 (4), L2 (4)
    const template = o.own[0];
    const fleetSpecs = [
      { id: "a-1", name: "Relic Courier", layer: 0, x: -2400, y: 800, vx: 3.1, vy: -0.9, dead: true },
      { id: "a-2", name: "Vanguard 1", layer: 0, x: 1100, y: -450, vx: -1.8, vy: 2.1, damaged: true, deadWarhead: true },
      { id: "a-3", name: "Vanguard 2", layer: 0, x: 1600, y: -1200, vx: -2.0, vy: 1.9 },
      { id: "a-4", name: "Picket Alpha", layer: 0, x: -4800, y: -3200, vx: 2.5, vy: 2.4 },
      { id: "a-5", name: "Extractor 1", layer: 0, x: 4200, y: 2900, vx: -0.6, vy: -0.4, cargo: true },
      { id: "a-6", name: "Missile Wing", layer: 0, x: -600, y: -2600, vx: 1.4, vy: 3.8, warhead: true },
      { id: "a-7", name: "Relay L1-A", layer: 1, x: -18000, y: 12000, vx: 12, vy: -8 },
      { id: "a-8", name: "Cruiser L1-B", layer: 1, x: 22000, y: -15000, vx: -15, vy: 9 },
      { id: "a-9", name: "Scout L1-C", layer: 1, x: 5000, y: 26000, vx: -6, vy: -14 },
      { id: "a-10", name: "Hauler L1-D", layer: 1, x: -25000, y: -19000, vx: 18, vy: 11 },
      { id: "a-11", name: "Reserve L2-A", layer: 2, x: -240000, y: 140000, vx: 45, vy: -30 },
      { id: "a-12", name: "Reserve L2-B", layer: 2, x: -220000, y: 160000, vx: 42, vy: -28 },
      { id: "a-13", name: "Flanker L2-C", layer: 2, x: 190000, y: -210000, vx: -50, vy: 40 },
      { id: "a-14", name: "Beacon L2-D", layer: 2, x: 260000, y: 120000, vx: -35, vy: -20 }
    ];
    o.own = fleetSpecs.map((sp, idx) => {
      const src = o.own[idx] ? structuredClone(o.own[idx]) : structuredClone(template);
      src.id = sp.id; src.name = sp.name; src.layer = sp.layer;
      src.x = sp.x; src.y = sp.y; src.vx = sp.vx; src.vy = sp.vy;
      src.alive = !sp.dead; src.editable = !sp.dead;
      src.inventory = src.inventory.map((m, mi) => ({
        ...m, id: `${sp.id}:${m.type}-${mi + 1}`,
        hp: sp.dead ? 0 : (sp.damaged && mi === 0 ? Math.max(1, m.maxHp - 6) : m.maxHp),
        ...(sp.cargo && m.type === "capture" ? { cargo: { relicId: "relic-1" } } : {})
      }));
      if (sp.warhead || sp.deadWarhead) {
        src.inventory.push({ id: `${sp.id}:warhead-1`, type: "warhead", hp: sp.deadWarhead ? 0 : 10, maxHp: 10 });
        src.modules = { ...src.modules, warhead: sp.deadWarhead ? 0 : 1 };
      }
      if (sp.cargo) { src.carryingRelic = true; src.cargoCount = 1; }
      src.trail = [
        { time: 1800, x: sp.x - sp.vx * 600, y: sp.y - sp.vy * 600, layer: sp.layer },
        { time: 2100, x: sp.x - sp.vx * 300, y: sp.y - sp.vy * 300, layer: sp.layer },
        { time: sp.dead ? 2180 : 2400, x: sp.x, y: sp.y, layer: sp.layer }
      ];
      if (sp.dead) {
        src.incomingBeams = { groups: [{ bearing: 0.42, bearingSigma: 0.03, receipts: 3, firstAt: 2150, lastAt: 2180, totalDeliveredPower: 110 }] };
      }
      return src;
    });
    const lost = o.own[0], dmg = o.own[1];
    o.turnReport.hardwareLoss = [
      { shipIdAtStart: lost.id, moduleId: lost.inventory[0].id, before: 10, after: 0, hpLost: 10 },
      { shipIdAtStart: dmg.id, moduleId: dmg.inventory[0].id, before: 10, after: 4, hpLost: 6 }
    ];
    o.events = [
      { type: "combat-light-received", side: "a", shipId: lost.id, at: 2150, incidenceBearing: 0.42, incidenceBearingSigma: 0.03 },
      { type: "combat-damage", side: "a", shipId: lost.id, at: 2155, moduleId: lost.inventory[0].id, hpLost: 10 },
      { type: "combat-kill", side: "a", shipId: lost.id, at: 2180 },
      { type: "combat-damage", side: "a", shipId: dmg.id, at: 2210, moduleId: dmg.inventory[0].id, hpLost: 6 },
      { type: "combat-fire", side: "a", shipId: dmg.id, at: 2215, contactId: "trk-hostile-0", targetX: 2600, targetY: 1200, bearing: Math.atan2(1200 - (-450), 2600 - 1100) },
      { type: "combat-fire", side: "a", shipId: "a-3", at: 2218, contactId: "trk-hostile-0", targetX: 2600, targetY: 1200, bearing: Math.atan2(1200 - (-1200), 2600 - 1600) }
    ];
    o.contacts = [
      { id: "trk-hostile-0", kind: "track", layer: 0, x: 2600, y: 1200, vx: -1.5, vy: 0.3,
        epoch: 2095, receivedAt: 2098, deliveredAt: 2100, positionSigma: 24, velocitySigma: 0.25, observations: 19,
        ownerId: "a-2", receiverId: "a-2", bands: { drive: "present", laser: "present", shield: "present" } },
      { id: "trk-l1-hostile", kind: "track", layer: 1, x: -4000, y: -12000, vx: 9, vy: 5,
        epoch: 2390, receivedAt: 2394, deliveredAt: 2396, positionSigma: 320, velocitySigma: 0.9, observations: 9,
        ownerId: "a-7", receiverId: "a-7", bands: { drive: "present", sensor: "present" } }
    ];
    return o;
  }

  throw new Error("Unknown fixture kind: " + kind);
}

/** Load a custom private fixture into the browser page via route interception. */
async function openFixture(page, url, fixtureName) {
  const obs = buildFixtureObservation(fixtureName);
  if (obs.rules) obs.rules.signatureLaw = true;
  await page.unrouteAll({ behavior: "ignoreErrors" });
  await page.addInitScript(player => localStorage.setItem("cbeams-system-player", JSON.stringify(player)),
    { matchId: obs.matchId, token: "council-fixture-token", url });
  await page.route("**/api/replays/**", route => route.fulfill({ json: { chunks: [] } }));
  await page.route(`**/api/system/matches/${obs.matchId}**`, route => {
    const reqUrl = route.request().url();
    if (reqUrl.endsWith("/preview")) {
      // Return lightweight plausible preview trajectories for plotted legs (including converging strikes)
      let body = {};
      try { body = route.request().postDataJSON() || {}; } catch {}
      const groupFor = id => (body.command?.groups || body.groups || []).find(g => (g.shipIds || []).includes(id));
      const paths = (obs.own || []).filter(s => s.alive).map(s => {
        const g = groupFor(s.id);
        const ord = body.command?.ships?.[s.id] || body.ships?.[s.id] || g;
        const flight = ord?.flight || s.flight;
        const target = flight?.contactId && (obs.contacts || []).find(c => c.id === flight.contactId);
        const pts = [];
        if (target && ["strike", "intercept"].includes(flight?.mode)) {
          for (let i = 0; i <= 6; i++) {
            const f = i / 6, dt = f * 600;
            const tx = target.x + (target.vx || 0) * dt, ty = target.y + (target.vy || 0) * dt;
            pts.push({ time: obs.time + dt, x: s.x + (tx - s.x) * f, y: s.y + (ty - s.y) * f, vx: s.vx, vy: s.vy, layer: s.layer });
          }
        } else if (flight?.mode === "sequence" || flight?.mode === "burn") {
          const legs = flight.mode === "sequence" ? (flight.legs || []) : [flight];
          let x = s.x, y = s.y, vx = s.vx, vy = s.vy, t = 0;
          const acc = s.acceleration || 0.65;
          pts.push({ time: obs.time, x, y, vx, vy, layer: s.layer });
          for (const leg of legs) {
            const dur = Number.isFinite(leg.duration) ? Math.min(leg.duration, 600 - t) : Math.max(0, 600 - t);
            const steps = Math.max(1, Math.ceil(dur / 15));
            const h = dur / steps;
            const ax = leg.mode === "burn" && Number.isFinite(leg.heading) ? Math.cos(leg.heading) * acc * (leg.power ?? 1) : 0;
            const ay = leg.mode === "burn" && Number.isFinite(leg.heading) ? Math.sin(leg.heading) * acc * (leg.power ?? 1) : 0;
            for (let k = 0; k < steps; k++) {
              x += vx * h + 0.5 * ax * h * h; y += vy * h + 0.5 * ay * h * h;
              vx += ax * h; vy += ay * h; t += h;
              pts.push({ time: obs.time + t, x, y, vx, vy, layer: s.layer });
            }
            if (t >= 600) break;
          }
          while (t < 600) {
            const h = Math.min(60, 600 - t);
            x += vx * h; y += vy * h; t += h;
            pts.push({ time: obs.time + t, x, y, vx, vy, layer: s.layer });
          }
        } else {
          for (let dt = 0; dt <= 600; dt += 120) {
            pts.push({ time: obs.time + dt, x: s.x + s.vx * dt, y: s.y + s.vy * dt, vx: s.vx, vy: s.vy, layer: s.layer });
          }
        }
        return { id: s.id, points: pts, mode: flight?.mode || "coast", draft: !!g };
      });
      return route.fulfill({ json: { paths, warnings: [] } });
    }
    if (reqUrl.endsWith("/validate")) return route.fulfill({ json: { ok: true, warnings: [] } });
    return route.fulfill({ json: obs });
  });
  await page.goto(url + "/system.html");
  await page.waitForFunction(() => window.__systemUI?.state?.view?.phase === "planning", { timeout: 15000 });
  await page.waitForTimeout(250);
  return obs;
}

async function runSuite(outDir) {
  await fs.mkdir(outDir, { recursive: true });
  const { chromium } = loadPlaywright();
  const logDir = await fs.mkdtemp(path.join(os.tmpdir(), "cbeams-council-"));
  const server = createGameServer({ logDir, liveReplay: false });
  await new Promise(r => server.listen(0, "127.0.0.1", r));
  const url = `http://127.0.0.1:${server.address().port}`;
  const browser = await launchBrowser(chromium);
  const results = [];

  async function runWorkflow(id, title, fn) {
    const context = await browser.newContext({ viewport: { width: 1920, height: 1080 } });
    const page = await context.newPage();
    const pageErrors = [], consoleErrors = [];
    page.on("pageerror", e => pageErrors.push(e.message));
    page.on("console", m => { if (m.type() === "error") consoleErrors.push(m.text()); });
    const shots = [];
    const snap = async (label, note = "") => {
      const file = `${id}-${label}.png`;
      await page.screenshot({ path: path.join(outDir, file) });
      const metrics = await collectMetrics(page);
      shots.push({ label, file, note, metrics });
    };
    const t0 = Date.now();
    let status = "ok", error = null, details = {};
    try {
      details = (await fn({ page, snap, url, server })) || {};
    } catch (e) {
      status = "error"; error = e.stack || e.message;
      try { await snap("failure", "Captured on workflow error"); } catch {}
    } finally {
      await context.close();
    }
    results.push({ id, title, status, durationMs: Date.now() - t0, pageErrors, consoleErrors, error, details, shots });
    console.log(`[${status.toUpperCase()}] ${id}: ${title} (${shots.length} shots, ${pageErrors.length} pageErrors)`);
  }

  try {
    // 1. Fleet Assembly & Deployment
    await runWorkflow("01-fleet-assembly", "Building fleets, doctrines, arrival groups & deployment", async ({ page, snap, url }) => {
      await page.goto(url + "/system.html");
      await page.locator('#intro [data-open-dialog="scenarioDialog"]').click();
      await snap("scenario-modal", "Initial scenario setup modal");
      await startGameAgainstAutopilot(page);
      await page.waitForFunction(() => window.__systemUI?.state?.view?.phase === "deployment");
      await page.waitForTimeout(300);
      await snap("deployment-default", "125-pt Armed Pathfinders fleet assembly & arrival ring");
      // Select a second hull on the spatial rail if present, inspect module bubbles and arrival entry controls
      const hullCount = await page.locator("#assembly [data-ship], .assembly-ship, .fleet-ship").count();
      const budgetText = await page.locator("#pointsLeft, #budgetReadout, .budget").first().textContent().catch(() => "");
      // Deploy fleet into turn 1 planning
      await page.click("#deploy");
      await page.waitForFunction(() => window.__systemUI?.state?.view?.phase === "planning", { timeout: 20000 });
      await page.mouse.move(960, 540);
      await page.waitForTimeout(300);
      await snap("post-deploy-planning", "Immediately after deploying into Turn 1 planning");
      return { hullCount, budgetText: (budgetText || "").trim() };
    });

    // 2. Course Plotting, Orbits & Flybys (on L0 so burn, multi-burn, orbit & flyby are all physically legal)
    await runWorkflow("02-course-orbit-flyby", "Plotting burns, multi-burn courses, orbits & flybys", async ({ page, snap, url }) => {
      await openFixture(page, url, "multi-angle-strike");
      await page.locator("canvas").focus();
      await page.keyboard.press("0");
      await page.locator("#fit").click();
      await page.waitForTimeout(200);
      const shipId = await page.evaluate(() => window.__systemUI.state.view.own[0].id);
      await page.evaluate(id => {
        const ui = window.__systemUI;
        ui.state.selected.clear(); ui.state.selected.add(id);
        ui.render();
      }, shipId);
      await page.waitForTimeout(200);
      await snap("ship-selected-coast", "Selected hull in planning with contextual command cluster");
      // Switch to Burn mode
      await page.locator('[data-mission="burn"]').click();
      await page.waitForTimeout(250);
      await snap("burn-mode", "Active burn plotting mode with on-map vector controls");
      // Switch to Orbit / Rendezvous mode
      await page.locator('[data-mission="rendezvous"]').click();
      await page.waitForTimeout(250);
      await snap("orbit-rendezvous-mode", "Rendezvous / orbit mission selection with body & altitude controls");
      // Switch to Intercept / Flyby mode
      const interceptBtn = page.locator('[data-mission="intercept"]');
      if (await interceptBtn.isVisible().catch(() => false) && await interceptBtn.getAttribute("aria-disabled") !== "true") {
        await interceptBtn.click();
        await page.waitForTimeout(250);
        await snap("intercept-flyby-mode", "Intercept / flyby staging & forecast readout");
      }
      // Return to timed Burn first so the multi-burn sequence starts with a real executable Burn leg
      await page.locator('[data-mission="burn"]').click();
      await page.waitForTimeout(180);
      // Open multi-burn sequence plotter and add coast + burn legs so a real multi-leg sequence & transition diamonds are visible
      const seqBtn = page.locator('[data-mission="sequence"]');
      if (await seqBtn.isVisible().catch(() => false) && await seqBtn.getAttribute("aria-disabled") !== "true") {
        await seqBtn.click();
        await page.waitForTimeout(200);
        const addCoastBtn = page.locator("#addCoast");
        const addBurnBtn = page.locator("#addBurn");
        if (await addCoastBtn.isVisible().catch(() => false)) {
          await addCoastBtn.click();
          await page.waitForTimeout(150);
        }
        if (await addBurnBtn.isVisible().catch(() => false)) {
          await addBurnBtn.click();
          await page.waitForTimeout(200);
          // Rotate leg 2 heading via Alt+ArrowLeft so the multi-burn sequence shows a real angled course turn & leg-vector
          await page.locator("canvas").focus();
          for (let k = 0; k < 10; k++) await page.keyboard.press("Alt+ArrowLeft");
          await page.waitForTimeout(250);
        }
        await snap("sequence-multi-burn", "Multi-burn 3-leg Burn-Burn-Coast flight sequence with angled burn vector");
      }
      return { shipId };
    });

    // 3. Intercepts & Multi-Angle Coordinated Strikes
    await runWorkflow("03-multi-angle-strike", "Intercepts, strikes, warhead checks & multi-angle coordination", async ({ page, snap, url }) => {
      const obs = await openFixture(page, url, "multi-angle-strike");
      await page.locator("canvas").focus();
      await page.keyboard.press("0");
      await page.evaluate(() => {
        const ui = window.__systemUI;
        ui.state.camera = { x: 200, y: 100, radius: 6200 };
        ui.render();
      });
      await page.waitForTimeout(250);
      await snap("flanking-overview", "3 warhead hulls + 1 scout encircling 2 ranged contacts at tactical scale");
      // Select Lance 1 (has warhead) and stage strike
      await page.evaluate(() => {
        const ui = window.__systemUI;
        ui.state.selected.clear(); ui.state.selected.add(ui.state.view.own[0].id);
        ui.render();
      });
      await page.waitForTimeout(200);
      const strikeBtn = page.locator('[data-mission="strike"]');
      if (await strikeBtn.isVisible().catch(() => false) && await strikeBtn.getAttribute("aria-disabled") !== "true") await strikeBtn.click();
      await page.waitForTimeout(250);
      await snap("strike-armed-hull", "Warhead-equipped Lance 1 staging strike on ranged contact");
      // Select Scout M2 (no warhead) to verify inline hardware strip + disabled strike cannot be forced
      await page.evaluate(() => {
        const ui = window.__systemUI;
        ui.state.selected.clear(); ui.state.selected.add(ui.state.view.own[3].id);
        ui.loadSelection(); ui.render();
      });
      await page.waitForTimeout(200);
      await page.locator('[data-mission="strike"]').click({ force: true });
      await page.waitForTimeout(150);
      const m2Order = await page.locator("#orderHeading").textContent();
      await snap("no-warhead-hull", "Scout M2 (no warhead) showing inline hardware strip & disabled strike stays Coast");
      // Multi-select all 3 Lance hulls for coordinated flanking strike
      await page.evaluate(() => {
        const ui = window.__systemUI;
        ui.state.selected.clear();
        for (let i = 0; i < 3; i++) ui.state.selected.add(ui.state.view.own[i].id);
        ui.loadSelection(); ui.render();
      });
      await page.waitForTimeout(200);
      await page.locator('[data-mission="strike"]').click();
      await page.waitForTimeout(250);
      await snap("multi-select-flank", "3 flanking hulls multi-selected with converging strike vectors & armRange ring");
      return { contactCount: obs.contacts.length, m2Order: (m2Order || "").trim() };
    });

    // 4. Layer Node Transits (L2 <-> L1 <-> L0)
    await runWorkflow("04-layer-transits", "Gateway transits between L2, L1, L0 & cross-layer projection", async ({ page, snap, url }) => {
      await page.goto(url + "/system.html");
      await page.locator('#intro [data-open-dialog="scenarioDialog"]').click();
      await startGameAgainstAutopilot(page);
      await page.waitForFunction(() => window.__systemUI?.state?.view?.phase === "deployment");
      await page.click("#deploy");
      await page.waitForFunction(() => window.__systemUI?.state?.view?.phase === "planning", { timeout: 20000 });
      await page.waitForTimeout(250);
      const shipId = await page.evaluate(() => window.__systemUI.state.view.own[0].id);
      await page.evaluate(id => {
        const ui = window.__systemUI;
        ui.state.selected.clear(); ui.state.selected.add(id);
        ui.render();
      }, shipId);
      await page.waitForTimeout(200);
      // Select Transit mission
      const transitBtn = page.locator('[data-mission="translate"]');
      if (await transitBtn.isVisible().catch(() => false)) await transitBtn.click();
      await page.waitForTimeout(250);
      await snap("transit-l2-gateway", "L2 hull staging gateway transit with gateway selector & route ETA");
      // Toggle All-Layers projection
      const allLayers = page.locator("#allLayers");
      if (await allLayers.isVisible().catch(() => false)) {
        await allLayers.click();
        await page.waitForTimeout(250);
        await snap("all-layers-overlay", "All-layers compressed view showing L2/L1/L0 together");
      }
      // Switch to L0 view
      await page.locator("canvas").focus();
      await page.keyboard.press("0");
      await page.waitForTimeout(250);
      await snap("layer-0-inner", "Inner L0 view with planets, moons, gateways & outer-layer markers");
      return { shipId };
    });

    // 5. Identifying & Reasoning about Enemy Signals and Contacts
    await runWorkflow("05-signals-and-contacts", "Passive rays, cross-fix localization, spectral bands & aging tracks", async ({ page, snap, url }) => {
      const obs = await openFixture(page, url, "signals-and-contacts");
      await page.locator("canvas").focus();
      await page.keyboard.press("0");
      await page.locator("#fit").click();
      await page.waitForTimeout(250);
      await snap("sensorium-overview", "Converging passive rays, cross-fix track, and stale track on L0");
      // Hover/click the cross-fixed track to reveal spectral bands & evidence readout
      const trkPt = await page.evaluate(() => {
        const ui = window.__systemUI;
        const m = ui.state.markers.find(x => x.kind === "contact" && x.contact?.id === "trk-crossfix-1");
        const r = document.querySelector("#map").getBoundingClientRect();
        return m ? { x: m.x + r.left, y: m.y + r.top } : null;
      });
      if (trkPt) {
        await page.mouse.move(trkPt.x, trkPt.y);
        await page.waitForTimeout(250);
        await snap("contact-hover-bands", "Hovering cross-fixed contact with spectral band strip & uncertainty");
      }
      // Inject 20 dense bearing-only contacts to verify angular-sector label clustering
      const denseLabels = await page.evaluate(() => {
        const ui = window.__systemUI;
        const own = ui.state.view.own[0];
        for (let i = 0; i < 20; i++) {
          ui.state.view.contacts.push({
            id: `dense-b-${i}`, kind: "bearing", layer: 0,
            bearing: -0.7 + (i % 7) * 0.09 + Math.floor(i / 7) * 0.65,
            sigma: 0.04, epoch: ui.state.view.time - 4, receivedAt: ui.state.view.time - 3, deliveredAt: ui.state.view.time - 2,
            ownerId: own.id, receiverId: own.id, receiverX: own.x, receiverY: own.y,
            bands: i % 5 === 0 ? { capture: "present", drive: "present" } : { drive: "present" }
          });
        }
        ui.render();
        return ui.state.labelBounds.length;
      });
      await page.mouse.move(960, 540);
      await page.waitForTimeout(200);
      await snap("dense-bearings-clustered", "22 bearing-only rays clustered into crisp sector labels");
      // Open Intelligence / Evidence dialog via corner menu
      const menuBtn = page.locator("#menuToggle");
      if (await menuBtn.isVisible().catch(() => false)) {
        await menuBtn.click();
        const intelBtn = page.locator("#openIntel, #menuIntel, button:has-text('Intelligence'), button:has-text('Evidence')").first();
        if (await intelBtn.isVisible().catch(() => false)) {
          await intelBtn.click();
          await page.waitForTimeout(200);
          await snap("intel-dialog", "On-demand intelligence evidence dialog");
        }
      }
      return { contacts: obs.contacts.length, denseLabels };
    });

    // 6. Tracking & Engaging Enemy Contacts
    await runWorkflow("06-track-and-engage", "Sensors, jammers, deceiver bands, lasers, shields & context menu", async ({ page, snap, url }) => {
      const obs = await openFixture(page, url, "track-and-engage");
      await page.locator("canvas").focus();
      await page.keyboard.press("0");
      await page.evaluate(() => {
        const ui = window.__systemUI;
        ui.state.camera = { x: 100, y: 100, radius: 5200 };
        ui.state.selected.clear(); ui.state.selected.add(ui.state.view.own[0].id);
        ui.render();
      });
      await page.waitForTimeout(250);
      // Open Weapons drawer
      const wTab = page.locator('#planning details summary:has-text("Weapons"), [data-drawer="weapons"], #weaponsDrawer > summary').first();
      if (await wTab.isVisible().catch(() => false)) await wTab.click();
      await page.waitForTimeout(200);
      await snap("weapons-fire-control", "Selected cruiser with Weapons/fire-control readout & ranged target");
      // Open Systems drawer (sensor, jammer, deceiver 7-band) and filter to EW to show 7-band deceiver controls
      const sTab = page.locator('#planning details summary:has-text("Systems"), #systemsDrawer > summary').first();
      if (await sTab.isVisible().catch(() => false)) await sTab.click();
      await page.waitForTimeout(150);
      await page.selectOption("#effect", "conceal").catch(() => {});
      const ewPill = page.locator('#systemSettings [data-subtab="deceiver"]').first();
      if (await ewPill.isVisible().catch(() => false)) await ewPill.click();
      await page.waitForTimeout(250);
      await snap("systems-ew-deceiver", "Systems drawer with EW filter active and 7-band deceiver controls");
      // Right-click ranged enemy contact to inspect contextual target menu
      const trkPt = await page.evaluate(() => {
        const ui = window.__systemUI;
        const m = ui.state.markers.find(x => x.kind === "contact" && x.contact?.id === "trk-raider-1");
        const r = document.querySelector("#map").getBoundingClientRect();
        return m ? { x: m.x + r.left, y: m.y + r.top } : null;
      });
      if (trkPt) {
        await page.mouse.click(trkPt.x, trkPt.y, { button: "right" });
        await page.waitForTimeout(200);
        await snap("contact-context-menu", "Right-click context menu on ranged enemy contact");
        await page.keyboard.press("Escape");
      }
      return { contacts: obs.contacts.length };
    });

    // 7. Issuing Orders to Captains
    await runWorkflow("07-captain-orders", "Captain directives, watch programs, presets & response drawer", async ({ page, snap, url }) => {
      await openFixture(page, url, "track-and-engage");
      await page.locator("canvas").focus();
      await page.keyboard.press("0");
      await page.locator("#fit").click();
      await page.evaluate(() => {
        const ui = window.__systemUI;
        ui.state.selected.clear(); ui.state.selected.add(ui.state.view.own[0].id);
        ui.render();
      });
      await page.waitForTimeout(200);
      // Open Captain drawer (#damagePolicy), stage burn + deterministic compiled captain preset + briefing
      await page.locator('[data-mission="burn"]').click();
      await page.waitForTimeout(150);
      await page.locator("#damagePolicy > summary").click();
      await page.waitForTimeout(150);
      await page.selectOption("#captainPosture", "evade-and-shield");
      await page.fill("#captainDirective", "Hold range; screen Vanguard on flank");
      await page.waitForTimeout(250);
      const standingCap = await page.locator("#captainStanding").textContent();
      const compiledKeys = await page.evaluate(() => {
        const g = window.__systemUI.state.groups.find(x => x.captain);
        return g ? { hasFlight: !!g.flight, flightMode: g.flight?.mode, captainKeys: Object.keys(g.captain || {}) } : null;
      });
      await snap("response-drawer", "Ship Captain drawer with staged compiled preset, briefing & damage reflex");
      return { standingCap: (standingCap || "").trim(), compiledKeys };
    });

    // 8. Large-Fleet Solar-System Management, Casualties & Turn Playback
    await runWorkflow("08-large-fleet-playback", "14-hull multi-layer fleet, losses, hardware strip & turn playback", async ({ page, snap, url }) => {
      const obs = await openFixture(page, url, "large-fleet-playback");
      await page.locator("canvas").focus();
      await page.keyboard.press("0");
      await page.locator("#fit").click();
      await page.waitForTimeout(250);
      await snap("large-fleet-l0-incidents", "14-hull fleet L0 overview with destroyed/damaged ships & incident chips");
      // Click damaged hull incident chip
      await page.locator('#incidentChips [data-focus-ship="a-2"]').click();
      await page.waitForTimeout(250);
      await snap("damaged-hull-hardware", "Focused damaged Vanguard 1 showing inline hardware strip & lost warhead");
      // Open Fleet topology drawer by clicking lost warhead pill
      await page.locator("#selectedHardware .hw-pill.lost").click();
      await page.waitForTimeout(200);
      await snap("fleet-module-topology", "Expanded Fleet module topology for damaged hull");
      // Fit L0 encounter area so Relic Courier, Vanguard 1 & Hostile 0 are clearly visible in playback
      await page.evaluate(() => {
        const ui = window.__systemUI;
        ui.state.selected.clear(); ui.render();
        ui.state.camera = { x: 200, y: 100, radius: 4200 };
        ui.draw();
      });
      // Scrub to pre-kill epoch (t=2100s) to verify zero future damage leakage
      await page.evaluate(() => {
        const el = document.querySelector("#mapTime");
        el.value = "2100";
        el.dispatchEvent(new Event("input", { bubbles: true }));
      });
      await page.waitForTimeout(200);
      const preKillCheck = await page.evaluate(() => ({
        phaseReadout: document.querySelector("#phaseReadout")?.textContent?.trim(),
        errorText: document.querySelector("#errorMessage")?.textContent?.trim(),
        futureChipCount: document.querySelectorAll("#incidentChips [data-focus-ship]").length
      }));
      // Scrub to kill epoch (t=2180s) and use HUD-aware Frame so all hulls clear the incident card and scrubber
      await page.evaluate(() => {
        const el = document.querySelector("#mapTime");
        el.value = "2180";
        el.dispatchEvent(new Event("input", { bubbles: true }));
      });
      await page.waitForTimeout(150);
      await page.locator("#timeFrame").click();
      await page.waitForTimeout(250);
      await snap("turn-playback-kill-epoch", "Scrubbed to kill epoch (t=2180s) with HUD-cleared framing, trails, incoming beam & amber kill burst");
      // Scrub to own fire epoch (t=2215s)
      await page.evaluate(() => {
        const el = document.querySelector("#mapTime");
        el.value = "2215";
        el.dispatchEvent(new Event("input", { bubbles: true }));
      });
      await page.waitForTimeout(250);
      const fireEpochCheck = await page.evaluate(() => ({
        phaseReadout: document.querySelector("#phaseReadout")?.textContent?.trim(),
        errorText: document.querySelector("#errorMessage")?.textContent?.trim()
      }));
      await snap("turn-playback-laser-fire", "Scrubbed to laser fire epoch (t=2215s) showing gold laser fire beams & synced clock");
      return { hullCount: obs.own.length, preKillCheck, fireEpochCheck };
    });
  } finally {
    await browser.close();
    await server.shutdown();
    await fs.rm(logDir, { recursive: true, force: true });
  }

  const summary = {
    generatedAt: new Date().toISOString(),
    outDir,
    totalWorkflows: results.length,
    passedWorkflows: results.filter(r => r.status === "ok").length,
    totalShots: results.reduce((n, r) => n + r.shots.length, 0),
    totalPageErrors: results.reduce((n, r) => n + r.pageErrors.length, 0),
    results
  };
  await fs.writeFile(path.join(outDir, "report.json"), JSON.stringify(summary, null, 2) + "\n");
  console.log(`\nSaved UX Council report (${summary.passedWorkflows}/${summary.totalWorkflows} ok, ${summary.totalShots} shots) to ${path.join(outDir, "report.json")}`);
  if (summary.passedWorkflows < summary.totalWorkflows || summary.totalPageErrors > 0) process.exitCode = 1;
}

/** Optional standalone interactive fixture server so council judges can inspect/play any fixture live. */
async function serveFixture(fixtureName, port) {
  const logDir = await fs.mkdtemp(path.join(os.tmpdir(), "cbeams-council-serve-"));
  const server = createGameServer({ logDir, liveReplay: false });
  await new Promise(r => server.listen(port, "127.0.0.1", r));
  console.log(`Server listening on http://127.0.0.1:${server.address().port}/system.html (fixture helper ready: ${fixtureName || "live"})`);
  process.on("SIGINT", async () => { await server.shutdown(); await fs.rm(logDir, { recursive: true, force: true }); process.exit(0); });
}

if (require.main === module) {
  const args = process.argv.slice(2);
  const get = flag => { const i = args.indexOf(flag); return i >= 0 ? args[i + 1] : null; };
  if (args.includes("--serve")) {
    serveFixture(get("--serve"), Number(get("--port") || 4173)).catch(e => { console.error(e); process.exit(1); });
  } else {
    const out = path.resolve(get("--out") || ".test-work/ux-council/round-1");
    runSuite(out).catch(e => { console.error(e); process.exit(1); });
  }
}

module.exports = { buildFixtureObservation, openFixture, collectMetrics, runSuite };
