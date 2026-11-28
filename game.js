/* Human-playable tactical UI. Talks only to window.TacticalGame (game-model.js); never reads enemy truth
 * except the explicitly labelled post-replay debrief built from resolve().truthFrames. */
(function () {
  "use strict";
  const $ = id => document.getElementById(id);
  const TG = window.TacticalGame;
  const UI = window.TacticalUI;
  const STORE_KEY = "cbeams.tactical.v1";
  const TAU = Math.PI * 2, DEG = 180 / Math.PI, MIN_WIDTH = 0.09;
  const VEL_LEAD = 10; // velocity handle sits at position + v * VEL_LEAD seconds
  // Mirrors game-model.js validatePlan initial speed limits so drags stay legal.
  const SPEED_CAP = { attacker: 7, defender: 4 };
  const ARC_KINDS = ["shield", "sensor", "deceiver", "laser"];
  const ARC_R = { shield: 42, sensor: 64, deceiver: 86, laser: 108 };
  const ARC_LABEL = { shield: "Shield", sensor: "Sensor", deceiver: "Deceiver", laser: "Laser" };
  const MODULE_LABEL = { drive: "Drive", sensor: "Sensor", laser: "Laser", warhead: "Warhead", shield: "Shield", deceiver: "Deceiver", "quantum-endpoint": "Quantum endpoint" };
  const MODULE_ORDER = ["drive", "sensor", "laser", "warhead", "shield", "deceiver", "quantum-endpoint"];
  const clone = v => {
    if (v === undefined || v === null) return v;
    if (typeof v === "number") return Number.isFinite(v) ? v === 0 ? 0 : v : null;
    if (typeof v !== "object") return v;
    if (Array.isArray(v)) return v.map(x => x === undefined || typeof x === "symbol" || typeof x === "function" ? null : clone(x));
    const out = {};
    for (const k of Object.keys(v)) if (v[k] !== undefined && typeof v[k] !== "symbol" && typeof v[k] !== "function") out[k] = clone(v[k]);
    return out;
  };
  const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
  const fin = v => typeof v === "number" && Number.isFinite(v);
  const wrap = a => { a = a % TAU; return a < 0 ? a + TAU : a; };
  const angDiff = (a, b) => { let d = (a - b) % TAU; if (d > Math.PI) d -= TAU; if (d < -Math.PI) d += TAU; return d; };
  const degOf = rad => Math.round(wrap(rad) * DEG * 10) / 10;
  const f1 = v => fin(v) ? v.toFixed(1) : "—";
  const esc = s => String(s == null ? "" : s).replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const errMsg = e => (e && e.message) || String(e);

  const S = {
    scenarios: [], scenarioId: null, role: "attacker", plan: null, validation: null,
    view: null, previewError: null, pathsStale: false,
    phase: "approach", busy: null, encounter: null, reconFrame: null, ordersById: null,
    restore: null, // {fingerprint, orders} previous main orders to restore after re-running recon
    standingOrders: null, standingPaths: [],
    frames: null, truthFrames: null, opponentFrames: null, opponentEvents: [], debriefEvents: [],
    perspective: "player", summary: null, events: [], trails: null,
    frameIndex: 0, replayTime: 0, playing: false, speed: 5, replayEnded: false,
    selectedId: null, focusId: null, hover: null, drag: null, taskSelections: {},
    cam: { x: 0, y: 0, scale: 1 }, follow: false, fitted: false,
    layers: { allArcs: false, fleetPaths: true, allContacts: false, bearings: true, truth: false },
    alias: new Map(), anchor: null, store: { plans: {} }, storageOk: true,
  };
  const fleetHistory = UI.assemblyHistory();
  const C = {};
  let canvas, ctx, W = 0, H = 0, DPR = 1, fleetEditor;
  const folded = new Map();

  function fatal(msg) { const el = $("fatal"); el.textContent = msg; el.hidden = false; }
  let toastTimer = null;
  function toast(msg, opts = {}) {
    const el = $("toast");
    el.className = "toast" + (opts.bad ? " bad" : "");
    el.innerHTML = esc(msg) + (opts.action ? ` <button type="button" class="linkish" id="toastAct">${esc(opts.action)}</button>` : "");
    el.hidden = false;
    if (opts.action) $("toastAct").onclick = () => { el.hidden = true; opts.onAction(); };
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => { el.hidden = true; }, opts.bad ? 9000 : opts.action ? 7000 : 3500);
  }

  function hideToast() { clearTimeout(toastTimer); $("toast").hidden = true; }

  /* ---------- storage ---------- */
  function readStore() {
    try {
      const raw = localStorage.getItem(STORE_KEY);
      const data = raw ? JSON.parse(raw) : {};
      S.store = data && typeof data === "object" ? data : {};
      if (!S.store.plans || typeof S.store.plans !== "object") S.store.plans = {};
    } catch (e) {
      S.store = { plans: {} };
      storageProblem(e);
    }
  }
  function storageProblem(e) {
    S.storageOk = false;
    const el = $("storageNote");
    el.textContent = "Draft is not being saved (browser storage unavailable: " + errMsg(e) + "). Your fleet is lost on reload.";
    el.hidden = false;
  }
  let saveTimer = null;
  function writeStore() {
    clearTimeout(saveTimer); saveTimer = null;
    try {
      S.store.scenarioId = S.scenarioId; S.store.role = S.role; S.store.layers = S.layers;
      S.store.assemblySealed ||= {};
      S.store.assemblySealed[planKey()] = !S.assembling;
      if (S.plan && S.plan.scenarioId === S.scenarioId && S.plan.role === S.role) S.store.plans[planKey()] = S.plan;
      localStorage.setItem(STORE_KEY, JSON.stringify(S.store));
      if (!S.storageOk) { S.storageOk = true; $("storageNote").hidden = true; }
    } catch (e) { storageProblem(e); }
  }
  function saveDraft(immediate) {
    clearTimeout(saveTimer);
    if (immediate) writeStore(); else saveTimer = setTimeout(writeStore, 200);
  }
  function flushDraft() { if (saveTimer) writeStore(); }
  const planKey = () => S.scenarioId + ":" + S.role;

  /* ---------- plan helpers ---------- */
  function mergeOrders(base, extra) {
    const out = clone(base);
    if (extra && typeof extra === "object") for (const k of Object.keys(out)) if (extra[k] && typeof extra[k] === "object") Object.assign(out[k], clone(extra[k]));
    return out;
  }
  function normalisePlan(plan) {
    for (const s of plan.ships) {
      s.modules = Object.assign({ hull: 1 }, s.modules || {});
      s.orders = mergeOrders(TG.defaultOrders(s), s.orders);
      for (const k of ["x", "y", "vx", "vy"]) if (!fin(s[k])) s[k] = 0;
      if (!s.carrierId) s.carrierId = null;
    }
    return plan;
  }
  function freshPlan() { return normalisePlan(TG.createPlan(S.scenarioId, S.role)); }
  function loadPlan() {
    const saved = S.store.plans[planKey()];
    let plan = null;
    if (saved && Array.isArray(saved.ships) && saved.scenarioId === S.scenarioId && saved.role === S.role) {
      try { plan = normalisePlan(clone(saved)); } catch (e) { toast("Saved draft was unreadable; starter layout loaded. " + errMsg(e), { bad: true }); }
    }
    let starter = null;
    try { starter = freshPlan(); } catch (e) { fatal("Could not create a plan: " + errMsg(e)); return; }
    fleetEditor.clearCountEdits();
    S.plan = plan || starter; fleetHistory.clear();
    S.assembling = !S.store.assemblySealed?.[planKey()]; S.inspected = false;
    // Defender deployment anchor = starter objective position (validatePlan allows 100 units from it).
    const obj = starter.ships.find(s => s.objective && !s.carrierId) || starter.ships[0];
    S.anchor = obj ? { x: obj.x, y: obj.y } : null;
    S.phase = "approach"; S.encounter = null; S.frames = null; S.truthFrames = null; S.restore = null;
    S.perspective = "player"; S.opponentFrames = null;
    S.ordersById = null; S.reconFrame = null; S.focusId = null; S.view = null;
    const first = S.plan.ships.find(s => s.objective) || S.plan.ships[0];
    S.selectedId = first ? first.id : null;
    S.fitted = false;
    refreshApproach(true);
  }
  const scenario = () => S.scenarios.find(s => s.id === S.scenarioId) || {};
  const planShip = id => S.plan && S.plan.ships.find(s => s.id === id);
  function costOf(ship) { try { return TG.cost(ship); } catch (e) { return NaN; } }
  function validate() {
    try { S.validation = TG.validatePlan(S.plan); }
    catch (e) {
      const spent = S.plan.ships.reduce((a, s) => a + (costOf(s) || 0), 0);
      S.validation = { valid: false, errors: [errMsg(e)], spent, budget: S.plan.budget };
    }
    return S.validation;
  }
  function refreshApproach(immediate) {
    validate();
    schedulePreview(immediate ? 0 : 90);
    renderAll();
  }
  function planChanged(opts = {}) {
    if (S.phase !== "approach") return;
    validate();
    saveDraft();
    schedulePreview();
    renderFleet(); renderTop(); renderErrors();
    if (opts.inspector) renderInspector(); else syncInspector();
    requestDraw();
  }
  function ordersChanged(opts = {}) {
    if (S.phase === "approach") return planChanged(opts);
    if (S.phase !== "orders") return;
    schedulePreview();
    renderTop(); renderFleet();
    if (opts.inspector) renderInspector(); else syncInspector();
    requestDraw();
  }

  /* ---------- preview ---------- */
  let previewTimer = null;
  function schedulePreview(delay = 90) {
    clearTimeout(previewTimer);
    S.pathsStale = true;
    previewTimer = setTimeout(runPreview, delay);
  }
  function runPreview() {
    try {
      if (S.phase === "approach") S.view = TG.preview(S.plan);
      else if (S.phase === "orders" && S.encounter) S.view = TG.previewOrders(S.encounter, S.ordersById);
      else return;
      S.previewError = null; S.pathsStale = false;
    } catch (e) {
      // Invalid drafts stay drawable from raw plan poses; paths are marked stale.
      S.previewError = errMsg(e); S.pathsStale = true;
    }
    if (!S.fitted && W) { fitView(); S.fitted = true; }
    renderErrors(); requestDraw();
  }

  /* ---------- display model ---------- */
  function geometry() {
    const v = S.view || S.reconFrame || (S.frames && S.frames[0]);
    return v ? { public: v.public, bounds: v.bounds } : { public: null, bounds: null };
  }
  function currentFrame() {
    const frames = S.perspective === "opponent" && S.replayEnded && S.opponentFrames ? S.opponentFrames : S.frames;
    return frames ? frames[clamp(S.frameIndex, 0, frames.length - 1)] : null;
  }
  function truthFrame() {
    const frame = S.truthFrames && S.truthFrames[S.frameIndex];
    return frame && S.perspective === "opponent" ? { ...frame, own: frame.own.map(s => ({ ...s, enemy: !s.enemy })) } : frame;
  }
  function visibleEvents() {
    if (S.layers.truth && S.replayEnded) return S.debriefEvents;
    return S.perspective === "opponent" && S.replayEnded ? S.opponentEvents : S.events;
  }
  function ships() {
    if (S.phase === "replay") { const f = currentFrame(); return f ? f.own.filter(s => !s.enemy) : []; }
    if (S.phase === "orders") {
      const v = S.view || S.reconFrame;
      if (!v) return [];
      return v.own.map(s => Object.assign({}, s, { orders: (S.ordersById && S.ordersById[s.id]) || s.orders }));
    }
    const alive = new Map(((S.view && S.view.own) || []).map(s => [s.id, s]));
    return (S.plan ? S.plan.ships : []).map(s => Object.assign({ alive: true }, alive.get(s.id) ? { hp: alive.get(s.id).hp } : {}, s));
  }
  function shipById(id) { return ships().find(s => s.id === id); }
  function posOf(ship, all) {
    if (ship && ship.carrierId) { const c = (all || ships()).find(s => s.id === ship.carrierId); if (c) return c; }
    return ship;
  }
  function contacts() {
    if (S.phase === "replay") { const f = currentFrame(); return (f && f.contacts) || []; }
    const v = S.view || S.reconFrame;
    if (S.phase === "orders") return (v && v.contacts) || (S.reconFrame && S.reconFrame.contacts) || [];
    return (v && v.contacts) || [];
  }
  function paths() {
    if (S.phase === "replay") return [];
    return (S.view && S.view.paths) || [];
  }
  const canEditPlan = () => S.phase === "approach" && !S.busy;
  const canEditOrders = () => (S.phase === "approach" && !S.assembling || S.phase === "orders") && !S.busy;
  function ordersFor(id) {
    if (S.phase === "approach") { const s = planShip(id); return s && s.orders; }
    if (S.phase === "orders") return S.ordersById && S.ordersById[id];
    const s = shipById(id); return s && s.orders;
  }
  function editableOrders(id) { return canEditOrders() ? ordersFor(id) : null; }

  /* ---------- camera ---------- */
  const w2s = (x, y) => [W / 2 + (x - S.cam.x) * S.cam.scale, H / 2 - (y - S.cam.y) * S.cam.scale];
  const s2w = (sx, sy) => [S.cam.x + (sx - W / 2) / S.cam.scale, S.cam.y - (sy - H / 2) / S.cam.scale];
  function fitView() {
    if (!W || !H) return;
    let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
    const add = (x, y) => { if (fin(x) && fin(y)) { minX = Math.min(minX, x); maxX = Math.max(maxX, x); minY = Math.min(minY, y); maxY = Math.max(maxY, y); } };
    // Tactical extent: own hulls, near-term own paths, and delivered ranged contacts (never enemy truth).
    // The planet is deliberately not included so it cannot push contacts off screen.
    const own = ships().filter(s => !s.carrierId && s.alive !== false);
    for (const s of own) { add(s.x - 12, s.y - 12); add(s.x + 12, s.y + 12); }
    const g = geometry();
    if (S.phase === "replay" && S.trails) {
      for (const pts of Object.values(S.trails)) for (const q of pts.slice(0, S.frameIndex + 1)) if (q) add(q.x, q.y);
    } else {
      const t0 = (S.view && S.view.time) || 0;
      for (const p of paths()) for (const q of p.points) if (q.time <= t0 + 30) add(q.x, q.y);
    }
    if (S.phase !== "approach") {
      const MAX_CONTACT_RANGE = 320; // bounded: very distant reports stay as off-screen rays rather than shrinking the map
      for (const c of contacts()) {
        const o = own.find(s => s.id === c.ownerId) || own[0];
        if (fin(c.x) && fin(c.y)) {
          if (o && Math.hypot(c.x - o.x, c.y - o.y) > MAX_CONTACT_RANGE) continue;
          const r = clamp(fin(c.positionSigma) ? c.positionSigma : 0, 6, 30);
          add(c.x - r, c.y - r); add(c.x + r, c.y + r);
        } else if (o && fin(c.bearing)) add(o.x + Math.cos(c.bearing) * 40, o.y + Math.sin(c.bearing) * 40);
      }
    }
    if (g.public && (S.phase === "approach" || !fin(minX))) { const c = g.public.center, he = g.public.halfExtent; add(c.x - he.x, c.y - he.y); add(c.x + he.x, c.y + he.y); }
    if (!fin(minX)) { minX = -100; maxX = 100; minY = -100; maxY = 100; }
    // Leave room for the overlays (toolbar/banner on top, legend/replay bar at the bottom).
    const pad = UI.mapInsets(canvas, [...document.querySelectorAll(".side")]);
    const padL = pad.left, padR = pad.right, padT = pad.top, padB = S.phase === "replay" ? Math.max(70, pad.bottom) : pad.bottom;
    const bw = Math.max(80, W - padL - padR), bh = Math.max(80, H - padT - padB);
    const dx = Math.max(40, maxX - minX), dy = Math.max(40, maxY - minY);
    S.cam.scale = clamp(Math.min(bw / dx, bh / dy), 0.2, 40);
    const bsx = padL + bw / 2, bsy = padT + bh / 2;
    S.cam.x = (minX + maxX) / 2 - (bsx - W / 2) / S.cam.scale;
    S.cam.y = (minY + maxY) / 2 + (bsy - H / 2) / S.cam.scale;
    requestDraw();
  }
  function focusSelection() {
    const s = sel(); if (!s) return fitView();
    const p = posOf(s), pad = UI.mapInsets(canvas, [...document.querySelectorAll(".side")]); S.follow = false;
    S.cam.scale = clamp(Math.min(W - pad.left - pad.right, H - pad.top - pad.bottom) / 100, .15, 60);
    S.cam.x = p.x - (pad.left - pad.right) / (2 * S.cam.scale); S.cam.y = p.y + (pad.top - pad.bottom) / (2 * S.cam.scale);
    syncToggles(); requestDraw();
  }
  function zoom(factor, point = { x: W / 2, y: H / 2 }) {
    S.follow = false; Object.assign(S.cam, UI.zoomAt(S.cam, W, H, point, factor, .15, 60));
    syncToggles(); requestDraw();
  }
  function resize() {
    const r = $("mapwrap").getBoundingClientRect();
    DPR = window.devicePixelRatio || 1;
    W = Math.max(1, r.width); H = Math.max(1, r.height);
    canvas.width = Math.round(W * DPR); canvas.height = Math.round(H * DPR);
    placeBanner();
    if (!S.fitted && S.plan) { fitView(); S.fitted = !!S.view; }
    requestDraw();
  }
  function placeBanner() {
    $("phaseBanner").style.top = "48px";
  }

  /* ---------- drawing ---------- */
  let drawPending = false;
  function requestDraw() { if (!drawPending) { drawPending = true; requestAnimationFrame(() => { drawPending = false; draw(); }); } }
  function rgba(hex, a) {
    const h = hex.replace("#", ""), n = parseInt(h.length === 3 ? h.split("").map(c => c + c).join("") : h, 16);
    return `rgba(${(n >> 16) & 255},${(n >> 8) & 255},${n & 255},${a})`;
  }
  function targetPoint(id, observerId, all) {
    if (!id) return null;
    const list = contacts();
    const c = list.find(q => q.id === id && q.ownerId === observerId) || list.find(q => q.id === id);
    if (c) {
      if (fin(c.x) && fin(c.y)) return { x: c.x, y: c.y, contact: c };
      const o = (all || ships()).find(s => s.id === c.ownerId);
      if (o && fin(c.bearing)) return { x: o.x + Math.cos(c.bearing) * 50, y: o.y + Math.sin(c.bearing) * 50, contact: c, bearingOnly: true };
    }
    const f = (all || ships()).find(s => s.id === id);
    return f ? { x: f.x, y: f.y, friendly: f } : null;
  }
  function selectedTask(ship, kind, orders) {
    const groups = orders && orders[kind] && orders[kind].groups;
    if (!groups) return null;
    return groups.find(g => g.id === S.taskSelections[`${ship.id}:${kind}`]) || groups[0];
  }
  function arcState(ship, kind, o, all, task) {
    const group = task || selectedTask(ship, kind, o);
    const b = group || o && o[kind];
    if (!b) return null;
    const epoch = S.phase === "replay" ? currentFrame().time : S.view?.time || 0;
    let active = (kind === "sensor" ? b.mode !== "off" : kind === "deceiver" ? b.effect !== "none" : !!b.enabled) &&
      TG.scheduleOn(kind === "shield" ? undefined : b.schedule, epoch);
    if (kind === "shield") active = S.phase === "replay" && ship.shieldState ? ship.shieldState.up :
      TG.shieldRaisedAt({ ...ship, modules: TG.inventory(ship), orders: o }, epoch);
    let heading = b.heading, width = b.width, tracked = null, targeter = null;
    if (b.mode === "track" && b.targetId) {
      const p = posOf(ship, all), t = targetPoint(b.targetId, ship.id, all);
      if (t && p) { heading = Math.atan2(t.y - p.y, t.x - p.x); tracked = t; }
    }
    // Replay shows the engine's actual pointing; in orders only auto arcs use the paused actual heading,
    // so fixed edits stay immediate and track arcs follow delivered estimates.
    const live = S.phase === "replay" || (S.phase === "orders" && b.mode === "auto");
    if (live) {
      const actual = group ? kind === "deceiver" ? ship.deceiverGroups?.find(g => g.id === group.id)?.heading : null :
        ship.headings && ship.headings[kind];
      if (fin(actual)) heading = actual;
      if (kind === "sensor") {
        const v = S.phase === "replay" ? currentFrame() : S.view || S.reconFrame;
        const wins = ((v && v.sensorWindows) || []).filter(w => w.ownerId === ship.id && (!group || w.groupId === group.id));
        if (wins.length) active = active && wins.some(w => w.active);
        const scout = wins.find(w => w.kind === "scout"), tg = wins.find(w => w.kind === "targeter");
        const wOf = w => fin(w.width) ? w.width : fin(w.halfAngleRad) ? 2 * w.halfAngleRad : null;
        if (scout && fin(scout.dir)) { heading = scout.dir; if (fin(wOf(scout))) width = wOf(scout); }
        if (tg && fin(tg.dir) && fin(wOf(tg)) && (!scout || wOf(tg) < wOf(scout) - 1e-3 || Math.abs(tg.dir - scout.dir) > 1e-3)) targeter = { heading: tg.dir, width: clamp(wOf(tg), MIN_WIDTH, TAU) };
      }
    }
    return { b, group, active, heading, width: clamp(fin(width) ? width : TAU, MIN_WIDTH, TAU), auto: b.mode === "auto", tracked, targeter };
  }
  function alias(id) {
    if (!S.alias.has(id)) S.alias.set(id, "K" + (S.alias.size + 1));
    return S.alias.get(id);
  }
  function shortName(id) {
    let t = String(id);
    try { t = decodeURIComponent(t); } catch (_) { /* keep raw */ }
    return t.split(":").pop();
  }
  const hasModule = (ship, type) => !!(ship && ship.modules && ship.modules[type] > 0);

  function draw() {
    if (!ctx) return;
    ctx.setTransform(DPR, 0, 0, DPR, 0, 0);
    ctx.clearRect(0, 0, W, H);
    const all = ships(), sel = all.find(s => s.id === S.selectedId);
    if (S.follow && sel && !(S.drag && S.drag.hit.type === "move")) {
      const p = posOf(sel, all), pad = UI.mapInsets(canvas, [...document.querySelectorAll(".side")]);
      S.cam.x = p.x - (pad.left - pad.right) / (2 * S.cam.scale);
      S.cam.y = p.y + (pad.top - pad.bottom) / (2 * S.cam.scale);
    }
    S.handles = [];
    $("vectorReadout").hidden = true;
    const labels = [];
    drawGrid();
    drawPublic(labels);
    if (S.phase === "replay") drawTrails(all); else drawPaths(labels);
    drawContacts(all, labels);
    if (S.layers.allArcs) for (const s of all) if (s.id !== S.selectedId && !s.carrierId && s.alive !== false) drawArcs(s, all, false, labels);
    drawBeams(labels);
    for (const s of all) if (!s.carrierId) drawShip(s, all, labels);
    if (sel && sel.alive !== false) { drawArcs(posOf(sel, all) === sel ? sel : Object.assign({}, sel, { x: posOf(sel, all).x, y: posOf(sel, all).y }), all, true, labels); drawEditHandles(sel, all, labels); }
    drawTruth(labels);
    placeLabels(labels);
  }
  function drawGrid() {
    const target = 90 / S.cam.scale, p = Math.pow(10, Math.floor(Math.log10(target)));
    const step = [1, 2, 5, 10].map(m => m * p).find(v => v >= target) || p * 10;
    const [x0, y1] = s2w(0, 0), [x1, y0] = s2w(W, H);
    ctx.lineWidth = 1;
    ctx.font = "10px system-ui, sans-serif"; ctx.fillStyle = "#2c434c";
    for (let x = Math.ceil(x0 / step) * step; x <= x1; x += step) {
      const [sx] = w2s(x, 0); ctx.strokeStyle = Math.abs(x) < 1e-9 ? "#16303a" : "#0c1a20";
      ctx.beginPath(); ctx.moveTo(sx + .5, 0); ctx.lineTo(sx + .5, H); ctx.stroke(); ctx.fillText(Math.round(x), sx + 3, H - 4);
    }
    for (let y = Math.ceil(y0 / step) * step; y <= y1; y += step) {
      const [, sy] = w2s(0, y); ctx.strokeStyle = Math.abs(y) < 1e-9 ? "#16303a" : "#0c1a20";
      ctx.beginPath(); ctx.moveTo(0, sy + .5); ctx.lineTo(W, sy + .5); ctx.stroke(); ctx.fillText(Math.round(y), 3, sy - 3);
    }
  }
  function drawPublic(labels) {
    const g = geometry().public;
    const cr = g ? g.centralRadius : 24;
    const [px, py] = w2s(0, 0), pr = cr * S.cam.scale;
    ctx.fillStyle = "#08141a"; ctx.beginPath(); ctx.arc(px, py, pr, 0, TAU); ctx.fill();
    ctx.strokeStyle = "#2f4a55"; ctx.lineWidth = 1; ctx.stroke();
    ctx.beginPath(); ctx.ellipse(px, py, pr * .35, pr, 0, 0, TAU); ctx.stroke();
    ctx.beginPath(); ctx.ellipse(px, py, pr, pr * .35, 0, 0, TAU); ctx.stroke();
    labels.push({ x: px, y: py + pr, text: "Planet", color: "#5c727a", prio: 1, small: true });
    if (!g) return;
    const c = g.center, he = g.halfExtent;
    const [ax, ay] = w2s(c.x - he.x, c.y + he.y);
    ctx.setLineDash([4, 4]); ctx.strokeStyle = rgba(C.accent, .35);
    ctx.strokeRect(ax, ay, he.x * 2 * S.cam.scale, he.y * 2 * S.cam.scale);
    ctx.setLineDash([]);
    labels.push({ x: ax, y: ay, text: "Defended region (public)", color: rgba(C.accent, .6), prio: 1, small: true });
    if (S.phase !== "approach") return;
    const [cx, cy] = w2s(c.x, c.y), sc = S.cam.scale;
    if (S.role === "attacker") {
      // Legal attacker deployment: annulus sector 150..230 around public centre within the approach half-width.
      const a0 = -(g.approachAxis + g.approachHalfWidth), a1 = -(g.approachAxis - g.approachHalfWidth);
      ctx.beginPath(); ctx.arc(cx, cy, 230 * sc, a0, a1); ctx.arc(cx, cy, 150 * sc, a1, a0, true); ctx.closePath();
      ctx.fillStyle = rgba(C.own, .05); ctx.fill(); ctx.setLineDash([5, 5]); ctx.strokeStyle = rgba(C.own, .35); ctx.stroke(); ctx.setLineDash([]);
      const mid = g.approachAxis, [lx, ly] = w2s(c.x + Math.cos(mid) * 235, c.y + Math.sin(mid) * 235);
      labels.push({ x: lx, y: ly, text: "Your arrival sector", color: rgba(C.own, .75), prio: 2, small: true });
    } else if (S.anchor) {
      const [dx, dy] = w2s(S.anchor.x, S.anchor.y);
      ctx.beginPath(); ctx.arc(dx, dy, 100 * sc, 0, TAU);
      ctx.fillStyle = rgba(C.own, .04); ctx.fill(); ctx.setLineDash([5, 5]); ctx.strokeStyle = rgba(C.own, .35); ctx.stroke(); ctx.setLineDash([]);
      labels.push({ x: dx, y: dy - 100 * sc, text: "Deployment limit (100)", color: rgba(C.own, .75), prio: 2, small: true });
      const a0 = -(g.approachAxis + g.approachHalfWidth), a1 = -(g.approachAxis - g.approachHalfWidth);
      ctx.beginPath(); ctx.arc(cx, cy, 230 * sc, a0, a1); ctx.arc(cx, cy, 150 * sc, a1, a0, true); ctx.closePath();
      ctx.setLineDash([2, 6]); ctx.strokeStyle = rgba(C.contact, .3); ctx.stroke(); ctx.setLineDash([]);
      const [lx, ly] = w2s(c.x + Math.cos(g.approachAxis) * 235, c.y + Math.sin(g.approachAxis) * 235);
      labels.push({ x: lx, y: ly, text: "Expected threat sector (public)", color: rgba(C.contact, .6), prio: 2, small: true });
    }
  }
  function drawPaths(labels) {
    if (S.phase === "orders") for (const p of S.standingPaths) {
      if (!changedOrder(p.id) || p.id !== S.selectedId && !S.layers.fleetPaths) continue;
      ctx.beginPath(); p.points.forEach((q, i) => { const [x, y] = w2s(q.x, q.y); if (i) ctx.lineTo(x, y); else ctx.moveTo(x, y); });
      ctx.strokeStyle = rgba(C.own, .3); ctx.lineWidth = 1; ctx.stroke();
    }
    for (const p of paths()) {
      const selected = p.id === S.selectedId;
      if (!selected && !S.layers.fleetPaths) continue;
      if (!p.points || p.points.length < 2) continue;
      ctx.beginPath();
      p.points.forEach((q, i) => { const [x, y] = w2s(q.x, q.y); if (i) ctx.lineTo(x, y); else ctx.moveTo(x, y); });
      ctx.strokeStyle = selected ? rgba(C.own, S.pathsStale ? .4 : .9) : rgba(C.own, S.pathsStale ? .12 : .25);
      ctx.lineWidth = selected ? 1.8 : 1;
      ctx.setLineDash(S.pathsStale || changedOrder(p.id) ? [5, 5] : []); ctx.stroke(); ctx.setLineDash([]);
      if (selected) {
        let lastTick = -1, lastLabel = null;
        for (const q of p.points) {
          const tick = Math.floor(q.time / 10 + 1e-6);
          if (tick === lastTick) continue;
          lastTick = tick;
          if (Math.abs(q.time - tick * 10) > 0.3) continue;
          const [x, y] = w2s(q.x, q.y);
          ctx.fillStyle = rgba(C.own, .9); ctx.beginPath(); ctx.arc(x, y, 2.2, 0, TAU); ctx.fill();
          if (tick % 3 === 0 && tick > 0 && (!lastLabel || Math.hypot(x - lastLabel[0], y - lastLabel[1]) > 46)) {
            ctx.font = "10px system-ui, sans-serif"; ctx.fillStyle = rgba(C.own, .75); ctx.fillText(tick * 10 + "s", x + 5, y + 12);
            lastLabel = [x, y];
          }
        }
      }
      if (p.collision) {
        const e = p.points[p.points.length - 1], [x, y] = w2s(e.x, e.y);
        ctx.strokeStyle = C.bad; ctx.lineWidth = 2;
        ctx.beginPath(); ctx.moveTo(x - 5, y - 5); ctx.lineTo(x + 5, y + 5); ctx.moveTo(x + 5, y - 5); ctx.lineTo(x - 5, y + 5); ctx.stroke();
        if (selected) labels.push({ x, y, text: `Collision t=${f1(e.time)}s`, color: C.bad, prio: 8 });
      }
    }
  }
  function drawTrails(all) {
    if (!S.trails) return;
    for (const [id, pts] of Object.entries(S.trails)) {
      if (!all.some(s => s.id === id)) continue;
      const selected = id === S.selectedId;
      if (!selected && !S.layers.fleetPaths) continue;
      ctx.beginPath();
      let n = 0;
      for (let i = 0; i <= S.frameIndex && i < pts.length; i++) {
        const q = pts[i]; if (!q) continue;
        const [x, y] = w2s(q.x, q.y); if (n++) ctx.lineTo(x, y); else ctx.moveTo(x, y);
      }
      ctx.strokeStyle = rgba(C.own, selected ? .8 : .25); ctx.lineWidth = selected ? 1.6 : 1; ctx.stroke();
    }
  }
  function drawContacts(all, labels) {
    const list = contacts();
    const observer = shipById(S.selectedId);
    for (const c of list) {
      const mine = observer && c.ownerId === observer.id;
      if (!mine && !S.layers.allContacts && c.id !== S.focusId) continue;
      const focus = c.id === S.focusId && (mine || !observer || c.ownerId === (S.focusOwner || c.ownerId));
      const a = mine || focus ? 1 : .28;
      const col = rgba(C.contact, a);
      if (c.kind === "bearing" || !(fin(c.x) && fin(c.y))) {
        if (S.layers.bearings === false && !focus) continue;
        const o = all.find(s => s.id === c.ownerId);
        if (!o || !fin(c.bearing)) continue;
        const origin = c.bearingOrigin || o;
        const [ox, oy] = w2s(origin.x, origin.y), L = Math.max(W, H);
        ctx.setLineDash([2, 5]); ctx.strokeStyle = col; ctx.lineWidth = focus ? 1.6 : 1;
        ctx.beginPath(); ctx.moveTo(ox, oy); ctx.lineTo(ox + Math.cos(c.bearing) * L, oy - Math.sin(c.bearing) * L); ctx.stroke(); ctx.setLineDash([]);
        const lx = ox + Math.cos(c.bearing) * 130, ly = oy - Math.sin(c.bearing) * 130;
        S.handles.push({ type: "contact", id: c.id, ownerId: c.ownerId, x: lx, y: ly, r: 10, z: 1 });
        if (mine || focus) labels.push({ x: lx, y: ly, text: `${alias(c.id)} · bearing ${degOf(c.bearing)}°`, color: col, prio: focus ? 9 : 4 });
        continue;
      }
      const [x, y] = w2s(c.x, c.y);
      const sig = Math.max(6, (fin(c.positionSigma) ? c.positionSigma : 0) * S.cam.scale);
      ctx.setLineDash([3, 3]); ctx.strokeStyle = col; ctx.lineWidth = focus ? 1.6 : 1;
      ctx.beginPath(); ctx.arc(x, y, sig, 0, TAU); ctx.stroke(); ctx.setLineDash([]);
      if (sig > 9) { ctx.fillStyle = rgba(C.contact, .05); ctx.fill(); }
      ctx.beginPath(); ctx.moveTo(x, y - 4.5); ctx.lineTo(x + 4.5, y); ctx.lineTo(x, y + 4.5); ctx.lineTo(x - 4.5, y); ctx.closePath();
      ctx.strokeStyle = col; ctx.lineWidth = 1.4; ctx.stroke();
      const evidence = c.shieldEvidence, epoch = S.phase === "replay" ? currentFrame().time : S.view?.time || 0;
      if (evidence?.raised && epoch - evidence.observedAt <= 10) {
        ctx.strokeStyle = rgba(C.shield, a); ctx.setLineDash([3, 3]); ctx.lineWidth = 2;
        ctx.beginPath(); ctx.arc(x, y, Math.max(13, Math.min(30, sig)),
          -evidence.heading - evidence.width / 2, -evidence.heading + evidence.width / 2);
        ctx.stroke(); ctx.setLineDash([]);
        if (focus) labels.push({ x, y: y + 15, text: `shield observed ${f1(epoch - evidence.observedAt)}s ago`, color: C.shield, prio: 8, small: true });
      }
      if (fin(c.vx) && fin(c.vy)) {
        ctx.beginPath(); ctx.moveTo(x, y); ctx.lineTo(x + c.vx * VEL_LEAD * S.cam.scale, y - c.vy * VEL_LEAD * S.cam.scale);
        ctx.strokeStyle = rgba(C.contact, a * .6); ctx.lineWidth = 1; ctx.stroke();
      }
      if (focus) { ctx.strokeStyle = C.contact; ctx.lineWidth = 1; ctx.beginPath(); ctx.arc(x, y, sig + 5, 0, TAU); ctx.stroke(); }
      S.handles.push({ type: "contact", id: c.id, ownerId: c.ownerId, x, y, r: Math.max(10, Math.min(sig, 18)), z: 1 });
      if (mine || focus || S.hover && S.hover.type === "contact" && S.hover.id === c.id)
        labels.push({ x, y, text: c.stale ? `${alias(c.id)} · LAST KNOWN ${f1(c.reportAge)}s old` :
          alias(c.id), color: col, prio: focus ? 9 : 4 });
    }
  }
  function targetName(id) {
    const f = ships().find(s => s.id === id);
    return f ? (f.name || f.id) : alias(id);
  }
  function sector(x, y, r, heading, width) {
    ctx.beginPath();
    if (width >= TAU - 1e-3) { ctx.arc(x, y, r, 0, TAU); return; }
    ctx.moveTo(x, y); ctx.arc(x, y, r, -heading - width / 2, -heading + width / 2); ctx.closePath();
  }
  function drawArcs(ship, all, selected, labels) {
    const o = ship.orders;
    if (!o) return;
    const [x, y] = w2s(ship.x, ship.y);
    for (const kind of ARC_KINDS) {
      if (!hasModule(ship, kind)) continue;
      const groups = o[kind].groups;
      const tasks = groups && S.layers.allArcs ? groups : [selectedTask(ship, kind, o)];
      for (const task of tasks) {
      const a = arcState(ship, kind, o, all, task);
      if (!a) continue;
      const col = C[kind], r = ARC_R[kind] * (selected ? 1 : .6);
      if (!a.active) {
        if (!selected) continue;
        ctx.setLineDash([1, 4]); ctx.strokeStyle = rgba(col, .35); ctx.lineWidth = 1;
        sector(x, y, r, a.heading, a.width); ctx.stroke(); ctx.setLineDash([]);
        continue;
      }
      sector(x, y, r, a.heading, a.width);
      ctx.fillStyle = rgba(col, selected ? (kind === "shield" ? .14 : .07) : .04); ctx.fill();
      ctx.strokeStyle = rgba(col, selected ? .85 : .35); ctx.lineWidth = selected ? (kind === "shield" ? 2 : 1.2) : 1;
      ctx.setLineDash(a.auto ? [6, 4] : []); ctx.stroke(); ctx.setLineDash([]);
      if (selected && a.targeter) {
        sector(x, y, r * 1.15, a.targeter.heading, a.targeter.width);
        ctx.fillStyle = rgba(col, .1); ctx.fill(); ctx.strokeStyle = rgba(col, .9); ctx.lineWidth = 1; ctx.stroke();
      }
      if (selected && a.tracked) {
        const [tx, ty] = w2s(a.tracked.x, a.tracked.y);
        ctx.setLineDash([1, 3]); ctx.strokeStyle = rgba(col, .5);
        ctx.beginPath(); ctx.moveTo(x + Math.cos(a.heading) * r, y - Math.sin(a.heading) * r); ctx.lineTo(tx, ty); ctx.stroke(); ctx.setLineDash([]);
      }
      }
    }
  }
  function drawEditHandles(sel, all, labels) {
    const p = posOf(sel, all), [x, y] = w2s(p.x, p.y);
    const o = editableOrders(sel.id);
    if (!sel.carrierId) {
      let hx = x + sel.vx * VEL_LEAD * S.cam.scale, hy = y - sel.vy * VEL_LEAD * S.cam.scale;
      const collapsed = Math.hypot(hx - x, hy - y) < 16;
      if (collapsed) { hx = x + 20; hy = y; }
      ctx.strokeStyle = rgba(C.own, .9); ctx.lineWidth = 1.5;
      if (!collapsed) {
        ctx.beginPath(); ctx.moveTo(x, y); ctx.lineTo(hx, hy); ctx.stroke();
      }
      if (S.drag && S.drag.hit.type === "vel") {
        ctx.setLineDash([2, 4]); ctx.strokeStyle = rgba(C.own, .35);
        ctx.beginPath(); ctx.arc(x, y, SPEED_CAP[S.role] * VEL_LEAD * S.cam.scale, 0, TAU); ctx.stroke(); ctx.setLineDash([]);
      }
      ctx.fillStyle = "#04080b"; ctx.strokeStyle = C.own; ctx.lineWidth = 1.6;
      ctx.beginPath(); ctx.arc(hx, hy, 6, 0, TAU); ctx.fill(); ctx.stroke();
      if (canEditPlan()) S.handles.push({ type: "vel", id: sel.id, x: hx, y: hy, r: 10, z: 5 });
      const readout = $("vectorReadout");
      readout.hidden = x < 0 || x > W || y < 0 || y > H;
      readout.style.left = `${clamp(hx + 10, 12, W - 150)}px`; readout.style.top = `${clamp(hy + 10, 76, H - 45)}px`;
      readout.textContent = `${f1(Math.hypot(sel.vx, sel.vy))} u/s / ${degOf(Math.atan2(sel.vy, sel.vx))}°`;
      readout.dataset.tip = canEditPlan() ? "Drag to set velocity in skirmish map units per second. Click for numerical precision." :
        "Current velocity in skirmish map units per second. Click for read-only values.";
    }
    if (!o) return;
    for (const kind of ARC_KINDS) {
      if (!hasModule(sel, kind)) continue;
      const a = arcState(sel, kind, o, all);
      const r = ARC_R[kind], hx = x + Math.cos(a.heading) * r, hy = y - Math.sin(a.heading) * r;
      ctx.fillStyle = "#04080b"; ctx.strokeStyle = C[kind]; ctx.lineWidth = 1.6;
      ctx.beginPath(); ctx.arc(hx, hy, 5, 0, TAU); ctx.fill(); ctx.stroke();
      if (a.b.mode !== "fixed") { ctx.fillStyle = C[kind]; ctx.beginPath(); ctx.arc(hx, hy, 2, 0, TAU); ctx.fill(); }
      S.handles.push({ type: "arc", kind, groupId: a.group?.id, id: sel.id, x: hx, y: hy, r: 9, z: 4 });
      const state = !a.active ? "off" : a.b.mode === "track" ? "track " + (a.b.targetId ? targetName(a.b.targetId) : "?") : a.b.mode;
      if (S.hover && S.hover.type === "arc" && S.hover.kind === kind || S.drag && S.drag.hit.kind === kind)
        labels.push({ x: hx, y: hy, text: `${a.group?.name || ARC_LABEL[kind]} ${degOf(a.heading)}° · ${Math.round(a.width * DEG)}° wide · ${state}`, color: C[kind], prio: 10 });
    }
    const nav = o.navigation;
    if (hasModule(sel, "drive") && (nav.mode === "burn" || nav.mode === "evasive")) {
      const r = 132, hx = x + Math.cos(nav.heading) * r, hy = y - Math.sin(nav.heading) * r;
      ctx.strokeStyle = rgba(C.nav, .7); ctx.lineWidth = 1.4;
      ctx.beginPath(); ctx.moveTo(x + Math.cos(nav.heading) * 18, y - Math.sin(nav.heading) * 18); ctx.lineTo(hx, hy); ctx.stroke();
      ctx.save(); ctx.translate(hx, hy); ctx.rotate(-nav.heading);
      ctx.fillStyle = C.nav; ctx.beginPath(); ctx.moveTo(7, 0); ctx.lineTo(-5, 5); ctx.lineTo(-5, -5); ctx.closePath(); ctx.fill(); ctx.restore();
      S.handles.push({ type: "nav", id: sel.id, x: hx, y: hy, r: 10, z: 4 });
      labels.push({ x: hx, y: hy, text: `${nav.mode === "burn" ? "Burn" : "Evasive"} ${degOf(nav.heading)}° · ${Math.round(nav.power * 100)}% · ${f1(nav.duration)}s`, color: C.nav, prio: 7, small: true });
    }
  }
  function drawShip(s, all, labels) {
    const [x, y] = w2s(s.x, s.y), selected = s.id === S.selectedId || (shipById(S.selectedId) || {}).carrierId === s.id;
    const hovered = S.hover && S.hover.type === "ship" && S.hover.id === s.id;
    if (s.alive === false) {
      ctx.strokeStyle = "#566"; ctx.lineWidth = 1.5;
      ctx.beginPath(); ctx.moveTo(x - 5, y - 5); ctx.lineTo(x + 5, y + 5); ctx.moveTo(x + 5, y - 5); ctx.lineTo(x - 5, y + 5); ctx.stroke();
      S.handles.push({ type: "ship", id: s.id, x, y, r: 10, z: 2 });
      if (selected || hovered) labels.push({ x, y, text: (s.name || s.id) + " (destroyed)", color: "#8a9a9f", prio: 9 });
      return;
    }
    if (selected) {
      ctx.fillStyle = rgba(C.accent, .1); ctx.beginPath(); ctx.arc(x, y, 17, 0, TAU); ctx.fill();
      ctx.strokeStyle = rgba(C.accent, .8); ctx.lineWidth = 1.2; ctx.beginPath(); ctx.arc(x, y, 17, 0, TAU); ctx.stroke();
    }
    if (s.objective) { ctx.strokeStyle = C.obj; ctx.lineWidth = 1.8; ctx.beginPath(); ctx.arc(x, y, 11, 0, TAU); ctx.stroke(); }
    const h = Math.hypot(s.vx, s.vy) > 1e-3 ? Math.atan2(s.vy, s.vx) : Math.PI / 2;
    ctx.save(); ctx.translate(x, y); ctx.rotate(-h);
    ctx.fillStyle = selected ? "#cfe3ff" : C.own; ctx.strokeStyle = "#04080b"; ctx.lineWidth = 1;
    ctx.beginPath(); ctx.moveTo(8, 0); ctx.lineTo(-6, 5.5); ctx.lineTo(-3.5, 0); ctx.lineTo(-6, -5.5); ctx.closePath(); ctx.fill(); ctx.stroke();
    ctx.restore();
    if (s.shieldState && s.shieldState.enabled === false) { /* shown via arc layer */ }
    const reserves = all.filter(r => r.carrierId === s.id && r.alive !== false).length;
    if (reserves) { ctx.font = "bold 10px system-ui, sans-serif"; ctx.fillStyle = C.obj; ctx.fillText("+" + reserves, x + 9, y + 14); }
    S.handles.push({ type: "ship", id: s.id, x, y, r: 12, z: 3 });
    if (selected || hovered) labels.push({ x, y, text: s.name || s.id, color: selected ? "#eef9fa" : C.own, prio: selected ? 12 : 11, bold: selected });
    else if (s.objective) labels.push({ x, y, text: s.name || s.id, color: rgba(C.obj, .8), prio: 3, small: true });
  }
  function drawBeams(labels) {
    const f = S.phase === "replay" ? (S.layers.truth && S.replayEnded && S.truthFrames ? truthFrame() : currentFrame()) : null;
    if (!f) return;
    for (const b of f.beams || []) {
      if (!b.from || !b.headPos) continue;
      const [x0, y0] = w2s(b.from.x, b.from.y), [x1, y1] = w2s(b.headPos.x, b.headPos.y);
      const ours = ships().some(s => s.id === b.actorId);
      const alpha = b.aimTrace ? Math.max(.2, .85 * (1 - b.age / 1.5)) : .95;
      ctx.strokeStyle = ours ? rgba(C.laser, alpha) : rgba(C.truth, alpha); ctx.lineWidth = b.aimTrace ? 2 : 2.5;
      ctx.setLineDash(b.aimTrace ? [7, 4] : []);
      ctx.beginPath(); ctx.moveTo(x0, y0); ctx.lineTo(x1, y1); ctx.stroke();
      ctx.setLineDash([]);
    }
    for (const bl of f.blasts || []) {
      if (!fin(bl.x)) continue;
      const [x, y] = w2s(bl.x, bl.y);
      const alpha = Math.max(.15, 1 - bl.age / 2.5), radius = Math.max(8, bl.radius * S.cam.scale);
      ctx.strokeStyle = rgba(C.contact, alpha); ctx.fillStyle = rgba(C.contact, alpha * .15); ctx.lineWidth = 2.5;
      ctx.beginPath(); ctx.arc(x, y, radius, 0, TAU); ctx.fill(); ctx.stroke();
      ctx.fillStyle = rgba(C.contact, alpha * .6); ctx.beginPath(); ctx.arc(x, y, Math.min(5, radius / 3), 0, TAU); ctx.fill();
      labels.push({ x: x + radius, y, text: (bl.trigger || "warhead").toUpperCase() + " BLAST",
        color: rgba(C.contact, alpha), bold: true, prio: 10 });
    }
  }
  function drawTruth(labels) {
    if (!(S.phase === "replay" && S.layers.truth && S.replayEnded && S.truthFrames)) return;
    const f = truthFrame();
    if (!f) return;
    for (const e of (f.own || []).filter(s => s.enemy)) {
      const [x, y] = w2s(e.x, e.y);
      ctx.strokeStyle = e.alive === false ? rgba(C.truth, .35) : C.truth; ctx.lineWidth = 2;
      ctx.beginPath(); ctx.moveTo(x - 5, y - 5); ctx.lineTo(x + 5, y + 5); ctx.moveTo(x + 5, y - 5); ctx.lineTo(x - 5, y + 5); ctx.stroke();
      const hovered = S.hover && S.hover.type === "truth" && S.hover.id === e.id;
      S.handles.push({ type: "truth", id: e.id, x, y, r: 8, z: 0 });
      labels.push({ x, y, text: "TRUTH " + (e.name && e.name !== "Opponent" ? e.name : shortName(e.id)) + (e.alive === false ? " ✕" : ""), color: C.truth, prio: hovered ? 9 : 2, small: true });
    }
  }
  function placeLabels(labels) {
    labels.sort((a, b) => b.prio - a.prio);
    const placed = [];
    for (const l of labels) {
      ctx.font = `${l.bold ? "600 " : ""}${l.small ? 11 : 12}px system-ui, sans-serif`;
      const w = ctx.measureText(l.text).width + 10, h = l.small ? 16 : 18;
      const cands = [[12, -h - 4], [12, 4], [-w - 12, -h - 4], [-w - 12, 4], [-w / 2, -h - 16], [-w / 2, 14]];
      let spot = null;
      for (const [dx, dy] of cands) {
        const r = { x: l.x + dx, y: l.y + dy, w, h };
        if (r.x < 2 || r.y < 2 || r.x + w > W - 2 || r.y + h > H - 2) continue;
        if (placed.some(p => r.x < p.x + p.w && r.x + r.w > p.x && r.y < p.y + p.h && r.y + r.h > p.y)) continue;
        spot = r; break;
      }
      if (!spot) { if (l.prio < 9) continue; spot = { x: l.x + 12, y: l.y - h - 4, w, h }; }
      placed.push(spot);
      ctx.fillStyle = "rgba(4,8,11,.82)"; ctx.fillRect(spot.x, spot.y, w, h);
      ctx.fillStyle = l.color; ctx.textBaseline = "middle"; ctx.fillText(l.text, spot.x + 5, spot.y + h / 2 + .5); ctx.textBaseline = "alphabetic";
    }
  }

  /* ---------- pointer interaction ---------- */
  function hitTest(sx, sy) {
    let best = null;
    for (const h of S.handles || []) {
      const d = Math.hypot(h.x - sx, h.y - sy);
      if (d > h.r) continue;
      if (!best || h.z > best.z || (h.z === best.z && d < best.d)) best = Object.assign({ d }, h);
    }
    return best;
  }
  const localPos = e => { const r = canvas.getBoundingClientRect(); return [e.clientX - r.left, e.clientY - r.top]; };
  function snapshotFor(hit) {
    if (!hit) return null;
    if (hit.type === "move" || hit.type === "vel") { const s = planShip(hit.id); return s && { x: s.x, y: s.y, vx: s.vx, vy: s.vy }; }
    if (hit.type === "arc" || hit.type === "nav") { const o = editableOrders(hit.id); return o && clone(o); }
    return null;
  }
  function onPointerDown(e) {
    if (e.button !== 0) return;
    canvas.focus({ preventScroll: true });
    const [sx, sy] = localPos(e);
    let hit = hitTest(sx, sy);
    if (hit && hit.type === "ship") {
      selectShip(hit.id);
      const ps = planShip(hit.id);
      if (canEditPlan() && ps && !ps.carrierId) hit = Object.assign({}, hit, { type: "move" });
    }
    if (!hit || hit.type === "contact" || hit.type === "truth" || (hit.type === "ship")) hit = Object.assign({ click: hit }, { type: "pan" });
    S.drag = { hit, sx, sy, cam: { x: S.cam.x, y: S.cam.y }, moved: false, snapshot: snapshotFor(hit) };
    canvas.setPointerCapture(e.pointerId);
    updateCursor();
  }
  function onPointerMove(e) {
    const [sx, sy] = localPos(e);
    const d = S.drag;
    if (!d) {
      const h = hitTest(sx, sy);
      const key = h ? h.type + ":" + h.id + ":" + (h.kind || "") : "";
      if (key !== (S.hoverKey || "")) { S.hover = h; S.hoverKey = key; updateCursor(); requestDraw(); }
      return;
    }
    if (!d.moved && Math.hypot(sx - d.sx, sy - d.sy) < 3) return;
    d.moved = true;
    const [wx, wy] = s2w(sx, sy);
    if (d.hit.type === "pan") {
      S.follow = false; syncToggles();
      S.cam.x = d.cam.x - (sx - d.sx) / S.cam.scale; S.cam.y = d.cam.y + (sy - d.sy) / S.cam.scale;
    } else if (d.hit.type === "move") {
      const s = planShip(d.hit.id); if (!s) return;
      s.x = Math.round(wx * 10) / 10; s.y = Math.round(wy * 10) / 10;
      S.pathsStale = true; syncInspector(); validateLive();
    } else if (d.hit.type === "vel") {
      const s = planShip(d.hit.id); if (!s) return;
      let vx = Math.round((wx - s.x) / VEL_LEAD * 100) / 100, vy = Math.round((wy - s.y) / VEL_LEAD * 100) / 100;
      const sp = Math.hypot(vx, vy), cap = SPEED_CAP[S.role];
      if (sp > cap) {
        const factor = (cap - 2 * Number.EPSILON * cap) / sp;
        vx *= factor; vy *= factor;
      }
      s.vx = vx; s.vy = vy;
      S.pathsStale = true; syncInspector(); validateLive();
    } else if (d.hit.type === "arc" || d.hit.type === "nav") {
      const o = editableOrders(d.hit.id), ship = shipById(d.hit.id); if (!o || !ship) return;
      const p = posOf(ship), h = wrap(Math.atan2(wy - p.y, wx - p.x));
      const snap = e.shiftKey ? h : Math.round(h * DEG) / DEG;
      if (d.hit.type === "nav") o.navigation.heading = snap;
      else {
        const b = d.hit.groupId ? o[d.hit.kind].groups.find(g => g.id === d.hit.groupId) : o[d.hit.kind];
        if (b.mode !== "fixed") { d.modeChanged = d.modeChanged || b.mode; b.mode = "fixed"; b.targetId = null; }
        b.heading = snap;
      }
      S.pathsStale = true; syncInspector();
    }
    requestDraw();
  }
  let liveTimer = null;
  function validateLive() { clearTimeout(liveTimer); liveTimer = setTimeout(() => { if (S.phase === "approach") { validate(); renderErrors(); renderTop(); } }, 60); }
  function onPointerUp(e) {
    const d = S.drag;
    if (!d) return;
    S.drag = null;
    try { canvas.releasePointerCapture(e.pointerId); } catch (_) { /* already released */ }
    if (!d.moved && d.hit.type === "pan") {
      const c = d.hit.click;
      if (c && c.type === "contact") { S.focusId = c.id; S.focusOwner = c.ownerId; renderInspector(); }
      else if (!c) { if (S.focusId) { S.focusId = null; renderInspector(); } }
    }
    if (d.moved && d.hit.type !== "pan") {
      if (d.modeChanged) toast(`${ARC_LABEL[d.hit.kind]} switched from ${d.modeChanged} to a fixed world heading.`);
      if (S.phase === "approach") planChanged({ inspector: true }); else ordersChanged({ inspector: true });
    }
    updateCursor(); requestDraw();
  }
  function cancelDrag() {
    const d = S.drag; if (!d) return false;
    S.drag = null;
    if (d.snapshot && (d.hit.type === "move" || d.hit.type === "vel")) Object.assign(planShip(d.hit.id), d.snapshot);
    else if (d.snapshot) { const o = editableOrders(d.hit.id); if (o) Object.assign(o, d.snapshot); }
    else if (d.hit.type === "pan") Object.assign(S.cam, d.cam);
    if (d.moved && d.hit.type !== "pan") { if (S.phase === "approach") planChanged({ inspector: true }); else ordersChanged({ inspector: true }); }
    requestDraw(); return true;
  }
  function updateCursor() {
    const d = S.drag, h = S.hover;
    canvas.className = d ? (d.hit.type === "pan" ? "grabbing" : "move") :
      !h ? "grab" : h.type === "ship" && canEditPlan() ? "move" : ["vel", "arc", "nav"].includes(h.type) ? "move" : "pointer";
  }
  function onWheel(e) {
    e.preventDefault();
    const [x, y] = localPos(e); zoom(UI.wheelFactor(e), { x, y });
  }

  /* ---------- keyboard ---------- */
  function onKey(e) {
    const t = e.target, tag = t && t.tagName;
    if (t?.closest("dialog")) return;
    if ((e.metaKey || e.ctrlKey) && e.key === "Enter") { e.preventDefault(); if ($("goBtn").getAttribute("aria-disabled") !== "true") go(); return; }
    const textEntry = tag === "INPUT" || tag === "SELECT" || tag === "TEXTAREA" || t?.isContentEditable;
    if ((e.metaKey || e.ctrlKey) && !e.altKey && e.key.toLowerCase() === "z" && S.assembling && S.phase === "approach" &&
        (!textEntry || t.matches("[data-kit-count]") && !fleetEditor.hasCountEdit(t))) {
      e.preventDefault(); traverseFleetHistory(e.shiftKey ? "redo" : "undo"); return;
    }
    if (textEntry) return;
    if (e.metaKey || e.ctrlKey || e.altKey) return;
    const k = e.key;
    if (k === "Escape") { if (!cancelDrag()) { if (!$("keysHelp").hidden) $("keysHelp").hidden = true; else if (S.focusId) { S.focusId = null; renderInspector(); requestDraw(); } } return; }
    if (k === "[" || k === "]") { cycleShip(k === "]" ? 1 : -1); e.preventDefault(); return; }
    if (k === "f" || k === "F") { focusSelection(); return; }
    if (k === "v" || k === "V") { openPrecision(); return; }
    if (k === "Home") { S.follow = false; fitView(); return; }
    if (k === "+" || k === "=" || k === "-") { zoom(k === "-" ? 1 / 1.5 : 1.5); e.preventDefault(); return; }
    if (S.phase !== "replay" && t === canvas && k.startsWith("Arrow")) {
      e.preventDefault(); S.follow = false; const d = 40 / S.cam.scale;
      S.cam.x += k === "ArrowLeft" ? -d : k === "ArrowRight" ? d : 0;
      S.cam.y += k === "ArrowUp" ? d : k === "ArrowDown" ? -d : 0; requestDraw(); return;
    }
    if (k === "l" || k === "L") { toggleLayer("follow"); return; }
    if (k === "a" || k === "A") { toggleLayer("allArcs"); return; }
    if (k === "p" || k === "P") { toggleLayer("fleetPaths"); return; }
    if (k === "k" || k === "K") { toggleLayer("allContacts"); return; }
    if (k === "?") { $("keysHelp").hidden = !$("keysHelp").hidden; return; }
    if (S.phase === "replay" && S.frames) {
      if (k === " ") { e.preventDefault(); togglePlay(); return; }
      if (k === "ArrowLeft" || k === "ArrowRight") { e.preventDefault(); seekIndex(S.frameIndex + (k === "ArrowRight" ? 1 : -1) * (e.shiftKey ? 10 : 1)); }
    }
  }
  function cycleShip(dir) {
    const list = ships().filter(s => S.phase !== "replay" || s.alive !== false || true);
    if (!list.length) return;
    const i = list.findIndex(s => s.id === S.selectedId);
    selectShip(list[(i + dir + list.length) % list.length].id);
  }
  function toggleLayer(name) {
    if (name === "follow") S.follow = !S.follow; else S.layers[name] = !S.layers[name];
    if (name === "truth" && S.layers.truth && !S.replayEnded) S.layers.truth = false;
    syncToggles(); saveDraft(); requestDraw();
  }
  function syncToggles() {
    $("followBtn").setAttribute("aria-pressed", String(S.follow));
    $("arcsBtn").setAttribute("aria-pressed", String(S.layers.allArcs));
    $("pathsBtn").setAttribute("aria-pressed", String(S.layers.fleetPaths));
    $("contactsBtn").setAttribute("aria-pressed", String(S.layers.allContacts));
    $("bearingsBtn").setAttribute("aria-pressed", String(S.layers.bearings !== false));
    const truthAvail = S.phase === "replay" && !!S.truthFrames;
    $("truthBtn").hidden = !truthAvail;
    $("truthBtn").disabled = !S.replayEnded;
    $("truthBtn").title = S.replayEnded ? "Debrief: reveal true enemy positions (never available while planning)" : "Watch the replay to the end to unlock the debrief truth view";
    $("truthBtn").setAttribute("aria-pressed", String(S.layers.truth && S.replayEnded));
    $("legendTruth").hidden = !(S.layers.truth && S.replayEnded && truthAvail);
    $("perspectiveSel").hidden = S.phase !== "replay" || !S.opponentFrames;
    $("perspectiveSel").disabled = !S.replayEnded;
    $("perspectiveSel").value = S.perspective;
    $("legendOwn").textContent = S.perspective === "opponent" && S.phase === "replay" ? "Opponent vessel" : "Your vessel";
    placeBanner();
  }
  function selectShip(id) {
    if (S.selectedId === id && S.inspected) return;
    S.inspected = !!id;
    S.selectedId = id;
    renderFleet();
    if (S.phase === "approach" && S.assembling) renderTop();
    renderInspector(); requestDraw();
  }
  function changedOrder(id) {
    return S.phase === "orders" && JSON.stringify(S.standingOrders?.[id]) !== JSON.stringify(S.ordersById?.[id]);
  }

  /* ---------- panels ---------- */
  function renderAll() { renderTop(); renderBrief(); renderFleet(); renderErrors(); renderInspector(); renderSideCards(); syncToggles(); requestDraw(); }
  const PHASES = ["approach", "recon", "orders", "replay"];
  function renderTop() {
    document.body.dataset.phase = S.phase;
    document.body.dataset.task = S.phase === "approach" && S.assembling ? "assembly" : "command";
    $("editFleet").disabled = S.phase !== "approach" || !!S.busy;
    document.querySelector(".phase-action").hidden = S.phase === "replay";
    const sel = $("scenarioSel");
    sel.value = S.scenarioId || "";
    const lockedSetup = S.phase !== "approach" || !!S.busy;
    $("abandonBtn").hidden = S.phase !== "orders" || !!S.busy;
    sel.disabled = lockedSetup;
    for (const b of document.querySelectorAll(".seg button")) { b.setAttribute("aria-checked", String(b.dataset.role === S.role)); b.disabled = lockedSetup; }
    const cur = S.busy && S.busy.kind === "recon" ? "recon" : S.busy && S.busy.kind === "resolve" ? "replay" : S.phase;
    const ci = PHASES.indexOf(cur);
    for (const li of document.querySelectorAll("#stepper li")) {
      const i = PHASES.indexOf(li.dataset.step);
      li.className = i === ci ? "now" : i < ci ? "done" : "";
      if (i === ci) li.setAttribute("aria-current", "step"); else li.removeAttribute("aria-current");
    }
    const v = S.validation || { spent: 0, budget: S.plan ? S.plan.budget : 0 };
    $("budgetText").textContent = UI.budgetReadout(v.spent, v.budget);
    $("budgetFill").style.width = (v.budget ? clamp(v.spent / v.budget, 0, 1) * 100 : 0) + "%";
    $("budget").classList.toggle("over", v.spent > v.budget);
    $("budget").hidden = S.phase !== "approach";
    const go = $("goBtn"), hint = $("goHint");
    go.classList.toggle("deploy-button", S.phase === "approach" && S.assembling);
    go.classList.toggle("engage", S.phase === "orders");
    hint.classList.remove("bad");
    const countIssues = S.phase === "approach" && S.assembling && !S.busy ? fleetEditor.countIssues() : [];
    let reasons = [];
    if (S.busy) { reasons = ["Wait for execution to finish."]; go.textContent = S.busy.kind === "recon" ? "Reconnoitring…" : "Engaging…"; hint.textContent = ""; }
    else if (S.phase === "approach") {
      go.textContent = S.assembling ? "Deploy fleet" : "Run reconnaissance";
      const n = (S.validation && S.validation.errors.length) || 0;
      if (!S.validation?.valid) reasons = S.validation?.errors.length ? S.validation.errors : ["Wait for fleet validation."];
      if (precisionInvalid) reasons = [...reasons, "Correct or close the vector editor."];
      hint.textContent = S.assembling || n ? "" : `${scenario().reconDuration || 8} s recon · weapons held`;
    } else if (S.phase === "orders") {
      go.textContent = "Lock orders & engage"; if (!S.encounter) reasons = ["Run reconnaissance first."];
      hint.textContent = `Runs t = ${f1(S.reconFrame ? S.reconFrame.time : 8)}–${scenario().duration || 120} s`;
    } else {
      go.textContent = "Revise orders";
      hint.textContent = "Resets to the recon pause";
    }
    UI.deployFeedback(go, $("skirmishDeployIssues"), S.phase === "approach" && !S.busy ? reasons : [], false,
      S.phase !== "approach" || S.busy ? reasons : countIssues.map(issue => issue.reason));
    UI.countIssueAction($("skirmishCountIssue"), countIssues);
    const excess = v.spent - v.budget;
    $("skirmishBudgetWarning").hidden = !(S.phase === "approach" && S.assembling && excess > 0);
    let banner = "";
    if (S.phase === "approach") banner = S.role === "attacker" ? "Destroy an objective" : "Keep objectives alive";
    else if (S.phase === "orders") banner = `t = ${f1(S.reconFrame && S.reconFrame.time)} s / ${Object.keys(S.ordersById).filter(changedOrder).length} DRAFT / lock executes to 120 s`;
    else if (S.phase === "replay") banner = S.layers.truth && S.replayEnded ? "DEBRIEF TRUTH — destruction causes and both fleets; never available while planning" :
      S.perspective === "opponent" ? "OPPONENT SENSORS — their vessels and delivered estimates, not your true positions" : "";
    $("phaseBanner").textContent = banner;
    $("mapwrap").classList.toggle("replaying", S.phase === "replay");
  }
  function renderBrief() {
    const sc = scenario();
    $("briefTitle").textContent = sc.name || "Scenario";
    $("missionGoal").textContent = S.role === "attacker" ? "Destroy a protected objective." : "Keep protected objectives alive.";
    $("ordersGoal").textContent = $("missionGoal").textContent;
    $("briefDesc").textContent = sc.description || "";
    $("briefText").textContent = sc.briefing || "";
    const b = sc.budgets || {};
    $("briefFacts").innerHTML =
      `<dt>Playing</dt><dd>${S.role === "attacker" ? "Attacker — destroy an objective" : "Defender — keep objectives alive"}</dd>` +
      `<dt>Budget</dt><dd>${esc(b[S.role])} pts</dd>` +
      `<dt>Recon</dt><dd>${esc(sc.reconDuration)} s, weapons &amp; launches held</dd>` +
      `<dt>Horizon</dt><dd>${esc(sc.duration)} s</dd>` +
      `<dt>Speed cap</dt><dd>${SPEED_CAP[S.role]} units/s at start</dd>`;
  }
  function modSummary(m) {
    return MODULE_ORDER.filter(t => m && m[t] > 0).map(t => (m[t] > 1 ? m[t] + "×" : "") + MODULE_LABEL[t].toLowerCase()).join(", ") || "no functional modules";
  }
  function renderFleet() {
    const all = ships(), list = $("fleetList");
    const deployed = all.filter(s => !s.carrierId), ordered = [];
    for (const s of deployed) { ordered.push(s); for (const r of all.filter(x => x.carrierId === s.id)) ordered.push(r); }
    for (const s of all) if (!ordered.includes(s)) ordered.push(s);
    list.innerHTML = ordered.map(s => {
      const c = costOf(s);
      return `<li role="option" tabindex="0" data-id="${esc(s.id)}" aria-selected="${s.id === S.selectedId}" class="${s.carrierId ? "reserve" : ""} ${s.alive === false ? "dead" : ""}">
        <span class="dot ${s.objective ? "obj" : ""}"></span><span class="nm">${s.carrierId ? "↳ " : ""}${esc(s.name || s.id)}</span>
        <span class="meta">${S.phase === "approach" ? (fin(c) ? c + " pts" : "") : s.alive === false ? "lost" : fin(s.hp) ? `HP ${Math.round(s.hp)}` : ""}${s.objective ? UI.icon("capture", "Protected objective") : ""}${changedOrder(s.id) ? UI.icon("draft", "Draft orders") : ""}</span>
        <span class="mods">${UI.moduleStrip(s.modules)}${s.objective ? " · OBJ" : ""}${changedOrder(s.id) ? UI.icon("draft", "Draft orders") : ""}</span></li>`;
    }).join("");
    $("fleetCount").textContent = `${deployed.length} deployed${all.length > deployed.length ? ` · ${all.length - deployed.length} mounted` : ""}`;
    const edit = canEditPlan() && S.assembling;
    $("fleetActions").hidden = !edit;
    $("fleetComposer").hidden = !edit;
    for (const [id, ready, action] of [["undoAssembly", fleetHistory.canUndo, "undo"], ["redoAssembly", fleetHistory.canRedo, "redo"]])
      UI.controlAvailability($(id), [!ready && `No assembly edit to ${action}.`].filter(Boolean));
    fleetEditor?.render({ scope: `${S.scenarioId}:${S.role}`, ships: S.plan.ships, costs: Object.fromEntries(MODULE_ORDER.map(t => [t, TG.MODULE_COSTS[t]])), selectedId: S.selectedId, disabled: !edit });
    const sel = planShip(S.selectedId);
    UI.controlAvailability($("addShipBtn"), [S.plan.ships.length >= 12 && "This fleet already has twelve vessels.",
      S.plan.ships.filter(s => !s.carrierId).length >= 8 && "All eight deployment slots are occupied."].filter(Boolean));
    UI.controlAvailability($("addReserveBtn"), [(!sel || sel.carrierId) && "Select a deployed vessel.",
      S.plan.ships.length >= 12 && "This fleet already has twelve vessels."].filter(Boolean));
  }
  function renderErrors() {
    const el = $("planErrors");
    el.className = "errors";
    if (S.previewError && S.phase !== "replay" && (S.phase !== "approach" || S.validation?.valid)) {
      el.className = "errors warn";
      el.innerHTML = `<b>Preview unavailable</b> — paths shown are stale.<br>${esc(S.previewError)}`;
    } else el.innerHTML = "";
  }
  function renderSideCards() {
    $("ordersBackCard").hidden = !(S.phase === "orders" && !S.busy);
    $("resultCard").hidden = !(S.phase === "replay" && S.summary);
    $("replayBar").hidden = S.phase !== "replay";
  }

  /* ---------- inspector ---------- */
  const sel = () => shipById(S.selectedId);
  function fieldAttrs(path, kind, rebuild, enabled) { return `data-path="${path}" data-kind="${kind}"${rebuild ? " data-rebuild" : ""}${enabled ? "" : " disabled"}`; }
  function numF(label, path, kind, en, opts = {}) {
    return `<label>${esc(label)}<input type="number" ${fieldAttrs(path, kind, false, en)} step="${opts.step || "any"}"${opts.min !== undefined ? ` min="${opts.min}"` : ""}${opts.max !== undefined ? ` max="${opts.max}"` : ""}></label>`;
  }
  function selF(label, path, options, en, rebuild = true) {
    return `<label class="f">${esc(label)}<select ${fieldAttrs(path, "str", rebuild, en)}>${options.map(([v, t, dis]) => `<option value="${esc(v)}"${dis ? " disabled" : ""}>${esc(t)}</option>`).join("")}</select></label>`;
  }
  function rngF(label, path, kind, en, min, max, step) {
    return `<label class="f">${esc(label)}<span class="rng"><input type="range" ${fieldAttrs(path, kind, false, en)} min="${min}" max="${max}" step="${step}"><output></output></span></label>`;
  }
  function chkF(label, path, en, rebuild = true) {
    return `<label class="f inline"><input type="checkbox" ${fieldAttrs(path, "bool", rebuild, en)}> ${esc(label)}</label>`;
  }
  function targetOptions(shipId, { enemy, allies, ranged }) {
    const opts = [];
    for (const c of contacts().filter(q => q.ownerId === shipId)) {
      if (ranged && c.kind !== "track") continue;
      opts.push([c.id, `${alias(c.id)} · ${c.stale ? "last known" : c.kind === "bearing" ? "bearing only" : "track"}${c.sourceId && c.sourceId !== shipId ? " (shared)" : ""}`]);
    }
    if (allies) for (const s of ships()) if (s.id !== shipId && !s.carrierId && s.alive !== false) opts.push([s.id, `Ally: ${s.name || s.id}`]);
    if (!opts.length) opts.push(["", enemy ? "No contacts from this vessel yet" : "No targets available", true]);
    return opts;
  }
  function headingBlock(kind, b, en, allies, base = `o.${kind}`) {
    if (b.mode === "fixed") return `<div class="kv">${numF("Heading °", base + ".heading", "deg", en, { step: 1 })}<span></span></div>`;
    if (b.mode === "track") {
      const opts = targetOptions(S.selectedId, { enemy: !allies, allies, ranged: kind === "laser" });
      if (b.targetId && !opts.some(o => o[0] === b.targetId)) opts.unshift([b.targetId, `${targetName(b.targetId)} (not currently reported)`]);
      if (!b.targetId) opts.unshift(["", "— choose —"]);
      return selF("Track", base + ".targetId", opts, en, false);
    }
    return "";
  }
  function scheduleHtml(base, en, label = "Active duty") {
    return `<div class="kv">${numF("Cycle s", base + ".period", "num", en, { min: 1, max: 120, step: .5 })}${numF("Phase s", base + ".phase", "num", en, { min: 0, max: 120, step: .5 })}</div>` +
      rngF(label, base + ".duty", "pct", en, 0, 100, 1);
  }
  function taskGroupsHtml(ship, type, en) {
    const order = ordersFor(ship.id), groups = order[type].groups, g = selectedTask(ship, type, order);
    if (!g) return "";
    const index = groups.indexOf(g), base = `o.${type}.groups.${index}`, inventory = TG.inventory(ship).filter(m => m.type === type);
    const h = [`<div class="sect"><h3><i class="c-${type}"></i>${ARC_LABEL[type]} task groups</h3>
      <label class="f">Editing group<select data-task-select="${type}" aria-label="${ARC_LABEL[type]} task group">
      ${groups.map(x => `<option value="${esc(x.id)}"${x.id === g.id ? " selected" : ""}>${esc(x.name)} (${x.moduleIds.length} modules)</option>`).join("")}</select></label>
      <label class="f">Group name<input type="text" maxlength="60" ${fieldAttrs(base + ".name", "text", false, en)}></label>
      <div class="row"><button type="button" data-task-split="${type}"${en && g.moduleIds.length > 1 ? "" : " disabled"}>Split one module</button>
      <button type="button" data-task-merge="${type}"${en && groups.length > 1 ? "" : " disabled"}>Merge all into this mission</button></div>`];
    for (const m of inventory) h.push(`<label class="f">${esc(m.id.split(":").at(-1))}${m.hp <= 0 ? " (destroyed)" : ""}
      <select data-task-module="${esc(m.id)}" data-task-system="${type}"${en ? "" : " disabled"}>
      ${groups.map(x => `<option value="${esc(x.id)}"${x.moduleIds.includes(m.id) ? " selected" : ""}>${esc(x.name)}</option>`).join("")}</select></label>`);
    if (type === "sensor") {
      h.push(selF("Mission", base + ".mode", [["fixed", "Watch fixed arc"], ["auto", "Search, then paint contacts"], ["track", "Track selected contact"], ["off", "Off"]], en));
      h.push(chkF("Active ranging", base + ".active", en));
      if (g.mode === "auto") {
        h.push(selF("Tasking policy", base + ".policy", [["coverage", "Spread coverage across contacts"], ["precision", "Concentrate on uncertain tracks"], ["pursuit", "Maintain this vessel's pursuit target"]], en));
        h.push(rngF("Focused width", base + ".focusWidth", "width", en, 6, Math.max(6, Math.round(g.width * DEG)), 1));
      }
    } else {
      h.push(selF("Effect", base + ".effect", [["none", "Off"], ["conceal", "Conceal"], ["displace", "Displace returns"], ["jam", "Jam (noise)"]], en));
      if (g.effect !== "jam") h.push(selF("Protects", base + ".signalTargetId",
        [["self", "This vessel"], ...ships().filter(x => x.id !== ship.id && !x.carrierId).map(x => [x.id, x.name || x.id])], en, false));
      h.push(selF("Facing", base + ".mode", [["fixed", "Fixed world heading"], ["track", "Face target"]], en));
    }
    h.push(headingBlock(type, g, en, true, base));
    h.push(rngF(g.mode === "auto" ? "Resting search width" : "Width", base + ".width", "width", en, 6, 360, 1));
    h.push(scheduleHtml(base + ".schedule", en));
    h.push(`<p class="hint">${g.moduleIds.filter(id => inventory.some(m => m.id === id && m.hp > 0)).length}/${g.moduleIds.length} working modules.
      Capacity stacks linearly. A module belongs to one mission only. The map handle edits this group; All arcs shows the others.</p></div>`);
    return h.join("");
  }
  function enableTaskGroups(type) {
    const ship = sel(), order = editableOrders(S.selectedId);
    if (!ship || !order) return;
    order[type].groups = TG.groupsFor(ship, type, order);
    S.taskSelections[`${ship.id}:${type}`] = order[type].groups[0]?.id;
    ordersChanged({ inspector: true });
  }
  function repairShieldSync(order) {
    const sh = order.shield;
    if (sh.strategy?.startsWith("sync-") && !hasModule(sel(), sh.syncSystem)) {
      sh.syncSystem = ["laser", "sensor", "deceiver"].find(type => hasModule(sel(), type));
      if (!sh.syncSystem) { sh.strategy = "steady"; sh.syncSystem = "laser"; toast("No synchronization source remains; shield returned to steady operation."); }
    }
    if (sh.strategy?.startsWith("sync-") && sh.syncSystem !== "laser") {
      const groups = TG.groupsFor(sel(), sh.syncSystem, order);
      if (!groups.some(g => g.id === sh.syncGroupId)) sh.syncGroupId = groups[0]?.id || null;
      if (!groups.length) { sh.strategy = "steady"; toast("Shield synchronization source removed; shield returned to steady operation."); }
    }
  }
  function renderInspector() {
    const s = sel(), root = $("insp");
    const assembling = S.phase === "approach" && S.assembling;
    for (const details of root.querySelectorAll("details[data-fold-id]")) folded.set(details.dataset.foldId, details.open);
    $("inspEmpty").hidden = !!s || assembling; root.hidden = !s || assembling;
    document.body.classList.toggle("has-selection", !!s && !!S.inspected && !assembling);
    if (!s || s.carrierId || $("vectorDialog").dataset.ship !== s.id) closePrecision(false);
    if (!s) { root.innerHTML = ""; $("vectorFields").innerHTML = ""; $("criticalWarning").hidden = true; return; }
    const ep = canEditPlan() && !!planShip(s.id), o = ordersFor(s.id), eo = !!editableOrders(s.id), m = s.modules || {};
    if (!$("vectorDialog").hidden && !precisionInvalid && !$("vectorDialog").contains(document.activeElement)) renderPrecision(ep);
    if (assembling) {
      root.replaceChildren(); $("criticalWarning").hidden = true;
      if (!$("assemblyHullSetup").hidden && $("assemblyHullSetup").dataset.ship !== s.id) $("assemblyHullSetup").hidden = true;
      return;
    }
    $("assemblyHullSetup").hidden = true;
    const c = costOf(s), h = [];
    h.push(`<div class="insp-head">${ep ? `<input type="text" aria-label="Vessel name" maxlength="40" ${fieldAttrs("ship.name", "text", false, true)}>` : `<span class="name">${esc(s.name || s.id)}</span>`}
      <span class="cost">${fin(c) && S.phase === "approach" ? c + " pts" : ""}</span></div>`);
    const chips = [];
    if (s.objective) chips.push(`<span class="chip obj">★ Objective</span>`);
    if (s.carrierId && s.alive !== false) chips.push(`<span class="chip res">Mounted on ${esc((shipById(s.carrierId) || {}).name || s.carrierId)}</span>`);
    if (s.alive === false) chips.push(`<span class="chip dead">Destroyed</span>`);
    if (S.phase !== "approach" && fin(s.hp)) chips.push(`<span class="chip" id="inspHp">HP ${Math.round(s.hp)}</span>`);
    h.push(`<div class="chips">${chips.join("")}</div>`);
    // Modules
    h.push(`<div class="sect"><h3><i class="c-mod"></i>Modules <span class="tag">installed hardware</span></h3><div class="mods">`);
    for (const t of MODULE_ORDER) {
      const n = m[t] || 0;
      if (!ep && !n) continue;
      h.push(`<span>${MODULE_LABEL[t]}</span><output>${n}</output><span class="cst">${TG.MODULE_COSTS[t]}</span>`);
    }
    h.push(`</div></div>`);
    if (o) h.push(ordersHtml(s, o, eo));
    h.push(focusHtml(s, eo));
    if (S.phase === "replay") h.push(`<p class="readonly-note">Read-only during replay. Use “Revise orders” to change them.</p>`);
    root.innerHTML = h.join("");
    for (const section of root.querySelectorAll(":scope > .sect")) {
      const heading = section.querySelector(":scope > h3"); if (!heading) continue;
      if (section.children.length === 1) { section.remove(); continue; }
      const key = heading.textContent.replace(/\s+/g, " ").trim().split(" ")[0], id = `${S.phase}:${s.id}:${key}`;
      const details = document.createElement("details"), summary = document.createElement("summary");
      details.className = "fold-section"; details.dataset.section = key; details.dataset.foldId = id;
      const kind = heading.querySelector("i")?.className.replace("c-", "");
      summary.innerHTML = UI.icon(({ nav: "burn", mod: "assembly", launch: "warhead" })[kind] || kind || "focus") + heading.innerHTML.replace(/<i[^>]*><\/i>/, "");
      heading.remove(); summary.querySelectorAll("h3").forEach(el => el.replaceWith(...el.childNodes));
      details.append(summary, ...section.childNodes);
      details.open = folded.has(id) ? folded.get(id) : key === "Navigation" && S.phase === "orders";
      details.addEventListener("toggle", () => { if (details.isConnected) folded.set(id, details.open); });
      section.replaceWith(details);
      const explanations = [...details.querySelectorAll(":scope > p.hint")];
      if (explanations.length) {
        const help = document.createElement("details"), title = document.createElement("summary");
        help.className = "task-help"; help.dataset.foldId = `${id}:help`; help.open = folded.get(help.dataset.foldId) || false; title.textContent = "How this works";
        help.append(title, ...explanations); details.append(help);
      }
    }
    bindInspector(root);
    syncInspector();
  }
  function ordersHtml(s, o, en) {
    const h = [], recon = S.phase === "approach";
    h.push(`<div class="sect"><h3>${recon ? "Recon orders" : S.phase === "orders" ? "Main orders" : "Orders"} <span class="tag">${recon ? `t 0–${scenario().reconDuration || 8} s · weapons held` : S.phase === "orders" ? "from the pause" : ""}</span></h3></div>`);
    // Navigation
    const nav = o.navigation, drive = hasModule(s, "drive");
    h.push(`<div class="sect"><h3><i class="c-nav"></i>Navigation</h3>`);
    if (!drive && !s.carrierId) h.push(`<p class="hint">No drive module: this vessel coasts.</p>`);
    else {
      h.push(selF("Mode", "o.navigation.mode", [["coast", "Coast"], ["guided", "Guided (coordinated seeker)"], ["burn", "Burn on heading"], ["evasive", "Evasive jinks"]], en));
      if (nav.mode === "burn" || nav.mode === "evasive") {
        h.push(`<div class="kv">${numF("Heading °", "o.navigation.heading", "deg", en, { step: 1 })}${numF(recon ? "Duration s" : "Duration s (from pause)", "o.navigation.duration", "num", en, { step: 1, min: 0 })}</div>`);
        h.push(rngF("Power", "o.navigation.power", "pct", en, 0, 100, 1));
      }
      if (nav.mode === "guided") {
        const opts = recon ? [["", "Any contact (coordinated)"]] : [["", "Any contact (coordinated)"], ...targetOptions(s.id, { enemy: true, ranged: true }).filter(x => !x[2])];
        h.push(selF("Target", "o.navigation.targetId", opts, en && !recon, true));
        if (recon) h.push(`<p class="hint">Specific targets become available after recon.</p>`);
        h.push(`<p class="hint">Uses locally delivered ranged tracks, including radio reports from other vessels. An onboard sensor is not required. Bearing-only lines cannot define an intercept.</p>`);
        if (nav.targetId) {
          h.push(`<p class="hint">Designated intercept: follows new reports of this contact, or extrapolates its last reported trajectory if updates stop. It will not switch targets automatically.</p>`);
          h.push(`<button type="button" data-intercept-burn${en && !s.carrierId ? "" : " disabled"}>Plot fixed intercept burn</button>`);
        }
      }
      if (nav.mode === "burn") h.push(`<p class="hint">Fixed burn, then coast. Does not change course when new sensor reports arrive.</p>`);
      if (S.phase === "orders") h.push(`<p class="hint">You can change guidance or start a new burn from this pause. Position and velocity cannot be teleported. Multi-leg burn schedules are not implemented yet.</p>`);
    }
    h.push(`</div>`);
    if (hasModule(s, "sensor") && o.sensor.groups) h.push(taskGroupsHtml(s, "sensor", en));
    else if (hasModule(s, "sensor")) {
      const b = o.sensor;
      h.push(`<div class="sect"><h3><i class="c-sensor"></i>Sensor <span class="tag">${b.mode === "off" ? "off" : b.active ? "active + passive" : "passive only"}</span></h3>`);
      h.push(selF("Pointing", "o.sensor.mode", [["auto", "Auto (cue on local contacts)"], ["fixed", "Fixed world heading"], ["track", "Track target"], ["off", "Off"]], en));
      if (b.mode !== "off") {
        h.push(headingBlock("sensor", b, en, true));
        h.push(rngF(b.mode === "auto" ? "Search width" : "Width", "o.sensor.width", "width", en, 6, 360, 1));
        h.push(`<p class="hint">${b.mode === "auto" ? "Width is the search arc; when active, the targeting channel narrows onto a locked contact automatically." : "This width applies to both the search and targeting channels."}</p>`);
        h.push(chkF("Active emission (ranges targets, reveals you)", "o.sensor.active", en, false));
        h.push(`<p class="hint">One active sensor can obtain range from the return delay. Passive lines have no range; a return still needs enough signal and propagation time.</p>`);
      }
      h.push(`<button type="button" data-task-enable="sensor"${en ? "" : " disabled"}>Configure module task groups</button></div>`);
    }
    if (hasModule(s, "shield")) {
      const b = o.shield;
      h.push(`<div class="sect"><h3><i class="c-shield"></i>Shield <span class="tag">${b.enabled ? "raised" : "lowered"}</span></h3>`);
      h.push(chkF("Raised", "o.shield.enabled", en));
      h.push(selF("Facing", "o.shield.mode", [["fixed", "Fixed world heading"], ["track", "Face target"]], en));
      h.push(headingBlock("shield", b, en, true));
      h.push(rngF("Width", "o.shield.width", "width", en, 6, 360, 1));
      h.push(selF("Timing strategy", "o.shield.strategy", [["steady", "Steady"], ["cycle", "Independent duty cycle"],
        ["sync-open", "Lower for linked laser pulses or system duty"], ["sync-closed", "Raise while linked system is on duty"]], en));
      if (b.strategy === "cycle") h.push(scheduleHtml("o.shield.schedule", en, "Raised duty"));
      if (b.strategy?.startsWith("sync-")) {
        h.push(selF("Linked system", "o.shield.syncSystem", ["laser", "sensor", "deceiver"].filter(type => hasModule(s, type)).map(type => [type, ARC_LABEL[type]]), en));
        if (b.syncSystem !== "laser") h.push(selF("Linked group", "o.shield.syncGroupId",
          TG.groupsFor(s, b.syncSystem, o).map(g => [g.id, g.name]), en));
        h.push(`<p class="hint">Uses the linked system's clock, not individual shots or returns. At 100% duty, synchronized-open means continuously lowered.</p>`);
      }
      h.push(`<p class="hint">Raised shields block outgoing laser shots in their sector; fire control tries other bearings. Sensors and deception currently pass through shields. Active shields are bright; opponents learn their arcs through delayed sensor reports.</p>`);
      h.push(`<p class="warnline" id="shieldLaserWarn"></p></div>`);
    }
    if (hasModule(s, "deceiver") && o.deceiver.groups) h.push(taskGroupsHtml(s, "deceiver", en));
    else if (hasModule(s, "deceiver")) {
      const b = o.deceiver;
      const allyOpts = [["self", "This vessel"], ...ships().filter(x => x.id !== s.id && !x.carrierId).map(x => [x.id, x.name || x.id])];
      h.push(`<div class="sect"><h3><i class="c-deceiver"></i>Deceiver <span class="tag">${b.effect}</span></h3>`);
      h.push(selF("Effect", "o.deceiver.effect", [["none", "Off"], ["conceal", "Conceal"], ["displace", "Displace returns"], ["jam", "Jam (noise)"]], en));
      if (b.effect !== "none") {
        h.push(selF("Protects", "o.deceiver.signalTargetId", allyOpts, en, false));
        h.push(selF("Facing", "o.deceiver.mode", [["fixed", "Fixed world heading"], ["track", "Face target"]], en));
        h.push(headingBlock("deceiver", b, en, true));
        h.push(rngF("Width", "o.deceiver.width", "width", en, 6, 360, 1));
      }
      h.push(`<button type="button" data-task-enable="deceiver"${en ? "" : " disabled"}>Configure module task groups</button></div>`);
    }
    if (hasModule(s, "laser")) {
      const b = o.laser;
      h.push(`<div class="sect"><h3><i class="c-laser"></i>Laser <span class="tag">${recon ? "held during recon" : b.enabled ? "weapons free" : "holding fire"}</span></h3>`);
      h.push(chkF("Weapons free", "o.laser.enabled", en));
      h.push(selF("Targeting arc", "o.laser.mode", [["auto", "Auto (any reported threat)"], ["fixed", "Fixed world heading"], ["track", "Track contact", recon]], en));
      h.push(selF("Engagement", "o.laser.firePolicy", [["standard", "Standard · fresh / 12% floor"],
        ["eliminate", "Eliminate designated enemy · speculative region", recon]], en, false));
      h.push(headingBlock("laser", b, en, false));
      h.push(rngF("Width", "o.laser.width", "width", en, 6, 360, 1));
      h.push(selF("Priority", "o.laser.priority", [["time-to-impact", "Soonest impact"], ["nearest", "Nearest"], ["threat-utility", "Greatest threat"]], en, false));
      h.push(selF("Observed shield facing us", "o.laser.shieldPriority", [["ignore", "Ignore shield evidence"],
        ["avoid", "De-prioritize shielded targets"], ["prefer", "Prioritize shielded targets"]], en, false));
      h.push(scheduleHtml("o.laser.schedule", en));
      h.push(`<p class="hint">Shield preference uses delivered observations up to 10 seconds old. It changes priority, not permission to fire.</p>`);
      h.push(`<p class="hint" title="May expose your ship; stale-region shots are speculative and correlated. No guaranteed kill.">Eliminate requires Track contact and a delivered ranged enemy target; samples its uncertainty region, including stale evidence. Friendly safety still applies.</p>`);
      h.push(`</div>`);
    }
    if (s.carrierId && s.alive !== false) {
      h.push(`<div class="sect"><h3><i class="c-launch"></i>Launch standing order</h3>`);
      h.push(selF("Pick", "o.launch.priority", [["first", "First qualifying contact"], ["grouped", "Grouped threats"], ["larger", "Larger contact"]], en, false));
      h.push(`<p class="hint">Releases are held during recon.</p></div>`);
    }
    return h.join("");
  }
  function focusHtml(s, en) {
    if (!S.focusId) return "";
    const c = contacts().find(q => q.id === S.focusId && q.ownerId === S.focusOwner) || contacts().find(q => q.id === S.focusId);
    if (!c) return "";
    const owner = shipById(c.ownerId), local = TG.deliveredContact({ contacts: contacts() }, s.id, c.id), mine = !!local;
    const detail = c.kind === "bearing" ? `bearing ${degOf(c.bearing)}° (no range)` : `σ ${f1(c.positionSigma)} · ${c.observations || 0} obs`;
    const btn = (act, label, ok) => `<button type="button" data-focus="${act}"${en && mine && ok ? "" : " disabled"}>${label}</button>`;
    return `<div class="focus-box"><div><span class="t">Contact ${esc(alias(c.id))}</span> <span class="muted">· ${detail}</span></div>
      <div class="muted" style="font-size:12px">Delivered estimate held by ${esc(owner ? owner.name || owner.id : c.ownerId)} — not confirmed truth.${local && local.id !== c.id ? ` This vessel has a shared copy: ${esc(alias(local.id))}.` : ""}</div>
      ${mine ? `<div class="row">${btn("sensor", "Point sensor", hasModule(s, "sensor"))}${btn("shield", "Face shield", hasModule(s, "shield"))}${btn("deceiver", "Face deceiver", hasModule(s, "deceiver"))}${btn("laser", "Laser target", hasModule(s, "laser") && local.kind === "track" && S.phase !== "approach")}${btn("guide", "Intercept contact", hasModule(s, "drive") && local.kind === "track" && S.phase !== "approach")}${btn("burn", "Plot fixed burn", hasModule(s, "drive") && !s.carrierId && local.kind === "track" && S.phase !== "approach")}</div>`
        : `<p class="hint">This report has not yet been delivered to the selected vessel. Radio sharing takes time; selecting another vessel does not bypass the delay.</p>`}</div>`;
  }
  function getRoot(path) {
    if (path.startsWith("ship.")) return canEditPlan() ? planShip(S.selectedId) : shipById(S.selectedId);
    return editableOrders(S.selectedId) || ordersFor(S.selectedId);
  }
  function getPath(path) {
    let o = getRoot(path); const parts = path.split(".").slice(1);
    for (const p of parts) { if (o == null) return undefined; o = o[p]; }
    return o;
  }
  function setPath(path, value) {
    const root = path.startsWith("ship.") ? (canEditPlan() ? planShip(S.selectedId) : null) : editableOrders(S.selectedId);
    if (!root) return false;
    const parts = path.split(".").slice(1); let o = root;
    for (const p of parts.slice(0, -1)) o = o[p];
    o[parts[parts.length - 1]] = value; return true;
  }
  function display(kind, v) {
    if (kind === "deg") return fin(v) ? degOf(v) : "";
    if (kind === "width") return fin(v) ? Math.round(v * DEG) : 360;
    if (kind === "pct") return fin(v) ? Math.round(v * 100) : 0;
    if (kind === "num") return fin(v) ? Math.round(v * 100) / 100 : "";
    return v == null ? "" : v;
  }
  function parse(kind, el) {
    if (kind === "bool") return el.checked;
    if (kind === "str") return el.value === "" ? null : el.value;
    if (kind === "text") return el.value;
    const n = parseFloat(el.value);
    if (!fin(n)) return undefined;
    if (kind === "deg") return wrap(n / DEG);
    if (kind === "width") return clamp(n / DEG, MIN_WIDTH, TAU);
    if (kind === "pct") return clamp(n / 100, 0, 1);
    return n;
  }
  function outputText(kind, v) { return kind === "width" ? Math.round(v * DEG) + "°" : kind === "pct" ? Math.round(v * 100) + "%" : String(v); }
  function syncInspector() {
    const root = $("insp");
    for (const el of document.querySelectorAll("#insp [data-path]")) {
      const kind = el.dataset.kind, v = getPath(el.dataset.path);
      if (el !== document.activeElement || el.type === "range" || el.type === "checkbox" || el.tagName === "SELECT") {
        if (kind === "bool") el.checked = !!v;
        else if (el.tagName === "SELECT") el.value = v == null ? "" : String(v);
        else el.value = display(kind, v);
      }
      if (el.type === "range") { const out = el.parentNode.querySelector("output"); if (out) out.textContent = outputText(kind, v); }
    }
    if (!$("vectorDialog").hidden && !precisionInvalid && !$("vectorDialog").contains(document.activeElement))
      renderPrecision(canEditPlan() && !!planShip(S.selectedId));
    const s = sel();
    const sp = $("inspSpeed"); if (sp && s) sp.textContent = `${f1(Math.hypot(s.vx, s.vy))} u/s · course ${degOf(Math.atan2(s.vy, s.vx))}°`;
    const hp = $("inspHp"); if (hp && s && fin(s.hp)) hp.textContent = "HP " + Math.round(s.hp);
    const warn = $("shieldLaserWarn");
    if (warn && s) {
      const o = ordersFor(s.id), all = ships();
      let msg = "";
      if (o && hasModule(s, "laser") && o.shield.enabled && o.laser.enabled) {
        const sh = arcState(s, "shield", o, all), la = arcState(s, "laser", o, all);
        const overlap = la.width >= TAU - 1e-3 || sh.width >= TAU - 1e-3 || Math.abs(angDiff(sh.heading, la.heading)) < (sh.width + la.width) / 2;
        if (overlap && sh.active) msg = Math.abs(angDiff(sh.heading, la.heading)) < sh.width / 2 && la.b.mode !== "auto"
          ? "⚠ Laser points into your raised shield: those shots will be blocked."
          : `⚠ Laser shots on bearings ${degOf(sh.heading - sh.width / 2)}°–${degOf(sh.heading + sh.width / 2)}° are blocked by your shield.`;
      }
      warn.textContent = msg;
    }
    const navigation = s && ordersFor(s.id)?.navigation;
    const target = navigation?.mode === "guided" && contacts().find(q => q.ownerId === s.id && q.id === navigation.targetId);
    const warnings = [s?.alive !== false && warn?.textContent, target?.stale && `Last known target report: ${f1(target.reportAge)} s old. Guidance is extrapolating; the target may have maneuvered or been destroyed.`].filter(Boolean);
    $("criticalWarning").textContent = warnings.join(" ");
    $("criticalWarning").hidden = !warnings.length;
  }
  function bindInspector(root) {
    for (const el of root.querySelectorAll("[data-path]")) {
      const handler = () => {
        const v = parse(el.dataset.kind, el);
        if (v === undefined) return;
        const path = el.dataset.path;
        if (path === "ship.carrierId") {
          setCarrier(v); refreshHullSetup(root, path); return;
        }
        if (path === "ship.objective") snapshotUndo("Changed the protected objective.");
        setPath(path, v);
        const order = editableOrders(S.selectedId);
        if (order && path.endsWith(".width")) {
          const part = getPath(path.slice(0, -6));
          if (part?.focusWidth > v) part.focusWidth = v;
        }
        if (order && path.endsWith(".effect") && v === "jam") getPath(path.slice(0, -7)).signalTargetId = "self";
        if (order && (path === "o.shield.syncSystem" || path === "o.shield.strategy")) repairShieldSync(order);
        const rebuild = el.hasAttribute("data-rebuild");
        if (path.startsWith("ship.")) planChanged({ inspector: rebuild }); else ordersChanged({ inspector: rebuild });
        if (path === "ship.objective") refreshHullSetup(root, path);
      };
      const live = el.type === "range" || el.type === "number" || el.type === "text";
      el.addEventListener(live ? "input" : "change", handler);
    }
    for (const b of root.querySelectorAll("[data-task-enable]")) b.addEventListener("click", () => enableTaskGroups(b.dataset.taskEnable));
    for (const el of root.querySelectorAll("[data-task-select]")) el.addEventListener("change", () => {
      S.taskSelections[`${S.selectedId}:${el.dataset.taskSelect}`] = el.value; renderInspector(); requestDraw();
    });
    for (const b of root.querySelectorAll("[data-task-split]")) b.addEventListener("click", () => {
      const type = b.dataset.taskSplit, order = editableOrders(S.selectedId), g = selectedTask(sel(), type, order);
      if (!g || g.moduleIds.length < 2) return;
      const groups = order[type].groups;
      let i = 1; while (groups.some(x => x.id === `${type}-${i}`)) i++;
      const added = { ...clone(g), id: `${type}-${i}`, name: `${ARC_LABEL[type]} group ${i}`, moduleIds: [g.moduleIds.pop()] };
      groups.push(added); S.taskSelections[`${S.selectedId}:${type}`] = added.id;
      ordersChanged({ inspector: true });
    });
    for (const b of root.querySelectorAll("[data-task-merge]")) b.addEventListener("click", () => {
      const type = b.dataset.taskMerge, order = editableOrders(S.selectedId), g = selectedTask(sel(), type, order);
      g.moduleIds = order[type].groups.flatMap(x => x.moduleIds); order[type].groups = [g];
      repairShieldSync(order); ordersChanged({ inspector: true });
    });
    for (const el of root.querySelectorAll("[data-task-module]")) el.addEventListener("change", () => {
      const type = el.dataset.taskSystem, order = editableOrders(S.selectedId), groups = order[type].groups;
      for (const g of groups) g.moduleIds = g.moduleIds.filter(id => id !== el.dataset.taskModule);
      groups.find(g => g.id === el.value).moduleIds.push(el.dataset.taskModule);
      order[type].groups = groups.filter(g => g.moduleIds.length);
      repairShieldSync(order); ordersChanged({ inspector: true });
    });
    for (const b of root.querySelectorAll("[data-focus]")) b.addEventListener("click", () => applyFocus(b.dataset.focus));
    for (const b of root.querySelectorAll("[data-intercept-burn]"))
      b.addEventListener("click", () => plotInterceptBurn(ordersFor(S.selectedId).navigation.targetId));
  }
  function applyFocus(act) {
    const o = editableOrders(S.selectedId); if (!o || !S.focusId) return;
    const local = TG.deliveredContact({ contacts: contacts() }, S.selectedId, S.focusId);
    if (!local || ["guide", "laser", "burn"].includes(act) && local.kind !== "track") {
      toast("A ranged report must reach this vessel before it can target that contact.", { bad: true }); return;
    }
    if (act === "burn") { plotInterceptBurn(local.id); return; }
    if (act === "guide") { o.navigation.mode = "guided"; o.navigation.targetId = local.id; }
    else { const task = selectedTask(sel(), act, o) || o[act]; task.mode = "track"; task.targetId = local.id;
      if (act === "shield" && !o.shield.enabled) toast("Shield faces the contact but is still lowered."); }
    ordersChanged({ inspector: true });
  }
  function plotInterceptBurn(contactId) {
    const order = editableOrders(S.selectedId);
    if (!order) return;
    try {
      order.navigation = TG.interceptBurn({ time: S.view.time, own: ships(), contacts: contacts() }, S.selectedId, contactId);
      ordersChanged({ inspector: true });
      toast("Fixed intercept burn plotted. Edit heading, power or duration; it will not react to later reports.");
    } catch (e) { toast(errMsg(e), { bad: true }); }
  }

  /* ---------- fleet editing ---------- */
  let precisionInvalid = false;
  function renderPrecision(editable) {
    const fields = $("vectorFields");
    const ship = planShip(S.selectedId) || sel();
    fields.innerHTML = `<div class="kv">${numF("X (u)", "ship.x", "num", editable)}${numF("Y (u)", "ship.y", "num", editable)}${numF("Vx (u/s)", "ship.vx", "num", editable)}${numF("Vy (u/s)", "ship.vy", "num", editable)}</div>`;
    const inputs = [...fields.querySelectorAll("input")];
    for (const input of inputs) {
      const key = input.dataset.path.slice(5);
      input.value = String(Math.round(ship[key] * 100) / 100);
      input.setAttribute("aria-describedby", "skirmishSpeedError");
      input.addEventListener("input", () => {
        const ship = planShip(S.selectedId);
        if (!ship || !canEditPlan()) return;
        input.dataset.edited = "true";
        const draft = Object.fromEntries(inputs.map(el => {
          const field = el.dataset.path.slice(5);
          return [field, el.dataset.edited ? el.valueAsNumber : ship[field]];
        }));
        const cap = SPEED_CAP[S.role], missing = Object.values(draft).some(v => !fin(v)), excessive = Math.hypot(draft.vx, draft.vy) > cap;
        precisionInvalid = missing || excessive;
        $("skirmishSpeedError").textContent = missing ? "Enter a number in every field." : excessive ? `Keep combined speed at or below ${cap} u/s.` : "";
        for (const el of inputs) el.setAttribute("aria-invalid", String(!fin(el.valueAsNumber) ||
          excessive && ["ship.vx", "ship.vy"].includes(el.dataset.path)));
        if (precisionInvalid) { renderTop(); return; }
        Object.assign(ship, draft);
        planChanged();
      });
    }
  }
  function openPrecision() {
    const s = sel(), anchor = $("vectorReadout"), panel = $("vectorDialog");
    if (!s || s.carrierId || anchor.hidden) return;
    renderPrecision(canEditPlan() && !!planShip(s.id));
    panel.dataset.ship = s.id; panel.hidden = false; anchor.setAttribute("aria-expanded", "true");
    const r = anchor.getBoundingClientRect();
    const pos = UI.placeOverlay({ width: panel.offsetWidth, height: panel.offsetHeight, x: (r.left + r.right) / 2, y: (r.top + r.bottom) / 2,
      anchorRects: [r], protectedRects: [r], obstacles: [...document.querySelectorAll(".side.left,.side.right,.expanded .cluster-modules,#assemblyHullSetup,.phase-action")]
        .filter(el => el.checkVisibility()).map(el => el.getBoundingClientRect()), nearAnchor: true });
    panel.style.left = `${pos.left}px`; panel.style.top = `${pos.top}px`;
    (panel.querySelector("input:not(:disabled)") || $("closeVectorEditor")).focus({ preventScroll: true });
  }
  function closePrecision(focus) {
    $("vectorDialog").hidden = true; $("vectorReadout").setAttribute("aria-expanded", "false");
    if (precisionInvalid) { precisionInvalid = false; $("skirmishSpeedError").textContent = ""; renderTop(); }
    if (focus && !$("vectorReadout").hidden) $("vectorReadout").focus({ preventScroll: true });
  }
  const captureFleet = () => ({ plan: clone(S.plan), selectedId: S.selectedId });
  function snapshotUndo(label, replacement = false) { fleetHistory.record(captureFleet(), label, replacement); }
  function editAssembly(action) {
    if (!canEditPlan() || !S.assembling) return;
    try {
      const result = UI.fleetEdit(S.plan.ships, action, (list, source) => {
        if (list.length >= 12 || list.filter(s => !s.carrierId).length >= 8) throw new Error("At most eight deployed vessels and twelve including reserves.");
        const base = source || planShip(S.selectedId) || S.plan.ships[0];
        let i = 1; while (list.some(s => s.id === `v${i}`)) i++;
        const ship = { id: `v${i}`, name: `Vessel ${i}`, modules: { hull: 1 }, objective: false, carrierId: null,
          x: base?.x || 0, y: base?.y || 0, vx: base?.vx || 0, vy: base?.vy || 0 };
        const speed = Math.hypot(ship.vx, ship.vy), ux = speed ? -ship.vy / speed : 0, uy = speed ? ship.vx / speed : 1;
        let offset = 12;
        while (list.some(s => !s.carrierId && Math.hypot(ship.x + ux * offset - s.x, ship.y + uy * offset - s.y) < 5)) offset += 12;
        ship.x += ux * offset; ship.y += uy * offset; ship.orders = TG.defaultOrders(ship); return ship;
      });
      snapshotUndo(UI.assemblyEditLabel(action, S.plan.ships, result));
      S.plan.ships = result.ships; S.selectedId = result.selectedId;
      planChanged({ inspector: true });
    } catch (error) { toast(errMsg(error), { bad: true }); return false; }
  }
  function renderHullSetup(s) {
    const fields = $("assemblyHullFields"), id = s.id;
    const carriers = S.plan.ships.filter(x => x.id !== id && !x.carrierId);
    const hasReserves = S.plan.ships.some(x => x.carrierId === id);
    fields.innerHTML = `${S.role === "defender" && !s.carrierId ? chkF("Protected objective", "ship.objective", true) : ""}${
      carriers.length && !s.objective ? selF("Deployment", "ship.carrierId", [["", "Deployed independently"], ...carriers.map(x => [x.id, "Mounted reserve on " + x.name, hasReserves])], true) : ""}`;
    bindInspector(fields);
  }
  function refreshHullSetup(root, path) {
    if (root !== $("assemblyHullFields") || $("assemblyHullSetup").hidden) return;
    renderHullSetup(planShip(S.selectedId));
    (root.querySelector(`[data-path="${path}"]`) || $("closeAssemblyHull")).focus({ preventScroll: true });
  }
  function showAssemblyHull(id, source) {
    const s = planShip(id), panel = $("assemblyHullSetup"), fields = $("assemblyHullFields"), r = source.getBoundingClientRect();
    selectShip(id); renderHullSetup(s);
    if (!fields.children.length) return;
    panel.dataset.ship = id; panel.hidden = false;
    const pos = UI.placeOverlay({ width: panel.offsetWidth, height: panel.offsetHeight, x: (r.left + r.right) / 2, y: (r.top + r.bottom) / 2,
      anchorRects: [r], obstacles: [...document.querySelectorAll(".side.left,.expanded .cluster-modules")].filter(el => el.checkVisibility())
        .map(el => el.getBoundingClientRect()), nearAnchor: true });
    panel.style.left = `${pos.left}px`; panel.style.top = `${pos.top}px`;
    fields.querySelector("input,select")?.focus({ preventScroll: true });
  }
  function traverseFleetHistory(action) {
    if (!S.assembling || !canEditPlan()) return;
    const entry = fleetHistory[action](captureFleet);
    const notice = UI.assemblyHistoryNotice(action, fleetHistory, entry);
    if (!entry) { fleetEditor.announce(notice); return; }
    fleetEditor.announce("");
    $("assemblyHullSetup").hidden = true;
    if (entry.replacement) fleetEditor.clearCountEdits();
    Object.assign(S, entry.snapshot);
    planChanged({ inspector: true });
    fleetEditor.announce(notice, true);
  }
  function nextId(prefix) {
    const ids = new Set(S.plan.ships.map(s => s.id));
    let i = S.plan.ships.length + 1;
    while (ids.has(prefix + i)) i++;
    return prefix + i;
  }
  function addShip() {
    if (!canEditPlan() || !S.assembling) return;
    snapshotUndo("Added a vessel.");
    const base = planShip(S.selectedId) || S.plan.ships.find(s => !s.carrierId);
    const src = base && base.carrierId ? planShip(base.carrierId) : base;
    const ship = { id: nextId("v"), name: "Vessel " + (S.plan.ships.filter(s => !s.carrierId).length + 1), modules: { hull: 1, drive: 1, sensor: 1 },
      x: 0, y: 0, vx: 0, vy: 0, objective: false, carrierId: null };
    if (src) {
      const sp = Math.hypot(src.vx, src.vy), ux = sp > 1e-3 ? -src.vy / sp : 0, uy = sp > 1e-3 ? src.vx / sp : 1;
      Object.assign(ship, { x: Math.round(src.x + ux * 12), y: Math.round(src.y + uy * 12), vx: src.vx, vy: src.vy });
    }
    ship.orders = TG.defaultOrders(ship);
    S.plan.ships.push(ship); S.selectedId = ship.id;
    planChanged({ inspector: true });
  }
  function addReserve() {
    const carrier = planShip(S.selectedId);
    if (!canEditPlan() || !S.assembling || !carrier || carrier.carrierId) return;
    snapshotUndo("Added a mounted reserve.");
    const ship = { id: nextId("r"), name: "Reserve " + (S.plan.ships.filter(s => s.carrierId).length + 1), modules: { hull: 1, drive: 1, sensor: 1, warhead: 1 },
      x: carrier.x, y: carrier.y, vx: carrier.vx, vy: carrier.vy, objective: false, carrierId: carrier.id };
    ship.orders = TG.defaultOrders(ship);
    S.plan.ships.push(ship); S.selectedId = ship.id;
    planChanged({ inspector: true });
  }
  function resetFleet() {
    if (!canEditPlan()) return;
    snapshotUndo("Restored the starter fleet.", true);
    try { S.plan = freshPlan(); } catch (e) { toast("Reset failed: " + errMsg(e), { bad: true }); return; }
    fleetEditor.clearCountEdits();
    const first = S.plan.ships.find(s => s.objective) || S.plan.ships[0];
    S.selectedId = first && first.id;
    planChanged({ inspector: true });
  }
  function setCarrier(id) {
    const s = planShip(S.selectedId); if (!s) return;
    snapshotUndo(id ? `Mounted ${s.name} as a reserve.` : `Unmounted ${s.name}.`);
    s.carrierId = id || null;
    if (id) { const c = planShip(id); if (c) Object.assign(s, { x: c.x, y: c.y, vx: c.vx, vy: c.vy }); s.objective = false; }
    else { s.x += 6; s.y += 6; }
    planChanged({ inspector: true });
  }

  /* ---------- phases ---------- */
  const fingerprint = () => JSON.stringify(S.plan);
  function startBusy(kind, label) {
    const ac = new AbortController();
    S.busy = { kind, abort: ac };
    $("busyLabel").textContent = label; $("busyProgress").value = 0; $("busy").hidden = false;
    renderAll();
    return { signal: ac.signal, onProgress: p => { if (fin(p)) $("busyProgress").value = clamp(p, 0, 1); } };
  }
  function endBusy() { S.busy = null; $("busy").hidden = true; }
  const isAbort = (e, opts) => (opts && opts.signal.aborted) || (e && (e.name === "AbortError" || /abort|cancel/i.test(errMsg(e))));
  async function go() {
    if (S.busy) return;
    if (S.phase === "approach" && S.assembling) {
      if (fleetEditor.countIssues().length) return;
      validate(); if (!S.validation.valid) { renderAll(); return; }
      closePrecision(false); S.assembling = false; saveDraft(true); renderAll(); fitView(); return;
    }
    if (S.phase === "approach") return runRecon();
    if (S.phase === "orders") return runEngage();
    if (S.phase === "replay") return revise();
  }
  async function runRecon() {
    validate();
    if (!S.validation.valid) { renderAll(); toast("Fix the listed issues before reconnaissance.", { bad: true }); return; }
    stopPlay();
    $("operationDetails").open = false;
    S.alias = new Map();
    const opts = startBusy("recon", `Reconnaissance: ${scenario().reconDuration || 8} s of sensing and deception…`);
    const fp = fingerprint();
    try {
      await window.GameRecording.begin(clone(S.plan));
      const r = await TG.begin(clone(S.plan), opts);
      endBusy();
      S.encounter = r.encounter; S.reconFrame = r.frame; S.view = r.frame; S.previewError = null; S.pathsStale = false;
      S.ordersById = {};
      for (const s of r.frame.own) if (!s.enemy) S.ordersById[s.id] = mergeOrders(TG.defaultOrders(s), s.orders);
      for (const s of S.plan.ships) if (!S.ordersById[s.id]) S.ordersById[s.id] = clone(s.orders);
      S.standingOrders = clone(S.ordersById); S.standingPaths = TG.previewOrders(S.encounter, S.standingOrders).paths;
      let restored = false;
      if (S.restore && S.restore.fingerprint === fp) {
        for (const [id, o] of Object.entries(S.restore.orders)) if (S.ordersById[id]) { S.ordersById[id] = clone(o); restored = true; }
      }
      S.phase = "orders"; S.focusId = null; S.frames = null; S.truthFrames = null; S.summary = null;
      if (!shipById(S.selectedId)) { const f = ships()[0]; S.selectedId = f && f.id; }
      S.fitted = false; // one automatic tactical fit on entering main orders; later pans/zooms are kept
      renderAll();
      schedulePreview(0);
      const n = r.frame.contacts ? r.frame.contacts.length : 0;
      toast(`Recon complete at t = ${f1(r.frame.time)} s · ${n} contact report${n === 1 ? "" : "s"}.${restored ? " Your previous main orders were restored." : ""}`);
    } catch (e) {
      endBusy(); S.encounter = null; S.phase = "approach";
      renderAll(); schedulePreview(0);
      if (isAbort(e, opts)) toast("Reconnaissance cancelled. Nothing was resumed; your plan is unchanged.");
      else { toast("Reconnaissance failed: " + errMsg(e), { bad: true }); console.error(e); }
    }
  }
  async function runEngage() {
    if (!S.encounter) return;
    stopPlay();
    const orders = clone(S.ordersById), fp = fingerprint();
    S.restore = { fingerprint: fp, orders };
    const opts = startBusy("resolve", `Engagement: executing to t = ${scenario().duration || 120} s…`);
    const enc = S.encounter;
    hideToast();
    try {
      await window.GameRecording.orders(orders);
      S.encounter = null; // consume only after orders are durable
      const r = await TG.resolve(enc, orders, { ...opts, includeDiagnostics: window.GameRecording.enabled });
      $("busyLabel").textContent = "Saving match log...";
      await window.GameRecording.finish({ summary: r.summary, diagnostics: r.diagnostics,
        debriefFire: r.debriefFire, laserTargets: r.laserTargets,
        debriefEvents: r.debriefEvents, events: r.events, opponentEvents: r.opponentEvents });
      endBusy();
      if (!r || !Array.isArray(r.frames) || !r.frames.length) throw new Error("Engagement returned no frames.");
      S.frames = r.frames; S.truthFrames = Array.isArray(r.truthFrames) && r.truthFrames.length === r.frames.length ? r.truthFrames : null;
      S.opponentFrames = r.opponentFrames || null; S.opponentEvents = r.opponentEvents || [];
      S.debriefEvents = r.debriefEvents || []; S.perspective = "player";
      S.debriefFire = r.debriefFire || [];
      S.laserTargets = r.laserTargets || [];
      S.summary = r.summary || null; S.events = (r.events || []).slice().sort((a, b) => a.time - b.time);
      S.trails = {};
      r.frames.forEach((f, i) => { for (const s of f.own) if (!s.enemy && !s.carrierId) (S.trails[s.id] = S.trails[s.id] || [])[i] = { x: s.x, y: s.y }; });
      (S.opponentFrames || []).forEach((f, i) => { for (const s of f.own) if (!s.enemy && !s.carrierId) (S.trails[s.id] = S.trails[s.id] || [])[i] = { x: s.x, y: s.y }; });
      hideToast(); S.replayFleetSig = S.replayInspSig = null;
      S.phase = "replay"; S.frameIndex = 0; S.replayTime = r.frames[0].time; S.replayEnded = false; S.layers.truth = false; S.focusId = null;
      renderAll(); renderResult(); setupReplay();
      fitView(); S.fitted = true;
      play();
    } catch (e) {
      endBusy();
      if (S.encounter === enc) {
        S.phase = "orders"; renderAll();
        toast("Orders could not be saved: " + errMsg(e) + " The simulation has not run; retry when logging is available.", { bad: true });
        return;
      }
      S.phase = "approach"; S.view = null;
      renderAll(); schedulePreview(0);
      const msg = isAbort(e, opts) ? "Engagement cancelled." : "Engagement failed: " + errMsg(e);
      toast(msg + " The paused session was consumed and cannot resume. Run reconnaissance again; your main orders will be restored.", { bad: true });
      if (!isAbort(e, opts)) console.error(e);
    }
  }
  function revise() { stopPlay(); toApproach(true); runRecon(); }
  function toApproach(keepOrders) {
    stopPlay();
    S.perspective = "player";
    if (S.phase === "orders" && keepOrders && S.ordersById) S.restore = { fingerprint: fingerprint(), orders: clone(S.ordersById) };
    S.phase = "approach"; S.encounter = null; S.frames = null; S.truthFrames = null; S.summary = null; S.view = null;
    S.reconFrame = null; S.ordersById = null; S.focusId = null; S.layers.truth = false; S.fitted = false;
    if (!planShip(S.selectedId)) { const f = S.plan.ships[0]; S.selectedId = f && f.id; }
    refreshApproach(true);
  }

  /* ---------- replay ---------- */
  let raf = null, lastTs = 0;
  function setupReplay() {
    const sc = $("scrub");
    sc.max = String(S.frames.length - 1); sc.value = "0";
    updateReplayUI();
  }
  function renderResult() {
    const sm = S.summary || {};
    const el = $("resultTitle");
    const won = sm.won;
    el.className = "result-title " + (S.replayEnded ? won === true ? "won" : won === false ? "lost" : "draw" : "");
    el.textContent = S.replayEnded ? (won === true ? "Victory — " : won === false ? "Defeat — " : "") + (sm.title || "Engagement complete") : "Playback";
    const objs = fin(sm.objectiveCount) ? ` Objectives surviving: ${sm.objectiveSurvivors}/${sm.objectiveCount}.` : "";
    $("resultDetail").textContent = S.replayEnded ? (sm.detail || "") + objs : "Events appear as they occur. Skip to result to open the debrief.";
    $("fireSummary").hidden = !(S.layers.truth && S.replayEnded);
    $("fireSummary").textContent = "Laser fire, whole match: " + (S.debriefFire || []).map(f =>
      `${f.name}: ${f.shots} shots, ${f.escapedMisses} escaped without a substantial hit; ${f.shieldHolds} own-shield holds, ${f.friendlyHolds} friendly-path holds`).join(". ");
    $("laserTargets").hidden = !(S.layers.truth && S.replayEnded);
    $("laserTargets").textContent = "Physical laser outcomes: " + ((S.laserTargets || []).map(t =>
      `${t.name}: ${t.hits} hits + ${t.grazes} grazes; ${t.fullyDeflected} fully deflected; ${f1(t.deflectedEnergy)} energy deflected, ${f1(t.damageEnergy)} module damage`).join(". ") || "no hull encounters") +
      ". Escaped misses exclude pulses still in flight and do not identify an intended true target.";
    $("eventsDetails").querySelector("summary").textContent = S.layers.truth && S.replayEnded ? "Destruction and weapon outcomes (truth)" : "Events";
    const rows = [];
    visibleEvents().forEach((ev, i) => {
      if (!S.replayEnded && ev.time > (currentFrame()?.time || 0)) return;
      const previous = rows.at(-1), text = ev.text || ev.type;
      if (previous && ev.type === "damage" && previous.text === text && ev.time - previous.end < 2) { previous.count++; previous.end = ev.time; }
      else rows.push({ i, time: ev.time, end: ev.time, text, count: 1 });
    });
    $("eventsList").innerHTML = rows.map(ev => `<li data-i="${ev.i}" tabindex="0"><span class="t">${f1(ev.time)}s</span><span>${esc(ev.text)}${ev.count > 1 ? ` ×${ev.count}` : ""}</span></li>`).join("") || `<li><span></span><span>No events yet.</span></li>`;
  }
  function indexForTime(t) {
    const f = S.frames; let lo = 0, hi = f.length - 1;
    while (lo < hi) { const mid = (lo + hi + 1) >> 1; if (f[mid].time <= t + 1e-9) lo = mid; else hi = mid - 1; }
    return lo;
  }
  function updateReplayUI() {
    if (!S.frames) return;
    const f = currentFrame(), end = S.frames[S.frames.length - 1].time;
    $("scrub").value = String(S.frameIndex);
    $("timeLabel").textContent = `t = ${f1(f.time)} / ${f1(end)} s`;
    $("playBtn").textContent = S.playing ? "❚❚" : "▶";
    $("playBtn").setAttribute("aria-label", S.playing ? "Pause" : "Play");
    if (S.frameIndex >= S.frames.length - 1 && !S.replayEnded) { S.replayEnded = true; syncToggles(); }
    renderResult();
    const s = sel(), sig = s ? `${s.id}|${s.carrierId || ""}|${s.alive !== false}` : "";
    const fsig = f.own.filter(o => !o.enemy).map(o => `${o.id}:${o.carrierId || ""}:${o.alive !== false}`).join(",");
    if (fsig !== S.replayFleetSig) { S.replayFleetSig = fsig; renderFleet(); }
    if (sig !== S.replayInspSig) { S.replayInspSig = sig; renderInspector(); } else syncInspector();
  }
  function play() {
    if (!S.frames) return;
    if (S.frameIndex >= S.frames.length - 1) { S.frameIndex = 0; S.replayTime = S.frames[0].time; }
    S.playing = true; lastTs = performance.now();
    cancelAnimationFrame(raf); raf = requestAnimationFrame(tick);
    updateReplayUI();
  }
  function stopPlay() { S.playing = false; cancelAnimationFrame(raf); if (S.frames) updateReplayUI(); }
  function togglePlay() { if (S.playing) stopPlay(); else play(); }
  function tick(ts) {
    if (!S.playing || !S.frames) return;
    const dt = Math.min(0.25, (ts - lastTs) / 1000); lastTs = ts;
    S.replayTime += dt * S.speed;
    const end = S.frames[S.frames.length - 1].time;
    if (S.replayTime >= end) { S.replayTime = end; S.playing = false; }
    const i = indexForTime(S.replayTime);
    const changed = i !== S.frameIndex;
    S.frameIndex = i;
    if (changed || !S.playing) { updateReplayUI(); renderFleetIfStatusChanged(); requestDraw(); }
    if (S.playing) raf = requestAnimationFrame(tick);
  }
  let lastAliveKey = "";
  function renderFleetIfStatusChanged() {
    const key = ships().map(s => s.id + (s.alive === false ? "x" : "")).join();
    if (key !== lastAliveKey) { lastAliveKey = key; renderFleet(); }
  }
  function seekIndex(i) {
    if (!S.frames) return;
    stopPlay();
    S.frameIndex = clamp(i, 0, S.frames.length - 1); S.replayTime = S.frames[S.frameIndex].time;
    updateReplayUI(); renderFleetIfStatusChanged(); requestDraw();
  }

  /* ---------- wiring ---------- */
  function bind() {
    fleetEditor = UI.fleetEditor($("tacticalFleetBuilder"), {
      spatial: true, rail: true, ordinary: true, accelerationUnit: "u/s²", chrome: $("fleetCard"), select: id => selectShip(id), change: editAssembly, physics: () => TG.MODULE_PHYSICS,
      countChanged: renderTop,
      newShipReason: () => S.plan.ships.length >= 12 || S.plan.ships.filter(s => !s.carrierId).length >= 8 ?
        "At most eight deployed vessels and twelve including reserves." : "",
      budget: () => S.plan.budget, emptyDrop: el => el === canvas, hullSetup: showAssemblyHull,
      rename(id, name, label) {
        const ship = planShip(id);
        snapshotUndo(label);
        ship.name = name; planChanged({ inspector: true });
      },
    });
    canvas.addEventListener("dblclick", e => { const [x, y] = localPos(e), h = hitTest(x, y); if (h?.id && shipById(h.id)) { selectShip(h.id); focusSelection(); } });
    canvas.addEventListener("pointerdown", onPointerDown);
    canvas.addEventListener("pointermove", onPointerMove);
    canvas.addEventListener("pointerup", onPointerUp);
    canvas.addEventListener("pointercancel", () => cancelDrag());
    canvas.addEventListener("pointerleave", () => { if (!S.drag && S.hover) { S.hover = null; S.hoverKey = ""; requestDraw(); } });
    canvas.addEventListener("wheel", onWheel, { passive: false });
    document.addEventListener("keydown", onKey);
    new ResizeObserver(resize).observe($("mapwrap"));
    $("scenarioSel").addEventListener("change", e => {
      if (!S.scenarios.some(s => s.id === e.target.value)) return;
      flushDraft(); S.scenarioId = e.target.value; loadPlan(); saveDraft(true);
    });
    for (const b of document.querySelectorAll(".seg button")) b.addEventListener("click", () => {
      if (S.role === b.dataset.role || S.phase !== "approach") return;
      flushDraft(); S.role = b.dataset.role; loadPlan(); saveDraft(true);
    });
    $("goBtn").addEventListener("click", go);
    $("cancelBtn").addEventListener("click", () => { if (S.busy) S.busy.abort.abort(); });
    $("fitBtn").addEventListener("click", fitView);
    $("focusBtn").onclick = focusSelection;
    $("zoomInBtn").onclick = () => zoom(1.5); $("zoomOutBtn").onclick = () => zoom(1 / 1.5);
    $("skipResult").onclick = () => { if (S.frames) seekIndex(S.frames.length - 1); };
    for (const [id, type, label] of [["fitBtn", "fit", "Fit field (Home)"], ["focusBtn", "focus", "Fit selection (F)"], ["followBtn", "follow", "Follow selection (L)"],
      ["arcsBtn", "sensor", "All sensor and shield arcs"], ["pathsBtn", "burn", "Fleet paths"], ["contactsBtn", "layers", "Fleet contacts"],
      ["bearingsBtn", "sensor", "Bearing rays"], ["truthBtn", "focus", "Debrief truth (unlocks at end)"], ["zoomInBtn", "plus", "Zoom in"],
      ["zoomOutBtn", "minus", "Zoom out"], ["skipResult", "next", "Skip to result"]]) UI.instrumentButton($(id), type, label);
    $("clearSelection").onclick = () => selectShip(null);
    $("editFleet").onclick = () => { S.assembling = true; $("operationDetails").open = false; saveDraft(true); renderAll(); };
    for (const [id, type, text] of [["clearSelection", "close", "Clear selection"], ["addShipBtn", "plus", "Add vessel"], ["addReserveBtn", "warhead", "Add mounted reserve"],
      ["resetFleetBtn", "refresh", "Restore starter fleet"], ["undoAssembly", "undo", "Undo assembly"], ["redoAssembly", "redo", "Redo assembly"], ["cancelBtn", "close", "Cancel execution"]]) UI.instrumentButton($(id), type, text);
    $("undoAssembly").onclick = () => traverseFleetHistory("undo");
    $("redoAssembly").onclick = () => traverseFleetHistory("redo");
    $("layerDetails").querySelector("summary").innerHTML = UI.icon("layers");
    UI.installHelp();
    UI.guardAvailability($("fleetCard"));
    UI.guardAvailability($("goBtn"), el => {
      fleetEditor.announce(el.getAttribute("aria-description"));
      if (S.phase === "approach" && S.assembling && !S.busy) fleetEditor.countIssues()[0]?.editor();
    });
    $("skirmishRefund").onclick = () => fleetEditor.focusRefund();
    UI.instrumentButton($("closeVectorEditor"), "close", "Close vector editor");
    $("vectorReadout").onclick = openPrecision;
    $("closeVectorEditor").onclick = () => closePrecision(true);
    $("vectorDialog").onkeydown = e => { if (e.key === "Escape") { e.stopPropagation(); closePrecision(true); } };
    UI.instrumentButton($("closeAssemblyHull"), "close", "Close hull setup");
    const closeHull = () => {
      const panel = $("assemblyHullSetup"); panel.hidden = true;
      [...$("tacticalFleetBuilder").querySelectorAll("[data-vessel]")].find(b => b.dataset.vessel === panel.dataset.ship)?.focus();
    };
    $("closeAssemblyHull").onclick = closeHull;
    $("assemblyHullSetup").onkeydown = e => { if (e.key === "Escape") { e.stopPropagation(); closeHull(); } };
    $("followBtn").addEventListener("click", () => toggleLayer("follow"));
    $("arcsBtn").addEventListener("click", () => toggleLayer("allArcs"));
    $("pathsBtn").addEventListener("click", () => toggleLayer("fleetPaths"));
    $("contactsBtn").addEventListener("click", () => toggleLayer("allContacts"));
    $("bearingsBtn").addEventListener("click", () => {
      S.layers.bearings = S.layers.bearings === false; syncToggles(); saveDraft(); requestDraw();
    });
    $("truthBtn").addEventListener("click", () => { toggleLayer("truth"); renderTop(); renderResult(); });
    $("perspectiveSel").addEventListener("change", e => {
      if (!S.replayEnded || !S.opponentFrames) return;
      S.perspective = e.target.value; S.focusId = null; S.selectedId = ships()[0]?.id;
      S.replayFleetSig = S.replayInspSig = null; renderAll(); renderResult(); updateReplayUI(); fitView();
    });
    UI.instrumentButton($("keysBtn"), "help", "All shortcuts (?)");
    $("keysBtn").addEventListener("click", () => { $("keysHelp").hidden = !$("keysHelp").hidden; });
    $("addShipBtn").addEventListener("click", addShip);
    $("addReserveBtn").addEventListener("click", addReserve);
    $("resetFleetBtn").addEventListener("click", resetFleet);
    $("replanBtn").addEventListener("click", revise);
    $("backBtn").addEventListener("click", () => toApproach(false));
    $("abandonBtn").addEventListener("click", () => { toApproach(true); toast("Back to approach. The paused recon was discarded; your main orders are kept if the plan is unchanged."); });
    $("playBtn").addEventListener("click", togglePlay);
    $("scrub").addEventListener("input", e => seekIndex(+e.target.value));
    $("speedSel").addEventListener("change", e => { S.speed = +e.target.value || 1; });
    $("fleetList").addEventListener("click", e => { const li = e.target.closest("li[data-id]"); if (li) selectShip(li.dataset.id); });
    $("fleetList").addEventListener("keydown", e => {
      const li = e.target.closest("li[data-id]"); if (!li) return;
      if (e.key === "Enter" || e.key === " ") { e.preventDefault(); selectShip(li.dataset.id); $("fleetList").querySelector(`li[data-id="${CSS.escape(li.dataset.id)}"]`)?.focus(); }
      if (e.key === "ArrowDown" || e.key === "ArrowUp") { e.preventDefault(); (e.key === "ArrowDown" ? li.nextElementSibling : li.previousElementSibling)?.focus(); }
    });
    $("eventsList").addEventListener("click", e => {
      const li = e.target.closest("li[data-i]"); if (!li) return;
      const time = visibleEvents()[+li.dataset.i].time, index = indexForTime(time);
      stopPlay();
      seekIndex(Math.min(S.frames.length - 1, index + (S.frames[index].time < time - 1e-9 ? 1 : 0)));
    });
    $("eventsList").addEventListener("keydown", e => { if (e.key === "Enter") e.target.click(); });
    window.addEventListener("pagehide", flushDraft);
    window.addEventListener("beforeunload", flushDraft);
    document.addEventListener("visibilitychange", () => { if (document.visibilityState === "hidden") flushDraft(); });
    window.addEventListener("error", e => toast("Unexpected error: " + errMsg(e.error || e.message), { bad: true }));
    window.addEventListener("unhandledrejection", e => toast("Unexpected error: " + errMsg(e.reason), { bad: true }));
  }
  function init() {
    canvas = $("map"); ctx = canvas.getContext("2d");
    const css = getComputedStyle(document.documentElement);
    for (const k of ["own", "obj", "contact", "truth", "sensor", "shield", "deceiver", "laser", "nav", "accent", "bad", "warn"]) C[k] = css.getPropertyValue("--" + k).trim();
    if (!TG || typeof TG.createPlan !== "function") {
      fatal("The game backend (game-model.js / window.TacticalGame) did not load. Check that game-model.js sits next to game.html and loads after fair-plans.js, fair-combat.js and combat-model.js.");
      return;
    }
    readStore();
    S.scenarios = Array.isArray(TG.scenarios) ? TG.scenarios : [];
    if (!S.scenarios.length) { fatal("No playable scenarios are defined by TacticalGame.scenarios."); return; }
    $("scenarioSel").innerHTML = S.scenarios.map(s => `<option value="${esc(s.id)}">${esc(s.name)}</option>`).join("");
    S.scenarioId = S.scenarios.some(s => s.id === S.store.scenarioId) ? S.store.scenarioId : S.scenarios[0].id;
    S.role = S.store.role === "defender" ? "defender" : "attacker";
    if (S.store.layers && typeof S.store.layers === "object") for (const k of ["allArcs", "fleetPaths", "allContacts", "bearings"]) if (typeof S.store.layers[k] === "boolean") S.layers[k] = S.store.layers[k];
    bind();
    resize();
    loadPlan();
  }

  window.__gameUI = { state: S, w2s, s2w, go, selectShip, fitView, hitTest, handles: () => S.handles || [], ships, contacts };
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", init); else init();
})();
